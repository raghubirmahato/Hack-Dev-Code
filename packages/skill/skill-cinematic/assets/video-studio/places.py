"""Whole places put together from scanned things: streets of real facades, furnished rooms, coasts and mountains.

library.py brings single scans; this file arranges them the way they stand in the world, with the wear, clutter and light
that make a picture look photographed. Whatever scan is missing is left out, so every place also works with a small library.
"""
import bpy, math, os, random, re
from mathutils import Matrix, Vector
import cine, library, world
from cine import TAU, Nodes, box, empty, link, mesh_object, rgb, scatter

KIT = 'modular_urban_apartments_facade'

# ---------------------------------------------------------------- scans, whole or in parts

def parts(name, only=None, skip=None, far=False):
    """Every part of a scanned model as {name: (mesh, place)}, ready to be used many times. only, skip: patterns for part names.
    Unlike library.model() it keeps the leaves and stems of potted plants, and it can choose one plant or book of a set."""
    bpy.context.view_layer.update()
    known = bpy.data.collections.get(f'parts {name} {far}')
    if known is None:
        known = bpy.data.collections.new(f'parts {name} {far}')
        path = os.path.join(library._folder(name), name + '.blend')
        with bpy.data.libraries.load(path, link=False) as (src, dst):
            dst.objects = list(src.objects)
        found = [o for o in dst.objects if o is not None]
        for img in bpy.data.images:
            if img.filepath and img.library is None and not os.path.exists(bpy.path.abspath(img.filepath)):
                local = os.path.join(library._folder(name), 'textures', os.path.basename(img.filepath.replace('\\', '/')))
                if os.path.exists(local):
                    img.filepath = local
        for o in found:
            link(o)
        bpy.context.view_layer.update()
        level = lambda o: int((re.search(r'_lod(\d)', o.name, re.I) or [0, 0])[1])
        want = min(max((level(o) for o in found), default=0), 1) if far else 0
        dg = bpy.context.evaluated_depsgraph_get()
        for o in found:
            if o.type == 'MESH' and len(o.data.polygons) and o.data.materials and level(o) == want and not re.match(r'wdg_|hlp_|Sphere|Cube|Plane', o.name):
                me = bpy.data.meshes.new_from_object(o.evaluated_get(dg), depsgraph=dg)
                m = o.matrix_world.copy()
                at = m.translation.copy()
                m.translation = (0, 0, 0)
                me.transform(m)
                q = bpy.data.objects.new(f'{o.name} part', me)
                q['part'], q.location = re.sub(r'_LOD\d.*|\.\d+$', '', o.name.strip()), at
                known.objects.link(q)
        for o in found:
            bpy.data.objects.remove(o)
    ok = lambda n: (not only or re.search(only, n)) and not (skip and re.search(skip, n))
    return {o['part']: (o.data, o.location.copy()) for o in known.objects if ok(o['part'])}


