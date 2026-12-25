"""Modelling: things nobody has scanned, built from their real parts and sizes, and inspected like a master would.

    import cine, model                                   # in thing.py, one function per model; it stands on z = 0 and faces -y
    def kettle():
        steel = model.stuff('steel', wear=.3)
        body = model.turned('body', [(0, 0), (.09, 0), (.10, .02), (.085, .14), (.05, .19), (.045, .20)], steel, smooth=True)
        spout = model.sweep('spout', [(0, -.08, .06, .022), (0, -.14, .10, .015), (0, -.17, .17, .010)], None, steel)
        return model.fuse('kettle', body, spout)

    python kit.py model thing.py kettle [--like photo.jpg]     views from all sides, a list of faults, kettle.blend and kettle.glb

Metres and degrees. A path or section is a tuple of numbers; colours are "#rrggbb". Every function gives back the object it made.
"""
import math
import os
import random
import re

import bpy
import bmesh
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

import cine

TAU = math.tau

# ---------------------------------------------------------------- lines and outlines


def smooth(points, steps=10, closed=False):
    """A soft curve through points of any number of values, (x, y, z) or (x, y, z, radius): `steps` new points between two."""
    P = np.array(points, float)
    if len(P) < 3:
        return [tuple(p) for p in np.linspace(P[0], P[-1], steps + 1)]
    n = len(P)
    at = (lambda i: P[i % n]) if closed else (lambda i: P[i] if 0 <= i < n else 2 * P[0] - P[1] if i < 0 else 2 * P[-1] - P[-2])
    out = []
    for i in range(n if closed else n - 1):
        a, b, c, d = at(i - 1), at(i), at(i + 1), at(i + 2)
        # Centripetal: no loops and no overshoot where points lie unevenly.
        t = [0.0]
        for p, q in ((a, b), (b, c), (c, d)):
            t.append(t[-1] + max(1e-6, np.linalg.norm((q - p)[:3])) ** .5)
        for k in range(steps):
            x = t[1] + (t[2] - t[1]) * k / steps
            f = lambda p, q, u, v: (p * (v - x) + q * (x - u)) / (v - u)
            A, B, C = f(a, b, t[0], t[1]), f(b, c, t[1], t[2]), f(c, d, t[2], t[3])
            out.append(tuple(f(f(A, B, t[0], t[2]), f(B, C, t[1], t[3]), t[1], t[2])))
    if not closed:
        out.append(tuple(P[-1]))
    return out


def outline(path, size=None, steps=12):
    """Closed outlines [(x, z), ...] from the text of an SVG path ("M0 0 C 10 0 ..."), z upwards. size: scale it to this width in
    metres and centre it. For plate(), loft(profile=) and sweep(). Draw logos, letters, blades, brackets this way."""
    token = re.findall(r'[MmLlHhVvCcSsQqTtAaZz]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?', path)
    shapes, cur, p, start, i, cmd, ctrl = [], [], np.zeros(2), np.zeros(2), 0, '', None

    def num(k):
        nonlocal i
        v = [float(q) for q in token[i:i + k]]
        i += k
        return v

    def bez(q):
        q = np.array(q)
        for k in range(1, steps + 1):
            t, r = k / steps, q
            while len(r) > 1:
                r = r[:-1] * (1 - t) + r[1:] * t
            cur.append(tuple(r[0]))
    while i < len(token):
        if token[i].isalpha():
            cmd = token[i]
            i += 1
        rel, c = cmd.islower(), cmd.upper()
        o = p if rel else np.zeros(2)
        last = None
        if c == 'Z':
            if len(cur) > 2:
                shapes.append(cur)
            cur, p = [], start.copy()
            continue
        if c == 'M':
            if len(cur) > 2:
                shapes.append(cur)
            p = o + num(2)
            start, cur, cmd = p.copy(), [tuple(p)], 'l' if rel else 'L'
        elif c == 'L':
            p = o + num(2)
            cur.append(tuple(p))
        elif c == 'H':
            p = np.array([(p[0] if rel else 0) + num(1)[0], p[1]])
            cur.append(tuple(p))
        elif c == 'V':
            p = np.array([p[0], (p[1] if rel else 0) + num(1)[0]])
            cur.append(tuple(p))
        elif c in 'CS':
            a = o + num(2) if c == 'C' else (2 * p - ctrl if ctrl is not None else p)
            b, e = o + num(2), o + num(2)
            bez([p, a, b, e])
            last, p = b, e
        elif c in 'QT':
            a = o + num(2) if c == 'Q' else (2 * p - ctrl if ctrl is not None else p)
            e = o + num(2)
            bez([p, a, e])
            last, p = a, e
        elif c == 'A':
            rx, ry, turn, large, way = num(5)
            e = o + num(2)
            f = math.radians(turn)
            R = np.array([[math.cos(f), math.sin(f)], [-math.sin(f), math.cos(f)]])
            q = R @ (p - e) / 2
            rx, ry = abs(rx) or 1e-9, abs(ry) or 1e-9
            k = max(1.0, math.hypot(q[0] / rx, q[1] / ry))
            rx, ry = rx * k, ry * k
            m = math.sqrt(max(0, (rx * ry) ** 2 - (rx * q[1]) ** 2 - (ry * q[0]) ** 2) / max(1e-12, (rx * q[1]) ** 2 + (ry * q[0]) ** 2)) * (-1 if large == way else 1)
            h = np.array([m * rx * q[1] / ry, -m * ry * q[0] / rx])
            mid = R.T @ h + (p + e) / 2
            t0, t1 = (math.atan2((s * q[1] - h[1]) / ry, (s * q[0] - h[0]) / rx) for s in (1, -1))
            d = t1 - t0
            d += TAU if way and d < 0 else -TAU if not way and d > 0 else 0
            for k in range(1, steps * 2 + 1):
                t = t0 + d * k / (steps * 2)
                cur.append(tuple(mid + R.T @ (rx * math.cos(t), ry * math.sin(t))))
            p = e
        ctrl = last
    if len(cur) > 2:
        shapes.append(cur)
    A = np.concatenate([np.array(s) for s in shapes])
    lo, hi = A.min(0), A.max(0)
    k, mid = (size / (hi[0] - lo[0]), (lo + hi) / 2) if size else (1.0, np.zeros(2))
    return [_clean([((x - mid[0]) * k, -(z - mid[1]) * k) for x, z in s]) for s in shapes]


def _clean(points, least=1e-7):
    out = []
    for p in points:
        if not out or math.dist(p, out[-1]) > least:
            out.append(p)
    if len(out) > 2 and math.dist(out[0], out[-1]) <= least:
        out.pop()
    return out


def rounded(width, height, r=0.0, n=8, centre=(0, 0)):
    """The outline of a rectangle with round corners. r: one radius, or four: top right, top left, bottom left, bottom right."""
    R = [r] * 4 if not hasattr(r, '__len__') else r
    out = []
    for k, (sx, sz) in enumerate(((1, 1), (-1, 1), (-1, -1), (1, -1))):
        q = min(R[k], width / 2, height / 2)
        for j in range(n + 1 if q > 0 else 1):
            a = math.radians(90 * k + (90 * j / n if q > 0 else 45))
            out.append((centre[0] + sx * (width / 2 - q) + q * math.cos(a), centre[1] + sz * (height / 2 - q) + q * math.sin(a)))
    return _clean(out)


def circle(r, n=48, centre=(0, 0)):
    """A round outline; with few sides (n=6) a polygon."""
    return [(centre[0] + r * math.cos(TAU * i / n), centre[1] + r * math.sin(TAU * i / n)) for i in range(n)]


def fillet(points, r, n=6):
    """Rounds the corners of an outline. r: one radius, or one for each point."""
    out, m = [], len(points)
    for i in range(m):
        a, b, c = (np.array(points[(i + k) % m], float) for k in (-1, 0, 1))
        q = r[i] if hasattr(r, '__len__') else r
        u, v = a - b, c - b
        lu, lv = np.linalg.norm(u), np.linalg.norm(v)
        u, v = u / max(lu, 1e-9), v / max(lv, 1e-9)
        half = math.acos(max(-1, min(1, float(u @ v)))) / 2
        if q <= 0 or half < .02 or half > math.pi / 2 - .02:
            out.append(tuple(b))
            continue
        d = min(q / math.tan(half), lu * .49, lv * .49)
        p0, p1 = b + u * d, b + v * d
        for k in range(n + 1):
            t = k / n
            w = 1 / max(1e-6, math.sin(half))   # A near circle by a rational curve.
            s = math.sin(half)
            den = (1 - t) ** 2 + 2 * s * t * (1 - t) + t * t
            out.append(tuple(((1 - t) ** 2 * p0 + 2 * s * t * (1 - t) * b + t * t * p1) / den))
            del w
    return _clean(out)


# ---------------------------------------------------------------- bodies

def _grid(name, rings, mat, closed=False, caps=True, angle=50, parent=None):
    """A skin over rings of equally many points."""
    n, m = len(rings[0]), len(rings)
    verts = [tuple(p) for r in rings for p in r]
    faces = [(j * n + i, j * n + (i + 1) % n, ((j + 1) % m) * n + (i + 1) % n, ((j + 1) % m) * n + i) for j in range(m if closed else m - 1) for i in range(n)]
    if caps and not closed:
        faces += [tuple(range(n))[::-1], tuple((m - 1) * n + i for i in range(n))]
    o = cine.mesh_object(name, verts, faces, mat, parent=parent)
    _outward(o)
    _shade(o, angle)
    return o


def _outward(o):
    bm = bmesh.new()
    bm.from_mesh(o.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=1e-7)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    if bm.calc_volume(signed=True) < 0:
        bmesh.ops.reverse_faces(bm, faces=bm.faces[:])
    bm.to_mesh(o.data)
    bm.free()
    o.data.update()


def _shade(o, angle=50):
    if not len(o.data.polygons):
        return
    with bpy.context.temp_override(object=o, active_object=o, selected_objects=[o], selected_editable_objects=[o]):
        bpy.ops.object.shade_smooth_by_angle(angle=math.radians(angle))


def _frames(P, closed=False):
    """Along a path: where it goes, and two directions across it that never spin. The first keeps to world x where it can."""
    P = np.array(P, float)
    T = np.roll(P, -1, 0) - np.roll(P, 1, 0) if closed else np.gradient(P, axis=0)
    T /= np.maximum(np.linalg.norm(T, axis=1, keepdims=True), 1e-12)
    mean = np.abs(T).mean(0)
    x = np.array((1.0, 0, 0)) if mean[0] < .8 else np.array((0, 1.0, 0))
    u = x - (x @ T[0]) * T[0]
    U = [u / np.linalg.norm(u)]
    for i in range(1, len(P)):
        u = U[-1] - (U[-1] @ T[i]) * T[i]
        U.append(u / max(np.linalg.norm(u), 1e-12))
    U = np.array(U)
    if closed:   # What the frame has turned by at the end is spread along the way.
        a, b = U[-1] - (U[-1] @ T[0]) * T[0], U[0]
        slip = math.atan2(float(np.cross(a, b) @ T[0]), float(a @ b))
        for i in range(len(P)):
            U[i] = Matrix.Rotation(slip * i / len(P), 3, Vector(T[i])) @ Vector(U[i])
    V = np.cross(T, U)
    if not closed and V[:, 2].mean() < -.3:   # Height grows upwards.
        V = -V
    return T, U, V


def _superellipse(n, power):
    a = np.linspace(0, TAU, n, endpoint=False)
    c, s = np.cos(a), np.sin(a)
    r = (np.abs(c) ** power + np.abs(s) ** power) ** (-1 / power)
    return np.stack([r * c, r * s], 1) / 2


