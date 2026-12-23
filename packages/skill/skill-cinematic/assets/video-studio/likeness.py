"""From the form that figure.py found to a finished, coloured model: skin, camera of the picture, colours from the picture."""
import math

import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

import cine
import review


def _mesh(name, grid, box, up):
    """The skin of the form, without crumbs that hang in the air."""
    import openvdb
    from model import _quads
    V = -grid.astype(np.float32)
    n = V.shape[0] - 1
    g = openvdb.FloatGrid(1.0)
    g.copyFromArray(np.clip(V, -1, 1))
    pts, tris, quads = _quads(g)
    del V, g
    pts = pts / n * 2 * box - box
    # Its y is up and its z looks at us; here z is up and -y looks at us.
    pts = np.stack([pts[:, 0], -pts[:, 2], pts[:, 1]], 1) if up == 'y' else pts
    label = np.arange(len(pts))
    e = np.concatenate([np.stack([f[:, i - 1], f[:, i]], 1) for f in (tris, quads) if len(f) for i in range(f.shape[1])])
    while True:
        low = label.copy()
        np.minimum.at(low, e[:, 0], label[e[:, 1]])
        np.minimum.at(low, e[:, 1], label[e[:, 0]])
        low = low[low]
        if (low == label).all():
            break
        label = low
    ids, count = np.unique(label, return_counts=True)
    keep = np.isin(label, ids[count > count.max() * .01])
    back = np.cumsum(keep) - 1
    faces = [tuple(back[q]) for f in (tris, quads) if len(f) for q in f if keep[q[0]]]
    o = cine.mesh_object(name, pts[keep], faces, None, smooth=True)
    from model import _outward
    _outward(o)
    m = o.modifiers.new('even', 'SMOOTH')   # The steps of the grid go, the form stays.
    m.factor, m.iterations = .5, 3
    from model import fixed
    fixed(o)
    for f in o.data.polygons:
        f.use_smooth = True
    return o


def _view(o, want):
    """The camera of the picture as best_view() finds it, refined; and a function that tells where points are in the picture."""
    P = review.parts_of([o])
    over, turn, tilt, near = review.best_view(P, want)
    lo, hi = np.min([p.lo for p in P], 0), np.max([p.hi for p in P], 0)
    mid = (lo + hi) / 2
    pts = review._surface(P, 60000) - mid

    def score(v):
        m = review._seen(pts, *v, want.shape[0])
        return (m & want).sum() / max(1, (m | want).sum())
    best = (score((turn, tilt, near)), turn, tilt, near)
    for step in (2, 1, .5):
        for _ in range(6):
            near_ = best[3] or 3.0
            tried = [(score(v), *v) for v in ((best[1] + a * step, best[2] + b * step, max(1.2, near_ * c)) for a, b, c in ((1, 0, 1), (-1, 0, 1), (0, 1, 1), (0, -1, 1), (0, 0, 1 + .1 * step), (0, 0, 1 - .1 * step)))]
            if max(tried)[0] <= best[0] + 1e-5:
                break
            best = max(tried)
    over, turn, tilt, near = best
    a, t = math.radians(turn), math.radians(tilt)
    d = np.array((math.sin(a) * math.cos(t), -math.cos(a) * math.cos(t), math.sin(t)))
    right = np.array((math.cos(a), math.sin(a), 0))
    up = np.cross(d, right) * -1
    up = up if up[2] >= 0 else -up
    far = near * max(np.ptp(pts, 0))

    def flat(p):
        q = p - mid
        z = q @ d
        return np.stack([q @ right * far / (far - z), q @ up * far / (far - z)], 1)
    f = flat(pts + mid)
    c, k = (f.min(0) + f.max(0)) / 2, max(np.ptp(f, 0))
    return over, (turn, tilt, near), mid + d * far, lambda p: (flat(p) - c) / k


