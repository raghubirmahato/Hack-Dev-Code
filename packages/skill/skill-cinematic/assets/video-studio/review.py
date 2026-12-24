"""Looks at a finished model from every side, measures what is wrong with it, and compares it with a picture. Used by `kit.py model`."""
import math
import os

import bpy
import bmesh
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

import cine


class Part:
    """One piece of the model as it will be rendered: its points, faces and size in the world."""

    def __init__(self, name, co, faces, mat, copies=1):
        self.name, self.co, self.faces, self.mat, self.copies = name, co, faces, mat, copies
        self.lo, self.hi = co.min(0), co.max(0)
        self.size = float((self.hi - self.lo).max())
        self._tree = None

    @property
    def tree(self):
        if self._tree is None:
            self._tree = BVHTree.FromPolygons([tuple(c) for c in self.co], self.faces)
        return self._tree


def _islands(n, faces):
    label = np.arange(n)
    if not faces:
        return label
    a = np.array([(f[i - 1], f[i]) for f in faces for i in range(len(f))])
    while True:
        low = label.copy()
        np.minimum.at(low, a[:, 0], label[a[:, 1]])
        np.minimum.at(low, a[:, 1], label[a[:, 0]])
        low = low[low]
        if (low == label).all():
            return label
        label = low


def parts_of(objects):
    """Every visible piece, joined meshes taken apart again."""
    dg, out = bpy.context.evaluated_depsgraph_get(), []
    for o in objects:
        if o.type not in ('MESH', 'CURVE', 'FONT', 'SURFACE', 'META') or o.hide_render or o.get('no review'):
            continue
        ev = o.evaluated_get(dg)
        me = ev.to_mesh()
        if me is None or not len(me.polygons):
            ev.to_mesh_clear()
            continue
        co = np.empty(len(me.vertices) * 3)
        me.vertices.foreach_get('co', co)
        w = np.array(ev.matrix_world)
        co = co.reshape(-1, 3) @ w[:3, :3].T + w[:3, 3]
        faces = [tuple(p.vertices) for p in me.polygons]
        if np.linalg.det(w[:3, :3]) < 0:
            faces = [f[::-1] for f in faces]
        mats = [m.name if m else None for m in me.materials]
        index = [p.material_index for p in me.polygons]
        ev.to_mesh_clear()
        label = _islands(len(co), faces)
        ids = np.unique(label)
        if 1 < len(ids) <= 400:
            groups = {i: [] for i in ids}
            for k, f in enumerate(faces):
                groups[label[f[0]]].append(k)
            for n, (i, ks) in enumerate(groups.items()):
                if not ks:
                    continue
                at = np.flatnonzero(label == i)
                back = np.full(len(co), -1)
                back[at] = np.arange(len(at))
                out.append(Part(f'{o.name} piece {n + 1}', co[at], [tuple(back[list(faces[k])]) for k in ks], mats[index[ks[0]]] if index[ks[0]] < len(mats) else None))
        else:
            out.append(Part(o.name, co, faces, mats[0] if mats else None))
    return out


def _near(a, b, tol):
    """How far two parts are from each other: 0 when they touch or run into each other."""
    gap = np.maximum(np.maximum(a.lo - b.hi, b.lo - a.hi), 0)
    if (d := float(np.linalg.norm(gap))) > tol * 40:
        return d
    if a.tree.overlap(b.tree):
        return 0.0
    best = 1e9
    for p, q in ((a, b), (b, a)):
        pick = p.co[np.random.default_rng(1).choice(len(p.co), min(len(p.co), 700), replace=False)]
        inside = ((pick > q.lo - tol * 40) & (pick < q.hi + tol * 40)).all(1)
        for c in pick[inside]:
            h = q.tree.find_nearest(tuple(c), best)
            if h[0] is not None and h[3] < best:
                best = h[3]
                if best < tol:
                    return 0.0
    # One may lie wholly inside the other, as an eye in its socket.
    for p, q in ((a, b), (b, a)):
        if (p.lo > q.lo).all() and (p.hi < q.hi).all() and _inside(p.co[0], q):
            return 0.0
    return best