def _resample(points, n):
    """An outline as n points spread evenly, corners kept."""
    P = np.array(_clean(list(points)), float)
    if len(P) >= n:
        return P
    Q = np.vstack([P, P[:1]])
    L = np.linalg.norm(np.diff(Q, axis=0), axis=1)
    k = np.maximum(1, np.floor(L / L.sum() * n).astype(int))
    while k.sum() < n:
        k[(L / k).argmax()] += 1
    while k.sum() > n:
        k[np.where(k > 1, -L / k, -1e9).argmax()] -= 1
    return np.array([Q[i] + (Q[i + 1] - Q[i]) * j / k[i] for i in range(len(P)) for j in range(k[i])])


def loft(name, sections, mat=None, profile=None, sides=64, steps=8, dome=0.0, soft=True, parent=None):
    """A smooth body through cross-sections: car and boat hulls, bottles, tools, limbs, handles, fuselages, shoes.
    sections: (x, y, z, width, height[, square[, roll]]) one after the other along the body. square: 2 is an ellipse, 4 a soft
    rectangle, 10 nearly sharp, 1.4 a diamond; roll in degrees. Width lies along world x (along y for a body that runs along x),
    height across it. profile: your own outline for all sections instead, from outline(), rounded() or [(x, z), ...]. dome: how
    round the ends are, 0 flat, 1 half a ball. soft=False: straight between the sections."""
    S = np.array([(*s, *((2.0, 0.0)[len(s) - 5:] if len(s) < 7 else ())) for s in sections], float)
    if soft and len(S) > 2:
        S = np.array(smooth([tuple(s) for s in S], steps))
    S[:, 3:5] = np.maximum(S[:, 3:5], 1e-5)
    S[:, 5] = np.clip(S[:, 5], .6, 40)
    T, U, V = _frames(S[:, :3])
    if dome:
        ends = []
        for i, sign in ((0, -1), (-1, 1)):
            far = min(S[i, 3], S[i, 4]) / 2 * dome
            a = np.radians([25, 45, 62, 76, 86])
            q = np.repeat(S[i:i + 1] if i == 0 else S[-1:], len(a), 0)
            q[:, :3] += sign * T[i] * (far * np.sin(a))[:, None]
            q[:, 3:5] *= np.cos(a)[:, None]
            ends.append((q[::-1] if i == 0 else q, np.repeat(U[i][None], len(a), 0), np.repeat(V[i][None], len(a), 0)))
        S, U, V = (np.concatenate([ends[0][k], M, ends[1][k]]) for k, M in enumerate((S, U, V)))
    own = None
    if profile is not None:
        own = np.array(profile[0] if hasattr(profile[0][0], '__len__') else profile, float)
        own = (own - (own.min(0) + own.max(0)) / 2) / (own.max(0) - own.min(0))
        own = _resample(own, sides)
    rings = []
    for s, u, v in zip(S, U, V):
        q = (own if own is not None else _superellipse(sides, s[5])) * s[3:5]
        a = math.radians(s[6])
        q = q @ np.array([[math.cos(a), math.sin(a)], [-math.sin(a), math.cos(a)]])
        rings.append(s[:3] + q[:, :1] * u + q[:, 1:] * v)
    return _grid(name, rings, mat, parent=parent)


def sweep(name, path, profile=None, mat=None, closed=False, soft=True, steps=8, sides=20, twist=0.0, dome=True, parent=None):
    """A shape pulled along a path: pipes, frames, cables, handles, rails, mouldings, horns. path: (x, y, z, radius) for round ones,
    thicker and thinner as you like; or (x, y, z[, scale]) with profile, an outline in metres. closed: a loop. soft: a curve through
    the points, else straight pieces. twist: degrees in all."""
    P = np.array(path, float)
    round_ = profile is None
    if P.shape[1] == 3:
        if round_:
            raise ValueError(f'{name}: a round sweep needs (x, y, z, radius) in every point of the path')
        P = np.c_[P, np.ones(len(P))]
    if soft and len(P) > 2:
        P = np.array(smooth([tuple(p) for p in P], steps, closed))
    if round_:
        P[:, 3] = np.maximum(P[:, 3], 1e-5)
    T, U, V = _frames(P[:, :3], closed)
    q = _superellipse(sides, 2) * 2 if round_ else np.array(profile[0] if hasattr(profile[0][0], '__len__') else profile, float)
    if round_ and dome and not closed:
        extra = []
        for i, sign in ((0, -1), (-1, 1)):
            a = np.radians([30, 55, 75, 86])
            e = np.repeat(P[i][None], len(a), 0)
            e[:, :3] += sign * T[i] * (P[i, 3] * np.sin(a))[:, None]
            e[:, 3] *= np.cos(a)
            extra.append((e[::-1] if i == 0 else e, np.repeat(U[i][None], len(a), 0), np.repeat(V[i][None], len(a), 0)))
        P, U, V = (np.concatenate([extra[0][k], M, extra[1][k]]) for k, M in enumerate((P, U, V)))
    rings = []
    for i, (p, u, v) in enumerate(zip(P, U, V)):
        a = math.radians(twist * i / max(1, len(P) - (0 if closed else 1)))
        r = q @ np.array([[math.cos(a), math.sin(a)], [-math.sin(a), math.cos(a)]]) * p[3]
        rings.append(p[:3] + r[:, :1] * u + r[:, 1:] * v)
    return _grid(name, rings, mat, closed, angle=50 if round_ else 40, parent=parent)


def turned(name, profile, mat=None, smooth_=None, sides=96, parent=None, **more):
    """Turned on a lathe round z: cups, lamps, wheels, knobs, bottles, chess pieces. profile: (radius, height) from the bottom up; begin
    and end at radius 0 for a solid, or go down again inside for a vessel with a wall. smooth=True: a soft curve through the points."""
    soft = more.pop('smooth', smooth_)
    if more:
        raise TypeError(f'turned() does not know {", ".join(more)}')
    P = [tuple(p) for p in profile]
    if soft:
        P = [(max(0.0, r), z) for r, z in globals()['smooth'](P, 8)]
    a = np.linspace(0, TAU, sides, endpoint=False)
    verts, rings = [], []
    for r, z in P:
        if r < 1e-7:
            rings.append([len(verts)])
            verts.append((0, 0, z))
        else:
            rings.append(list(range(len(verts), len(verts) + sides)))
            verts += [(r * math.cos(q), r * math.sin(q), z) for q in a]
    faces = []
    for p, q in zip(rings, rings[1:]):
        for i in range(sides):
            j = (i + 1) % sides
            f = [p[i % len(p)], p[j % len(p)], q[j % len(q)], q[i % len(q)]]
            f = list(dict.fromkeys(f))
            if len(f) > 2:
                faces.append(f)
    for r in (rings[0], rings[-1]):
        if len(r) > 1 and not (len(rings) > 2 and math.dist(P[0], P[-1]) < 1e-6):
            faces.append(r[::-1] if r is rings[0] else r)
    o = cine.mesh_object(name, verts, faces, mat, parent=parent)
    _outward(o)
    _shade(o, 40)
    return o


def plate(name, outlines, thick, mat=None, edge=None, flat=False, loc=(0, 0, 0), parent=None):
    """A plate cut from outlines [(x, z), ...]; outlines inside others become holes. It stands facing -y, or lies on the ground with
    flat=True. edge: how wide its edges are rounded."""
    shapes = [outlines] if not hasattr(outlines[0][0], '__len__') else outlines
    edge = min(thick * .3, .004) if edge is None else edge
    o = cine.slab(name, [_clean(list(s)) for s in shapes], thick, mat, max(1e-5, edge), parent, 3)
    if flat:
        o.data.transform(Matrix.Rotation(math.radians(-90), 4, 'X'))
        o.data.transform(Matrix.Translation((0, 0, thick / 2)))
    _outward(o)
    o.location = loc
    return o


def block(name, size, mat=None, edge=None, loc=(0, 0, 0), square=None, parent=None):
    """A box with rounded edges, loc is its centre. edge: the radius; the default is right for something machine-made."""
    edge = min(size) * .06 if edge is None else edge
    o = cine.box(name, size, loc, mat, 0, parent)
    if edge > 0:
        soften(o, min(edge, min(size) * .49), 4)
    return o


def sheet(name, grid, thick=0.002, mat=None, steps=6, edge=True, parent=None):
    """A curved skin through a net of points: car panels, sails, seats, petals, saddles, visors, leaves. grid: rows of (x, y, z), all of
    the same length, at least 2 by 2. thick: how thick it is, on its inner side."""
    G = np.array(grid, float)
    rows = np.array([smooth([tuple(p) for p in r], steps) for r in G])
    full = np.array([smooth([tuple(p) for p in rows[:, j]], steps) for j in range(rows.shape[1])])
    n, m = full.shape[:2]
    faces = [(i * m + j, i * m + j + 1, (i + 1) * m + j + 1, (i + 1) * m + j) for i in range(n - 1) for j in range(m - 1)]
    o = cine.mesh_object(name, full.reshape(-1, 3), faces, mat, smooth=True, parent=parent)
    if thick:
        s = o.modifiers.new('thick', 'SOLIDIFY')
        s.thickness, s.offset, s.use_even_offset = thick, -1, True
        if edge:
            soften(o, thick * .4, 2, 40)
    return o


