"""Builds the people of the video studio. A tool for making the shipped files, not part of the app.

It runs in Blender with the MPFB add-on (GPL) and MakeHuman's CC0 assets installed in a separate profile, and saves each person
as a plain .blend that needs neither: body, skin, eyes, teeth, brows, lashes, clothes, a skeleton with fingers, 52 face
expressions and 15 mouth shapes for speech. What it saves holds only CC0 material.

    blender --background --python cast.py -- OUT_FOLDER [name ...]
"""
import bpy, importlib, math, os, sys
import numpy as np
from mathutils import Vector
from mathutils.kdtree import KDTree

bpy.ops.preferences.addon_enable(module='bl_ext.user_default.mpfb')
_s = lambda n: importlib.import_module('bl_ext.user_default.mpfb.services.' + n)
Human, Target, Location = _s('humanservice').HumanService, _s('targetservice').TargetService, _s('locationservice').LocationService
DATA = Location.get_user_data()

W, A, C = dict(african=.0, asian=.0, caucasian=1.0), dict(african=.0, asian=1.0, caucasian=.0), dict(african=1.0, asian=.0, caucasian=.0)
mix = lambda **k: {'african': 0.0, 'asian': 0.0, 'caucasian': 0.0, **k}
# sex 0 female, 1 male; age .5 is about 25, .62 about 40, .8 about 60. shape: MakeHuman targets that make a face its own.
CAST = {
    'ana': dict(sex=0, age=.50, muscle=.50, weight=.46, height=.52, race=mix(caucasian=.85, asian=.15), skin='young_caucasian_female', tone=(1.18, .74), eyes='green', brows='eyebrow001', lashes='eyelashes01',
                hair=('long', 'dark brown'), dye={'boots': '#5a3a26', 'pants': '#4a4a52'}, wear=['toigo_fisherman_sweater', 'toigo_wool_pants', 'toigo_ankle_boots_female'],
                shape={'head/head-oval': .5, 'nose/nose-scale-horiz-decr': .3, 'nose/nose-point-up': .2, 'mouth/mouth-scale-horiz-incr': .15, 'cheek/l-cheek-bones-incr': .35, 'cheek/r-cheek-bones-incr': .32, 'eyes/l-eye-scale-incr': .15, 'eyes/r-eye-scale-incr': .16, 'chin/chin-width-decr': .2}),
    'maya': dict(sex=0, age=.52, muscle=.5, weight=.50, height=.46, race=mix(caucasian=.45, asian=.35, african=.2), skin='onlytheghosts_young_eurasian_female', tone=(1.05, .80), eyes='brown', brows='eyebrow010', lashes='eyelashes01',
                 hair=('wavy', 'black'), dye={'sweater': '#cfc0a6'}, wear=['toigo_fisherman_sweater', 'toigo_long_full_skirt', 'toigo_ballet_flats'], shape={'head/head-round': .25, 'nose/nose-hump-incr': .25, 'eyes/l-eye-height2-incr': .3, 'eyes/r-eye-height2-incr': .3, 'mouth/mouth-lowerlip-volume-incr': .4}),
    'amara': dict(sex=0, age=.5, muscle=.55, weight=.48, height=.56, race=mix(african=.9, caucasian=.1), skin='young_african_female', eyes='brown', brows='eyebrow008', lashes='eyelashes01',
                  hair=('afro', 'black'), dye={'dress': '#b0602a', 'boots': '#3a2a22'}, wear=['toigo_shift_dress', 'toigo_ankle_boots_female'], shape={'head/head-diamond': .3, 'cheek/l-cheek-bones-incr': .5, 'cheek/r-cheek-bones-incr': .5, 'forehead/forehead-scale-vert-incr': .2}),
    'mei': dict(sex=0, age=.5, muscle=.48, weight=.42, height=.42, race=mix(asian=.95, caucasian=.05), skin='young_asian_female', eyes='brown', brows='eyebrow001', lashes='eyelashes01',
                hair=('bob', 'black'), wear=['toigo_female_double', 'shoes03'], shape={'head/head-oval': .3, 'chin/chin-height-decr': .2, 'nose/nose-scale-vert-decr': .2}),
    'ingrid': dict(sex=0, age=.80, muscle=.45, weight=.55, height=.5, race=W, skin='old_caucasian_female', eyes='blue', brows='eyebrow010', lashes='eyelashes01',
                   hair=('bob', 'grey'), dye={'sweater': (0.13, 0.55, 0.75), 'pants': '#8a7c68'}, wear=['toigo_fisherman_sweater', 'toigo_wool_pants', 'shoes04', 'spamrakuen_tbm'], shape={'head/head-rectangular': .3, 'nose/nose-hump-incr': .3, 'neck/neck-double-incr': .4}),
    'leo': dict(sex=1, age=.52, muscle=.62, weight=.48, height=.60, race=mix(caucasian=.9, asian=.1), skin='young_caucasian_male', eyes='brownlight', brows='eyebrow012', lashes='eyelashes01',
                hair=('swept', 'brown'), wear=['male_casualsuit05', 'shoes01'], shape={'head/head-square': .4, 'chin/chin-prominent-incr': .3, 'nose/nose-width2-decr': .2, 'chin/chin-jaw-drop-incr': .2}),
    'raj': dict(sex=1, age=.60, muscle=.55, weight=.55, height=.55, race=mix(caucasian=.5, asian=.3, african=.2), skin='middleage_asian_male', eyes='brown', brows='eyebrow009', lashes='eyelashes01',
                hair=('short', 'black'), wear=['male_casualsuit01', 'shoes02'], shape={'head/head-rectangular': .3, 'nose/nose-hump-incr': .4, 'nose/nose-scale-vert-incr': .2}),
    'kofi': dict(sex=1, age=.5, muscle=.72, weight=.5, height=.64, race=mix(african=.95, caucasian=.05), skin='young_african_male', eyes='brown', brows='eyebrow012', lashes='eyelashes01',
                 hair=('crop', 'black'), dye={'polo': '#f0ece4', 'wool': '#7a6c50'}, wear=['namuhekam_male_polo', 'toigo_wool_pants', 'shoes05'], shape={'head/head-square': .3, 'cheek/l-cheek-bones-incr': .3, 'cheek/r-cheek-bones-incr': .3}),
    'kenji': dict(sex=1, age=.58, muscle=.5, weight=.46, height=.5, race=A, skin='middleage_asian_male', eyes='brown', brows='eyebrow012', lashes='eyelashes01',
                  hair=('fringe', 'black'), wear=['toigo_male_suit_3', 'shoes03'], shape={'head/head-diamond': .2, 'chin/chin-width-incr': .2}),
    'walter': dict(sex=1, age=.84, muscle=.45, weight=.6, height=.55, race=W, skin='old_caucasian_male', eyes='grey', brows='eyebrow009', lashes='eyelashes01',
                   hair=('short', 'white'), wear=['male_worksuit01', 'shoes02'], shape={'head/head-rectangular': .3, 'nose/nose-scale-vert-incr': .4, 'ears/l-ear-scale-incr': .4, 'ears/r-ear-scale-incr': .4}),
}