def put(name, loc=(0, 0, 0), turn=0.0, scale=1.0, only=None, skip=None, height=None, tilt=(0, 0), parent=None, far=False, centre=True):
    """Stand a scanned thing at loc and return its group, or None when it is not in the library. only: some of its parts."""
    if not library.has(name):
        return None
    found = parts(name, only, skip, far)
    if not found:
        return None
    root = empty(name)
    pts = [v + at for me, at in found.values() for v in (Vector(c) for c in _corners(me))]
    lo, hi = [min(q[i] for q in pts) for i in range(3)], [max(q[i] for q in pts) for i in range(3)]
    mid = Vector(((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, lo[2])) if centre else Vector()
    for part, (me, at) in found.items():
        o = link(bpy.data.objects.new(part, me), root)
        o.location = at - mid
    k = height / (hi[2] - lo[2]) if height else scale
    root.location, root.scale = loc, (k,) * 3
    root.rotation_euler = (math.radians(tilt[0]), math.radians(tilt[1]), math.radians(turn))
    root['size'] = [(hi[i] - lo[i]) * k for i in range(3)]
    if parent:
        root.parent = parent
    return root


def _corners(me):
    n = len(me.vertices)
    co = [0.0] * (n * 3)
    me.vertices.foreach_get('co', co)
    lo, hi = [min(co[i::3]) for i in range(3)], [max(co[i::3]) for i in range(3)]
    return [(x, y, z) for x in (lo[0], hi[0]) for y in (lo[1], hi[1]) for z in (lo[2], hi[2])]


def recolour(mat, dye=None, strength=.9, saturation=1.0, value=1.0, grime=0.0, rough=None):
    """A copy of a scanned material in another colour, keeping its wear. grime: dirt from the ground up, and rain streaks."""
    label = f'{mat.name} {dye} {saturation} {value} {grime} {rough}'
    if label in bpy.data.materials:
        return bpy.data.materials[label]
    m = mat.copy()
    m.name = label
    t = Nodes(cine.nodes_of(m))
    p = next(k for k in t.n if k.type == 'BSDF_PRINCIPLED')
    s = p.inputs['Base Color']
    col = s.links[0].from_socket if s.links else tuple(s.default_value)
    if dye:
        img = next((l.from_node.image for l in s.links if l.from_node.type == 'TEX_IMAGE'), None)
        grey = t.math('POWER', t.math('DIVIDE', t.add('ShaderNodeRGBToBW', {0: col}).outputs[0], library._mean(img) if img else .2), .65)
        col = t.mix(strength, col, t.add('ShaderNodeVectorMath', {0: rgb(dye)[:3], 'Scale': grey}, operation='SCALE').outputs[0])
    if saturation != 1 or value != 1:
        col = t.add('ShaderNodeHueSaturation', {'Saturation': saturation, 'Value': value, 'Color': col}).outputs[0]
    if grime:
        pos = t.add('ShaderNodeNewGeometry').outputs['Position']
        z = t.add('ShaderNodeSeparateXYZ', {0: pos}).outputs[2]
        low = t.math('MULTIPLY', t.ramp(t.math('MULTIPLY', z, .25), [(.0, 1.0), (.35, .15), (.8, 0.0)]), t.ramp(t.noise(pos, 1.3, 6, .65), [(.3, .3), (.7, 1.0)]))
        run = t.ramp(t.noise(t.add('ShaderNodeMapping', {'Vector': pos, 'Scale': (2.6, 2.6, .16)}).outputs[0], 1.0, 7, .6), [(.48, 0.0), (.72, 1.0)])
        cloud = t.ramp(t.noise(pos, .22, 6, .6), [(.3, .0), (.75, .8)])
        dirt = t.math('MULTIPLY', t.math('ADD', t.math('ADD', low, t.math('MULTIPLY', run, .55)), t.math('MULTIPLY', cloud, .4)), grime, True)
        col = t.mix(dirt, col, t.mix(.82, col, '#1d1915'))
    if not isinstance(col, tuple):
        t.l.new(col, s)
    if rough is not None:
        for l in list(p.inputs['Roughness'].links):
            t.l.remove(l)
        p.inputs['Roughness'].default_value = rough
    return m


def painted(mesh, swap):
    """A copy of a mesh with some of its materials changed: swap(material) gives the new one."""
    new = [swap(m) for m in mesh.materials]
    label = mesh.name + '|' + '|'.join(m.name for m in new)
    label = f'{mesh.name[:24]} {abs(hash(label)):x}'
    if label in bpy.data.meshes:
        return bpy.data.meshes[label]
    me = mesh.copy()
    me.name = label
    for i, m in enumerate(new):
        me.materials[i] = m
    return me


def unlike(mat, amount=.15):
    """Make every copy of an instanced thing a little darker or lighter than the next."""
    t = Nodes(cine.nodes_of(mat))
    p = next(k for k in t.n if k.type == 'BSDF_PRINCIPLED')
    s = p.inputs['Base Color']
    if s.links:
        k = t.math('ADD', 1 - amount, t.math('MULTIPLY', t.add('ShaderNodeObjectInfo').outputs['Random'], amount * 2))
        t.l.new(t.add('ShaderNodeVectorMath', {0: s.links[0].from_socket, 'Scale': k}, operation='SCALE').outputs[0], s)
    return mat


def daylight(name, towards=(0, 1), strength=1.0, power=4.0, colour='#fff0dc', soft=.55, height=None):
    """A photographed sky, turned so that its sun shines in the direction `towards` (x, y), with a sun lamp in the same place
    for crisp shadows. Returns the lamp. height: degrees above the horizon, when it should differ from the picture."""
    import numpy as np
    d = Vector((*towards, 0)).normalized()
    up = math.radians(height or 40)
    if library.has(name):
        w = library.sky(name, strength)
        env = next(k for k in w.node_tree.nodes if k.type == 'TEX_ENVIRONMENT')
        wide, tall = env.image.size
        px = np.empty(wide * tall * 4, np.float32)
        env.image.pixels.foreach_get(px)
        lum = px.reshape(tall, wide, 4)[:, :, :3].sum(2)
        ys, xs = np.nonzero(lum >= lum.max() * .5)
        turn = -(xs.mean() / wide - .5) * TAU
        up = math.radians(height) if height else max(math.radians(4), (ys.mean() / tall - .5) * math.pi)
        node = next(k for k in w.node_tree.nodes if k.type == 'MAPPING')
        node.inputs['Rotation'].default_value = (0, 0, turn - math.atan2(-d.y, -d.x))
    else:
        world.sky(10)
    lamp = world.sun(power, colour=colour, soft=soft)
    lamp.rotation_euler = Vector((d.x * math.cos(up), d.y * math.cos(up), -math.sin(up))).to_track_quat('-Z', 'Y').to_euler()
    return lamp

# ---------------------------------------------------------------- a street of scanned facades

# wall (a scan of the library or a colour for the plaster), stone trim, painted wood, how dirty
HOUSES = [('#7d5a48', '#6f5444', None, .8), ('#a59a84', '#968b78', '#23302b', .85), ('red_brick_03', '#857c6e', '#cfc8b8', .7), ('#83847f', '#73726d', '#1b2430', .85),
          ('brick_4', '#74685a', None, .7), ('#b5ab97', '#a29887', '#43281f', .85), ('red_bricks_04', '#8d8475', '#22262a', .7), ('#8c6e58', '#7d6b5a', '#c5bdab', .8)]


def old_glass(name='old glass', tint='#dfe9e6', dust=.10, wave=.35):
    """Window glass as it is in old houses: slightly wavy, so reflections bend, and a little dusty towards the frame."""
    if name in bpy.data.materials:
        return bpy.data.materials[name]
    m, t, p, out = cine.material(name)
    pos = t.add('ShaderNodeNewGeometry').outputs['Position']
    wavy = t.bump(t.noise(pos, 1.7, 2, .4), wave, .02)
    mirror = t.add('ShaderNodeBsdfGlossy', {'Color': (1, 1, 1, 1), 'Roughness': .015, 'Normal': wavy})
    clear = t.add('ShaderNodeBsdfTransparent', {'Color': rgb(tint)})
    face = t.math('ADD', .05, t.math('MULTIPLY', t.math('POWER', t.add('ShaderNodeLayerWeight', {'Blend': .5}).outputs['Facing'], 3.2), .9), True)
    pane = t.add('ShaderNodeMixShader', {0: face, 1: clear.outputs[0], 2: mirror.outputs[0]})
    dirt = t.math('MULTIPLY', t.ramp(t.noise(pos, 2.3, 7, .7), [(.4, .2), (.75, 1.0)]), dust)
    p.inputs['Base Color'].default_value, p.inputs['Roughness'].default_value = rgb('#a9a496'), .9
    t.l.new(t.add('ShaderNodeMixShader', {0: dirt, 1: pane.outputs[0], 2: p.outputs[0]}).outputs[0], out.inputs['Surface'])
    return m


def stains(mat, amount=.5, scale=1.0):
    """Lay the dirt of years over a ground material in world space: dark patches, drips and flattened chewing gum."""
    t = Nodes(cine.nodes_of(mat))
    p = next(k for k in t.n if k.type == 'BSDF_PRINCIPLED')
    s = p.inputs['Base Color']
    pos = t.add('ShaderNodeNewGeometry').outputs['Position']
    broad = t.ramp(t.noise(pos, .55 * scale, 7, .62), [(.38, 0.0), (.72, 1.0)])
    fine = t.ramp(t.noise(pos, 3.2 * scale, 8, .7, .6), [(.50, 0.0), (.70, 1.0)])
    gum = t.math('LESS_THAN', t.add('ShaderNodeTexVoronoi', {'Vector': pos, 'Scale': 2.7 * scale}).outputs[0], t.math('MULTIPLY', t.noise(pos, 1.1, 2), .085))
    dirt = t.math('MULTIPLY', t.math('ADD', t.math('ADD', t.math('MULTIPLY', broad, .55), t.math('MULTIPLY', fine, .4)), t.math('MULTIPLY', gum, .7)), amount, True)
    old = s.links[0].from_socket if s.links else tuple(s.default_value)
    t.l.new(t.mix(dirt, old, t.mix(.8, old, '#17140f')), s)
    return mat


def _dressed(part, look):
    """A piece of the facade kit in the colours of one house."""
    wall, trim, paint, dirt = look

    def swap(m):
        n = m.name.replace(KIT + '_', '')
        if n.startswith('plaster'):
            if wall and not wall.startswith('#') and library.has(wall):
                brick = bpy.data.materials.get(wall) or library.material(wall, 1.5, vary=False)
                return recolour(brick, grime=dirt)
            return recolour(m, wall if wall and wall.startswith('#') else None, grime=dirt)
        if n.startswith('trim_01'):
            return recolour(m, trim, .85, grime=dirt)
        if n.startswith(('trim_02', 'objects')):
            return recolour(m, paint, .92)
        return old_glass() if n.startswith('glass') else m
    me, _ = part
    new = painted(me, swap)
    if wall and not wall.startswith('#') and library.has(wall) and any(m.name.startswith(wall) for m in new.materials) and 'metres' not in new.uv_layers:
        uv = new.uv_layers.new(name='metres')
        for poly in new.polygons:
            for li in poly.loop_indices:
                c = new.vertices[new.loops[li].vertex_index].co
                uv.data[li].uv = (c.x + (c.y if abs(poly.normal.x) > .7 else 0), c.z + (c.y if abs(poly.normal.z) > .7 else 0))
        for k in [u.name for u in new.uv_layers if u.name != 'metres']:
            new.uv_layers.remove(new.uv_layers[k])
        new.uv_layers.active = new.uv_layers['metres']
        new.uv_layers['metres'].active_render = True
    return new


def lived_in(kind, width=2.9, height=2.75, deep=2.6):
    """The room behind a window, as one light mesh: walls, some furniture, curtains, and a lamp that is on when kind > 2."""
    name = f'lived in {kind} {width:.1f} {height:.1f}'
    if name in bpy.data.meshes:
        return bpy.data.meshes[name]
    rnd = random.Random(kind)
    lit = kind > 2
    warm = ('#ffb765', '#ffd09a', '#ff9f52', '#ffe2bd', '#ffc27c')[kind % 5]
    tone = ('#b7a78e', '#8f9aa0', '#a8957a', '#c2b6a2', '#7f8a78')[kind % 5]

    def lamp_lit(label, colour, power):
        m, t, p, _ = cine.material(label)
        p.inputs['Base Color'].default_value, p.inputs['Roughness'].default_value = rgb(colour), .9
        if lit:  # The glow of a lamp painted on the walls: it costs no light samples, however many windows there are.
            at = t.add('ShaderNodeTexCoord').outputs['Object']
            far = t.add('ShaderNodeVectorMath', {0: at, 1: (rnd.uniform(-.7, .7), 1.4, height * .78)}, operation='DISTANCE').outputs['Value']
            fall = t.math('DIVIDE', power * .7, t.math('ADD', .25, t.math('MULTIPLY', far, far)))
            t.l.new(t.mix(1.0, colour, warm, 'MULTIPLY'), p.inputs['Emission Color'])
            t.l.new(fall, p.inputs['Emission Strength'])
            m.cycles.emission_sampling = 'NONE'
        return m
    walls, wood = lamp_lit(f'{name} walls', tone, 2.6), lamp_lit(f'{name} wood', '#5a3a24', 2.2)
    h = world.Heap()
    w = width / 2
    y0, y1 = .30, .30 + deep
    h._add([(-w, y0, 0), (w, y0, 0), (w, y1, 0), (-w, y1, 0), (-w, y0, height), (w, y0, height), (w, y1, height), (-w, y1, height)], [(0, 1, 2, 3), (7, 6, 5, 4), (3, 2, 6, 7), (1, 5, 6, 2), (0, 3, 7, 4)], walls)
    side = rnd.choice((-1, 1))
    h.box((.9, .3, 1.9), (side * w * .55, y1 - .16, .95), wood)
    for k in range(4):
        h.box((.8, .2, rnd.uniform(.15, .3)), (side * w * .55, y1 - .3, .4 + k * .42), lamp_lit(f'{name} things {k}', rnd.choice(('#8a3a2a', '#3a5a6a', '#cfc4a8', '#5a6a44')), 2.4))
    h.box((.55, .02, .7), (-side * w * .4, y1 - .02, 1.5), lamp_lit(f'{name} picture', rnd.choice(('#c8b48a', '#6a7f8a', '#b06a4a')), 3))
    h.box((1.1, .5, .75), (-side * w * .4, y1 - .5, .38), wood)
    if lit:
        shade = cine.glow(f'{name} shade', warm, 14)
        shade.cycles.emission_sampling = 'NONE'
        h.round([(.02, .26), (.16, .24), (.24, .0), (.23, .0)], (rnd.uniform(-.5, .5), 1.4, height * .74), shade, 16)
    net = bpy.data.materials.get('net curtain') or world.surface('net curtain', '#e9e4d8', .9, vary=.05, through=.55)
    blind = bpy.data.materials.get('blind') or world.surface('blind', '#d9cfb8', .85, vary=.06, through=.4)
    n = 40
    share = (.0, .5, .34, .0, .3, .42, .25, .5)[kind % 8]
    for g in (-1, 1):
        if share:
            v = [(g * (w - .15 - (w - .15) * share * i / n), y0 + .06 + .028 * math.sin(i * 1.7 + kind) + .012 * math.sin(i * .6), z) for z in (.05, height - .1) for i in range(n + 1)]
            h._add(v, [(i, i + 1, n + 2 + i, n + 1 + i) for i in range(n)], net)
    if kind % 3 == 0:
        drop = rnd.uniform(.5, 1.5)
        h._add([(-w, y0 + .02, height - drop), (w, y0 + .02, height - drop), (w, y0 + .02, height), (-w, y0 + .02, height)], [(0, 1, 2, 3)], blind)
    o = h.done(name)
    me = o.data
    me.name = name
    bpy.data.objects.remove(o)
    return me


def fire_escape(storeys, step=3.0):
    """Iron balconies and ladders for the front of a house: one mesh, its first landing at z = 0."""
    name = f'fire escape {storeys} {step}'
    if name in bpy.data.meshes:
        return bpy.data.meshes[name]
    iron = bpy.data.materials.get('old iron') or world.surface('old iron', '#1a1b1c', .6, .5, vary=.25, grain=.3, scale=6)
    h = world.Heap()
    w, d = 3.6, 1.0
    for j in range(storeys):
        z = j * step
        for k in range(12):
            h.box((w, .035, .02), (0, -.06 - k * d / 12, z), iron, .002)
        for x in (-w / 2, 0, w / 2):
            h.box((.05, d, .05), (x, -d / 2, z - .03), iron, .004)
        for zz in (.45, .95):
            h.box((w, .03, .03), (0, -d, z + zz), iron, .003)
            for x in (-w / 2, w / 2):
                h.box((.03, d, .03), (x, -d / 2, z + zz), iron, .003)
        for k in range(25):
            h.box((.016, .016, .95), (-w / 2 + k * w / 24, -d, z + .48), iron, .001)
        for x in (-w / 2, w / 2):
            for k in range(6):
                h.box((.016, .016, .95), (x, -d + k * d / 6, z + .48), iron, .001)
        if j < storeys - 1:  # The ladder up to the next landing.
            for k in range(13):
                f = (k + .5) / 13
                h.box((.16, .5, .02), (-1.1 + f * 1.9, -.68, z + f * step), iron, .002)
            for y in (-.44, -.92):
                v = [(-1.15, y - .015, z), (-1.05, y - .015, z), (.85, y - .015, z + step), (.75, y - .015, z + step), (-1.15, y + .015, z), (-1.05, y + .015, z), (.85, y + .015, z + step), (.75, y + .015, z + step)]
                h._add(v, [(0, 1, 2, 3), (7, 6, 5, 4), (0, 4, 5, 1), (1, 5, 6, 2), (2, 6, 7, 3), (3, 7, 4, 0)], iron)
    o = h.done(name)
    me = o.data
    me.name = name
    bpy.data.objects.remove(o)
    return me


def house(bays=3, storeys=4, loc=(0, 0, 0), turn=0.0, look=0, lit=0.0, ground='door', escape=False, parent=None, seed=1, sign=None, goods=False):
    """A town house from the scanned facade kit: real window frames, cornices and doors, with rooms behind the glass. Its front
    faces -y and runs from x = 0 to 3 * bays. look: a row of HOUSES. ground: 'door' with steps, or 'shop'. Returns its group."""
    if not library.has(KIT):
        b = world.building(bays * 3, 10, storeys, ('red_brick_03', 'plastered_wall', 'brick_wall_10')[look % 3], shop=ground == 'shop', lit=lit, parent=parent, seed=seed)
        b.rotation_euler = (0, 0, math.radians(turn))
        b.location = Vector(loc) + Matrix.Rotation(math.radians(turn), 3, 'Z') @ Vector((bays * 1.5, 0, 0))
        return b
    rnd, look = random.Random(seed), HOUSES[look % len(HOUSES)] if isinstance(look, int) else look
    root, kit = empty('house', loc), parts(KIT)
    root.rotation_euler, root.parent = (0, 0, math.radians(turn)), parent

    def lay(part, x, z, y=0.0):
        o = link(bpy.data.objects.new(part, _dressed(kit[part], look)), root)
        o.location = (x, y, z)
        return o
    wide = bays * 3.0
    column = [rnd.choice(('large', 'double', 'small', 'large')) for _ in range(bays)]
    if bays > 2:
        column[-1] = column[0]
    door = rnd.choice((0, bays - 1))
    z = 0.0
    if ground == 'shop':
        shopfront(wide, root, lit, seed, sign, goods=goods)
        z = 3.9
    else:
        for i in range(bays):
            lay('dado_door_centered_large_01' if i == door else 'dado_standard_standard_01', (i + 1) * 3, z)
        for x in (0, wide):
            lay('dado_pier_pedestal_01', x, z)
        z = .5
    first = z
    for j in range(storeys):
        style = '01' if j == 0 else ('03' if j == storeys - 1 and storeys > 2 else '02')
        for i, k in enumerate(column):
            x = (i + 1) * 3
            if j == 0 and i == door and ground != 'shop':
                lay('wall_door_centered_large_01', x, z); lay('door_centered_large_01', x, z)
                continue
            lay(f'wall_window_centered_{k}_{style}', x, z); lay(f'window_centered_{k}_{style}', x, z)
            kind = rnd.randrange(3, 11) if rnd.random() < lit else rnd.randrange(3)
            r = link(bpy.data.objects.new('room', lived_in(kind)), root)
            r.location = (x - 1.5, 0, z + .05)
        for x in (0, wide):
            lay('wall_pier_standard_01', x, z)
        z += 3
        if j in (0, storeys - 1):
            for i in range(bays):
                lay('cornice_standard_standard_01', (i + 1) * 3, z)
            for x in (0, wide):
                lay('cornice_pier_standard_01', x, z)
            z += .2
    for i in range(bays):
        lay('crown_standard_standard_01', (i + 1) * 3, z)
    for x in (0, wide):
        lay('crown_pier_pedestal_01', x, z)
    # Sides, back and roof, so light does not come through and gaps between houses look right.
    wall = _dressed(kit['wall_standard_standard_01'], look).materials[0]
    o = mesh_object('shell', [(.0, .02, 0), (wide, .02, 0), (wide, 10, 0), (0, 10, 0), (0, .02, z + .3), (wide, .02, z + .3), (wide, 10, z + .3), (0, 10, z + .3)], [(1, 2, 6, 5), (3, 0, 4, 7), (2, 3, 7, 6), (4, 5, 6, 7)], wall, parent=root)
    library.unwrap(o)
    heap, stone_ = world.Heap(), bpy.data.materials.get('step stone') or cine.stone('step stone', '#7d776d', '#3a3631', '#9c958a', 2.5, .8, .8)
    iron = bpy.data.materials.get('old iron') or world.surface('old iron', '#1a1b1c', .6, .5, vary=.25, grain=.3, scale=6)
    if ground != 'shop':  # Steps with worn edges and an iron rail.
        x = door * 3 + 1.5
        for k in range(3):
            heap.box((2.3, .32 * (3 - k) + .1, .167), (x, -(.32 * (3 - k) + .1) / 2 + .05, .083 + k * .167), stone_, .015)
        for s in (-1, 1):
            for k in range(4):
                heap.round([(.014, 0), (.014, .95)], (x + s * 1.02, -.12 - k * .28, max(0, .5 - k * .167)), iron, 8)
            v = [(x + s * 1.02 + a, y, zz + b) for y, zz in ((0, 1.47), (-1.0, .93)) for a, b in ((-.022, -.02), (.022, -.02), (.022, .02), (-.022, .02))]
            heap._add(v, [(0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7), (4, 5, 6, 7)], iron)
    heap.round([(.05, 0), (.05, z - first + .1)], (wide - .26, -.09, .1 if ground != 'shop' else first), iron, 12)
    for k in range(int(z / 1.6)):
        heap.round([(.066, 0), (.066, .06)], (wide - .26, -.09, first + .4 + k * 1.6), iron, 12)
    grey = bpy.data.materials.get('cooler') or world.surface('cooler', '#aeaca3', .6, vary=.18, grain=.2)
    for j in range(1, storeys - 1):
        for i, k in enumerate(column):
            if k != 'double' and not escape and rnd.random() < .16:  # An old air conditioner in the window.
                heap.box((.62, .42, .40), (i * 3 + 1.5, -.16, first + j * 3 + .2 + .56), grey, .02)
                for q in range(7):
                    heap.box((.54, .01, .012), (i * 3 + 1.5, -.373, first + j * 3 + .62 + q * .045), iron, 0)
    heap.done('house details', root)
    if escape and storeys > 2:
        o = link(bpy.data.objects.new('fire escape', fire_escape(storeys - 1)), root)
        o.location = (1.5 * bays if bays % 2 else 3, -.02, first + 3.25)
    root['height'] = z + .75
    return root


def shopfront(width=9.0, parent=None, lit=0.0, seed=1, sign=None, high=3.9, goods=False):
    """The ground floor of a shop: panes in painted wood, a door, a lit window display, an awning or a neon sign.
    goods: put scanned things behind the glass, for shops near the camera."""
    rnd, root = random.Random(seed * 7), empty('shop')
    root.parent = parent
    paint = world.surface(f'shop paint {seed}', rnd.choice(('#1f3a33', '#5a1f1c', '#1e2a40', '#2a2622', '#3f4a2a', '#6a5a3a')), .38, vary=.14, grain=.12, coat=.25)
    stone_ = bpy.data.materials.get('step stone') or cine.stone('step stone', '#7d776d', '#3a3631', '#9c958a', 2.5, .8, .8)
    pane = old_glass('shop glass', '#eef4f3', .05, .12)
    h = world.Heap()
    h.box((width, .3, .12), (width / 2, .05, .06), stone_, .01)
    h.box((width, .34, .72), (width / 2, .0, high - .62), paint, .015)
    h.box((width + .1, .5, .12), (width / 2, -.06, high - .20), paint, .02)
    h.box((width, .3, .16), (width / 2, .05, high - .06), stone_, .01)
    bays = max(2, round(width / 2.2))
    door, step = rnd.randrange(bays), width / bays
    for i in range(bays + 1):
        h.box((.24, .28, high - .9), (min(max(i * step, .12), width - .12), .02, (high - .9) / 2 + .1), paint, .02)
        h.box((.30, .32, .16), (min(max(i * step, .15), width - .15), .02, high - 1.06), paint, .02)
        h.box((.30, .32, .30), (min(max(i * step, .15), width - .15), .02, .25), paint, .02)
    for i in range(bays):
        x = (i + .5) * step
        low = .12 if i == door else .62
        if i != door:
            h.box((step - .2, .16, .5), (x, .05, .37), paint, .01)
            h.box((step - .5, .02, .34), (x, -.035, .37), paint, .008)
        h.box((step - .2, .07, .07), (x, .06, 2.45), paint, .006)
        for s in (-1, 1):
            h.box((.06, .07, high - 1.0 - low), (x + s * (step / 2 - .15), .06, (high - 1.0 + low) / 2), paint, .006)
        if i == door:
            for s in (-1, 1):
                h.box((.11, .05, 2.2), (x + s * .42, .10, 1.24), paint, .008)
            h.box((.8, .05, .3), (x, .10, .28), paint, .008); h.box((.03, .06, .5), (x + .36, .03, 1.2), bpy.data.materials.get('brass') or cine.gold('brass', '#b08a48', .3), .006)
        box('shop pane', (step - .2, .008, high - 1.0 - low), (x, .08, (high - 1.0 + low) / 2), pane, 0, root)
    inside = lived_shop(width, high - .8, seed, lit)
    o = link(bpy.data.objects.new('shop inside', inside), root)
    o.location = (0, 0, .12)
    h.done('shopfront', root)
    if rnd.random() < .6 and not sign:  # A striped awning, a little faded.
        a, b = rnd.choice((('#7a2620', '#ddd4c0'), ('#24463c', '#ddd4c0'), ('#2a3a58', '#d8d2c4')))
        for k, c in enumerate((a, b)):
            m = bpy.data.materials.get(f'awning {c}') or world.surface(f'awning {c}', c, .85, vary=.2, grain=.2, through=.25)
            n = int(width / .3)
            hh = world.Heap()
            for i in range(k, n, 2):
                x0, x1 = i * width / n, (i + 1) * width / n
                sag = lambda f: .05 * math.sin(math.pi * f)
                row = [(-.12, high - .95), (-.6, high - 1.14 - sag(.4)), (-1.05, high - 1.36), (-1.06, high - 1.58)]
                v = [(x, y, z) for y, z in row for x in (x0, x1)]
                hh._add(v, [(q * 2, q * 2 + 1, q * 2 + 3, q * 2 + 2) for q in range(3)], m)
            hh.done('awning', root)
    if sign:
        world.neon(sign, .62, rnd.choice(('#ff2038', '#18a0ff', '#ff9414', '#ff3898')), 6, (width / 2, -.24, high - .62)).parent = root
    kind = trade(width, root, seed, lit) if goods else rnd.choice(('grocer', 'tailor', 'bakery', 'hardware', 'laundry'))
    if not sign:  # Painted letters, chalky with age.
        text = {'books': 'BOOKS', 'plants': 'FLOWERS', 'antiques': 'ANTIQUES', 'cafe': 'CAFE'}.get(kind, kind.upper())
        world.words(text, .36, bpy.data.materials.get('sign paint') or world.surface('sign paint', '#d9cfb4', .6, vary=.2, grain=.2), .012, loc=(width / 2, -.176, high - .74), bevel=.002).parent = root
    return root


def passer_by(who, path, begin=0, **style):
    """One of the cast walking along a path [(x, y, z), ...]; without the cast, a simple figure that is good enough far away."""
    import motion, people
    try:
        p = people.meet(who, **style)
    except ValueError:
        p = world.person()
        world.act(p, 'walk', path=path)
        return p
    motion.act(p, 'walk', path=path, begin=begin)
    if style.get('cloth', True):
        people.blink(p)
    return p


def trade(width, parent, seed=1, lit=0.0):
    """Real scanned goods behind the window of a shop near the camera: a bookshop, a florist, antiques or a cafe.
    Returns which."""
    rnd = random.Random(seed * 31)
    kind = ('books', 'plants', 'antiques', 'cafe')[seed % 4]  # Neighbours never sell the same.
    x = .7
    show = {'books': ('pile', 'pile', 'standing_picture_frame_01', 'mantel_clock_01', 'classic_laptop'), 'plants': ('potted_plant_04', 'potted_plant_01', 'watering_can_metal_01', 'planter_pot_clay', 'ceramic_vase_02'),
            'antiques': ('brass_vase_01', 'marble_bust_01', 'antique_ceramic_vase_01', 'horse_head', 'mantel_clock_01', 'brass_goblets', 'boombox'), 'cafe': ('croissant', 'jug_01', 'wicker_basket_01', 'tea_set_01', 'CashRegister_01')}[kind]
    while x < width - .6:
        name = rnd.choice(show)
        spot = (x, .62 + rnd.uniform(-.06, .06), .77)
        pile(spot, rnd.randint(3, 7), rnd.uniform(-40, 40), rnd.randrange(999), 'book|catalogue', parent) if name == 'pile' else put(name, spot, rnd.uniform(-40, 40), .55 if name == 'potted_plant_01' else 1, parent=parent)
        x += rnd.uniform(.45, .9)
    deep = {'books': ('wooden_bookshelf_worn', 'Shelf_01', 'wooden_display_shelves_01'), 'plants': ('potted_plant_01', 'planter_box_01', 'wooden_table_02'), 'antiques': ('GreenChair_01', 'ArmChair_01', 'chinese_cabinet', 'vintage_grandfather_clock_01'), 'cafe': ('round_wooden_table_01', 'dining_chair_02', 'CoffeeCart_01', 'bar_chair_round_01')}[kind]
    x = 1.0
    while x < width - .7:
        o = put(rnd.choice(deep), (x, rnd.uniform(2.1, 2.9), .12), rnd.uniform(-25, 25), parent=parent)
        if kind == 'books' and o:
            shelve(o, rnd.randrange(999), full=1.0)
        x += rnd.uniform(1.2, 1.8)
    if lit:
        q = cine.area('shop light', (0, 0, 0), (0, 0, -1), 1, 26, '#ffc88a')
        q.data.shape, q.data.size, q.data.size_y = 'RECTANGLE', width - 1, 1.2
        q.parent, q.location, q.rotation_euler = parent, (width / 2, 1.6, 2.9), (0, 0, 0)
    return kind


def lived_shop(width, high, seed, lit):
    """What stands behind a shop window: shelves with goods, a counter, hanging lamps."""
    rnd = random.Random(seed * 13)
    warm = rnd.choice(('#ffc27c', '#ffd8a4', '#ffb068'))
    glowing = .03 + lit * .24

    def stuff(label, colour, rough=.7):
        key = f'shop {label} {colour} {lit:.2f}'
        if key in bpy.data.materials:
            return bpy.data.materials[key]
        m, t, p, _ = cine.material(key)
        p.inputs['Base Color'].default_value, p.inputs['Roughness'].default_value = rgb(colour), rough
        z = t.add('ShaderNodeSeparateXYZ', {0: t.add('ShaderNodeTexCoord').outputs['Object']}).outputs[2]
        t.l.new(t.mix(1.0, colour, warm, 'MULTIPLY'), p.inputs['Emission Color'])
        t.l.new(t.math('MULTIPLY', glowing, t.ramp(t.math('DIVIDE', z, high), [(0.0, .12), (.9, 1.0)])), p.inputs['Emission Strength'])
        m.cycles.emission_sampling = 'NONE'
        return m
    h = world.Heap()
    d = 4.2
    room_ = stuff('wall', rnd.choice(('#7a6a50', '#56625c', '#74503a', '#857a66')), .9)
    h._add([(.05, .12, 0), (width - .05, .12, 0), (width - .05, d, 0), (.05, d, 0), (.05, .12, high), (width - .05, .12, high), (width - .05, d, high), (.05, d, high)], [(0, 1, 2, 3), (7, 6, 5, 4), (3, 2, 6, 7), (1, 5, 6, 2), (0, 3, 7, 4)], room_)
    rack, goods = stuff('rack', '#6e4a2c'), [stuff('goods', c, .5) for c in ('#8a2f26', '#2a4c66', '#d9ccb0', '#3a5a48', '#c08a34', '#8f959c', '#c45a40', '#e8e2d4', '#3c2c24')]
    for y_, rows, deep in ((.62, (.62,), .5), (d - .28, (.30, .68, 1.06, 1.44, 1.82, 2.20, 2.58), .4)):
        for z_ in rows:
            h.box((width - .4, deep, .04), (width / 2, y_, z_), rack, .004)
            x_ = .4
            while x_ < width - .5:
                w_, t_ = rnd.uniform(.05, .22), rnd.uniform(.10, .32)
                m_ = rnd.choice(goods)
                if rnd.random() < .45:
                    h.round([(0, 0), (w_ * .4, 0), (w_ * .46, t_ * .5), (w_ * .34, t_ * .75), (w_ * .16, t_ * .85), (w_ * .16, t_), (0, t_)], (x_ + w_ / 2, y_ + rnd.uniform(-.1, .1), z_ + .02), m_, 14)
                else:
                    h.box((w_, rnd.uniform(.1, .26), t_), (x_ + w_ / 2, y_ + rnd.uniform(-.06, .06), z_ + .02 + t_ / 2), m_)
                x_ += w_ + rnd.choice((.02, .03, .05, .09, .3))
    h.box((width * .4, .6, 1.0), (width * .62, 2.6, .5), rack, .01)
    bulb = cine.glow(f'shop lamp {lit:.2f}', warm, 9 + lit * 60)
    dark = bpy.data.materials.get('old iron') or world.surface('old iron', '#1a1b1c', .6, .5, vary=.25, grain=.3, scale=6)
    for i in range(max(2, int(width / 1.8))):
        x_ = (i + .5) * width / max(2, int(width / 1.8))
        h.round([(.006, 0), (.006, .7)], (x_, 1.5, high - .72), dark, 6)
        h.round([(.03, .16), (.10, .13), (.19, 0), (.18, 0)], (x_, 1.5, high - .88), dark, 20)
        h.round([(0, .0), (.05, .03), (.05, .07), (0, .1)], (x_, 1.5, high - .88), bulb, 12)
    for s in (-1, 1):  # Posters and boards break up the side walls.
        for k in range(3):
            h.box((.02, .7, rnd.uniform(.7, 1.1)), (width / 2 + s * (width / 2 - .07), .9 + k * 1.05, rnd.uniform(1.3, 1.9)), rnd.choice((goods[0], goods[1], goods[3], goods[8])), .003)
    o = h.done('shop inside')
    me = o.data
    bpy.data.objects.remove(o)
    return me


def _paint(name='worn paint', colour='#d2cec2'):
    """Road paint that tyres have half worn away."""
    if name in bpy.data.materials:
        return bpy.data.materials[name]
    m, t, p, _ = cine.material(name)
    pos = t.add('ShaderNodeNewGeometry').outputs['Position']
    p.inputs['Base Color'].default_value, p.inputs['Roughness'].default_value = rgb(colour), .75
    # The stones stick out of the worn paint first where wheels pass; a few long cracks run through all of it.
    worn = t.math('ADD', t.math('MULTIPLY', t.noise(pos, .8, 6, .65), .55), t.math('MULTIPLY', t.noise(pos, 5.5, 6, .7), .45))
    keep = t.math('MULTIPLY', t.math('SUBTRACT', t.math('ADD', t.noise(pos, 150, 3, .6), t.math('MULTIPLY', t.math('SUBTRACT', .5, worn), 2.6)), .40), 7, True)
    t.l.new(t.math('MULTIPLY', keep, .86), p.inputs['Alpha'])
    return m


def avenue(length=110.0, road=7.6, walk=4.2, lit=0.0, wet=0.0, shops=.35, signs=(), storeys=(3, 5), trees=True, clutter=True, seed=3, start=-22.0, near=(0, 3)):
    """A city street to stand in: it runs along y through x = 0, with scanned facades, pavement slabs, kerbs, lamps, trees,
    and what people leave outside. lit: share of lit windows; wet: 0-1 after rain; near: the spot the camera looks at."""
    rnd, root = random.Random(seed), empty('avenue')
    edge = road / 2
    if library.has('asphalt_02'):
        for o in library.ground('asphalt_02', length * 1.6, .014, 2.4, lambda x, y: -.035 * (x / edge) ** 2 if abs(x) < edge + 1 else -.035, near=18, centre=near, wet=wet):
            o.parent = root
        stains(bpy.data.materials['asphalt_02'], .55, .6)
    else:
        box('road', (road + 4, length * 1.6, .1), (0, length / 2, -.09), world.asphalt(wet=wet), 0, root)
    # Pavement slabs, each a little off level and of its own grey.
    slab_mat = library.material('concrete_floor_worn_001', 2.2, vary=True, wet=wet * .8, tint='#fff6e6', bumps=1.6) if library.has('concrete_floor_worn_001') else cine.stone('paving', '#8d8a84', '#55524d', '#a5a29b', 3, .6, .75)
    unlike(slab_mat, .3)
    stains(slab_mat, 1.25)
    kinds = []
    for k in range(5):
        h = world.Heap()
        h.box((1.232, 1.232, .12), (0, 0, 0), slab_mat, .009)
        o = h.done(f'slab {k}')
        o.location = (k * 3.7, k * 1.9, 0)
        bpy.context.view_layer.update()
        library.unwrap(o)
        o.location = (0, 0, 0)
        kinds.append(o)
    rows, spots_ = max(1, round((walk - .2) / 1.25)), []
    for s in (-1, 1):
        for i in range(rows):
            for j in range(int(length / 1.25)):
                x, y = s * (edge + .2 + (i + .5) * 1.25), start + j * 1.25
                if not (trees and i == 0 and j % 7 == 3):
                    spots_.append(((x, y, .065 + rnd.gauss(0, .003)), (rnd.gauss(0, .0035), rnd.gauss(0, .0035), rnd.choice((0, 1, 2, 3)) * math.pi / 2), 1))
    scatter('paving', cine.collection_of('slabs', kinds), spots_, root)
    under = bpy.data.materials.get('joint dirt') or world.surface('joint dirt', '#26221c', .95, vary=.3, grain=.8, scale=9)
    kerbs, stone_ = world.Heap(), stains(unlike(cine.stone('kerb', '#6f6c66', '#35332f', '#8d8a82', 5, .9, .8), .15), .7)
    for s in (-1, 1):
        box('under paving', (walk + .3, length, .08), (s * (edge + walk / 2 + .1), start + length / 2, .03), under, 0, root)
        for j in range(int(length / 1.5)):
            kerbs.box((.2, 1.485, .22), (s * (edge + .1) + rnd.gauss(0, .003), start + j * 1.5, .02 + rnd.gauss(0, .002)), stone_, .022)
    kerbs.done('kerbs', root)
    houses(length, edge + walk, start, lit, shops, list(signs), storeys, rnd, root)
    if trees:
        street_trees(length, edge + .2 + .62, start, rnd, root)
    posts = [((s * (edge + .5), start + 5 + k * 17.5 + (8 if s > 0 else 0), .12), (0, 0, 0), 1.18) for k in range(int(length / 17.5)) for s in (-1, 1)]
    if library.has('street_lamp_01'):
        scatter('street lamps', library.pieces('street_lamp_01'), posts, root)
    for (x, y, _), _, _ in posts:
        if lit > .2 and -8 < y < 45:
            cine.area('lamp light', (x, y, 4.35), (x * .8, y, 0), .28, 420, '#ffb566')
    wear(road, length, start, wet, rnd, root)
    if clutter:
        street_things(edge, walk, start, length, rnd, root)
    return root


def houses(length, x0, start, lit, shops, signs, storeys, rnd, root):
    """Two closed rows of houses whose fronts stand x0 from the middle, and one across the end."""
    seed = 1
    for s in (-1, 1):
        y, look = start, rnd.randrange(8)
        while y < start + length:
            bays, tall = rnd.choice((2, 3, 3, 4)), rnd.randint(*storeys)
            shop = rnd.random() < shops or bool(signs and y > -4)
            sign = signs.pop(0) if shop and signs and y > -4 else None
            look += rnd.choice((1, 3))
            at = (s * x0, y if s < 0 else y + bays * 3, .125)
            house(bays, tall, at, 90 if s < 0 else -90, look, lit, 'shop' if shop else 'door', rnd.random() < .35 and not shop, root, seed + rnd.randrange(99) * 100, sign, -9 < y < 13)
            y += bays * 3 + .02
            seed += 1
    x = -x0 - 9
    while x < x0 + 9:
        house(3, storeys[1] + 1, (x, start + length + 9, 0), 0, rnd.randrange(8), lit, 'door', False, root, seed)
        x, seed = x + 9.02, seed + 1


def street_trees(length, x, start, rnd, root):
    """Young trees in their pits, with soil, weeds and an iron guard here and there."""
    if not library.has('tree_small_02'):
        return
    pits = [(s * x, start + j * 1.25) for s in (-1, 1) for j in range(int(length / 1.25)) if j % 7 == 3 and rnd.random() < .85]
    near_, far_ = [p for p in pits if p[1] < 26], [p for p in pits if p[1] >= 26]
    place = lambda ps: [((px, py, .08), (rnd.gauss(0, .03), rnd.gauss(0, .03), rnd.uniform(0, TAU)), rnd.uniform(1.25, 1.65)) for px, py in ps]
    scatter('street trees', library.pieces('tree_small_02', least=1.5, far=True), place(near_ + far_), root)
    soil = library.material('forest_ground_04', 1.2) if library.has('forest_ground_04') else world.surface('soil', '#2e241a', .95, vary=.3, grain=1)
    h = world.Heap()
    for px, py in pits:
        h.box((1.2, 1.2, .05), (px, py, .085), soil, .01)
    library.unwrap(h.done('soil', root))
    for asset, n, lo, hi in (('grass_medium_01', 5, .35, .8), ('weed_plant_02', 3, .6, 1.2), ('shrub_sorrel_01', 4, .7, 1.4)):
        if library.has(asset):
            scatter(f'pit {asset}', library.pieces(asset), [((px + rnd.uniform(-.5, .5), py + rnd.uniform(-.5, .5), .105), (0, 0, rnd.uniform(0, TAU)), rnd.uniform(lo, hi)) for px, py in near_ for _ in range(n)], root)


def wear(road, length, start, wet, rnd, root):
    """What years do to a street: tar in the cracks, a mended patch, manholes, dead leaves and litter along the kerb."""
    tar, h = world.surface('tar', '#141415', .55 - .3 * wet, vary=.3, grain=.6), world.Heap()
    for k in range(int(length / 5)):
        x, y = rnd.uniform(-road / 2 + .5, road / 2 - .5), start + k * 5 + rnd.uniform(0, 5)
        way, wd = rnd.choice((0, math.pi / 2, math.pi / 2, math.pi / 2)) + rnd.gauss(0, .12), rnd.uniform(.035, .06)
        a = way
        v, n = [], rnd.randint(10, 34)
        for i in range(n):
            a += rnd.gauss(0, .22) + (way - a) * .35
            x, y = min(max(x + math.cos(a) * .16, -road / 2 + .3), road / 2 - .3), y + math.sin(a) * .16
            q = wd * rnd.uniform(.5, 1.4) * min(1, i / 3, (n - 1 - i) / 3)
            z = -.035 * (x / (road / 2)) ** 2 + .0072
            v += [(x - math.sin(a) * q, y + math.cos(a) * q, z), (x + math.sin(a) * q, y - math.cos(a) * q, z)]
        h._add(v, [(i * 2, i * 2 + 1, i * 2 + 3, i * 2 + 2) for i in range(n - 1)], tar)
    h.done('tar', root)
    lines, white = world.Heap(), _paint()
    for k in range(int((road - .9) / .95)):  # A crossing that thousands of tyres have worn.
        x = -road / 2 + .85 + k * .95
        lines._add([(x - .24, -1.6, .004), (x + .24, -1.6, .004), (x + .24, 1.5, .004), (x - .24, 1.5, .004)], [(0, 1, 2, 3)], white)
    lines.done('crossing', root)
    for k in range(int(length / 16)):
        put('water_manhole_cover', (rnd.uniform(-.4, .4) * road, start + 6 + k * 16 + rnd.uniform(-4, 4), -.045), rnd.uniform(0, 360), parent=root)
    leaf = cine.petal_pieces(world.leaf_material('street leaf', '#7a5a24', '#a88a3c'), .042)
    pts = []
    for _ in range(int(length * 34)):
        s, y = rnd.choice((-1, 1)), start + rnd.random() * length
        if rnd.random() < .6:
            pts.append((s * (road / 2 - .02 - rnd.expovariate(9)), y, -.022))
        else:
            pts.append((s * (road / 2 + .25 + rnd.random() ** 1.4 * 3.6), y, .13))
    scatter('dead leaves', leaf, [(p, (rnd.gauss(0, .35), rnd.gauss(0, .35), rnd.uniform(0, TAU)), rnd.uniform(.5, 1.5)) for p in pts], root)


def street_things(edge, walk, start, length, rnd, root):
    """Bins, boxes, hydrants, planters and parked cars, where people really put them: at the kerb or against the wall."""
    kerb, wall = edge + .55, edge + walk - .45
    for name, side, at, y, turn, kw in (
            ('fire_hydrant', 1, kerb, 3.2, 200, dict(skip='aged')), ('fire_hydrant', -1, kerb, 31, 20, dict(only='aged')), ('utility_box_02', -1, wall, 10.4, 90, {}), ('utility_box_01', 1, wall, 14.5, -90, {}),
            ('metal_trash_can', 1, wall, 6.8, 215, dict(only='rust')), ('metal_trash_can', 1, wall - .1, 7.7, 250, dict(skip='rust')), ('metal_trash_can', -1, wall, 21, 90, dict(skip='rust')), ('trashbag', 1, wall - .25, 8.5, 30, {}), ('trashbag', 1, wall + .1, 9.0, 140, dict(scale=.85)),
            ('trashbag', -1, kerb, 16.6, 60, {}), ('trashbag', -1, kerb + .1, 17.2, 200, dict(scale=.9)), ('cardboard_box_01', -1, kerb + .25, 15.9, 24, {}), ('cardboard_box_01', 1, wall - .5, 9.7, 70, dict(scale=.8)),
            ('planter_box_01', -1, wall, 4.6, 90, {}), ('planter_box_02', -1, wall, 6.2, 90, {}), ('plastic_monobloc_chair_01', -1, wall, 7.6, 70, {}), ('wooden_crate_02', 1, wall, 17.5, -90, {}), ('concrete_road_barrier_02', 1, kerb + .1, 36, 4, {})):
        put(name, (side * at, y, .125), turn, parent=root, **kw)
    for y in (4.6, 6.2):
        for asset, n in (('shrub_04', 3), ('periwinkle_plant', 9), ('flower_ursinia', 6)):
            if library.has(asset) and library.has('planter_box_01'):
                scatter(f'planted {asset}', library.pieces(asset), [((-wall + rnd.uniform(-.12, .12), y + rnd.uniform(-.38, .38), .50), (rnd.gauss(0, .15), rnd.gauss(0, .15), rnd.uniform(0, TAU)), rnd.uniform(1.1, 1.9)) for _ in range(n)], root)
    for k, (s, y, turn) in enumerate(((-1, 8.5, 1), (1, 19.5, 181), (-1, 27, -1), (1, 33, 179))):
        car_ = put('covered_car', (s * (edge - 1.15), y, -.03), turn, parent=root)
        if car_ and k:
            for o in car_.children:
                o.data = painted(o.data, lambda m, c=('#5a6068', '#8a8272', '#2c3a4c')[k - 1]: recolour(m, c, .8))

# ---------------------------------------------------------------- rooms people live in

def interior(size=(6.4, 5.6, 3.0), windows=((-.2, 1.25, .35, 2.1), (1.7, 1.25, .35, 2.1)), wall='#c9c4b6', floor='wood_floor', panels=True, tiled=None, colour='#efece4', sky_light=1.0):
    """An empty room lit only through its windows, as real ones are: x = -w/2 .. w/2, y = -d/2 .. d/2, seen from -y.
    windows: (y, width, sill, height) in the left wall. panels: mouldings on the walls. tiled: (scan, height) for a kitchen.
    The wall behind the camera is there for the light but not for the lens. Returns its group."""
    w, d, h = size
    root = empty('interior')
    chalk = library.material('plastered_wall', 2.4, dye=wall, bumps=.10, vary=False) if library.has('plastered_wall') else world.surface('wall paint', wall, .85, vary=.03, grain=.25, scale=2)
    chalk.name = 'chalk wall'
    white = world.surface('joinery', colour, .42, vary=.035, grain=.05, coat=.12)
    ceiling = world.surface('ceiling', '#eeebe4', .92, vary=.03, grain=.1)
    fl = box('floor', (w, d, .1), (0, 0, -.05), None, 0, root)
    if library.has(floor):
        library.dress(fl, floor, 1.9, spin=math.pi / 2, shine=.10, bumps=.55)
    else:
        fl.data.materials.append(world.planks())
    solid = [box('back wall', (w + .5, .2, h), (0, d / 2 + .1, h / 2), None, 0, root), box('right wall', (.2, d, h), (w / 2 + .1, 0, h / 2), None, 0, root), box('front wall', (w + .5, .2, h), (0, -d / 2 - .1, h / 2), None, 0, root)]
    solid[2].visible_camera = False
    box('ceiling', (w + .5, d + .4, .1), (0, 0, h + .05), ceiling, 0, root)
    # The window wall, thick enough to show its depth.
    x, thick, last, heap = -w / 2 - .16, .32, -d / 2, world.Heap()
    pane = bpy.data.materials.get('room glass') or world.glass('room glass', '#f3f8f7', 0, thin=True)
    for y, ww, sill, wh in sorted(windows):
        solid.append(box('window wall', (thick, y - ww / 2 - last, h), (x, (y - ww / 2 + last) / 2, h / 2), None, 0, root))
        solid.append(box('window wall', (thick, ww, sill), (x, y, sill / 2), None, 0, root))
        solid.append(box('window wall', (thick, ww, h - sill - wh), (x, y, (h + sill + wh) / 2), None, 0, root))
        last, fx = y + ww / 2, x - .04
        for s in (-1, 1):
            heap.box((.07, .07, wh), (fx, y + s * (ww / 2 - .035), sill + wh / 2), white, .008)
            heap.box((.045, .052, wh - .1), (fx + .02, y + s * .03, sill + wh / 2), white, .008)
            heap.box((.03, .11, wh + .22), (x + thick / 2 + .012, y + s * (ww / 2 + .05), sill + wh / 2 + .05), white, .008)
            for z in (.38, .69):
                heap.box((.035, ww / 2, .026), (fx + .01, y + s * ww / 4, sill + wh * z), white, .006)
        for z in (sill + .035, sill + wh - .035):
            heap.box((.07, ww, .07), (fx, y, z), white, .008)
        heap.box((.036, ww + .26, .13), (x + thick / 2 + .014, y, sill + wh + .06), white, .01)
        heap.box((.42, ww + .16, .035), (x + .06, y, sill - .017), white, .012)
        heap.round([(.008, 0), (.008, .1)], (fx + .06, y, sill + wh * .42), bpy.data.materials.get('brass') or cine.gold('brass', '#b08a48', .3), 10)
        box('pane', (.004, ww - .1, wh - .1), (fx, y, sill + wh / 2), pane, 0, root).visible_shadow = False
        q = cine.area('window portal', (x - .24, y, sill + wh / 2), (0, y, sill + wh / 2), 1, 20 * sky_light, '#dce8ff')
        q.data.shape, q.data.size, q.data.size_y = 'RECTANGLE', ww, wh
        q.parent = root
        if sill > .3:  # An old column radiator under the window.
            iron = bpy.data.materials.get('radiator') or world.surface('radiator', '#e4e0d6', .45, vary=.06, coat=.15)
            n, tall = int(ww * .8 / .062), min(.6, sill - .06)
            for i in range(n if tall > .25 else 0):
                heap.box((.12, .042, tall), (x + thick / 2 + .11, y + (i - (n - 1) / 2) * .062, .08 + tall / 2), iron, .018)
    solid.append(box('window wall', (thick, d / 2 - last, h), (x, (d / 2 + last) / 2, h / 2), None, 0, root))
    for o in solid:
        library.unwrap(o)
        o.data.materials.append(chalk)
    if tiled and library.has(tiled[0]):
        library.dress(box('tiles', (w, .012, tiled[1]), (0, d / 2 - .006, tiled[1] / 2), None, 0, root), tiled[0], 1.2)

    def run(profile, z, whole=False):
        """A moulding along the three visible walls: profile [(depth, bottom, top), ...]."""
        for out, lo, hi in profile:
            heap.box((w, out, hi - lo), (0, d / 2 - out / 2, z + (lo + hi) / 2), white, .004)
            heap.box((out, d, hi - lo), (w / 2 - out / 2, 0, z + (lo + hi) / 2), white, .004)
            if whole:
                heap.box((out, d, hi - lo), (-w / 2 + out / 2, 0, z + (lo + hi) / 2), white, .004)
                continue
            for a, b in zip([-d / 2] + [q[0] + q[1] / 2 + .1 for q in sorted(windows)], [q[0] - q[1] / 2 - .1 for q in sorted(windows)] + [d / 2]):
                if b - a > .02:
                    heap.box((out, b - a, hi - lo), (-w / 2 + out / 2, (a + b) / 2, z + (lo + hi) / 2), white, .004)
    run([(.018, 0, .14), (.026, 0, .018), (.013, .14, .158)], 0)
    run([(.10, -.03, 0), (.075, -.055, -.03), (.045, -.10, -.055), (.018, -.125, -.10)], h, True)
    if panels:
        run([(.022, 0, .035), (.012, -.015, .05)], .92)
        n = max(2, round(w / 1.35))
        for i in range(n):
            a, b = -w / 2 + .14 + i * (w - .14) / n, -w / 2 + (i + 1) * (w - .14) / n
            for lo, hi in ((.27, .80), (1.10, h - .32)):
                frame_(heap, 'x', a, b, lo, hi, d / 2, white)
        m = max(2, round(d / 1.35))
        for i in range(m):
            a, b = -d / 2 + .14 + i * (d - .14) / m, -d / 2 + (i + 1) * (d - .14) / m
            for lo, hi in ((.27, .80), (1.10, h - .32)):
                frame_(heap, 'y', a, b, lo, hi, w / 2, white)
    # Sockets and a switch: nobody notices them until they are missing.
    for x_ in (-w * .31, w * .36):
        heap.box((.082, .012, .082), (x_, d / 2 - .02, .30), white, .006)
        heap.round([(0, 0), (.021, 0), (.021, .003), (0, .003)], (x_, d / 2 - .03, .285), white, 16)
    heap.done('joinery', root)
    return root


def outside(x=-3.2, floor=4.2, lit=0.0, trees=range(6)):
    """What one sees through the windows of a flat: the houses over the road, and tree tops before them."""
    root = empty('outside', (x - 15.5, 0, -floor))
    y = -26.0
    for k, bays in enumerate((3, 4, 3, 3, 4)):
        house(bays, 4 + k % 2, (0, y, 0), 90, (1, 5, 2, 3, 7)[k], lit, 'door', False, root, 40 + k)
        y += bays * 3 + .02
    if library.has('tree_small_02'):
        scatter('outside trees', library.pieces('tree_small_02', least=1.5, far=True), [((8.6, -11 + k * 5.6, 0), (0, 0, k * 1.9), 1.5 + .12 * (k % 3)) for k in trees], root)
    box('outside road', (40, 80, .1), (6, 0, -.05), world.surface('outside road', '#77756f', .9, vary=.2), 0, root)
    return root


def garden(x=-2.6, floor=.5, seed=3):
    """Trees and lawn outside the windows of a house, to the right of the sun's way in."""
    rnd, root = random.Random(seed), empty('garden', (x, 0, -floor))
    lawn = library.material('leafy_grass', 2.4) if library.has('leafy_grass') else world.surface('lawn', '#5a6b34', .95, vary=.3)
    library.dress(box('lawn', (60, 80, .1), (-30.5, 0, -.05), None, 0, root), lawn)
    for asset, n, lo, hi, near_ in (('tree_small_02', 16, 1.4, 2.3, 6), ('shrub_02', 26, 1.2, 2.2, 5)):
        if library.has(asset):
            scatter(f'garden {asset}', library.pieces(asset, least=.6, far=True), [((-near_ - rnd.random() * 16, 2.5 + rnd.random() * 22, 0), (0, 0, rnd.uniform(0, TAU)), rnd.uniform(lo, hi)) for _ in range(n)], root)
    return root


def frame_(heap, along, a, b, lo, hi, wall, mat):
    """A picture-frame moulding on a wall."""
    for out, wd in ((.018, .016), (.010, .034)):
        for size, at in (((b - a, wd), ((a + b) / 2, lo)), ((b - a, wd), ((a + b) / 2, hi)), ((wd, hi - lo), (a, (lo + hi) / 2)), ((wd, hi - lo), (b, (lo + hi) / 2))):
            if along == 'x':
                heap.box((size[0], out, size[1]), (at[0], wall - out / 2, at[1]), mat, .003)
            else:
                heap.box((out, size[0], size[1]), (wall - out / 2, at[0], at[1]), mat, .003)


def curtain(y, z=2.75, width=.6, x=-3.0, colour='#ddd3c0', sheer=.35, seed=1, drop=None, parent=None):
    """A heavy linen curtain in front of the left wall: gathered at the rod, opening into deep folds, resting on the floor."""
    rnd = random.Random(seed)
    tall, nx, nz = drop or z, 150, 60
    folds, ph = max(4, round(width / .085)), [rnd.uniform(0, TAU) for _ in range(5)]
    v = []
    for j in range(nz + 1):
        f = j / nz
        zz = z - tall * f
        for i in range(nx + 1):
            s = i / nx
            deep = .020 + .040 * min(1, f * 3) + .012 * f
            a = s * folds * TAU + .55 * math.sin(s * 5 + ph[0]) + .35 * math.sin(f * 2.1 + s * 9 + ph[1]) * f
            out = deep * math.sin(a) + .014 * math.sin(a * .5 + ph[2]) * f + .010 * math.sin(f * 9 + s * 17 + ph[3]) * f
            along = (s - .5) * width * (1 + .10 * f * math.sin(ph[4])) + .012 * math.cos(a) * min(1, f * 3)
            if zz < .04:
                out += (.04 - zz) * (.6 + .5 * math.sin(a * .7))
            v.append((out, along, max(.004 + .006 * math.sin(a), zz)))
    m = bpy.data.materials.get(f'linen {colour}') or world.surface(f'linen {colour}', colour, .92, vary=.05, grain=.35, scale=9, sheen=.15, through=sheer)
    o = mesh_object('curtain', v, [(j * (nx + 1) + i, j * (nx + 1) + i + 1, (j + 1) * (nx + 1) + i + 1, (j + 1) * (nx + 1) + i) for j in range(nz) for i in range(nx)], m, smooth=True, parent=parent)
    o.location = (x + .10, y, 0)
    return o


def rod(y0, y1, z=2.78, x=-3.0, parent=None):
    """A curtain rod with rings and round ends."""
    iron, h = bpy.data.materials.get('black metal') or world.surface('black metal', '#141416', .4, .8), world.Heap()
    h.box((.022, y1 - y0, .022), (x + .10, (y0 + y1) / 2, z), iron, .008)
    for y in (y0, y1):
        h.round([(0, -.028), (.022, -.02), (.03, 0), (.022, .02), (0, .028)], (x + .10, y, z), iron, 16)
    for y in (y0 + .12, y1 - .12):
        h.box((.10, .014, .014), (x + .05, y, z), iron, .003)
    return h.done('curtain rod', parent)


def rug(size=(2.4, 1.7), loc=(0, 0, 0), turn=0.0, colour='#d8cdb8', line='#6a5a48', pile=.016, seed=1):
    """A woven wool rug made of tens of thousands of tufts, with a pattern of diamonds and a fringe."""
    rnd, root = random.Random(seed), empty('rug', loc)
    root.rotation_euler = (0, 0, math.radians(turn))
    a, b = size
    sheets, kinds = [], []
    for k, c in enumerate((colour, line)):
        m = world.surface(f'wool {c}', c, .95, vary=.16, sheen=.5, scale=30)
        unlike(m, .16)
        bits = []
        for q in range(3):
            v, f = [], []
            for i in range(9):
                an, r = i * 2.4 + q, .0045 * math.sqrt(i)
                x, y, lean = math.cos(an) * r, math.sin(an) * r, rnd.uniform(.002, .007)
                p = len(v)
                v += [(x - .0012, y, 0), (x + .0012, y, 0), (x + math.cos(an) * lean + .001, y + math.sin(an) * lean, pile * rnd.uniform(.75, 1.1)), (x + math.cos(an) * lean - .001, y + math.sin(an) * lean, pile * rnd.uniform(.75, 1.1))]
                f.append((p, p + 1, p + 2, p + 3))
            bits.append(mesh_object('tuft', v, f, m))
        kinds.append(cine.collection_of(f'tufts {c}', bits))
        sheets.append([])
    step = .0125
    for i in range(int(a / step)):
        for j in range(int(b / step)):
            x, y = (i + .5) * step - a / 2, (j + .5) * step - b / 2
            u, w_ = abs((x / .42 + 50) % 1 - .5), abs((y / .60 + 50) % 1 - .5)
            edge = min(a / 2 - abs(x), b / 2 - abs(y))
            dark = abs(u + w_ - .5) < .045 or .05 < edge < .075 or .10 < edge < .11
            sheets[dark].append(((x + rnd.gauss(0, .002), y + rnd.gauss(0, .002), .004), (rnd.gauss(0, .16), rnd.gauss(0, .16), rnd.uniform(0, TAU)), rnd.uniform(.85, 1.15)))
    for k in (0, 1):
        scatter('pile', kinds[k], sheets[k], root)
    box('backing', (a, b, .006), (0, 0, .003), world.surface('backing', line, .95), .002, root)
    v, f = [], []
    for s in (-1, 1):
        for i in range(int(b / .012)):
            y, L, sway = -b / 2 + i * .012, rnd.uniform(.05, .08), rnd.gauss(0, .012)
            p = len(v)
            v += [(s * a / 2, y - .0018, .005), (s * a / 2, y + .0018, .005), (s * (a / 2 + L), y + sway + .0015, .002), (s * (a / 2 + L), y + sway - .0015, .002)]
            f.append((p, p + 1, p + 2, p + 3))
    mesh_object('fringe', v, f, world.surface('fringe', colour, .95, vary=.1), parent=root)
    return root


def books(width, loc=(0, 0, 0), turn=0.0, parent=None, seed=1, full=.9, high=.30):
    """A row of real books standing on a shelf, their backs to -y: some lean, some lie in a pile, with gaps between."""
    if not library.has('decorative_book_set_01'):
        return None
    rnd, root = random.Random(seed), empty('books', loc)
    root.rotation_euler, root.parent = (0, 0, math.radians(turn)), parent
    stock = [(me, *_span(me)) for me, _ in _library_books().values()]
    stock = [q for q in stock if q[2][2] - q[1][2] < high - .01 and q[2][0] - q[1][0] < .08]
    x = 0.0
    while stock:
        if rnd.random() > full:
            x += rnd.uniform(.06, .22)
        me, lo, hi = rnd.choice(stock)
        t = hi[0] - lo[0]
        if x + t > width:
            break
        if rnd.random() < .06 and x + .25 < width and high > .2:  # A pile lying flat.
            z = 0.0
            for _ in range(rnd.randint(2, 5)):
                me, lo, hi = rnd.choice(stock)
                o = link(bpy.data.objects.new('book', me), root)
                o.rotation_euler = (0, math.pi / 2, rnd.gauss(0, .08))
                o.location = (x + .0 - lo[2], -lo[1] + rnd.uniform(0, .02), z + hi[0])
                z += hi[0] - lo[0] + .001
                if z > high - .07:
                    break
            x += .25
            continue
        o = link(bpy.data.objects.new('book', me), root)
        o.location = (x - lo[0], -lo[1] + rnd.uniform(0, .025), -lo[2])
        if rnd.random() < .07 and x > .1:
            o.rotation_euler, x = (0, -.16, 0), x + .035
            o.location.x += .035
        x += t + .0012
    return root


def _library_books(only=None):
    """A third of the scanned books: every book has its own pictures, and all of them would fill a small graphics card."""
    found = parts('decorative_book_set_01', only)
    keep = {n for i, n in enumerate(sorted(parts('decorative_book_set_01'))) if i % 3 == 0}
    return {n: q for n, q in found.items() if n in keep} or found


def _span(me):
    c = _corners(me)
    return [min(q[i] for q in c) for i in range(3)], [max(q[i] for q in c) for i in range(3)]


def boards(shelf):
    """The heights and sizes of the boards of a shelf that put() placed, in its own space: [(z, x0, x1, y0, y1), ...]."""
    levels = {}
    for o in shelf.children:
        me = o.data
        for poly in me.polygons:
            if poly.normal.z > .97 and poly.area > .004:
                for i in poly.vertices:
                    levels.setdefault(round((me.vertices[i].co.z + o.location.z) / .02), []).append(me.vertices[i].co + o.location)
    out = []
    for k, q in sorted(levels.items()):
        lo, hi = [min(p[i] for p in q) for i in range(3)], [max(p[i] for p in q) for i in range(3)]
        if hi[0] - lo[0] > .5 * shelf['size'][0] / shelf.scale[0] and hi[1] - lo[1] > .4 * shelf['size'][1] / shelf.scale[1] and not (out and lo[2] - out[-1][0] < .08):
            out.append((sum(p.z for p in q) / len(q), lo[0], hi[0], lo[1], hi[1]))
    return out


SMALL = ('ceramic_vase_02', 'potted_plant_04', 'ceramic_vase_04', 'horse_statue_01', 'brass_vase_04', 'carved_wooden_elephant', 'standing_picture_frame_01', 'ceramic_vase_01', 'brass_vase_03', 'wooden_candlestick', 'standing_picture_frame_02', 'marble_bust_01', 'alarm_clock_01')


def shelve(shelf, seed=1, columns=1, full=.75, skip=()):
    """Fill the boards of a shelf from put() the way people do: books, a few ornaments, some air. skip: boards to leave, by number."""
    if shelf is None:
        return None
    rnd, levels = random.Random(seed), boards(shelf)
    small = [n for n in SMALL if library.has(n)]
    rnd.shuffle(small)
    for k, (z, x0, x1, y0, y1) in enumerate(levels):
        high = (levels[k + 1][0] - z - .03) if k < len(levels) - 1 else .45
        if k in skip or high < .12:
            continue
        cell = (x1 - x0) / columns
        for c in range(columns):
            a, wide = x0 + c * cell + .03, cell - .06
            pick = rnd.random()
            on_top = k == len(levels) - 1
            share = 0 if on_top else (1 if pick < .4 else (.6 if pick < full else 0))
            if share:
                books(wide * share, (a if rnd.random() < .6 else a + wide * (1 - share), y0 + .03, z), 0, shelf, seed * 50 + k * 7 + c, .95, high)
            if share < 1 and small:
                n = 2 if on_top and wide > .5 else 1
                for q in range(n):
                    name = next((s for s in small if (_height(s) < high)), None)
                    if name:
                        small.remove(name)
                        put(name, (a + wide * (share + (1 - share) * (q + .5) / n), (y0 + y1) / 2, z), rnd.uniform(-35, 35), parent=shelf)
    return shelf


def _height(name):
    pts = [c[2] + at.z for me, at in parts(name).values() for c in _corners(me)]
    return max(pts) - min(pts)


def potted(plant, only=None, loc=(0, 0, 0), turn=0.0, pot='planter_pot_clay', size=.34, scale=1.0, parent=None):
    """A scanned plant (or one of its set) growing in a scanned pot of `size` metres, with soil."""
    if not library.has(plant):
        return None
    root = empty('potted', loc)
    root.parent = parent
    base = put(pot, (0, 0, 0), turn * 2, parent=root)
    top = .02
    if base:
        k = size / max(base['size'][:2])
        base.scale, top = (k,) * 3, base['size'][2] * k * .86
        cine.lathe('soil', [(0, top), (size * .42, top - .004)], bpy.data.materials.get('potting soil') or world.surface('potting soil', '#1e1712', .95, vary=.3, grain=1, scale=14), 32, parent=root)
    put(plant, (0, 0, top - .01), turn, scale, only, parent=root)
    return root


def hang(name, loc, turn=0.0, scale=1.0, parent=None):
    """A picture, clock or mirror on a wall: loc is its middle, on the wall's surface."""
    if not library.has(name):
        return None
    o = put(name, (0, 0, 0), turn, scale, parent=parent)
    out = Matrix.Rotation(math.radians(turn), 3, 'Z') @ Vector((0, -o['size'][1] / 2 - .003, 0))
    o.location = Vector(loc) + out - Vector((0, 0, o['size'][2] / 2))
    return o


def pile(loc, count=4, turn=0.0, seed=1, only='magazine|catalogue', parent=None):
    """Magazines or books lying on each other on a table or the floor."""
    if not library.has('decorative_book_set_01'):
        return None
    rnd, root, z = random.Random(seed), empty('pile', loc), 0.0
    root.rotation_euler, root.parent = (0, 0, math.radians(turn)), parent
    stock = list(_library_books(only).values())
    for _ in range(count):
        me, _at = rnd.choice(stock)
        lo, hi = _span(me)
        e = empty('book', (rnd.uniform(-.015, .015), rnd.uniform(-.015, .015), z))
        e.parent, e.rotation_euler = root, (0, 0, rnd.gauss(0, .16))
        o = link(bpy.data.objects.new('book', me), e)
        o.rotation_euler = (0, math.pi / 2, 0)
        o.location = (-(lo[2] + hi[2]) / 2, -(lo[1] + hi[1]) / 2, hi[0])
        z += hi[0] - lo[0] + .0008
    root['top'] = z
    return root


def floor_lamp(loc=(0, 0, 0), on=True, height=1.55, colour='#ffc98a', shade='#e9dcc2', parent=None):
    """A reading lamp on three wooden legs with a linen shade."""
    root = empty('floor lamp', loc)
    root.parent = parent
    wood = bpy.data.materials.get('lamp wood') or world.planks('lamp wood', '#a9743f', '#6a4322', .4, (3, .5))
    brass = bpy.data.materials.get('brass') or cine.gold('brass', '#b08a48', .3)
    hub = Vector((0, 0, height - .34))
    for k in range(3):
        a = k * TAU / 3 + .5
        q = cine.lathe('leg', [(.009, 0), (.014, .5), (.013, hub.length * 1.055)], wood, 14, parent=root)
        foot = Vector((math.cos(a) * .27, math.sin(a) * .27, 0))
        q.location, q.rotation_euler = foot, (hub + Vector((math.cos(a), math.sin(a), 0)) * .03 - foot).to_track_quat('Z', 'Y').to_euler()
    cine.lathe('hub', [(0, height - .37), (.045, height - .37), (.045, height - .33), (.010, height - .32), (.010, height - .16)], brass, 24, parent=root)
    cine.lathe('shade', [(.21, height - .26), (.165, height), (.162, height), (.207, height - .26)], world.surface(f'shade {shade}', shade, .9, vary=.04, grain=.5, scale=12, through=.55), 56, parent=root)
    if on:
        cine.lathe('bulb', [(0, height - .18), (.03, height - .15), (.026, height - .10), (0, height - .08)], cine.glow('bulb', colour, 60), 16, parent=root)
    return root


def cord(points, radius=.0035, colour='#e8e4da', parent=None):
    """A cable through the given points, lying as cables do."""
    cu = bpy.data.curves.new('cord', 'CURVE')
    cu.dimensions, cu.bevel_depth, cu.resolution_u = '3D', radius, 8
    s = cu.splines.new('NURBS')
    s.points.add(len(points) - 1)
    for p, q in zip(s.points, points):
        p.co = (*q, 1)
    s.use_endpoint_u, s.order_u = True, 4
    cu.materials.append(bpy.data.materials.get(f'cord {colour}') or world.surface(f'cord {colour}', colour, .5))
    return link(bpy.data.objects.new('cord', cu), parent)


def living_room(turn=(.93, .22), sun=5.0):
    """A lived-in flat with tall windows on the left, in the sun of a clear afternoon. The camera stands near (2, -2.4, 1.3)."""
    daylight('kloofendal_48d_partly_cloudy_puresky', turn, 1.0, sun, '#ffe6c4', height=31)
    rm = interior(colour='#ece8de', wall='#9aa294')
    outside()
    for y in (-.2, 1.7):
        rod(y - 1.05, y + 1.05, 2.78, -3.2)
        for s in (-1, 1):
            curtain(y + s * .86, 2.77, .40, -3.2, '#e4dac6', .4, int(y * 10 + s))
    rug((3.0, 2.0), (.25, .75, 0), 3, '#d5cab4', '#5c4c3e')
    put('sofa_02', (.62, 2.18, 0), 0)
    put('throw_pillows_01', (.18, 2.10, .40), 8, .72, tilt=(-14, 0)); cushion((1.08, 2.16, .56), '#b9a98c', 6, .44); cushion((1.27, 2.02, .53), '#6d5a44', -20, .38, -30)
    put('mid_century_lounge_chair', (-1.75, 1.55, 0), 52); put('Ottoman_01', (-1.02, .10, 0), 38, .72)
    t = put('modern_coffee_table_01', (.35, .72, .018), 5)
    if t:
        for part, x, y, a in (('teapot_01$|teapot_01_lid', -.36, .06, 40), ('saucer_circular_03|cup_small_02', -.05, -.12, 0), ('sugar_cup', -.16, .16, 10)):
            tea(part, (.35 + x, .72 + y, .408), a)
        m = pile((.72, .78, .408), 4, 24, 5)
        put('potted_plant_04', (.52, .92, .408), 30, .8); put('magnifying_glass_01', (.73, .74, .408 + (m['top'] if m else 0) + .006), 20, .8, tilt=(90, 0))
    shelve(put('drawer_cabinet', (2.35, 2.50, 0), 0), 4, 1, skip=(1, 2, 3)); put('modern_wooden_cabinet', (2.88, .35, 0), -90)
    for name, y, a in (('boombox', .1, -84), ('ceramic_vase_02', 1.18, 0), ('antique_ceramic_vase_01', .95, 30), ('mantel_clock_01', -.55, -90)):
        put(name, (2.88, y, .68), a, .82 if name == 'boombox' else 1)
    hang('fancy_picture_frame_01', (0, 2.785, 1.74), scale=1.25); hang('hanging_picture_frame_03', (.94, 2.785, 1.92), scale=.9); hang('fancy_picture_frame_02', (1.42, 2.785, 1.70), scale=.8); hang('wall_clock', (-1.25, 2.785, 2.08)); hang('ornate_mirror_01', (3.18, .4, 1.62), -90, 1.2)
    side = put('side_table_tall_01', (-.62, 2.42, 0), 0, .78); floor_lamp((-1.05, 2.42, 0))
    if side:
        put('standing_picture_frame_02', (-.62, 2.42, .60), 12)
    potted('pachira_aquatica_01', '_d$', (-2.62, 2.28, 0), 70, 'planter_pot_clay', .44, 1.12); put('potted_plant_01', (-2.72, .72, 0), 100, .9); potted('anthurium_botany_01', '_a$', (2.88, -.95, .68), 0, 'planter_pot_clay', .22, .55); potted('calathea_orbifolia_01', '_c$', (-3.02, 1.95, .37), 0, 'planter_pot_clay', .15, .62)
    put('wicker_basket_02', (-.42, 1.90, 0), 30, 1.35, skip='lid'); put('Ukulele_01', (1.72, 2.66, 0), 6, 1.15, tilt=(-14, 0)); pile((-1.10, .14, .447), 3, 50, 8); pile((-2.35, 1.0, 0), 7, 15, 11, 'book|catalogue')
    cord([(-1.05, 2.50, .01), (-1.3, 2.70, .005), (-1.75, 2.60, .005), (-1.98, 2.74, .005), (-1.985, 2.765, .28)])
    return rm


def cushion(loc, colour='#c9bda6', turn=0.0, size=.46, lean=-24, parent=None):
    """A soft square cushion leaning back, with seams and dented corners."""
    n, v = 28, []
    rnd = random.Random(str(loc))
    ph = [rnd.uniform(0, TAU) for _ in range(4)]
    for side in (-1, 1):
        for j in range(n + 1):
            for i in range(n + 1):
                a, b = i / n * 2 - 1, j / n * 2 - 1
                fat = (max(0, 1 - abs(a) ** 2.6) * max(0, 1 - abs(b) ** 2.6)) ** .55
                pull = 1 - .13 * (1 - min(abs(a), abs(b)) ** 2) * max(abs(a), abs(b)) ** 3
                crease = .007 * math.sin(a * 7 + b * 5 + ph[0]) * math.sin(b * 4 - a * 3 + ph[1]) * fat + .010 * math.sin(a * 2.4 + ph[2]) * fat
                seam = .004 * math.sin((a + b) * 23 + ph[3]) * max(abs(a), abs(b)) ** 9
                v.append((a * size / 2 * pull, side * (.10 * fat + .002) + crease + seam, b * size / 2 * pull - .05 * size * (1 - a * a) * max(0, b) ** 2))
    m1 = (n + 1) ** 2
    f = [(q, q + 1, q + n + 2, q + n + 1) for q in (j * (n + 1) + i for j in range(n) for i in range(n))]
    f = f + [tuple(k + m1 for k in reversed(q)) for q in f]
    label = f'cushion cloth {colour}'
    o = mesh_object('cushion', v, f, bpy.data.materials.get(label) or world.surface(label, colour, .95, vary=.12, grain=.5, scale=26, sheen=.35), smooth=True, parent=parent)
    o.location, o.rotation_euler = loc, (math.radians(lean), 0, math.radians(turn))
    return o


def tea(part, loc, turn=0.0, scale=1.0, parent=None):
    """Part of the scanned tea set at loc: 'cup_small_01|saucer_circular_04' puts the cup on its saucer."""
    if not library.has('tea_set_01'):
        return None
    root = empty('tea', loc)
    root.rotation_euler, root.scale, root.parent = (0, 0, math.radians(turn)), (scale,) * 3, parent
    found = parts('tea_set_01', part)
    lift = .009 if any('saucer' in n for n in found) else 0
    for n, (me, at) in found.items():
        o = link(bpy.data.objects.new(n, me), root)
        lo, hi = _span(me)
        o.location = (0, 0, 0) if 'lid' in n or 'teapot' in n or 'sugar' in n else (-(lo[0] + hi[0]) / 2, -(lo[1] + hi[1]) / 2, lift if 'cup' in n else 0)
        if 'lid' in n:
            o.location = (0, 0, at.z)
    return root


def worktop(width=2.4, loc=(0, 0, 0), turn=0.0, doors='#5b6a5c', top='wood_table_001', deep=.62, sink=None, parent=None):
    """A run of kitchen cupboards with framed doors, brass knobs and a thick wooden top, its front facing -y.
    sink: where along it a stone sink with a brass tap stands."""
    root, h = empty('worktop', loc), world.Heap()
    root.rotation_euler, root.parent = (0, 0, math.radians(turn)), parent
    paint = bpy.data.materials.get(f'kitchen {doors}') or world.surface(f'kitchen {doors}', doors, .45, vary=.10, grain=.10, coat=.12)
    brass, dark = bpy.data.materials.get('brass') or cine.gold('brass', '#b08a48', .3), world.surface('plinth', '#1d1c1a', .8)
    h.box((width, deep - .10, .09), (width / 2, .05, .045), dark, .004)
    h.box((width, deep - .03, .77), (width / 2, .015, .475), paint, .003)
    n = max(1, round(width / .5))
    w, y, knobs = width / n, -deep / 2, []
    for i in range(n):
        x = (i + .5) * w
        here = sink is not None and abs(x - sink) < w
        for lo, hi, drawer in (((.10, .60, False),) if here else ((.70, .855, True), (.10, .69, False))):
            h.box((w - .006, .018, hi - lo), (x, y + .009, (lo + hi) / 2), paint, .003)
            for s in (-1, 1):
                h.box((.055, .012, hi - lo - .004), (x + s * (w / 2 - .031), y - .006, (lo + hi) / 2), paint, .003)
                h.box((w - .012, .012, .05), (x, y - .006, (lo + hi) / 2 + s * ((hi - lo) / 2 - .028)), paint, .003)
            kx = x if drawer else x + (w / 2 - .035) * (1 if i % 2 == 0 else -1)
            kz = (lo + hi) / 2 if drawer else hi - .10
            knobs.append((kx, y - .012, kz))
    h.done('cupboards', root)
    for at in knobs:
        o = cine.lathe('knob', [(.011, 0), (.006, .004), (.006, .014), (.014, .020), (.016, .027), (.011, .033), (0, .034)], brass, 20, parent=root)
        o.location, o.rotation_euler = at, (math.pi / 2, 0, 0)
    wood = box('top', (width + .02, deep + .03, .04), (width / 2, -.005, .88), None, .006, root)
    library.dress(wood, top, 1.6, spin=math.pi / 2, shine=.15) if library.has(top) else wood.data.materials.append(world.planks())
    if sink is not None:
        clay, g = world.surface('glazed sink', '#f1eee6', .12, vary=.03, coat=.8), world.Heap()
        for size, at in (((.62, .03, .24), (sink, y - .015, .775)), ((.62, .03, .24), (sink, y + .42, .775)), ((.03, .45, .24), (sink - .295, y + .2, .775)), ((.03, .45, .24), (sink + .295, y + .2, .775)), ((.60, .44, .03), (sink, y + .2, .67))):
            g.box(size, at, clay, .012)
        g.done('sink', root)
        cu = cord([(sink, y + .50, .90), (sink, y + .50, 1.10), (sink, y + .49, 1.24), (sink, y + .40, 1.28), (sink, y + .30, 1.24), (sink, y + .29, 1.16)], .011, '#b08a48', root)
        cu.data.materials[0] = brass
        for s in (-1, 1):
            q = cine.lathe('tap', [(.02, 0), (.014, .015), (.012, .05), (.022, .055), (.022, .07), (0, .075)], brass, 16, parent=root)
            q.location = (sink + s * .10, y + .50, .90)
    return root


def glazed_tiles(width, loc, rows=7, size=.10, colours=('#dcd8ca', '#cfcaba', '#e4e0d4', '#c4c2b2'), parent=None):
    """Hand-made glazed tiles on a wall that faces -y: none quite flat, so each catches the light differently. loc: middle, below."""
    rnd, h, root = random.Random(4), world.Heap(), empty('glazed tiles', loc)
    root.parent = parent
    mats = [bpy.data.materials.get(f'glaze {c}') or world.surface(f'glaze {c}', c, .13, vary=.07, coat=.5, scale=9) for c in colours]
    n = int(width / size)
    box('grout', (width, .008, rows * size), (0, -.004, rows * size / 2), world.surface('grout', '#a39b8b', .95, vary=.15, grain=.3), 0, root)
    for m in mats:
        h.mats.append(m)
    for i in range(n):
        for j in range(rows):
            x, z, e = (i + .5 - n / 2) * size, (j + .5) * size, size / 2 - .0016
            a, b, y = rnd.gauss(0, .014), rnd.gauss(0, .014), -.013 - abs(rnd.gauss(0, .0007))
            v = [(x + sx * q, y + yy + a * sx * q + b * sz * q, z + sz * q) for q, yy in ((e, .006), (e, .0016), (e - .003, 0)) for sx, sz in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
            h._add(v, [(8, 9, 10, 11)] + [(r_ * 4 + k, r_ * 4 + (k + 1) % 4, r_ * 4 + 4 + (k + 1) % 4, r_ * 4 + 4 + k) for r_ in (0, 1) for k in range(4)], rnd.choice(mats))
    h.done('tiles', root)
    return root


def towel(loc, width=.36, drop=.5, turn=0.0, colour='#d9d2c2', stripe='#7a3b32', parent=None):
    """A tea towel hanging over an edge, folded once; loc is the middle of that edge and the cloth falls in front of it, to -y."""
    rnd = random.Random(str(loc))
    ph, nx, nz, v = [rnd.uniform(0, TAU) for _ in range(3)], 60, 60, []
    path = [(.05, -.04), (.045, .0), (.02, .012), (-.012, .008), (-.022, -.02)] + [(-.024 - .004 * math.sin(k * .5), -.02 - drop * k / 20) for k in range(1, 21)]
    for j in range(nz + 1):
        f = j / nz * (len(path) - 1)
        k = min(int(f), len(path) - 2)
        y, z = [path[k][i] + (path[k + 1][i] - path[k][i]) * (f - k) for i in (0, 1)]
        for i in range(nx + 1):
            s = i / nx - .5
            down = max(0, -z / drop)
            v.append((s * width * (1 - .10 * down) + .006 * math.sin(down * 5 + ph[2]), y - .014 * down ** .6 * math.sin(s * 15 + ph[0] + down) - .008 * down * math.sin(s * 31 + ph[1]), z + .008 * math.sin(s * 9 + ph[1]) * down))
    m = [bpy.data.materials.get(f'towel {c}') or world.surface(f'towel {c}', c, .95, vary=.06, grain=.5, scale=24, through=.15) for c in (colour, stripe)]
    o = mesh_object('towel', v, [(j * (nx + 1) + i, j * (nx + 1) + i + 1, (j + 1) * (nx + 1) + i + 1, (j + 1) * (nx + 1) + i) for j in range(nz) for i in range(nx)], m[0], smooth=True, parent=parent)
    o.data.materials.append(m[1])
    for q in o.data.polygons:
        q.material_index = int(q.index % nx in (6, 7, 9, 50, 52, 53))
    o.location, o.rotation_euler = loc, (0, 0, math.radians(turn))
    return o


def wall_shelf(width=1.4, loc=(0, 0, 0), deep=.22, parent=None):
    """A plank on iron brackets; loc is the middle of its top at the wall."""
    root = empty('wall shelf', loc)
    root.parent = parent
    plank = box('plank', (width, deep, .032), (0, -deep / 2, -.016), None, .004, root)
    library.dress(plank, 'wood_table_001', 1.3, spin=math.pi / 2) if library.has('wood_table_001') else plank.data.materials.append(world.planks())
    iron, h = bpy.data.materials.get('black metal') or world.surface('black metal', '#141416', .4, .8), world.Heap()
    for s in (-1, 1):
        h.box((.025, .006, .18), (s * width * .38, -.004, -.12), iron, .001); h.box((.025, deep * .85, .006), (s * width * .38, -deep * .43, -.035), iron, .001)
    h.done('brackets', root)
    return root


def kitchen_room(towards=(.9, .3), sun=4.5):
    """An old farmhouse kitchen in the morning: painted cupboards, brass pans, tiles, and breakfast on a wooden table in front.
    The camera stands near (.9, -2.0, 1.25)."""
    r = random.Random(5)
    daylight('kloofendal_48d_partly_cloudy_puresky', towards, 1.0, sun, '#ffe3bd', height=27)
    interior((5.2, 4.8, 2.85), ((-.75, 1.2, .95, 1.55), (1.0, 1.2, .95, 1.55)), '#d3c9b2', 'floor_tiles_06' if library.has('floor_tiles_06') else 'wood_floor', panels=False, colour='#e6e0d0')
    garden(-2.6)
    glazed_tiles(5.2, (0, 2.4, .90), 7)
    back = 2.4 - .32
    worktop(1.95, (-2.58, back, 0), 0, '#4f5f55', sink=1.0); put('electric_stove', (-.33, back - .01, 0), 0, 1.03); worktop(1.45, (-.05, back, 0), 0, '#4f5f55'); put('painted_wooden_cabinet', (2.02, 2.10, 0), 0)
    for x, z, w in ((-1.55, 1.92, 1.7), (.72, 1.92, 1.4), (.72, 1.62, 1.4)):
        wall_shelf(w, (x, 2.4, z))
    put('brass_pot_01', (-.45, back + .12, .885), 20); put('brass_pan_01', (-.22, back - .14, .885), 160)
    row = [('jug_01', .20, 1.62, .9), ('ceramic_vase_02', .48, 1.62, .72), ('wooden_bowl_01', .82, 1.62, .8), ('ceramic_vase_04', 1.14, 1.62, .66), ('brass_pot_02', .28, 1.92, .85), ('brass_goblets', .74, 1.92, .8), ('antique_ceramic_vase_01', 1.18, 1.92, .7),
           ('ceramic_vase_01', -2.15, 1.92, .8), ('brass_vase_02', -.95, 1.92, .7), ('wicker_basket_01', -1.32, 1.92, .85), ('carved_wooden_plate', -1.75, 1.92, .9)]
    for name, x, z, k in row:
        put(name, (x, 2.28, z), r.uniform(-40, 40), k)
    iron, h = bpy.data.materials.get('black metal') or world.surface('black metal', '#141416', .4, .8), world.Heap()
    h.box((1.5, .012, .012), (-1.6, 2.35, 1.70), iron, .003)
    for x in (-2.2, -1.95, -1.70, -1.45, -1.2):
        h.box((.004, .03, .05), (x, 2.33, 1.68), iron, .001)
    h.done('rail')
    for x, k in ((-2.2, .82), (-1.70, .95), (-1.2, .72)):
        put('brass_pan_01', (x, 2.33, 1.665 - .225 * k), 0, k, tilt=(90, 0))
    put('wooden_cutting_board', (.25, 2.27, .9), 0, .9, tilt=(78, 0)); put('wooden_cutting_board', (.42, 2.24, .9), 90, .7, tilt=(0, 74)); potted('calathea_orbifolia_01', '_c$', (-2.35, 2.12, .9), 0, 'planter_pot_clay', .17, .7); put('CheeseBox_01', (.95, back + .02, .9), 24); put('russian_food_cans_01', (1.18, back + .1, .9), 10, 1.5); put('mantel_clock_01', (2.05, 2.16, 1.13), 4, .8); put('jug_01', (1.72, 2.05, 1.13), 60)
    hang('wall_clock', (2.05, 2.39, 1.95), scale=1.1); put('modern_ceiling_lamp_01', (.25, .1, 1.98), 0); potted('anthurium_botany_01', '_b$', (-2.56, 1.0, .952), 0, 'planter_pot_clay', .18, .5); put('jug_01', (-2.55, -.55, .952), 120, .8); put('wicker_basket_02', (-2.2, .4, 0), 30, 1.6, skip='lid'); put('compost_bag_02', (-2.25, -.9, 0), 30, .7)
    towel((-.33, back - .345, .76), .34, .46); towel((-2.56 + .05, back - .315, .905), .30, .40, 0, '#7f8f94', '#dcd6c8')
    breakfast((.25, .1, 0), r)
    return r


def breakfast(loc, r):
    """A wooden table laid for two: croissants on a board, fruit, tea, a jug of green, crumbs, and chairs pushed back."""
    x, y, _ = loc
    t = put('wooden_table_02', (x, y, 0), 0, (1.35))
    z = t['size'][2] if t else .8
    if t and z > .82:
        t.scale, z = (1.35, 1.35, .78 / .80), .78
    put('dining_chair_02' if not library.has('painted_wooden_chair_01') else 'painted_wooden_chair_01', (x - .55, y + .75, 0), 8); put('painted_wooden_chair_01', (x + .45, y + .82, 0), -14); put('painted_wooden_chair_01', (x + 1.15, y - .1, 0), -80)
    put('wooden_cutting_board', (x - .05, y - .16, z), 12); top = z + .037
    for dx, dy, a in ((-.12, -.02, 20), (.03, .03, 75), (.10, -.06, -30)):
        put('croissant', (x - .05 + dx, y - .16 + dy, top), a, 1.0)
    put('wooden_bowl_01', (x + .42, y + .10, z), 40, 1.0)
    for name, dx, dy, dz in (('food_apple_01', .37, .10, .025), ('food_apple_01', .47, .14, .025), ('food_pears_asian_01', .44, .04, .03), ('food_lime_01', .40, .17, .05), ('lemon', .47, .08, .085)):
        put(name, (x + dx, y + dy, z + dz), r.uniform(0, 360), tilt=(r.uniform(-20, 20), r.uniform(-20, 20)))
    put('lemon', (x + .17, y - .33, z + .034), 40, tilt=(90, 0)); put('food_pomegranate_01', (x + .62, y - .18, z), 20); put('food_avocado_01', (x + .56, y - .28, z + .045), 0, only='01$', tilt=(82, 20))
    tea('teapot', (x - .42, y + .14, z), 150); tea('cup_small_01|saucer_circular_04', (x - .48, y - .16, z), 30); tea('cup_small_02|saucer_circular_03', (x + .16, y + .22, z), 200); tea('sugar_cup', (x - .22, y + .22, z), 0); tea('plate_large_circular', (x + .20, y - .12, z), 0)
    jug = put('ceramic_vase_01', (x - .08, y + .28, z), 0, .7)
    if jug and library.has('shrub_04'):
        put('shrub_04', (x - .08, y + .28, z + .22), 0, 1.5, only='_d$'); put('shrub_04', (x - .07, y + .28, z + .2), 130, 1.4, only='_c$')
    flake, bits = world.surface('crumb', '#c98d4a', .8), []
    for k in range(3):
        h = world.Heap()
        h.box((.003 + k * .001, .002, .0014), (0, 0, .0005), flake, .0005)
        bits.append(h.done('crumb'))
    crumbs = cine.collection_of('crumbs', bits)
    scatter('crumbs', crumbs, [((x - .05 + r.gauss(0, .13), y - .22 + r.gauss(0, .08), z + .001), (r.random() * 6, r.random() * 6, 0), r.uniform(.4, 1.3)) for _ in range(90)])

# ---------------------------------------------------------------- a coast of scanned cliffs

# The line of the coast seen from above, walking away from the camera with the sea on the left hand.
SHORE = [(-26, -60), (-17, -30), (-10, -8), (-6, 6), (2, 17), (17, 26), (36, 40), (47, 62), (46, 90), (34, 120), (14, 150), (-4, 182), (-26, 212), (-52, 232), (-74, 252), (-78, 280), (-62, 320), (-30, 400)]


def _smooth(points, n=420):
    """The line through some points, rounded, as n points at equal distances."""
    import numpy as np
    p = np.array(points, float)
    for _ in range(4):
        a, b = p[:-1] * .75 + p[1:] * .25, p[:-1] * .25 + p[1:] * .75
        p = np.concatenate([p[:1], np.stack([a, b], 1).reshape(-1, 2), p[-1:]])
    d = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(p, axis=0).T))])
    t = np.linspace(0, d[-1], n)
    return np.stack([np.interp(t, d, p[:, i]) for i in (0, 1)], 1), d[-1]