class Clay:
    """Sculpting: put balls, limbs and blocks together and they melt into one skin. For animals, characters, hands, statues, food,
    rocks, soft and cast things, and for smooth joints between parts.

        c = Clay(detail=.006, blend=.03)                       # metres: the finest feature, and how softly things melt together
        c.ball((0, 0, .5), (.16, .22, .15), colour='#c8641e')  # centre, radii along x, y, z
        c.limb([(.08, -.1, .4, .05), (.09, -.12, .2, .035), (.09, -.13, .03, .03)], mirror=True)   # points with radii, both sides
        c.ball((.05, -.24, .6), .02, cut=True, mirror=True)    # take away
        fox = c.mesh('fox', model.stuff('fur'))                # later parts paint over earlier ones, with soft edges
    """

    def __init__(self, detail=.01, blend=.02):
        self.detail, self.blend, self.parts = detail, blend, []

    def _add(self, f, lo, hi, blend, cut, colour, mirror):
        b = self.blend if blend is None else blend
        self.parts.append((f, np.array(lo, float), np.array(hi, float), max(b, 1e-6), cut, cine.rgb(colour)[:3] if colour else None))
        if mirror:
            m = np.array((-1.0, 1, 1))
            self.parts.append((lambda p: f(p * m), np.array((-hi[0], lo[1], lo[2]), float), np.array((-lo[0], hi[1], hi[2]), float), max(b, 1e-6), cut, cine.rgb(colour)[:3] if colour else None))
        return self

    def ball(self, at, r, turn=(0, 0, 0), blend=None, cut=False, colour=None, mirror=False):
        """A ball or an egg: r one radius or three, turned by degrees round x, y and z."""
        r = np.array([r] * 3 if not hasattr(r, '__len__') else r, float)
        at, M = np.array(at, float), _turn(turn)

        def f(p):
            q = (p - at) @ M
            k = np.linalg.norm(q / r, axis=-1)
            g = np.linalg.norm(q / (r * r), axis=-1)
            return np.where(g > 1e-9, k * (k - 1) / np.maximum(g, 1e-9), -r.min())
        e = r.max()
        return self._add(f, at - e, at + e, blend, cut, colour, mirror)

    def limb(self, points, soft=True, blend=None, cut=False, colour=None, mirror=False, flat=1.0):
        """A limb, neck, tail, finger or root: (x, y, z, radius) from one end to the other. flat < 1 presses it flat along y."""
        P = np.array(smooth(points, 6) if soft and len(points) > 2 else points, float)
        A, B = P[:-1], P[1:]
        s = np.array((1, 1 / flat, 1))

        def f(p):
            best = None
            for a, b in zip(A, B):
                pa, ba = (p - a[:3]) * s, (b - a)[:3] * s
                h = np.clip((pa @ ba) / max(1e-12, ba @ ba), 0, 1)
                d = np.linalg.norm(pa - h[..., None] * ba, axis=-1) - (a[3] + (b[3] - a[3]) * h)
                best = d if best is None else np.minimum(best, d)
            return best * min(1, flat)
        r = P[:, 3:].max()
        return self._add(f, P[:, :3].min(0) - r, P[:, :3].max(0) + r, blend, cut, colour, mirror)

    def block(self, at, size, turn=(0, 0, 0), round_=None, blend=None, cut=False, colour=None, mirror=False):
        """A box with rounded edges."""
        h, at, M = np.array(size, float) / 2, np.array(at, float), _turn(turn)
        r = min(h) * .25 if round_ is None else min(round_, min(h) * .99)

        def f(p):
            q = np.abs((p - at) @ M) - (h - r)
            return np.linalg.norm(np.maximum(q, 0), axis=-1) + np.minimum(q.max(-1), 0) - r
        e = np.linalg.norm(h)
        return self._add(f, at - e, at + e, blend, cut, colour, mirror)

    def disc(self, at, r, height, turn=(0, 0, 0), round_=0.0, blend=None, cut=False, colour=None, mirror=False):
        """A cylinder that stands along z before it is turned; r one radius, or (bottom, top) for a cone."""
        at, M = np.array(at, float), _turn(turn)
        r0, r1 = r if hasattr(r, '__len__') else (r, r)

        def f(p):
            q = (p - at) @ M
            wide = r0 + (r1 - r0) * np.clip(q[..., 2] / height + .5, 0, 1)
            d = np.stack([np.linalg.norm(q[..., :2], axis=-1) - wide + round_, np.abs(q[..., 2]) - height / 2 + round_], -1)
            return np.linalg.norm(np.maximum(d, 0), axis=-1) + np.minimum(d.max(-1), 0) - round_
        e = math.hypot(max(r0, r1), height / 2)
        return self._add(f, at - e, at + e, blend, cut, colour, mirror)

    def ring(self, at, r, thick, turn=(0, 0, 0), blend=None, cut=False, colour=None, mirror=False):
        """A ring round z before it is turned: r to the middle of its tube, thick the radius of the tube."""
        at, M = np.array(at, float), _turn(turn)

        def f(p):
            q = (p - at) @ M
            return np.hypot(np.linalg.norm(q[..., :2], axis=-1) - r, q[..., 2]) - thick
        return self._add(f, at - r - thick, at + r + thick, blend, cut, colour, mirror)

    def mesh(self, name='sculpture', mat=None, rough=0.0, seed=1, soft=1, parent=None):
        """The skin of it all. rough: how far the surface wanders, in metres, for hand-made and natural things."""
        import openvdb
        solid = [p for p in self.parts if not p[4]]
        if not solid:
            raise ValueError('Clay is empty: add a ball, limb or block first')
        h = self.detail
        pad = max(p[3] for p in self.parts) + 4 * h
        lo, hi = np.min([p[1] for p in solid], 0) - pad, np.max([p[2] for p in solid], 0) + pad
        n = np.ceil((hi - lo) / h).astype(int) + 1
        if n.prod() > 60e6:
            raise ValueError(f'{name}: detail={h} is too fine for something {(hi - lo).max():.2f} m large: use {((hi - lo).prod() / 40e6) ** (1 / 3):.4f} or build it in parts')
        big = 6 * pad
        D = np.full(n, big, np.float32)
        C, tone = None, [p for p in self.parts if p[5] is not None]
        axes = [lo[k] + h * np.arange(n[k]) for k in range(3)]
        for f, a, b, k, cut, colour in self.parts:
            i0 = np.clip(np.floor((a - pad - lo) / h).astype(int), 0, n)
            i1 = np.clip(np.ceil((b + pad - lo) / h).astype(int) + 1, 0, n)
            if (i1 <= i0).any():
                continue
            box = tuple(slice(p, q) for p, q in zip(i0, i1))
            p = np.stack(np.meshgrid(*[axes[j][box[j]] for j in range(3)], indexing='ij'), -1)
            d = f(p.reshape(-1, 3)).reshape(p.shape[:3]).astype(np.float32)
            old = D[box]
            if cut:   # Smoothly less.
                q = np.clip(.5 - .5 * (old + d) / k, 0, 1)
                D[box] = old + (-d - old) * q + k * q * (1 - q)
            else:
                q = np.clip(.5 + .5 * (old - d) / k, 0, 1)
                D[box] = old + (d - old) * q - k * q * (1 - q)
        grid = openvdb.FloatGrid(big)
        grid.copyFromArray(D)
        grid.transform = openvdb.createLinearTransform(h)
        pts, tris, quads = _quads(grid)
        pts = pts + lo
        if tone:   # Later parts paint over earlier ones, softly at their edges.
            C = np.tile(np.array(tone[0][5]), (len(pts), 1))
            for f, a, b, k, cut, colour in self.parts:
                if colour is None:
                    continue
                near = np.flatnonzero(((pts > a - pad) & (pts < b + pad)).all(1))
                d = np.abs(f(pts[near])) if cut else np.maximum(f(pts[near]), 0)
                q = np.exp(-(d / max(k * .5, h)) ** 2)[:, None]
                C[near] = C[near] * (1 - q) + q * np.array(colour)
        o = cine.mesh_object(name, pts, [tuple(q) for q in tris] + [tuple(q) for q in quads], mat, smooth=True, parent=parent)
        if C is not None and len(o.data.vertices) == len(C):
            at = o.data.color_attributes.new('paint', 'FLOAT_COLOR', 'POINT')
            at.data.foreach_set('color', np.c_[C, np.ones(len(C))].astype(np.float32).reshape(-1))
        _outward(o)
        for q in o.data.polygons:
            q.use_smooth = True
        if soft:
            m = o.modifiers.new('even', 'SMOOTH')
            m.factor, m.iterations = .5, 2 * int(soft)
        if rough:
            from mathutils import noise
            v = o.data.vertices
            size = (hi - lo).max()
            for q in v:
                p = Vector(q.co) * (9 / size) + Vector((seed, 0, 0))
                q.co += q.normal * rough * (noise.fractal(p, .9, 2.1, 5) + .4 * noise.fractal(p * 5, .8, 2, 3))
        return o


def _quads(grid):
    got = grid.convertToQuads(0.0)
    if len(got) == 2:
        return np.array(got[0]), np.empty((0, 3), int), np.array(got[1])
    return tuple(np.array(q) for q in got)


def _turn(deg):
    x, y, z = (math.radians(d) for d in deg)
    return np.array(Matrix.Rotation(z, 3, 'Z') @ Matrix.Rotation(y, 3, 'Y') @ Matrix.Rotation(x, 3, 'X'))


def fur(o, length=.02, count=90000, thick=None, lie=(0, 1, -.25), lay=.72, wild=.22, wave=.0, where=None, mat=None, shine=.35, seed=1):
    """Grows a real coat of single hairs on an object: animals, plush, carpets, brushes, grass on a roof, moss. The hairs take the colours
    that Clay was painted with, a little uneven. length in metres, or a function of (x, y, z) that gives it, 0 for bare places; lie: the
    way they are combed, from head to tail and down; lay: 0 stands up, 1 lies flat; wild: disorder; wave: how curly. where: a function
    of (x, y, z) that says how thick they stand, 0 to 1. Returns the coat, which belongs to the object."""
    bpy.context.view_layer.update()
    ev = o.evaluated_get(bpy.context.evaluated_depsgraph_get())
    me = ev.to_mesh()
    me.calc_loop_triangles()
    n = len(me.vertices)
    co, no = np.empty(n * 3), np.empty(n * 3)
    me.vertices.foreach_get('co', co)
    me.vertices.foreach_get('normal', no)
    co, no = co.reshape(-1, 3), no.reshape(-1, 3)
    tri = np.empty(len(me.loop_triangles) * 3, int)
    me.loop_triangles.foreach_get('vertices', tri)
    tri = tri.reshape(-1, 3)
    paint = None
    if (at := me.color_attributes.get('paint')) is not None and at.domain == 'POINT':
        paint = np.empty(n * 4)
        at.data.foreach_get('color', paint)
        paint = paint.reshape(-1, 4)[:, :3]
    ev.to_mesh_clear()
    rng = np.random.default_rng(seed)
    area = np.linalg.norm(np.cross(co[tri[:, 1]] - co[tri[:, 0]], co[tri[:, 2]] - co[tri[:, 0]]), axis=1)
    f = tri[rng.choice(len(tri), int(count), p=area / area.sum())]
    b = rng.random((len(f), 3))
    b = -np.log(b)
    b /= b.sum(1, keepdims=True)
    mix = lambda A: (A[f] * b[..., None]).sum(1)
    root, up = mix(co), mix(no)
    up /= np.maximum(np.linalg.norm(up, axis=1, keepdims=True), 1e-9)
    long_ = np.array([length(*p) for p in root]) if callable(length) else np.full(len(root), float(length))
    keep = long_ > 1e-5
    if where:
        keep &= rng.random(len(root)) < np.array([where(*p) for p in root])
    root, up, long_, f, b = root[keep], up[keep], long_[keep], f[keep], b[keep]
    N = len(root)
    if not N:
        raise ValueError(f'fur on {o.name}: no hair is left; look at length= and where=')
    long_ = long_ * rng.uniform(.72, 1.12, N)
    comb = np.array(lie, float) / np.linalg.norm(lie)
    # Hair grows in tufts: neighbours share most of their disorder.
    from mathutils import noise
    size = float(np.median(long_)) * 1.3
    tuft = np.array([tuple(noise.noise_vector(Vector(p) / size)) for p in root])
    side = comb + tuft * wild * 1.6 + rng.normal(0, wild * .38, (N, 3))
    side -= up * (side * up).sum(1, keepdims=True)
    side /= np.maximum(np.linalg.norm(side, axis=1, keepdims=True), 1e-9)
    K = 6 if not wave else 14
    t = np.linspace(0, 1, K)
    lean = lay * (.35 + .65 * np.sin(np.clip(t * 1.4, 0, 1) * math.pi / 2))   # It leaves the skin upwards and bends over.
    step = up[:, None] * (1 - lean)[None, :, None] + side[:, None] * lean[None, :, None]
    step /= np.linalg.norm(step, axis=2, keepdims=True)
    P = root[:, None] + np.concatenate([np.zeros((N, 1, 3)), np.cumsum(step[:, 1:], 1)], 1) * (long_ / (K - 1))[:, None, None]
    P[:, 1:] += (tuft * wild)[:, None] * (long_[:, None] * t[1:] ** 2)[..., None] * .5
    if wave:
        across = np.cross(up, side)
        turn = rng.uniform(0, TAU, N)[:, None] * .3 + t[None] * TAU * (1.2 + wave * 3)
        P += (across[:, None] * np.cos(turn)[..., None] + up[:, None] * np.sin(turn)[..., None]) * (long_[:, None] * wave * .16 * t[None] ** .6)[..., None]
    thick = thick or min(float(np.median(long_)) * .016, .0006)
    cu = bpy.data.hair_curves.new('fur')
    cu.add_curves([K] * N)
    cu.attributes['position'].data.foreach_set('vector', P.astype(np.float32).reshape(-1))
    r = cu.attributes.get('radius') or cu.attributes.new('radius', 'FLOAT', 'POINT')
    r.data.foreach_set('value', np.tile(thick * (1 - .85 * t ** 1.5), N).astype(np.float32))
    C = mix(paint) if paint is not None and len(paint) == n else None
    if C is not None:
        C = C if len(C) == N else (paint[f] * b[..., None]).sum(1)
        shade = np.clip(rng.normal(1, .16, N) * (1 + .25 * tuft[:, 0]), .45, 1.7)[:, None]
        a = cu.attributes.new('paint', 'FLOAT_COLOR', 'CURVE')
        a.data.foreach_set('color', np.c_[np.clip(C * shade, 0, 1), np.ones(N)].astype(np.float32).reshape(-1))
    if mat is None:
        mat, q, p, out = cine.material('fur strands')
        q.n.remove(p)
        info = q.add('ShaderNodeHairInfo').outputs['Intercept']
        col = q.add('ShaderNodeAttribute', attribute_name='paint').outputs['Color'] if C is not None else cine.rgb('#8a6038')
        col = q.mix(q.math('MULTIPLY', info, .35), q.mix(.25, col, (.10, .06, .04, 1)), q.mix(.12, col, (1, .96, .9, 1)))
        h = q.add('ShaderNodeBsdfHairPrincipled', {'Color': col, 'Roughness': .62 - .3 * shine, 'Radial Roughness': .72, 'Coat': 0.0 + .3 * shine}, model='CHIANG', parametrization='COLOR')
        q.l.new(h.outputs[0], out.inputs['Surface'])
    cu.materials.append(mat)
    coat = cine.link(bpy.data.objects.new(o.name + ' fur', cu))
    coat.matrix_world = o.matrix_world.copy()
    keep_ = coat.matrix_world.copy()
    coat.parent = o
    bpy.context.view_layer.update()
    coat.matrix_world = keep_
    return coat