def _inside(point, part):
    """Whether a point lies within a closed part."""
    votes = 0
    for d in ((.31, .52, .79), (-.71, .22, .66), (.12, -.83, .54)):
        at, n, d = Vector(point), 0, Vector(d).normalized()
        while n < 40:
            h = part.tree.ray_cast(at, d)
            if h[0] is None:
                break
            n += 1
            at = h[0] + d * max(1e-7, part.size * 1e-6)
        votes += n % 2
    return votes >= 2


def faults(objects, tall=None):
    """What a strict master would send back. Returns (facts, problems), both lists of sentences."""
    P = parts_of(objects)
    if not P:
        return [], ['there is no visible mesh: does the function make or return anything?']
    lo, hi = np.min([p.lo for p in P], 0), np.max([p.hi for p in P], 0)
    size, tris = float((hi - lo).max()), sum(len(f) - 2 for p in P for f in p.faces)
    tol = size * .0012
    kinds = {}
    for p in P:
        r = p.size / size
        kinds['big' if r > .4 else 'middle' if r > .1 else 'small' if r > .02 else 'fine'] = kinds.get('big' if r > .4 else 'middle' if r > .1 else 'small' if r > .02 else 'fine', 0) + 1
    mats = {p.mat for p in P if p.mat}
    facts = [f'size {hi[0] - lo[0]:.3g} x {hi[1] - lo[1]:.3g} x {hi[2] - lo[2]:.3g} m (width, depth, height), {len(P)} parts, {tris:,} triangles, {len(mats)} materials',
             'parts by size: ' + ', '.join(f'{kinds.get(k, 0)} {k}' for k in ('big', 'middle', 'small', 'fine'))]
    bad = []

    def names(q, most=6):
        q = list(dict.fromkeys(q))
        return ', '.join(q[:most]) + (f' and {len(q) - most} more' if len(q) > most else '')
    # Every part must hold on to another one.
    todo, order = set(range(len(P))), sorted(range(len(P)), key=lambda i: -np.prod(np.maximum(P[i].hi - P[i].lo, size * .001)))
    if len(P) <= 1500:
        near = {}
        held, front = {order[0]}, [order[0]]
        todo.discard(order[0])
        while front:
            i = front.pop()
            for j in list(todo):
                d = _near(P[i], P[j], tol)
                if d <= tol:
                    todo.discard(j)
                    held.add(j)
                    front.append(j)
                elif d < near.get(j, (1e9, 0))[0]:
                    near[j] = (d, i)
        for j in sorted(todo, key=lambda j: -P[j].size)[:8]:
            d, i = near.get(j, (0, order[0]))
            mid = (P[j].lo + P[j].hi) / 2
            bad.append(f'FLOATING: "{P[j].name}" at ({mid[0]:.3g}, {mid[1]:.3g}, {mid[2]:.3g}) touches nothing; {d * 1000:.3g} mm from "{P[i].name}". Move it, seat() it, or let it sink in')
        if len(todo) > 8:
            bad.append(f'FLOATING: {len(todo) - 8} more parts')
    holes, flipped, plain, thin = [], [], [], []
    for p in P:
        edges, area = {}, 0.0
        for f in p.faces:
            for i in range(len(f)):
                k = (min(f[i - 1], f[i]), max(f[i - 1], f[i]))
                edges[k] = edges.get(k, 0) + 1
        rim = sum(1 for v in edges.values() if v == 1)
        if rim and rim < len(edges) * .25 and len(p.faces) > 12:
            holes.append(p.name)
        if not rim:
            v = 0.0
            c = p.co
            for f in p.faces:
                a = c[f[0]]
                for i in range(1, len(f) - 1):
                    v += float(a @ np.cross(c[f[i]], c[f[i + 1]]))
            if v < -(p.size ** 3) * 1e-9:
                flipped.append(p.name)
        del area
        if p.mat is None:
            plain.append(p.name)
        if min(p.hi - p.lo) < size * 2e-5 and p.size > size * .02:
            thin.append(p.name)
    if holes:
        bad.append(f'HOLES: the skin of {names(holes)} is not closed. Give it caps, or a thickness')
    if flipped:
        bad.append(f'INSIDE OUT: {names(flipped)}. model.fixed() after a negative scale, or turn the order of the points')
    if plain:
        bad.append(f'NO MATERIAL: {names(plain)}. Use model.stuff()')
    if thin:
        bad.append(f'NO THICKNESS: {names(thin)}. Nothing real is infinitely thin')
    # Edges without any rounding.
    sharp, seen = [], set()
    dg = bpy.context.evaluated_depsgraph_get()
    for o in objects:
        if o.type != 'MESH' or o.hide_render or o.data.name in seen or max(o.dimensions) < size * .06:
            continue
        seen.add(o.data.name)
        ev = o.evaluated_get(dg)
        bm = bmesh.new()
        bm.from_mesh(ev.to_mesh())
        ev.to_mesh_clear()
        long_ = sum(e.calc_length() for e in bm.edges if len(e.link_faces) == 2 and 1.15 < e.calc_face_angle(0) < 3.0)
        if long_ > max(o.dimensions) * 1.2:
            sharp.append(o.name)
        bm.free()
    if sharp:
        bad.append(f'KNIFE EDGES: {names(sharp)} have edges without any rounding; they catch no light. model.soften(o) or edge=')
    # Skins that lie in the same place flicker.
    fight = []
    big = [p for p in P if p.size > size * .03][:90]
    for i, a in enumerate(big):
        for b in big[i + 1:]:
            if (np.maximum(a.lo, b.lo) > np.minimum(a.hi, b.hi) + tol).any():
                continue
            pairs = a.tree.overlap(b.tree)[:1500]
            hit = 0
            for f, g in pairs:
                fa, fb = a.co[list(a.faces[f][:3])], b.co[list(b.faces[g][:3])]
                na, nb = np.cross(fa[1] - fa[0], fa[2] - fa[0]), np.cross(fb[1] - fb[0], fb[2] - fb[0])
                la, lb = np.linalg.norm(na), np.linalg.norm(nb)
                if la > 1e-14 and lb > 1e-14 and na @ nb / la / lb > .99999 and abs((fb[0] - fa[0]) @ na) / la < size * 2e-6:
                    hit += 1
            if hit > 1:
                fight.append(f'{a.name} / {b.name}')
    if fight:
        bad.append(f'SAME PLACE: surfaces lie exactly in each other and will flicker: {names(fight, 4)}. Move one by a tenth of a millimetre or more')
    if abs(lo[2]) > size * .01:
        bad.append(f'GROUND: the lowest point is at z = {lo[2]:.3g} m; it should stand on z = 0')
    if tall and not .8 < (hi[2] - lo[2]) / tall < 1.25:
        bad.append(f'SCALE: {hi[2] - lo[2]:.3g} m tall, expected about {tall:.3g} m')
    if size > 60 or size < .004:
        bad.append(f'SCALE: {size:.3g} m in all. Sizes are metres')
    few = [k for k in ('middle', 'small', 'fine') if kinds.get(k, 0) == 0]
    if len(P) > 1 and few and kinds.get('small', 0) + kinds.get('fine', 0) < 6:
        bad.append(f'TOO PLAIN: no {" and no ".join(few)} parts. Real things have three sizes of detail: joints, screws, seams, labels, vents, feet, cables')
    if tris < 4000 and len(P) < 15:
        bad.append(f'TOO COARSE: {tris:,} triangles in all; round things need 64 or more sides, and soft ones a loft or Clay')
    return facts, bad