def _inland(xy, line):
    """How far each point lies from the shore: positive on land, negative at sea."""
    import numpy as np
    a, ab = line[:-1], np.diff(line, axis=0)
    out = np.empty(len(xy))
    for i in range(0, len(xy), 4000):
        q = xy[i:i + 4000, None, :] - a[None]
        t = np.clip((q * ab).sum(2) / (ab ** 2).sum(1), 0, 1)
        gap = q - t[..., None] * ab
        far = np.hypot(gap[..., 0], gap[..., 1])
        k = far.argmin(1)
        r = np.arange(len(k))
        out[i:i + 4000] = far[r, k] * np.where(ab[k, 0] * q[r, k, 1] - ab[k, 1] * q[r, k, 0] < 0, 1, -1)
    return out


def sea(line, size=760.0, centre=(-150, 190), cells=430, foam=1.0, deep='#0a2f3c', shallow='#2f7f7a', name='sea'):
    """Water seen from above a coast: wind waves, paler shallows, and foam that comes in rows and hangs around the rocks."""
    import numpy as np
    s = bpy.context.scene
    g = np.linspace(-.5, .5, cells + 1) * size
    x, y = np.meshgrid(g + centre[0], g + centre[1])
    xy = np.stack([x.ravel(), y.ravel()], 1)
    shore = -_inland(xy, line)
    me = bpy.data.meshes.new(name)
    k = np.arange(cells * (cells + 1)).reshape(cells, cells + 1)[:, :-1].ravel()
    me.from_pydata([(a, b, 0.0) for a, b in xy], [], [(q, q + 1, q + cells + 2, q + cells + 1) for q in k.tolist()])
    me.attributes.new('shore', 'FLOAT', 'POINT').data.foreach_set('value', shore.astype(np.float32))
    o = link(bpy.data.objects.new(name, me))
    m, t, p, _ = cine.material(name)
    pos = t.add('ShaderNodeTexCoord').outputs['Object']
    out = t.add('ShaderNodeAttribute', attribute_name='shore').outputs['Fac']
    clock = t.add('ShaderNodeValue')
    for f in (s.frame_start, s.frame_end):
        clock.outputs[0].default_value = f / s.render.fps
        clock.outputs[0].keyframe_insert('default_value', frame=f)
    now = clock.outputs[0]

    def wave(scale, along, speed, detail=5, rough=.55):
        v = t.add('ShaderNodeMapping', {'Vector': pos, 'Rotation': (0, 0, .7), 'Scale': (scale, scale * along, 1)}).outputs[0]
        n = t.add('ShaderNodeTexNoise', {'Vector': v, 'Scale': 1.0, 'Detail': detail, 'Roughness': rough}, noise_dimensions='4D')
        t.l.new(t.math('MULTIPLY', now, speed), n.inputs['W'])
        return n.outputs[0]
    big, mid, small = wave(.09, .35, .25, 3), wave(.42, .45, .5), wave(1.9, .6, 1.1, 4)
    nor = t.bump(small, .45, .10, t.bump(mid, .7, .55, t.bump(big, .8, 2.2)))
    t.l.new(nor, p.inputs['Normal'])
    ragged = t.math('ADD', out, t.math('MULTIPLY', t.math('SUBTRACT', t.noise(pos, .06, 6, .6), .5), 26))
    water = t.mix(t.ramp(t.math('DIVIDE', ragged, 60), [(.0, 1.0), (.25, .6), (1.0, 0.0)]), deep, shallow)
    # Rows of breakers roll in; behind each a lace of foam falls apart.
    roll = t.math('FRACT', t.math('ADD', t.math('DIVIDE', ragged, 13), t.math('MULTIPLY', now, .10)))
    crest = t.ramp(roll, [(0.0, .85), (.10, 1.0), (.16, .55), (.7, .12), (1.0, .0)])
    near_ = t.ramp(t.math('DIVIDE', ragged, 48), [(.0, 1.0), (.20, .85), (.55, .35), (1.0, 0.0)])
    lace = t.math('ADD', t.math('MULTIPLY', t.noise(pos, .55, 10, .72, .6), .6), t.math('MULTIPLY', t.noise(pos, 2.6, 7, .7, .4), .4))
    amount = t.math('MULTIPLY', crest, near_)
    edge = t.ramp(t.math('DIVIDE', ragged, 7), [(0.0, .9), (1.0, 0.0)])
    white = t.math('MULTIPLY', t.math('SUBTRACT', t.math('ADD', lace, t.math('MULTIPLY', t.math('MAXIMUM', amount, edge), .62)), .80), 5.5 * foam, True)
    caps = t.math('MULTIPLY', t.math('SUBTRACT', t.math('MULTIPLY', t.math('ADD', mid, small), .5), .655), 9, True)
    white = t.math('MAXIMUM', white, t.math('MULTIPLY', caps, .55 * foam))
    t.l.new(t.mix(white, water, '#e6ecea'), p.inputs['Base Color'])
    t.l.new(t.math('ADD', .09, t.math('MULTIPLY', white, .7)), p.inputs['Roughness'])
    p.inputs['IOR'].default_value = 1.33
    me.materials.append(m)
    return o