# ---------------------------------------------------------------- changing what is there

def _all(objects):
    out = []
    for o in objects:
        out += _all(o) if isinstance(o, (list, tuple, set)) else [o] if o is not None else []
    return out


def fixed(o):
    """Makes the modifiers and the place of an object part of its mesh."""
    bpy.context.view_layer.update()
    ev = o.evaluated_get(bpy.context.evaluated_depsgraph_get())
    me = bpy.data.meshes.new_from_object(ev, preserve_all_data_layers=True, depsgraph=bpy.context.evaluated_depsgraph_get())
    me.transform(o.matrix_world)
    if o.matrix_world.determinant() < 0:
        me.flip_normals()
    o.modifiers.clear()
    o.data = me
    o.parent = None
    o.matrix_world = Matrix.Identity(4)
    return o


def soften(o, width=None, segments=3, angle=32):
    """Rounds every edge sharper than `angle`. Nothing made by people has perfectly sharp edges; light on them is what looks real."""
    if width is None:
        width = max(o.dimensions) * .006
    m = o.modifiers.new('edge', 'BEVEL')
    m.width, m.segments, m.limit_method, m.angle_limit = width, segments, 'ANGLE', math.radians(angle)
    m.use_clamp_overlap, m.harden_normals, m.miter_outer = True, True, 'MITER_ARC'
    _shade(o, 40)
    return o


def _volume(me):
    bm = bmesh.new()
    bm.from_mesh(me)
    v = bm.calc_volume(signed=True)
    open_ = sum(1 for e in bm.edges if len(e.link_faces) != 2)
    bm.free()
    return v, open_


def _boolean(o, tools, how, edge):
    o = fixed(o)
    was, _ = _volume(o.data)
    size = max(o.dimensions) or 1
    for t in _all(tools):
        fixed(t)
        good = None
        for solver in ('MANIFOLD', 'EXACT', 'FLOAT', 'FAST'):
            m = o.modifiers.new('cut', 'BOOLEAN')
            m.operation, m.object = how, t
            try:
                m.solver = solver
            except TypeError:   # This Blender does not have it.
                o.modifiers.remove(m)
                continue
            if solver == 'EXACT':
                m.use_hole_tolerant = True
            bpy.context.view_layer.update()
            me = bpy.data.meshes.new_from_object(o.evaluated_get(bpy.context.evaluated_depsgraph_get()))
            o.modifiers.remove(m)
            v, holes = _volume(me)
            sane = len(me.polygons) and (v < was * 1.0001 if how != 'UNION' else v > was * .9999) and v > size ** 3 * 1e-9
            if sane and (good is None or holes < good[1]):
                good = (me, holes, v)
            if good and good[1] == 0:
                break
        if not good:
            raise ValueError(f'{o.name}: nothing sensible is left after {how.lower()} with {t.name}. Do they overlap? Is each one closed?')
        o.data, was = good[0], good[2]
        bpy.data.objects.remove(t)
    bm = bmesh.new()
    bm.from_mesh(o.data)
    bmesh.ops.dissolve_degenerate(bm, edges=bm.edges[:], dist=size * 1e-6)
    bm.to_mesh(o.data)
    bm.free()
    _shade(o, 35)
    if edge:
        soften(o, edge, 3, 35)
    return o


def cut(o, *tools, edge=0.0):
    """Takes other objects out of this one: holes, slots, doors, engravings. The tools are used up. edge: rounds the new edges."""
    return _boolean(o, tools, 'DIFFERENCE', edge)


def fuse(name, *objects, edge=0.0):
    """Makes several overlapping solids one solid, so that no inner walls are left."""
    first, *rest = _all(objects)
    o = _boolean(first, rest, 'UNION', edge)
    o.name = name
    return o


def common(o, *tools, edge=0.0):
    """Keeps only what lies in all of them."""
    return _boolean(o, tools, 'INTERSECT', edge)


def hollow(o, wall, open_=(0, 0, 1)):
    """Makes a solid a vessel or a housing with walls of this thickness, open on the side that points this way (None: closed)."""
    o = fixed(o)
    if open_ is not None:
        d = Vector(open_).normalized()
        top = max(v.co.dot(d) for v in o.data.vertices)
        size = max(o.dimensions)
        bm = bmesh.new()
        bm.from_mesh(o.data)
        off = [f for f in bm.faces if f.normal.dot(d) > .7 and f.calc_center_median().dot(d) > top - size * .02]
        bmesh.ops.delete(bm, geom=off, context='FACES')
        bm.to_mesh(o.data)
        bm.free()
    m = o.modifiers.new('wall', 'SOLIDIFY')
    m.thickness, m.offset, m.use_even_offset, m.use_rim = wall, -1, True, True
    return fixed(o)


def mirror(*objects, axis='x', at=0.0):
    """Copies of parts on the other side of the middle. Returns the copies."""
    k, out = 'xyz'.index(axis), []
    for o in _all(objects):
        n = o.copy()
        n.data = o.data.copy()
        cine.link(n)
        fixed(n)
        M = Matrix.Translation([2 * at if j == k else 0 for j in range(3)]) @ Matrix.Scale(-1, 4, [float(j == k) for j in range(3)])
        n.data.transform(M)
        n.data.flip_normals()
        out.append(n)
    return out if len(out) != 1 else out[0]


def ring(o, count, axis='z', centre=(0, 0, 0), turn=360.0):
    """Repeats a part round an axis: spokes, bolts, petals, numerals. Returns all of them, the first is the part itself."""
    fixed(o)
    out, full = [o], abs(turn) >= 359.9
    for i in range(1, count):
        n = cine.link(bpy.data.objects.new(o.name, o.data))
        n.matrix_world = Matrix.Translation(centre) @ Matrix.Rotation(math.radians(turn) * i / (count if full else count - 1), 4, axis.upper()) @ Matrix.Translation(-Vector(centre))
        out.append(n)
    return out


def row(o, count, step):
    """Repeats a part `count` times, each `step` (x, y, z) further. Returns all of them."""
    fixed(o)
    out = [o]
    for i in range(1, count):
        n = cine.link(bpy.data.objects.new(o.name, o.data))
        n.location = Vector(step) * i
        out.append(n)
    return out


def along(o, path, count, soft=True, closed=False, turn=0.0):
    """Repeats a part along a path, its -y side ahead: chain links, stitches, studs, fence posts, scales. The part is made round
    (0, 0, 0). turn: degrees that every next one is rolled further, 90 for a chain."""
    P = np.array(smooth(path, 24, closed) if soft and len(path) > 2 else path, float)[:, :3]
    if closed:
        P = np.vstack([P, P[:1]])
    L = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
    T, U, V = _frames(P)
    want = np.linspace(0, L[-1], count, endpoint=not closed)
    out = []
    for i, s in enumerate(want):
        at = np.array([np.interp(s, L, P[:, k]) for k in range(3)])
        j = min(int(np.searchsorted(L, s)), len(P) - 1)
        M = Matrix(np.stack([U[j], -T[j], np.cross(U[j], -T[j])], 1).tolist()).to_4x4()
        n = o if i == 0 else cine.link(bpy.data.objects.new(o.name, o.data))
        for m in (o.modifiers if i else ()):
            q = n.modifiers.new(m.name, m.type)
            for p in m.bl_rna.properties:
                if not p.is_readonly and p.identifier not in ('name', 'type'):
                    try:
                        setattr(q, p.identifier, getattr(m, p.identifier))
                    except (AttributeError, TypeError):
                        pass
        n.matrix_world = Matrix.Translation(at) @ M @ Matrix.Rotation(math.radians(turn * i), 4, 'Y')
        out.append(n)
    return out


def _tree(o):
    ev = o.evaluated_get(bpy.context.evaluated_depsgraph_get())
    me = ev.to_mesh()
    t = BVHTree.FromPolygons([o.matrix_world @ v.co for v in me.vertices], [tuple(p.vertices) for p in me.polygons])
    ev.to_mesh_clear()
    return t


def seat(part, on, at, toward=(0, 0, -1), sink=0.0, spin=0.0):
    """Puts a part on the surface of another, so that nothing floats: looks from the point `at` in a direction, and where it meets the
    surface stands the part, its own z pointing out. The part is made round (0, 0, 0), standing on z = 0. sink: how deep it sits.
    Returns the part."""
    bpy.context.view_layer.update()
    d = Vector(toward).normalized()
    best = None
    for o in _all([on]):
        hit = _tree(o).ray_cast(Vector(at), d)
        if hit[0] is not None and (best is None or hit[3] < best[3]):
            best = hit
    if not best:
        raise ValueError(f'{part.name}: from {tuple(at)} towards {tuple(toward)} there is no surface to sit on')
    n = best[1] if best[1].dot(d) < 0 else -best[1]
    part.matrix_world = Matrix.Translation(best[0] - n * sink) @ n.to_track_quat('Z', 'Y').to_matrix().to_4x4() @ Matrix.Rotation(math.radians(spin), 4, 'Z')
    bpy.context.view_layer.update()
    return part


def groove(o, path, width=.004, depth=.004, closed=False, soft=True):
    """Cuts a line into a surface: gaps between panels, doors, seams, carved patterns. path: points near the surface; they are laid onto it."""
    fixed(o)
    t = _tree(o)
    P = smooth(path, 16, closed) if soft and len(path) > 2 else _between(path, 24, closed)
    on = []
    for p in P:
        h = t.find_nearest(Vector(p[:3]))
        on.append((*(h[0] + h[1] * (width * .5 - depth)), 1.0))
    on = [p for i, p in enumerate(on) if i == 0 or math.dist(p, on[i - 1]) > width * .2]
    tool = sweep('groove', [(*p[:3], width / 2) for p in on], None, None, closed, False, sides=10)
    wide = sweep('groove', [(*p[:3], width / 2) for p in on], None, None, closed, False, sides=10)
    bpy.data.objects.remove(wide)
    return cut(o, tool)


def _between(path, n, closed):
    P = [tuple(p) for p in path] + ([tuple(path[0])] if closed else [])
    out = [tuple(np.array(a) + (np.array(b) - np.array(a)) * k / n) for a, b in zip(P, P[1:]) for k in range(n)]
    return out if closed else out + [P[-1]]


