"""Places, weather, materials, people and graphics for any scene: use it together with cine.py.

Each function builds one believable thing from numbers, so nothing has to be downloaded. Sizes are metres, z is up and
things face -y (towards the usual camera). Build what is missing here with cine.mesh_object, cine.lathe, cine.slab and
cine.Nodes, in the same way.
"""
import bpy, bmesh, math, os, random
from mathutils import Matrix, Vector, noise
import cine
from cine import TAU, Nodes, box, collection_of, copy_of, empty, glow, key, link, material, mesh_object, rgb, scatter

# ---------------------------------------------------------------- materials

def surface(name, colour, rough=0.5, metal=0.0, coat=0.0, vary=0.12, grain=0.0, scale=4.0, sheen=0.0, through=0.0):
    """The everyday material: a colour that is never perfectly even. grain: fine bumps; through: light passing (leaf, cloth)."""
    m, t, p, _ = material(name)
    v = t.coords('Object', (scale,) * 3)
    n = t.noise(v, 1.0, 8, .6)
    p.inputs['Metallic'].default_value = metal
    p.inputs['Coat Weight'].default_value = coat
    p.inputs['Coat Roughness'].default_value = .06
    p.inputs['Sheen Weight'].default_value = sheen
    dark = tuple(c * (1 - vary * 2.2) for c in rgb(colour)[:3]) + (1,)
    t.l.new(t.mix(t.ramp(n, [(.3, 0.0), (.7, 1.0)]), dark, colour), p.inputs['Base Color'])
    t.l.new(t.ramp(t.noise(v, 3.1, 6), [(.3, max(.02, rough - vary * .7)), (.7, min(1, rough + vary * .7))]), p.inputs['Roughness'])
    if grain:
        t.l.new(t.bump(t.noise(v, 40, 5, .65), grain, .004), p.inputs['Normal'])
    if through:
        out = next(k for k in t.n if k.type == 'OUTPUT_MATERIAL')
        tr = t.add('ShaderNodeBsdfTranslucent', {'Color': colour if not isinstance(colour, str) else rgb(colour)})
        mix = t.add('ShaderNodeMixShader', {0: through, 1: p.outputs[0], 2: tr.outputs[0]})
        t.l.new(mix.outputs[0], out.inputs['Surface'])
    return m


def glass(name='glass', colour='#f4fbff', rough=0.0, ior=1.45, thin=False):
    """Solid glass or liquid; thin=True for window panes, which should not bend light."""
    m, t, p, out = material(name)
    if thin:
        # The same from both sides: a plain Fresnel node would turn the back of a pane into a mirror.
        geo = t.add('ShaderNodeNewGeometry')
        cos = t.math('ABSOLUTE', t.add('ShaderNodeVectorMath', {0: geo.outputs['Incoming'], 1: geo.outputs['Normal']}, operation='DOT_PRODUCT').outputs['Value'])
        fres = t.math('ADD', .04, t.math('MULTIPLY', .96, t.math('POWER', t.math('SUBTRACT', 1.0, cos), 5.0)))
        a, b = t.add('ShaderNodeBsdfTransparent', {'Color': rgb(colour)}), t.add('ShaderNodeBsdfGlossy', {'Roughness': rough})
        t.l.new(t.add('ShaderNodeMixShader', {0: fres, 1: a.outputs[0], 2: b.outputs[0]}).outputs[0], out.inputs['Surface'])
        return m
    p.inputs['Base Color'].default_value = rgb(colour)
    p.inputs['Transmission Weight'].default_value, p.inputs['Roughness'].default_value, p.inputs['IOR'].default_value = 1, rough, ior
    return m


def brushed(name='brushed metal', colour='#b8bcc2', rough=0.28, along='x'):
    m, t, p, _ = material(name)
    v = t.coords('Object', (1, 90, 90) if along == 'x' else (90, 1, 90) if along == 'y' else (90, 90, 1))
    line = t.noise(v, 3, 4, .6)
    p.inputs['Base Color'].default_value, p.inputs['Metallic'].default_value = rgb(colour), 1
    t.l.new(t.ramp(line, [(.3, rough * .7), (.7, rough * 1.4)]), p.inputs['Roughness'])
    t.l.new(t.bump(line, .12, .001), p.inputs['Normal'])
    return m


def planks(name='wood', light='#b98a5a', dark='#6d4526', rough=0.42, board=(1.8, .16)):
    """Boards along x with rings, pores and gaps."""
    m, t, p, _ = material(name)
    v = t.coords('Object')
    b = t.add('ShaderNodeTexBrick', {'Vector': v, 'Color1': (0, 0, 0, 1), 'Color2': (1, 1, 1, 1), 'Mortar': (0, 0, 0, 1), 'Scale': 1.0, 'Mortar Size': .0022, 'Brick Width': board[0], 'Row Height': board[1]}, offset=.37)
    shift = t.add('ShaderNodeVectorMath', {0: b.outputs['Color'], 'Scale': 9.0}, operation='SCALE').outputs[0]
    q = t.add('ShaderNodeVectorMath', {0: t.add('ShaderNodeMapping', {'Vector': v, 'Scale': (1.1, 11, 11)}).outputs[0], 1: shift}, operation='ADD').outputs[0]
    ring = t.noise(q, 1.6, 10, .62, .8)
    pore = t.noise(t.add('ShaderNodeMapping', {'Vector': v, 'Scale': (6, 190, 190)}).outputs[0], 1, 3)
    col = t.mix(t.ramp(ring, [(.32, 0.0), (.66, 1.0)]), dark, light)
    col = t.mix(t.math('MULTIPLY', b.outputs['Color'], .28), col, dark)
    col = t.mix(b.outputs['Fac'], col, '#140b05')
    t.l.new(col, p.inputs['Base Color'])
    t.l.new(t.ramp(ring, [(.3, rough * 1.25), (.7, rough * .8)]), p.inputs['Roughness'])
    h = t.math('SUBTRACT', t.math('ADD', t.math('MULTIPLY', ring, .3), t.math('MULTIPLY', pore, .25)), b.outputs['Fac'])
    t.l.new(t.bump(h, .35, .003), p.inputs['Normal'])
    return m


def tiles(name='tiles', a='#d8d2c6', b='#c9c1b2', gap='#6b655c', size=(.6, .6), rough=0.25, stagger=0.0, relief=.003, scale_noise=5):
    """Tiles, bricks or paving: set the size of one piece and how far rows are staggered (0.5 for brick)."""
    m, t, p, _ = material(name)
    v = t.coords('Object')
    k = t.add('ShaderNodeTexBrick', {'Vector': v, 'Color1': rgb(a), 'Color2': rgb(b), 'Mortar': rgb(gap), 'Scale': 1.0, 'Mortar Size': min(size) * .018, 'Brick Width': size[0], 'Row Height': size[1]}, offset=stagger)
    n = t.noise(v, scale_noise, 9, .62)
    t.l.new(t.mix(t.math('MULTIPLY', t.ramp(n, [(.35, 1.0), (.65, 0.0)]), .3), k.outputs['Color'], gap), p.inputs['Base Color'])
    t.l.new(t.math('ADD', t.math('MULTIPLY', k.outputs['Fac'], .5), t.math('ADD', rough - .1, t.math('MULTIPLY', n, .2)), True), p.inputs['Roughness'])
    t.l.new(t.bump(t.math('SUBTRACT', t.math('MULTIPLY', n, .15), k.outputs['Fac']), .6, relief), p.inputs['Normal'])
    return m


def cloth(name='cloth', colour='#7a8a99', weave=420, rough=0.9):
    m, t, p, _ = material(name)
    v = t.coords('Object')
    a = t.add('ShaderNodeTexWave', {'Vector': v, 'Scale': weave / 6.3, 'Distortion': .4}, bands_direction='X').outputs[1]
    b = t.add('ShaderNodeTexWave', {'Vector': v, 'Scale': weave / 6.3, 'Distortion': .4}, bands_direction='Z').outputs[1]
    h = t.math('MAXIMUM', a, b)
    dark = tuple(c * .55 for c in rgb(colour)[:3]) + (1,)
    t.l.new(t.mix(t.math('MULTIPLY', h, t.ramp(t.noise(v, 5, 6), [(.3, .7), (.7, 1.0)])), dark, colour), p.inputs['Base Color'])
    p.inputs['Roughness'].default_value, p.inputs['Sheen Weight'].default_value = rough, .5
    t.l.new(t.bump(h, .4, .0012), p.inputs['Normal'])
    return m


def asphalt(name='wet road', wet=0.5, colour='#1b1c1e'):
    """Road with puddles; wet 0 is dry, 1 is flooded. Neon and sky mirror in it."""
    m, t, p, _ = material(name)
    v = t.coords('Object')
    grit = t.noise(v, 60, 4, .7)
    pool = t.ramp(t.noise(v, .55, 6, .55), [(max(0.0, .66 - wet * .36), 0.0), (max(.05, .72 - wet * .36), 1.0)])
    t.l.new(t.mix(pool, t.mix(grit, colour, '#3a3b3e'), '#08090b'), p.inputs['Base Color'])
    t.l.new(t.math('SUBTRACT', .75 - .25 * wet, t.math('MULTIPLY', pool, .70 - .25 * wet)), p.inputs['Roughness'])
    t.l.new(t.bump(t.math('MULTIPLY', grit, t.math('SUBTRACT', 1.0, pool)), .5, .006), p.inputs['Normal'])
    return m


def layered(name='land', low='#4a5a2c', high='#7a6a52', rock_='#5c554c', snow=None, water=None, sizes=(6.0, 40.0)):
    """Land that knows its slope and height: soil or grass on the flat, rock on cliffs, snow up high, wet sand by the water.
    sizes: (height where low turns to high, height where snow starts)."""
    m, t, p, _ = material(name)
    geo = t.add('ShaderNodeNewGeometry')
    pos = geo.outputs['Position']
    z = t.add('ShaderNodeSeparateXYZ', {0: pos}).outputs[2]
    up = t.add('ShaderNodeSeparateXYZ', {0: geo.outputs['Normal']}).outputs[2]
    n = t.noise(pos, .18, 10, .62)
    wob = t.math('ADD', z, t.math('MULTIPLY', t.math('SUBTRACT', n, .5), sizes[0] * 1.6))
    col = t.mix(t.math('SMOOTH_MIN', t.math('MAXIMUM', t.math('DIVIDE', wob, sizes[0]), 0.0), 1.0), low, high)
    col = t.mix(t.math('MULTIPLY', t.noise(pos, 2.3, 8), .35), col, rock_)
    steep = t.ramp(t.math('ADD', up, t.math('MULTIPLY', t.math('SUBTRACT', t.noise(pos, .9, 8), .5), .3)), [(.70, 1.0), (.84, 0.0)])
    strata = t.noise(t.add('ShaderNodeMapping', {'Vector': pos, 'Scale': (.12, .12, 1.4)}).outputs[0], 1, 9, .65)
    dark = tuple(c * .45 for c in rgb(rock_)[:3]) + (1,)
    col = t.mix(steep, col, t.mix(t.ramp(strata, [(.35, 0.0), (.65, 1.0)]), dark, rock_))
    rough = .9
    if snow:
        w2 = t.math('ADD', z, t.math('MULTIPLY', t.math('SUBTRACT', n, .5), sizes[1] * .5))
        lay = t.math('MULTIPLY', t.math('GREATER_THAN', w2, sizes[1]), t.math('SUBTRACT', 1.0, t.math('MULTIPLY', steep, .85)))
        col = t.mix(lay, col, snow)
    if water is not None:
        near = t.ramp(t.math('DIVIDE', t.math('SUBTRACT', z, water), 1.2), [(0.0, 1.0), (1.0, 0.0)])
        col = t.mix(near, col, '#8f7a58')
    t.l.new(col, p.inputs['Base Color'])
    p.inputs['Roughness'].default_value = rough
    h = t.math('ADD', t.math('MULTIPLY', strata, steep), t.math('MULTIPLY', t.noise(pos, 3.5, 10, .7), .5))
    t.l.new(t.bump(h, .9, .25), p.inputs['Normal'])
    return m

# ---------------------------------------------------------------- sky and weather

def sky(hour=10.0, haze=1.0, strength=1.0, clouds=0.35, turn=40.0, stars=1.0, cloud_colour=None, sun_size=0.545):
    """A real sky for a time of day (6 sunrise, 12 noon, 18 sunset, 0 midnight), with its sun or moon and drifting clouds.
    turn: compass angle of the sun in degrees, 0 behind the subject as seen from the camera, 90 to its right."""
    w = bpy.data.worlds.new('sky')
    s = bpy.context.scene
    s.world = w
    t = Nodes(cine.nodes_of(w))
    t.n.clear()
    height = math.sin((hour - 6) / 12 * math.pi) * math.radians(62)
    d = t.add('ShaderNodeTexCoord').outputs['Generated']
    z = t.add('ShaderNodeSeparateXYZ', {0: d}).outputs[2]
    a = math.radians(turn)
    day = height > math.radians(-5)
    if day:
        n = t.n.new('ShaderNodeTexSky')
        for kind in ('MULTIPLE_SCATTERING', 'NISHITA'):
            try:
                n.sky_type = kind
                break
            except TypeError:
                continue
        n.sun_disc = height > 0.0
        n.sun_elevation, n.sun_size = max(height, math.radians(.4)), math.radians(sun_size)
        n.sun_rotation = a  # Rotation 0 puts the sun at +y.
        for prop, v in (('air_density', 1.0), ('dust_density', haze), ('aerosol_density', haze), ('sun_intensity', .35)):
            if hasattr(n, prop):
                setattr(n, prop, v)
        if hasattr(n, 'sun_intensity') and abs((turn + 180) % 360 - 180) < 60:
            n.sun_intensity = .12  # The sun is in the picture: keep its disc from burning everything out.
        col, power = n.outputs[0], .12 * strength * (1.0 if height > .12 else 1.5)
        lit = cloud_colour or ('#ffffff' if height > .25 else '#ffb27a')
        cloud = t.add('ShaderNodeVectorMath', {0: rgb(lit)[:3], 'Scale': 7.5 if height > .25 else 3.2}, operation='SCALE').outputs[0]
    else:
        col = t.ramp(z, [(0.0, '#1a2440'), (.18, '#0b1226'), (.7, '#03050d')])
        star = t.add('ShaderNodeTexVoronoi', {'Vector': d, 'Scale': 190.0}).outputs[0]
        size = t.ramp(t.noise(d, 90, 2), [(.45, 0.0), (.75, 1.0)])
        band = t.ramp(t.noise(t.add('ShaderNodeMapping', {'Vector': d, 'Rotation': (.7, .4, 0), 'Scale': (1, 1, 5)}).outputs[0], 1.6, 9, .62, .5), [(.48, 0.0), (.75, 1.0)])
        glint = t.math('MULTIPLY', t.math('LESS_THAN', star, t.math('MULTIPLY', size, .085)), t.math('MULTIPLY', size, 9.0 * stars))
        col = t.mix(t.math('MULTIPLY', band, .16 * stars), col, '#8fa0d8')
        col = t.add('ShaderNodeVectorMath', {0: col, 1: t.add('ShaderNodeCombineXYZ', {0: glint, 1: glint, 2: glint}).outputs[0]}, operation='ADD').outputs[0]
        power, cloud = 1.0 * strength, t.add('ShaderNodeVectorMath', {0: rgb(cloud_colour or '#1c2436')[:3], 'Scale': 1.0}, operation='SCALE').outputs[0]
        m = bpy.data.lights.new('moonlight', 'SUN')
        m.energy, m.color, m.angle = .55 * strength, rgb('#9db8ff')[:3], math.radians(1)
        o = link(bpy.data.objects.new('moonlight', m))
        o.rotation_euler = (math.radians(52), 0, a)
    if clouds:
        # Project the view on a flat layer high above, so clouds shrink towards the horizon as they do outside.
        flat = t.math('MAXIMUM', z, .04)
        sp = t.add('ShaderNodeSeparateXYZ', {0: d})
        uv = t.add('ShaderNodeCombineXYZ', {0: t.math('DIVIDE', sp.outputs[0], flat), 1: t.math('DIVIDE', sp.outputs[1], flat)}).outputs[0]
        mp = t.add('ShaderNodeMapping', {'Vector': uv})
        for f, x in ((s.frame_start, 0), (s.frame_end, (s.frame_end - s.frame_start) / s.render.fps * .02)):
            mp.inputs['Location'].default_value = (x, x * .4, 0)
            mp.inputs['Location'].keyframe_insert('default_value', frame=f)
        c = t.noise(mp.outputs[0], .55, 12, .58, .25)
        cover_ = t.ramp(c, [(max(.05, .72 - clouds * .42), 0.0), (max(.15, .86 - clouds * .36), 1.0)])
        cover_ = t.math('MULTIPLY', cover_, t.ramp(z, [(.0, 0.0), (.10, 1.0)]))
        shade = t.ramp(t.noise(mp.outputs[0], 1.1, 8, .6), [(.35, .45), (.7, 1.0)])
        cloud = t.add('ShaderNodeVectorMath', {0: cloud, 'Scale': shade}, operation='SCALE').outputs[0]
        col = t.mix(cover_, col, cloud)
    bg = t.add('ShaderNodeBackground', {'Color': col, 'Strength': power})
    t.l.new(bg.outputs[0], t.add('ShaderNodeOutputWorld').inputs[0])
    return w