def make(stem, name, tall=None, up='y'):
    """Builds the model from NAME-form.npz, NAME-cut.png and NAME-mask.png. Returns (object, sentences about it)."""
    q = np.load(stem + '-form.npz')
    o = _mesh(name, q['grid'], float(q['box']), up)
    cut = review.load_picture(stem + '-cut.png')
    sil = cut[..., 3] > .5
    want, (cx, cy, k) = review._fit(sil, 192)
    over, view, eye, place = _view(o, want)
    said = [f'seen from turn {view[0]:.0f}, tilt {view[1]:.0f} degrees; its outline is {over:.0%} that of the picture']
    me = o.data
    n = len(me.vertices)
    co, no = np.empty(n * 3), np.empty(n * 3)
    me.vertices.foreach_get('co', co)
    me.vertices.foreach_get('normal', no)
    co, no = co.reshape(-1, 3), no.reshape(-1, 3)
    uv = place(co)
    h, w = sil.shape
    px, py = cx + uv[:, 0] * k, cy - uv[:, 1] * k
    # Which points the camera saw, and how squarely.
    tree = BVHTree.FromPolygons([tuple(c) for c in co], [tuple(p.vertices) for p in me.polygons])
    way = eye - co
    long_ = np.linalg.norm(way, axis=1, keepdims=True)
    way /= long_
    face = (no * way).sum(1)
    size = float(np.ptp(co, 0).max())
    seen = face > .08
    for i in np.flatnonzero(seen):
        p = Vector(co[i] + no[i] * size * .004)
        if tree.ray_cast(p, Vector(way[i]))[0] is not None:
            seen[i] = False
    ix, iy = np.clip(px.round().astype(int), 0, w - 1), np.clip(py.round().astype(int), 0, h - 1)
    inside = review._grow(~review._grow(~sil, 2), 0)[iy, ix]
    trust = np.where(seen & inside, np.clip((face - .08) / .35, 0, 1), 0)
    lin = lambda c: np.where(c <= .04045, c / 12.92, ((c + .055) / 1.055) ** 2.4)
    C = lin(cut[iy, ix, :3].astype(float))
    known = trust > .3
    said.append(f'{(trust > .05).mean():.0%} of the skin was in the picture; the rest is painted to match')
    # What the picture does not show: the mirrored place, if the thing is alike on both sides and that one was seen. The rest takes over
    # the colour nearest to it over the skin.
    C2, have = C.copy(), known.copy()
    mirror = _mirror(co, size)
    if mirror:
        from mathutils.kdtree import KDTree
        kd = KDTree(int(known.sum()))
        for i in np.flatnonzero(known):
            kd.insert(co[i], int(i))
        kd.balance()
        for i in np.flatnonzero(~known):
            _, j, far = kd.find(Vector(mirror(co[i])))
            if far < size * .02 and mirror.normal(no[i]) @ no[j] > .5:
                C2[i], have[i] = C[j], True
    e = np.empty(len(me.edges) * 2, int)
    me.edges.foreach_get('vertices', e)
    e = e.reshape(-1, 2)
    C2[~have] = C2[_nearest(co, e, have)[~have]]
    rows = np.flatnonzero(sil.any(1))
    if np.ptp(rows) > 2.1 * np.ptp(np.flatnonzero(sil.any(0))) and tall and .5 < tall < 2.4:
        # Someone who stands: the back of the head has the colour of its top, hair, hat or scalp, and not that of the ears.
        band = rows[0] + int(np.ptp(rows) * .012), rows[0] + int(np.ptp(rows) * .038)
        crown = np.median(lin(cut[band[0]:band[1]][review._grow(~review._grow(~sil, 3), 0)[band[0]:band[1]]][:, :3].astype(float)), 0)
        z = (co[:, 2] - co[:, 2].min()) / np.ptp(co[:, 2])
        back = np.clip((z - .885) / .02, 0, 1) * np.clip((.45 - trust) / .3, 0, 1) * np.clip(.55 - face * 1.4, 0, 1) / .55
        C2 = C2 * (1 - back)[:, None] + crown * back[:, None]
    soft = _spread(me, C2, trust < .3, 60)
    base = C * trust[:, None] + soft * (1 - trust)[:, None]
    a = me.color_attributes.new('paint', 'FLOAT_COLOR', 'POINT')
    a.data.foreach_set('color', np.c_[base, np.ones(n)].astype(np.float32).reshape(-1))
    a = me.attributes.new('in picture', 'FLOAT', 'POINT')
    a.data.foreach_set('value', trust.astype(np.float32))
    # The seen side takes the picture itself, at its full sharpness.
    layer = me.uv_layers.new(name='picture')
    loops = np.empty(len(me.loops), int)
    me.loops.foreach_get('vertex_index', loops)
    layer.data.foreach_set('uv', np.stack([px[loops] / w, 1 - py[loops] / h], 1).astype(np.float32).reshape(-1))
    m, t, p, out = cine.material(name)
    im = bpy.data.images.load(stem + '-cut.png')
    im.pack()
    pic = t.add('ShaderNodeTexImage', {'Vector': t.add('ShaderNodeUVMap', uv_map='picture').outputs[0]}, image=im, interpolation='Cubic', extension='EXTEND')
    fac = t.math('MULTIPLY', t.add('ShaderNodeAttribute', attribute_name='in picture').outputs['Fac'], t.math('GREATER_THAN', pic.outputs['Alpha'], .9))
    col = t.mix(fac, t.add('ShaderNodeAttribute', attribute_name='paint').outputs['Color'], pic.outputs['Color'])
    col = t.add('ShaderNodeHueSaturation', {'Color': col, 'Saturation': 1.05, 'Value': 1.35}).outputs[0]   # The light of the picture is in its colours already.
    t.l.new(col, p.inputs['Base Color'])
    p.inputs['Roughness'].default_value = .55
    me.materials.append(m)
    k_ = (tall or 1.0) / max(1e-6, np.ptp(co[:, 2]))
    me.transform(Matrix.Scale(k_, 4) @ Matrix.Translation((0, 0, -co[:, 2].min())))
    me.update()
    return o, said