def group(name, *objects, loc=(0, 0, 0), turn=0.0, scale=1.0):
    """One handle for many parts. Give it back from your function, or move and animate it in a scene."""
    root = cine.empty(name)
    for o in _all(objects):
        top = o
        while top.parent:
            top = top.parent
        if top is not root:
            bpy.context.view_layer.update()
            top.parent = root
    root.location, root.rotation_euler, root.scale = loc, (0, 0, math.radians(turn)), (scale,) * 3
    return root


def export(path, objects=None):
    """Writes the model for other programs: .glb (games, web, phones), .fbx, .obj, .stl (3D printing), .usd, .ply. For .glb, .fbx and .usd
    the grain, wear and relief of its materials are baked into pictures first, so it looks the same there."""
    bpy.context.view_layer.update()
    objects = list(objects or bpy.context.scene.objects)
    if os.path.splitext(path)[1].lower() in ('.glb', '.fbx', '.usd'):
        copies = baked(objects)
        if copies:
            try:
                return _write(path, copies)
            finally:
                for o in copies:
                    mesh = o.data
                    bpy.data.objects.remove(o)
                    bpy.data.meshes.remove(mesh)
    return _write(path, [o for o in objects if o.type in ('MESH', 'EMPTY', 'ARMATURE')])


def _patterned(m):
    """Whether a material has patterns that only Blender can work out."""
    if m is None or m.node_tree is None:
        return False
    p = next((n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
    if p is None:
        return False
    links = [p.inputs[k].links[0].from_node for k in ('Base Color', 'Roughness', 'Metallic', 'Normal') if p.inputs[k].is_linked]
    return any(n.type not in ('TEX_IMAGE', 'NORMAL_MAP') for n in links)


def baked(objects, size=2048):
    """Copies of the objects whose materials are pictures instead of patterns; all parts share one set of pictures. Returns [] when there is
    nothing to bake or when bones move the parts."""
    solid = [o for o in objects if o.type in ('MESH', 'CURVE', 'FONT', 'SURFACE', 'META')]
    if any(o.type == 'ARMATURE' for o in objects) or not any(_patterned(s.material) for o in solid for s in o.material_slots):
        return []
    scene, graph, copies, mats, made = bpy.context.scene, bpy.context.evaluated_depsgraph_get(), [], {}, []
    cine.lay_grain(solid)
    for o in solid:
        mesh = bpy.data.meshes.new_from_object(o.evaluated_get(graph), depsgraph=graph)
        if not mesh.polygons:
            bpy.data.meshes.remove(mesh)
            continue
        c = bpy.data.objects.new(o.name + ' ', mesh)
        c.matrix_world = o.matrix_world
        if 'grain' in o:
            c['grain'] = o['grain']
        scene.collection.objects.link(c)
        copies.append(c)
        for i, m in enumerate(mesh.materials):
            if m is not None:
                mesh.materials[i] = mats.setdefault(m, m.copy() if _patterned(m) else m)
        for layer in list(mesh.uv_layers) if all(_patterned(s.material) for s in o.material_slots) else ():
            mesh.uv_layers.remove(layer)
    bake = [c for c in copies if any(m is not None and _patterned(m) for m in c.data.materials)]
    hidden = {o: o.hide_render for o in scene.objects}
    for o in scene.objects:   # The originals stand in the same place and would throw shadows into the corners.
        o.hide_render = o not in copies
        o.select_set(o in bake)
    for c in bake:
        c.data.uv_layers.active = c.data.uv_layers.get('baked') or c.data.uv_layers.new(name='baked')
        c.data.uv_layers.active.active_render = True
    bpy.context.view_layer.objects.active = bake[0]
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=math.radians(66), island_margin=.003)
    bpy.ops.object.mode_set(mode='OBJECT')
    used = [m for m in mats.values() if _patterned(m)]
    pictures = {k: bpy.data.images.new(k, size, size, is_data=k != 'colour') for k in ('colour', 'surface', 'relief')}
    trees = []
    for m in used:
        t = cine.Nodes(m.node_tree)
        p = next(n for n in t.n if n.type == 'BSDF_PRINCIPLED')
        out = next(n for n in t.n if n.type == 'OUTPUT_MATERIAL')
        trees.append((m, t, p, out, t.add('ShaderNodeTexImage'), t.add('ShaderNodeEmission')))
    was = scene.cycles.samples, scene.cycles.use_adaptive_sampling
    cine.use_gpu()
    scene.cycles.samples, scene.cycles.use_adaptive_sampling = 24, False
    for what in ('colour', 'surface', 'relief'):
        for m, t, p, out, tex, glow in trees:
            tex.image, t.n.active = pictures[what], tex
            if what == 'relief':
                t.l.new(p.outputs[0], out.inputs['Surface'])
                continue
            value = lambda k: p.inputs[k].links[0].from_socket if p.inputs[k].is_linked else p.inputs[k].default_value
            source = value('Base Color') if what == 'colour' else t.add('ShaderNodeCombineColor', {0: 1.0, 1: value('Roughness'), 2: value('Metallic')}).outputs[0]
            if isinstance(source, bpy.types.NodeSocket):
                t.l.new(source, glow.inputs[0])
            else:
                glow.inputs[0].default_value = source
            t.l.new(glow.outputs[0], out.inputs['Surface'])
        bpy.ops.object.bake(type='NORMAL' if what == 'relief' else 'EMIT', margin=8, use_clear=True)
        pictures[what].pack()
    scene.cycles.samples, scene.cycles.use_adaptive_sampling = was
    for o, was_hidden in hidden.items():
        o.hide_render = was_hidden
    for m, t, p, out, tex, glow in trees:
        colour, surface, relief = (t.add('ShaderNodeTexImage', image=pictures[k]) for k in ('colour', 'surface', 'relief'))
        parts = t.add('ShaderNodeSeparateColor', {0: surface.outputs[0]})
        t.l.new(colour.outputs[0], p.inputs['Base Color'])
        t.l.new(parts.outputs[1], p.inputs['Roughness'])
        t.l.new(parts.outputs[2], p.inputs['Metallic'])
        t.l.new(t.add('ShaderNodeNormalMap', {'Color': relief.outputs[0]}).outputs[0], p.inputs['Normal'])
        t.l.new(p.outputs[0], out.inputs['Surface'])
        keep, todo = set(), [out]
        while todo:   # Only what the pictures feed stays; exporters stumble over the rest.
            n = todo.pop()
            keep.add(n)
            todo += [k.from_node for i in n.inputs for k in i.links if k.from_node not in keep]
        for n in [n for n in t.n if n not in keep]:
            t.n.remove(n)
    return copies


PRINTED = []   # Files for a printer that this run has written.


def _printed(path, objects):
    """An .stl in millimetres, which is what printers read, and what a printer would complain about."""
    bpy.ops.wm.stl_export(filepath=path, export_selected_objects=True, global_scale=1000.0)
    deps, low, high = bpy.context.evaluated_depsgraph_get(), [1e9] * 3, [-1e9] * 3
    open_, hang, area = 0, 0.0, 0.0
    faces = []
    for o in objects:
        if o.type not in ('MESH', 'CURVE', 'FONT', 'SURFACE'):
            continue
        seen = o.evaluated_get(deps)
        bm = bmesh.new()
        bm.from_mesh(seen.to_mesh())
        bm.transform(o.matrix_world)
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
        bm.normal_update()
        open_ += sum(not e.is_manifold for e in bm.edges)
        for v in bm.verts:
            for i in range(3):
                low[i], high[i] = min(low[i], v.co[i]), max(high[i], v.co[i])
        faces += [(f.calc_area(), f.normal.z, min(v.co.z for v in f.verts), max(v.co.z for v in f.verts)) for f in bm.faces]
        bm.free()
        seen.to_mesh_clear()
    for a, z, under, over in faces:
        area += a
        if z < -.72 and over > low[2] + 3e-4:   # Steeper than 45 degrees over the bed; what lies on it is no overhang.
            hang += a
    size = ' x '.join(f'{(h - w) * 1000:.0f}' for w, h in zip(low, high))
    PRINTED.append(path)
    print(f"studio: {os.path.basename(path)}: {size} mm, {'closed, ready to slice' if not open_ else f'NOT closed: {open_} open or shared edges; join the parts with model.union or model.solid'}, "
          f"{'prints without supports' if hang < area * .004 else f'{hang / area:.0%} of the surface hangs over and needs supports; turn it or slope it to 45 degrees'}")


def _write(path, objects):
    for o in bpy.context.scene.objects:
        o.select_set(o in objects)
    ext = os.path.splitext(path)[1].lower()
    how = {'.glb': lambda: bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True, export_apply=True, export_image_format='JPEG', export_jpeg_quality=92), '.fbx': lambda: bpy.ops.export_scene.fbx(filepath=path, use_selection=True, use_mesh_modifiers=True),
           '.obj': lambda: bpy.ops.wm.obj_export(filepath=path, export_selected_objects=True), '.stl': lambda: _printed(path, objects),
           '.ply': lambda: bpy.ops.wm.ply_export(filepath=path, export_selected_objects=True), '.usd': lambda: bpy.ops.wm.usd_export(filepath=path, selected_objects_only=True)}
    if ext not in how:
        raise ValueError(f'cannot write {ext}; it can: {", ".join(how)}')
    how[ext]()
    return path


def load(path, loc=(0, 0, 0), turn=0.0, height=None):
    """Brings a model that `kit.py model` has saved (models/NAME.blend), or any .glb, .fbx, .obj, .stl, into a scene. Returns its handle."""
    import world
    return world.import_model(path, height, loc, turn)[0]


# ---------------------------------------------------------------- parts that machines are made of

def bolt(d=.006, head='hex', length=None, mat=None, loc=(0, 0, 0)):
    """The head of a bolt or screw with its shank, standing on z = 0, for seat(). d: the thread's diameter. head: 'hex', 'socket',
    'cross', 'slot', 'round'."""
    r, length = d * .9, length or d * 1.5
    if head == 'hex':
        o = common(turned('bolt', [(0, 0), (r * 1.02, 0), (r * 1.02, d * .5), (r * .82, d * .64), (0, d * .64)], mat, sides=48), plate('hex', circle(r, 6), d * 3, None, d * .01, flat=True, loc=(0, 0, -d)))
    else:
        top = [(0, 0), (r, 0), (r, d * .7), (r * .93, d * .8), (0, d * .8)] if head == 'socket' else [(0, 0), (r, 0), (r * .98, d * .12), (r * .75, d * .38), (r * .4, d * .5), (0, d * .53)]
        o = turned('screw', top, mat, sides=48)
        if head == 'socket':
            o = cut(o, plate('key', circle(r * .52, 6), d, None, 1e-5, flat=True, loc=(0, 0, d * .35)))
        elif head in ('cross', 'slot'):
            o = cut(o, *[cine.box('slot', (r * 1.5, r * .24, d) if k else (r * .24, r * 1.5, d), (0, 0, d * .78), None, 0) for k in range(2 if head == 'cross' else 1)])
    shank = turned('shank', [(0, -length), (d * .5, -length), (d * .5, d * .05), (0, d * .05)], mat, sides=24)
    o = fuse('bolt', o, shank)
    soften(o, d * .03, 2, 40)
    o.location = loc
    return o


def spring(r=.01, height=.05, turns=8, wire=.0012, mat=None, ends=True):
    """A coil spring that stands on z = 0. ends: its last turns lie flat."""
    n = int(turns * 28)
    pts = []
    for i in range(n + 1):
        t = i / n * turns
        k = min(1, t / 1.2, (turns - t) / 1.2) if ends else 1
        z = t / turns
        z = z if not ends else z * (1 - .25 * (1 - k))
        pts.append((r * math.cos(TAU * t), r * math.sin(TAU * t), wire + (height - 2 * wire) * i / n, wire))
    return sweep('spring', pts, None, mat, soft=False, sides=12)