# ---------------------------------------------------------------- pictures

def _bounds(objects):
    P = parts_of(objects)
    return np.min([p.lo for p in P], 0), np.max([p.hi for p in P], 0), P


def _text(cam, words, size, y):
    cu = bpy.data.curves.new('label', 'FONT')
    cu.body, cu.align_x = words, 'LEFT'   # Letters cannot be made tiny, but they can be made smaller.
    o = cine.link(bpy.data.objects.new('label', cu))
    m = bpy.data.materials.get('label ink') or bpy.data.materials.new('label ink')
    t = cine.Nodes(cine.nodes_of(m))
    t.n.clear()
    t.l.new(t.add('ShaderNodeEmission', {0: (.01, .01, .012, 1), 1: 1.0}).outputs[0], t.add('ShaderNodeOutputMaterial').inputs[0])
    cu.materials.append(m)
    o.parent, o.location, o.scale = cam, y, (size,) * 3
    o.visible_shadow = False
    return o


def _shoot(path, cam, px, samples=28):
    s = bpy.context.scene
    s.camera = cam
    s.render.resolution_x, s.render.resolution_y, s.render.resolution_percentage = px[0], px[1], 100
    s.cycles.samples = samples
    cine.render(path)
    im = bpy.data.images.load(path)
    a = np.empty(px[0] * px[1] * 4, np.float32)
    im.pixels.foreach_get(a)
    bpy.data.images.remove(im)
    return a.reshape(px[1], px[0], 4)[::-1, :, :3]