def sun(power=4.0, height=30.0, turn=40.0, colour='#fff1dc', soft=.6):
    """Sunlight to add to a room or a photographed sky: height and turn in degrees; turn 0 comes from behind the subject."""
    d = bpy.data.lights.new('sun', 'SUN')
    d.energy, d.color, d.angle = power, rgb(colour)[:3], math.radians(soft)
    o = link(bpy.data.objects.new('sun', d))
    o.rotation_euler = (math.radians(90 - height), 0, math.radians(turn))
    return o


def studio(colour='#e9e9ec', size=14.0, mat=None, light=1.0, warm='#fff1e0', cool='#e4efff'):
    """A seamless backdrop with a big key, a rim and a fill: for products, portraits and logos near the origin."""
    n, r, depth = 24, size * .22, size * .42
    line = [(-size * 1.2, 0)] + [(depth - r + math.sin(k / n * math.pi / 2) * r, r - math.cos(k / n * math.pi / 2) * r) for k in range(n + 1)] + [(depth, size)]
    v = [(x, y, z) for x in (-size * 1.5, size * 1.5) for y, z in line]
    k = len(line)
    mesh_object('backdrop', v, [(i, i + 1, k + i + 1, k + i) for i in range(k - 1)], mat or surface('backdrop', colour, .6, vary=.02), smooth=True)
    w = bpy.data.worlds.new('studio')
    bpy.context.scene.world = w
    bg = cine.nodes_of(w).nodes.get('Background') or cine.nodes_of(w).nodes.new('ShaderNodeBackground')
    bg.inputs[0].default_value, bg.inputs[1].default_value = rgb('#aab4c0'), .16 * light
    k = size / 14
    return [cine.area('key', (-4 * k, -4 * k, 5 * k), (0, 0, .5 * k), 3 * k, 520 * light * k * k, warm), cine.area('rim', (3.4 * k, 3 * k, 4 * k), (0, 0, .6 * k), 1.6 * k, 420 * light * k * k, cool),
            cine.area('fill', (5 * k, -5 * k, 1.8 * k), (0, 0, .6 * k), 4 * k, 110 * light * k * k, cool)]


def weather(kind='rain', centre=(0, 0, 0), size=(16, 16, 9), amount=1.0, wind=(.6, 0), light=1.0, seed=5):
    """Rain or snow that falls through the whole shot, near `centre` only: put the centre between camera and
    subject, and its near edge a metre or more from the lens. light: how brightly drops catch the light."""
    s = bpy.context.scene
    rnd = random.Random(seed)
    rain = kind == 'rain'
    speed, count = (8.5, 5200) if rain else (1.1, 5200)
    if rain:
        m = glass('drop', '#eaf4ff', .05, thin=True)
        g = glow('drop light', '#c8dcff', .05 * light)
        bits = collection_of('drops', [mesh_object('drop', [(-.0007, 0, -.09), (.0007, 0, -.09), (.0004, 0, .09), (-.0004, 0, .09)], [(0, 1, 2, 3)], q) for q in (g, g, m)])
    else:
        m = surface('snow flake', '#ffffff', .6, vary=0, through=.4)
        flakes = [cine.rock('flake', .011, m, k, 1) for k in range(3)]
        for q in flakes:  # Copies keep the shape of a piece but not its scale, so the size goes into the shape.
            q.data.transform(Matrix.Diagonal((*q.scale, 1)))
            q.scale = (1, 1, 1)
        bits = collection_of('flakes', flakes)
    count = int(count * amount)
    # Two copies of the same block follow each other down, so the fall never ends.
    places = [((rnd.uniform(-.5, .5) * size[0], rnd.uniform(-.5, .5) * size[1], rnd.uniform(0, 1) * size[2]), (0 if rain else rnd.uniform(0, 6), -math.atan(wind[0] / speed) if rain else 0, rnd.uniform(0, TAU) if not rain else 0), rnd.uniform(.5, 1.5)) for _ in range(count)]
    root = empty(kind, centre)
    secs = (s.frame_end - s.frame_start) / s.render.fps
    loops = max(2, math.ceil(speed * secs / size[2]) + 1)
    first = scatter(kind, bits, places, root)
    for i in range(1, loops):
        o = link(bpy.data.objects.new(kind, first.data), root)
        o.modifiers.new('instances', 'NODES').node_group = first.modifiers[0].node_group
        o.location = (0, 0, i * size[2])
    move_ = {s.frame_start: tuple(centre), s.frame_end: (centre[0] + wind[0] * secs, centre[1] + wind[1] * secs, centre[2] - speed * secs)}
    cine.move(root, move_, 'LINEAR')
    return root


def clouds(count=7, spread=(120, 60), height=30, size=14, density=.25, seed=3):
    """Real, lit volumes: slow, but the camera can fly through them. Use sky(clouds=...) when they stay far away."""
    rnd = random.Random(seed)
    m = bpy.data.materials.new('cloud')
    t = Nodes(cine.nodes_of(m))
    t.n.clear()
    v = t.add('ShaderNodeTexCoord').outputs['Object']
    far = t.add('ShaderNodeVectorMath', {0: v}, operation='LENGTH').outputs['Value']
    n = t.noise(t.add('ShaderNodeNewGeometry').outputs['Position'], 2.2 / size, 9, .6)
    d = t.math('MULTIPLY', t.ramp(t.math('ADD', t.math('SUBTRACT', 1.0, far), t.math('MULTIPLY', t.math('SUBTRACT', n, .5), 1.7)), [(.32, 0.0), (.62, 1.0)]), density)
    t.l.new(t.add('ShaderNodeVolumeScatter', {'Color': (1, 1, 1, 1), 'Density': d, 'Anisotropy': .35}).outputs[0], t.add('ShaderNodeOutputMaterial').inputs['Volume'])
    root = empty('clouds')
    for _ in range(count):
        bpy.ops.mesh.primitive_uv_sphere_add(segments=16, ring_count=8, radius=1)
        o = bpy.context.object
        o.data.materials.append(m)
        o.parent = root
        k = rnd.uniform(.6, 1.4) * size
        o.scale, o.location = (k * 1.5, k, k * .5), (rnd.uniform(-1, 1) * spread[0], rnd.uniform(-1, 1) * spread[1], height + rnd.uniform(-.2, .2) * height)
    return root

# ---------------------------------------------------------------- land, water, plants

def terrain(kind='hills', size=200, height=None, mat=None, segments=320, seed=1, flat=12.0):
    """Land as one mesh: 'hills', 'mountains', 'dunes', 'plain', 'island' or 'canyon'. The middle stays level within `flat` metres
    so a subject can stand there. Returns (object, at) where at(x, y) is the height of the ground."""
    tall = height or {'hills': 9, 'mountains': 60, 'dunes': 7, 'plain': .5, 'island': 14, 'canyon': 34}[kind]
    off = Vector((seed * 17.3, seed * 7.9, 0))

    def at(x, y):
        q = Vector((x, y, 0)) / size * 6 + off
        r = math.hypot(x, y)
        if kind == 'mountains':
            z = noise.ridged_multi_fractal(q * .55, .9, 2.1, 7, 1.0, 2.0) * .42 + noise.fractal(q * 3, 1, 2, 4) * .03
            z *= min(1, max(0, (r - flat) / (size * .22))) ** 1.3
        elif kind == 'dunes':
            b = noise.noise(q * .6) * 2.4
            w = (x * .8 + y * .35) / size * 13 + b
            f = w - math.floor(w)
            z = 1 - math.sqrt((1 - (f / .72 if f < .72 else (1 - f) / .28)) ** 2 + .012)
            z = max(0, z) ** 1.25 * (.55 + .45 * noise.noise(q * 1.1 + Vector((9, 0, 0)))) + noise.noise(q * .7) * .5
            z = z * min(1, max(0, (r - flat * .5) / flat)) if flat else z
        elif kind == 'island':
            edge = 1 - (r / (size * .34)) ** 2 * (1 + .5 * noise.noise(q * .9))
            z = max(-.35, edge * .55 + noise.fractal(q * 1.3, 1, 2, 6) * .3 * max(0, edge))
        elif kind == 'canyon':
            c = abs(x + math.sin(y / size * 9) * size * .05) / (size * .10) + noise.noise(q * 2.2) * .5
            z = min(1, max(0, c - .55)) ** .5
            z = (math.floor(z * 5) / 5 * .7 + z * .3) + noise.fractal(q * 3, 1, 2, 5) * .05
        else:
            z = noise.fractal(q * (.8 if kind == 'hills' else 2), 1, 2, 6) * .55
            z *= min(1, max(0, (r - flat) / (flat * 2.5 + 1)))
        return z * tall
    n = segments * (2 if kind == 'dunes' else 1)
    v = [((i / n - .5) * size, (j / n - .5) * size) for j in range(n + 1) for i in range(n + 1)]
    v = [(x, y, at(x, y)) for x, y in v]
    f = [(j * (n + 1) + i, j * (n + 1) + i + 1, (j + 1) * (n + 1) + i + 1, (j + 1) * (n + 1) + i) for j in range(n) for i in range(n)]
    mats = {'dunes': lambda: sand(), 'mountains': lambda: layered('mountain', '#3d4a28', '#5d5648', '#5a5550', '#eef3fa', sizes=(tall * .22, tall * .42)),
            'canyon': lambda: layered('canyon', '#a0603a', '#b8703f', '#a4532c', sizes=(tall * .5, tall)), 'island': lambda: layered('island', '#5c6f33', '#4b5a2c', '#6a6258', water=.2, sizes=(tall * .5, tall))}
    return mesh_object(kind, v, f, mat or mats.get(kind, lambda: layered(kind, '#56682f', '#6b6a3a', '#6a6054', sizes=(tall * .6, tall * 2)))(), smooth=True), at


def sand(name='sand', colour='#cf9a5e', ripple=1.0):
    m, t, p, _ = material(name)
    pos = t.add('ShaderNodeNewGeometry').outputs['Position']
    warp = t.add('ShaderNodeVectorMath', {0: pos, 1: t.add('ShaderNodeVectorMath', {0: t.noise(pos, .35, 5, .5, 0, 'Color'), 'Scale': 2.2}, operation='SCALE').outputs[0]}, operation='ADD').outputs[0]
    wave = t.add('ShaderNodeTexWave', {'Vector': warp, 'Scale': 1.5, 'Distortion': 1.2, 'Detail': 3.0}, wave_profile='SAW').outputs[1]
    fine = t.noise(pos, 160, 3, .7)
    dark = tuple(c * .62 for c in rgb(colour)[:3]) + (1,)
    t.l.new(t.mix(t.ramp(t.noise(pos, .25, 7), [(.35, 0.0), (.65, 1.0)]), dark, colour), p.inputs['Base Color'])
    p.inputs['Roughness'].default_value = .85
    t.l.new(t.bump(t.math('ADD', t.math('MULTIPLY', wave, ripple), t.math('MULTIPLY', fine, .15)), .5, .035), p.inputs['Normal'])
    return m


def ocean(size=160, wave=1.2, wind=12, choppy=1.1, foam=0.35, colour='#06303c', level=0.0, detail=13, seed=1):
    """A moving sea. wave: height in metres (0.1 a calm lake, 1.2 open sea, 4 a storm)."""
    s = bpy.context.scene
    me = bpy.data.meshes.new('ocean')
    o = link(bpy.data.objects.new('ocean', me))
    o.location = (0, 0, level)
    m = o.modifiers.new('ocean', 'OCEAN')
    m.geometry_mode, m.repeat_x, m.repeat_y = 'GENERATE', max(1, round(size / 50)), max(1, round(size / 50))
    m.spatial_size, m.resolution, m.viewport_resolution = 50, detail, detail
    m.wave_scale, m.wind_velocity, m.choppiness, m.random_seed, m.wave_scale_min = wave, wind, choppy, seed, .02
    m.use_normals = False
    if foam:
        m.use_foam, m.foam_layer_name, m.foam_coverage = True, 'foam', foam - .3
    for f in (s.frame_start, s.frame_end):
        m.time = 3 + f / s.render.fps * .9
        m.keyframe_insert('time', frame=f)
    k = m.repeat_x * 25
    o.location = (-k + 25, -k + 25, level)
    mt, t, p, _ = material('sea')
    pos = t.add('ShaderNodeNewGeometry').outputs['Position']
    white = t.add('ShaderNodeAttribute', attribute_name='foam').outputs['Fac'] if foam else None
    face = t.add('ShaderNodeLayerWeight', {'Blend': .35}).outputs['Facing']
    col = t.mix(face, colour, '#0f6a70')
    p.inputs['Roughness'].default_value, p.inputs['IOR'].default_value = .04, 1.33
    p.inputs['Specular IOR Level'].default_value = .5
    if white is not None:
        lace = t.math('MULTIPLY', t.ramp(white, [(.05, 0.0), (.5, 1.0)]), t.ramp(t.noise(pos, 2.2, 10, .7), [(.42, 0.0), (.6, 1.0)]))
        col = t.mix(lace, col, '#e9f4f4')
        t.l.new(t.math('ADD', .04, t.math('MULTIPLY', lace, .7)), p.inputs['Roughness'])
    t.l.new(col, p.inputs['Base Color'])
    t.l.new(t.bump(t.noise(pos, 3.2, 8, .65), .25, .05), p.inputs['Normal'])
    me.materials.append(mt)
    for poly in me.polygons:
        poly.use_smooth = True
    return o


def bark(name='bark', colour='#5a4433'):
    m, t, p, _ = material(name)
    v = t.coords('Object', (6, 6, 1.1))
    n = t.noise(v, 3, 10, .65, .6)
    dark = tuple(c * .25 for c in rgb(colour)[:3]) + (1,)
    t.l.new(t.mix(t.ramp(n, [(.36, 0.0), (.62, 1.0)]), dark, colour), p.inputs['Base Color'])
    p.inputs['Roughness'].default_value = .92
    t.l.new(t.bump(n, 1.0, .04), p.inputs['Normal'])
    return m


def leaf_material(name='leaf', colour='#4f7a24', other='#8a9a2c'):
    m, t, p, out = material(name)
    pick = t.add('ShaderNodeObjectInfo').outputs['Random']
    col = t.mix(pick, colour, other)
    t.l.new(col, p.inputs['Base Color'])
    p.inputs['Roughness'].default_value = .45
    tr = t.add('ShaderNodeBsdfTranslucent', {'Color': t.mix(.35, col, '#c8e040')})
    t.l.new(t.add('ShaderNodeMixShader', {0: .42, 1: p.outputs[0], 2: tr.outputs[0]}).outputs[0], out.inputs['Surface'])
    return m


