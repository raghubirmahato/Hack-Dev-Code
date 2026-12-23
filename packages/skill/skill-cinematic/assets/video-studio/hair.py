"""Hair that is grown, combed and dropped: guide strands fall by physics against the real head and shoulders, then tens of
thousands of fine strands follow them in locks, with flyaways, uneven tips and the pigment of real hair.

    hair.grow(body, scalp, style='long', colour='brown', seed=3)   # returns the hair object, to be bound to the head bone
"""
import bpy, math, random
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree
import cine

# length on top, at the sides and at the back (metres), volume, curl radius and turns, how strongly locks gather, parting (-1 to 1, None: back)
STYLES = {
    'long': dict(top=.40, side=.42, back=.45, volume=.020, curl=(.007, 1.7), clump=.62, part=.35, layers=.38),
    'long straight': dict(top=.46, side=.46, back=.48, volume=.008, curl=(0, 0), clump=.40, part=0.0),
    'wavy': dict(top=.36, side=.37, back=.40, volume=.032, curl=(.016, 2.8), clump=.74, part=.45, layers=.40),
    'curly': dict(top=.26, side=.26, back=.28, volume=.040, curl=(.011, 9.0), clump=.85, part=.3, layers=.30),
    'bob': dict(top=.215, side=.165, back=.135, volume=.018, curl=(.003, 1.0), clump=.45, part=.4),
    'short': dict(top=.045, side=.016, back=.017, volume=.007, curl=(.0015, 1.2), clump=.50, part='side'),
    'fringe': dict(top=.062, side=.022, back=.026, volume=.008, curl=(.002, 1.2), clump=.60, part='front', fringe=True),
    'swept': dict(top=.085, side=.018, back=.022, volume=.016, curl=(.004, 1.0), clump=.60, part=None),
    'crop': dict(top=.011, side=.006, back=.006, volume=.002, curl=(.0012, 2.0), clump=.25, part='front', fringe=True),
    'afro': dict(top=.075, side=.062, back=.066, volume=0, curl=(.0045, 9.0), clump=.10, part=None, stand=True),
    'bun': dict(top=.30, side=.30, back=.30, volume=.004, curl=(.001, .5), clump=.45, part=None, tie=(.088, .020)),
    'ponytail': dict(top=.52, side=.52, back=.50, volume=.004, curl=(.005, 1.6), clump=.60, part=None, tie=(.070, .010)),
}
# How dark (melanin) and how red.
COLOURS = {'black': (1.0, .30), 'dark brown': (.86, .45), 'brown': (.70, .55), 'light brown': (.50, .60), 'auburn': (.62, .95), 'red': (.42, 1.0), 'blonde': (.26, .45), 'light blonde': (.14, .35), 'grey': (.10, .0), 'white': (.02, .0)}


_GROWN = {}   # What each hairdo was made from, so that it can move.


def shade(colour='brown'):
    """Real hair: light enters each strand, bounces inside and leaves coloured. colour: a name from COLOURS, or a hex colour."""
    name = f'hair {colour}'
    old = bpy.data.materials.get(name)
    if old:
        return old
    m, t, p, out = cine.material(name)
    t.n.remove(p)
    s = t.add('ShaderNodeBsdfHairPrincipled')
    put = lambda k, v: k in s.inputs and setattr(s.inputs[k], 'default_value', v)
    if colour in COLOURS:
        s.parametrization = 'MELANIN'
        put('Melanin', COLOURS[colour][0])
        put('Melanin Redness', COLOURS[colour][1])
        put('Random Color', .35)
    else:
        s.parametrization = 'COLOR'
        put('Color', cine.rgb(colour))
    put('Roughness', .26)
    put('Radial Roughness', .42)
    put('Coat', .05)
    put('Random Roughness', .25)
    put('Offset', math.radians(2.5))
    t.l.new(s.outputs[0], out.inputs['Surface'])
    return m


def _smooth(x):
    """From 0 to 1 without a corner at either end."""
    x = np.clip(x, 0, 1)
    return x * x * (3 - 2 * x)


def _even(P, rounds=3):
    """Guides without the small zigzags that pulling and pushing leave, with pieces of one length."""
    P = P.copy()
    for _ in range(rounds):
        P[:, 2:-1] += ((P[:, 1:-2] + P[:, 3:]) / 2 - P[:, 2:-1]) * .5
    G, N = P.shape[:2]
    at = np.concatenate([np.zeros((G, 1)), np.cumsum(np.linalg.norm(P[:, 1:] - P[:, :-1], axis=2), 1)], 1)
    x = np.linspace(0, 1, N)
    return np.stack([np.stack([np.interp(x * at[g, -1], at[g], P[g, :, j]) for j in range(3)], -1) for g in range(G)])