def asset(kind, name, ext='.mhclo'):
    d = os.path.join(DATA, kind, name)
    if not os.path.isdir(d):   # The beginning of a name will do.
        d = os.path.join(DATA, kind, min(f for f in os.listdir(os.path.join(DATA, kind)) if f.startswith(name)))
    return os.path.join(d, next(f for f in sorted(os.listdir(d)) if f.endswith(ext)))


def world_points(o, coords=None):
    n = len(o.data.vertices)
    c = np.empty(n * 3)
    if coords is None:
        o.data.vertices.foreach_get('co', c)
    else:
        coords.foreach_get('co', c)
    return c.reshape(-1, 3)


def build(name, spec, out):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.preferences.addon_enable(module='bl_ext.user_default.mpfb')
    info = Target.get_default_macro_info_dict()
    info.update(gender=float(spec['sex']), age=spec['age'], muscle=spec['muscle'], weight=spec['weight'], height=spec['height'], proportions=spec.get('proportions', .72), cupsize=.45, firmness=.6, race=dict(spec['race']))
    body = Human.create_human(macro_detail_dict=info, feet_on_ground=True)
    body.name = name
    base = os.path.join(Location.get_mpfb_data('targets'))
    for t, v in spec['shape'].items():
        p = os.path.join(base, t + '.target.gz')
        if os.path.exists(p):
            Target.load_target(body, p, weight=v, name=os.path.basename(t))
        else:
            print('F no target', t)
    rig = Human.add_builtin_rig(body, 'default')
    rig.name = name + ' rig'
    Human.set_character_skin(asset('skins', spec['skin'], '.mhmat'), body, skin_type='ENHANCED_SSS')
    parts = {}
    for kind, folder, item in (('Eyes', 'eyes', 'high-poly'), ('Teeth', 'teeth', 'teeth_base'), ('Tongue', 'tongue', 'tongue01'), ('Eyebrows', 'eyebrows', spec['brows']), ('Eyelashes', 'eyelashes', spec['lashes'])):
        alt = None
        o = Human.add_mhclo_asset(asset(folder, item), body, asset_type=kind, subdiv_levels=0, material_type='MAKESKIN')
        parts[kind.lower()] = o
        o.name = f'{name} {kind.lower()}'
    for k, w in enumerate(spec['wear']):
        o = Human.add_mhclo_asset(asset('clothes', w), body, asset_type='Clothes', subdiv_levels=0, material_type='MAKESKIN')
        o.name = f'{name} wear {k} {w}'
        parts[f'wear {k}'] = o
    print('F built', name, [o.name for o in bpy.data.objects], 'mods', [(m.name, m.type) for m in body.modifiers][:12])
    return body, rig, parts


