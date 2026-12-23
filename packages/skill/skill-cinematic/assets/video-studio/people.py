"""People with real anatomy: sculpted bodies with a skeleton, clothes that fold, hair, brows, lashes and living eyes.

The bodies are Blender's free Human Base Meshes (CC0, 49 MB): python kit.py get people. Use world.act() to make them move:

    ana = people.person('female', top='#a83226', bottom='#26303c', hair='#2a1a10', loc=(0, 3, 0))
    world.act(ana, 'walk')
"""
import bpy, bmesh, math, os, random
import numpy as np
from mathutils import Vector, noise
from mathutils.kdtree import KDTree
import cine, library

# Where the joints are, as shares of the height, in the pose the bodies are sculpted in: arms and feet a little apart.
JOINTS = {
    'male': {'hips': (0, .005, .53), 'spine': (0, .010, .62), 'neck': (0, .012, .835), 'head': (0, -.012, .880), 'top': (0, -.03, 1.0),
             'shoulder': (.108, .008, .800), 'elbow': (.186, .006, .622), 'wrist': (.236, -.050, .492), 'hand': (.250, -.066, .420),
             'hip': (.056, .000, .520), 'knee': (.078, .000, .285), 'ankle': (.103, .034, .050), 'toe': (.128, -.062, .012)},
    'female': {'hips': (0, .005, .53), 'spine': (0, .008, .62), 'neck': (0, .008, .835), 'head': (0, -.014, .880), 'top': (0, -.03, 1.0),
               'shoulder': (.098, .008, .795), 'elbow': (.168, .010, .605), 'wrist': (.228, -.036, .487), 'hand': (.246, -.052, .418),
               'hip': (.054, .000, .515), 'knee': (.066, .000, .285), 'ankle': (.078, .026, .050), 'toe': (.096, -.066, .012)}}


def _rig(sex, h, parent):
    J = {k: Vector(v) * h for k, v in JOINTS[sex].items()}
    arm = bpy.data.armatures.new('bones')
    rig = cine.link(bpy.data.objects.new('rig', arm), parent)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode='EDIT')
    made = {}

    def bone(name, a, b, up=None):
        e = arm.edit_bones.new(name)
        e.head, e.tail, e.roll = a, b, 0
        if up:
            e.parent = made[up]
        made[name] = e
    bone('hips', J['hips'], J['spine'])
    bone('chest', J['spine'], J['neck'], 'hips')
    bone('head', J['neck'], J['top'], 'chest')
    for s, g in (('L', 1), ('R', -1)):
        q = {k: Vector((v.x * g, v.y, v.z)) for k, v in J.items()}
        for name, a, b, up in (('arm', 'shoulder', 'elbow', 'chest'), ('fore', 'elbow', 'wrist', f'arm.{s}'), ('hand', 'wrist', 'hand', f'fore.{s}'), ('thigh', 'hip', 'knee', 'hips'), ('shin', 'knee', 'ankle', f'thigh.{s}'), ('foot', 'ankle', 'toe', f'shin.{s}')):
            bone(f'{name}.{s}', q[a], q[b], up)
    bpy.ops.object.mode_set(mode='OBJECT')
    # world.act() speaks of arms hanging and feet together; this is how far the sculpted pose is from that.
    reach = math.atan2(J['elbow'].x - J['shoulder'].x, J['shoulder'].z - J['elbow'].z)
    splay = math.atan2(J['ankle'].x - J['hip'].x, J['hip'].z - J['ankle'].z)
    rig['fix'] = {'arm': [0.0, 0.0, -reach + .17], 'fore': [0.0, 0.0, -.06], 'thigh': [0.0, 0.0, -splay + .02], 'foot': [0.0, 0.0, splay - .02]}
    return rig


def fabric(name, colour, kind='cotton', folds=1.0):
    """Cloth with a weave you can see up close, soft edges of light, wear and folds. kind: 'cotton', 'denim', 'wool' or 'leather'."""
    m, t, p, _ = cine.material(name)
    v = t.coords('Object')
    size = {'cotton': 900, 'denim': 520, 'wool': 260, 'leather': 160}[kind]
    a = t.add('ShaderNodeTexWave', {'Vector': v, 'Scale': size / 6.3, 'Distortion': .6, 'Detail': 1.0}, bands_direction='DIAGONAL' if kind == 'denim' else 'X').outputs[1]
    b = t.add('ShaderNodeTexWave', {'Vector': v, 'Scale': size / 6.3, 'Distortion': .6, 'Detail': 1.0}, bands_direction='Z').outputs[1]
    weave = t.math('MAXIMUM', a, b) if kind != 'leather' else t.add('ShaderNodeTexVoronoi', {'Vector': v, 'Scale': size * 1.0}, feature='DISTANCE_TO_EDGE').outputs[0]
    big = t.noise(v, 7, 8, .6)
    base = cine.rgb(colour)
    dark, pale = tuple(c * .42 for c in base[:3]) + (1,), tuple(min(1, c * 1.25 + .03) for c in base[:3]) + (1,)
    col = t.mix(t.ramp(big, [(.3, 0.0), (.7, 1.0)]), tuple(c * .8 for c in base[:3]) + (1,), colour)
    col = t.mix(t.math('MULTIPLY', t.math('SUBTRACT', 1.0, weave), .55), col, dark)
    if kind == 'denim':
        col = t.mix(t.math('MULTIPLY', t.ramp(t.noise(v, 11, 9, .7), [(.5, 0.0), (.8, 1.0)]), .16), col, pale)
    t.l.new(col, p.inputs['Base Color'])
    p.inputs['Roughness'].default_value = .42 if kind == 'leather' else .92
    p.inputs['Sheen Weight'].default_value, p.inputs['Sheen Roughness'].default_value = 0 if kind == 'leather' else .35, .5
    # Folds: long, thin noise that runs across the limb, stronger in some places than others.
    warp = t.add('ShaderNodeVectorMath', {0: v, 1: t.add('ShaderNodeVectorMath', {0: t.noise(v, 6, 3, .5, 0, 'Color'), 'Scale': .10}, operation='SCALE').outputs[0]}, operation='ADD').outputs[0]
    fold = t.noise(t.add('ShaderNodeMapping', {'Vector': warp, 'Scale': (5, 5, 16), 'Rotation': (.35, .5, 0)}).outputs[0], 1, 3, .45, .6)
    fold = t.math('MULTIPLY', t.math('POWER', t.math('MULTIPLY', t.math('ABSOLUTE', t.math('SUBTRACT', fold, .5)), 3.0), .7), t.ramp(t.noise(v, 3, 3), [(.35, .25), (.65, 1.0)]))
    n = t.bump(fold, .32 * folds, .016)
    t.l.new(t.bump(weave, .35, .0007, n), p.inputs['Normal'])
    return m


def woven(colour, kind='cotton', rib=False):
    """Scanned cloth in any colour when the library has it, else fabric(). rib: the stretchy knit of collars and cuffs."""
    scan, size = {'cotton': ('knitted_fleece', .27), 'wool': ('knitted_fleece', .34), 'denim': ('denmin_fabric_02', .10), 'leather': (None, 0)}[kind]
    name = f'{kind} {colour}{" rib" if rib else ""}'
    old = bpy.data.materials.get(name)
    if old:
        return old
    if not scan or not library.has(scan):
        return fabric(name, colour, kind)
    m = library.material(scan, size, dye=colour, vary=False, bumps=1.3)
    m.name = name
    t = cine.Nodes(cine.nodes_of(m))
    p = next(n for n in t.n if n.type == 'BSDF_PRINCIPLED')
    p.inputs['Sheen Weight'].default_value, p.inputs['Sheen Roughness'].default_value = .30 if kind != 'denim' else .08, .5
    p.inputs['Specular IOR Level'].default_value = .18
    for link in list(p.inputs['Roughness'].links):
        t.l.new(t.math('ADD', .45, t.math('MULTIPLY', link.from_socket, .55)), p.inputs['Roughness'])
    if kind == 'denim':  # Paler where it rubs, and lighter threads.
        old_ = p.inputs['Base Color'].links[0].from_socket
        worn = t.ramp(t.noise(t.coords('Object'), 5, 7, .62), [(.45, 0.0), (.8, 1.0)])
        pale = tuple(min(1, c * 1.9 + .03) for c in cine.rgb(colour)[:3]) + (1,)
        t.l.new(t.mix(t.math('MULTIPLY', worn, .28), old_, pale), p.inputs['Base Color'])
    if rib:
        u = t.add('ShaderNodeSeparateXYZ', {0: t.add('ShaderNodeUVMap').outputs[0]}).outputs[0]
        line = t.math('ABSOLUTE', t.math('SINE', t.math('MULTIPLY', u, math.pi / .0048)))
        n = p.inputs['Normal'].links[0].from_socket
        t.l.new(t.bump(line, .9, .0016, n), p.inputs['Normal'])
        col = p.inputs['Base Color'].links[0].from_socket
        t.l.new(t.mix(t.math('MULTIPLY', t.math('SUBTRACT', 1.0, line), .5), col, '#000000'), p.inputs['Base Color'])
    return m