def _frame(body, scalp):
    """The scalp's triangles and the head's measures, in the world."""
    dg = bpy.context.evaluated_depsgraph_get()
    ev = body.evaluated_get(dg)
    me = ev.to_mesh()
    n = len(me.vertices)
    co = np.empty(n * 3)
    me.vertices.foreach_get('co', co)
    w = np.array(body.matrix_world)
    co = co.reshape(-1, 3) @ w[:3, :3].T + w[:3, 3]
    me.calc_loop_triangles()
    tri = np.empty(len(me.loop_triangles) * 3, int)
    me.loop_triangles.foreach_get('vertices', tri)
    tri = tri.reshape(-1, 3)
    if callable(scalp):
        weight = np.array([scalp(Vector(c)) for c in co])
    else:
        i = body.vertex_groups[scalp].index
        weight = np.array([next((g.weight for g in v.groups if g.group == i), 0.0) for v in me.vertices])
    ev.to_mesh_clear()
    return co, tri, weight


class _Skin:
    """How far every point near the head is from the skin, kept in a grid, so whole hairdos can be pushed out of it at once."""

    def __init__(self, trees, lo, hi, cells=72):
        self.lo, self.step = lo, (hi - lo).max() / cells
        self.n = np.maximum(4, np.ceil((hi - lo) / self.step).astype(int) + 1)
        self.d = np.full(self.n, .1, np.float32)
        far = self.step * 6
        for ix in range(self.n[0]):
            for iy in range(self.n[1]):
                for iz in range(self.n[2]):
                    p = Vector((lo[0] + ix * self.step, lo[1] + iy * self.step, lo[2] + iz * self.step))
                    best = .1
                    for t in trees:
                        q, n, _, d = t.find_nearest(p, far)
                        if q is not None:
                            best = min(best, d if (p - q).dot(n) >= 0 else -d)
                    self.d[ix, iy, iz] = best
        self.grad = np.stack(np.gradient(self.d, self.step), -1)

    def _at(self, f, p):
        q = np.clip((p - self.lo) / self.step, 0, self.n - 1.001)
        i = q.astype(int)
        t = q - i
        out = 0
        for dx in (0, 1):
            for dy in (0, 1):
                for dz in (0, 1):
                    w = (t[:, 0] if dx else 1 - t[:, 0]) * (t[:, 1] if dy else 1 - t[:, 1]) * (t[:, 2] if dz else 1 - t[:, 2])
                    v = f[i[:, 0] + dx, i[:, 1] + dy, i[:, 2] + dz]
                    out = out + (v * w if v.ndim == 1 else v * w[:, None])
        return out

    def push(self, p, gap):
        """Move points that are nearer than gap out along the skin's direction."""
        shape = p.shape
        p = p.reshape(-1, 3)
        gap = np.broadcast_to(gap, shape[:-1]).reshape(-1)
        d = self._at(self.d, p)
        hit = (d < gap) & ((p >= self.lo) & (p <= self.lo + (self.n - 1) * self.step)).all(1)   # Beyond the grid nothing is known.
        if hit.any():
            n = self._at(self.grad, p[hit])
            n /= np.linalg.norm(n, axis=1)[:, None] + 1e-9
            p = p.copy()
            p[hit] += n * (gap[hit] - d[hit])[:, None]
        return p.reshape(shape)