def tree_of(o):
    from mathutils.bvhtree import BVHTree
    dg = bpy.context.evaluated_depsgraph_get()
    ev = o.evaluated_get(dg)
    me = ev.to_mesh()
    t = BVHTree.FromPolygons([o.matrix_world @ v.co for v in me.vertices], [tuple(p.vertices) for p in me.polygons])
    ev.to_mesh_clear()
    return t


def tuck(under, covers, out=.035, into=.045, least=260, sure=()):
    """Which points of a surface lie beneath clothing, seen along their own normals. They are cut away, so nothing pokes through."""
    trees = [tree_of(o) for o in covers]
    w, nm = under.matrix_world, under.matrix_world.to_3x3().inverted_safe().transposed()
    hidden = set()
    for v in under.data.vertices:
        p, n = w @ v.co, (nm @ v.normal).normalized()
        for t in trees:
            a, b = t.ray_cast(p + n * .0004, n, out), t.ray_cast(p, -n, into)
            if a[0] is not None or (b[0] is not None and b[1].dot(n) > .35):
                hidden.add(v.index)
                break
    link = [[] for _ in under.data.vertices]
    for e in under.data.edges:
        a, b = e.vertices
        link[a].append(b)
        link[b].append(a)
    # A few points the rays missed must not leave islands of skin: only large visible parts stay, such as the head and hands.
    left, stay = set(range(len(link))) - hidden, set()
    while left:
        part, todo = set(), [left.pop()]
        while todo:
            i = todo.pop()
            part.add(i)
            for j in link[i]:
                if j in left:
                    left.discard(j)
                    todo.append(j)
        if len(part) >= min(least, len(link) * .05):
            stay |= part
    hidden = set(range(len(link))) - stay
    for _ in range(2):   # Two rings stay under every edge of the clothes.
        hidden = {i for i in hidden if all(j in hidden for j in link[i])}
    return hidden | set(sure)