def flesh(name, image, tone=None, oil=.5, age=.0, sweat=0.0, hair=None):
    """Skin from a photograph: pores and fine lines, oil on forehead and nose, blood and fat under the surface, down that
    catches light at the edges. image: a picture that fits the UV map. tone: (saturation, brightness) to change it.
    Where the mesh says so (see _zones), lips are creased and moist, cheeks and nose fuller of blood, lids thin and calm."""
    m, t, p, out = cine.material(name)
    m['crisp'] = .85
    m['age'], m['oil'], m['tone'], m['under hair'] = age, oil, tone or (1.0, .86), hair or '#2a1a12'
    img = image if not isinstance(image, str) else bpy.data.images.load(image, check_existing=True)
    uv = t.add('ShaderNodeUVMap').outputs[0]
    zone = lambda n: t.add('ShaderNodeAttribute', attribute_name=n).outputs['Fac']
    lips, flush, lids, shine, socket = zone('zone lips'), zone('zone flush'), zone('zone lids'), zone('zone shine'), zone('zone socket')
    col = t.add('ShaderNodeTexImage', {'Vector': uv}, image=img, interpolation='Cubic').outputs[0]
    sat, val = tone or (1.0, .86)
    # Painted eye shadow in the photograph would glow like a burn. Dark skin has none, and would turn grey.
    pale = t.ramp(t.add('ShaderNodeSeparateColor', {0: col}, mode='HSV').outputs[2], [(.45, 0.0), (.85, 1.0)])
    calm = t.math('ADD', t.math('MULTIPLY', lids, .46), t.math('MULTIPLY', socket, .28))   # In the hollow round the eye light bounces from skin to skin and deepens its colour.
    col = t.add('ShaderNodeHueSaturation', {'Color': col, 'Hue': t.math('SUBTRACT', .5, t.math('MULTIPLY', t.math('MULTIPLY', socket, pale), .012)), 'Saturation': t.math('SUBTRACT', sat, t.math('MULTIPLY', calm, pale)), 'Value': val, 'Fac': 1.0}).outputs[0]
    v = t.coords('Object')
    # Blood is not spread evenly: blotches, and small marks.
    blotch = t.ramp(t.noise(v, 22, 7, .6), [(.35, 0.0), (.7, 1.0)])
    col = t.mix(t.math('MULTIPLY', blotch, .10), col, '#a4473a', 'SOFT_LIGHT')
    warm = t.math('MULTIPLY', flush, t.math('ADD', .55, t.math('MULTIPLY', t.noise(v, 60, 5, .65), .9)))
    col = t.mix(t.math('MULTIPLY', warm, t.math('ADD', .16, t.math('MULTIPLY', pale, .26))), col, (1.0, .62, .56, 1), 'MULTIPLY')   # Takes light away and adds none: right for every skin.
    col = t.mix(t.math('MULTIPLY', lids, .5), col, (.90, .88, .88, 1), 'MULTIPLY')
    # Fine unevenness of colour, which is what makes skin look like skin and not like wax.
    fleck = t.ramp(t.noise(v, 260, 6, .75), [(.30, .80), (.70, 1.16)])
    col = t.mix(.75, col, fleck, 'MULTIPLY')
    freckle = t.ramp(t.noise(v, 420, 2, .5), [(.66, 0.0), (.74, 1.0)])
    col = t.mix(t.math('MULTIPLY', freckle, .16), col, '#6a3a22', 'MULTIPLY')
    # A few moles and spots, each at its own size.
    cell = t.add('ShaderNodeTexVoronoi', {'Vector': v, 'Scale': 34.0, 'Randomness': 1.0})
    pick = t.add('ShaderNodeSeparateColor', {0: cell.outputs['Color']})
    spot = t.math('LESS_THAN', cell.outputs['Distance'], t.math('MULTIPLY', t.math('SUBTRACT', pick.outputs[0], .80), .19))
    col = t.mix(t.math('MULTIPLY', spot, t.math('ADD', .25, t.math('MULTIPLY', pick.outputs[1], .5))), col, '#5a3424', 'MULTIPLY')
    # Under hair the scalp is darker: roots and shade.
    roots = zone('roots')
    col = t.mix(t.math('MULTIPLY', roots, .62), col, hair or '#2a1a12', 'MIX')
    # Lips: creases that run up and down, darker inside.
    crease = t.noise(t.add('ShaderNodeMapping', {'Vector': v, 'Scale': (620, 260, 150)}).outputs[0], 1, 4, .6, .5)
    col = t.mix(t.math('MULTIPLY', lips, t.ramp(crease, [(.35, .36), (.6, 0.0)])), col, '#7a3a3a', 'MULTIPLY')
    t.l.new(col, p.inputs['Base Color'])
    # Lids are thin and lie on the eye: light does not travel through them as through a cheek.
    t.l.new(t.math('SUBTRACT', .15, t.math('MULTIPLY', lids, .06)), p.inputs['Subsurface Weight'])
    p.inputs['Subsurface Radius'].default_value = (.0038, .0015, .0009)
    p.inputs['Subsurface Scale'].default_value = 1.0
    if 'Subsurface Anisotropy' in p.inputs:
        p.inputs['Subsurface Anisotropy'].default_value = .7
    # Pores are pits with smooth skin between them, larger on nose and cheeks; the net of fine lines is under half a millimetre wide.
    pit = t.ramp(t.add('ShaderNodeTexVoronoi', {'Vector': v, 'Scale': 1050.0, 'Randomness': 1.0}).outputs[0], [(.05, 0.0), (.30, 1.0)])
    size = t.math('ADD', t.ramp(t.noise(v, 70, 4), [(.35, .15), (.65, .60)]), t.math('MULTIPLY', flush, .55))
    warp = t.add('ShaderNodeVectorMath', {0: v, 1: t.add('ShaderNodeVectorMath', {0: t.noise(v, 700, 3, .6, 0, 'Color'), 'Scale': .0011}, operation='SCALE').outputs[0]}, operation='ADD').outputs[0]
    net = t.ramp(t.add('ShaderNodeTexVoronoi', {'Vector': warp, 'Scale': 2300.0}, feature='DISTANCE_TO_EDGE').outputs[0], [(.0, 0.0), (.22, 1.0)])
    grain = t.noise(v, 1500, 3, .6)
    uneven = t.noise(v, 430, 4, .62, .3)   # What is left of it all from a step away.
    h = t.math('ADD', t.math('MULTIPLY', t.math('MULTIPLY', pit, size), .60), t.math('ADD', t.math('MULTIPLY', net, .10 + .10 * age), t.math('ADD', t.math('MULTIPLY', grain, .20), t.math('MULTIPLY', uneven, .85))))
    smooth = t.math('SUBTRACT', 1.0, t.math('MULTIPLY', t.math('MAXIMUM', lips, lids), .75))
    fold = t.noise(t.add('ShaderNodeMapping', {'Vector': v, 'Scale': (60, 60, 190)}).outputs[0], 1, 5, .6, .4)
    n = t.bump(fold, .10 + .5 * age, .0012)
    n = t.bump(t.math('MULTIPLY', h, smooth), .60, .0006, n)
    n = t.bump(t.math('MULTIPLY', crease, lips), .42, .0011, n)
    t.l.new(n, p.inputs['Normal'])
    grease = t.math('ADD', t.math('MULTIPLY', t.ramp(t.noise(v, 30, 5), [(.35, 0.0), (.65, 1.0)]), .5), t.math('MULTIPLY', shine, .55))
    rough = t.math('SUBTRACT', .60 - .10 * oil, t.math('MULTIPLY', grease, .18 * oil + .12 * sweat))
    rough = t.math('ADD', rough, t.math('MULTIPLY', t.math('SUBTRACT', 1.0, pit), .10))
    t.l.new(t.math('SUBTRACT', rough, t.math('MULTIPLY', lips, .04)), p.inputs['Roughness'])
    t.l.new(t.math('SUBTRACT', .42, t.math('MULTIPLY', lips, .22)), p.inputs['Specular IOR Level'])   # The upper side of a lip mirrors the sky.
    p.inputs['IOR'].default_value = 1.4
    t.l.new(t.math('ADD', .08 + .5 * sweat, t.math('MULTIPLY', lips, .08)), p.inputs['Coat Weight'])
    p.inputs['Coat Roughness'].default_value, p.inputs['Coat IOR'].default_value = .30 - .15 * sweat, 1.45
    p.inputs['Sheen Weight'].default_value, p.inputs['Sheen Roughness'].default_value = .06, .35
    return m


def enamel(name, image):
    """Teeth and gums. image: the picture of the gums. The mesh says what is tooth, how near the biting edge, and which tooth (see _teeth)."""
    m, t, p, out = cine.material(name)
    fac = lambda n: t.add('ShaderNodeAttribute', attribute_name=n).outputs['Fac']
    tooth, edge, own, v = fac('tooth'), fac('tooth edge'), fac('tooth own'), t.coords('Object')
    # Ivory at the neck, whiter in the middle, greyer and clearer at the edge; no two teeth have quite the same colour.
    white = t.mix(t.ramp(edge, [(.05, 0.0), (.55, 1.0)]), '#d8c7a8', '#ebe3d5')
    white = t.mix(t.math('MULTIPLY', t.ramp(edge, [(.72, 0.0), (1.0, 1.0)]), .55), white, '#c3c2bd')
    white = t.mix(t.math('MULTIPLY', own, .30), white, '#e2d3b6', 'MULTIPLY')
    white = t.mix(t.math('MULTIPLY', t.ramp(t.noise(v, 420, 4, .6), [(.4, 0.0), (.7, 1.0)]), .16), white, '#e4d8c0', 'MULTIPLY')
    pic = t.add('ShaderNodeTexImage', {'Vector': t.add('ShaderNodeUVMap').outputs[0]}, image=image, interpolation='Cubic').outputs[0]
    gum = t.add('ShaderNodeHueSaturation', {'Color': pic, 'Saturation': .72, 'Value': 1.15}).outputs[0]
    t.l.new(t.mix(tooth, gum, white), p.inputs['Base Color'])
    t.l.new(t.math('ADD', .30, t.math('MULTIPLY', tooth, -.10)), p.inputs['Roughness'])
    p.inputs['IOR'].default_value = 1.5
    p.inputs['Subsurface Weight'].default_value, p.inputs['Subsurface Radius'].default_value, p.inputs['Subsurface Scale'].default_value = .30, (.0016, .0010, .0007), 1.0
    p.inputs['Coat Weight'].default_value, p.inputs['Coat Roughness'].default_value, p.inputs['Coat IOR'].default_value = .45, .06, 1.34   # Always wet.
    ridge = t.noise(t.add('ShaderNodeMapping', {'Vector': v, 'Scale': (700, 700, 110)}).outputs[0], 1, 3, .5)
    t.l.new(t.bump(ridge, .10, .0004), p.inputs['Normal'])
    return m


def wet_eye(name, image, calm=(.5, .9, .8)):
    """An eye from a photograph of an iris: clear wet front, soft white with a little blood, darker towards the lids."""
    m, t, p, out = cine.material(name)
    pic = t.add('ShaderNodeTexImage', {'Vector': t.add('ShaderNodeUVMap').outputs[0]}, image=image, interpolation='Cubic')
    # The coloured part stays as it is photographed, a little calmer; the white is never pure white.
    hsv = t.add('ShaderNodeSeparateColor', {0: pic.outputs[0]}, mode='HSV')
    white = t.math('MULTIPLY', t.ramp(hsv.outputs[1], [(.12, 1.0), (.30, 0.0)]), t.ramp(hsv.outputs[2], [(.35, 0.0), (.60, 1.0)]))
    iris = t.add('ShaderNodeHueSaturation', {'Color': pic.outputs[0], 'Hue': calm[0], 'Saturation': calm[1], 'Value': calm[2]}).outputs[0]
    col = t.mix(white, iris, t.mix(1.0, pic.outputs[0], '#7c6f69', 'MULTIPLY'))
    # Round the iris runs a dark ring, and the white grows redder and darker towards the corners.
    turn = t.add('ShaderNodeAttribute', attribute_name='gaze').outputs['Fac']
    col = t.mix(t.math('MULTIPLY', t.ramp(turn, [(.31, 0.0), (.41, 1.0), (.445, .85), (.485, 0.0)]), .72), col, '#14100e')
    col = t.mix(t.math('MULTIPLY', t.ramp(turn, [(.48, 0.0), (.95, 1.0)]), .60), col, '#7a3c34', 'MULTIPLY')
    vein = t.ramp(t.noise(t.coords('Object'), 520, 5, .7, .9), [(.56, 0.0), (.66, 1.0)])
    col = t.mix(t.math('MULTIPLY', t.math('MULTIPLY', vein, t.ramp(turn, [(.5, 0.0), (.9, 1.0)])), .30), col, '#a03a30', 'MULTIPLY')
    dull = t.math('SUBTRACT', 1.0, white)   # The coloured part lies behind the clear front, which does the shining.
    t.l.new(col, p.inputs['Base Color'])
    p.inputs['Roughness'].default_value, p.inputs['Specular IOR Level'].default_value = .30, .4
    p.inputs['Subsurface Weight'].default_value, p.inputs['Subsurface Radius'].default_value, p.inputs['Subsurface Scale'].default_value = .10, (.002, .001, .0008), 1.0
    p.inputs['Coat Weight'].default_value, p.inputs['Coat Roughness'].default_value, p.inputs['Coat IOR'].default_value = 1.0, .015, 1.38
    t.l.new(white, p.inputs['Coat Weight'])
    t.l.new(t.math('ADD', .30, t.math('MULTIPLY', dull, .5)), p.inputs['Roughness'])
    t.l.new(t.math('MULTIPLY', white, .4), p.inputs['Specular IOR Level'])
    # The front of the eye is a clear shell: it only shows reflections.
    geo = t.add('ShaderNodeNewGeometry')
    cos = t.math('ABSOLUTE', t.add('ShaderNodeVectorMath', {0: geo.outputs['Incoming'], 1: geo.outputs['Normal']}, operation='DOT_PRODUCT').outputs['Value'])
    fres = t.math('ADD', .028, t.math('MULTIPLY', .97, t.math('POWER', t.math('SUBTRACT', 1.0, cos), 5.0)))
    clear = t.add('ShaderNodeMixShader', {0: fres, 1: t.add('ShaderNodeBsdfTransparent').outputs[0], 2: t.add('ShaderNodeBsdfGlossy', {'Roughness': .01}).outputs[0]})
    solid = t.math('GREATER_THAN', pic.outputs['Alpha'], .5)
    t.l.new(t.add('ShaderNodeMixShader', {0: solid, 1: clear.outputs[0], 2: p.outputs[0]}).outputs[0], out.inputs['Surface'])
    return m