def _lights(mid, size):
    k = size
    cine.area('review key', mid + np.array((-1.7, -1.7, 2.0)) * k, mid, k * .9, 78 * k * k, '#fff3e4')
    cine.area('review fill', mid + np.array((2.3, -1.3, .8)) * k, mid, k * 1.6, 7 * k * k, '#dfe9ff')
    cine.area('review rim', mid + np.array((.9, 2.2, 1.7)) * k, mid, k * .8, 48 * k * k, '#ffffff')
    cine.area('review top', mid + np.array((0, 0, 2.6)) * k, mid, k * 1.6, 7 * k * k, '#ffffff')
    w = bpy.context.scene.world or bpy.data.worlds.new('review')
    bpy.context.scene.world = w
    t = cine.Nodes(cine.nodes_of(w))
    t.n.clear()
    # A soft room to mirror: bright above, darker below, or metal looks black.
    v = t.add('ShaderNodeSeparateXYZ', {0: t.add('ShaderNodeTexCoord').outputs['Generated']}).outputs[2]
    up = t.ramp(t.math('ADD', t.math('MULTIPLY', v, .5), .5), [(.0, .04), (.47, .08), (.53, .42), (.62, .22), (.85, .30), (1.0, .55)])
    seen = t.add('ShaderNodeLightPath').outputs['Is Camera Ray']
    t.l.new(t.add('ShaderNodeBackground', {0: t.mix(seen, up, (.34, .35, .37, 1)), 1: 1.0}).outputs[0], t.add('ShaderNodeOutputWorld').inputs[0])