def sink(under, covers, deep=.004, reach=.035):
    """What is left of a lower layer near the edge of the one above goes back beneath it, in every expression too."""
    trees = [tree_of(o) for o in covers]
    w = under.matrix_world
    nm, back = w.to_3x3().inverted_safe().transposed(), w.inverted_safe()
    move = {}
    for v in under.data.vertices:
        p, n = w @ v.co, (nm @ v.normal).normalized()
        for t in trees:
            hit, hn, _, far = t.ray_cast(p + n * .002, -n, reach)
            if hit is not None and hn.dot(n) > .35:
                q = hit - n * deep
                if v.index not in move or (q - p).length > move[v.index].length:
                    move[v.index] = q - p
    # Neighbours follow half way, so no step shows.
    soft = {}
    for e in under.data.edges:
        a, b = e.vertices
        for i, j in ((a, b), (b, a)):
            if i in move and j not in move:
                soft.setdefault(j, []).append(move[i] * .45)
    for j, ms in soft.items():
        move[j] = sum(ms, ms[0] * 0) / len(ms)
    turn = back.to_3x3()
    keys = under.data.shape_keys.key_blocks if under.data.shape_keys else []
    for i, d in move.items():
        d = turn @ d
        under.data.vertices[i].co += d
        for k in keys:
            k.data[i].co += d
    under.data.update()
    return len(move)


LAYERS = ('elegant', 'worksuit', 'casualsuit05', 'suit_3', 'double')   # Several layers in one piece: they must move together.
OPEN = ('skirt', 'dress', 'robe', 'kimono')   # Legs stay whole beneath these: they swing.
SOLID = ('boot', 'shoe', 'flat', 'fedora', 'tbm', 'glass', 'hat')


def loosen(o, body, gap, rounds=14, layers=False, waist=None):
    """Cloth is not skin: it hangs over hollows and stands off by `gap`."""
    import bmesh
    bm = bmesh.new()   # Seams that only touch are sewn, or they would gape.
    bm.from_mesh(o.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=.0002)
    bmesh.ops.remove_doubles(bm, verts=[v for v in bm.verts if v.is_boundary], dist=.0035)
    todo = {e for e in bm.edges if e.is_boundary}
    while todo:   # Small slits are sewn shut; collars, cuffs and hems are long.
        ring, ends = [], [todo.pop()]
        while ends:
            e = ends.pop()
            ring.append(e)
            for v in e.verts:
                for q in v.link_edges:
                    if q in todo:
                        todo.discard(q)
                        ends.append(q)
        if len(ring) <= 16:
            bmesh.ops.remove_doubles(bm, verts=list({v for e in ring for v in e.verts if v.is_valid}), dist=.014)
            todo = {e for e in todo if e.is_valid}
    bm.to_mesh(o.data)
    bm.free()
    t = tree_of(body)
    w, back = o.matrix_world, o.matrix_world.inverted_safe()
    n = len(o.data.vertices)
    link = [[] for _ in range(n)]
    faces = np.zeros(n)
    for e in o.data.edges:
        a, b = e.vertices
        link[a].append(b)
        link[b].append(a)
    used = {}
    for p in o.data.polygons:
        for k in p.edge_keys:
            used[k] = used.get(k, 0) + 1
    rim = {i for k, c in used.items() if c == 1 for i in k}
    P = world_points(o)
    start = P.copy()
    gaps = np.full(n, gap)
    if waist:   # Under a pullover the waistband lies close.
        gaps = np.interp(P[:, 2].max() - P[:, 2], (.10, .28), (waist, gap))
    for r in range(0 if layers else rounds):
        Q = P.copy()
        for i in range(n):
            if link[i] and i not in rim:
                Q[i] = P[i] * .5 + P[link[i]].mean(0) * .5
        for i in range(n):
            hit, nor, _, far = t.find_nearest(Q[i].tolist())
            if hit is None:
                continue
            side = (type(hit)(Q[i].tolist()) - hit).dot(nor)
            want = gaps[i] * (.35 if i in rim else 1)
            if side < want or (waist and gaps[i] < gap * .6 and side > want + .001):
                Q[i] = Q[i] + np.array(nor) * (want - side)
        P = Q
    if layers:   # A shirt under a jacket: everything moves out together, the outer layer as far as the inner.
        for i in range(n):
            hit, nor, _, far = t.find_nearest(P[i].tolist())
            if hit is not None and far < .08:
                P[i] += np.array(nor) * .004
    for i, v in enumerate(o.data.vertices):
        v.co = back @ type(v.co)(P[i].tolist())
    o.data.update()
    return float(np.linalg.norm(P - start, axis=1).mean() * 1000)