def photo_cloth(o, tint=None):
    """Clothes that come with photographs: the picture stays, and the surface gets weave, soft edges and folds. tint: a colour to
    dye them with, or (hue 0-1 with .5 unchanged, saturation, brightness)."""
    for k, old in enumerate(o.data.materials):
        if not old or not old.node_tree:
            continue
        pics = [n for n in old.node_tree.nodes if n.type == 'TEX_IMAGE' and n.image]
        find = lambda *w: next((n.image for n in pics if any(x in n.image.name.lower() or x in (n.label + n.name).lower() for x in w)), None)
        normal = find('normal', '_nrm', '_nor', '-norm', 'bump')
        flat = None
        if normal is not None:   # A true normal map is mostly blue; a grey picture says heights instead.
            q = np.empty(normal.size[0] * normal.size[1] * normal.channels, np.float32)
            normal.pixels.foreach_get(q)
            q = q.reshape(-1, normal.channels)[::97]
            if q.shape[1] < 3 or float((q[:, 2] - q[:, 0]).mean()) < .15:
                flat = normal
        colour = next((n.image for n in pics if n.image is not normal and not any(x in n.image.name.lower() for x in ('spec', 'rough', 'normal', 'bump', '_ao', 'alpha'))), None)
        if colour is None:
            continue
        see_through = any(l.from_socket.name == 'Alpha' for l in old.node_tree.links)
        m, t, p, out = cine.material(old.name)
        uv = t.add('ShaderNodeUVMap').outputs[0]
        pic = t.add('ShaderNodeTexImage', {'Vector': uv}, image=colour, interpolation='Cubic')
        col = pic.outputs[0]
        if isinstance(tint, tuple):
            col = t.add('ShaderNodeHueSaturation', {'Color': col, 'Hue': tint[0], 'Saturation': tint[1], 'Value': tint[2]}).outputs[0]
        elif tint:   # Dyed: the cloth takes this colour, and its picture gives only the light and dark threads.
            w_, h_ = colour.size
            px = np.empty(w_ * h_ * colour.channels, np.float32)
            colour.pixels.foreach_get(px)
            px = px.reshape(h_, w_, -1)[::8, ::8]
            on = px[..., 3] > .5 if colour.channels > 3 else np.ones(px.shape[:2], bool)
            uv_ = np.empty(len(o.data.loops) * 2)
            o.data.uv_layers.active.data.foreach_get('uv', uv_)
            uv_ = (uv_.reshape(-1, 2) % 1 * (px.shape[1] - 1, px.shape[0] - 1)).astype(int)
            lum = px[..., :3] @ (.2126, .7152, .0722)
            used = lum[uv_[:, 1], uv_[:, 0]][on[uv_[:, 1], uv_[:, 0]]]
            used = np.where(used < .04045, used / 12.92, ((used + .055) / 1.055) ** 2.4)
            level = t.math('DIVIDE', t.add('ShaderNodeRGBToBW', {0: col}).outputs[0], max(.004, float(np.median(used))))
            level = t.math('MINIMUM', t.math('ADD', .35, t.math('MULTIPLY', level, .65)), 1.7)
            col = t.mix(1.0, tint, level, 'MULTIPLY')
        v = t.coords('Object')
        if leather_ := any(w in (o.name + old.name).lower() for w in ('shoe', 'boot', 'flats', 'bootie')):
            see_through = False
        leather = leather_ or any(w in (o.name + old.name).lower() for w in ('shoe', 'boot', 'leather', 'belt', 'flats', 'bootie'))
        worn = t.ramp(t.noise(v, 7, 7, .6), [(.35, .86), (.65, 1.06)])
        t.l.new(t.mix(1.0, col, worn, 'MULTIPLY'), p.inputs['Base Color'])
        p.inputs['Roughness'].default_value = .42 if leather else .88
        p.inputs['Specular IOR Level'].default_value = .45 if leather else .16
        p.inputs['Sheen Weight'].default_value, p.inputs['Sheen Roughness'].default_value = 0 if leather else .22, .5
        n = None
        if normal is not None:
            normal.colorspace_settings.name = 'Non-Color'
            relief = t.add('ShaderNodeTexImage', {'Vector': uv}, image=normal).outputs[0]
            n = t.bump(relief, .35, .0015) if flat else t.add('ShaderNodeNormalMap', {'Color': relief, 'Strength': 1.0}).outputs[0]
        # The picture's own light and dark threads stand up a little; under them runs the weave.
        grey = t.add('ShaderNodeRGBToBW', {0: pic.outputs[0]}).outputs[0]
        n = t.bump(grey, .30 if not leather else .12, .0012, n)
        if not leather:
            a = t.add('ShaderNodeTexWave', {'Vector': v, 'Scale': 210.0, 'Distortion': .7}, bands_direction='X').outputs[1]
            b = t.add('ShaderNodeTexWave', {'Vector': v, 'Scale': 210.0, 'Distortion': .7}, bands_direction='Z').outputs[1]
            n = t.bump(t.math('MAXIMUM', a, b), .22, .0004, n)
        t.l.new(n, p.inputs['Normal'])
        if see_through:
            t.l.new(pic.outputs['Alpha'], p.inputs['Alpha'])
        o.data.materials[k] = m


def brows(card, colour, name, count=1500, seed=3):
    """Eyebrows as hairs, grown where a painted pair of brows is dark, lying outwards along it."""
    import hair
    rng = np.random.default_rng(seed)
    me = card.data
    me.calc_loop_triangles()
    w = card.matrix_world
    co = np.array([w @ v.co for v in me.vertices])
    uvl = np.empty(len(me.loops) * 2)
    me.uv_layers.active.data.foreach_get('uv', uvl)
    uvl = uvl.reshape(-1, 2)
    tri = np.array([t.vertices[:] for t in me.loop_triangles])
    lop = np.array([t.loops[:] for t in me.loop_triangles])
    img = next(n.image for m in me.materials for n in m.node_tree.nodes if n.type == 'TEX_IMAGE' and n.image and n.image.channels == 4)
    W, H = img.size
    px = np.empty(W * H * 4, np.float32)
    img.pixels.foreach_get(px)
    alpha = px.reshape(H, W, 4)[..., 3]
    a, b, c = co[tri[:, 0]], co[tri[:, 1]], co[tri[:, 2]]
    nrm = np.cross(b - a, c - a)
    size = np.linalg.norm(nrm, axis=1)
    want = count * 40
    i = rng.choice(len(tri), want, p=size / size.sum())
    u, v = rng.random(want), rng.random(want)
    f = u + v > 1
    u, v = np.where(f, 1 - u, u)[:, None], np.where(f, 1 - v, v)[:, None]
    P = a[i] * (1 - u - v) + b[i] * u + c[i] * v
    T = uvl[lop[i, 0]] * (1 - u - v) + uvl[lop[i, 1]] * u + uvl[lop[i, 2]] * v
    dark = alpha[np.clip((T[:, 1] % 1 * H).astype(int), 0, H - 1), np.clip((T[:, 0] % 1 * W).astype(int), 0, W - 1)]
    ok = np.flatnonzero(rng.random(want) < np.clip(dark, 0, 1) ** 1.5)[:count]
    P, N = P[ok], nrm[i[ok]] / size[i[ok]][:, None]
    N = np.where((N[:, 1] > 0)[:, None], -N, N)
    s = np.sign(P[:, 0])
    out_ = np.abs(P[:, 0])
    f = np.clip((out_ - out_.min()) / (out_.max() - out_.min()), 0, 1)
    lift = np.interp(f, (0, .25, .6, 1), (1.5, .75, .15, -.35)) + rng.normal(0, .16, len(P))
    D = np.c_[s * np.interp(f, (0, .3), (.45, 1)), np.zeros(len(P)), lift]
    D -= N * (D * N).sum(1)[:, None]
    D /= np.linalg.norm(D, axis=1)[:, None]
    L = rng.uniform(.0055, .0095, len(P)) * np.interp(f, (0, .3, 1), (.85, 1.05, .7))
    M = 6
    x = np.linspace(0, 1, M)
    Q = P[:, None] - N[:, None] * .0006 + D[:, None] * (L[:, None] * x[None])[..., None] + N[:, None] * (np.sin(x * math.pi * .62)[None] * L[:, None] * .17)[..., None]
    Q[..., 2] -= (x ** 2)[None] * L[:, None] * .12
    # A mesh of thin strips moves with the face; a curve object could not.
    side = np.cross(D, N)
    wide = (.000048 * np.interp(x, (0, .5, 1), (1, .8, .08)))[None, :, None]
    V = np.stack([Q - side[:, None] * wide, Q + side[:, None] * wide], 2).reshape(-1, 3)
    k = np.arange(len(P))[:, None] * M * 2 + np.arange(M - 1)[None] * 2
    F = np.stack([k, k + 1, k + 3, k + 2], -1).reshape(-1, 4)
    m, t, p, _ = cine.material(f'{name} brows')
    dark_, _red = hair.COLOURS.get(colour, (.8, .4))
    p.inputs['Base Color'].default_value = cine.rgb({'grey': '#6a625a', 'white': '#a89e92', 'blonde': '#7a5a34', 'light blonde': '#96784c', 'red': '#6a3418', 'auburn': '#3a1c10', 'light brown': '#3e2818'}.get(colour, '#1c120c'))
    p.inputs['Roughness'].default_value, p.inputs['Alpha'].default_value = .45, .92
    o = cine.mesh_object(f'{name} brows', [tuple(q) for q in V], [tuple(int(j) for j in q) for q in F], m)
    # Follow the card: its bones and its expressions.
    tree = KDTree(len(co))
    for j, q in enumerate(co):
        tree.insert(q, j)
    tree.balance()
    near = [tree.find(P[j])[1] for j in range(len(P))]
    names = [g.name for g in card.vertex_groups]
    for g in names:
        o.vertex_groups.new(name=g)
    for j, q in enumerate(near):
        ids = list(range(j * M * 2, (j + 1) * M * 2))
        for g in me.vertices[q].groups:
            o.vertex_groups[g.group].add(ids, g.weight, 'REPLACE')
    if me.shape_keys:
        o.shape_key_add(name='Basis')
        base = np.array([w @ d.co for d in me.shape_keys.reference_key.data])
        for key in me.shape_keys.key_blocks[1:]:
            move = np.array([w @ d.co for d in key.data])[near] - base[near]
            q = o.shape_key_add(name=key.name)
            q.data.foreach_set('co', (V.reshape(len(P), -1, 3) + move[:, None]).reshape(-1))
            q.value = 0
    o.parent = card.parent
    arm = next((m_ for m_ in card.modifiers if m_.type == 'ARMATURE'), None)
    if arm:
        o.modifiers.new('bones', 'ARMATURE').object = arm.object
    return o


def _bands(bm, w, h, bands):
    """Ribbed collar, cuffs and hem, grown from the open edges: [(which(point), direction, length, narrowing), ...]."""
    made, inv = [], w.inverted()
    left = {e for e in bm.edges if e.is_boundary}
    while left:
        loop, todo = set(), [left.pop()]
        while todo:
            e = todo.pop()
            loop.add(e)
            for v in e.verts:
                for q in v.link_edges:
                    if q in left:
                        left.discard(q)
                        todo.append(q)
        pts = [(w @ v.co) / h for e in loop for v in e.verts]
        mid = sum(pts, Vector()) / len(pts)
        band = next((b for b in bands if b[0](mid)), None)
        if band is None or len(loop) < 8:
            continue
        _, along, length, narrow = band
        edges = list(loop)
        for k, (step, squeeze, swell) in enumerate(((.12, 1.0, .0022), (.38, narrow, .0026), (.38, narrow, .0022), (.12, narrow, -.001))):
            out = bmesh.ops.extrude_edge_only(bm, edges=edges)['geom']
            verts = [g for g in out if isinstance(g, bmesh.types.BMVert)]
            edges = [g for g in out if isinstance(g, bmesh.types.BMEdge) and g.is_boundary]
            made += [g for g in out if isinstance(g, bmesh.types.BMFace)]
            mid = sum(((w @ v.co) for v in verts), Vector()) / len(verts)
            pull = 1 + (squeeze - 1) / 2
            for v in verts:
                q = w @ v.co
                side = q - mid
                side -= along * side.dot(along)
                v.co = inv @ (mid + along * (q - mid).dot(along) + side * pull + side.normalized() * swell + along * length * step)
    return made