def gear(teeth=24, module=.004, thick=.01, bore=.01, mat=None, hub=0.0, holes=0):
    """A spur gear that lies on z = 0: its pitch diameter is teeth * module, so two gears with one module mesh. hub: a raised middle;
    holes: round openings that make it lighter."""
    r, ra, rf = teeth * module / 2, teeth * module / 2 + module, teeth * module / 2 - 1.25 * module
    rb = r * math.cos(math.radians(20))
    inv = lambda q: math.sqrt(max(0, (q / rb) ** 2 - 1)) - math.acos(min(1, rb / q)) if q > rb else 0
    half = math.pi / (2 * teeth) + inv(r)
    pts = []
    for t in range(teeth):
        a = TAU * t / teeth
        flank = [(max(rf, rb * .999) if k == 0 else rb + (ra - rb) * k / 6) for k in range(7)]
        left = [(q, a - half + inv(q)) for q in flank if q >= rf]
        right = [(q, a + half - inv(q)) for q in reversed(flank) if q >= rf]
        step = TAU / teeth
        root0, root1 = (rf, a - half - (0 if rb > rf else 0)), (rf, a + half)
        pts += [root0, *left, *right, root1, (rf, a + step / 2)]
    out = [_clean([(q * math.cos(a), q * math.sin(a)) for q, a in pts], module * 1e-3)]
    if bore:
        out.append(circle(bore / 2, 40))
    if holes:
        inner = max(bore, hub * 1.0) / 2
        mid, big = (inner + rf) / 2, (rf - inner) * .32
        out += [circle(big, 32, (mid * math.cos(TAU * i / holes), mid * math.sin(TAU * i / holes))) for i in range(holes)]
    o = plate('gear', out, thick, mat, min(module * .12, thick * .1), flat=True)
    if hub:
        o = fuse('gear', o, plate('hub', [circle(hub / 2, 48), circle(bore / 2, 40)] if bore else circle(hub / 2, 48), thick * 1.7, None, thick * .06, flat=True))
    return o


def tyre(r=.33, width=.2, rim=.21, mat=None, tread='road', name='tyre'):
    """A tyre round the x axis, centre at (0, 0, 0): outer radius, width, radius of the rim. tread: 'road', 'off-road', 'bicycle', 'slick'."""
    mat = mat or stuff('rubber')
    w, h = width / 2, r - rim
    side = [(rim, -w * .72), (rim + h * .10, -w * .86), (rim + h * .45, -w), (rim + h * .78, -w * .97), (r - h * .07, -w * .82), (r - h * .015, -w * .55), (r, 0)]
    half = side + [(q, -z) for q, z in reversed(side[:-1])]
    inner = [(rim + h * .16, w * .62), (rim + h * .5, w * .80), (r - h * .22, w * .6), (r - h * .16, 0), (r - h * .22, -w * .6), (rim + h * .5, -w * .80), (rim + h * .16, -w * .62)]
    pts = smooth([(q, z, 0) for q, z in half], 5) + smooth([(q, z, 0) for q, z in inner], 4)
    ringed = [(p[0], p[1]) for p in pts]
    a = np.linspace(0, TAU, 144, endpoint=False)
    rings = [[(z, q * math.cos(b), q * math.sin(b)) for q, z in ringed] for b in a]
    o = _grid(name, rings, mat, closed=True, angle=40)
    parts = [o]
    if tread != 'slick':
        lug = {'road': (34, .012, .20, .0), 'off-road': (22, .05, .36, .10), 'bicycle': (56, .02, .5, .03)}[tread]
        count, tall, long_, _ = lug
        size = TAU * r / count
        for s in (-1, 1):
            for lane, (z, wide) in enumerate(((.72, .30), (.36, .26), (.0, .24)) if tread != 'bicycle' else ((.35, .3),)):
                if lane == 2 and s < 0:
                    continue
                drop = h * .07 * (z / .82) ** 2
                q = block('lug', (width * wide, size * (.62 if tread == 'road' else .5), h * tall + .006), mat, width * .008, (s * z * w, 0, r - drop + h * tall / 2 - .003))
                for m in ring(q, count, 'x'):
                    m.matrix_world = Matrix.Rotation(TAU / count * (.5 if (lane + (s > 0)) % 2 else 0), 4, 'X') @ m.matrix_world
                    parts.append(m)
        o = join(name, *parts)
    return o


def wheel(r=.33, width=.2, kind='alloy', spokes=5, rim=None, mat=None, tread='road'):
    """A whole wheel round the x axis, centre at (0, 0, 0), its face to +x. kind: 'alloy', 'steel', 'wire' (bicycle, motorbike, old
    car), 'wood' (cart). Returns a group."""
    rim = rim or r * {'alloy': .70, 'steel': .62, 'wire': .86, 'wood': .93}[kind]
    w = width / 2
    metal = mat or stuff({'alloy': 'aluminium', 'steel': 'painted metal', 'wire': 'chrome', 'wood': 'wood'}[kind])
    parts = [tyre(r, width, rim, None, tread if kind != 'wire' else ('bicycle' if width < .07 else tread))] if kind != 'wood' else [_about_x(turned('iron', [(rim, -w), (r, -w), (r, w), (rim, w), (rim, -w)], stuff('iron')))]
    lip = [(rim * .86, -w * .70), (rim * 1.0, -w * .84), (rim * 1.05, -w * .84), (rim * 1.05, -w * .78), (rim * 1.0, -w * .74), (rim * .93, -w * .4), (rim * .93, w * .4), (rim * 1.0, w * .74), (rim * 1.05, w * .78), (rim * 1.05, w * .84), (rim * 1.0, w * .84), (rim * .90, w * .72), (rim * .885, 0), (rim * .86, -w * .70)]
    if kind == 'wood':
        lip = [(rim * .84, -w * .8), (rim, -w * .8), (rim, w * .8), (rim * .84, w * .8), (rim * .84, -w * .8)]
    parts.append(soften(_about_x(turned('rim', lip, metal)), rim * .006, 2))
    hub = rim * {'alloy': .20, 'steel': .28, 'wire': .10, 'wood': .17}[kind]
    if kind == 'alloy':
        s = loft('spoke', [(w * .30, 0, hub * .5, w * .55, hub * 1.0, 5), (w * .48, 0, rim * .5, w * .36, rim * .19, 4), (w * .62, 0, rim * .91, w * .34, rim * .24, 5)], metal)
        parts += ring(s, spokes, 'x')
        parts.append(soften(_about_x(turned('hub', [(0, -w * .2), (hub, -w * .2), (hub * 1.05, w * .45), (hub * .8, w * .58), (0, w * .58)], metal)), hub * .04))
        parts.append(_about_x(turned('cap', [(0, w * .56), (hub * .55, w * .56), (hub * .5, w * .64), (0, w * .67)], stuff('plastic', '#15161a'))))
        for b in ring(_lug(hub, w), 5, 'x'):
            parts.append(b)
    elif kind == 'steel':
        d = turned('disc', [(0, w * .1), (hub, w * .1), (rim * .5, w * .42), (rim * .78, w * .2), (rim * .92, w * .1), (rim * .92, w * .04), (rim * .78, w * .13), (rim * .5, w * .34), (hub, w * .02), (0, w * .02)], metal, smooth=False)
        d = _about_x(d)
        holes = ring(_about_x(turned('hole', [(0, -w), (rim * .075, -w), (rim * .075, w), (0, w)], None, sides=32), (0, 0, rim * .66)), 10, 'x')
        parts.append(cut(d, *holes, edge=rim * .006))
        parts.append(_about_x(turned('cap', [(0, w * .08), (hub * .9, w * .08), (hub * .8, w * .4), (hub * .4, w * .52), (0, w * .55)], stuff('chrome'), smooth=True)))
    elif kind == 'wire':
        parts.append(_about_x(turned('hub', [(0, -w * 1.2), (hub * .5, -w * 1.2), (hub, -w * .95), (hub, -w * .75), (hub * .55, -w * .6), (hub * .55, w * .6), (hub, w * .75), (hub, w * .95), (hub * .5, w * 1.2), (0, w * 1.2)], metal)))
        n = max(spokes, 28)
        for i in range(n):
            a, side = TAU * i / n, 1 if i % 2 else -1
            b = a + (.55 if i % 4 < 2 else -.55)
            parts.append(sweep('spoke', [(side * w * .85, hub * .9 * math.cos(b), hub * .9 * math.sin(b), rim * .0055), (0, rim * .90 * math.cos(a), rim * .90 * math.sin(a), rim * .0055)], None, metal, sides=6))
    else:
        s = loft('spoke', [(0, 0, hub * .7, w * .7, hub * .5, 2), (0, 0, rim * .5, w * .5, hub * .36, 2), (0, 0, rim * .9, w * .6, hub * .42, 3)], metal)
        parts += ring(s, max(spokes, 12), 'x')
        parts.append(_about_x(turned('hub', [(0, -w * 1.7), (hub * .7, -w * 1.7), (hub, -w * .9), (hub * 1.05, 0), (hub, w * .9), (hub * .7, w * 1.7), (0, w * 1.7)], metal, smooth=True)))
    return group('wheel', *parts)


def _lug(hub, w):
    o = bolt(hub * .16, 'hex', hub * .1, stuff('chrome'))
    o.matrix_world = Matrix.Translation((w * .56, 0, hub * .74)) @ Matrix.Rotation(math.radians(90), 4, 'Y')
    return o


def _about_x(o, at=(0, 0, 0)):
    """What was made round z now lies round x."""
    fixed(o).data.transform(Matrix.Translation(at) @ Matrix.Rotation(math.radians(90), 4, 'Y'))
    return o


def join(name, *objects):
    """Puts parts into one object without melting them together: fewer objects, each keeps its material."""
    objects = _all(objects)
    for o in objects:
        fixed(o)
    bm, mats = bmesh.new(), []
    for o in objects:
        own = []
        for m in (o.data.materials or [None]):
            if m not in mats:
                mats.append(m)
            own.append(mats.index(m))
        start = len(bm.faces)
        bm.from_mesh(o.data)
        bm.faces.ensure_lookup_table()
        for f in bm.faces[start:]:
            f.material_index = own[min(f.material_index, len(own) - 1)]
    first = objects[0]
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for m in mats:
        me.materials.append(m)
    first.data = me
    first.name = name
    for o in objects[1:]:
        bpy.data.objects.remove(o)
    return first


def chain(path, link_=.02, wire=.003, mat=None, closed=False):
    """A chain along a path. link_: the length of one link."""
    a = link_ / 2 - wire
    b = a * .55
    pts = [(b * math.copysign(1, math.cos(q)) * abs(math.cos(q)) ** .8, a * math.sin(q), 0, wire) for q in np.linspace(0, TAU, 24, endpoint=False)]
    one = sweep('link', pts, None, mat or stuff('steel'), closed=True, soft=False, sides=10)
    P = np.array(smooth(path, 24, closed), float)[:, :3]
    if closed:
        P = np.vstack([P, P[:1]])
    long_ = np.linalg.norm(np.diff(P, axis=0), axis=1).sum()
    return along(one, path, max(2, round(long_ / (link_ - 2.4 * wire))), closed=closed, turn=90)