def grow(body, scalp='scalp', style='long', colour='brown', strands=90000, seed=1, solids=(), length=None, **change):
    """Hair on a head. scalp: a vertex group, or weight(point) in the world. solids: other things it must not pass through, such as
    a collar. length: scales the style. change: any value of STYLES, such as part=-.4 or curl=(.01, 4). Faces look to -y."""
    if style not in STYLES:
        raise ValueError(f'no hair style "{style}"; there are: {", ".join(STYLES)}')
    st = {**STYLES[style], **change}
    k_ = length or 1.0
    rng = np.random.default_rng(seed)
    co, tri, weight = _frame(body, scalp)
    on = np.flatnonzero(weight[tri].min(1) > .02)
    if not len(on):
        raise ValueError('the scalp is empty')
    a, b, c = (co[tri[on, i]] for i in range(3))
    nrm = np.cross(b - a, c - a)
    size = np.linalg.norm(nrm, axis=1)
    unit = nrm / size[:, None]
    lo, hi = np.minimum(np.minimum(a, b), c).min(0), np.maximum(np.maximum(a, b), c).max(0)
    mid = (lo + hi) / 2
    head = np.array([mid[0], mid[1], hi[2] - (hi[1] - lo[1]) * .45])   # The middle of the skull.
    wide, deep = (hi[0] - lo[0]) / 2, (hi[1] - lo[1]) / 2

    def sow(count, r):
        i = r.choice(len(on), count, p=size / size.sum())
        u, v = r.random(count), r.random(count)
        f = u + v > 1
        u, v = np.where(f, 1 - u, u)[:, None], np.where(f, 1 - v, v)[:, None]
        w = (weight[tri[on[i]]] * np.c_[1 - u - v, u, v]).sum(1)
        return a[i] + (b - a)[i] * u + (c - a)[i] * v, unit[i], w
    reach_ = max(st['top'], st['side'], st['back']) * k_
    box_lo = np.array([lo[0] - .14, lo[1] - .10, max(co[:, 2].min(), hi[2] - reach_ - .12)])
    box_hi = np.array([hi[0] + .14, hi[1] + .14, hi[2] + .05])
    inside = ((co > box_lo - .05) & (co < box_hi + .05)).all(1)
    part_ = tri[inside[tri].all(1)]
    trees = [BVHTree.FromPolygons(co.tolist(), part_.tolist())]
    for o in solids:
        trees.append(BVHTree.FromObject(o, bpy.context.evaluated_depsgraph_get()))
    skin = _Skin(trees, box_lo, box_hi)
    # An unseen shape before the face keeps hair to its sides.
    if not st.get('fringe'):
        ax = [box_lo[k] + np.arange(skin.n[k]) * skin.step for k in range(3)]
        gx, gy, gz = np.meshgrid(*ax, indexing='ij')
        big, open_, deep_ = st.get('face', (1.0, 1.0, 1.0))   # A drawn head has a larger face than a real one.
        c0 = np.array([mid[0], lo[1] - .004, hi[2] - .150 * big])
        r0 = np.array([wide * .86 * open_, .060 * big * deep_, .112 * big])
        q0 = np.stack([gx, gy, gz], -1) - c0
        q0[..., 2] = np.where(q0[..., 2] < 0, q0[..., 2] * .55, q0[..., 2])
        far0 = np.linalg.norm(q0 / r0, axis=-1)
        skin.d = np.minimum(skin.d, (far0 - 1) * r0.min()).astype(np.float32)
        skin.grad = np.stack(np.gradient(skin.d, skin.step), -1)
    # ---------------------------------------------------- guides: combed, then dropped
    G, N = 1100, 22
    root, n, _ = sow(G, rng)
    rel = root - head
    high = np.clip(rel[:, 2] / (hi[2] - head[2]), -1, 1)
    front = np.clip(-rel[:, 1] / deep, -1, 1)
    side = np.clip(np.abs(rel[:, 0]) / wide, 0, 1)
    top = np.clip(high * 1.6 - side * .5, 0, 1)
    back = np.clip(-front, 0, 1) * (1 - top)
    L = (st['top'] * top + st['back'] * back + st['side'] * np.clip(1 - top - back, 0, 1)) * k_ * rng.uniform(.90, 1.05, G)
    # Layers: the hair nearest the face is cut shorter, and some locks everywhere, so the ends do not form one line.
    cut_ = st.get('layers', 0)
    L *= 1 - cut_ * np.clip(front * 1.5 - .15, 0, 1) * rng.uniform(.5, 1.0, G) - cut_ * .45 * (rng.random(G) < .35)
    tie = st.get('tie')
    if tie:
        knot = np.array([mid[0], hi[1] + tie[1], head[2] + tie[0] * .55])
        comb = knot - root
    elif st['part'] == 'front':   # Forward from the crown, down at the sides.
        comb = np.c_[rel[:, 0] * .4, -deep * (.4 + top), -deep * (1.1 - top)]
    elif st['part'] == 'side':    # Across and a little up in front, as a barber leaves it.
        comb = np.c_[np.full(G, wide * .8) * top + rel[:, 0] * .3 * (1 - top), deep * (.15 - .5 * top * np.clip(front, 0, 1)), deep * (.35 * top - 1.0 * (1 - top))]
    elif st['part'] is None:
        comb = np.c_[rel[:, 0] * .5, np.full(G, deep * 1.2), np.full(G, deep * .15)]
    else:
        line = mid[0] + st['part'] * wide * .5 + .0035 * np.sin((root[:, 1] - lo[1]) * 130 + seed)   # No parting is drawn with a ruler.
        away = np.where(root[:, 0] >= line, 1.0, -1.0)
        comb = np.c_[away * wide * (1.0 + .3 * np.clip(front, 0, 1)), deep * (.55 + .35 * np.clip(front, 0, 1)), np.full(G, .0)]
        comb[:, 2] = -deep * .25 * (1 - top)
        # A parting ends at the crown; behind it hair falls back from the whorl.
        behind = _smooth((root[:, 1] - mid[1] - deep * .05) / (deep * .45))[:, None]
        comb = comb * (1 - behind) + np.c_[rel[:, 0] * 1.1, np.full(G, deep * .9), -deep * .35 * (1 - top)] * behind
        low = high < .15
        comb[low] = np.c_[rel[low, 0] * .15, np.where(front[low] > .1, deep * .35, 0), np.full(low.sum(), -deep)]
    comb = comb - n * (comb * n).sum(1)[:, None]
    comb /= np.linalg.norm(comb, axis=1)[:, None] + 1e-9
    seg = L / (N - 1)
    s = np.linspace(0, 1, N)
    P = np.empty((G, N, 3))
    P[:, 0], P[:, 1] = root, root + n * np.minimum(seg, .004)[:, None] + comb * seg[:, None] * .6
    d = comb.copy()
    down = np.array([0, 0, -1.0])
    vol = st['volume']
    stiff = np.clip(.10 / np.maximum(L, .02), .15, 1.0)     # Short hair stands by itself, long hair hangs.
    if st.get('stand'):   # Tight coils stand away from the head in every direction.
        out = n * .55 + rel / np.linalg.norm(rel, axis=1)[:, None] * .45 + rng.normal(0, .10, (G, 3))
        out /= np.linalg.norm(out, axis=1)[:, None]
        P = root[:, None] + out[:, None] * (L[:, None] * s[None])[..., None]
    lift = .35 + .65 * rng.random(G)   # Some locks lie high, some close to the head.
    parted = isinstance(st['part'], (int, float)) and not tie

    def flat(p):
        """Hair lies low at the parting and rises away from it; without this both halves stand up beside a groove."""
        if not parted:
            return 1.0
        near_ = 1 - _smooth(np.abs(p[..., 0] - mid[0] - st['part'] * wide * .5) / .110)
        return 1 - .85 * near_ * _smooth((p[..., 2] - head[2]) / .05)
    for i in range(2, N if not st.get('stand') else 0):
        reach = np.clip((seg * i) / .11, 0, 1)
        d = d + down * ((.10 + .75 * reach) * (1 - .75 * np.clip(stiff - .3, 0, 1)))[:, None] * (0 if tie and i < N * .4 else 1)
        if tie:
            to = knot - P[:, i - 1]
            far = np.linalg.norm(to, axis=1)
            d = np.where((far > .012)[:, None] & (i < N * .62), to / far[:, None], d)
        d /= np.linalg.norm(d, axis=1)[:, None]
        P[:, i] = P[:, i - 1] + d * seg[:, None]
        gap = .0025 + vol * np.sin(np.clip(s[i] * 3.0, 0, 1) * math.pi / 2) * lift * flat(P[:, i])
        P[:, i] = skin.push(P[:, i], gap)
        d = P[:, i] - P[:, i - 1]
        d /= np.linalg.norm(d, axis=1)[:, None] + 1e-9
    # Let it hang: gravity, the length of each piece, and the skin take turns.
    if not tie and st['top'] > .12 and not st.get('stand'):
        V = np.zeros_like(P)
        for step in range(46):
            old = P.copy()
            V[:, 2:, 2] -= .0011
            P[:, 2:] += V[:, 2:] * .94
            for _ in range(5):
                e = P[:, 1:] - P[:, :-1]
                l = np.linalg.norm(e, axis=2, keepdims=True)
                fix = e * (1 - seg[:, None, None] / (l + 1e-9))
                P[:, 2:] -= fix[:, 1:] * .55
                P[:, 2:-1] += fix[:, 2:] * .42
            P[:, 2:] = skin.push(P[:, 2:], .003 + vol * .75 * lift[:, None] * np.clip(s[2:] * 4, 0, 1)[None] * flat(P[:, 2:]))
            V[:, 2:] = (P - old)[:, 2:] * .82
        P = _even(P)
        if parted:
            # Combed straight away from the parting, hair would leave the head where the skull curves down: lay it on again.
            for _ in range(3):
                far = skin._at(skin.d, P.reshape(-1, 3)).reshape(G, N)
                n_ = skin._at(skin.grad, P.reshape(-1, 3))
                n_ = (n_ / (np.linalg.norm(n_, axis=1)[:, None] + 1e-9)).reshape(G, N, 3)
                want = .003 + np.minimum(vol, .012) * .7 * lift[:, None] * flat(P)
                sink = np.clip(far - want, 0, .02) * _smooth((P[..., 2] - head[2] + .01) / .05)
                sink[:, 0] = 0
                P -= n_ * (sink * .8)[..., None]
            P = _even(P, 1)
        P[:, 2:] = skin.push(P[:, 2:], .003)
    # ---------------------------------------------------- strands: each follows its nearest guides
    r2 = np.random.default_rng(seed + 7)
    R, rn, rw = sow(strands, r2)
    keep = rw > r2.random(strands) * .6          # The hairline thins out instead of stopping.
    R, rn, rw = R[keep], rn[keep], rw[keep]
    S = len(R)
    near = np.empty((S, 3), int)
    stray = r2.random(S) < .45      # At a parting, many roots fall to the other side, so no bare line shows.
    dist = np.empty((S, 3))
    for i in range(0, S, 4000):
        q = np.linalg.norm(R[i:i + 4000, None] - root[None], axis=2)
        # Hair on one side of a parting never follows the other side.
        if isinstance(st['part'], (int, float)) and not tie:
            edge = mid[0] + st['part'] * wide * .5
            over = stray[i:i + 4000] & (np.abs(R[i:i + 4000, 0] - edge) < .007)
            fore = 1 - _smooth((R[i:i + 4000, None, 1] - mid[1] - deep * .45) / (deep * .20))   # Until both sides are combed the same way.
            q = q + (((R[i:i + 4000, 0] >= edge) ^ over)[:, None] != (root[None, :, 0] >= line[None])) * .05 * (R[i:i + 4000, None, 2] > head[2]) * fore
        near[i:i + 4000] = np.argpartition(q, 3, axis=1)[:, :3]
        dist[i:i + 4000] = np.take_along_axis(q, near[i:i + 4000], 1)
    order = np.argsort(dist, axis=1)
    near, dist = np.take_along_axis(near, order, 1), np.take_along_axis(dist, order, 1)
    w = 1 / (dist + .0015) ** 2
    w /= w.sum(1, keepdims=True)
    long_ = L.max() > .12
    coily = bool(st.get('stand'))
    M = 20 if long_ else 34 if coily else 10
    x = np.linspace(0, 1, M)
    j = np.minimum((x * (N - 1)).astype(int), N - 2)
    f = (x * (N - 1) - j)[None, :, None]
    fine = P[:, j] * (1 - f) + P[:, j + 1] * f
    Q = (fine[near] * w[:, :, None, None]).sum(1)
    offset = R - (root[near] * w[:, :, None]).sum(1)
    clump = st['clump'] * r2.uniform(.55, 1.15, S)[:, None]
    # At the root a strand stands where it grows; towards the tip locks gather, then fray a little.
    gather = 1 - clump * np.sin(np.clip(x * 1.25, 0, 1) * math.pi / 2)[None] ** 1.3
    Q += offset[:, None] * np.maximum(gather, .12)[:, :, None]
    # Small locks inside the big ones.
    cell = near[:, 0] * 7 + r2.integers(0, 7, S)
    lock = np.random.default_rng(seed + 9).normal(0, 1, (G * 7 + 7, 6))[cell]
    Q += lock[:, None, :3] * (.0022 + .012 * (st['curl'][0] * 40 + .3)) * (x ** 1.2)[None, :, None] * (1 if long_ else .35)
    rad, turns = st['curl']
    if rad:
        rad = rad * (r2.uniform(.6, 1.4, (S, 1)) if coily else 1)
        t_ = np.gradient(Q, axis=1)
        t_ /= np.linalg.norm(t_, axis=2, keepdims=True) + 1e-9
        u = np.cross(t_, np.array([.3, .2, .93]))
        u /= np.linalg.norm(u, axis=2, keepdims=True) + 1e-9
        v = np.cross(t_, u)
        ph = (r2.uniform(0, math.tau, (S, 1)) if coily else lock[:, 3:4] * 2) + x[None] * turns * math.tau * (1 + .12 * lock[:, 4:5]) + r2.normal(0, .35, (S, 1))
        amp = rad * np.clip(x * 3, 0, 1)[None] * (1 + .25 * lock[:, 5:6])
        Q += (u * np.cos(ph)[..., None] + v * np.sin(ph)[..., None]) * amp[..., None]
    # Every strand has a little life of its own, and some fly away.
    fly = r2.random(S) < (.035 if long_ else .02)
    wob = np.cumsum(r2.normal(0, 1, (S, M, 3)), axis=1) / math.sqrt(M)
    Q += wob * (.0011 + .0075 * fly[:, None, None]) * x[None, :, None] * (1 if long_ else .5)
    # Uneven ends: cut each strand at its own length by sliding its points.
    cut = np.clip(r2.normal(.93, .07, S), .62, 1.0)[:, None] * np.where(rw < .5, .55 + rw, 1)[:, None]
    if long_ and not st.get('fringe'):   # New short hairs along the hairline, which no comb catches.
        baby = (rw < .55) & (r2.random(S) < .30)
        cut[baby] *= r2.uniform(.05, .22, (int(baby.sum()), 1))
    pos = x[None] * cut * (M - 1)
    i0 = np.minimum(pos.astype(int), M - 2)
    f = (pos - i0)[..., None]
    row = np.arange(S)[:, None]
    Q = Q[row, i0] * (1 - f) + Q[row, i0 + 1] * f
    Q[:, 1:] = skin.push(Q[:, 1:], .0012)
    Q[:, 0] = R - rn * .0006
    cu = bpy.data.hair_curves.new('hair')
    cu.add_curves([M] * S)
    cu.points.foreach_set('position', Q.reshape(-1).astype(np.float32))
    thick = r2.uniform(.000032, .000048, S)[:, None] * np.interp(x, (0, .1, .7, 1), (.75, 1, .95, .25))[None]
    cu.points.foreach_set('radius', (thick * (1.25 if strands < 60000 else 1.0)).reshape(-1).astype(np.float32))
    cu.materials.append(shade(colour))
    o = cine.link(bpy.data.objects.new('hair', cu))
    _GROWN[o.name] = dict(P=P, near=near, w=w, along=(pos / (M - 1) * (N - 1)).astype(np.float32), seg=seg, long=float(L.max()), tie=bool(tie), wide=wide, deep=deep, lo=lo, hi=hi, mid=mid, fringe=bool(st.get('fringe')), face=st.get('face', (1.0, 1.0, 1.0)))
    print(f'hair: {S} strands, {style}, {colour}')
    return o