def _garment(name, body, h, keep, out, mat, smooth, parent, thick=.004, loose=None, folds=.006, seed=1, cuts=(), bands=(), rib=None):
    """Clothes cut from the body itself: the chosen part, eased away from the skin, smoothed, creased and given thickness."""
    o = body.copy()
    o.data = body.data.copy()
    o.name = name
    cine.link(o, parent)
    o.matrix_world = body.matrix_world.copy()
    for m in list(o.modifiers):
        if m.type != 'ARMATURE':
            o.modifiers.remove(m)
    bm = bmesh.new()
    bm.from_mesh(o.data)
    w = o.matrix_world
    bm.normal_update()
    at = {v.index: (w @ v.co) / h for v in bm.verts}
    drop = [f for f in bm.faces if not all(keep(at[v.index]) for v in f.verts)]
    for v in bm.verts:
        v.co += v.normal * out / w.to_scale().x
    if cuts:  # Straight hems: cut along planes instead of along the sculpt's own lines.
        bmesh.ops.delete(bm, geom=drop, context='FACES')
        drop = []
        for point, normal, where in cuts:
            faces = [f for f in bm.faces if where((w @ f.calc_center_median()) / h)]
            geom = list({e for f in faces for e in f.edges} | {v for f in faces for v in f.verts}) + faces
            inv = w.inverted()
            bmesh.ops.bisect_plane(bm, geom=geom, plane_co=inv @ (Vector(point) * h), plane_no=(inv.to_3x3() @ Vector(normal)).normalized(), clear_outer=False, clear_inner=False)
            out_ = [f for f in bm.faces if where((w @ f.calc_center_median()) / h) and ((w @ f.calc_center_median()) / h - Vector(point)).dot(Vector(normal)) > 0]
            bmesh.ops.delete(bm, geom=out_, context='FACES')
    # Forget muscles, keep the figure: smooth the inside of the piece only.
    if drop:
        bmesh.ops.delete(bm, geom=drop, context='FACES')
    bmesh.ops.subdivide_edges(bm, edges=bm.edges, cuts=1, use_grid_fill=True, smooth=.2)
    inner = [v for v in bm.verts if not v.is_boundary]
    for _ in range(smooth):
        bmesh.ops.smooth_vert(bm, verts=inner, factor=.5, use_axis_x=True, use_axis_y=True, use_axis_z=True)
    bm.normal_update()
    off = Vector((seed * 7.1, 0, 0))
    k = w.to_scale().x
    for v in bm.verts:
        q = (w @ v.co) / h
        ease = loose(q) * h if loose else 0
        if folds:
            # Folds slant across the body and gather where it bends: elbows, waist, crotch, knees and ankles.
            a = noise.noise(Vector((q.x * 13 + q.z * 9, q.y * 11, q.z * 24 - q.x * 14)) + off)
            b = noise.noise(Vector((q.x * 30 - q.z * 22, q.y * 24, q.z * 52 + q.x * 20)) + off)
            gather = max(math.exp(-((q.z - c) / d) ** 2) for c, d in ((.60, .04), (.505, .035), (.29, .04), (.075, .035)))
            ease += (max(0, a) ** 1.5 * 1.6 + max(0, b) * .5 * gather) * (.35 + .9 * gather) * folds * h / 1.75
        v.co += v.normal * ease / k
    ribs = _bands(bm, w, h, bands)
    for f in ribs:
        f.material_index = 1
    # New points move with the skin they grew from.
    layer = bm.verts.layers.deform.verify()
    for f in ribs:
        full = [v for v in f.verts if len(v[layer])]
        for v in f.verts:
            if not len(v[layer]) and full:
                for g, x in full[0][layer].items():
                    v[layer][g] = x
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(o.data)
    bm.free()
    o.data.materials.clear()
    o.data.materials.append(mat)
    o.data.materials.append(rib or mat)
    for poly in o.data.polygons:
        poly.use_smooth = True
    library.unwrap(o)
    m = o.modifiers.new('thick', 'SOLIDIFY')
    m.thickness, m.offset = thick / k, 1
    m = o.modifiers.new('round', 'SUBSURF')
    m.levels, m.render_levels = 1, 1
    return o


def _hang(o, h, pinned, collider, weight=.3, stiff=8.0, loose=.035):
    """Let cloth fall, swing and fold by simulation. pinned(point): 0-1, how firmly a place is held, such as at the shoulders."""
    g = o.vertex_groups.new(name='held')
    w = o.matrix_world
    for v in o.data.vertices:
        x = pinned((w @ v.co) / h)
        if x > 0:
            g.add([v.index], x, 'REPLACE')
    m = o.modifiers.new('cloth', 'CLOTH')
    c = m.settings
    c.quality, c.mass, c.air_damping = 7, weight, 1.2
    c.tension_stiffness = c.compression_stiffness = 18
    c.shear_stiffness, c.bending_stiffness = 6, stiff * .04
    c.tension_damping = c.compression_damping = c.shear_damping = 8
    c.bending_damping = .8
    c.vertex_group_mass, c.pin_stiffness = 'held', 1.0
    c.shrink_min = -loose  # More cloth than body: this is what makes folds.
    m.collision_settings.distance_min, m.collision_settings.collision_quality = .004, 3
    m.collision_settings.use_self_collision = False
    m.point_cache.frame_start = bpy.context.scene.frame_start - 22
    m.point_cache.frame_end = bpy.context.scene.frame_end + 1
    names = [q.name for q in o.modifiers]
    o.modifiers.move(names.index('cloth'), names.index('thick'))
    return m


def _armless(shape):
    """Cloth does not meet the arms: caught between an arm and the body it is pushed both ways and bursts. Sleeves follow the arm anyway."""
    arm = {g.index for g in shape.vertex_groups if g.name.startswith(('upperarm', 'lowerarm', 'wrist', 'metacarpal', 'finger'))}
    keep = shape.vertex_groups.new(name='no arms')
    keep.add([v.index for v in shape.data.vertices if sum(g.weight for g in v.groups if g.group in arm) < .5], 1, 'REPLACE')
    m = shape.modifiers.new('no arms', 'MASK')
    m.vertex_group = keep.name
    shape.modifiers.move(len(shape.modifiers) - 1, 0)


def _pieces(n, e):
    """Which points hang together, as one number for every piece."""
    label = np.arange(n)
    while True:
        least = label.copy()
        np.minimum.at(least, e[:, 0], label[e[:, 1]])
        np.minimum.at(least, e[:, 1], label[e[:, 0]])
        if (least == label).all():
            return label
        label = least


def _stand(rig, got, shape):
    """Notes where the soles are, shoes included, and lifts the person so that they stand on the ground and not in it."""
    B = rig.data.bones
    if 'foot.L' not in B or 'toe3-1.L' not in B:
        return
    low = [o for o in got if o.type == 'MESH' and ' wear ' in o.name and o.get('solid')]
    into, sets = rig.matrix_world.inverted(), []
    for o in low + ([shape] if shape else []):
        q = np.array([into @ o.matrix_world @ v.co for v in o.data.vertices])
        if q[:, 2].min() < .06:
            sets.append(q)
            break
    if not sets:
        return
    q, out = sets[0], []
    for s in 'LR':
        ball = B[f'toe3-1.{s}'].head_local
        m = q[(np.sign(q[:, 0]) == np.sign(ball.x)) & (q[:, 2] < q[:, 2].min() + .10)]
        back, front = np.percentile(m[:, 1], 97), np.percentile(m[:, 1], 3)   # They face -y.
        for y in (back, ball.y, front):
            near = m[abs(m[:, 1] - y) < .018]
            out.append((float(near[:, 0].mean()), float(y), float(near[:, 2].min())))
    up = -min(p[2] for p in out)
    rig.location.z += up
    rig['soles'] = [up] + [v for p in out for v in p]