def knob(r=.02, height=.018, mat=None, ribs=24, mark='#ffffff'):
    """A ribbed control knob that stands on z = 0, for seat()."""
    mat = mat or stuff('plastic', '#17181b')
    pts = []
    for i in range(ribs * 8):
        a = TAU * i / (ribs * 8)
        q = r * (1 - .045 * (0.5 - .5 * math.cos(a * ribs)) ** .5)
        pts.append((q * math.cos(a), q * math.sin(a)))
    o = plate('knob', pts, height, mat, r * .06, flat=True)
    skirt = turned('skirt', [(0, 0), (r * 1.18, 0), (r * 1.18, height * .10), (r * 1.02, height * .2), (0, height * .2)], mat)
    parts = [o, skirt]
    if mark:
        parts.append(block('mark', (r * .07, r * .62, height * .02), stuff('paint', mark), 0, (0, r * .58, height)))
    return join('knob', *parts)


def grille(width, height, hole=.004, gap=.0025, thick=.0015, mat=None, shape='round', inside=None):
    """A perforated plate or a grating that stands facing -y: loudspeakers, vents, sieves. shape: 'round', 'hex', 'slot', 'square'. inside:
    an outline that the holes must stay in; the plate takes its form."""
    border = inside or rounded(width, height, min(width, height) * .05)
    from mathutils.geometry import intersect_point_line   # noqa: F401  (part of every Blender)
    B = np.array(border)
    step = hole + gap
    long_ = height * .8 if shape == 'slot' else hole

    def within(x, z):
        c, j = False, len(B) - 1
        for i in range(len(B)):
            if (B[i, 1] > z) != (B[j, 1] > z) and x < (B[j, 0] - B[i, 0]) * (z - B[i, 1]) / (B[j, 1] - B[i, 1]) + B[i, 0]:
                c = not c
            j = i
        return c
    shapes, r = [border], hole / 2
    rows = 1 if shape == 'slot' else int(height / (step * (.866 if shape in ('round', 'hex') else 1)))
    for k in range(-rows // 2, rows // 2 + 1) if rows > 1 else (0,):
        z = k * step * (.866 if shape in ('round', 'hex') else 1)
        for i in range(-int(width / step / 2) - 1, int(width / step / 2) + 2):
            x = (i + (.5 if k % 2 and shape in ('round', 'hex') else 0)) * step
            if all(within(x + a * 1.35, z + b * 1.35) for a, b in ((r, long_ / 2), (-r, long_ / 2), (r, -long_ / 2), (-r, -long_ / 2))):
                shapes.append({'round': lambda: circle(r, 14, (x, z)), 'hex': lambda: circle(r * 1.1, 6, (x, z)), 'square': lambda: rounded(hole, hole, hole * .1, 2, (x, z)), 'slot': lambda: rounded(hole, long_, r * .98, 5, (x, z))}[shape]())
    if len(shapes) > 6000:
        raise ValueError(f'grille: {len(shapes)} holes are too many to cut; make `hole` and `gap` larger, or use stuff("mesh")')
    return plate('grille', shapes, thick, mat or stuff('steel'), min(gap, thick) * .12)


def cushion(size=(.5, .5, .14), mat=None, puff=.6, piping=True, buttons=0, seed=1):
    """An upholstered cushion that lies on z = 0: seats, pillows, mattresses. puff: how full; buttons: rows of tufts."""
    x, y, z = size
    mat = mat or stuff('fabric')
    n = 48
    rnd = random.Random(seed)
    waves = [(rnd.uniform(2, 7), rnd.uniform(2, 7), rnd.uniform(0, 6), rnd.uniform(.3, 1)) for _ in range(6)]
    tuft = [((i + .5) / buttons * 2 - 1, (j + .5) / buttons * 2 - 1) for i in range(buttons) for j in range(buttons)]
    top, bottom = [], []
    for i in range(n + 1):
        for j in range(n + 1):
            u, v = i / n * 2 - 1, j / n * 2 - 1
            full = ((1 - abs(u) ** 5) * (1 - abs(v) ** 5)) ** .42
            wrinkle = sum(a * math.sin(u * p + v * q + r) for p, q, r, a in waves) * .012 * full
            dent = sum(math.exp(-((u - a) ** 2 + (v - b) ** 2) * (buttons * 2.6) ** 2) for a, b in tuft) * .42
            h = z / 2 * ((1 - puff) + puff * full) * max(0, 1 - dent) + wrinkle * z
            k = 1 - .035 * puff * (1 - full)
            corner = 1 + .02 * abs(u * v) ** 3
            top.append((u * x / 2 * k * corner, v * y / 2 * k * corner, z / 2 + h))
            bottom.append((u * x / 2 * k * corner, v * y / 2 * k * corner, z / 2 - h * (.8 if full > 0 else 1)))
    m = n + 1
    faces = [(i * m + j, (i + 1) * m + j, (i + 1) * m + j + 1, i * m + j + 1) for i in range(n) for j in range(n)]
    low = [(d + m * m, c + m * m, b + m * m, a + m * m) for a, b, c, d in faces]
    edge = [i * m for i in range(m)] + [n * m + j for j in range(1, m)] + [i * m + n for i in range(n - 1, -1, -1)] + [j for j in range(n - 1, 0, -1)]
    wall = [(a, b, b + m * m, a + m * m) for a, b in zip(edge, edge[1:] + edge[:1])]
    o = cine.mesh_object('cushion', top + bottom, faces + low + wall, mat, smooth=True)
    _outward(o)
    parts = [o]
    if piping:
        for pts in (top, bottom):
            loop = [pts[k] for k in edge[::2]]
            parts.append(sweep('piping', [(*p, min(size) * .022) for p in loop], None, mat, closed=True, soft=False, sides=8))
    for a, b in tuft:
        i, j = round((a + 1) / 2 * n), round((b + 1) / 2 * n)
        q = turned('button', [(0, -.004), (.011, -.002), (.012, .002), (.008, .006), (0, .007)], mat, smooth=True, sides=24)
        q.location = top[i * m + j]
        parts.append(q)
    return join('cushion', *parts)


def stitches(path, on=None, length=.004, gap=.0025, thread=.0006, mat=None, closed=False):
    """A seam of single stitches along a path, laid onto the surface of `on`: shoes, bags, seats, clothes."""
    P = np.array(smooth(path, 24, closed) if len(path) > 2 else _between(path, 40, closed), float)[:, :3]
    if on is not None:
        t = _tree(on)
        P = np.array([tuple(h[0] + h[1] * thread * .7) for h in (t.find_nearest(Vector(p)) for p in P)])
    long_ = np.linalg.norm(np.diff(P, axis=0), axis=1).sum()
    one = sweep('stitch', [(0, -length / 2, -thread, thread * .6), (0, -length * .35, thread * .5, thread), (0, length * .35, thread * .5, thread), (0, length / 2, -thread, thread * .6)], None, mat or stuff('fabric', '#e9e2d0'), sides=8, steps=4)
    return join('seam', *along(one, [tuple(p) for p in P[::max(1, len(P) // 200)]], max(2, int(long_ / (length + gap))), soft=False, closed=closed))


def lettering(text, size=.02, depth=.0006, mat=None, font=None, align='CENTER'):
    """Raised letters that lie on z = 0, readable from above, for seat(); give them to cut() with a larger depth to engrave."""
    cu = bpy.data.curves.new(text[:20] or 'text', 'FONT')
    cu.body, cu.size, cu.extrude, cu.align_x, cu.align_y = text, 1.0, depth / size / 2, align, 'CENTER'
    if font:
        cu.font = bpy.data.fonts.load(font, check_existing=True)
    tmp = cine.link(bpy.data.objects.new('text', cu))
    bpy.context.view_layer.update()
    me = bpy.data.meshes.new_from_object(tmp.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    bpy.data.objects.remove(tmp)
    me.transform(Matrix.Translation((0, 0, depth / 2)) @ Matrix.Scale(size, 4))
    me.materials.clear()
    me.materials.append(mat or stuff('paint', '#f2f2f0'))
    return cine.link(bpy.data.objects.new(f'text {text[:20]}', me))


def gauge(r=.04, marks=10, numbers=True, top=100, value=.35, unit='', mat=None, face='#f4f1e6', ink='#16171a'):
    """A round dial with scale, needle, bezel and glass that stands on z = 0, for seat()."""
    parts = [turned('dial', [(0, 0), (r, 0), (r, .10 * r), (0, .10 * r)], stuff('paint', face)), turned('bezel', [(r * .97, 0), (r * 1.10, 0), (r * 1.10, r * .22), (r * 1.02, r * .30), (r * .95, r * .24), (r * .97, 0)], mat or stuff('chrome'))]
    dark, z = stuff('paint', ink), r * .102
    for i in range(marks * 5 + 1):
        a, long_ = math.radians(225 - 270 * i / (marks * 5)), .13 if i % 5 == 0 else .06
        m = block('mark', (r * long_, r * (.022 if i % 5 == 0 else .010), r * .006), dark, 0)
        m.matrix_world = Matrix.Translation((math.cos(a) * r * (.90 - long_ / 2), math.sin(a) * r * (.90 - long_ / 2), z)) @ Matrix.Rotation(a, 4, 'Z')
        parts.append(m)
        if numbers and i % 10 == 0:
            t = lettering(f'{top * i / (marks * 5):g}', r * .17, r * .006, dark)
            t.location = (math.cos(a) * r * .62, math.sin(a) * r * .62, z)
            parts.append(t)
    if unit:
        t = lettering(unit, r * .15, r * .006, dark)
        t.location = (0, -r * .42, z)
        parts.append(t)
    a = math.radians(225 - 270 * value)
    n = plate('needle', [(-r * .18, -r * .03), (r * .74, -r * .006), (r * .74, r * .006), (-r * .18, r * .03)], r * .012, stuff('paint', '#c22018'), r * .002, flat=True)
    n.matrix_world = Matrix.Translation((0, 0, r * .15)) @ Matrix.Rotation(a, 4, 'Z')
    parts += [n, turned('pin', [(0, 0), (r * .07, 0), (r * .07, r * .18), (r * .05, r * .2), (0, r * .2)], mat or stuff('chrome'), sides=32)]
    whole = join('gauge', *parts)
    import world
    lens = turned('glass', [(0, r * .235), (r * .96, r * .225), (r * .96, r * .245), (0, r * .262)], world.glass('dial glass', thin=True), smooth=False)
    return group('gauge', whole, lens)


# ---------------------------------------------------------------- materials that have been used

STUFF = {   # colour, roughness, metal, clear coat, grain: (kind, scale, strength), what lies under the paint
    'steel': ('#b9bdc2', .28, 1, 0, ('brushed', 260, .12), None), 'stainless': ('#c9ccd0', .22, 1, 0, ('brushed', 420, .08), None), 'chrome': ('#dfe2e6', .045, 1, 0, ('fine', 90, .02), None),
    'aluminium': ('#c3c6ca', .32, 1, 0, ('fine', 700, .06), None), 'iron': ('#4a4744', .62, 1, 0, ('cast', 240, .35), None), 'brass': ('#c9a24a', .24, 1, 0, ('fine', 200, .05), None),
    'copper': ('#c0704a', .26, 1, 0, ('fine', 200, .06), None), 'bronze': ('#8a6236', .36, 1, 0, ('cast', 160, .12), None), 'gold': ('#e3b04b', .16, 1, 0, ('fine', 200, .03), None), 'silver': ('#d9d9d6', .14, 1, 0, ('fine', 200, .04), None),
    'rust': ('#7a3f1f', .92, 0, 0, ('cast', 180, .8), None), 'painted metal': ('#a8281c', .34, 0, .35, ('orange peel', 420, .05), '#9a9da2'), 'car paint': ('#9c1016', .28, .35, 1, ('orange peel', 160, .010), '#8d9095'),
    'paint': ('#e8e6e0', .55, 0, 0, ('fine', 300, .03), None), 'plastic': ('#2a2c30', .42, 0, 0, ('cast', 900, .10), None), 'gloss plastic': ('#d8322a', .16, 0, .2, ('fine', 100, .01), None),
    'rubber': ('#16161a', .82, 0, 0, ('cast', 500, .16), None), 'leather': ('#5a3420', .50, 0, .08, ('leather', 210, .55), None), 'fabric': ('#7d8791', .95, 0, 0, ('weave', 520, .5), None),
    'velvet': ('#5a1424', .95, 0, 0, ('weave', 900, .2), None), 'denim': ('#2f4a70', .95, 0, 0, ('weave', 700, .6), None), 'canvas': ('#b9ab8c', .95, 0, 0, ('weave', 360, .7), None),
    'wood': ('#8a5a34', .48, 0, .12, ('wood', 9, .22), None), 'dark wood': ('#43281a', .42, 0, .2, ('wood', 9, .2), None), 'raw wood': ('#b48a5c', .78, 0, 0, ('wood', 8, .5), None),
    'ceramic': ('#ece7dc', .12, 0, .6, ('fine', 60, .015), None), 'clay': ('#a8623e', .88, 0, 0, ('cast', 200, .4), None), 'concrete': ('#9a978f', .92, 0, 0, ('cast', 110, .5), None), 'stone': ('#8d8578', .86, 0, 0, ('cast', 70, .8), None),
    'marble': ('#e6e2da', .16, 0, .3, ('veins', 4, .0), None), 'paper': ('#efe9da', .9, 0, 0, ('cast', 700, .12), None), 'bone': ('#e2d6b8', .5, 0, .1, ('cast', 300, .12), None), 'wax': ('#efe2bd', .4, 0, 0, ('fine', 80, .03), None),
    'fur': ('#9a6a3c', .85, 0, 0, ('hairs', 260, .9), None), 'feathers': ('#6b5a48', .8, 0, 0, ('scales', 90, .7), None), 'scales': ('#4c6a3a', .38, 0, .3, ('scales', 110, .9), None), 'hide': ('#7c6a5c', .7, 0, 0, ('leather', 90, .8), None),
    'mesh': ('#2a2b2e', .6, 1, 0, ('holes', 600, .6), None), 'glow': ('#fff2d8', .5, 0, 0, None, None),
}


def stuff(kind, colour=None, wear=.25, dirt=.25, rough=None, scale=1.0, name=None, glow=8.0):
    """A material that has been made and used: 'steel', 'chrome', 'painted metal', 'car paint', 'plastic', 'rubber', 'leather', 'wood',
    'ceramic', 'fabric', 'fur', 'scales' ... (model.STUFF has all). colour: '#rrggbb'. wear: how far edges are rubbed, dirt: how much
    lies in the corners, both 0 new to 1 old. scale: 1 for things about a metre large; 10 makes the grain ten times finer, for small
    things. What Clay was coloured with shows through by itself."""
    if kind not in STUFF:
        raise ValueError(f'stuff() does not know "{kind}"; it knows: {", ".join(STUFF)}')
    base, r, metal, coat, grain, under = STUFF[kind]
    r = r if rough is None else rough
    m, t, p, out = cine.material(name or kind)
    if kind == 'glow':
        p.inputs['Emission Color'].default_value, p.inputs['Emission Strength'].default_value = cine.rgb(colour or base), glow
        return m
    v = t.coords('Object')
    c = cine.rgb(colour or base)
    has = t.add('ShaderNodeAttribute', attribute_name='paint')
    # Where the object was sculpted in colours, those count.
    col = t.mix(t.math('GREATER_THAN', t.add('ShaderNodeVectorMath', {0: has.outputs['Color']}, operation='LENGTH').outputs['Value'], 1e-5), c, has.outputs['Color']) if colour is None else c
    drift = t.noise(v, 3.1 * scale, 6, .62)
    col = t.mix(.22, col, t.ramp(drift, [(.30, .62), (.72, 1.25)]), 'MULTIPLY')
    rough_ = t.math('ADD', r - .06, t.math('MULTIPLY', t.noise(v, 11 * scale, 6, .65), .14))
    normal, height = None, None
    if grain:
        how, size, strength = grain
        size *= scale
        if how == 'brushed':
            height = t.noise(t.add('ShaderNodeMapping', {'Vector': v, 'Scale': (size * .02, size, size)}).outputs[0], 1, 3, .6)
            p.inputs['Anisotropic'].default_value = .55
        elif how == 'weave':
            a = t.add('ShaderNodeTexWave', {'Vector': v, 'Scale': size * .32, 'Distortion': .6, 'Detail': 1}, bands_direction='X')
            b = t.add('ShaderNodeTexWave', {'Vector': v, 'Scale': size * .32, 'Distortion': .6, 'Detail': 1}, bands_direction='Z')
            height = t.math('MAXIMUM', a.outputs['Fac'], b.outputs['Fac'])
            p.inputs['Sheen Weight'].default_value, p.inputs['Sheen Roughness'].default_value = (.9, .35) if kind == 'velvet' else (.35, .5)
        elif how == 'wood':
            m['wood'] = True
            v = t.along_grain(v)
            warp = t.add('ShaderNodeVectorMath', {0: v, 1: t.add('ShaderNodeVectorMath', {0: t.noise(v, 2.2 * scale, 3, .5, 0, 'Color'), 'Scale': .12 / scale}, operation='SCALE').outputs[0]}, operation='ADD').outputs[0]
            rings = t.noise(t.add('ShaderNodeMapping', {'Vector': warp, 'Scale': (size * 2.2, size * 2.2, size * .16)}).outputs[0], 1, 8, .62, .4)
            fibre = t.noise(t.add('ShaderNodeMapping', {'Vector': v, 'Scale': (size * 26, size * 26, size * .8)}).outputs[0], 1, 4, .6)
            col = t.mix(.75, col, t.ramp(rings, [(.30, .45), (.50, 1.05), (.62, .70), (.75, 1.2)]), 'MULTIPLY')
            col = t.mix(.35, col, t.ramp(fibre, [(.35, .6), (.6, 1.1)]), 'MULTIPLY')
            height = t.math('ADD', t.math('MULTIPLY', rings, .4), t.math('MULTIPLY', fibre, .6))
        elif how in ('leather', 'scales'):
            cell = t.add('ShaderNodeTexVoronoi', {'Vector': v, 'Scale': size, 'Randomness': 1.0 if how == 'leather' else .45}, feature='DISTANCE_TO_EDGE' if how == 'leather' else 'F1').outputs['Distance']
            height = t.ramp(cell, [(0, 0.0), (.16, 1.0)] if how == 'leather' else [(0, 1.0), (.75, 0.0)])
            col = t.mix(.35, col, t.ramp(height, [(0, .55), (.6, 1.05)]), 'MULTIPLY')
        elif how == 'hairs':
            height = t.noise(t.add('ShaderNodeMapping', {'Vector': v, 'Scale': (size, size * .10, size * .22)}).outputs[0], 1, 5, .7, .6)
            col = t.mix(.55, col, t.ramp(height, [(.32, .5), (.66, 1.35)]), 'MULTIPLY')
            p.inputs['Sheen Weight'].default_value = .5
        elif how == 'veins':
            vein = t.add('ShaderNodeTexWave', {'Vector': v, 'Scale': size * .22, 'Distortion': 9, 'Detail': 7, 'Detail Scale': 1.6, 'Detail Roughness': .62}, wave_profile='SIN').outputs['Fac']
            col = t.mix(t.ramp(vein, [(.0, .75), (.10, .15), (.25, 0.0)]), col, '#6f6a66')
            p.inputs['Subsurface Weight'].default_value, p.inputs['Subsurface Radius'].default_value = .15, (.01, .008, .006)
        elif how == 'holes':
            cell = t.add('ShaderNodeTexVoronoi', {'Vector': v, 'Scale': size, 'Randomness': 0.0}).outputs['Distance']
            col = t.mix(t.ramp(cell, [(.25, 1.0), (.32, 0.0)]), col, '#050506')
            height = t.ramp(cell, [(.25, 0.0), (.35, 1.0)])
        else:
            height = t.noise(v, size, 5 if how == 'cast' else 3, .62)
        if height is not None and strength:
            normal = t.bump(height, strength, {'cast': .0012, 'orange peel': .0006, 'leather': .0011, 'scales': .003, 'hairs': .002, 'weave': .0007}.get(how, .0006) / scale)
    metal_ = metal
    if wear > 0 or dirt > 0:
        # Edges: there the normal of a slightly rounded surface differs from the real one.
        true = t.add('ShaderNodeNewGeometry').outputs['Normal']
        if wear > 0:
            soft = t.add('ShaderNodeBevel', {'Radius': .0035 / scale ** .7}, samples=4).outputs[0]
            edge = t.math('SUBTRACT', 1.0, t.add('ShaderNodeVectorMath', {0: soft, 1: true}, operation='DOT_PRODUCT').outputs['Value'])
            patch = t.ramp(t.noise(v, 38 * scale, 8, .72), [(.60 - .25 * wear, 0.0), (.70 - .2 * wear, 1.0)])
            rub = t.math('MULTIPLY', t.ramp(edge, [(.015, 0.0), (.09, 1.0)]), patch)
            scratch = t.ramp(t.noise(t.add('ShaderNodeMapping', {'Vector': v, 'Rotation': (.4, .7, .5), 'Scale': (3 * scale, 190 * scale, 60 * scale)}).outputs[0], 1, 2, .5), [(.70, 0.0), (.735, 1.0)])
            rub = t.math('MINIMUM', 1.0, t.math('ADD', rub, t.math('MULTIPLY', scratch, .5 * wear)))
            if under:
                col = t.mix(rub, col, under)
                metal_ = t.math('MAXIMUM', metal, rub)
            else:
                col = t.mix(t.math('MULTIPLY', rub, .5 if metal else .35), col, '#ffffff', 'SCREEN' if not metal else 'MIX')
            rough_ = t.math('ADD', rough_, t.math('MULTIPLY', rub, .10 if not under else .02))
        if dirt > 0:
            shade = t.add('ShaderNodeAmbientOcclusion', {'Distance': .045 / scale ** .7}, samples=4).outputs['AO']
            lies = t.math('MULTIPLY', t.ramp(shade, [(.35, 1.0), (.92, 0.0)]), t.ramp(t.noise(v, 21 * scale, 7, .7), [(.32, .25), (.62, 1.0)]))
            lies = t.math('MULTIPLY', lies, min(1.0, .35 + dirt) * (dirt > 0))
            col = t.mix(lies, col, '#2b231a' if kind != 'gold' else '#3a2410')
            rough_ = t.math('ADD', rough_, t.math('MULTIPLY', lies, .45))
            if metal:
                metal_ = t.math('MULTIPLY', metal_, t.math('SUBTRACT', 1.0, t.math('MULTIPLY', lies, .8)))
    t.l.new(col, p.inputs['Base Color']) if isinstance(col, bpy.types.NodeSocket) else setattr(p.inputs['Base Color'], 'default_value', col)
    t.l.new(t.math('MAXIMUM', .03, rough_), p.inputs['Roughness'])
    if isinstance(metal_, bpy.types.NodeSocket):
        t.l.new(metal_, p.inputs['Metallic'])
    else:
        p.inputs['Metallic'].default_value = metal_
    p.inputs['Coat Weight'].default_value, p.inputs['Coat Roughness'].default_value = coat, .03
    if normal is not None:
        t.l.new(normal, p.inputs['Normal'])
    if kind in ('wax', 'bone', 'ceramic'):
        p.inputs['Subsurface Weight'].default_value, p.inputs['Subsurface Radius'].default_value = {'wax': .5}.get(kind, .12), (.012, .007, .004)
    return m