def _limbs(height, spread, levels, rnd, kind):
    """Branches as chains of (position, radius)."""
    chains, tips = [], []

    def grow(p, d, length, radius, level):
        chain, n = [(p.copy(), radius)], 7 if level == 0 else 5
        for i in range(n):
            bend = Vector((rnd.gauss(0, 1), rnd.gauss(0, 1), rnd.gauss(0, .5))) * (.05 if level == 0 else .16)
            d = (d + bend + Vector((0, 0, .10 if level else .02))).normalized()
            p = p + d * length / n
            r = radius * (1 - .62 * (i + 1) / n)
            chain.append((p.copy(), r))
            if level < levels and (i >= (2 if level == 0 else 1)):
                for _ in range(2 if level == 0 else rnd.choice((1, 1, 2))):
                    a = rnd.uniform(0, TAU)
                    side = d.orthogonal().normalized()
                    side = Matrix.Rotation(a, 3, d) @ side
                    out = (d * rnd.uniform(.25, .7) + side * spread).normalized()
                    grow(p.copy(), out, length * rnd.uniform(.45, .68) * (1 - .35 * i / n if level == 0 else 1), r * rnd.uniform(.5, .7), level + 1)
            if level >= levels - 1:
                tips.append((p.copy(), d.copy()))
        chains.append(chain)
    grow(Vector((0, 0, -.1)), Vector((0, 0, 1)), height * (.62 if kind == 'broad' else .9), height * .030, 0)
    return chains, tips


def tree(kind='broad', height=7.0, seed=1, leaves=None, bark_=None, density=1.0, parent=None):
    """A tree from a seed: 'broad', 'pine', 'palm', 'blossom', 'autumn' or 'bare'. Make a few, then plant() many copies."""
    rnd = random.Random(seed * 101 + 7)
    root = empty(f'{kind} tree')
    if parent:
        root.parent = parent
    wood = bark_ or bpy.data.materials.get('bark') or bark()
    colours = {'broad': ('#3f6b1e', '#7d942c'), 'pine': ('#1f3d22', '#3c5a2c'), 'palm': ('#3d6b22', '#7a9434'), 'blossom': ('#f3a8c0', '#ffe3ea'), 'autumn': ('#c2410c', '#eab308'), 'bare': ('#4f7a24', '#8a9a2c')}[kind]
    green = leaves or bpy.data.materials.get(f'{kind} leaf') or leaf_material(f'{kind} leaf', *colours)
    if kind == 'pine':
        chains, tips = [[(Vector((0, 0, height * k / 8 - .1)), height * .022 * (1 - k / 8.4)) for k in range(9)]], []
        z = height * .13
        while z < height * .98:
            reach = (1 - z / height) ** .85 * height * .27 + .08
            for k in range(rnd.randint(7, 10)):
                a = rnd.uniform(0, TAU)
                d = Vector((math.cos(a), math.sin(a), rnd.uniform(-.25, .05)))
                q = [Vector((0, 0, z)) + d * reach * f + Vector((0, 0, -.10 * reach * f * f * 2)) for f in (0, .35, .7, 1)]
                chains.append([(p, height * .004 * (1.2 - f)) for p, f in zip(q, (0, .35, .7, 1))])
                tips += [(q[0].lerp(q[3], f) + Vector((0, 0, -.10 * reach * f * f * 2 * .5)), d) for f in [(i + 1) / max(3, int(reach * 9)) for i in range(max(3, int(reach * 9)))]]
            z += height * .028 + .06
    elif kind == 'palm':
        lean = Vector((rnd.uniform(-.2, .2), rnd.uniform(-.2, .2), 1))
        chains, tips = [[(Vector((lean.x * height * (k / 9) ** 2, lean.y * height * (k / 9) ** 2, height * k / 9 - .1)), height * .022 * (1.25 - .5 * k / 9)) for k in range(10)]], []
        top = chains[0][-1][0]
        fv, ff = [], []
        for k in range(20):
            a, up, ln = TAU * k / 20 + rnd.uniform(-.15, .15), rnd.uniform(.1, 1.1), height * rnd.uniform(.30, .40)
            d, side = Vector((math.cos(a), math.sin(a), 0)), Vector((-math.sin(a), math.cos(a), 0))
            for i in range(26):
                f = .10 + .9 * i / 26
                c = top + d * ln * f * math.cos(up * .4) + Vector((0, 0, ln * (up * f - 1.25 * f * f)))
                w = ln * .24 * math.sin(math.pi * min(1, f * .9 + .08)) ** .7
                for sgn in (-1, 1):
                    b = len(fv)
                    fv += [tuple(c), tuple(c + d * .02 * ln + Vector((0, 0, .01))), tuple(c + side * sgn * w + d * w * .7 + Vector((0, 0, -w * .5)))]
                    ff.append((b, b + 1, b + 2))
        mesh_object('fronds', fv, ff, green, parent=root)
    else:
        chains, tips = _limbs(height, 1.0 if kind != 'bare' else .8, 3, rnd, 'broad')
    cu = bpy.data.curves.new('limbs', 'CURVE')
    cu.dimensions, cu.bevel_depth, cu.bevel_resolution, cu.use_fill_caps = '3D', 1.0, 2, True
    for ch in chains:
        sp = cu.splines.new('POLY')
        sp.points.add(len(ch) - 1)
        for q, (p, r) in zip(sp.points, ch):
            q.co, q.radius = (*p, 1), max(.004, r)
        sp.use_smooth = True
    cu.materials.append(wood)
    link(bpy.data.objects.new('limbs', cu), root)
    if kind in ('bare', 'palm') or not tips:
        return root
    if kind == 'pine':
        # A sprig: needles on both sides of a twig.
        v, f = [], []
        for i in range(34):
            y, a = .34 * i / 34, i * 2.4
            r = .085 * (1 - .5 * i / 34)
            b = len(v)
            v += [(0, y, 0), (.003, y + .006, 0), (math.cos(a) * r, y + r * .8, math.sin(a) * r * .8)]
            f.append((b, b + 1, b + 2))
        bit = [mesh_object('sprig', v, f, green)]
        places = [(p, (rnd.uniform(-.5, .1), rnd.uniform(-.4, .4), math.atan2(d.y, d.x) - math.pi / 2 + rnd.uniform(-.9, .9)), rnd.uniform(.8, 1.5) * (height / 8) ** .4) for p, d in tips for _ in range(max(1, round(3 * density)))]
    else:
        bit = []
        for k in range(4):
            v, f = [], []
            for _ in range(11):
                c, a, tilt = Vector((rnd.gauss(0, .12), rnd.gauss(0, .12), rnd.gauss(0, .10))), rnd.uniform(0, TAU), rnd.uniform(-.9, .5)
                L, W = rnd.uniform(.07, .12), rnd.uniform(.022, .034)
                if kind == 'blossom':
                    L, W = .045, .024
                d = Vector((math.cos(a) * math.cos(tilt), math.sin(a) * math.cos(tilt), math.sin(tilt)))
                sd = d.cross(Vector((rnd.gauss(0, .5), rnd.gauss(0, .5), 1))).normalized() * W
                b = len(v)
                v += [tuple(c), tuple(c + d * L * .45 + sd), tuple(c + d * L), tuple(c + d * L * .45 - sd)]
                f.append((b, b + 1, b + 2, b + 3))
            bit.append(mesh_object('leaves', v, f, green))
        places = [(p + Vector((rnd.gauss(0, .16), rnd.gauss(0, .16), rnd.gauss(0, .12))) * height / 7, [rnd.uniform(0, TAU) for _ in range(3)], rnd.uniform(.9, 1.7) * (height / 7) ** .5) for p, _ in tips for _ in range(max(1, round(5 * density)))]
    scatter('foliage', collection_of('foliage bits', bit), places, root)
    return root


def plant(kinds, places, seed=2):
    """Copies of trees or any built groups at [(x, y, z), ...], each turned and scaled a little. They share memory."""
    rnd = random.Random(seed)
    groups = []
    for o in kinds:
        c = bpy.data.collections.new(o.name)
        stack = [o]
        while stack:
            q = stack.pop()
            stack += list(q.children)
            for old in list(q.users_collection):
                old.objects.unlink(q)
            c.objects.link(q)
        o.location = (0, 0, 0)
        groups.append(c)
    made = []
    for p in places:
        e = bpy.data.objects.new('plant', None)
        e.instance_type, e.instance_collection = 'COLLECTION', rnd.choice(groups)
        link(e)
        k = rnd.uniform(.75, 1.3)
        e.location, e.rotation_euler, e.scale = p, (0, 0, rnd.uniform(0, TAU)), (k, k, k * rnd.uniform(.9, 1.12))
        made.append(e)
    return made


def stand(at, x, y, eye=1.65):
    """A point at eye height above the ground: for cameras and targets on terrain()."""
    return (x, y, at(x, y) + eye)


def spots(count, area_, at=None, keep=None, gap=0.0, seed=4):
    """Random places on the ground inside (x0, y0, x1, y1). keep(x, y) says which are allowed, e.g. to leave a path."""
    rnd, out = random.Random(seed), []
    for _ in range(count * 12):
        if len(out) >= count:
            break
        x, y = rnd.uniform(area_[0], area_[2]), rnd.uniform(area_[1], area_[3])
        if (keep and not keep(x, y)) or gap and any((x - q[0]) ** 2 + (y - q[1]) ** 2 < gap * gap for q in out):
            continue
        out.append((x, y, at(x, y) if at else 0.0))
    return out


def grass(places, height=0.35, colour='#5f8428', tip='#b9b85a', flowers=0.0, wind=1.0, parent=None):
    """Tufts at places from spots(); 20,000 fill a meadow near the camera. flowers: share of tufts with a bloom."""
    m = leaf_material('grass', colour, tip)
    rnd = random.Random(8)

    def tuft(k, bloom=None):
        v, f, idx = [], [], []
        for _ in range(16):
            a, r, h, lean = rnd.uniform(0, TAU), rnd.uniform(0, .07), height * rnd.uniform(.5, 1.15), rnd.uniform(.1, .5) * height
            b, d, s = Vector((math.cos(a) * r, math.sin(a) * r, 0)), Vector((math.cos(a), math.sin(a), 0)), Vector((-math.sin(a), math.cos(a), 0)) * .0045
            n = len(v)
            v += [tuple(b - s), tuple(b + s), tuple(b + d * lean * .3 + Vector((0, 0, h * .6)) + s * .8), tuple(b + d * lean * .3 + Vector((0, 0, h * .6)) - s * .8), tuple(b + d * lean + Vector((0, 0, h)))]
            f += [(n, n + 1, n + 2, n + 3), (n + 3, n + 2, n + 4)]
            idx += [0, 0]
        if bloom:
            top, n = Vector((0, 0, height * 1.15)), len(v)
            v += [tuple(top)] + [tuple(top + Vector((math.cos(TAU * i / 12), math.sin(TAU * i / 12), .25)) * (.024 if i % 2 else .010)) for i in range(12)]
            f += [(n, n + 1 + i, n + 1 + (i + 1) % 12) for i in range(12)]
            idx += [1] * 12
        o = mesh_object('tuft', v, f, m)
        if bloom:
            o.data.materials.append(bloom)
            o.data.polygons.foreach_set('material_index', idx)
        return o
    pieces = collection_of('tufts', [tuft(k) for k in range(5)])
    pts = [(p, (rnd.gauss(0, .08) * wind, rnd.gauss(.06, .08) * wind, rnd.uniform(0, TAU)), rnd.uniform(.6, 1.35)) for p in places]
    cut = int(len(pts) * (1 - flowers))
    out = [scatter('grass', pieces, pts[:cut] or pts[:1], parent)]
    if flowers:
        blooms = [surface(f'bloom {c}', c, .5, vary=.05, through=.4) for c in ('#f7f4ff', '#f6c21c', '#d8407a', '#7a5ce0')]
        out.append(scatter('flowers', collection_of('blooms', [tuft(9, b) for b in blooms]), pts[cut:], parent))
    return out

# ---------------------------------------------------------------- towns and rooms

def facade(name='facade', wall='#8a8f96', glass_='#1a2733', lit=0.35, warm='#ffc06a', cell=(3.0, 3.3), window=(.62, .56), power=1.5):
    """Walls with rows of windows, some lit, on any upright box: windows follow the world, so buildings need no unwrapping."""
    m, t, p, out = material(name)
    geo = t.add('ShaderNodeNewGeometry')
    q = t.add('ShaderNodeSeparateXYZ', {0: geo.outputs['Position']})
    nn = t.add('ShaderNodeSeparateXYZ', {0: geo.outputs['Normal']})
    sidex = t.math('GREATER_THAN', t.math('ABSOLUTE', nn.outputs[0]), .5)
    along = t.math('ADD', t.math('MULTIPLY', q.outputs[1], sidex), t.math('MULTIPLY', q.outputs[0], t.math('SUBTRACT', 1.0, sidex)))
    u, v = t.math('DIVIDE', along, cell[0]), t.math('DIVIDE', q.outputs[2], cell[1])
    fu, fv = t.math('ABSOLUTE', t.math('SUBTRACT', t.math('FRACT', u), .5)), t.math('ABSOLUTE', t.math('SUBTRACT', t.math('FRACT', v), .5))
    pane = t.math('MULTIPLY', t.math('LESS_THAN', fu, window[0] / 2), t.math('LESS_THAN', fv, window[1] / 2))
    pane = t.math('MULTIPLY', pane, t.math('LESS_THAN', t.math('ABSOLUTE', nn.outputs[2]), .5))
    bar = t.math('MULTIPLY', t.math('GREATER_THAN', fu, .012), t.math('LESS_THAN', fu, 9))
    pane = t.math('MULTIPLY', pane, bar)
    face = t.math('ADD', t.math('MULTIPLY', t.math('FLOOR', t.math('DIVIDE', q.outputs[0], 7.7)), sidex), t.math('MULTIPLY', t.math('FLOOR', t.math('DIVIDE', q.outputs[1], 7.7)), t.math('SUBTRACT', 1.0, sidex)))
    cellid = t.add('ShaderNodeCombineXYZ', {0: t.math('FLOOR', u), 1: t.math('FLOOR', v), 2: t.math('ADD', face, t.math('MULTIPLY', sidex, 91.0))}).outputs[0]
    r = t.add('ShaderNodeTexWhiteNoise', {'Vector': cellid})
    on = t.math('MULTIPLY', pane, t.math('LESS_THAN', r.outputs[0], lit))
    dirt = t.noise(t.add('ShaderNodeMapping', {'Vector': geo.outputs['Position'], 'Scale': (.5, .5, .08)}).outputs[0], 1.5, 8)
    dark = tuple(c * .5 for c in rgb(wall)[:3]) + (1,)
    col = t.mix(pane, t.mix(dirt, dark, wall), glass_)
    t.l.new(col, p.inputs['Base Color'])
    t.l.new(t.math('SUBTRACT', .8, t.math('MULTIPLY', pane, .74)), p.inputs['Roughness'])
    tone = t.mix(t.add('ShaderNodeSeparateColor', {0: r.outputs[1]}).outputs[1], warm, '#cfe2ff')
    # Rooms differ in brightness, and curtains darken part of each window.
    curtain = t.math('MULTIPLY', t.ramp(t.math('ADD', fv, t.math('MULTIPLY', t.noise(geo.outputs['Position'], 1.6, 5), .5)), [(.15, 1.0), (.6, .25)]), t.ramp(t.noise(geo.outputs['Position'], .9, 4, .7), [(.38, .25), (.62, 1.0)]))
    t.l.new(tone, p.inputs['Emission Color'])
    t.l.new(t.math('MULTIPLY', t.math('MULTIPLY', on, curtain), t.math('MULTIPLY', t.add('ShaderNodeSeparateColor', {0: r.outputs[1]}).outputs[2], power)), p.inputs['Emission Strength'])
    t.l.new(t.bump(t.math('SUBTRACT', 1.0, pane), .8, .12), p.inputs['Normal'])
    return m