def _tailor(o, tree, rig, fine=True):
    """Ready-made clothes copy the body like a second skin. Real ones bridge its hollows, hang from what stands out, and have room:
    trousers fall straight from the knee. Then the mesh gets fine enough to fold. tree: the resting body."""
    from mathutils.bvhtree import BVHTree
    me, w = o.data, o.matrix_world.copy()
    n = len(me.vertices)
    co = np.array([w @ v.co for v in me.vertices])
    e = np.empty(len(me.edges) * 2, int)
    me.edges.foreach_get('vertices', e)
    e = e.reshape(-1, 2)
    if o.get('layers'):   # What lies hidden under another layer is cut away, or it would come through when they move.
        label = _pieces(n, e)
        ids, size = np.unique(label, return_counts=True)
        gone, normal = set(), np.array([p.normal for p in me.polygons]) @ np.array(w.to_3x3().inverted_safe())
        faces = [tuple(p.vertices) for p in me.polygons]
        own = np.array([label[f[0]] for f in faces])
        trees = {i: BVHTree.FromPolygons([tuple(c) for c in co], [f for f, j in zip(faces, own) if j == i]) for i in ids[size > 150]}
        under = np.zeros(n, bool)
        for k, f in enumerate(faces):
            c, d = co[list(f)].mean(0), Vector(normal[k]).normalized()
            if any(i != own[k] and t.ray_cast(Vector(c) + d * .0005, d, .045)[0] is not None for i, t in trees.items()):
                under[list(f)] = True
        open_ = ~under
        for _ in range(max(2, round(.10 / float(np.median(np.linalg.norm(co[e[:, 0]] - co[e[:, 1]], axis=1)))))):   # A hand's breadth from the edge of the upper layer everything stays.
            grow = open_.copy()
            np.logical_or.at(grow, e[:, 0], open_[e[:, 1]])
            np.logical_or.at(grow, e[:, 1], open_[e[:, 0]])
            open_ = grow
        gone = set(np.flatnonzero(~open_))
        inward = np.zeros((n, 3))   # What stays under the edge lies closer to the body.
        for k, f in enumerate(faces):
            inward[list(f)] -= normal[k]
        inward /= np.linalg.norm(inward, axis=1, keepdims=True) + 1e-9
        push = under.astype(float)
        for _ in range(2):
            m = np.zeros(n)
            np.add.at(m, e[:, 0], push[e[:, 1]])
            np.add.at(m, e[:, 1], push[e[:, 0]])
            push = np.minimum(push, m / np.bincount(e.reshape(-1), minlength=n).clip(1))
        back = np.array(w.inverted())
        me.vertices.foreach_set('co', ((co + inward * (.017 * push)[:, None]) @ back[:3, :3].T + back[:3, 3]).astype(np.float32).reshape(-1))
        if gone:
            bm = bmesh.new()
            bm.from_mesh(me)
            bm.verts.ensure_lookup_table()
            bmesh.ops.delete(bm, geom=[bm.verts[i] for i in gone], context='VERTS')
            bm.to_mesh(me)
            bm.free()
    elif o.get('open'):   # Dresses: caps and straps lie on the shoulder and do not stand off it.
        joints = [np.array(rig.matrix_world @ rig.data.bones[f'upperarm01.{q}'].head_local) for q in 'LR' if f'upperarm01.{q}' in rig.data.bones]
        new = co.copy()
        for i, c in enumerate(co):
            close = max((np.clip((.17 - np.linalg.norm(c - j)) / .07, 0, 1) for j in joints), default=0)
            hit = tree.find_nearest(Vector(c), .2) if close else (None,)
            if hit[0] is not None:
                gap = (Vector(c) - hit[0]).dot(hit[1])
                if gap > .012:
                    new[i] = c - np.array(hit[1]) * (gap - .012) * close * .85
        for _ in range(3):   # Without dents.
            m, deg = np.zeros_like(new), np.bincount(e.reshape(-1), minlength=n).clip(1)[:, None]
            np.add.at(m, e[:, 0], new[e[:, 1]])
            np.add.at(m, e[:, 1], new[e[:, 0]])
            moved = np.clip(np.linalg.norm(new - co, axis=1) / .01, 0, 1)[:, None]
            new += (m / deg - new) * .5 * moved
        back = np.array(w.inverted())
        me.vertices.foreach_set('co', (new @ back[:3, :3].T + back[:3, 3]).astype(np.float32).reshape(-1))
    else:
        near = [tree.find_nearest(Vector(c), .4) for c in co]
        out_ = np.array([tuple(q[1]) if q[0] is not None else (0, 0, 0) for q in near])
        used = np.zeros(len(me.edges), int)
        at = {tuple(sorted(k)): i for i, k in enumerate(map(tuple, e))}
        for f in me.polygons:
            for k in f.edge_keys:
                used[at[tuple(sorted(k))]] += 1
        rim = np.zeros(n, bool)
        rim[e[used == 1].reshape(-1)] = True
        far = np.where(rim, 0.0, 9.0)   # Steps from the nearest hem.
        for _ in range(8):
            low = far.copy()
            np.minimum.at(low, e[:, 0], far[e[:, 1]] + 1)
            np.minimum.at(low, e[:, 1], far[e[:, 0]] + 1)
            far = low
        free = np.clip(far / 4, 0, 1)
        legs = {}
        for s_ in 'LR':
            q = [rig.data.bones.get(f'{b}.{s_}') for b in ('upperleg01', 'lowerleg01', 'foot')]
            if all(q):
                legs[s_] = [np.array(rig.matrix_world @ b.head_local) for b in q]
        trousers = legs and co[:, 2].min() < legs['L'][2][2] + .10 and co[:, 2].max() < legs['L'][0][2] + .25
        if not trousers and 'neck01' in rig.data.bones:   # A collar keeps the shape it was sewn in.
            neck = np.array(rig.matrix_world @ rig.data.bones['neck01'].head_local)
            free *= np.clip((np.linalg.norm(co - neck, axis=1) - .11) / .07, 0, 1)
        deg = np.bincount(e.reshape(-1), minlength=n).clip(1)[:, None]

        def mean(x):
            m = np.zeros_like(x)
            np.add.at(m, e[:, 0], x[e[:, 1]])
            np.add.at(m, e[:, 1], x[e[:, 0]])
            return m / deg
        new = co.copy()
        for k in range(60):
            d = mean(new) - new
            up = (d * out_).sum(1)
            new += out_ * (np.maximum(up, up * .25 if k < 6 else 0) * free * .8)[:, None]   # Hollows fill, and what stands out stays.
        room = .007 if trousers else .012 if 'sweater' in o.name else .007
        new += out_ * (room * free)[:, None]
        if trousers:
            tall = legs['L'][0][2] / .92
            for s_, (hip, knee, ankle) in legs.items():
                mine = (np.sign(co[:, 0]) == np.sign(knee[0])) & (co[:, 2] < knee[2] + .20 * tall)
                z = new[mine, 2]
                f = np.clip((z - ankle[2]) / (knee[2] - ankle[2]), -.3, 2)
                axis = np.where(f[:, None] < 1, ankle + (knee - ankle) * f[:, None], knee + (hip - knee) * ((z - knee[2]) / (hip[2] - knee[2]))[:, None])[:, :2]
                ray = new[mine, :2] - axis
                rad = np.linalg.norm(ray, axis=1)
                want = np.interp(z, [ankle[2], knee[2], knee[2] + .20 * tall], [.074 * tall, .080 * tall, 0])
                order = np.argsort(z)
                k = np.ones(max(5, len(z) // 24))
                level = np.empty(len(z))
                level[order] = np.convolve(rad[order], k, 'same') / np.convolve(np.ones(len(z)), k, 'same')   # The mean width at this height.
                new[mine, :2] = axis + ray * np.clip(want / level, 1, 1.6)[:, None]
        back = np.array(w.inverted())
        me.vertices.foreach_set('co', (new @ back[:3, :3].T + back[:3, 3]).astype(np.float32).reshape(-1))
    me.update()
    if fine and len(me.edges) and len(me.vertices) < 5000:
        L = np.array([(w.to_3x3() @ (me.vertices[a].co - me.vertices[b].co)).length for a, b in (q.vertices for q in me.edges)])
        if np.median(L) > .0175:   # Folds need points a finger's breadth apart.
            bm = bmesh.new()
            bm.from_mesh(me)
            bmesh.ops.subdivide_edges(bm, edges=bm.edges[:], cuts=1, use_grid_fill=True, smooth=.35)
            bm.to_mesh(me)
            bm.free()
            me.update()
    for f in me.polygons:
        f.use_smooth = True


def _drape(o, weight=.35, loose=.055, over=False, neck=None):
    """Ready-made clothes as real cloth: held at the edges that sit tight, elsewhere only led by the body, so they fold and swing."""
    me = o.data
    used = {}
    for p in me.polygons:
        for k in p.edge_keys:
            used[k] = used.get(k, 0) + 1
    rim = {i for k, c in used.items() if c == 1 for i in k}
    zs = [(o.matrix_world @ v.co).z for v in me.vertices]
    top, low = max(zs), min(zs)
    g = o.vertex_groups.new(name='held')
    trousers = low < .45 and top < 1.2 * .95
    suit = bool(o.get('layers'))   # Several layers in one: they must keep together.
    for v, z in zip(me.vertices, zs):
        far = (top - z) / (top - low)
        x = max(0, 1 - far / (.16 if trousers else .10)) if (trousers or far < .3) else 0
        out_ = abs((o.matrix_world @ v.co).x)
        if v.index in rim and not trousers and (out_ > .3 or (far < .32 and out_ < .26)):
            x = 1.0   # Cuffs, collars and armholes.
        sleeve = 0 if trousers else (.80 if suit else .42) * min(1, max(0, out_ - .17) / .08)   # Sleeves are led by the arm, and free enough to crease.
        collar = min(1, max(0, (.165 - (o.matrix_world @ v.co - neck).length) / .04)) if neck else 0   # Collars are stiff.
        g.add([v.index], max(.45 if suit else .03, sleeve, min(1, x), collar), 'REPLACE')
    m = o.modifiers.new('cloth', 'CLOTH')
    c = m.settings
    swing = bool(o.get('open'))   # Skirts are heavy cloth that the air slows, so they do not fly.
    c.quality, c.mass, c.air_damping = 14, weight * (1.6 if swing else 1), .7 if swing else .12
    c.tension_stiffness = c.compression_stiffness = 22
    knit = any(q in o.name for q in ('sweater', 'jumper', 'cardigan'))
    c.shear_stiffness, c.bending_stiffness = 8, 1.6 if knit else .35 if swing or suit else .16   # Wool folds softly and wide, thin cloth sharply.
    c.tension_damping = c.compression_damping = c.shear_damping = 9
    c.bending_damping = .7
    c.vertex_group_mass, c.pin_stiffness = 'held', 1.0
    c.shrink_min = -loose if not suit else -.01
    # Over a waistband the cloth keeps a finger's breadth from the body.
    m.collision_settings.distance_min, m.collision_settings.collision_quality = .012 if over else .003, 4
    m.collision_settings.use_self_collision = False
    s = bpy.context.scene
    m.point_cache.frame_start, m.point_cache.frame_end = s.frame_start - 22, s.frame_end + 1
    return m


def settle(last=None):
    """Work out the cloth from before the first frame up to `last`. kit.py does this before it renders."""
    s = bpy.context.scene
    cloth = [(o, m) for o in s.objects for m in o.modifiers if m.type == 'CLOTH']
    if _LONG:
        import hair as hairs
        off = [m for o in s.objects if o.type == 'MESH' for m in o.modifiers if m.type in ('CLOTH', 'SUBSURF', 'SOLIDIFY') and m.show_viewport]
        for m in off:
            m.show_viewport = False
        for o, rig, shape in _LONG:
            hairs.sway(o, rig, shape, s.frame_start - 14, (last or s.frame_end) + 1)
        for m in off:
            m.show_viewport = True
        _LONG.clear()
    if not cloth:
        return 0
    now = s.frame_current
    for _, m in cloth:
        m.point_cache.frame_end = (last or s.frame_end) + 1
    bpy.ops.ptcache.free_bake_all()
    bpy.ops.ptcache.bake_all(bake=True)
    s.frame_set(now)
    return len(cloth)


def _shoe(rig, side, J, h, mat, sole):
    """A plain laced shoe around one foot."""
    g = 1 if side == 'L' else -1
    ankle, toe = Vector((J['ankle'][0] * g, J['ankle'][1], 0)) * h, Vector((J['toe'][0] * g, J['toe'][1], 0)) * h
    along = (toe - ankle).normalized()
    side_ = Vector((-along.y, along.x, 0))
    L = h * .158
    heel = ankle - along * h * .038
    rows = [(0.0, .026, .058), (.10, .033, .070), (.26, .035, .072), (.42, .036, .056), (.58, .041, .042), (.74, .044, .034), (.88, .038, .030), (.98, .022, .022)]
    out = []
    for name, m, low, grow in (('shoe', mat, .010, 1.0), ('sole', sole, 0.0, 1.08)):
        v, f = [], []
        n = 14
        for q, w, top in rows:
            c = heel + along * L * q
            hi = top * h if name == 'shoe' else .013 * h
            for k in range(n):
                a = math.tau * k / n
                x, z = math.cos(a), math.sin(a)
                x, z = math.copysign(abs(x) ** .7, x), math.copysign(abs(z) ** .75, z)
                v.append(tuple(c + side_ * x * w * h * grow * (1 - .22 * max(0, z) if name == 'shoe' else 1) + Vector((0, 0, low * h + (z * .5 + .5) * (hi - low * h)))))
        for i in range(len(rows) - 1):
            f += [(i * n + k, i * n + (k + 1) % n, (i + 1) * n + (k + 1) % n, (i + 1) * n + k) for k in range(n)]
        f += [tuple(range(n))[::-1], tuple((len(rows) - 1) * n + k for k in range(n))]
        o = cine.mesh_object(name, v, f, m, smooth=True, parent=rig)
        o.vertex_groups.new(name=f'foot.{side}').add(list(range(len(v))), 1, 'REPLACE')
        o.modifiers.new('bones', 'ARMATURE').object = rig
        q = o.modifiers.new('round', 'SUBSURF')
        q.levels = q.render_levels = 2
        out.append(o)
    return out


def _hair(body, h, colour, length, seed, rig, parting=.35):
    """Strands grown from the scalp: they leave the skin, turn the way the hair is combed, and fall with their own weight
    around the head, neck and shoulders."""
    rng = np.random.default_rng(seed)
    dg = bpy.context.evaluated_depsgraph_get()
    ev = body.evaluated_get(dg)
    me = ev.to_mesh()
    w = np.array(body.matrix_world)
    co = np.empty(len(me.vertices) * 3)
    me.vertices.foreach_get('co', co)
    co = (np.c_[co.reshape(-1, 3), np.ones(len(co) // 3)] @ w.T)[:, :3]
    me.calc_loop_triangles()
    tri = np.empty(len(me.loop_triangles) * 3, int)
    me.loop_triangles.foreach_get('vertices', tri)
    tri = tri.reshape(-1, 3)
    ev.to_mesh_clear()
    mid = co[tri].mean(1) / h
    x, y, z = np.abs(mid[:, 0]), mid[:, 1], mid[:, 2]
    # The hairline: across the forehead, back over the temples, in front of the ears, down to the neck.
    line = np.where(y < -.066, .962 + .010 * np.cos(np.clip(x / .035, 0, 1) * math.pi), 0)
    line = np.where((y >= -.066) & (y < -.040), .945 - (y + .066) * .8, line)
    line = np.where(y >= -.040, np.interp(y, (-.040, -.026, -.022, .0, .02), (.924, .915, .902, .868, .862)), line)
    on = np.flatnonzero((z > line) & (z < 1.02) & (x < .07))
    a, b, c = (co[tri[on, k]] for k in range(3))
    nrm = np.cross(b - a, c - a)
    size = np.linalg.norm(nrm, axis=1)
    count = 34000 if length < .08 else 46000
    pick = rng.choice(len(on), count, p=size / size.sum())
    u, v = rng.random(count), rng.random(count)
    flip = u + v > 1
    u, v = np.where(flip, 1 - u, u)[:, None], np.where(flip, 1 - v, v)[:, None]
    root = a[pick] + (b - a)[pick] * u + (c - a)[pick] * v
    n = nrm[pick] / size[pick][:, None]
    centre = np.array([0, -.034, .930]) * h
    crown = np.array([.010, .012, .995]) * h
    # Combed: away from the crown, and to both sides of a parting in front.
    flow = root - crown
    flow[:, 0] += (root[:, 0] - parting * .05 * h) * 1.6
    flow[:, 1] += .018 * h  # Over the crown it goes back, so no spot is left bare.
    flow -= n * (flow * n).sum(1)[:, None]
    flow /= np.linalg.norm(flow, axis=1)[:, None] + 1e-9
    # Locks: strands near each other share a wave, so hair falls in groups.
    cell = np.floor(root / (.011 * h)).astype(int)
    key = (cell * [73856093, 19349663, 83492791]).sum(1) % 9973
    lock = np.random.default_rng(seed + 1).normal(0, 1, (9973, 6))[key]
    steps = 7 if length < .08 else 16
    long_ = length * (rng.uniform(.70, 1.08, count) if length > .08 else rng.uniform(.55, 1.1, count))
    edge = np.clip((root[:, 2] / h - line[on][pick]) / .035, .25, 1) if length < .08 else 1.0
    long_ = long_ * edge
    seg = (long_ / (steps - 1))[:, None]
    pos = np.empty((count, steps, 3))
    pos[:, 0] = root - n * .001
    d = n * (.24 if length < .08 else .30) + flow + rng.normal(0, .10, (count, 3)) + lock[:, :3] * .10
    d /= np.linalg.norm(d, axis=1)[:, None]
    shell = np.array([.0555, .0625, .0715]) * h
    down = np.array([0, 0, -1.0])
    for k in range(1, steps):
        f = k / steps
        pull = .10 + min(.55, length * 2.4) * f if length < .08 else .30 + .70 * f
        d = d + down * pull + flow * (.22 * (1 - f) if length < .08 else .30 * max(0, 1 - 4 * f)) + rng.normal(0, .035, (count, 3)) + lock[:, 3:] * .09 * np.sin(f * 7 + lock[:, :1] * 2)
        d /= np.linalg.norm(d, axis=1)[:, None]
        q = pos[:, k - 1] + d * seg
        # Stay outside the head, the neck and the shoulders; layers lie over each other.
        r = (q - centre) / shell
        far = np.linalg.norm(r, axis=1)
        least = 1.0 + .045 * (np.abs(lock[:, 0]) % 1) * min(1, length * 6)
        q = np.where((far < least)[:, None], centre + r / (far[:, None] + 1e-9) * least[:, None] * shell, q)
        # Long hair parts around the face.
        face = (q[:, 1] < -.050 * h) & (q[:, 2] < .955 * h) & (np.abs(q[:, 0]) < .050 * h) & (length > .08)
        if face.any():
            side = np.where(q[face, 0] >= parting * .05 * h * (root[face, 1] < -.05 * h), 1, -1)
            q[face, 0] = side * (.050 + .006 * np.abs(lock[face, 1] % 1)) * h
            q[face, 1] = np.maximum(q[face, 1], (-.074 + .010 * (lock[face, 2] % 1)) * h)
        # On the shoulders hair falls behind or in front of them; it does not spread out along them.
        low = q[:, 2] < .930 * h
        ease_ = np.clip((.930 - q[low, 2] / h) / .115, 0, 1)
        q[low, 0] = np.clip(q[low, 0], -(.0555 + .014 * ease_) * h, (.0555 + .014 * ease_) * h)
        room_ = (.021 + .034 * ease_) * h * np.sqrt(1 - np.clip(q[low, 0] / (.112 * h), -1, 1) ** 2)
        off_ = q[low, 1] - .008 * h
        q[low, 1] = np.where(np.abs(off_) < room_, .008 * h + np.where(off_ < -.030 * h, -1, 1) * room_, q[low, 1])
        d = q - pos[:, k - 1]
        d /= np.linalg.norm(d, axis=1)[:, None] + 1e-9
        pos[:, k] = q
    m, t, p, out = cine.material(f'hair {colour}')
    t.n.remove(p)
    s = t.add('ShaderNodeBsdfHairPrincipled')
    s.parametrization = 'COLOR'
    s.inputs['Color'].default_value = cine.rgb(colour)
    s.inputs['Roughness'].default_value, s.inputs['Radial Roughness'].default_value = .30, .45
    for k in ('Random Roughness', 'Random Color'):
        if k in s.inputs:
            s.inputs[k].default_value = .25
    t.l.new(s.outputs[0], out.inputs['Surface'])
    cu = bpy.data.hair_curves.new('hair')
    cu.add_curves([steps] * count)
    cu.points.foreach_set('position', pos.reshape(-1))
    thin = .000055 * np.interp(np.linspace(0, 1, steps), (0, .6, 1), (1, .9, .25))
    cu.points.foreach_set('radius', np.tile(thin * (1.6 if length < .08 else 1.4), count))
    cu.materials.append(m)
    o = cine.link(bpy.data.objects.new('hair', cu))
    # Between strands one sees more hair, not skin.
    used, index = np.unique(tri[on], return_inverse=True)
    lift = np.zeros((len(co), 3))
    unit = nrm / size[:, None]
    for k in range(3):
        np.add.at(lift, tri[on, k], unit)
    lift = lift[used] / (np.linalg.norm(lift[used], axis=1)[:, None] + 1e-9)
    inside = cine.stone(f'under hair {colour}', colour, colour, colour, 60, .2, .7)
    cap = cine.mesh_object('under hair', [tuple(q) for q in co[used] + lift * .0012], [tuple(int(i) for i in q) for q in index.reshape(-1, 3)], inside, smooth=True)
    return [o, cap]


_LONG = []   # Hair that may swing.


def _zones(body, rig):
    """Marks lips, lids, the places blood fills and those that shine, from the mesh's own groups and expressions."""
    me = body.data
    n = len(me.vertices)
    keys = me.shape_keys.key_blocks if me.shape_keys else {}

    def points(k):
        a = np.empty(n * 3)
        k.data.foreach_get('co', a)
        return a.reshape(-1, 3)
    rest = points(keys[0]) if keys else np.array([v.co for v in me.vertices])

    def moved(*names, full=.5):
        """Where these expressions pull, 0 to 1."""
        far = np.zeros(n)
        for q in names:
            if f'face {q}' in keys:
                d = np.linalg.norm(points(keys[f'face {q}']) - rest, axis=1)
                far = np.maximum(far, d / max(d.max(), 1e-6))
        return np.clip(far / full, 0, 1)

    def group(name):
        g, out = body.vertex_groups.get(name), np.zeros(n)
        for v in me.vertices if g else ():
            out[v.index] = next((q.weight for q in v.groups if q.group == g.index), 0.0)
        return out
    lips = np.clip(group('lips'), 0, 1)
    e = np.empty(len(me.edges) * 2, int)
    me.edges.foreach_get('vertices', e)
    e = e.reshape(-1, 2)
    for _ in range(2):   # The group reaches past the red of the lips: take its outer rings away.
        low = lips.copy()
        np.minimum.at(low, e[:, 0], lips[e[:, 1]])
        np.minimum.at(low, e[:, 1], lips[e[:, 0]])
        lips = low
    lids, socket = moved('eyeBlinkLeft', 'eyeBlinkRight', full=.45), np.zeros(n)
    for name in ('eye.L', 'eye.R'):   # The wet edge that lies on the eye belongs to the lid as well.
        if name in rig.data.bones:
            ball = np.array(body.matrix_world.inverted() @ rig.matrix_world @ rig.data.bones[name].head_local)
            far = np.linalg.norm(rest - ball, axis=1)
            lids, socket = np.maximum(lids, np.clip((.0185 - far) / .003, 0, 1)), np.maximum(socket, np.clip((.038 - far) / .016, 0, 1))
    nose = moved('noseSneerLeft', 'noseSneerRight', full=.6)
    flush = np.clip(moved('cheekSquintLeft', 'cheekSquintRight', full=.7) * .8 + nose * .7 + group('ears') * .7, 0, 1) * (1 - lids) * (1 - lips)
    shine = nose.copy()
    if lids.any():
        eye = np.average(rest, axis=0, weights=lids)   # The middle between both eyes.
        x, y, z = (rest - eye).T
        brow = np.exp(-(x / .038) ** 2) * np.clip((z - .018) / .012, 0, 1) * np.clip((.075 - z) / .02, 0, 1) * (y < .03)
        shine = np.clip(shine + brow * .8 + np.exp(-(x / .012) ** 2) * ((z < .01) & (z > -.05) & (y < 0)), 0, 1)
    for name, value in (('zone lips', lips), ('zone lids', lids), ('zone flush', flush), ('zone shine', shine), ('zone socket', socket)):
        a = me.attributes.get(name) or me.attributes.new(name, 'FLOAT', 'POINT')
        a.data.foreach_set('value', value.astype(np.float32))


def _teeth(part, body, rig):
    """Teeth are bone: the upper row stays with the skull and the lower one swings with the jaw, whatever the lips do. The
    tongue lies on the jaw and lifts its tip for the sounds it makes. Also marks tooth and gum, and closes the rows."""
    me, bones = part.data, rig.data.bones
    group = part.vertex_groups.get('jaw')
    if 'jaw' not in bones or not (group or 'tongue' in part.name) or not (body.data.shape_keys and me.shape_keys):
        return
    into = np.array(rig.matrix_world.inverted() @ part.matrix_world)
    back = np.linalg.inv(into)
    skin_into = np.array(rig.matrix_world.inverted() @ body.matrix_world)

    def points(k, m):
        a = np.empty(len(k.data) * 3)
        k.data.foreach_get('co', a)
        return a.reshape(-1, 3) @ m[:3, :3].T + m[:3, 3]
    ref = me.shape_keys.reference_key
    own, skin = points(ref, into), points(body.data.shape_keys.reference_key, skin_into)
    n, tongue = len(own), 'tongue' in part.name
    low = np.ones(n)
    if not tongue:
        low = np.zeros(n)
        for v in me.vertices:
            low[v.index] = next((q.weight for q in v.groups if q.group == group.index), 0.0)
        e = np.empty(len(me.edges) * 2, int)
        me.edges.foreach_get('vertices', e)
        e, label = e.reshape(-1, 2), np.arange(n)
        while True:   # Which points hang together: every tooth is a piece of its own, the gums are the largest.
            least = label.copy()
            np.minimum.at(least, e[:, 0], label[e[:, 1]])
            np.minimum.at(least, e[:, 1], label[e[:, 0]])
            if (least == label).all():
                break
            label = least
        ids, size = np.unique(label, return_counts=True)
        tooth, edge, tint = np.zeros(n), np.zeros(n), np.zeros(n)
        rows = {True: [], False: []}
        for i in ids[ids != ids[size.argmax()]]:
            w = np.flatnonzero(label == i)
            rows[bool(low[w].mean() > .5)].append(w)
        rng = np.random.default_rng(len(part.name))
        for lower, row in rows.items():
            row.sort(key=lambda w: math.atan2(own[w, 0].mean(), own[:, 1].max() - own[w, 1].mean()))
            mid = np.array([own[w].mean(0) for w in row])
            for k, w in enumerate(row):
                along = (mid[min(k + 1, len(row) - 1)] - mid[max(k - 1, 0)]) * (1, 1, 0)
                along /= np.linalg.norm(along) + 1e-9
                d = own[w] - mid[k]
                h = d[:, 2] if lower else -d[:, 2]
                h = (h - h.min()) / (np.ptp(h) + 1e-9)
                own[w] += np.outer(d @ along, along) * (TIGHT * (.35 + .65 * h))[:, None]   # Neighbours touch near the edge and part at the gum.
                tooth[w], edge[w], tint[w] = 1, h, rng.random()
        for name, value in (('tooth', tooth), ('tooth edge', edge), ('tooth own', tint)):
            a = me.attributes.get(name) or me.attributes.new(name, 'FLOAT', 'POINT')
            a.data.foreach_set('value', value.astype(np.float32))
    hinge, end = np.array(bones['jaw'].head_local), np.array(bones['jaw'].tail_local)
    chin = (abs(skin[:, 0]) < .012) & (skin[:, 1] < end[1] - .012) & (abs(skin[:, 2] - end[2] - .011) < .013)   # Skin that lies on the bone, clear of the lip.
    if not chin.any():
        return
    at = skin[chin].mean(0)
    tip = np.clip((own[:, 1].min() + .022 - own[:, 1]) / .018, 0, 1) ** 1.5

    def put(k, co):
        k.data.foreach_set('co', ((co - into[:3, 3]) @ np.linalg.inv(into[:3, :3]).T).reshape(-1).astype(np.float32))
    put(ref, own)
    me.vertices.foreach_set('co', ((own - into[:3, 3]) @ np.linalg.inv(into[:3, :3]).T).reshape(-1).astype(np.float32))
    for k in body.data.shape_keys.key_blocks:
        if not k.name.startswith(('face ', 'say ')):
            continue
        mine = me.shape_keys.key_blocks.get(k.name)
        new = own.copy()
        if k.name.startswith(('face jaw', 'say ')):
            go = (points(k, skin_into) - skin)[chin].mean(0)
            r = at - hinge
            turn = -go[2] / max(-r[1], .02)   # The chin goes down as the jaw turns about its hinge; what is left is a slide.
            c, q = math.cos(turn), math.sin(turn)
            spin = np.array([[1, 0, 0], [0, c, -q], [0, q, c]])
            slide = go - (spin @ r - r)
            new += ((own - hinge) @ spin.T + hinge + slide - own) * low[:, None]
        if tongue and k.name[4:] in _TIP:
            new += np.outer(tip, _TIP[k.name[4:]])
        if mine is None:
            if np.abs(new - own).max() < 2e-5:
                continue
            mine = part.shape_key_add(name=k.name)
            mine.value = 0
        put(mine, new)


TIGHT = .09   # How much wider the teeth are than the model has them.
_TIP = {'TH': (0, -.007, .003), 'DD': (0, -.001, .006), 'nn': (0, -.001, .006), 'RR': (0, .003, .004)}   # Where the tip of the tongue goes.


def _gaze(eyes, rig):
    """How far each point of the eyes lies from the middle of the pupil, 1 at a right angle."""
    bones = rig.data.bones
    if 'eye.L' not in bones:
        return
    co = np.empty(len(eyes.data.vertices) * 3)
    eyes.data.vertices.foreach_get('co', co)
    w = np.array(rig.matrix_world.inverted() @ eyes.matrix_world)
    co = co.reshape(-1, 3) @ w[:3, :3].T + w[:3, 3]
    turn = np.zeros(len(co))
    for side, name in ((co[:, 0] > 0, 'eye.L'), (co[:, 0] <= 0, 'eye.R')):
        ball = co[side]
        d = ball - (ball.min(0) + ball.max(0)) / 2 + (0, .0008, 0)
        turn[side] = np.arccos(np.clip(-d[:, 1] / np.linalg.norm(d, axis=1), -1, 1)) / math.pi * 2
    a = eyes.data.attributes.get('gaze') or eyes.data.attributes.new('gaze', 'FLOAT', 'POINT')
    a.data.foreach_set('value', turn.astype(np.float32))


def _screen(c):
    """A linear colour value as it is written in a hex colour."""
    return c * 12.92 if c <= .0031308 else 1.055 * c ** (1 / 2.4) - .055


def _renew(m):
    """The people were built once, their skin and eyes improve with the studio: the same photograph under today's nodes."""
    nodes = m.node_tree.nodes
    pic = next((q.image for q in nodes if q.type == 'TEX_IMAGE' and q.image), None)
    if not pic:
        return m
    name = m.name
    if 'eyes' in name:
        calm = next((q for q in nodes if q.type == 'HUE_SAT'), None)
        calm = tuple(calm.inputs[k].default_value for k in ('Hue', 'Saturation', 'Value')) if calm else (.5, .9, .8)
        new = wet_eye(name, pic, (calm[0], calm[1] * .85, calm[2]) if calm[0] <= .5 else (calm[0], calm[1] * 1.15, calm[2] * .72))
    elif 'teeth' in name:
        new = enamel(name, pic)
    else:
        tone, age, under = m.get('tone'), m.get('age'), m.get('under hair')
        if tone is None:   # From before these were written down: read them from the nodes.
            q = next(q for q in nodes if q.type == 'HUE_SAT')
            tone = [q.inputs[k].default_value for k in ('Saturation', 'Value')]
            age = max(0.0, (min(q.inputs['Strength'].default_value for q in nodes if q.type == 'BUMP') - .10) / .5)
            dark = [q.inputs[7].default_value for q in nodes if q.type == 'MIX' and q.blend_type == 'MIX' and not q.inputs[7].is_linked and q.inputs[0].is_linked]
            under = '#' + ''.join(f'{round(max(0, min(1, v)) * 255):02x}' for v in (_screen(c) for c in dark[-1][:3])) if dark else '#2a1a12'
        new = flesh(name, pic, tuple(tone), age=age, hair=under)
    m.user_remap(new)
    return new


def cast_folder():
    """Where the finished people are: in the library, or in what came with the app."""
    for d in (os.environ.get('STUDIO_CAST'), os.path.join(library.ROOT, 'cast'), library.BUNDLE and os.path.join(library.BUNDLE, 'cast')):
        if d and os.path.exists(os.path.join(d, 'ana.blend')):
            return d
    raise ValueError('the cast is not here yet: python kit.py get cast')


def names():
    """Who is there to be cast."""
    return sorted(f[:-6] for f in os.listdir(cast_folder()) if f.endswith('.blend') and not f.startswith('_'))


def meet(who='ana', loc=(0, 0, 0), turn=0.0, hair=None, colour=None, height=None, strands=90000, detail=2, seed=1, cloth=True, **style):
    """A finished, dressed person from the cast, standing at loc and facing -y: photographed skin, eyes, grown hair, fitted
    clothes, fingers, and a face that can act. hair: a style of hair.STYLES (None: their own), colour: of hair.COLOURS or hex;
    cloth: their clothes fall and fold by simulation (False for people far away). More hair settings may follow, such as part=-.4. Move them with motion.act(), and the face with face(), blink(), talk().
    Returns the rig."""
    path = os.path.join(cast_folder(), who + '.blend')
    if not os.path.exists(path):
        raise ValueError(f'nobody is called "{who}"; there are: {", ".join(names())}')
    with bpy.data.libraries.load(path) as (src, dst):
        dst.objects = list(src.objects)
    got = [o for o in dst.objects if o]
    rig = next(o for o in got if o.type == 'ARMATURE')
    root = cine.empty('person')
    shape = next((o for o in got if o.name.split('.')[0].endswith(' shape')), None)
    for o in got:
        cine.link(o)
    bpy.context.view_layer.update()
    _stand(rig, got, shape)
    bpy.context.view_layer.update()
    if shape:
        from mathutils.bvhtree import BVHTree
        skin_ = BVHTree.FromPolygons([shape.matrix_world @ v.co for v in shape.data.vertices], [tuple(p.vertices) for p in shape.data.polygons])
        for o in got:
            if o.type == 'MESH' and ' wear ' in o.name and not o.get('solid'):
                _tailor(o, skin_, rig, cloth)
    for o in got:
        if o is shape:
            o.hide_render = True
            o.display_type = 'WIRE'
            if cloth:
                _armless(o)
                m = o.modifiers.new('solid', 'COLLISION')
                o.collision.thickness_outer, o.collision.cloth_friction = .003, 10
        elif o.type == 'MESH':
            if ' wear ' in o.name and not o.get('solid'):
                if cloth and shape:
                    kind = o.name.split(' wear ')[1][0]
                    _drape(o, neck=rig.matrix_world @ rig.data.bones['neck01'].head_local if 'neck01' in rig.data.bones else None, over=kind == '0' and any(' wear 1' in q.name and not q.get('solid') for q in got))
                m = o.modifiers.new('thick', 'SOLIDIFY')
                m.thickness, m.offset, m.use_rim = .0022, -1, True
            skin = o.data.shape_keys and any(k.name.startswith('face ') for k in o.data.shape_keys.key_blocks)
            m = o.modifiers.new('fine', 'SUBSURF')
            m.levels, m.render_levels = 0, 0 if 'brows' in o.name else detail if skin or 'eyes' in o.name else 2 if 'teeth' in o.name and detail > 1 else 1
    rig.parent = root
    bpy.context.view_layer.update()
    body = next(o for o in got if o.type == 'MESH' and 'scalp' in o.vertex_groups)
    seen = next((o for o in got if o.type == 'MESH' and o is not shape and 'scalp' in o.vertex_groups), body)   # The body under the clothes is cut away.
    _zones(seen, rig)
    for o in got:
        kind = o.name.split('.')[0]
        if (o is seen or kind.endswith(' eyes')) and len(o.data.materials):
            _renew(o.data.materials[0])
        if kind.endswith(' eyes'):
            _gaze(o, rig)
        elif kind.endswith((' teeth', ' tongue')):
            _teeth(o, seen, rig)
            if kind.endswith(' teeth') and 'tooth' in o.data.attributes:
                _renew(o.data.materials[0])
        elif kind.endswith(' eyelashes'):
            q = next(q for q in o.data.materials[0].node_tree.nodes if q.type == 'BSDF_PRINCIPLED')
            for link in list(q.inputs['Base Color'].links):
                o.data.materials[0].node_tree.links.remove(link)
            q.inputs['Base Color'].default_value, q.inputs['Roughness'].default_value = cine.rgb('#0a0705'), .75
            q.inputs['Specular IOR Level'].default_value = .1
    rig['parts'] = [o.name for o in got if o.type == 'MESH' and o is not shape]
    rig['body'] = body.name
    import hair as hairs
    style_ = hair or rig.get('hair', 'short')
    if style_ != 'none':
        reach = hairs.STYLES[style_]['back'] if style_ in hairs.STYLES else 0
        solids = [o for o in got if ' wear ' in o.name and reach > .15][:1]
        strands_ = hairs.grow(body, 'scalp', style_, colour or rig.get('colour', 'brown'), strands, seed, solids, **style)
        keep = strands_.matrix_world.copy()
        strands_.parent, strands_.parent_type, strands_.parent_bone = rig, 'BONE', 'head'
        bpy.context.view_layer.update()
        strands_.matrix_world = keep
        if shape:
            _LONG.append((strands_, rig, shape))
    if height:
        tall = max((body.matrix_world @ v.co).z for v in body.data.vertices)
        root.scale = (height / tall,) * 3
    root.location, root.rotation_euler = loc, (0, 0, math.radians(turn))
    bpy.context.view_layer.update()
    return rig


def _keys(rig):
    return [bpy.data.objects[n].data.shape_keys for n in rig['parts'] if n in bpy.data.objects and bpy.data.objects[n].data.shape_keys]


LOOKS = {'smile': {'mouthSmile': .55, 'cheekSquint': .35, 'eyeSquint': .18, 'mouthDimple': .15}, 'laugh': {'mouthSmile': .85, 'jawOpen': .32, 'cheekSquint': .7, 'eyeSquint': .5, 'mouthUpperUp': .25},
         'sad': {'browInnerUp': .7, 'mouthFrown': .5, 'mouthShrugLower': .3, 'eyeSquint': .15}, 'angry': {'browDown': .8, 'noseSneer': .35, 'mouthPress': .5, 'eyeSquint': .35},
         'surprised': {'browInnerUp': .7, 'browOuterUp': .7, 'eyeWide': .6, 'jawOpen': .3}, 'worried': {'browInnerUp': .6, 'browDown': .2, 'mouthPress': .3, 'mouthStretch': .15},
         'calm': {'mouthSmile': .14, 'eyeSquint': .06, 'browInnerUp': .07, 'browOuterUp': .04}, 'neutral': {}}


def face(rig, look='smile', frame=None, strength=1.0, ease=10):
    """An expression: a name from LOOKS, or {'mouthSmile': .5, 'browInnerUp': .3, ...} in the names of the 52 standard face
    shapes, without Left or Right for both sides. With a frame it changes there, over `ease` frames."""
    want = LOOKS[look] if isinstance(look, str) else look
    for keys in _keys(rig):
        for k in keys.key_blocks[1:]:
            if not k.name.startswith('face ') or k.name.startswith(('face eyeBlink', 'face eyeLook')):
                continue
            n = k.name[5:]
            v = want.get(n, want.get(n.replace('Left', '').replace('Right', ''), 0)) * strength
            if frame is None:
                k.value = v
            elif v or k.value or k.id_data.animation_data:
                k.keyframe_insert('value', frame=frame - ease)
                k.value = v
                k.keyframe_insert('value', frame=frame)


def blink(rig, start=1, end=None, every=3.6, seed=1):
    """Blinks at uneven moments, as people do, and small moves of the eyes."""
    s = bpy.context.scene
    end, rnd, fps = end or s.frame_end, random.Random(seed), s.render.fps
    at = start + rnd.uniform(.3, every) * fps
    times = []
    while at < end:
        times.append(at)
        at += max(.8, rnd.gauss(every, every * .35)) * fps
    for keys in _keys(rig):
        for n in ('face eyeBlinkLeft', 'face eyeBlinkRight'):
            k = keys.key_blocks.get(n)
            if not k:
                continue
            for t in times:
                for f, v in ((-2.2, 0), (0, 1), (1, 1), (4.5, 0)):
                    k.value = v
                    k.keyframe_insert('value', frame=t + f * fps / 24)
    return rig


# Which mouth shape speaks which letters; enough for a face in a film.
_SOUNDS = [('sh', 'CH'), ('ch', 'CH'), ('th', 'TH'), ('ph', 'FF'), ('oo', 'U'), ('ou', 'U'), ('ow', 'O'), ('ee', 'I'), ('ea', 'I'), ('ai', 'E'), ('ay', 'E'), ('qu', 'kk'), ('ck', 'kk'), ('ng', 'nn'),
           ('a', 'aa'), ('e', 'E'), ('i', 'I'), ('o', 'O'), ('u', 'U'), ('y', 'I'), ('b', 'PP'), ('p', 'PP'), ('m', 'PP'), ('f', 'FF'), ('v', 'FF'), ('w', 'U'), ('d', 'DD'), ('t', 'DD'), ('l', 'nn'), ('n', 'nn'), ('r', 'RR'), ('s', 'SS'), ('z', 'SS'), ('c', 'kk'), ('k', 'kk'), ('g', 'kk'), ('x', 'kk'), ('j', 'CH'), ('h', 'sil')]


def _spoken(text):
    """The mouth shapes of a text with how long each lasts: Latin letters, and the letters of Hindi and Nepali."""
    word, i, parts = text.lower(), 0, []
    vowels = ('aa', 'E', 'I', 'O', 'U')
    while i < len(word):
        c = ord(word[i])
        if 0x0900 <= c <= 0x097F:
            shape = next((b for a, z, b in _DEVA if a <= c <= z), None)
            if shape:
                parts.append((shape, 1.35 if shape in vowels else .8))
            after = ord(word[i + 1]) if i + 1 < len(word) else 0
            if 0x0915 <= c <= 0x0939 and not (0x093E <= after <= 0x094D) and 0x0900 <= after:   # A bare consonant is followed by a short a.
                parts.append(('aa', .9))
            i += 1
            continue
        m = next(((a, b) for a, b in _SOUNDS if word.startswith(a, i)), None)
        if m:
            parts.append((m[1], 1.35 if m[1] in vowels else .8))
            i += len(m[0])
        else:
            parts.append(('sil', .55 if word[i] == ' ' else 2.2 if word[i] in ',.;:!?\u0964' else .4))
            i += 1
    return parts


_DEVA = [(0x0905, 0x0906, 'aa'), (0x0907, 0x0908, 'I'), (0x0909, 0x090A, 'U'), (0x090F, 0x0910, 'E'), (0x0913, 0x0914, 'O'), (0x0915, 0x0919, 'kk'), (0x091A, 0x091E, 'CH'), (0x0923, 0x0923, 'nn'), (0x091F, 0x0927, 'DD'),
         (0x0928, 0x0928, 'nn'), (0x092B, 0x092B, 'FF'), (0x092A, 0x092E, 'PP'), (0x092F, 0x092F, 'I'), (0x0930, 0x0931, 'RR'), (0x0932, 0x0934, 'nn'), (0x0935, 0x0935, 'FF'), (0x0936, 0x0937, 'CH'), (0x0938, 0x0938, 'SS'),
         (0x093E, 0x093E, 'aa'), (0x093F, 0x0940, 'I'), (0x0941, 0x0943, 'U'), (0x0947, 0x0948, 'E'), (0x0949, 0x094C, 'O'), (0x0964, 0x0964, 'sil')]


def _brows(rig, lines, start, loud, seed=0):
    """The brows go up with a few of the loud words."""
    if loud is None:
        return
    fps, rnd, last, peaks = bpy.context.scene.render.fps, random.Random(seed + 3), -9, []
    for i in range(5, len(loud) - 5):
        if loud[i] == loud[i - 5:i + 6].max() and loud[i] > .8 and i / 50 - last > 1.1 and any(q['start'] <= i / 50 <= q['end'] for q in lines):
            last = i / 50
            peaks.append((last, rnd.uniform(.12, .30)))
    for keys in _keys(rig):
        moving = {c.data_path for c in cine.curves(keys)}
        for n, much in (('browInnerUp', 1.0), ('browOuterUpLeft', .7), ('browOuterUpRight', .7)):
            k = keys.key_blocks.get('face ' + n)
            if not k or f'key_blocks["{k.name}"].value' in moving:
                continue
            rest = k.value
            for t, a in peaks:
                for dt, v in ((-.16, 0), (.0, a), (.22, a * .8), (.50, 0)):
                    k.value = rest + v * much
                    k.keyframe_insert('value', frame=start + (t + dt) * fps)
            k.value = rest


def talk(rig, lines, start=1, sound=None, strength=1.1, gestures=1.0, seed=0):
    """The mouth speaks: lines [{'start', 'end', 'text'}, ...] in seconds, as create_speech gives them, from frame `start`.
    sound: the WAV file of the voice, so the mouth opens as far as the voice is loud, and hands, head and brows go with the loud
    words. gestures: 0 keeps the hands down, 1 is a conversation, 1.5 a stage; act() must come first. seed: other gestures."""
    import motion
    s = bpy.context.scene
    fps = s.render.fps
    loud = motion.loudness(sound) if sound else None
    if gestures > 0:
        motion.gesture(rig, lines, start, sound, gestures, seed)
        _brows(rig, lines, start, loud, seed)
    track = []
    for q in lines:
        parts = _spoken(q['text'])
        total, t = sum(p[1] for p in parts) or 1, q['start']
        for shape, long_ in parts:
            d = long_ / total * (q['end'] - q['start'])
            track.append((t + d * .4, shape))
            t += d
        track.append((q['end'] + .12, 'sil'))
    for keys in _keys(rig):
        shapes = {k.name[4:]: k for k in keys.key_blocks if k.name.startswith('say ')}
        for name, k in shapes.items():
            if name == 'sil':
                continue
            for t, shape in track:
                v = 0.0
                if shape == name:
                    v = strength
                    if loud is not None and name in ('aa', 'E', 'I', 'O', 'U'):
                        v *= .25 + .75 * float(loud[min(len(loud) - 1, int(t * 50))])
                k.value = v
                k.keyframe_insert('value', frame=start + t * fps)
    return rig


def person(sex='male', height=None, skin='#9a6248', hair='#1c110b', hair_length=.045, eyes='#5a3414', top='#2f4a6a', bottom='#23262e', shoes='#1b1816', sleeves='long',
           fabric_='cotton', trousers='denim', loc=(0, 0, 0), turn=0.0, detail=2, seed=1, simulate=True):
    """A dressed person who stands at loc and faces -y; turn in degrees. sleeves: 'long' or 'short'. fabric_ and trousers: see
    fabric(). hair_length in metres; hair=None for none. detail 3 for close-ups. simulate: cloth that
    really falls and folds, worked out before rendering (about a second a frame); False for people far away. Returns the rig for world.act()."""
    if sex not in JOINTS:
        raise ValueError("sex is 'male' or 'female': the two bodies that exist")
    file = os.path.join(library.ROOT, 'human-base-meshes', 'human_base_meshes_bundle.blend')
    if not os.path.exists(file):
        raise ValueError('the bodies are not in the library yet: python kit.py get people')
    h = height or (1.78 if sex == 'male' else 1.67)
    tone = cine.skin(f'skin {skin} {seed}', skin)
    body, balls, root = cine.human(file, f'Body {sex.title()} - Realistic', tone, (0, 0, 0), height=h, levels=detail)
    root.name = 'person'
    for e in balls:
        cine.eyeball(e, eyes, '#c08a50')
    before = set(bpy.data.objects)
    cine.brows_and_lashes(body, balls, hair or '#2a1c14')
    strands = _hair(body, h, hair, hair_length, seed, None) if hair else None
    extra = [o for o in bpy.data.objects if o not in before and o.parent is None] + [o for o in balls]
    J = JOINTS[sex]
    rig = _rig(sex, h, root)
    bpy.context.view_layer.update()
    # Weights come from the coarse sculpt.
    world_ = body.matrix_world.copy()
    fine = [m for m in body.modifiers if m.type in ('MULTIRES', 'SUBSURF')]
    for m in fine:
        m.show_viewport = False
    body.parent = None
    body.matrix_world = world_
    bpy.ops.object.select_all(action='DESELECT')
    body.select_set(True)
    rig.select_set(True)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.parent_set(type='ARMATURE_AUTO')
    for m in fine:
        m.show_viewport = True
    bpy.context.view_layer.objects.active = body
    for o in extra:
        keep = o.matrix_world.copy()
        o.parent, o.parent_type, o.parent_bone = rig, 'BONE', 'head'
        o.matrix_world = keep
    # What a point belongs to, in shares of the height.
    ex, ez = J['elbow'][0], J['elbow'][2]
    wx, wz = J['wrist'][0], J['wrist'][2]
    sx, sz = J['shoulder'][0], J['shoulder'][2]

    def down_arm(q):
        """0 at the shoulder, 1 at the elbow, 2 at the wrist; -1 for points of the trunk and legs."""
        x = abs(q.x)
        if x < sx + .004 or x < sx - .008 + (.72 - q.z) * .30 or q.z > sz + .06:
            return -1
        a, b = Vector((ex - sx, ez - sz)), Vector((x - sx, q.z - sz))
        f = b.dot(a) / a.length_squared
        if f <= 1:
            return f if (b - a * f).length < .062 else -1
        a, b = Vector((wx - ex, wz - ez)), Vector((x - ex, q.z - ez))
        f = b.dot(a) / a.length_squared
        return 1 + f if (b - a * f).length < .062 else -1
    cuff = 1.96 if sleeves == 'long' else .66
    waist, neck = .500, .835
    trunk = lambda q: down_arm(q) < 0

    def sleeve(g):
        """The plane that ends a sleeve."""
        a, b = Vector((sx, J['shoulder'][1], sz)), Vector((ex, J['elbow'][1], ez))
        c = Vector((wx, J['wrist'][1], wz))
        p, d = (b.lerp(c, cuff - 1), c - b) if cuff > 1 else (a.lerp(b, cuff), b - a)
        return Vector((p.x * g, p.y, p.z)), Vector((d.x * g, d.y, d.z)).normalized(), lambda q: q.x * g > 0 and down_arm(q) >= 0

    def in_top(q):
        a = down_arm(q)
        return a < cuff + .22 if a >= 0 else waist - .04 < q.z < neck + .045

    def in_bottom(q):
        return .014 < q.z < waist + .075 and (abs(q.x) < .155 if q.z > .40 else True) and down_arm(q) < 0

    def ease_top(q):
        a = down_arm(q)
        return .003 + .002 * max(0, min(1, a - .2)) if a >= 0 else .004 + .010 * max(0, min(1, (.70 - q.z) / .15))
    upper = _garment('top', body, h, in_top, .010, woven(top, fabric_), 30, rig, loose=ease_top, seed=seed,
                     cuts=[((0, 0, waist), (0, 0, -1), trunk), ((0, 0, neck + .002), (0, -.42, 1), lambda q: q.z > .78 and abs(q.x) < .085), sleeve(1), sleeve(-1)],
                     bands=[(lambda q: q.z > .78, Vector((0, -.10, 1)).normalized(), .022, .80), (lambda q: abs(q.x) < .06 and q.z < .6, Vector((0, 0, -1)), .038, .955),
                            (lambda q: q.x > .06, sleeve(1)[1], .036 if cuff > 1 else .018, .82), (lambda q: q.x < -.06, sleeve(-1)[1], .036 if cuff > 1 else .018, .82)], rib=woven(top, fabric_, rib=True))
    lower = _garment('trousers', body, h, in_bottom, .008, woven(bottom, trousers), 26, rig, loose=lambda q: .003 + .013 * max(0, min(1, (.44 - q.z) / .25)), folds=.007, seed=seed + 3,
                     cuts=[((0, 0, .030), (0, 0, -1), trunk), ((0, 0, waist + .05), (0, 0, 1), trunk)],
                     bands=[(lambda q: q.z < .1, Vector((0, 0, -1)), .014, 1.0)], rib=woven(bottom, trousers))
    if simulate:
        skin_ = body.copy()
        skin_.data = body.data.copy()
        skin_.name = 'collider'
        cine.link(skin_, rig)
        skin_.matrix_world = body.matrix_world.copy()
        for m in list(skin_.modifiers):
            if m.type != 'ARMATURE':
                skin_.modifiers.remove(m)
        skin_.hide_render = True
        m = skin_.modifiers.new('solid', 'COLLISION')
        skin_.collision.thickness_outer, skin_.collision.cloth_friction = .006, 8

        def hold_top(q):
            a = down_arm(q)
            if a >= 0:
                return .75 if a > cuff - .10 else max(0, .55 - a * 1.6)
            return min(1, max(0, (q.z - .775) / .03)) + (.25 if q.z < waist + .012 else 0)
        _hang(upper, h, hold_top, skin_, .28, 6 if fabric_ != 'leather' else 40, .045)
        _hang(lower, h, lambda q: min(1, max(0, (q.z - .47) / .03)) + (.35 if q.z < .06 else 0), skin_, .4, 14, .03)
    leather, rubber = fabric(f'shoes {shoes}', shoes, 'leather', 0), cine.stone(f'sole {seed}', '#2a2622', '#141210', '#4a443c', 8, .2, .8)
    for s in 'LR':
        _shoe(rig, s, J, h, leather, rubber)
    # Skin under clothes is not rendered: nothing pokes through, and nobody is ever undressed.
    g = body.vertex_groups.new(name='seen')
    for v in body.data.vertices:
        q = (body.matrix_world @ v.co) / h
        a = down_arm(q)
        hidden = (a < cuff - .16 if a >= 0 else waist - .05 < q.z < neck - .020 + q.y * .42) or (q.z < waist + .03 and a < 0 and abs(q.x) < .2)
        if not hidden:
            g.add([v.index], 1, 'REPLACE')
    m = body.modifiers.new('dressed', 'MASK')
    m.vertex_group, m.threshold = 'seen', .5
    root.location, root.rotation_euler = loc, (0, 0, math.radians(turn))
    return rig