def cut(o, gone):
    import bmesh
    bm = bmesh.new()
    bm.from_mesh(o.data)
    bm.verts.ensure_lookup_table()
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if all(v.index in gone for v in f.verts)], context='FACES')
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')
    bm.to_mesh(o.data)
    bm.free()


def jpeg(image, quality=93, size=None):
    """The same picture as a small packed JPEG."""
    import tempfile
    if size and max(image.size) > size:
        image.scale(size, round(size * image.size[1] / image.size[0]))
    path = os.path.join(tempfile.gettempdir(), f'cast-{os.getpid()}-{abs(hash(image.name))}.jpg')
    copy = image.copy()
    copy.file_format = 'JPEG'
    copy.save(filepath=path, quality=quality)
    new = bpy.data.images.load(path)
    new.name = image.name.rsplit('.', 1)[0]
    new.colorspace_settings.name = image.colorspace_settings.name
    new.pack()
    new.filepath = ''
    bpy.data.images.remove(copy)
    os.remove(path)
    return new


def scalp_of(body, rig):
    """Where hair grows, 0-1, as a vertex group, from the size of the head."""
    pts = np.array([body.matrix_world @ v.co for v in body.data.vertices])
    neck = rig.data.bones['head'].head_local
    top = pts[:, 2].max()
    head = pts[pts[:, 2] > neck.z + (top - neck.z) * .15]
    x1, y0, y1 = np.abs(head[:, 0]).max(), head[:, 1].min(), head[:, 1].max()
    skull = pts[pts[:, 2] > neck.z + (top - neck.z) * .55]
    wide, front, back = np.abs(skull[:, 0]).max(), skull[:, 1].min(), skull[:, 1].max()
    tall = top - neck.z
    g = body.vertex_groups.new(name='scalp')
    for v, p in zip(body.data.vertices, pts):
        f = (p[1] - front) / (back - front)     # 0 at the forehead, 1 behind.
        side = abs(p[0]) / wide
        z = (p[2] - neck.z) / tall
        if f < .16:
            line = .840 + .045 * min(1, side * 1.3) ** 2
        elif f < .40:
            line = np.interp(f, (.16, .24, .33, .40), (.86, .80, .66, .60))
        elif f < .62:
            line = np.interp(f, (.40, .47, .56, .62), (.60, .62, .56, .40))   # Over the ear.
        else:
            line = np.interp(f, (.62, .75, 1.0), (.36, .22, .16))
        w = (z - line) / .055
        if w > 0 and (side < .93 or z > line + .02):
            g.add([v.index], float(min(1, w)), 'REPLACE')