def tower(name, w, d, h, mat, roof=None, rnd=random, parent=None):
    """One building with setbacks, ledges and roof machinery."""
    root = empty(name)
    if parent:
        root.parent = parent
    z, k = 0.0, 1.0
    for share in ((1,) if h < 18 or rnd.random() < .4 else (.62, .38) if rnd.random() < .6 else (.5, .3, .2)):
        s = h * share
        box('block', (w * k, d * k, s), (0, 0, z + s / 2), mat, .05, root)
        z += s
        box('ledge', (w * k + .5, d * k + .5, .5), (0, 0, z), roof or mat, .04, root)
        k *= rnd.uniform(.66, .85)
    for _ in range(rnd.randint(2, 5)):
        s = rnd.uniform(1, 2.6)
        box('machine', (s, s * rnd.uniform(.6, 1.4), rnd.uniform(.8, 2.2)), (rnd.uniform(-.3, .3) * w * k, rnd.uniform(-.3, .3) * d * k, z + .9), roof or mat, .05, root)
    if h > 45:
        cine.lathe('mast', [(.3, 0), (.16, h * .08), (.05, h * .16)], roof or mat, 8, parent=root).location = (0, 0, z)
    return root


class Heap:
    """Hundreds of small things as one object: far quicker to build and render than separate ones."""

    def __init__(self):
        self.v, self.f, self.m, self.mats = [], [], [], []

    def _add(self, v, f, mat):
        k = len(self.v)
        if mat not in self.mats:
            self.mats.append(mat)
        self.v += v
        self.f += [tuple(i + k for i in q) for q in f]
        self.m += [self.mats.index(mat)] * len(f)

    def box(self, size, at, mat, edge=.006):
        """A box with its edges cut, centred at `at`."""
        x, y, z = (s / 2 for s in size)
        e = min(edge, x * .4, y * .4, z * .4)
        v = [(sx * (x - (e if a != 0 else 0)) + at[0], sy * (y - (e if a != 1 else 0)) + at[1], sz * (z - (e if a != 2 else 0)) + at[2]) for sx in (-1, 1) for sy in (-1, 1) for sz in (-1, 1) for a in range(3)]
        c = lambda i, j, k, a: (i * 4 + j * 2 + k) * 3 + a
        f = [(c(0, 0, 0, 0), c(0, 0, 1, 0), c(0, 1, 1, 0), c(0, 1, 0, 0)), (c(1, 0, 0, 0), c(1, 1, 0, 0), c(1, 1, 1, 0), c(1, 0, 1, 0)),
             (c(0, 0, 0, 1), c(1, 0, 0, 1), c(1, 0, 1, 1), c(0, 0, 1, 1)), (c(0, 1, 0, 1), c(0, 1, 1, 1), c(1, 1, 1, 1), c(1, 1, 0, 1)),
             (c(0, 0, 0, 2), c(0, 1, 0, 2), c(1, 1, 0, 2), c(1, 0, 0, 2)), (c(0, 0, 1, 2), c(1, 0, 1, 2), c(1, 1, 1, 2), c(0, 1, 1, 2))]
        for i in (0, 1):
            for j in (0, 1):
                f += [(c(i, j, 0, 0), c(i, j, 0, 1), c(i, j, 1, 1), c(i, j, 1, 0)), (c(i, 0, j, 0), c(i, 0, j, 2), c(i, 1, j, 2), c(i, 1, j, 0)), (c(0, i, j, 1), c(0, i, j, 2), c(1, i, j, 2), c(1, i, j, 1))]
        f += [tuple(c(i, j, k, a) for a in range(3)) for i in (0, 1) for j in (0, 1) for k in (0, 1)]
        self._add(v, f, mat)

    def round(self, profile, at, mat, cut=12):
        """A turned shape from [(radius, height), ...], standing at `at`."""
        v = [(at[0] + math.cos(TAU * k / cut) * r_, at[1] + math.sin(TAU * k / cut) * r_, at[2] + z) for r_, z in profile for k in range(cut)]
        self._add(v, [(i * cut + k, i * cut + (k + 1) % cut, (i + 1) * cut + (k + 1) % cut, (i + 1) * cut + k) for i in range(len(profile) - 1) for k in range(cut)], mat)

    def done(self, name, parent=None):
        o = mesh_object(name, self.v, self.f, self.mats[0], parent=parent)
        for m in self.mats[1:]:
            o.data.materials.append(m)
        o.data.polygons.foreach_set('material_index', self.m)
        bm = bmesh.new()
        bm.from_mesh(o.data)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bm.to_mesh(o.data)
        bm.free()
        return o


def _window(w, h, frame, glass_, curtain, lights, deep=.16, bars=(1, 1)):
    """Window units, one per kind of room behind them: dark, curtained, or lit in different colours."""
    made = []
    for k, light in enumerate(lights):
        root = empty(f'window {k}', (0, 0, 0))
        parts = []
        t = .055
        for x in (-w / 2 + t / 2, w / 2 - t / 2):
            parts.append(box('jamb', (t, .07, h), (x, deep, 0), frame, .006))
        for z in (-h / 2 + t / 2, h / 2 - t / 2):
            parts.append(box('rail', (w, .07, t), (0, deep, z), frame, .006))
        for i in range(bars[0]):
            parts.append(box('mullion', (.04, .06, h), ((i + 1) / (bars[0] + 1) * w - w / 2, deep, 0), frame, .004))
        for i in range(bars[1]):
            parts.append(box('bar', (w, .06, .05), (0, deep, h * .5 - (i + 1) / (bars[1] + 1) * h * .82), frame, .004))
        parts.append(box('pane', (w - t, .006, h - t), (0, deep + .012, 0), glass_, 0))
        n = 24
        if k % 3 != 0:  # Curtains, half drawn.
            wide = w * (.24 if k % 2 else .48)
            for g in ((-1, 1) if k % 2 else (1,)):
                v = [(g * (w / 2 - wide * i / n), deep + .14 + .02 * math.sin(i * 1.9 + k), z) for z in (-h / 2, h / 2) for i in range(n + 1)]
                parts.append(mesh_object('curtain', v, [(i, i + 1, n + 2 + i, n + 1 + i) for i in range(n)], curtain, smooth=True))
        # The room: three walls and a lamp, so the view shifts as the camera passes.
        room_ = surface(f'room {k}', ('#8a7a66', '#6f7a80', '#94846e', '#7a6a70')[k % 4], .9)
        d, e = 2.6, .5
        v = [(-w / 2 - e, deep + .02, -h / 2 - .5), (w / 2 + e, deep + .02, -h / 2 - .5), (w / 2 + e, deep + d, -h / 2 - .5), (-w / 2 - e, deep + d, -h / 2 - .5), (-w / 2 - e, deep + .02, h / 2 + .4), (w / 2 + e, deep + .02, h / 2 + .4), (w / 2 + e, deep + d, h / 2 + .4), (-w / 2 - e, deep + d, h / 2 + .4)]
        parts.append(mesh_object('room', v, [(0, 1, 2, 3), (7, 6, 5, 4), (3, 2, 6, 7), (1, 5, 6, 2), (0, 3, 7, 4)], room_))
        if light:
            parts.append(box('ceiling lamp', (.5, .5, .05), (.1 * (k % 3 - 1), deep + 1.2, h / 2 + .3), glow(f'room lamp {k}', light, 14), .02))
            parts.append(box('shelf', (w * .5, .25, h * .8), (w * .2 * (1 if k % 2 else -1), deep + d - .15, -h * .15), room_, .01))
        # One mesh with many materials can be placed thousands of times.
        for o in parts:
            o.select_set(False)
        dg = bpy.context.evaluated_depsgraph_get()
        bm, mats = bmesh.new(), []
        for o in parts:
            dg.update()
            me = bpy.data.meshes.new_from_object(o.evaluated_get(dg))
            me.transform(o.matrix_world if o.matrix_world.translation.length else Matrix.Translation(o.location))
            m = o.data.materials[0]
            if m not in mats:
                mats.append(m)
            first = len(bm.faces)
            bm.from_mesh(me)
            bm.faces.ensure_lookup_table()
            for f in bm.faces[first:]:
                f.material_index = mats.index(m)
        me = bpy.data.meshes.new(f'window {k}')
        bm.to_mesh(me)
        bm.free()
        for m in mats:
            me.materials.append(m)
        for o in parts:
            bpy.data.objects.remove(o)
        bpy.data.objects.remove(root)
        made.append(link(bpy.data.objects.new(f'window {k}', me)))
    return made


def building(width=14.0, depth=12.0, floors=5, wall='red_brick_03', trim='#cfc6b4', bay=2.35, storey=3.3, window=(1.15, 1.75), shop=True, lit=.35, name='building', sign=None, parent=None, seed=1):
    """A town house whose front faces -y, for the camera to walk past: walls with real openings, window frames, glass and rooms
    behind it, sills, a cornice, pipes, and a shop below. wall: a scanned material of the library, or any material."""
    import library
    rnd = random.Random(seed)
    root = empty(name)
    if parent:
        root.parent = parent
    stone_ = bpy.data.materials.get(f'trim {trim}') or cine.stone(f'trim {trim}', trim, tuple_hex(trim, .45), tuple_hex(trim, 1.1), 3, .5, .75)
    dark = bpy.data.materials.get('painted iron') or surface('painted iron', '#1c1f22', .45, .6, vary=.1)
    if isinstance(wall, str):
        skin_ = (bpy.data.materials.get(wall) or library.material(wall, 2.0, vary=False)) if library.has(wall) else (bpy.data.materials.get('brick') or tiles('brick', '#8a4a36', '#6d3527', '#b8aa98', (.22, .075), .85, .5, .006))
    else:
        skin_ = wall
    base = 4.2 if shop else 0.0
    h = base + floors * storey + .5
    n = max(1, int((width - .8) / bay))
    pitch = width / n
    # The front: a sheet of wall with holes, thick at the edges.
    xs, zs = [-width / 2], [base]
    for i in range(n):
        c = -width / 2 + (i + .5) * pitch
        xs += [c - window[0] / 2, c + window[0] / 2]
    xs.append(width / 2)
    for j in range(floors):
        zs += [base + j * storey + .95, base + j * storey + .95 + window[1]]
    zs.append(h)
    v, f, deep = [], [], .16
    for i in range(len(xs) - 1):
        for j in range(len(zs) - 1):
            x0, x1, z0, z1 = xs[i], xs[i + 1], zs[j], zs[j + 1]
            k = len(v)
            if i % 2 and j % 2:  # An opening: only its four reveals.
                v += [(x0, 0, z0), (x1, 0, z0), (x1, 0, z1), (x0, 0, z1), (x0, deep, z0), (x1, deep, z0), (x1, deep, z1), (x0, deep, z1)]
                f += [(k, k + 4, k + 5, k + 1), (k + 1, k + 5, k + 6, k + 2), (k + 2, k + 6, k + 7, k + 3), (k + 3, k + 7, k + 4, k)]
            else:
                v += [(x0, 0, z0), (x1, 0, z0), (x1, 0, z1), (x0, 0, z1)]
                f.append((k, k + 1, k + 2, k + 3))
    k = len(v)
    v += [(-width / 2, 0, 0), (width / 2, 0, 0), (width / 2, depth, 0), (-width / 2, depth, 0), (-width / 2, 0, h), (width / 2, 0, h), (width / 2, depth, h), (-width / 2, depth, h)]
    f += [(k + 1, k + 2, k + 6, k + 5), (k + 2, k + 3, k + 7, k + 6), (k + 3, k, k + 4, k + 7), (k + 4, k + 5, k + 6, k + 7)]
    front = mesh_object('walls', v, f, skin_, parent=root)
    library.unwrap(front)
    # Windows
    units = bpy.data.collections.get(f'windows {window}')
    if units is None:
        pane = glass('window pane', '#e8f2f4', .0, thin=True)
        units = collection_of(f'windows {window}', _window(window[0], window[1], surface('window paint', '#d9d4c8', .5, vary=.06), pane, surface('net curtain', '#e6e0d2', .9, vary=.04, through=.6), (None, None, None, '#ffb46a', '#ffd9a0', '#ff9c50', '#e8f0ff', '#ffc88a')))
        units.name = f'windows {window}'
    dark_ones, lit_ones = [0, 1, 2], [3, 4, 5, 6, 7]
    spots_, picks, heap = [], [], Heap()
    for i in range(n):
        for j in range(floors):
            c = (-width / 2 + (i + .5) * pitch, 0, base + j * storey + .95 + window[1] / 2)
            spots_.append((c, (0, 0, 0), 1))
            picks.append(rnd.choice(lit_ones if rnd.random() < lit else dark_ones))
            heap.box((window[0] + .26, .26, .09), (c[0], -.05, base + j * storey + .91), stone_, .012)
            heap.box((window[0] + .34, .10, .22), (c[0], -.03, base + j * storey + .95 + window[1] + .11), stone_, .012)
            if rnd.random() < .10:
                heap.box((.72, .34, .46), (c[0], -.24, base + j * storey + .62), bpy.data.materials.get('cooler') or surface('cooler', '#b8b6ae', .6, vary=.1), .02)
    o = scatter('windows', units, spots_, root)
    o.data.attributes['pick'].data.foreach_set('value', picks)
    for z, out, tall in ((h - .25, .42, .34), (h - .58, .22, .16), (base + .02, .20, .26)):
        heap.box((width + out * .8, out * 2, tall), (0, 0, z), stone_, .03)
    for i in range(int(width / .55)):
        heap.box((.13, .26, .22), (-width / 2 + .3 + i * .55, -.18, h - .62), stone_, .02)
    pipe = cine.lathe('pipe', [(.055, 0), (.055, h - .6)], dark, 14, parent=root)
    pipe.location = (width / 2 - .22, -.09, .1)
    if shop:
        inside = glow(f'shop light {seed}', rnd.choice(('#ffd9a0', '#ffe9c8', '#d8ecff')), 9)
        box('fascia', (width - .3, .22, .62), (0, -.08, base - .42), surface(f'fascia {seed}', rnd.choice(('#1d3a34', '#3a1c1c', '#1c2436', '#2b2622')), .4, vary=.08), .015, root)
        wide = (width - .8) / 3
        for i in range(3):
            c = (i - 1) * wide
            door = i == 1
            for x in (c - wide / 2 + .06, c + wide / 2 - .06):
                box('post', (.12, .16, base - .75), (x, -.02, (base - .75) / 2), dark, .01, root)
            box('kick', (wide - .2, .12, .10 if door else .55), (c, 0, .05 if door else .28), dark, .01, root)
            box('head', (wide - .2, .12, .12), (c, 0, base - .82), dark, .01, root)
            box('shop pane', (wide - .22, .012, base - 1.0), (c, .02, base / 2 - .12), glass('shop glass', '#eef6f6', 0, thin=True) if not bpy.data.materials.get('shop glass') else bpy.data.materials['shop glass'], 0, root)
            if door:
                for x in (-.5, .5):
                    box('stile', (.07, .08, base - 1.1), (c + x, -.02, (base - 1) / 2), dark, .008, root)
                cine.lathe('handle', [(.014, 0), (.014, .5)], brushed('steel', '#b8bcc2') if not bpy.data.materials.get('steel') else bpy.data.materials['steel'], 12, parent=root).location = (c + .40, -.10, .95)
        rm = surface('shop wall', '#b8a88e', .85) if not bpy.data.materials.get('shop wall') else bpy.data.materials['shop wall']
        d = 5.0
        q = width / 2 - .2
        mesh_object('shop', [(-q, .06, .06), (q, .06, .06), (q, d, .06), (-q, d, .06), (-q, .06, base - .7), (q, .06, base - .7), (q, d, base - .7), (-q, d, base - .7)], [(0, 1, 2, 3), (7, 6, 5, 4), (3, 2, 6, 7), (1, 5, 6, 2), (0, 3, 7, 4)], rm, parent=root)
        for i in range(int(width / 2.4)):
            box('shop lamp', (.22, 1.6, .04), (-width / 2 + 1.4 + i * 2.4, 1.6, base - .74), inside, .01, root)
        goods = ('#7a2a22', '#22405a', '#d8cbb0', '#2f4a3a', '#b8862e', '#8a8f96', '#c8553d')
        rack = bpy.data.materials.get('shop shelf') or planks('shop shelf', '#a87c50', '#6a4526', .4, (3, .4))
        for y_, rows in ((1.0, (.55,)), (4.55, (.5, 1.05, 1.6, 2.15))):  # A low display in the window and full shelves behind.
            for z_ in rows:
                heap.box((width - 1.6, .42, .035), (0, y_, z_), rack, .004)
                x_ = -q + .8
                while x_ < q - .9:
                    w_, t_ = rnd.uniform(.05, .26), rnd.uniform(.10, .42)
                    c_ = rnd.choice(goods)
                    m_ = bpy.data.materials.get(f'goods {c_}') or surface(f'goods {c_}', c_, .5)
                    if rnd.random() < .3:
                        heap.round([(0, 0), (w_ * .4, 0), (w_ * .45, t_ * .6), (w_ * .2, t_ * .8), (w_ * .2, t_), (0, t_)], (x_ + w_ / 2, y_, z_ + .02), m_)
                    else:
                        heap.box((w_, rnd.uniform(.1, .3), t_), (x_ + w_ / 2, y_, z_ + .02 + t_ / 2), m_)
                    x_ += w_ + rnd.choice((.02, .03, .05, .25))
        if sign:
            colour = rnd.choice(('#ff3a5c', '#35d0ff', '#ffb030', '#7dff8a'))
            neon(sign, .55, colour, 14, (0, -.24, base - .43)).parent = root
    heap.done('details', root)
    return root