def _mirror(co, size):
    """The plane that halves a thing alike on both sides, or None. It is upright; its direction is searched."""
    from mathutils.kdtree import KDTree
    rng = np.random.default_rng(5)
    q = co[rng.choice(len(co), min(len(co), 2500), replace=False)]
    kd = KDTree(len(q))
    for i, p in enumerate(q):
        kd.insert(p, i)
    kd.balance()
    mid = (co.min(0) + co.max(0)) / 2
    best = (1e9, None, None)

    def err(a, s):
        n = np.array((math.cos(a), math.sin(a), 0))
        d = (q[::4] - mid) @ n - s
        r = q[::4] - 2 * d[:, None] * n
        return float(np.mean([min(kd.find(Vector(p))[2], size * .1) for p in r])) / size
    for a in np.radians(np.arange(0, 180, 10)):
        for s in (-.03, 0, .03):
            best = min(best, (err(a, s * size), a, s * size))
    for step in (4, 2, 1):
        for da in (-step, step):
            for ds in (-.01, 0, .01):
                a, s = best[1] + math.radians(da), best[2] + ds * size * step / 4
                best = min(best, (err(a, s), a, s))
    if best[0] > .022:
        return None
    n, s = np.array((math.cos(best[1]), math.sin(best[1]), 0)), best[2]

    def across(p):
        return p - 2 * ((p - mid) @ n - s) * n
    across.normal = lambda v: v - 2 * (v @ n) * n
    return across


def _nearest(co, e, have, up=4.0):
    """For every point the known one that is nearest over the skin. Going up or down counts four times: shirt, belt, trousers and shoes
    lie in level bands, and hair does not run down a back."""
    import heapq
    d = co[e[:, 1]] - co[e[:, 0]]
    far = np.sqrt(d[:, 0] ** 2 + d[:, 1] ** 2 + (d[:, 2] * up) ** 2)
    a, b, w = np.r_[e[:, 0], e[:, 1]], np.r_[e[:, 1], e[:, 0]], np.r_[far, far]
    order = np.argsort(a, kind='stable')
    b, w, start = b[order].tolist(), w[order].tolist(), np.searchsorted(a[order], np.arange(len(co) + 1)).tolist()
    best, of = np.where(have, 0.0, np.inf).tolist(), np.arange(len(co)).tolist()
    rim = np.unique(a[have[a] & ~have[np.r_[e[:, 1], e[:, 0]]]])
    heap = [(0.0, int(i)) for i in rim]
    while heap:
        r, i = heapq.heappop(heap)
        if r > best[i]:
            continue
        for k in range(start[i], start[i + 1]):
            t = r + w[k]
            if t < best[b[k]]:
                best[b[k]], of[b[k]] = t, of[i]
                heapq.heappush(heap, (t, b[k]))
    return np.array(of)


def _spread(me, C, where, rounds):
    """Smooths colours over the skin, only where they were guessed."""
    e = np.empty(len(me.edges) * 2, int)
    me.edges.foreach_get('vertices', e)
    e = e.reshape(-1, 2)
    deg = np.bincount(e.reshape(-1), minlength=len(C)).clip(1)[:, None]
    C = C.copy()
    for _ in range(rounds):
        m = np.zeros_like(C)
        for k in range(3):
            m[:, k] = np.bincount(e[:, 0], C[e[:, 1], k], len(C)) + np.bincount(e[:, 1], C[e[:, 0], k], len(C))
        C[where] = C[where] * .4 + (m / deg)[where] * .6
    return C


def bake(o, path, size=2048):
    """Turns the colours into one ordinary texture, so that other programs can show them."""
    s = bpy.context.scene
    bpy.context.view_layer.objects.active = o
    for q in s.objects:
        q.select_set(q == o)
    layer = o.data.uv_layers.new(name='UVMap')
    o.data.uv_layers.active = layer
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=math.radians(66), island_margin=.002)
    bpy.ops.object.mode_set(mode='OBJECT')
    im = bpy.data.images.new(o.name + ' colour', size, size)
    m = o.data.materials[0]
    t = cine.Nodes(m.node_tree)
    p = next(n for n in t.n if n.type == 'BSDF_PRINCIPLED')
    out = next(n for n in t.n if n.type == 'OUTPUT_MATERIAL')
    src = p.inputs['Base Color'].links[0].from_socket
    e = t.add('ShaderNodeEmission', {0: src})
    t.l.new(e.outputs[0], out.inputs['Surface'])
    node = t.add('ShaderNodeTexImage', image=im)
    t.n.active = node
    cine.use_gpu()
    s.cycles.samples = 4
    bpy.ops.object.bake(type='EMIT', margin=8)
    im.filepath_raw, im.file_format = path, 'PNG'
    im.save()
    im.pack()
    t.l.new(p.outputs[0], out.inputs['Surface'])
    t.l.new(node.outputs[0], p.inputs['Base Color'])
    t.n.remove(e)
    return o