def carry(body, part, near=4):
    """Expressions for things that sit on the face: each point moves with the skin around it."""
    keys = [k for k in body.data.shape_keys.key_blocks if k.name.startswith(('face ', 'say '))]
    basis = world_points(body, body.data.shape_keys.reference_key.data)
    tree = KDTree(len(basis))
    for i, c in enumerate(basis):
        tree.insert(c, i)
    tree.balance()
    own = world_points(part)
    idx, wgt = np.empty((len(own), near), int), np.empty((len(own), near))
    for i, c in enumerate(own):
        for k, (_, j, d) in enumerate(tree.find_n(c, near)):
            idx[i, k], wgt[i, k] = j, 1 / (d + .0004) ** 2
    wgt /= wgt.sum(1, keepdims=True)
    part.shape_key_add(name='Basis')
    for k in keys:
        delta = world_points(body, k.data) - basis
        move = (delta[idx] * wgt[..., None]).sum(1)
        if np.abs(move).max() < 2e-5:
            continue
        q = part.shape_key_add(name=k.name)
        q.data.foreach_set('co', (own + move).reshape(-1))
        q.value = 0


def finish(name, spec, body, rig, parts, out):
    import people
    sc = bpy.context.scene
    # The face as it is becomes the resting shape.
    Target.bake_targets(body)
    for folder, tag in (('faceunits', 'face '), ('visemes', 'say ')):
        d = os.path.join(DATA, 'targets', folder)
        for f in sorted(os.listdir(d)):
            if f.endswith('.target') and (tag == 'face ' or f.startswith('viseme_')):
                n = f[:-7].replace('viseme_', '')
                Target.load_target(body, os.path.join(d, f), weight=0.0, name=tag + n)
    print('F keys', len(body.data.shape_keys.key_blocks), [k.name for k in body.data.shape_keys.key_blocks][:4])
    for k in ('teeth', 'tongue', 'eyebrows', 'eyelashes'):
        carry(body, parts[k])
    # Shoes and some clothes say themselves which skin they cover.
    told = {g.index for g in body.vertex_groups if g.name.startswith('Delete.')}
    sure = {v.index for v in body.data.vertices if any(g.group in told and g.weight > .1 for g in v.groups)}
    # Everything the add-on left on the objects goes; only the skeleton keeps moving them.
    for o in bpy.data.objects:
        if o.type == 'MESH':
            for m in list(o.modifiers):
                if m.type != 'ARMATURE':
                    o.modifiers.remove(m)
    w = [parts[k] for k in sorted(parts) if k.startswith('wear')]
    helpers = {v.index for v in body.data.vertices if not any(body.vertex_groups[g.group].name == 'body' for g in v.groups)}
    # The whole body stays as an unseen shape that cloth falls on.
    shape = body.copy()
    shape.data = body.data.copy()
    shape.name = f'{name} shape'
    bpy.context.collection.objects.link(shape)
    shape.shape_key_clear()
    cut(shape, helpers)
    shape.data.materials.clear()
    shape.hide_render = True
    for i, o in enumerate(w):
        if not any(k in o.name for k in SOLID):
            print('F loosened', o.name, 'mm', round(loosen(o, shape, spec.get('loose', (.014, .017))[min(i, 1)], layers=any(k in o.name for k in LAYERS), waist=.003 if i else None), 1))
    w = [o for o in w if 'tbm' not in o.name and 'glass' not in o.name]
    # Hide what lies under clothes: skin first, then lower layers under upper ones.
    gone = tuck(body, w, sure=sure)
    neck = rig.data.bones['neck02'].head_local.z
    gone = {i for i in gone if (body.matrix_world @ body.data.vertices[i].co).z < neck}
    if any(k in o.name for o in w for k in OPEN):
        hip = rig.data.bones['upperleg01.L'].head_local.z + .02
        shoes = tuck(body, [o for o in w if any(k in o.name for k in SOLID)], sure=sure) if any(any(k in o.name for k in SOLID) for o in w) else set()
        gone = {i for i in gone if (body.matrix_world @ body.data.vertices[i].co).z > hip or i in shoes}
    under = [(o, tuck(o, w[:i], .045, .05)) for i, o in enumerate(w) if i]
    scalp_of(body, rig)
    cut(body, helpers | gone)
    for o, g in under:
        cut(o, g)
    for i, o in enumerate(w):
        if i:
            print('F sunk', o.name, sink(o, w[:i]))
    print('F sunk skin', sink(body, w))
    print('F cut', len(gone), 'of the skin,', [len(g) for _, g in under], 'of the clothes')
    d = os.path.join(DATA, 'skins', spec['skin'])
    png = max((f for f in os.listdir(d) if f.lower().endswith(('.png', '.jpg')) and 'nrm' not in f.lower() and 'spec' not in f.lower()), key=lambda f: os.path.getsize(os.path.join(d, f)))
    img = jpeg(bpy.data.images.load(os.path.join(d, png)))
    at = {'white': '#b8a898', 'grey': '#94887c', 'brown': '#3a2418'}.get(spec['hair'][1], '#1e1410')
    skin = people.flesh(f'{name} skin', img, spec.get('tone'), age=max(0, (spec['age'] - .55) * 2.4), hair=at)
    k = body.vertex_groups['scalp'].index
    body.data.attributes.new('roots', 'FLOAT', 'POINT').data.foreach_set('value', [next((max(0, g.weight * 1.4 - .4) for g in v.groups if g.group == k), 0.0) for v in body.data.vertices])
    body.data.materials.clear()
    body.data.materials.append(skin)
    body.data.polygons.foreach_set('material_index', [0] * len(body.data.polygons))
    iris = bpy.data.images.load(os.path.join(DATA, 'eyes', 'materials', spec['eyes'] + '_eye.png'))
    iris.pack()
    eye = people.wet_eye(f'{name} eyes', iris, {'green': (.5, .60, .8), 'brown': (.522, .62, .62), 'brownlight': (.515, .7, .75)}.get(spec['eyes'], (.5, .75, .75)))
    parts['eyes'].data.materials.clear()
    parts['eyes'].data.materials.append(eye)
    for o in [parts[k] for k in sorted(parts) if k.startswith('wear')]:   # Clothes keep their photographs, on a cloth that behaves like cloth.
        people.photo_cloth(o, next((c for k, c in spec.get('dye', {}).items() if k in o.name), None))
        for m in o.data.materials:
            for n in m.node_tree.nodes:
                if n.type == 'TEX_IMAGE' and n.image and not n.image.packed_file:
                    alpha = n.outputs['Alpha'].links
                    n.image.pack() if alpha else setattr(n, 'image', jpeg(n.image))
    brow = people.brows(parts['eyebrows'], spec['hair'][1], name)
    for k in ('eyebrows',):
        bpy.data.objects.remove(parts.pop(k))
    keep = [body, rig, brow, shape, *parts.values()]
    for o in keep:
        for q in list(o.keys()):
            del o[q]
        if o.type == 'MESH':
            for p in o.data.polygons:
                p.use_smooth = True
    for o in list(bpy.data.objects):
        if o not in keep:
            bpy.data.objects.remove(o)
    for o in keep:
        if ' wear ' in o.name:
            o['layers'], o['solid'], o['open'] = (any(k in o.name for k in q) for q in (LAYERS, SOLID, OPEN))
    rig['hair'], rig['colour'], rig['person'] = spec['hair'][0], spec['hair'][1], name
    for t in list(bpy.data.texts):
        bpy.data.texts.remove(t)
    for _ in range(4):
        bpy.data.orphans_purge(do_recursive=True)
    for im in bpy.data.images:
        if not im.packed_file and im.source == 'FILE':
            im.pack()
    os.makedirs(out, exist_ok=True)
    path = os.path.join(out, name + '.blend')
    bpy.ops.wm.save_as_mainfile(filepath=path, compress=True, copy=True)
    print('F saved', path, round(os.path.getsize(path) / 1e6, 1), 'MB')


if __name__ == '__main__':
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'assets', 'video-studio'))
    args = sys.argv[sys.argv.index('--') + 1:]
    for n in args[1:] or CAST:
        finish(n, CAST[n], *build(n, CAST[n], args[0]), args[0])