def _solid(o, frame_, keep, cells=44, grow_=0.0):
    """The distance grid of a mesh as it is posed now, seen from a moving frame (4x4)."""
    ev = o.evaluated_get(bpy.context.evaluated_depsgraph_get())
    me = ev.to_mesh()
    co = np.empty(len(me.vertices) * 3)
    me.vertices.foreach_get('co', co)
    m = np.array(frame_.inverted() @ o.matrix_world)
    co = co.reshape(-1, 3) @ m[:3, :3].T + m[:3, 3]
    me.calc_loop_triangles()
    tri = np.empty(len(me.loop_triangles) * 3, int)
    me.loop_triangles.foreach_get('vertices', tri)
    tri = tri.reshape(-1, 3)
    ev.to_mesh_clear()
    on = keep(co)
    tri = tri[on[tri].all(1)]
    used = co[np.unique(tri)]
    g = _Skin([BVHTree.FromPolygons(co.tolist(), tri.tolist())], used.min(0) - .05, used.max(0) + .05, cells)
    g.d = g.d - grow_
    return g


WIND = [0.0, 0.0, 0.0]   # Metres a second, each second: about 3 is a breeze, 9 a storm. It comes in gusts.


def sway(o, rig, shape, first, last, still=None):
    """Works out how long hair swings, lies on the shoulders and lags behind a turning head, from frame first to last, while
    the person moves as animated. still: with a single frame wanted, the frame before which steps may be coarse."""
    k = _GROWN.get(o.name)
    if not k or k['long'] < .15 or k['tie']:
        return False
    s = bpy.context.scene
    now = s.frame_current
    chest = rig.pose.bones.get('spine01')
    P0 = k['P']
    G, N = P0.shape[:2]
    s.frame_set(first)
    place = lambda ob: ob.matrix_world.copy()
    spine = lambda: rig.matrix_world @ chest.matrix
    size = np.linalg.norm(np.array(o.matrix_world)[:3, 0])
    # The head in the hair's own space, the shoulders in the chest's.
    neck = k['lo'][2] - .06
    body = bpy.data.objects[rig['body']]
    skull = _solid(body, place(o), lambda c: c[:, 2] > neck, 48)
    if not k['fringe']:   # The unseen shape before the face, as when it was combed.
        ax = [skull.lo[j] + np.arange(skull.n[j]) * skull.step for j in range(3)]
        q = np.stack(np.meshgrid(*ax, indexing='ij'), -1) - np.array([k['mid'][0], k['lo'][1] - .004, k['hi'][2] - .150 * k['face'][0]])
        r = np.array([k['wide'] * .86 * k['face'][1], .060 * k['face'][0] * k['face'][2], .112 * k['face'][0]])
        q[..., 2] = np.where(q[..., 2] < 0, q[..., 2] * .55, q[..., 2])
        skull.d = np.minimum(skull.d, (np.linalg.norm(q / r, axis=-1) - 1) * r.min()).astype(np.float32)
        skull.grad = np.stack(np.gradient(skull.d, skull.step), -1)
    # Shoulders and chest without the head: their margin for thick clothes would lift the hair off the crown.
    back = spine().inverted() @ place(o)
    edge = np.array(back @ Vector((k['mid'][0], k['mid'][1], neck)))
    rise = np.array(back.to_3x3() @ Vector((0, 0, 1)))
    torso = _solid(shape, spine(), lambda c: (np.linalg.norm(c, axis=1) < .52) & ((c - edge) @ rise < 0), 52, .013)
    ax = [torso.lo[j] + np.arange(torso.n[j]) * torso.step for j in range(3)]
    above = (np.stack(np.meshgrid(*ax, indexing='ij'), -1) - edge) @ rise > -.004   # Over the open neck nothing is inside or outside.
    torso.d[above] = .1
    torso.grad = np.stack(np.gradient(torso.d, torso.step), -1)
    on = lambda m, p: p @ m[:3, :3].T + m[:3, 3]
    x = np.linspace(0, 1, N)
    hold = np.interp(x, (0, .08, .25, .6, 1), (1, .55, .10, .020, .010)) [None, :, None]
    sub = 3
    fps = s.render.fps
    fall = np.array([0, 0, -9.81]) * (1 / (fps * sub)) ** 2
    seg_ = np.linalg.norm(P0[:, 1:] - P0[:, :-1], axis=2, keepdims=True) * size
    # What lies on the head is held there by the hair around it; only the loose lengths swing.
    lies = 1 - _smooth((skull._at(skull.d, P0.reshape(-1, 3)).reshape(G, N) - .016) / .026)
    lies *= np.interp(x, (.35, .6), (1, 0))[None]
    hold = np.maximum(hold, lies[..., None] * .5)
    M0 = np.array(place(o))
    P = on(M0, P0)
    V = np.zeros_like(P)
    set_ = (P0[:, 1:-3] + P0[:, 3:-1]) / 2 - P0[:, 2:-2]
    before, chest0 = M0, np.array(spine())
    out = np.empty((last - first + 1, G * N, 3), np.float32)
    for fi, f in enumerate(range(first, last + 1)):
        s.frame_set(f)
        M1, C1 = np.array(place(o)), np.array(spine())
        t_ = f / fps
        gust = .55 + .30 * math.sin(t_ * 1.7) + .22 * math.sin(t_ * 3.9 + 1.3)
        ripple = 1 + .5 * np.sin(x[None, 2:] * 5 - t_ * 7.5 + np.arange(G)[:, None] * .7) * np.any(WIND)
        push_ = fall + np.array(WIND) * (1 / (fps * sub)) ** 2 * gust * ripple[..., None] * x[None, 2:, None]
        for q in range(sub * (14 if fi == 0 else 1)):
            t = min(1.0, (q + 1) / sub) if fi else 1.0
            H, C = before + (M1 - before) * t, chest0 + (C1 - chest0) * t
            home = on(H, P0)
            old = P.copy()
            P[:, 2:] += V[:, 2:] * .965 + push_
            P += (home - P) * hold
            for _ in range(4):
                P[:, :2] = home[:, :2]
                e = P[:, 1:] - P[:, :-1]
                l = np.linalg.norm(e, axis=2, keepdims=True)
                fix = e * (1 - seg_ / (l + 1e-9))
                P[:, 2:] -= fix[:, 1:] * .55
                P[:, 2:-1] += fix[:, 2:] * .42
            for grid, frame_, gap in ((skull, H, .004), (torso, C, k.get('gap', .003))):
                back = np.linalg.inv(frame_)
                loc = on(back, P[:, 2:].reshape(-1, 3)).reshape(G, N - 2, 3)
                got = grid.push(loc, gap)
                moved = np.abs(got - loc).max(-1) > 1e-7
                w_ = on(frame_, got.reshape(-1, 3)).reshape(G, N - 2, 3)
                P[:, 2:] = np.where(moved[..., None], w_, P[:, 2:])
                old[:, 2:] = np.where(moved[..., None], old[:, 2:] + (P[:, 2:] - old[:, 2:]) * (.35 if grid is skull else .12), old[:, 2:])   # Hair rubs on cloth and skin.
            bend = (P[:, 1:-3] + P[:, 3:-1]) / 2 - P[:, 2:-2]   # Hair springs back to the curve it was combed in; towards a
            P[:, 2:-2] += (bend - set_ @ H[:3, :3].T) * .22       # straight line it would stand up beside its parting.
            V = P - old
            far = np.linalg.norm(V, axis=2, keepdims=True)
            V *= np.minimum(1, .06 / (far + 1e-9))
        before, chest0 = M1, C1
        L_ = on(np.linalg.inv(M1), P.reshape(-1, 3)).reshape(G, N, 3)
        for _ in range(k.get('ease', 0)):   # Thick drawn locks bend; they do not break over a shoulder.
            L_[:, 2:-1] = L_[:, 2:-1] * .5 + (L_[:, 1:-2] + L_[:, 3:]) * .25
        out[fi] = L_.reshape(-1, 3)
    s.frame_set(now)
    # The guides as an unseen mesh, one shape for each frame; the strands follow them.
    me = bpy.data.meshes.new('hair guides')
    me.from_pydata(P0.reshape(-1, 3).tolist(), [], [])
    me.attributes.new('rest', 'FLOAT_VECTOR', 'POINT').data.foreach_set('vector', P0.reshape(-1).astype(np.float32))
    g = cine.link(bpy.data.objects.new('hair guides', me))
    g.hide_render = True
    for fr in out:
        g.shape_key_add(name='f').data.foreach_set('co', fr.reshape(-1))
    key = me.shape_keys
    key.use_relative = False
    for b in key.key_blocks:
        b.interpolation = 'KEY_LINEAR'
    for i, b in enumerate(key.key_blocks):
        key.eval_time = b.frame
        key.keyframe_insert('eval_time', frame=first + i)
    cu = o.data
    a = np.minimum(k['along'].astype(int), N - 2)
    S, M = a.shape
    for j in range(3):
        cu.attributes.new(f'g{j}', 'INT', 'POINT').data.foreach_set('value', (k['near'][:, j:j + 1] * N + a).reshape(-1).astype(np.int32))
        cu.attributes.new(f'w{j}', 'FLOAT', 'POINT').data.foreach_set('value', np.repeat(k['w'][:, j], M).astype(np.float32))
    cu.attributes.new('part', 'FLOAT', 'POINT').data.foreach_set('value', (k['along'] - a).reshape(-1).astype(np.float32))
    o.modifiers.new('sway', 'NODES').node_group = _follow(g)
    return True