def cliffs(line, long, tall=24.0, at=None):
    """The scanned cliff bent along a coast line, with finer rock laid over it so it also holds from nearby."""
    if not library.has('coastal_cliff_01'):
        return []
    import numpy as np
    me0, _ = next(iter(parts('coastal_cliff_01', far=True).values()))
    n = len(me0.vertices)
    co = np.empty(n * 3, np.float32)
    me0.vertices.foreach_get('co', co)
    co = co.reshape(-1, 3)
    lo, hi = co.min(0), co.max(0)
    k = tall / (hi[2] - lo[2])
    run = (hi[0] - lo[0]) * k * .97
    d = np.gradient(line, axis=0)
    d /= np.hypot(*d.T)[:, None]
    made, begin, c = [], 190.0, 0
    where = np.linspace(0, long, len(line))
    while begin < long - 20:
        along = (hi[0] - co[:, 0]) * k + begin if c % 2 == 0 else (co[:, 0] - lo[0]) * k + begin
        i = lambda col: np.interp(along, where, col)
        extra = np.maximum(0, along - long)
        px, py, dx, dy = i(line[:, 0]), i(line[:, 1]), i(d[:, 0]), i(d[:, 1])
        off = (co[:, 1] - lo[1]) * k * .8 - .5
        up = (co[:, 2] - lo[2]) * k * (1 + .10 * np.sin(along * .045 + c)) - 1.6
        new = np.stack([px + dy * off + dx * extra, py - dx * off + dy * extra, up], 1)
        me = me0.copy()
        me.vertices.foreach_set('co', new.astype(np.float32).ravel())
        if c % 2:
            me.flip_normals()
        me.update()
        made.append(link(bpy.data.objects.new('cliff', me)))
        begin, c = begin + run, c + 1
    mat = made[0].data.materials[0]
    if library.has('rock_2'):
        t = Nodes(cine.nodes_of(mat))
        p = next(q for q in t.n if q.type == 'BSDF_PRINCIPLED')
        img = bpy.data.images.load(os.path.join(library._folder('rock_2'), 'color.jpg'), check_existing=True)
        v = t.add('ShaderNodeMapping', {'Vector': t.add('ShaderNodeNewGeometry').outputs['Position'], 'Scale': (.16,) * 3}).outputs[0]
        fine = t.add('ShaderNodeRGBToBW', {0: t.add('ShaderNodeTexImage', {'Vector': v}, image=img, projection='BOX', projection_blend=.3).outputs[0]}).outputs[0]
        fine = t.math('POWER', t.math('DIVIDE', fine, library._mean(img)), .8)
        s = p.inputs['Base Color']
        t.l.new(t.add('ShaderNodeVectorMath', {0: t.mix(1.0, s.links[0].from_socket, '#ffe6bc', 'MULTIPLY'), 'Scale': t.math('MULTIPLY', fine, 1.5)}, operation='SCALE').outputs[0], s)
        old = p.inputs['Normal'].links
        t.l.new(t.bump(fine, .8, .35, old[0].from_socket if old else None), p.inputs['Normal'])
    return made