def pictures(objects, path, like=None, mask=None, quality=1, photo=None):
    """One sheet with the model from all sides, as clay with its mesh, and its details from near. With `like` it is also laid beside a
    picture, seen from the side that fits best. photo: also takes one fine picture of it on a light ground, 1600 x 1200, into that file.
    Returns sentences about the comparison."""
    lo, hi, P = _bounds(objects)
    mid, size, said = (lo + hi) / 2, float((hi - lo).max()), []
    s = bpy.context.scene
    for o in [o for o in s.objects if o.type in ('LIGHT', 'CAMERA')]:
        bpy.data.objects.remove(o)
    _lights(mid, size)
    floor = cine.mesh_object('review floor', [(-60 * size, -60 * size, lo[2] - size * 5e-4), (60 * size, -60 * size, lo[2] - size * 5e-4), (60 * size, 60 * size, lo[2] - size * 5e-4), (-60 * size, 60 * size, lo[2] - size * 5e-4)], [(0, 1, 2, 3)])
    m, t, p, _ = cine.material('review floor')
    p.inputs['Base Color'].default_value, p.inputs['Roughness'].default_value = (.20, .205, .21, 1), .6
    floor.data.materials.append(m)
    cine.render_settings(28, 100, exposure=0.0, look='AgX - Medium High Contrast', bounces=None)
    where = cine.scratch('review')
    r = float(np.linalg.norm(hi - lo)) / 2
    cloud = np.concatenate([q.co[::max(1, len(q.co) // 60)] for q in P])

    def look(name, d, words, px, ortho=True, at=None, wide=None, lens=70):
        d = Vector(d).normalized()
        at, span = Vector(at if at is not None else mid), wide or 2.12 * r
        cd = bpy.data.cameras.new(name)
        cam = cine.link(bpy.data.objects.new(name, cd))
        cd.clip_start, cd.clip_end = size * .002, size * 200
        turn = (-d).to_track_quat('-Z', 'Y')
        far = r * 6 if ortho else span / 2 / math.tan(math.atan(18 / lens)) * 1.08
        if not ortho and wide is None:   # As near as it gets with all of it in the picture.
            x, y, z = (np.array(turn @ Vector(a)) for a in ((1, 0, 0), (0, 1, 0), (0, 0, 1)))
            tx, ty = 18 / lens * .90, 18 / lens * px[1] / px[0] * .86
            q = cloud - np.array(mid)
            for turn_ in range(7):
                far = max(float(((np.abs(q @ x) / tx) + q @ z).max()), float(((np.abs(q @ y) / ty) + q @ z).max()))
                if turn_ == 6:
                    break
                k_ = far - q @ z
                u, v = q @ x / k_, q @ y / k_
                q = q - x * (u.max() + u.min()) / 2 * far - y * (v.max() + v.min()) / 2 * far
            at = Vector(cloud[0] - q[0])
        cam.location = at + d * far
        cam.rotation_euler = turn.to_euler()
        if ortho:
            cd.type, cd.ortho_scale = 'ORTHO', span
        cd.lens = lens
        near = size * .01 if ortho else size * .012
        half = span / 2 if ortho else near * 18 / lens
        k = px[1] / px[0]
        label = _text(cam, words, half * .085, (-half * .96, half * k * .96 - half * .085, -near))
        floor.hide_render = d.z < .02
        bpy.context.view_layer.update()
        a = _shoot(os.path.join(where, name + '.png'), cam, px, int(28 * quality))
        bpy.data.objects.remove(label)
        return a
    big, tile = (960, 720), (480, 360)
    dims = hi - lo
    hero = look('hero', (-.62, -1, .48), 'three quarters', big, False)
    front = look('front', (0, -1, 0), f'front   {dims[0]:.3g} m wide, {dims[2]:.3g} m tall', tile, wide=max(dims[0], dims[2] * 4 / 3) * 1.2)
    right = look('right', (1, 0, 0), f'its left side (+x)   {dims[1]:.3g} m deep', tile, wide=max(dims[1], dims[2] * 4 / 3) * 1.2)
    back = look('back', (0, 1, 0), 'back', tile, wide=max(dims[0], dims[2] * 4 / 3) * 1.2)
    top = look('top', (0, -.0001, 1), 'top', tile, wide=max(dims[0], dims[1] * 4 / 3) * 1.2)
    rear = look('rear', (.75, .9, .30), 'three quarters from behind', tile, False)
    # The busiest small places, far from each other.
    small = sorted((q for q in P if size * .004 < q.size < size * .22), key=lambda q: -q.size) or P
    centres = np.array([(q.lo + q.hi) / 2 for q in small])
    crowd = np.array([(np.linalg.norm(centres - c, axis=1) < size * .13).sum() for c in centres], float)
    spots = []
    for _ in range(3):
        i = int(crowd.argmax())
        if crowd[i] <= 0:
            break
        spots.append(centres[i])
        crowd[np.linalg.norm(centres - centres[i], axis=1) < size * .28] = -1
    while len(spots) < 3:
        spots.append(mid + np.array(((-.25, -.3, .2), (.2, -.3, -.1), (0, -.3, .35))[len(spots)]) * dims)
    near = []
    for i, c in enumerate(spots):
        d = (c - mid) / np.maximum(dims, 1e-9)
        d = d / max(np.linalg.norm(d), 1e-6) * .8 + np.array((-.15, -.75, .35))
        near.append(look(f'near{i}', d, f'detail at ({c[0]:.3g}, {c[1]:.3g}, {c[2]:.3g})', tile, False, c, size * .34, 85))
    # As clay with its mesh: form without the help of colour.
    clay = bpy.data.materials.new('review clay')
    t = cine.Nodes(cine.nodes_of(clay))
    t.n.clear()
    line = t.math('MULTIPLY', t.add('ShaderNodeWireframe', {0: .45}, use_pixel_size=True).outputs[0], .55)
    b = t.add('ShaderNodeBsdfDiffuse', {0: t.mix(line, (.55, .53, .50, 1), (.05, .07, .13, 1))})
    t.l.new(b.outputs[0], t.add('ShaderNodeOutputMaterial').inputs[0])
    lay = bpy.context.view_layer
    lay.material_override = clay
    mesh = look('clay', (-.62, -1, .48), '', tile, False)
    lay.material_override = None
    gap = 6
    W = big[0] + 2 * tile[0] + 2 * gap
    H = big[1] + gap + tile[1]
    sheet = np.full((H, W, 3), .93, np.float32)

    def put(a, x, y):
        sheet[y:y + a.shape[0], x:x + a.shape[1]] = a
    x1, x2 = big[0] + gap, big[0] + gap * 2 + tile[0]
    put(hero, 0, 0)
    for a, x, y in ((front, x1, 0), (right, x2, 0), (back, x1, tile[1]), (top, x2, tile[1]), (rear, 0, big[1] + gap), (mesh, tile[0], big[1] + gap)):
        put(a[:min(a.shape[0], H - y), :min(a.shape[1], W - x)], x, y)
    for i, a in enumerate(near[:2]):
        put(a, (x1, x2)[i], big[1] + gap)
    if len(near) > 2:
        sheet = np.concatenate([sheet, np.full((gap, W, 3), .93, np.float32), np.concatenate([near[2], np.full((tile[1], W - tile[0], 3), .93, np.float32)], 1)]) if like else sheet
    if like:
        side, said = compare(P, like, mask, look, (480, 480))
        if side is not None:
            y = big[1] + gap * 2 + tile[1]
            room = max(side.shape[0], tile[1])
            if sheet.shape[0] < y + room:
                sheet = np.concatenate([sheet, np.full((y + room - sheet.shape[0], W, 3), .93, np.float32)])
            w = min(side.shape[1], W - tile[0] - gap)
            sheet[y:y + side.shape[0], W - w:W] = side[:, :w]
    save_picture(sheet, path)
    if photo:
        p.inputs['Base Color'].default_value, p.inputs['Roughness'].default_value = (.60, .57, .53, 1), .75
        s.view_settings.exposure = -.25
        quality = 6
        save_picture(look('photo', (-.62, -1, .48), '', (1600, 1200), False), photo)
    bpy.data.objects.remove(floor)
    return said


def save_picture(a, path):
    h, w = a.shape[:2]
    im = bpy.data.images.new('sheet', w, h, alpha=False, float_buffer=False)
    im.pixels.foreach_set(np.concatenate([np.clip(a[::-1], 0, 1), np.ones((h, w, 1), np.float32)], 2).astype(np.float32).reshape(-1))
    im.filepath_raw, im.file_format = path, 'PNG'
    im.save()
    bpy.data.images.remove(im)


# ---------------------------------------------------------------- beside a picture

def load_picture(path):
    im = bpy.data.images.load(path)
    w, h = im.size
    a = np.empty(w * h * 4, np.float32)
    im.pixels.foreach_get(a)
    bpy.data.images.remove(im)
    return a.reshape(h, w, 4)[::-1]


def silhouette_of(picture, mask=None):
    """Where the thing is in a picture: its transparency, a mask made before, or whatever differs from the border."""
    if mask:
        return load_picture(mask)[..., 0] > .5
    if picture[..., 3].min() < .5:
        return picture[..., 3] > .5
    h, w = picture.shape[:2]
    k = max(2, min(h, w) // 40)
    rim = np.concatenate([picture[:k].reshape(-1, 4), picture[-k:].reshape(-1, 4), picture[:, :k].reshape(-1, 4), picture[:, -k:].reshape(-1, 4)])[:, :3]
    mean, spread = np.median(rim, 0), rim.std(0).mean()
    return np.linalg.norm(picture[..., :3] - mean, axis=2) > max(.11, 3.2 * spread)


def _fit(m, n=128):
    """A silhouette moved to the middle and scaled to its height or width, whichever is larger; proportions stay."""
    y, x = np.nonzero(m)
    if len(y) < 20:
        return None, None
    y0, y1, x0, x1 = y.min(), y.max() + 1, x.min(), x.max() + 1
    k = max(y1 - y0, x1 - x0)
    cy, cx = (y0 + y1) / 2, (x0 + x1) / 2
    g = (np.arange(n) + .5) / n * 1.06 - .53
    iy, ix = np.clip((cy + g * k).astype(int), 0, m.shape[0] - 1), np.clip((cx + g * k).astype(int), 0, m.shape[1] - 1)
    return m[np.ix_(iy, ix)], (cx, cy, k)


def _grow(m, r):
    out = m.copy()
    for _ in range(r):
        q = out.copy()
        q[1:] |= out[:-1]
        q[:-1] |= out[1:]
        q[:, 1:] |= out[:, :-1]
        q[:, :-1] |= out[:, 1:]
        out = q
    return out


def _surface(P, count=90000):
    """Points spread evenly over the whole skin."""
    tri = np.concatenate([p.co[np.array([(f[0], f[i], f[i + 1]) for f in p.faces for i in range(1, len(f) - 1)])] for p in P])
    area = np.linalg.norm(np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]), axis=1)
    rng = np.random.default_rng(3)
    pick = tri[rng.choice(len(tri), count, p=area / area.sum())]
    a, b = rng.random((2, count, 1))
    flip = a + b > 1
    a, b = np.where(flip, 1 - a, a), np.where(flip, 1 - b, b)
    return pick[:, 0] + (pick[:, 1] - pick[:, 0]) * a + (pick[:, 2] - pick[:, 0]) * b


def _seen(pts, turn, tilt, near, n=128):
    """The silhouette of points from a direction, seen from `near` sizes away (0: from infinitely far)."""
    a, e = math.radians(turn), math.radians(tilt)
    d = np.array((math.sin(a) * math.cos(e), -math.cos(a) * math.cos(e), math.sin(e)))
    right = np.array((math.cos(a), math.sin(a), 0))
    up = np.cross(d, right) * -1
    up = up if up[2] >= 0 else -up
    x, y, z = pts @ right, pts @ up, pts @ d
    if near:
        far = near * max(np.ptp(pts, 0))
        x, y = x * far / (far - z), y * far / (far - z)
    k = max(np.ptp(x), np.ptp(y), 1e-9)
    i = ((x - (x.min() + x.max()) / 2) / k / 1.06 + .5) * n
    j = (.5 - (y - (y.min() + y.max()) / 2) / k / 1.06) * n
    m = np.zeros((n, n), bool)
    m[np.clip(j.astype(int), 0, n - 1), np.clip(i.astype(int), 0, n - 1)] = True
    return ~_grow(~_grow(m, 1), 1)


def best_view(P, want):
    """From which side the model looks most like a silhouette: (overlap 0-1, turn, tilt, near)."""
    pts = _surface(P)
    pts = pts - (pts.min(0) + pts.max(0)) / 2
    few = pts[::4]
    n = want.shape[0]

    def score(q, *view):
        m = _seen(q, *view, n)
        return (m & want).sum() / max(1, (m | want).sum())
    got = sorted(((score(few, t, e, 3.0), t, e, 3.0) for t in range(-180, 180, 15) for e in (-8, 5, 20, 38, 62)), reverse=True)[:4]
    best = got[0]
    for _, t, e, f in got:
        step = 8
        cur = (score(pts, t, e, f), t, e, f)
        while step >= .5:
            tried = [(score(pts, *v), *v) for v in ((cur[1] + step, cur[2], cur[3]), (cur[1] - step, cur[2], cur[3]), (cur[1], cur[2] + step, cur[3]), (cur[1], cur[2] - step, cur[3]), (cur[1], cur[2], max(1.2, cur[3] * (1 - .06 * step))), (cur[1], cur[2], min(12.0, cur[3] * (1 + .06 * step))))]
            top = max(tried)
            if top[0] > cur[0] + 1e-4:
                cur = top
            else:
                step /= 2
        best = max(best, cur)
    return best


def compare(P, like, mask, look, px):
    """The picture, the model from the same side, and where their outlines differ. Returns (strip of three, sentences)."""
    photo = load_picture(like)
    sil = silhouette_of(photo, mask)
    want, box = _fit(sil, 160)
    if want is None or not .01 < sil.mean() < .97:
        return None, ['the thing in the picture could not be told from its background; give a picture on a plain one, or a cut-out PNG']
    over, turn, tilt, near = best_view(P, want)
    lo, hi = np.min([p.lo for p in P], 0), np.max([p.hi for p in P], 0)
    pts = _surface(P, 90000)
    mine = _seen(pts - (lo + hi) / 2, turn, tilt, near, 160)
    a, e = math.radians(turn), math.radians(tilt)
    d = (math.sin(a) * math.cos(e), -math.cos(a) * math.cos(e), math.sin(e))
    n = px[0]
    cx, cy, k = box
    g = (np.arange(n) + .5) / n * 1.06 - .53
    iy, ix = (cy + g * k).astype(int), (cx + g * k).astype(int)
    ok = np.outer((iy >= 0) & (iy < photo.shape[0]), (ix >= 0) & (ix < photo.shape[1]))
    crop = photo[np.ix_(np.clip(iy, 0, photo.shape[0] - 1), np.clip(ix, 0, photo.shape[1] - 1))]
    crop = np.where(ok[..., None], crop[..., :3] * crop[..., 3:] + .8 * (1 - crop[..., 3:]), .8).astype(np.float32)
    ours = look('like', d, f'the model, same side; outlines {over:.0%} alike', px, False, None, None, 50 * max(1.0, near / 2.5))
    # Red: the picture has it and the model does not. Blue: the model has too much.
    up = lambda m: np.repeat(np.repeat(m, n // 160 + 1, 0), n // 160 + 1, 1)[:n, :n] if n > 160 else m[:n, :n]
    grid = np.clip((np.arange(n) * 160 / n).astype(int), 0, 159)
    W, M = want[np.ix_(grid, grid)], mine[np.ix_(grid, grid)]
    diff = np.full((n, n, 3), .93, np.float32)
    diff[W & M] = (.62, .64, .66)
    diff[W & ~M] = (.86, .16, .12)
    diff[~W & M] = (.12, .36, .86)
    del up
    ry, rx = [np.ptp(np.nonzero(q)[i]) + 1 for q in (want,) for i in (0, 1)]
    my, mx = [np.ptp(np.nonzero(q)[i]) + 1 for q in (mine,) for i in (0, 1)]
    said = [f'beside the picture: outlines {over:.0%} alike from turn {turn:.0f}, tilt {tilt:.0f} degrees; width to height {rx / ry:.2f} in the picture, {mx / my:.2f} in the model']
    rows = []
    for name, half in (('top third', slice(0, 53)), ('middle third', slice(53, 107)), ('bottom third', slice(107, 160))):
        miss, extra = (want[half] & ~mine[half]).sum() / want.sum(), (mine[half] & ~want[half]).sum() / want.sum()
        if max(miss, extra) > .02:
            rows.append(f'{name}: {miss:.0%} missing, {extra:.0%} too much')
    if rows:
        said.append('where it differs: ' + '; '.join(rows) + ' (red is missing, blue is too much)')
    if over < .88:
        said.append(f'PROPORTIONS: {over:.0%} is not close. Measure widths and heights in the picture as shares of the whole and correct the sections; aim for 93% or more')
    return np.concatenate([crop, ours, diff], 1), said