def tuple_hex(colour, k):
    """A darker or lighter hex colour."""
    c = colour.lstrip('#')
    return '#' + ''.join(f'{min(255, int(int(c[i:i + 2], 16) * k)):02x}' for i in (0, 2, 4))


def street(length=90.0, road=8.0, walk=3.0, walls=('red_brick_03', 'plastered_wall', 'concrete_wall_008', 'brick_wall_10'), floors=(3, 6), lit=.35, wet=.0, signs=(), lamps=True, seed=2, tall_behind=True):
    """A street to stand in: the road runs along y through x = 0, with pavements, kerbs, lamps and houses on both sides."""
    import library
    rnd = random.Random(seed)
    root = empty('street')
    y0 = -14.0
    if library.has('asphalt_02'):
        rd = library.ground('asphalt_02', length + 60, .012, 2.6, None, near=16, centre=(0, 0), wet=wet)
    else:
        rd = [box('road', (length + 60, length + 60, .1), (0, length / 2, -.05), asphalt(wet=wet), 0)]
    for o in rd:
        o.parent = root
    slab_ = tiles('paving', '#8d8a84', '#7a7771', '#45433f', (.6, .6), .55 - .35 * wet, 0, .004)
    kerb = cine.stone('kerb', '#8a8780', '#3c3a37', '#aaa79f', 4, .5, .7)
    stones = Heap()
    for s in (-1, 1):
        box('pavement', (walk + 14, length, .15), (s * (road / 2 + walk / 2 + 7.15), y0 + length / 2, .075), slab_, 0, root)
        for k in range(int(length)):
            stones.box((.16, .985, .16), (s * (road / 2 + .08), y0 + .5 + k, .08), kerb, .018)
    paint = surface('road paint', '#d4d0c4', .7, vary=.35)
    for k in range(int(length / 5)):
        stones.box((.13, 2.0, .006), (0, y0 + k * 5, .013), paint, 0)
    stones.done('kerbs', root)
    signs = list(signs)
    for s in (-1, 1):
        y, i = y0, 0
        while y < y0 + length:
            w = rnd.uniform(9, 16)
            b = building(w, 12, rnd.randint(*floors), walls[(i + (s > 0) * 2) % len(walls)], rnd.choice(('#cfc6b4', '#b8b0a2', '#8f8a82')), shop=rnd.random() < .8, lit=lit, sign=signs.pop(0) if signs and y > -9 and (len(signs) % 2 == (s > 0) or i % 2) else None, parent=root, seed=seed * 100 + i + (s > 0) * 50)
            b.rotation_euler = (0, 0, math.pi / 2 if s < 0 else -math.pi / 2)  # Fronts face the road.
            b.location = (s * (road / 2 + walk), y + w / 2, .15)
            y += w + (.0 if rnd.random() < .8 else 1.2)
            i += 1
    if tall_behind:
        fc = facade('far towers', '#4a4a4e', '#1a2430', lit * .8, cell=(2.2, 3.3), window=(.6, .5), power=1.2)
        for k in range(16):
            h = rnd.uniform(35, 90)
            tower('far tower', rnd.uniform(14, 24), 18, h, fc, None, rnd, root).location = (rnd.choice((-1, 1)) * rnd.uniform(4, 90), y0 + length + rnd.uniform(20, 160), 0)
    if lamps:
        real = library.has('street_lamp_01')
        for k in range(int(length / 14)):
            for s in (-1, 1):
                at_ = (s * (road / 2 + .55), y0 + 6 + k * 14 + (7 if s > 0 else 0), .15)
                if real:
                    if k == 0 and s == -1:
                        post = library.pieces('street_lamp_01')
                        spots_ = []
                    spots_.append((at_, (0, 0, 0 if s < 0 else math.pi), 1.15))
                if lit > .2 and at_[1] < 45:
                    cine.area('lamp light', (at_[0], at_[1], 4.3), (at_[0], at_[1], 0), .3, 70, '#ffb866')
        if real:
            scatter('street lamps', post, spots_, root)
    return root