def crags(line, long, tall=24.0, seed=6):
    """Sharp scanned rock faces standing along a coast in front of the cliffs, two storeys high."""
    import numpy as np
    rnd, d, step = random.Random(seed), np.gradient(line, axis=0), long / len(line)
    d /= np.hypot(*d.T)[:, None]
    for asset in ('rock_face_01', 'rock_face_02'):
        if not library.has(asset):
            continue
        places = []
        for storey in (0, 1):
            t = rnd.uniform(0, 8) + storey * 122
            while t < long - 2:
                i, k = int(t / step), rnd.uniform(2.3, 3.6)
                out = (3.2 if storey else 2.0) + rnd.gauss(0, 1.3)
                lx, ly = -d[i, 1], d[i, 0]
                top = 4.8 * k
                z = -1.5 + rnd.uniform(-1.5, .5) if storey == 0 else tall - 2.0 - top - rnd.uniform(0, 3.5)
                places.append(((line[i, 0] + lx * out, line[i, 1] + ly * out, z), (rnd.gauss(0, .05), rnd.gauss(0, .07), math.atan2(lx, -ly) + rnd.gauss(0, .30)), (k, k, k * rnd.uniform(.9, 1.15))))
                t += k * rnd.uniform(1.7, 3.4)
        scatter(f'crags {asset}', library.pieces(asset), places)