def _follow(guides):
    """Nodes: every point of a strand moves as its three guides have moved."""
    t = bpy.data.node_groups.new('hair follows', 'GeometryNodeTree')
    t.interface.new_socket('Geometry', in_out='INPUT', socket_type='NodeSocketGeometry')
    t.interface.new_socket('Geometry', in_out='OUTPUT', socket_type='NodeSocketGeometry')
    new, link = t.nodes.new, t.links.new
    a, z = new('NodeGroupInput'), new('NodeGroupOutput')
    info = new('GeometryNodeObjectInfo')
    info.inputs[0].default_value = guides

    def named(kind, name):
        n = new('GeometryNodeInputNamedAttribute')
        n.data_type = kind
        n.inputs[0].default_value = name
        return next(q for q in n.outputs if q.enabled and q.name == 'Attribute')

    def vec(op, x, y):
        n = new('ShaderNodeVectorMath')
        n.operation = op
        link(x, n.inputs[0])
        link(y, n.inputs['Scale'] if op == 'SCALE' else n.inputs[1])
        return n.outputs[0]
    moved = vec('SUBTRACT', new('GeometryNodeInputPosition').outputs[0], named('FLOAT_VECTOR', 'rest'))

    def sample(index):
        n = new('GeometryNodeSampleIndex')
        n.data_type, n.domain = 'FLOAT_VECTOR', 'POINT'
        link(info.outputs['Geometry'], n.inputs['Geometry'])
        link(moved, next(q for q in n.inputs if q.enabled and q.name == 'Value'))
        link(index, n.inputs['Index'])
        return next(q for q in n.outputs if q.enabled)
    part, total = named('FLOAT', 'part'), None
    for j in range(3):
        i = named('INT', f'g{j}')
        plus = new('ShaderNodeMath')
        link(i, plus.inputs[0])
        plus.inputs[1].default_value = 1
        lo, hi = sample(i), sample(plus.outputs[0])
        both = vec('ADD', lo, vec('SCALE', vec('SUBTRACT', hi, lo), part))
        both = vec('SCALE', both, named('FLOAT', f'w{j}'))
        total = both if total is None else vec('ADD', total, both)
    put = new('GeometryNodeSetPosition')
    link(a.outputs[0], put.inputs['Geometry'])
    link(total, put.inputs['Offset'])
    link(put.outputs[0], z.inputs[0])
    return t