def city(blocks=(7, 9), block=26.0, street=13.0, heights=(12, 70), lit=0.35, seed=4, wet=0.4, lamps=True, cars=26, keep_middle=True):
    """Streets with buildings, pavements, lamps and cars. The camera road runs along y through x = 0. Lit windows make night work."""
    rnd = random.Random(seed)
    root = empty('city')
    walls = [facade(f'facade {i}', c, g, lit, cell=cl, window=wd) for i, (c, g, cl, wd) in enumerate((
        ('#8c8780', '#18222c', (2.8, 3.3), (.55, .55)), ('#5a4a42', '#141c24', (2.4, 3.2), (.42, .60)), ('#30363d', '#1d2c3a', (1.6, 3.6), (.90, .84)), ('#a39a8a', '#1a2028', (3.4, 3.2), (.66, .46)), ('#23272c', '#22384a', (2.0, 3.8), (.93, .90))))]
    roof = surface('roof', '#4a4a4c', .85, grain=.4, scale=1)
    pitch = block + street
    box('road', (blocks[0] * pitch + 200, blocks[1] * pitch + 200, .2), (0, blocks[1] * pitch / 2 - pitch, -.1), asphalt(wet=wet), 0, root)
    kerb = tiles('pavement', '#7d7b77', '#6d6b68', '#3a3a3a', (1.2, 1.2), .7)
    paint = surface('road paint', '#d8d6cc', .6, vary=.2)
    for i in range(-(blocks[0] // 2) - 1, blocks[0] // 2 + 1):
        for j in range(blocks[1]):
            cx, cy = (i + .5) * pitch, (j - .5) * pitch
            box('pavement', (block, block, .24), (cx, cy, .1), kerb, .04, root)
            inner = block - 5
            cols = rnd.choice(((1, 1), (2, 1), (1, 2), (2, 2), (2, 2)))
            for a in range(cols[0]):
                for b in range(cols[1]):
                    w, d = inner / cols[0], inner / cols[1]
                    h = rnd.uniform(*heights) * rnd.choice((.5, .8, 1, 1))
                    tw = tower('building', w - .3, d - .3, h, rnd.choice(walls), roof, rnd, root)
                    tw.location = (cx + (a - (cols[0] - 1) / 2) * w, cy + (b - (cols[1] - 1) / 2) * d, .2)
    dash = box('dash', (.16, 2.4, .012), (0, -900, .006), paint, 0, root)
    length = blocks[1] * pitch
    for k in range(int(length / 6)):
        copy_of(dash, (0, -pitch + k * 6, .007), parent=root)
    if lamps:
        steel, bulb = surface('lamp post', '#2a2d31', .4, .8), glow('street lamp', '#ffb866', 60)
        post = empty('lamp', (0, -900, 0))
        cine.lathe('post', [(.12, 0), (.10, .5), (.055, .7), (.045, 6)], steel, 12, parent=post)
        box('arm', (1.8, .07, .07), (.85, 0, 6), steel, .01, post)
        box('head', (.6, .22, .08), (1.6, 0, 5.96), steel, .02, post)
        box('bulb', (.5, .16, .02), (1.6, 0, 5.91), bulb, 0, post)
        for k in range(int(length / 18)):
            for side in (-1, 1):
                e = empty('lamp', (side * (street / 2 + .6), -pitch + k * 18 + (4 if side > 0 else 0), .2))
                e.rotation_euler, e.parent = (0, 0, 0 if side < 0 else math.pi), root
                for c in post.children:
                    q = c.copy()
                    link(q, e)
                if k * 18 < 110 and lit > .2:
                    cine.area('lamp light', (side * (street / 2 - 1), -pitch + k * 18, 5.8), (side * (street / 2 - 1), -pitch + k * 18, 0), .4, 90, '#ffb866')
    if cars:
        for k in range(cars):
            lane = rnd.choice((-1, 1))
            c = car(rnd.choice(('#a01818', '#e8e8ea', '#101114', '#2a4a7a', '#c0a030', '#5a5e64')), lights=lit > .2, seed=k)
            c.parent = root
            y0, v = rnd.uniform(-pitch, length - pitch), rnd.uniform(6, 11) * lane
            s = bpy.context.scene
            c.rotation_euler = (0, 0, 0 if lane > 0 else math.pi)
            secs = (s.frame_end - s.frame_start) / s.render.fps
            cine.move(c, {s.frame_start: (lane * street * .22, y0, 0), s.frame_end: (lane * street * .22, y0 + v * secs, 0)}, 'LINEAR')
    return root


def car(colour='#a01818', lights=True, seed=0):
    """A plain modern car, 4.4 m long, driving towards +y. Good at a distance; use import_model() for a hero car."""
    root = empty('car')
    paint = bpy.data.materials.get(f'paint {colour}') or surface(f'paint {colour}', colour, .28, .35, 1, .04)
    dark = bpy.data.materials.get('car glass') or surface('car glass', '#07090c', .05, 0, 1, .02)
    tyre = bpy.data.materials.get('tyre') or surface('tyre', '#0c0c0d', .85)
    rim = bpy.data.materials.get('rim') or brushed('rim', '#b0b4ba')
    # Cross-sections from tail to nose: y, half width, bottom, side top; then the cabin.
    body = [(-2.3, .80, .40, .84), (-2.15, .97, .22, 1.0), (-1.3, 1.02, .12, 1.03), (0, 1.03, .10, 1.0), (1.2, 1.01, .12, .95), (2.0, .95, .20, .82), (2.3, .76, .32, .64)]
    cabin = [(-2.1, .80, .90, 1.0), (-1.4, .82, .88, 1.46), (-.5, .81, .88, 1.60), (.3, .79, .88, 1.54), (1.3, .84, .84, .95)]
    for name, rows, mat, sub in (('body', body, paint, 2), ('cabin', cabin, dark, 2)):
        v, f = [], []
        for y, w, lo, hi in rows:
            v += [(-w * .92, y, lo), (-w, y, lo * .5 + hi * .5), (-w * .9, y, hi), (w * .9, y, hi), (w, y, lo * .5 + hi * .5), (w * .92, y, lo)]
        for i in range(len(rows) - 1):
            f += [(i * 6 + k, i * 6 + (k + 1) % 6, (i + 1) * 6 + (k + 1) % 6, (i + 1) * 6 + k) for k in range(6)]
        f += [tuple(range(6))[::-1], tuple((len(rows) - 1) * 6 + k for k in range(6))]
        o = mesh_object(name, v, f, mat, smooth=True, parent=root)
        m = o.modifiers.new('round', 'SUBSURF')
        m.levels = m.render_levels = sub
    hole = bpy.data.materials.get('wheel arch') or surface('wheel arch', '#050505', .9)
    for x in (-.79, .79):
        for y in (-1.35, 1.35):
            a = cine.lathe('arch', [(0, 0), (.40, 0), (.40, .02), (0, .02)], hole, 32, parent=root)
            a.rotation_euler, a.location = (0, math.pi / 2 if x > 0 else -math.pi / 2, 0), (x * 1.13, y, .37)
            w = cine.lathe('wheel', [(.0, -.10), (.19, -.10), (.21, -.11), (.31, -.11), (.335, -.07), (.335, .07), (.31, .11), (.21, .11), (.19, .08), (0, .08)], tyre, 32, parent=root)
            w.rotation_euler, w.location = (0, math.pi / 2, 0), (x * 1.06, y, .335)
            h = cine.lathe('hub', [(0, .10), (.05, .115), (.19, .09), (.20, .11)], rim, 20, parent=root)
            h.rotation_euler, h.location = (0, math.pi / 2 if x > 0 else -math.pi / 2, 0), (x * 1.06, y, .335)
    front = bpy.data.materials.get('headlight') or glow('headlight', '#fff2d8', 40 if lights else 1)
    back = bpy.data.materials.get('tail light') or glow('tail light', '#ff1a10', 14 if lights else 1)
    for x in (-.60, .60):
        box('headlight', (.34, .06, .09), (x, 2.06, .62), front, .02, root)
        box('tail light', (.36, .05, .09), (x, -2.17, .80), back, .02, root)
    return root


def neon(text, size=1.0, colour='#ff2a6d', strength=18, loc=(0, 0, 0), rot=(math.pi / 2, 0, 0), font=None):
    """A sign of glowing tube letters, outlined like real neon."""
    cu = bpy.data.curves.new('neon', 'FONT')
    cu.body, cu.size, cu.align_x, cu.align_y = text, size, 'CENTER', 'CENTER'
    if font:
        cu.font = bpy.data.fonts.load(font)
    cu.fill_mode, cu.bevel_depth, cu.bevel_resolution = 'NONE', size * .016, 3
    cu.materials.append(glow(f'neon {colour}', colour, strength))
    o = link(bpy.data.objects.new('neon', cu))
    o.location, o.rotation_euler = loc, rot
    return o


def room(size=(6, 5, 2.8), wall='#d9d3c7', floor=None, window=(2.6, 1.7), sun=None, open_front=True, ceiling=True, skirting=True):
    """A room with a window in the left wall (x = -size/2); the camera looks in from -y. Pair it with sky() for daylight."""
    w, d, h = size
    root = empty('room')
    plaster = surface('wall paint', wall, .85, vary=.03, grain=.25, scale=2)
    fl = box('floor', (w, d + 3, .1), (0, -1.5, -.05), floor or planks(), 0, root)
    fl.data.materials[0] = floor or fl.data.materials[0]
    box('back wall', (w + .3, .15, h), (0, d / 2 + .075, h / 2), plaster, 0, root)
    box('right wall', (.15, d + 3, h), (w / 2 + .075, -1.5, h / 2), plaster, 0, root)
    ww, wh, sill = window[0], window[1], min(.8, h - window[1] - .3)
    y0 = 0.0
    x = -w / 2 - .12
    for s, c in (((.24, d / 2 + 3 - ww / 2 + y0, h), (x, (-d / 2 - 3 + y0 - ww / 2) / 2, h / 2)), ((.24, d / 2 - ww / 2 - y0, h), (x, (d / 2 + y0 + ww / 2) / 2, h / 2)), ((.24, ww, sill), (x, y0, sill / 2)), ((.24, ww, h - sill - wh), (x, y0, (h + sill + wh) / 2))):
        box('window wall', s, c, plaster, 0, root)
    frame = surface('window frame', '#f2f0ea', .4, vary=.02)
    for yy in (y0 - ww / 2, y0, y0 + ww / 2):
        box('frame', (.08, .06, wh), (x, yy, sill + wh / 2), frame, .008, root)
    for zz in (sill, sill + wh * .62, sill + wh):
        box('frame', (.08, ww, .05), (x, y0, zz), frame, .008, root)
    box('sill', (.40, ww + .2, .04), (x + .1, y0, sill - .02), frame, .01, root)
    if ceiling:
        box('ceiling', (w + .5, d + 3, .1), (0, -1.5, h + .05), surface('ceiling', '#f0eee9', .9, vary=.02), 0, root)
    if skirting:
        box('skirting', (w, .02, .10), (0, d / 2 - .01, .05), frame, .004, root)
        box('skirting', (.02, d + 3, .10), (w / 2 - .01, -1.5, .05), frame, .004, root)
    # A portal of soft light at the window cleans up daylight.
    q = cine.area('window light', (x - .25, y0, sill + wh / 2), (0, y0, .8), max(ww, wh), sun if sun is not None else 90, '#dfeaff')
    q.data.shape, q.data.size, q.data.size_y = 'RECTANGLE', ww, wh
    return root


def furnish(kind, loc=(0, 0, 0), turn=0.0, colour=None):
    """Furniture: sofa, armchair, table, desk, chair, bed, shelf, rug, lamp, plant, frame, curtain, bowl, books, cup, laptop."""
    root = empty(kind, loc)
    root.rotation_euler = (0, 0, math.radians(turn))
    rnd = random.Random(kind + str(loc))
    wood = bpy.data.materials.get('furniture wood') or planks('furniture wood', '#9a6b42', '#54341c', .38, (4, 1.2))
    metal = bpy.data.materials.get('black metal') or surface('black metal', '#141416', .4, .8)

    def soft(name, size, at, mat, r=.09, puff=.03):
        o = box(name, size, at, mat, 0, root)
        m = o.modifiers.new('cut', 'SUBSURF')
        m.subdivision_type, m.levels, m.render_levels = 'SIMPLE', 4, 4
        b = o.modifiers.new('puff', 'CAST')
        b.factor, b.cast_type = puff * 3, 'SPHERE'
        b = o.modifiers.new('round', 'SMOOTH')
        b.factor, b.iterations = .5, 6
        for poly in o.data.polygons:
            poly.use_smooth = True
        return o

    def legs(w, d, h, r=.022, mat=None, at=0.0):
        for sx in (-1, 1):
            for sy in (-1, 1):
                q = cine.lathe('leg', [(r * .7, 0), (r, h)], mat or wood, 14, parent=root)
                q.location = (sx * (w / 2 - .06), sy * (d / 2 - .06), at)
    if kind in ('sofa', 'armchair'):
        n, m = (3 if kind == 'sofa' else 1), cloth(f'{kind} cloth', colour or '#6f7f78')
        w = .72 * n + .36
        soft('base', (w, .92, .24), (0, 0, .27), m, puff=.0)
        soft('back', (w, .24, .56), (0, .38, .62), m, puff=.01)
        for s in (-1, 1):
            soft('arm', (.20, .92, .42), (s * (w / 2 - .06), 0, .42), m, puff=.01)
        for i in range(n):
            soft('seat', (.72, .72, .20), ((i - (n - 1) / 2) * .72, -.08, .47), m)
            q = soft('cushion', (.66, .20, .46), ((i - (n - 1) / 2) * .72, .20, .73), m)
            q.rotation_euler = (-.18, 0, rnd.uniform(-.04, .04))
        legs(w, .9, .15, .02)
    elif kind in ('table', 'desk'):
        w, d, h = (1.1, .6, .40) if kind == 'table' else (1.5, .7, .74)
        box('top', (w, d, .035), (0, 0, h), wood, .008, root)
        legs(w, d, h - .02, .024, metal if kind == 'desk' else wood)
    elif kind == 'chair':
        box('seat', (.44, .43, .035), (0, 0, .45), wood, .012, root)
        legs(.46, .45, .44, .018)
        for s in (-1, 1):
            q = cine.lathe('post', [(.016, 0), (.012, .48)], wood, 12, parent=root)
            q.location, q.rotation_euler = (s * .18, .18, .46), (-.16, 0, 0)
        for z in (.62, .74, .86):
            q = box('slat', (.38, .016, .06), (0, .18 + (z - .46) * .16, z), wood, .006, root)
            q.rotation_euler = (-.16, 0, 0)
    elif kind == 'bed':
        sheet, cover_ = cloth('sheet', '#efece4'), cloth('blanket', colour or '#54687a')
        box('frame', (1.7, 2.1, .24), (0, 0, .22), wood, .02, root)
        box('head', (1.7, .07, 1.0), (0, 1.05, .55), wood, .02, root)
        soft('mattress', (1.6, 2.0, .24), (0, 0, .46), sheet, puff=.004)
        soft('blanket', (1.72, 1.35, .13), (0, -.32, .60), cover_, puff=.01)
        for s in (-1, 1):
            q = soft('pillow', (.66, .42, .17), (s * .38, .74, .66), sheet, puff=.12)
            q.rotation_euler = (.14, 0, rnd.uniform(-.1, .1))
    elif kind == 'shelf':
        for x in (-.5, .5):
            box('side', (.03, .30, 1.9), (x, 0, .95), wood, .005, root)
        for i in range(6):
            z = .06 + i * .36
            box('board', (1.0, .30, .025), (0, 0, z), wood, .004, root)
            x = -.46
            while i < 5 and x < .40:
                if rnd.random() < .12:
                    x += rnd.uniform(.08, .2)
                    continue
                t_, h = rnd.uniform(.018, .05), rnd.uniform(.19, .29)
                c = rnd.choice(('#7a2a22', '#22405a', '#d8cbb0', '#2f4a3a', '#1c1c20', '#b8862e', '#8a8f96'))
                q = box('book', (t_, rnd.uniform(.16, .22), h), (x + t_ / 2, -.02, z + .013 + h / 2), bpy.data.materials.get(f'book {c}') or surface(f'book {c}', c, .7), .003, root)
                q.rotation_euler = (0, rnd.choice((0, 0, 0, .08)), 0)
                x += t_ + .003
    elif kind == 'rug':
        soft('rug', (2.4, 1.6, .02), (0, 0, .012), cloth('rug', colour or '#a8543a', 130), puff=0)
    elif kind == 'lamp':
        cine.lathe('stand', [(0, 0), (.15, 0), (.15, .02), (.012, .03), (.010, 1.45)], metal, 32, parent=root)
        sh = cine.lathe('shade', [(.21, 1.38), (.15, 1.68), (.148, 1.68), (.207, 1.38)], surface('lamp shade', '#f0dcb8', .8, vary=.02, through=.6), 48, parent=root)
        b = cine.lathe('bulb', [(0, 1.46), (.035, 1.49), (.03, 1.54), (0, 1.56)], glow('bulb', '#ffcf8a', 90), 16, parent=root)
        return root
    elif kind == 'plant':
        cine.lathe('pot', [(0, 0), (.13, 0), (.17, .30), (.18, .31), (.165, .31), (.15, .26), (0, .26)], surface('pot', colour or '#c8b8a4', .6, grain=.2), 40, parent=root)
        m = leaf_material('house leaf', '#24521f', '#4a7a30')
        for i in range(13):
            a, up, L = i * 2.4, rnd.uniform(.8, 1.35), rnd.uniform(.45, .85)
            v = []
            for k in range(9):
                f = k / 8
                r, z = L * f * math.cos(up) + .12 * f * f, .26 + L * (f * math.sin(up) - .42 * f ** 3)
                wd = (.0 if f < .35 else math.sin(math.pi * ((f - .35) / .65) ** .7) * .10) + .004
                v += [(r, -wd, z - wd * .3), (r, 0, z), (r, wd, z - wd * .3)]
            fs = [(k * 3 + j, k * 3 + j + 1, k * 3 + j + 4, k * 3 + j + 3) for k in range(8) for j in range(2)]
            q = mesh_object('leaf', v, fs, m, smooth=True, parent=root)
            q.rotation_euler = (0, 0, a)
    elif kind == 'frame':
        box('frame', (.62, .03, .82), (0, 0, 0), metal, .005, root)
        art, t, p, _ = material(f'picture {loc}')
        v = t.coords('Object', (2.4,) * 3)
        n = t.noise(v, 1.0, 3, .4, 1.8)
        base = colour or rnd.choice(('#c8553d', '#2f6690', '#588157', '#e0a030'))
        t.l.new(t.ramp(n, [(.38, '#f2ede2'), (.45, base), (.55, '#22252a'), (.62, '#f2ede2')], 'CONSTANT'), p.inputs['Base Color'])
        box('picture', (.54, .034, .74), (0, 0, 0), art, 0, root)
    elif kind == 'curtain':
        m = surface('curtain', colour or '#e8e2d6', .85, vary=.03, through=.45)
        v = [(0 + .055 * math.sin(i * .9) * (1 + .3 * math.sin(j * .4)), i * .02, j * .12) for j in range(21) for i in range(46)]
        mesh_object('curtain', v, [(j * 46 + i, j * 46 + i + 1, (j + 1) * 46 + i + 1, (j + 1) * 46 + i) for j in range(20) for i in range(45)], m, smooth=True, parent=root)
    elif kind == 'bowl':
        cine.lathe('bowl', [(0, 0), (.06, 0), (.15, .07), (.16, .085), (.15, .083), (.06, .015), (0, .012)], surface('glaze', colour or '#2f5a6a', .15, coat=1), 48, parent=root)
    elif kind == 'books':
        z = 0.0
        for i in range(4):
            c, h = rnd.choice(('#7a2a22', '#22405a', '#d8cbb0', '#2f4a3a')), rnd.uniform(.02, .045)
            q = box('book', (.24, .17, h), (0, 0, z + h / 2), bpy.data.materials.get(f'book {c}') or surface(f'book {c}', c, .7), .004, root)
            q.rotation_euler = (0, 0, rnd.uniform(-.25, .25))
            z += h
    elif kind == 'cup':
        m = surface('ceramic', colour or '#f4f1ea', .12, coat=1, vary=.02)
        cine.lathe('cup', [(0, 0), (.028, 0), (.040, .02), (.042, .085), (.039, .085), (.037, .02), (0, .008)], m, 48, parent=root)
        bpy.ops.mesh.primitive_torus_add(major_radius=.024, minor_radius=.005, major_segments=32, minor_segments=12)
        h = bpy.context.object
        h.data.materials.append(m)
        h.parent, h.rotation_euler, h.location = root, (math.pi / 2, 0, 0), (.052, 0, .046)
        cine.lathe('coffee', [(0, .070), (.0385, .070)], surface('coffee', '#2a1408', .08, vary=0), 40, parent=root)
    elif kind == 'laptop':
        al = brushed('aluminium', '#a8abb0', .3)
        box('base', (.32, .22, .014), (0, 0, .008), al, .005, root)
        box('keys', (.27, .10, .002), (0, .035, .016), metal, .001, root)
        lid = box('lid', (.32, .008, .21), (0, .148, .112), al, .003, root)
        scr = box('screen', (.30, .002, .19), (0, .143, .112), glow('screen', colour or '#a8c8ff', 1.6), 0, root)
        for q in (lid, scr):
            q.rotation_euler = (-.26, 0, 0)
    else:
        raise ValueError(f'furnish does not know "{kind}"; build it from cine.box, cine.lathe and cine.slab')
    return root

# ---------------------------------------------------------------- space

def planet(radius=5.0, loc=(0, 0, 0), kind='earth', spin=3.0, seed=1):
    """A planet with weather and a glowing edge: 'earth', 'mars', 'gas', 'ice', 'lava' or 'moon'. Light it with one SUN."""
    root = empty(kind, loc)
    bpy.ops.mesh.primitive_uv_sphere_add(segments=192, ring_count=96, radius=radius)
    o = bpy.context.object
    bpy.ops.object.shade_smooth()
    o.parent = root
    m, t, p, _ = material(f'{kind} ground')
    v = t.add('ShaderNodeVectorMath', {0: t.coords('Object', (1 / radius,) * 3), 1: (seed * 3.1, seed * 1.7, 0)}, operation='ADD').outputs[0]
    lat = t.math('ABSOLUTE', t.add('ShaderNodeSeparateXYZ', {0: t.coords('Object', (1 / radius,) * 3)}).outputs[2])
    if kind == 'earth':
        h = t.noise(v, 1.35, 14, .58, .25)
        land = t.ramp(h, [(.512, 0.0), (.520, 1.0)])
        green = t.mix(t.ramp(t.noise(v, 2.4, 8), [(.4, 0.0), (.6, 1.0)]), '#2a4a1e', '#a88a56')
        green = t.mix(t.ramp(h, [(.60, 0.0), (.72, 1.0)]), green, '#6a5a48')
        sea = t.mix(t.ramp(h, [(.38, 0.0), (.515, 1.0)]), '#020d2a', '#0b4a6e')
        ice = t.ramp(t.math('ADD', lat, t.math('MULTIPLY', t.math('SUBTRACT', t.noise(v, 4, 8), .5), .16)), [(.86, 0.0), (.90, 1.0)])
        t.l.new(t.mix(ice, t.mix(land, sea, green), '#eef4fa'), p.inputs['Base Color'])
        t.l.new(t.math('ADD', .28, t.math('MULTIPLY', land, .6)), p.inputs['Roughness'])
        t.l.new(t.bump(t.math('MULTIPLY', h, land), .7, radius * .03), p.inputs['Normal'])
        town = t.math('MULTIPLY', land, t.math('MULTIPLY', t.ramp(t.noise(v, 9, 8, .7), [(.58, 0.0), (.70, 1.0)]), t.ramp(t.noise(v, 120, 3), [(.55, 0.0), (.7, 1.0)])))
        # City lights show only on the night side.
        lit = t.add('ShaderNodeNewGeometry').outputs['Normal']
        p.inputs['Emission Color'].default_value = rgb('#ffb45a')
        t.l.new(town, p.inputs['Emission Strength'])
        root['night lights'] = 'emission of the ground material'
    elif kind == 'gas':
        turb = t.add('ShaderNodeVectorMath', {0: v, 1: t.add('ShaderNodeVectorMath', {0: t.noise(v, 2.2, 8, .6, 0, 'Color'), 'Scale': .13}, operation='SCALE').outputs[0]}, operation='ADD').outputs[0]
        band = t.noise(t.add('ShaderNodeMapping', {'Vector': turb, 'Scale': (.25, .25, 5.5)}).outputs[0], 1.2, 9, .55)
        t.l.new(t.ramp(band, [(.30, '#6e3f26'), (.43, '#c98f5c'), (.52, '#f0dfc0'), (.60, '#b8703f'), (.72, '#e8c79a')]), p.inputs['Base Color'])
        p.inputs['Roughness'].default_value = .8
    else:
        cols = {'mars': ('#5c2412', '#c0633a', '#d99a6a'), 'ice': ('#5a86a8', '#cfe6f2', '#ffffff'), 'lava': ('#0a0605', '#1c100c', '#33201a'), 'moon': ('#4a4744', '#8c8883', '#c4c0ba')}[kind]
        h = t.noise(v, 2.0, 14, .62, .3)
        cr = t.add('ShaderNodeTexVoronoi', {'Vector': v, 'Scale': 7.0}).outputs[0]
        rim = t.ramp(cr, [(.0, .25), (.16, .1), (.22, 1.0), (.34, .5)])
        t.l.new(t.ramp(h, [(.35, cols[0]), (.52, cols[1]), (.68, cols[2])]), p.inputs['Base Color'])
        p.inputs['Roughness'].default_value = .92
        t.l.new(t.bump(t.math('ADD', h, t.math('MULTIPLY', rim, .25 if kind in ('moon', 'mars') else .0)), 1.0, radius * .03), p.inputs['Normal'])
        if kind == 'lava':
            c = t.add('ShaderNodeTexVoronoi', {'Vector': t.add('ShaderNodeVectorMath', {0: v, 1: t.add('ShaderNodeVectorMath', {0: t.noise(v, 3, 8, .6, 0, 'Color'), 'Scale': .3}, operation='SCALE').outputs[0]}, operation='ADD').outputs[0], 'Scale': 3.0}, feature='DISTANCE_TO_EDGE').outputs[0]
            p.inputs['Emission Color'].default_value = rgb('#ff4a08')
            t.l.new(t.ramp(c, [(.0, 1.0), (.05, 0.0)]), p.inputs['Emission Strength'])
    o.data.materials.append(m)
    s = bpy.context.scene
    turn = math.radians(spin) * (s.frame_end - s.frame_start) / s.render.fps
    key(o, 'rotation_euler', {s.frame_start: (0, 0, 0), s.frame_end: (0, 0, turn)}, 'LINEAR')
    if kind in ('earth', 'gas', 'mars', 'ice'):
        if kind == 'earth':
            c = o.copy()
            c.data = o.data.copy()
            link(c, root)
            c.scale = (1.006,) * 3
            cm, ct, cp, cout = material('weather')
            cv = ct.coords('Object', (1 / radius,) * 3)
            warp = ct.add('ShaderNodeVectorMath', {0: cv, 1: ct.add('ShaderNodeVectorMath', {0: ct.noise(cv, 1.8, 6, .5, 0, 'Color'), 'Scale': .55}, operation='SCALE').outputs[0]}, operation='ADD').outputs[0]
            a = ct.ramp(ct.noise(warp, 2.6, 14, .64, .3), [(.50, 0.0), (.70, 1.0)])
            cp.inputs['Base Color'].default_value, cp.inputs['Roughness'].default_value = (1, 1, 1, 1), 1
            ct.l.new(a, cp.inputs['Alpha'])
            c.data.materials.clear()
            c.data.materials.append(cm)
            c.animation_data_clear()
            key(c, 'rotation_euler', {s.frame_start: (0, 0, 0), s.frame_end: (0, 0, turn * 1.4)}, 'LINEAR')
        air = o.copy()
        air.data = o.data.copy()
        link(air, root)
        air.animation_data_clear()
        air.scale = (1.035,) * 3
        am, at, _, aout = material('air')
        f = at.add('ShaderNodeLayerWeight', {'Blend': .5}).outputs['Facing']
        rim = at.math('MULTIPLY', at.ramp(f, [(.45, 0.0), (.80, 1.0), (.97, 0.0)], 'EASE'), .55)
        d = at.add('ShaderNodeBsdfDiffuse', {'Color': rgb({'earth': '#4a9aff', 'gas': '#f0b070', 'mars': '#e08a5a', 'ice': '#a8d8ff'}[kind])})
        at.l.new(at.add('ShaderNodeMixShader', {0: rim, 1: at.add('ShaderNodeBsdfTransparent').outputs[0], 2: d.outputs[0]}).outputs[0], aout.inputs['Surface'])
        air.data.materials.clear()
        air.data.materials.append(am)
    return root


def space(stars=1.0, nebula=0.5, colours=('#1a2a6a', '#8a2a6a', '#e08a4a'), sun=(-60, -20), power=4.5):
    """Black sky with stars and coloured gas, and one hard sun. sun: (degrees around, degrees up) it shines from; 0 is behind the camera."""
    w = bpy.data.worlds.new('space')
    bpy.context.scene.world = w
    t = Nodes(cine.nodes_of(w))
    t.n.clear()
    d = t.add('ShaderNodeTexCoord').outputs['Generated']
    total = None
    for scale, cut, gain in ((230.0, .055, 3.0), (90.0, .035, 14.0)):
        v = t.add('ShaderNodeTexVoronoi', {'Vector': d, 'Scale': scale})
        pick = t.add('ShaderNodeSeparateColor', {0: v.outputs[1]})
        on = t.math('MULTIPLY', t.math('LESS_THAN', v.outputs[0], t.math('MULTIPLY', pick.outputs[0], cut)), t.math('MULTIPLY', t.math('POWER', pick.outputs[1], 5.0), gain * stars))
        tint = t.mix(pick.outputs[2], '#ffd0a0', '#b8d0ff')
        one = t.add('ShaderNodeVectorMath', {0: tint, 'Scale': on}, operation='SCALE').outputs[0]
        total = one if total is None else t.add('ShaderNodeVectorMath', {0: total, 1: one}, operation='ADD').outputs[0]
    if nebula:
        a = t.noise(d, 1.3, 12, .62, .9)
        gas = t.ramp(a, [(.42, '#000000'), (.55, colours[0]), (.66, colours[1]), (.78, colours[2])])
        thin = t.ramp(t.noise(d, 2.4, 10, .6), [(.4, 0.0), (.7, 1.0)])
        gas = t.add('ShaderNodeVectorMath', {0: gas, 'Scale': t.math('MULTIPLY', thin, nebula)}, operation='SCALE').outputs[0]
        total = t.add('ShaderNodeVectorMath', {0: total, 1: gas}, operation='ADD').outputs[0]
    t.l.new(t.add('ShaderNodeBackground', {'Color': total, 'Strength': 1.0}).outputs[0], t.add('ShaderNodeOutputWorld').inputs[0])
    m = bpy.data.lights.new('sun', 'SUN')
    m.energy, m.angle = power, math.radians(.5)
    o = link(bpy.data.objects.new('sun', m))
    o.rotation_euler = (math.radians(90 - sun[1]), 0, math.radians(sun[0]))
    return o

# ---------------------------------------------------------------- people and models

def import_model(path, height=None, loc=(0, 0, 0), turn=0.0):
    """Bring in a .glb, .gltf, .fbx, .obj, .stl, .ply, .usd, .abc or .blend file, stand it on the ground and scale it to a height."""
    before = set(bpy.data.objects)
    ext = os.path.splitext(path)[1].lower()
    if ext in ('.glb', '.gltf'):
        bpy.ops.import_scene.gltf(filepath=path)
    elif ext == '.fbx':
        bpy.ops.import_scene.fbx(filepath=path)
    elif ext == '.blend':
        with bpy.data.libraries.load(path) as (src, dst):
            dst.objects = list(src.objects)
        for o in dst.objects:
            if o and o.type not in ('CAMERA', 'LIGHT'):
                link(o)
    else:
        op = {'.obj': bpy.ops.wm.obj_import, '.stl': bpy.ops.wm.stl_import, '.ply': bpy.ops.wm.ply_import, '.abc': bpy.ops.wm.alembic_import}.get(ext, bpy.ops.wm.usd_import)
        op(filepath=path)
    new = [o for o in bpy.data.objects if o not in before]
    root = empty(os.path.basename(path))
    for o in new:
        if o.parent is None:
            o.parent = root
    bpy.context.view_layer.update()
    pts = [o.matrix_world @ Vector(c) for o in new if o.type == 'MESH' for c in o.bound_box]
    if not pts:
        raise ValueError(f'{path} holds no mesh')
    lo, hi = Vector([min(p[i] for p in pts) for i in range(3)]), Vector([max(p[i] for p in pts) for i in range(3)])
    k = height / max(1e-6, hi.z - lo.z) if height else 1.0
    r = Matrix.Rotation(math.radians(turn), 4, 'Z')
    mid = Vector(((lo.x + hi.x) / 2, (lo.y + hi.y) / 2, lo.z))
    root.matrix_world = Matrix.Translation(loc) @ r @ Matrix.Scale(k, 4) @ Matrix.Translation(-mid)
    acts = [a.name for a in bpy.data.actions]
    print(f'world: {len(new)} objects, {(hi.z - lo.z) * k:.2f} m tall, clips: {acts or "none"}')
    return root, new


JOINTS = {'hips': (0, 0, .53), 'spine': (0, 0, .62), 'neck': (0, 0, .83), 'head': (0, 0, .88), 'top': (0, 0, 1.0),
          'shoulder': (.105, 0, .80), 'elbow': (.135, 0, .635), 'wrist': (.15, 0, .485), 'hand': (.155, 0, .42),
          'hip': (.052, 0, .515), 'knee': (.058, 0, .285), 'ankle': (.06, .01, .045), 'toe': (.06, -.085, .015)}


def person(height=1.75, skin_='#8a5a42', shirt='#2f4a6a', trousers='#2a2a30', hair='#1a120e', shoes='#1a1a1c', loc=(0, 0, 0), dress=None, body=None):
    """A clothed figure with a skeleton, facing -y. It reads as a person at middle distance and as a silhouette; for close-ups
    use cine.human() or import_model(). body: your own standing mesh to put the skeleton in. Animate it with act()."""
    H, J = height, {k: Vector(v) * height for k, v in JOINTS.items()}
    root = empty('person', loc)
    arm = bpy.data.armatures.new('bones')
    rig = link(bpy.data.objects.new('rig', arm), root)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode='EDIT')
    made = {}

    def bone(name, a, b, parent=None):
        e = arm.edit_bones.new(name)
        e.head, e.tail = a, b
        e.roll = 0
        if parent:
            e.parent = made[parent]
        made[name] = e
    bone('hips', J['hips'], J['spine'])
    bone('chest', J['spine'], J['neck'], 'hips')
    bone('head', J['neck'], J['top'], 'chest')
    for s, sgn in (('L', 1), ('R', -1)):
        q = {k: Vector((v.x * sgn, v.y, v.z)) for k, v in J.items()}
        bone(f'arm.{s}', q['shoulder'], q['elbow'], 'chest')
        bone(f'fore.{s}', q['elbow'], q['wrist'], f'arm.{s}')
        bone(f'hand.{s}', q['wrist'], q['hand'], f'fore.{s}')
        bone(f'thigh.{s}', q['hip'], q['knee'], 'hips')
        bone(f'shin.{s}', q['knee'], q['ankle'], f'thigh.{s}')
        bone(f'foot.{s}', q['ankle'], q['toe'], f'shin.{s}')
    bpy.ops.object.mode_set(mode='OBJECT')

    def limb(name, rows, mat, weights, cut=20):
        """A tube through rows [(centre, half width, half depth, {bone: weight})]."""
        v, f, w = [], [], []
        for c, a, b, wt in rows:
            for k in range(cut):
                ang = TAU * k / cut
                v.append((c[0] + math.cos(ang) * a, c[1] + math.sin(ang) * b, c[2]))
                w.append(wt)
        for i in range(len(rows) - 1):
            f += [(i * cut + k, i * cut + (k + 1) % cut, (i + 1) * cut + (k + 1) % cut, (i + 1) * cut + k) for k in range(cut)]
        f += [tuple(range(cut))[::-1], tuple((len(rows) - 1) * cut + k for k in range(cut))]
        o = mesh_object(name, v, f, mat, smooth=True, parent=rig)
        for i, wt in enumerate(w):
            for b_, x in wt.items():
                (o.vertex_groups.get(b_) or o.vertex_groups.new(name=b_)).add([i], x, 'REPLACE')
        m = o.modifiers.new('bones', 'ARMATURE')
        m.object = rig
        m = o.modifiers.new('smooth', 'SUBSURF')
        m.levels = m.render_levels = 2
        return o
    if body is not None:
        body.parent = rig
        bpy.ops.object.select_all(action='DESELECT')
        body.select_set(True)
        rig.select_set(True)
        bpy.context.view_layer.objects.active = rig
        bpy.ops.object.parent_set(type='ARMATURE_AUTO')
        return rig
    flesh = cine.skin(f'skin {skin_}', skin_)
    top, leg, foot = cloth(f'shirt {shirt}', shirt), cloth(f'trousers {trousers}', trousers), surface(f'shoes {shoes}', shoes, .35, coat=.4)
    h = H
    ch, hp, hd, nk = {'chest': 1}, {'hips': 1}, {'head': 1}, {'chest': .5, 'head': .5}
    limb('torso', [((0, 0, .505 * h), .092 * h, .066 * h, hp), ((0, 0, .54 * h), .096 * h, .066 * h, hp), ((0, 0, .60 * h), .083 * h, .056 * h, {'hips': .5, 'chest': .5}), ((0, -.002 * h, .68 * h), .092 * h, .062 * h, ch), ((0, -.002 * h, .755 * h), .104 * h, .066 * h, ch),
                   ((0, 0, .80 * h), .100 * h, .056 * h, ch), ((0, .003 * h, .826 * h), .055 * h, .042 * h, ch), ((0, .004 * h, .842 * h), .036 * h, .036 * h, ch)], top, None, 28)
    limb('neck', [((0, .004 * h, .82 * h), .032 * h, .034 * h, ch), ((0, .002 * h, .85 * h), .029 * h, .031 * h, nk), ((0, -.002 * h, .885 * h), .030 * h, .034 * h, hd)], flesh, None)
    limb('face', [((0, -.020 * h, .866 * h), .012 * h, .012 * h, hd), ((0, -.016 * h, .874 * h), .026 * h, .032 * h, hd), ((0, -.010 * h, .892 * h), .036 * h, .044 * h, hd), ((0, -.006 * h, .918 * h), .042 * h, .050 * h, hd), ((0, -.002 * h, .945 * h), .044 * h, .053 * h, hd),
                  ((0, .001 * h, .970 * h), .040 * h, .049 * h, hd), ((0, .002 * h, .988 * h), .027 * h, .034 * h, hd), ((0, .002 * h, .996 * h), .008 * h, .010 * h, hd)], flesh, None, 28)
    limb('nose', [((0, -.055 * h, .905 * h), .008 * h, .007 * h, hd), ((0, -.058 * h, .911 * h), .008 * h, .010 * h, hd), ((0, -.052 * h, .935 * h), .004 * h, .005 * h, hd)], flesh, None, 12)
    for s in (-1, 1):
        limb('ear', [((s * .044 * h, .004 * h, .905 * h), .003 * h, .006 * h, hd), ((s * .047 * h, .006 * h, .922 * h), .004 * h, .011 * h, hd), ((s * .046 * h, .006 * h, .934 * h), .003 * h, .008 * h, hd)], flesh, None, 12)
    if hair:
        limb('hair', [((0, .022 * h, .900 * h), .036 * h, .030 * h, hd), ((0, .012 * h, .930 * h), .0465 * h, .045 * h, hd), ((0, .006 * h, .958 * h), .0475 * h, .053 * h, hd), ((0, .003 * h, .982 * h), .040 * h, .049 * h, hd), ((0, .003 * h, 1.001 * h), .020 * h, .026 * h, hd), ((0, .003 * h, 1.005 * h), .004 * h, .005 * h, hd)], surface('hair', hair, .45, vary=.2, grain=.8, scale=9), None, 28)
    for s, g in (('L', 1), ('R', -1)):
        a, fa, ha, th, sh, ft = ({f'{n}.{s}': 1} for n in ('arm', 'fore', 'hand', 'thigh', 'shin', 'foot'))
        limb('sleeve', [((g * .088 * h, 0, .812 * h), .020 * h, .030 * h, {'chest': .7, f'arm.{s}': .3}), ((g * .108 * h, 0, .795 * h), .032 * h, .036 * h, {'chest': .25, f'arm.{s}': .75}), ((g * .120 * h, 0, .72 * h), .029 * h, .033 * h, a), ((g * .133 * h, 0, .645 * h), .025 * h, .027 * h, {f'arm.{s}': .6, f'fore.{s}': .4}),
                        ((g * .137 * h, 0, .615 * h), .025 * h, .027 * h, {f'arm.{s}': .2, f'fore.{s}': .8}), ((g * .147 * h, 0, .505 * h), .021 * h, .021 * h, fa)], top, None)
        limb('hand', [((g * .147 * h, 0, .510 * h), .014 * h, .017 * h, fa), ((g * .150 * h, 0, .482 * h), .014 * h, .020 * h, ha), ((g * .152 * h, -.002 * h, .455 * h), .013 * h, .026 * h, ha), ((g * .150 * h, -.004 * h, .425 * h), .011 * h, .022 * h, ha), ((g * .146 * h, -.006 * h, .405 * h), .008 * h, .015 * h, ha)], flesh, None, 14)
        limb('leg', [((g * .046 * h, 0, .530 * h), .044 * h, .060 * h, hp), ((g * .051 * h, 0, .490 * h), .049 * h, .058 * h, {'hips': .35, f'thigh.{s}': .65}), ((g * .055 * h, 0, .40 * h), .043 * h, .050 * h, th), ((g * .058 * h, 0, .305 * h), .034 * h, .039 * h, {f'thigh.{s}': .6, f'shin.{s}': .4}),
                     ((g * .058 * h, 0, .265 * h), .033 * h, .038 * h, {f'thigh.{s}': .2, f'shin.{s}': .8}), ((g * .059 * h, .004 * h, .15 * h), .031 * h, .035 * h, sh), ((g * .060 * h, .006 * h, .040 * h), .029 * h, .035 * h, sh)], leg, None)
        v = [(g * .060 * h + x * .026 * h * w, y * h, z * h) for y, w, zs in ((.034, .75, (.0, .040)), (.0, 1, (.0, .050)), (-.045, 1.1, (.0, .036)), (-.085, 1.05, (.0, .024)), (-.105, .6, (.004, .014))) for x, z in ((-1, zs[0]), (1, zs[0]), (.8, zs[1]), (-.8, zs[1]))]
        f = [(i * 4 + k, i * 4 + (k + 1) % 4, i * 4 + 4 + (k + 1) % 4, i * 4 + 4 + k) for i in range(4) for k in range(4)] + [(3, 2, 1, 0), (16, 17, 18, 19)]
        o = mesh_object('shoe', v, f, foot, smooth=True, parent=rig)
        o.vertex_groups.new(name=f'foot.{s}').add(list(range(len(v))), 1, 'REPLACE')
        o.modifiers.new('bones', 'ARMATURE').object = rig
        m = o.modifiers.new('smooth', 'SUBSURF')
        m.levels = m.render_levels = 2
    if dress:
        rows = [((0, 0, z * h), a * h, b * h, w) for z, a, b, w in ((.60, .088, .062, {'hips': .6, 'chest': .4}), (.54, .102, .074, hp), (.42, .125, .105, {'hips': .6, 'thigh.L': .2, 'thigh.R': .2}), (.26, .150, .135, {'hips': .4, 'thigh.L': .3, 'thigh.R': .3}), (.08, .185, .170, {'hips': .4, 'thigh.L': .3, 'thigh.R': .3}))]
        limb('dress', rows, cloth(f'dress {dress}', dress), None, 40)
    return rig


def act(rig, what='walk', start=1, end=None, speed=1.0, path=None, seed=0):
    """Animate person(): 'walk', 'run', 'stand', 'wave', 'talk', 'sit', 'dance' or 'cheer'. path: [(x, y, z), ...] to walk along;
    without it a walk goes 1.35 m/s towards where the figure faces. The feet match the distance, so they do not slide."""
    if 'parts' in rig:   # A person of the cast moves by recorded motion.
        import motion
        return motion.act(rig, what, start, end, speed, path, seed)
    s = bpy.context.scene
    end = end or s.frame_end
    fps, root = s.render.fps, rig.parent
    rnd = random.Random(seed)
    tall = max(b.tail_local.z for b in rig.data.bones)
    for b in rig.pose.bones:
        b.rotation_mode = 'XYZ'
    P = rig.pose.bones
    going = what in ('walk', 'run')
    pace = (1.35 if what == 'walk' else 3.4) * speed * tall / 1.75
    stride = (1.42 if what == 'walk' else 2.5) * tall / 1.75  # Two steps.
    if going:
        if not path:
            a = root.rotation_euler.z
            p0 = root.location.copy()
            d = Vector((math.sin(a), -math.cos(a), 0)) * pace * (end - start) / fps
            path = [tuple(p0), tuple(p0 + d)]
        pts = [Vector(p) for p in path]
        lens = [0.0]
        for p, q in zip(pts, pts[1:]):
            lens.append(lens[-1] + (q - p).length)

    def bend(name, f, x=0.0, y=0.0, z=0.0):
        # Said in the figure's own directions: x forwards, y turning, z towards its left.
        up = -1 if name in ('hips', 'chest', 'head') else 1
        fix = (rig.get('fix') or {}).get(name.split('.')[0])
        if fix:  # The body stands with its arms and feet apart; bring them to where the words above mean.
            x, y, z = x + fix[0], y + fix[1], z + fix[2] * (1 if name.endswith('L') else -1)
        turn_ = Matrix.Rotation(y, 3, 'Z') @ Matrix.Rotation(-z * up, 3, 'Y') @ Matrix.Rotation(-x * up, 3, 'X')
        rest = P[name].bone.matrix_local.to_3x3()
        P[name].rotation_euler = (rest.inverted() @ turn_ @ rest).to_euler('XYZ', P[name].rotation_euler)
        P[name].keyframe_insert('rotation_euler', frame=f)
    phase0 = rnd.uniform(0, TAU)
    for f in range(start, end + 1, 1 if going and what == 'run' else 2):
        t = (f - start) / fps
        sway = math.sin(t * 1.4 + phase0)
        if going:
            gone = min(lens[-1], pace * t)
            i = max(0, min(len(pts) - 2, sum(1 for L in lens if L <= gone) - 1))
            p, q = pts[i], pts[i + 1]
            root.location = p.lerp(q, (gone - lens[i]) / max(1e-6, lens[i + 1] - lens[i]))
            ahead = q - p
            if i + 2 < len(pts) and lens[i + 1] - gone < .6:
                ahead = ahead.normalized().lerp((pts[i + 2] - q).normalized(), (1 - (lens[i + 1] - gone) / .6) * .5)
            face = math.atan2(ahead.x, -ahead.y)
            if f > start:  # The short way round: 179 to -179 degrees is a step of 2, not a full spin between two keys.
                face = before_ + (face - before_ + math.pi) % TAU - math.pi
            before_ = root.rotation_euler.z = face
            root.keyframe_insert('location', frame=f)
            root.keyframe_insert('rotation_euler', frame=f)
            w = TAU * gone / stride + phase0
            run = what == 'run'
            for s_, o in (('L', 0), ('R', math.pi)):
                c = math.sin(w + o)
                swing = .46 if not run else .78
                lift = max(0, math.cos(w + o)) ** 1.5
                bend(f'thigh.{s_}', f, c * swing + (.10 if run else .04))
                bend(f'shin.{s_}', f, -(.10 + (1.05 if not run else 1.75) * lift * (.6 + .4 * max(0, -c + .4))))
                bend(f'foot.{s_}', f, .16 * c - .25 * max(0, -c) * (1 - lift))
                bend(f'arm.{s_}', f, -c * (.34 if not run else .72), 0, 0)
                bend(f'fore.{s_}', f, (.22 + .16 * max(0, -c)) if not run else 1.45)
            bend('hips', f, 0, .05 * math.sin(w), 0)
            bend('chest', f, .05 if not run else .20, -.09 * math.sin(w), 0)
            P['hips'].location = (0, tall * (.012 if not run else .03) * math.cos(2 * w) - tall * (.012 if not run else .03), 0)
            P['hips'].keyframe_insert('location', frame=f)
            bend('head', f, -.03 if not run else -.14, .05 * math.sin(w), 0)
            continue
        bend('chest', f, .02 * math.sin(t * 1.9 + phase0), .05 * sway, 0)
        bend('head', f, .05 * math.sin(t * .8 + phase0), .16 * math.sin(t * .55 + phase0), .03 * sway)
        for s_, g in (('L', 1), ('R', -1)):
            bend(f'arm.{s_}', f, .05 * math.sin(t * 1.1 + g), 0, .06 * g)
            bend(f'fore.{s_}', f, .16 + .05 * math.sin(t * 1.3 + g))
            if what == 'sit':
                bend(f'thigh.{s_}', f, 1.50, 0, .06 * g)
                bend(f'shin.{s_}', f, -1.48)
                bend(f'arm.{s_}', f, .55, 0, .08 * g)
                bend(f'fore.{s_}', f, .75)
        if what == 'sit':
            P['hips'].location = (0, -tall * .245, 0)
            P['hips'].keyframe_insert('location', frame=f)
        elif what == 'wave':
            bend('arm.R', f, .15, 0, -2.35)
            bend('fore.R', f, .3, 0, -.45 + .45 * math.sin(t * 9))
        elif what == 'talk':
            k = noise.noise(Vector((t * 1.3, 3.1, seed))) + .4
            bend('arm.R', f, .45 + .35 * k, 0, -.12)
            bend('fore.R', f, 1.0 + .6 * noise.noise(Vector((t * 2.1, 8, seed))))
            bend('fore.L', f, .7 + .5 * noise.noise(Vector((t * 1.7, 15, seed))))
            bend('head', f, .10 * noise.noise(Vector((t * 2.4, 1, seed))), .20 * noise.noise(Vector((t * .8, 5, seed))), .05 * sway)
        elif what in ('cheer', 'dance'):
            b = TAU * t * (2.0 if what == 'dance' else 1.6)
            up = 2.5 if what == 'cheer' else 1.0
            for s_, g in (('L', 1), ('R', -1)):
                bend(f'arm.{s_}', f, .3 + .4 * math.sin(b / 2 + g), 0, g * (up + .35 * math.sin(b + g)))
                bend(f'fore.{s_}', f, .5 + .5 * math.sin(b + g * 1.4))
                k = max(0, math.sin(b / 2 + (0 if g > 0 else math.pi)))
                bend(f'thigh.{s_}', f, .45 * k)
                bend(f'shin.{s_}', f, -.85 * k)
            bend('hips', f, 0, .22 * math.sin(b / 2), .10 * math.sin(b / 2))
            bend('chest', f, .06 * math.sin(b), -.25 * math.sin(b / 2), 0)
            P['hips'].location = (0, tall * .018 * math.cos(b) - tall * .018, 0)
            P['hips'].keyframe_insert('location', frame=f)
    return rig

# ---------------------------------------------------------------- words, charts, motion graphics

def ease(x, kind='out'):
    x = min(1, max(0, x))
    if kind == 'out':
        return 1 - (1 - x) ** 3
    if kind == 'back':  # Goes a little too far, then settles.
        return 1 + 2.7 * (x - 1) ** 3 + 1.7 * (x - 1) ** 2
    return x * x * (3 - 2 * x)


def words(text, size=1.0, mat=None, depth=0.12, font=None, loc=(0, 0, 0), letters=False, bevel=.012):
    """Solid letters that face -y, standing on the ground at loc. letters=True returns one object per letter, to animate with pop()."""
    def make(body):
        cu = bpy.data.curves.new(body, 'FONT')
        cu.body, cu.size, cu.extrude, cu.bevel_depth, cu.bevel_resolution, cu.align_x = body, size, depth * size / 2, bevel * size, 3, 'LEFT' if letters else 'CENTER'
        if font:
            cu.font = bpy.data.fonts.load(font, check_existing=True)
        cu.materials.append(mat or bpy.data.materials.get('letters') or surface('letters', '#f4f4f6', .3, coat=.6, vary=.02))
        o = link(bpy.data.objects.new(body, cu))
        o.rotation_euler = (math.pi / 2, 0, 0)
        return o
    if not letters:
        o = make(text)
        o.location = loc
        return o
    # Each letter starts where the text before it ends, so spacing and kerning stay right.
    out = []
    probe = make(text)
    probe.data.align_x = 'LEFT'

    def width(b):
        probe.data.body = b + '|'
        bpy.context.view_layer.update()
        a = probe.dimensions.x
        probe.data.body = '|'
        bpy.context.view_layer.update()
        return a - probe.dimensions.x
    total = width(text)
    for i, c in enumerate(text):
        if c != ' ':
            o = make(c)
            o.location = (loc[0] - total / 2 + (width(text[:i]) if i else 0), loc[1], loc[2])
            out.append(o)
    bpy.data.objects.remove(probe)
    return out


def pop(objects, start=1, gap=2, length=12, kind='scale', far=1.5):
    """Bring objects in one after another: 'scale', 'rise', 'drop', 'spin' or 'slide', each with a small overshoot."""
    for i, o in enumerate(objects):
        a = start + i * gap
        loc, rot, scl = o.location.copy(), o.rotation_euler.copy(), o.scale.copy()
        for k in range(length + 1):
            e = ease(k / length, 'back')
            f = a + k
            o.scale = scl * max(.0001, e if kind in ('scale', 'spin') else min(1, k * 3 / length))
            o.location = loc + {'rise': Vector((0, 0, -far)), 'drop': Vector((0, 0, far)), 'slide': Vector((far, 0, 0))}.get(kind, Vector()) * (1 - e)
            if kind == 'spin':
                o.rotation_euler = (rot.x, rot.y, rot.z + (1 - e) * 3)
                o.keyframe_insert('rotation_euler', frame=f)
            o.keyframe_insert('scale', frame=f)
            o.keyframe_insert('location', frame=f)
        if a > 1:
            o.scale = scl * .0001
            o.keyframe_insert('scale', frame=1)
    return objects


def bars(values, labels=None, width=0.7, gap=0.35, tall=3.0, colours=('#3b82f6', '#22c55e', '#f59e0b', '#ef4444', '#a855f7'), start=8, length=24, prefix='', suffix='', font=None):
    """A bar chart that grows, with numbers that count up and labels in front. values may be any size."""
    top = max(values)
    root, n = empty('bars'), len(values)
    s = bpy.context.scene
    counters = []
    for i, v in enumerate(values):
        x = (i - (n - 1) / 2) * (width + gap)
        h = max(.02, v / top * tall)
        b = box('bar', (width, width, 1), (0, 0, .5), surface(f'bar {i}', colours[i % len(colours)], .32, coat=.7, vary=.03), .02, root)
        for q in b.data.vertices:
            q.co += b.location
        b.location = (x, 0, 0)
        a = start + i * 4
        num = words('0', width * .42, font=font, loc=(x, -.1, .15))
        num.parent = root
        for k in range(length + 1):
            e = ease(k / length)
            b.scale = (1, 1, max(.001, h * e))
            b.keyframe_insert('scale', frame=a + k)
            num.location.z = h * e + .12
            num.keyframe_insert('location', frame=a + k)
        counters.append((num, v, a, length))
        if labels:
            q = words(str(labels[i]), width * .30, font=font, loc=(x, -width / 2 - .28, .02))
            q.rotation_euler, q.parent = (math.radians(35), 0, 0), root
    whole = all(float(v).is_integer() for v in values)

    def count(scene, *_):
        for num, v, a, L in counters:
            x = v * ease((scene.frame_current - a) / L)
            num.data.body = f"{prefix}{x:,.0f}{suffix}" if whole else f"{prefix}{x:,.1f}{suffix}"
    bpy.app.handlers.frame_change_pre.append(count)
    count(s)
    return root


def orbit(target=(0, 0, 0), radius=6.0, height=2.0, start=-90, end=-60, lens=50, fstop=4, frames=None):
    """A camera that circles a target. Angles are degrees; -90 looks from the front (-y)."""
    s = bpy.context.scene
    a0, a1 = frames or (s.frame_start, s.frame_end)
    t = Vector(target)

    def at(d):
        return t + Vector((math.cos(math.radians(d)) * radius, math.sin(math.radians(d)) * radius, height))
    cam = cine.camera(tuple(at(start)), tuple(t), lens, fstop, focus=tuple(t))
    n = max(2, abs(int((end - start) / 6)) + 1)
    for k in range(n + 1):
        f, p = a0 + (a1 - a0) * k / n, at(start + (end - start) * k / n)
        cam.location = p
        cam.rotation_euler = (t - p).to_track_quat('-Z', 'Y').to_euler('XYZ', cam.rotation_euler)
        cam.keyframe_insert('location', frame=f)
        cam.keyframe_insert('rotation_euler', frame=f)
    return cam