def coast(seed=2, grass=1.0, tall=24.0):
    """A headland high above the sea: turf, flowers and boulders at your feet, scanned cliffs that curve away into the haze.
    Stand near (0, -6) and look along y. Returns at(x, y), the height of the land."""
    import numpy as np
    from mathutils import noise
    rnd = random.Random(seed)
    line, long = _smooth(SHORE)

    def heights(xy):
        s = _inland(np.asarray(xy, float).reshape(-1, 2), line)
        out = []
        for (x, y), q in zip(np.asarray(xy, float).reshape(-1, 2).tolist(), s.tolist()):
            wobble = 2.6 * noise.fractal(Vector((x * .09, y * .09, 3.0)), 1, 2, 4)
            e = q + wobble - (3.0 if math.hypot(x, y) < 22 else 9.0)
            roll = 5.0 * noise.fractal(Vector((x * .012, y * .012, 7.0)), 1, 2, 4) * min(1, max(0, (math.hypot(x, y) - 14) / 40)) + max(0, q - 12) * .045
            z = tall - 1.2 + roll + .10 * noise.fractal(Vector((x * .5, y * .5, 1.0)), 1, 2, 4) - 1.5 * math.exp(-max(0, e) / 3.0)
            out.append(z if e > 0 else z - (-e) ** 1.3 * 3.2)
        return out
    known = {}

    def at(x, y):
        key_ = (round(x, 3), round(y, 3))
        if key_ not in known:
            known[key_] = heights([key_])[0]
        return known[key_]
    turf = 'leafy_grass' if library.has('leafy_grass') else None
    grids = []
    for size, n in ((26.0, 520), (620.0, 330)):  # What ground() will ask for, worked out at once.
        c = (1.0, 4.0)
        grids += [(c[0] + (i / n * 2 - 1) * size / 2, c[1] + (j / n * 2 - 1) * size / 2, size) for j in range(n + 1) for i in range(n + 1)]
    z = heights([q[:2] for q in grids])
    mat = library.material(turf, 2.6, .05, tint='#98a45c') if turf else world.layered('land', '#5c6f33', '#6b6a3a', '#6a6054', sizes=(30, 60))
    k = 0
    for size, n in ((26.0, 520), (620.0, 330)):
        v = [(q[0], q[1], h - (.0 if size < 100 else .12)) for q, h in zip(grids[k:k + (n + 1) ** 2], z[k:k + (n + 1) ** 2])]
        k += (n + 1) ** 2
        inside = lambda a: size > 100 and abs(a[0] - 1) < 12 and abs(a[1] - 4) < 12
        f = [(q, q + 1, q + n + 2, q + n + 1) for q in (j * (n + 1) + i for j in range(n) for i in range(n)) if not inside(v[q]) and max(v[q][2], v[q + n + 2][2]) > -4]
        o = mesh_object('land', v, f, mat, smooth=True)
        uv = o.data.uv_layers.new(name='metres')
        uv.data.foreach_set('uv', [c for l in o.data.loops for c in v[l.vertex_index][:2]])
    if turf:
        stains(mat, .75, .06)
    cliffs(line, long, tall)
    crags(line, long, tall)
    sea(line)
    sea(line, 16000, (0, 0), 40, name='far sea').location.z = -.6

    def put_(name, asset, pts, lo, hi, sink=0.0, lean=.06, **kw):
        if library.has(asset) and pts:
            hs = heights(pts)
            scatter(name, library.pieces(asset, **kw), [((x, y, h - sink), (rnd.gauss(0, lean), rnd.gauss(0, lean), rnd.uniform(0, TAU)), rnd.uniform(lo, hi)) for (x, y), h in zip(pts, hs)])

    def field(count, x0, y0, x1, y1, keep=.6, clump=0.0, wide=.35):
        pts = np.stack([np.random.RandomState(rnd.randrange(9999)).uniform(a, b, int(count)) for a, b in ((x0, x1), (y0, y1))], 1)
        pts = pts[_inland(pts, line) > keep]
        if clump:
            pts = np.array([q for q in pts.tolist() if noise.noise(Vector((q[0] * wide, q[1] * wide, clump))) > .08])
        return [tuple(q) for q in pts.tolist()]
    put_('turf', 'grass_medium_01', field(60000 * grass, -9, -6, 14, 20), .5, 1.2, .01, .15, least=.1)
    put_('tall grass', 'grass_medium_02', field(5200 * grass, -10, -5, 16, 24, clump=4.0), .8, 1.5, .01, .15)
    put_('far turf', 'grass_medium_01', field(90000 * grass, -14, 16, 70, 90), 1.1, 2.4, .03, .1, far=True, least=.16)
    put_('flowers', 'flower_empodium', field(2600, -8, -4, 12, 16, clump=9.0, wide=.5), 1.0, 1.7)
    put_('daisies', 'flower_ursinia', field(3000, -8, -4, 12, 16, clump=15.0, wide=.5), 1.0, 1.8)
    put_('dandelions', 'dandelion_01', field(500, -6, -4, 9, 10), .8, 1.3)
    put_('bushes', 'wild_rooibos_bush', field(420, -10, 2, 40, 60, 1.0, 21.0, .12), .9, 2.4, .05)
    put_('far bushes', 'shrub_02', field(9000, -60, 24, 130, 280, 6.0, 33.0, .06), 1.0, 2.8, .1, far=True)
    put_('far tussocks', 'grass_medium_02', field(80000 * grass, -60, 40, 130, 260, 5.0), 1.8, 3.6, .1, far=True)
    put_('heath', 'wild_rooibos_bush', field(70000, -70, 30, 150, 300, 6.0, 51.0, .05), 1.2, 3.0, .1, far=True)
    put_('stones', 'rock_moss_set_01', field(46, -8, 3, 26, 44, -.2), .18, .62, .16, .2)
    put_('small stones', 'rock_moss_set_02', field(240, -8, -4, 14, 22, -.5), .03, .13, .02, .3)
    for name, x, y, k_, a in (('namaqualand_boulder_04', -3.6, 4.6, .55, 40), ('namaqualand_boulder_02', 5.2, 8.6, .8, 200), ('namaqualand_boulder_03', 9.5, 17.0, .9, 80), ('boulder_01', -1.6, 9.4, .7, 10)):
        put(name, (x, y, at(x, y) - .22 * k_), a, k_, far=False, only=None)
    # Fallen rock in the surf at the foot of the cliffs.
    d = np.gradient(line, axis=0)
    d /= np.hypot(*d.T)[:, None]
    foot = []
    for _ in range(420):
        i = rnd.randrange(40, len(line))
        off = 3.5 + rnd.expovariate(.22)
        foot.append(((line[i, 0] - d[i, 1] * off, line[i, 1] + d[i, 0] * off, rnd.uniform(-.7, .1)), (rnd.gauss(0, .3), rnd.gauss(0, .3), rnd.uniform(0, TAU)), rnd.uniform(.5, 1.0) * rnd.choice((1, 1, 1.7, 2.8))))
    for asset in ('rock_moss_set_01',):
        if library.has(asset):
            scatter('fallen rock', library.pieces(asset), foot)
    return at
