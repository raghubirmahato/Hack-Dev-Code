"""Cinematic building blocks for Blender 4.5 and newer: materials, architecture, petals, water, sky, light, lens, film finish.

Use it from a scene script run with:  blender --background --python scene.py
    import sys; sys.path.insert(0, r"<this folder>"); import cine
Everything is procedural, in metres, and built from numbers you can change. Colours are "#rrggbb" as seen on screen.
"""
import math, random, os, tempfile, time
import bpy, bmesh
from mathutils import Vector, Matrix, Euler, noise
from mathutils.kdtree import KDTree

TAU = math.tau

# ---------------------------------------------------------------- scene, render, colour

def rgb(hex_colour, alpha=1.0):
    """'#rrggbb' as seen on screen -> the linear values Blender sockets take."""
    h = hex_colour.lstrip('#')
    c = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return tuple(v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in c) + (alpha,)


def reset(width=1080, height=1920, fps=24, frames=96):
    """An empty scene at a size and length."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    s = bpy.context.scene
    s.render.resolution_x, s.render.resolution_y, s.render.resolution_percentage = width, height, 100
    s.render.fps, s.frame_start, s.frame_end = fps, 1, frames
    s.unit_settings.system = 'METRIC'
    return s


def nodes_of(owner):
    """The node tree of a material, world or light. Blender 4 has to be asked for one; later versions always have it."""
    if owner.node_tree is None:
        owner.use_nodes = True
    return owner.node_tree


def cards(way=None):
    """The graphics cards Cycles can use here in one way, or in any."""
    prefs = bpy.context.preferences.addons['cycles'].preferences
    prefs.get_devices()
    return [d.name for d in prefs.devices if d.type != 'CPU' and way in (None, d.type)]


def use_gpu():
    """Let Cycles render on the graphics card, by the fastest way it knows here. Returns (way, a sentence that says so)."""
    s = bpy.context.scene
    s.render.engine = 'CYCLES'
    prefs = bpy.context.preferences.addons['cycles'].preferences
    for way in ('OPTIX', 'CUDA', 'HIP', 'METAL', 'ONEAPI'):
        try:
            prefs.compute_device_type = way
        except TypeError:  # This Blender or this system does not know it.
            continue
        found = cards(way)
        if found:
            for d in prefs.devices:
                d.use = d.type == way
            s.cycles.device = 'GPU'
            return way, f"the graphics card, {' + '.join(found)} ({way})"
    s.cycles.device = 'CPU'
    return 'CPU', 'the PROCESSOR: no usable graphics card was found, so this is 10 to 30 times slower. A newer graphics driver often helps'


def render_settings(samples=192, percent=100, exposure=0.0, look='AgX - Medium High Contrast', motion_blur=False, bounces=None):
    """Cycles on the best device here, adaptive sampling, denoising, filmic colour. bounces: how often light may turn; by itself
    more where there is solid glass, which goes dark without."""
    lay_grain()
    s = bpy.context.scene
    device, said = use_gpu()
    s.cycles.samples, s.cycles.use_adaptive_sampling, s.cycles.adaptive_threshold = samples, True, 0.04 if samples < 100 else 0.012
    s.cycles.adaptive_min_samples = min(samples, 16)
    s.cycles.use_denoising = True
    try:
        s.cycles.denoiser = 'OPENIMAGEDENOISE'
        s.cycles.denoising_input_passes, s.cycles.denoising_prefilter = 'RGB_ALBEDO_NORMAL', 'ACCURATE'  # Keeps leaves and cloth crisp.
        if hasattr(s.cycles, 'denoising_quality'):
            s.cycles.denoising_quality = 'HIGH'
    except TypeError:
        pass
    if device != 'CPU':  # The clean-up and the lens finish are half of a frame's time on the processor.
        if hasattr(s.cycles, 'denoising_use_gpu'):
            s.cycles.denoising_use_gpu = True
        if hasattr(s.render, 'compositor_device'):
            s.render.compositor_device = 'GPU'
    if hasattr(s.cycles, 'volume_biased'):  # From Blender 5. Before, all volumes were drawn in steps.
        s.cycles.volume_biased = True
    s.cycles.volume_step_rate, s.cycles.volume_max_steps = 2, 128
    s.cycles.volume_bounces = 0  # Said aloud because the usual value differs between versions, and with it how bright haze is.
    bounces = bounces or (8 if _solid_glass() else 5)
    s.cycles.max_bounces, s.cycles.transparent_max_bounces = bounces, 12
    s.cycles.diffuse_bounces, s.cycles.glossy_bounces, s.cycles.transmission_bounces = min(3, bounces), min(3, bounces), bounces
    s.cycles.caustics_reflective = s.cycles.caustics_refractive = False
    s.cycles.sample_clamp_indirect = 6
    s.render.use_persistent_data = True
    s.render.resolution_percentage = percent
    s.render.use_motion_blur = motion_blur
    s.render.motion_blur_position = 'START'   # Around the frame, frame 1 would look back into frame 0, for which Blender keeps no cloth.
    s.view_settings.view_transform = 'AgX'
    try:
        s.view_settings.look = look
    except TypeError:
        s.view_settings.look = 'None'
    s.view_settings.exposure = exposure
    print('cine: rendering on', said)
    return device


def _solid_glass():
    """Whether anything bends light on its way through."""
    for m in bpy.data.materials:
        for n in m.node_tree.nodes if m.users and m.node_tree else ():
            if n.type in ('BSDF_GLASS', 'BSDF_REFRACTION'):
                return True
            through = n.inputs.get('Transmission Weight')
            if through is not None and (through.is_linked or through.default_value > 0):
                return True
    return False


def scratch(name='studio'):
    """A new temporary folder. Python's own ones open only for the user that made them, which a sandboxed Blender is not."""
    path = os.path.join(tempfile.gettempdir(), f'{name}-{os.getpid()}-{time.time_ns() % 10 ** 9}')
    os.makedirs(path)
    return path


def meter(mood=0.0, frame=None, highlights=5.0):
    """Set the exposure as a camera would, from a tiny test render: call it after render_settings(). mood: stops brighter or
    darker than neutral (night about -1.5, high key +0.7). highlights: how bright the brightest 2% may get before it holds back."""
    import array
    s = bpy.context.scene
    old = (s.render.resolution_percentage, s.cycles.samples, s.render.use_motion_blur, s.render.filepath)
    if frame is not None:
        s.frame_set(frame)
    path = os.path.join(scratch('meter'), 'meter.exr')
    s.render.resolution_percentage, s.cycles.samples, s.render.use_motion_blur = max(4, round(16000 / s.render.resolution_x)), 24, False
    s.render.image_settings.file_format, s.render.image_settings.color_mode = 'OPEN_EXR', 'RGBA'
    s.render.filepath = path
    bpy.ops.render.render(write_still=True)
    img = bpy.data.images.load(path)
    px = array.array('f', [0.0]) * len(img.pixels)
    img.pixels.foreach_get(px)
    bpy.data.images.remove(img)
    os.remove(path)
    os.rmdir(os.path.dirname(path))
    bare = s.render.film_transparent   # Then only what is there counts, not the emptiness round it.
    lum = sorted(max(1e-4, .2126 * px[i] + .7152 * px[i + 1] + .0722 * px[i + 2]) for i in range(0, len(px), 4) if not bare or px[i + 3] > .6) or [.16]
    # The middle of the picture's tones decides; pitch black and blazing tenths do not count.
    n = len(lum)
    core = lum[n // 10:n - n // 10]
    mean = math.exp(sum(math.log(v) for v in core) / len(core))
    want = math.log2(.16 / mean)
    room = math.log2(highlights / lum[int(n * .98)])
    stops = max(-6.0, min(6.0, min(want, max(room, want - .9)) + mood))
    s.render.resolution_percentage, s.cycles.samples, s.render.use_motion_blur, s.render.filepath = old
    s.render.image_settings.file_format, s.render.image_settings.color_depth = 'PNG', '8'
    s.view_settings.exposure = stops
    print(f'cine: exposure {stops:+.1f}')
    return stops


def render(path, frame=None):
    s = bpy.context.scene
    if frame is not None:
        s.frame_set(frame)
    s.render.image_settings.file_format = 'PNG'
    s.render.image_settings.color_depth = '8'
    s.render.filepath = path
    if os.path.exists(path):
        os.remove(path)
    bpy.ops.render.render(write_still=True)
    if not os.path.exists(path):  # Blender reports a full graphics card, but goes on.
        raise RuntimeError(f'Blender made no picture of frame {s.frame_current}; often the graphics card is full: use fewer or lighter things')
    return path

# ---------------------------------------------------------------- objects

def link(obj, parent=None):
    bpy.context.scene.collection.objects.link(obj)
    if parent is not None:
        obj.parent = parent
    return obj


def empty(name='group', loc=(0, 0, 0)):
    o = link(bpy.data.objects.new(name, None))
    o.location = loc
    return o


def mesh_object(name, verts, faces, mat=None, smooth=False, parent=None, angle=None):
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(v) for v in verts], [], faces)
    me.validate()
    if smooth:
        me.polygons.foreach_set('use_smooth', [True] * len(me.polygons))
    o = link(bpy.data.objects.new(name, me), parent)
    if mat is not None:
        me.materials.append(mat)
    if angle is not None:
        with bpy.context.temp_override(object=o, active_object=o, selected_objects=[o], selected_editable_objects=[o]):
            bpy.ops.object.shade_smooth_by_angle(angle=math.radians(angle))
    return o


def copy_of(obj, loc=(0, 0, 0), rot=(0, 0, 0), scale=(1, 1, 1), parent=None):
    """Another object with the same mesh; costs next to no memory."""
    o = bpy.data.objects.new(obj.name, obj.data)
    for m in obj.modifiers:
        n = o.modifiers.new(m.name, m.type)
        for p in m.bl_rna.properties:
            if not p.is_readonly and p.identifier not in ('name', 'type'):
                try:
                    setattr(n, p.identifier, getattr(m, p.identifier))
                except (AttributeError, TypeError):
                    pass
    link(o, parent)
    o.location, o.rotation_euler, o.scale = loc, rot, scale if hasattr(scale, '__len__') else (scale,) * 3
    return o


def box(name, size, loc=(0, 0, 0), mat=None, bevel=0.015, parent=None):
    x, y, z = (s / 2 for s in size)
    v = [(-x, -y, -z), (x, -y, -z), (x, y, -z), (-x, y, -z), (-x, -y, z), (x, -y, z), (x, y, z), (-x, y, z)]
    o = mesh_object(name, v, [(3, 2, 1, 0), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)], mat, parent=parent)
    o.location = loc
    if bevel:
        m = o.modifiers.new('edge', 'BEVEL')
        m.width, m.segments = bevel, 2
    return o


def lathe(name, profile, mat=None, segments=48, flutes=0, flute_depth=0.0, flute_range=None, parent=None, square=0.0):
    """Turn a profile [(radius, height), ...] around z. Flutes carve grooves; square > 0 pulls the plan towards a square."""
    verts, faces = [], []
    n = max(segments, flutes * 8)
    for r, z in profile:
        cut = flutes and (flute_range is None or flute_range[0] <= z <= flute_range[1])
        for i in range(n):
            a = TAU * i / n
            k = r * (1 - flute_depth * (0.5 - 0.5 * math.cos(a * flutes)) ** 0.6) if cut else r
            if square:
                k *= 1 + square * (1 / max(abs(math.cos(a)), abs(math.sin(a))) - 1)
            verts.append((k * math.cos(a), k * math.sin(a), z))
    for j in range(len(profile) - 1):
        for i in range(n):
            faces.append((j * n + i, j * n + (i + 1) % n, (j + 1) * n + (i + 1) % n, (j + 1) * n + i))
    return mesh_object(name, verts, faces, mat, parent=parent, angle=35)


def slab(name, outlines, depth, mat=None, bevel=0.02, parent=None, resolution=2):
    """A plate cut from closed outlines [(x, z), ...]; outlines inside others become holes. It stands in the xz plane."""
    cu = bpy.data.curves.new(name, 'CURVE')
    cu.dimensions, cu.fill_mode = '2D', 'BOTH'
    cu.extrude, cu.bevel_depth, cu.bevel_resolution = max(depth / 2 - bevel, 0.001), bevel, resolution
    for points in outlines:
        sp = cu.splines.new('POLY')
        sp.points.add(len(points) - 1)
        for p, (x, z) in zip(sp.points, points):
            p.co = (x, z, 0, 1)
        sp.use_cyclic_u = True
    tmp = link(bpy.data.objects.new(name, cu))
    me = bpy.data.meshes.new_from_object(tmp.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    bpy.data.objects.remove(tmp)
    me.transform(Matrix.Rotation(math.radians(90), 4, 'X'))
    me.materials.clear()
    if mat is not None:
        me.materials.append(mat)
    o = link(bpy.data.objects.new(name, me), parent)
    with bpy.context.temp_override(object=o, active_object=o, selected_objects=[o], selected_editable_objects=[o]):
        bpy.ops.object.shade_smooth_by_angle(angle=math.radians(40))
    return o


def moulding(name, points, radius, mat=None, closed=False, parent=None, y=0.0):
    """A round moulding that follows [(x, z), ...]."""
    cu = bpy.data.curves.new(name, 'CURVE')
    cu.dimensions, cu.bevel_depth, cu.bevel_resolution = '3D', radius, 3
    sp = cu.splines.new('POLY')
    sp.points.add(len(points) - 1)
    for p, (x, z) in zip(sp.points, points):
        p.co = (x, y, z, 1)
    sp.use_cyclic_u = closed
    o = link(bpy.data.objects.new(name, cu), parent)
    if mat is not None:
        cu.materials.append(mat)
    return o

# ---------------------------------------------------------------- instancing by numbers

def _instancer(pieces):
    """Geometry nodes that put a collection's objects on points by the attributes rot, scl and pick."""
    label = 'cine ' + pieces.name
    g = bpy.data.node_groups.get(label)
    if g:
        return g
    g = bpy.data.node_groups.new(label, 'GeometryNodeTree')
    g.interface.new_socket('Geometry', in_out='INPUT', socket_type='NodeSocketGeometry')
    g.interface.new_socket('Geometry', in_out='OUTPUT', socket_type='NodeSocketGeometry')
    n, l = g.nodes, g.links
    gi, go = n.new('NodeGroupInput'), n.new('NodeGroupOutput')
    info = n.new('GeometryNodeCollectionInfo')
    info.inputs['Separate Children'].default_value = True
    info.inputs['Reset Children'].default_value = True
    inst = n.new('GeometryNodeInstanceOnPoints')
    inst.inputs['Pick Instance'].default_value = True

    def attr(name, kind):
        a = n.new('GeometryNodeInputNamedAttribute')
        a.data_type = kind
        a.inputs['Name'].default_value = name
        return a.outputs['Attribute']
    e2r = n.new('FunctionNodeEulerToRotation')
    l.new(attr('rot', 'FLOAT_VECTOR'), e2r.inputs[0])
    l.new(e2r.outputs[0], inst.inputs['Rotation'])
    l.new(attr('scl', 'FLOAT_VECTOR'), inst.inputs['Scale'])
    l.new(attr('pick', 'INT'), inst.inputs['Instance Index'])
    l.new(gi.outputs['Geometry'], inst.inputs['Points'])
    info.inputs['Collection'].default_value = pieces
    l.new(info.outputs[0], inst.inputs['Instance'])
    l.new(inst.outputs[0], go.inputs[0])
    return g


def collection_of(name, objects):
    c = bpy.data.collections.new(name)
    for o in objects:
        for u in list(o.users_collection):
            u.objects.unlink(o)
        c.objects.link(o)
    return c


def scatter(name, pieces, places, parent=None):
    """Put pieces (a collection) at places [(position, euler, scale), ...]; tens of thousands are fine."""
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(p[0]) for p in places], [], [])
    # Fill each one before making the next: in Blender 4 a new one moves the others, and what points to them is lost.
    me.attributes.new('rot', 'FLOAT_VECTOR', 'POINT').data.foreach_set('vector', [v for p in places for v in p[1]])
    me.attributes.new('scl', 'FLOAT_VECTOR', 'POINT').data.foreach_set('vector', [v for p in places for v in (p[2] if hasattr(p[2], '__len__') else (p[2],) * 3)])
    me.attributes.new('pick', 'INT', 'POINT').data.foreach_set('value', [random.randrange(1 << 16) for _ in places])
    o = link(bpy.data.objects.new(name, me), parent)
    m = o.modifiers.new('instances', 'NODES')
    m.node_group = _instancer(pieces)
    return o


def surface_points(obj, count, seed=1, keep=None):
    """Random (point, normal) pairs spread evenly over an object's surface; keep(point, normal) filters them."""
    rnd = random.Random(seed)
    dg = bpy.context.evaluated_depsgraph_get()
    ev = obj.evaluated_get(dg)
    me = ev.to_mesh()
    me.calc_loop_triangles()
    m, nm = obj.matrix_world, obj.matrix_world.to_3x3().inverted_safe().transposed()
    tris = me.loop_triangles
    v = me.vertices
    out = []
    if keep is None:
        keep = lambda p, n: True
    for t in rnd.choices(tris, weights=[t.area for t in tris], k=count):
        a, b = rnd.random(), rnd.random()
        if a + b > 1:
            a, b = 1 - a, 1 - b
        p0, p1, p2 = (v[i].co for i in t.vertices)
        n0, n1, n2 = (v[i].normal for i in t.vertices)
        p = m @ (p0 + (p1 - p0) * a + (p2 - p0) * b)
        n = (nm @ (n0 * (1 - a - b) + n1 * a + n2 * b)).normalized()
        if keep(p, n):
            out.append((p, n))
    ev.to_mesh_clear()
    return out


def facing(normal, tilt=0.0, seed_rnd=random):
    """Euler that lays a piece (its face along +z, its tip along +y) on a normal, tilted up and turned at random."""
    q = normal.to_track_quat('Z', 'Y')
    q = q @ Euler((tilt, 0, 0)).to_quaternion() if tilt == 0 else q @ Euler((0, 0, seed_rnd.uniform(0, TAU))).to_quaternion() @ Euler((tilt, 0, 0)).to_quaternion()
    return q.to_euler()

# ---------------------------------------------------------------- materials

class Nodes:
    """Short hands for writing node trees."""

    def __init__(self, tree):
        self.t, self.n, self.l = tree, tree.nodes, tree.links

    def add(self, kind, inputs=None, **props):
        node = self.n.new(kind)
        for k, v in props.items():
            setattr(node, k, v)
        for k, v in (inputs or {}).items():
            s = node.inputs[k]
            if isinstance(v, bpy.types.NodeSocket):
                self.l.new(v, s)
            else:
                s.default_value = v
        return node

    def noise(self, vec, scale, detail=6, rough=0.55, distortion=0.0, out='Fac'):
        n = self.add('ShaderNodeTexNoise', {'Scale': scale, 'Detail': detail, 'Roughness': rough, 'Distortion': distortion})
        if vec is not None:
            self.l.new(vec, n.inputs['Vector'])
        return n.outputs[0 if out == 'Fac' else 1]

    def math(self, op, a, b=0.0, clamp=False):
        n = self.add('ShaderNodeMath', {0: a, 1: b}, operation=op)
        n.use_clamp = clamp
        return n.outputs[0]

    def ramp(self, fac, stops, mode='LINEAR'):
        n = self.add('ShaderNodeValToRGB', {0: fac})
        r = n.color_ramp
        r.interpolation = mode
        while len(r.elements) < len(stops):
            r.elements.new(0.5)
        for e, (pos, col) in zip(r.elements, stops):
            e.position = pos
            e.color = rgb(col) if isinstance(col, str) else (col, col, col, 1)
        return n.outputs[0]

    def mix(self, fac, a, b, blend='MIX'):
        n = self.add('ShaderNodeMix', data_type='RGBA', blend_type=blend)
        for i, v in ((0, fac), (6, a), (7, b)):
            if isinstance(v, bpy.types.NodeSocket):
                self.l.new(v, n.inputs[i])
            else:
                n.inputs[i].default_value = rgb(v) if isinstance(v, str) else v
        return n.outputs[2]

    def bump(self, height, strength, distance=0.02, normal=None):
        n = self.add('ShaderNodeBump', {'Height': height, 'Strength': strength, 'Distance': distance})
        if normal is not None:
            self.l.new(normal, n.inputs['Normal'])
        return n.outputs[0]

    def along_grain(self, vec):
        """Turns a pattern that runs upwards so that it runs the way lay_grain() has found for the object."""
        way = self.add('ShaderNodeAttribute', attribute_name='grain', attribute_type='OBJECT').outputs['Fac']
        x, y, z = self.add('ShaderNodeSeparateXYZ', {0: vec}).outputs
        for least, turned in ((.5, (z, y, x)), (1.5, (x, z, y))):
            other = self.add('ShaderNodeCombineXYZ', dict(enumerate(turned))).outputs[0]
            n = self.add('ShaderNodeMix', data_type='VECTOR')
            for i, v in ((0, self.math('GREATER_THAN', way, least)), (4, vec), (5, other)):
                self.l.new(v, n.inputs[i])
            vec = n.outputs[1]
        return vec

    def coords(self, kind='Object', scale=(1, 1, 1)):
        c = self.add('ShaderNodeTexCoord').outputs[kind]
        return self.add('ShaderNodeMapping', {'Vector': c, 'Scale': scale}).outputs[0]


def lay_grain(objects=None):
    """Lets the grain of wood run along the longest side of each part, as a joiner would cut it. A part that has o['grain'] already
    (0 up, 1 along x, 2 along y) keeps it."""
    for o in objects or bpy.context.scene.objects:
        if 'grain' in o or not any(s.material is not None and s.material.get('wood') for s in getattr(o, 'material_slots', ())):
            continue
        x, y, z = (max(c[i] for c in o.bound_box) - min(c[i] for c in o.bound_box) for i in range(3))
        o['grain'] = 0.0 if z >= max(x, y) else 1.0 if x >= y * .999 else 2.0


def material(name):
    m = bpy.data.materials.new(name)
    t = Nodes(nodes_of(m))
    t.n.clear()
    out = t.add('ShaderNodeOutputMaterial')
    p = t.add('ShaderNodeBsdfPrincipled')
    t.l.new(p.outputs[0], out.inputs['Surface'])
    return m, t, p, out


def stone(name='carved stone', base='#8d6b50', dark='#3a271c', light='#c4a07c', scale=1.0, wear=1.0, rough=0.82):
    """Weathered sandstone: colour that drifts, dirt in the recesses, worn light edges, chisel marks and pores."""
    m, t, p, _ = material(name)
    v = t.coords('Object', (scale,) * 3)
    big = t.noise(v, 0.9, 4)
    mid = t.noise(v, 7, 8, 0.65)
    col = t.mix(t.ramp(big, [(0.35, 0.0), (0.65, 1.0)]), base, light)
    col = t.mix(t.math('MULTIPLY', t.ramp(mid, [(0.42, 1.0), (0.6, 0.0)]), 0.55), col, dark)
    # Rain streaks run down.
    streak = t.noise(t.coords('Object', (9 * scale, 9 * scale, 0.5 * scale)), 1.2, 5)
    col = t.mix(t.math('MULTIPLY', t.ramp(streak, [(0.5, 0.0), (0.72, 1.0)]), 0.45), col, dark)
    ao = t.add('ShaderNodeAmbientOcclusion', {'Distance': 0.35}, samples=8)
    col = t.mix(t.ramp(ao.outputs['AO'], [(0.15, 0.9), (0.75, 0.0)]), col, dark)
    geo = t.add('ShaderNodeNewGeometry')
    edge = t.ramp(geo.outputs['Pointiness'], [(0.5, 0.0), (0.58, 1.0)])
    col = t.mix(t.math('MULTIPLY', edge, 0.55 * wear), col, light)
    t.l.new(col, p.inputs['Base Color'])
    t.l.new(t.ramp(mid, [(0.3, rough - 0.12), (0.7, min(1, rough + 0.1))]), p.inputs['Roughness'])
    vor = t.add('ShaderNodeTexVoronoi', {'Vector': v, 'Scale': 60.0})
    h = t.math('ADD', t.math('MULTIPLY', mid, 0.6), t.math('MULTIPLY', vor.outputs[0], 0.25))
    t.l.new(t.bump(h, 0.55, 0.02), p.inputs['Normal'])
    return m


def polished_floor(name='polished wood', a='#5a3520', b='#2a150c', tile=(1.6, 0.42), rough=0.22):
    """Dark boards or slabs with seams, worn gloss and a clear coat."""
    m, t, p, _ = material(name)
    v = t.coords('Object')
    brick = t.add('ShaderNodeTexBrick', {'Vector': v, 'Color1': rgb(a), 'Color2': rgb(b), 'Mortar': (0.004, 0.002, 0.001, 1),
                                         'Scale': 1.0, 'Mortar Size': 0.008, 'Brick Width': tile[0], 'Row Height': tile[1]})
    grain = t.noise(t.coords('Object', (1.2, 26, 1)), 3, 8, 0.7, 0.6)
    col = t.mix(0.65, brick.outputs[0], t.ramp(grain, [(0.3, '#1a0c06'), (0.7, '#ffffff')]), 'MULTIPLY')
    t.l.new(col, p.inputs['Base Color'])
    t.l.new(t.ramp(t.noise(v, 5, 6), [(0.3, rough * 0.6), (0.75, rough * 2.2)]), p.inputs['Roughness'])
    p.inputs['Coat Weight'].default_value, p.inputs['Coat Roughness'].default_value = 0.35, 0.12
    h = t.math('SUBTRACT', t.math('MULTIPLY', grain, 0.25), brick.outputs[1])
    t.l.new(t.bump(h, 0.35, 0.01), p.inputs['Normal'])
    return m


def dark_water(name='dark water', colour='#04141a', depth_tint='#0a3440', ripple=0.12, rough=0.03, rings=None):
    """Still deep water seen from above: almost a mirror, broken by ripples of three sizes; rings=(x, y) spread from a point."""
    m, t, p, _ = material(name)
    p.inputs['Base Color'].default_value = rgb(colour)
    p.inputs['Roughness'].default_value, p.inputs['IOR'].default_value = rough, 1.33
    p.inputs['Specular IOR Level'].default_value = 0.9
    # Light that comes back out of the depth gives dark water its colour where it mirrors nothing.
    p.inputs['Emission Color'].default_value, p.inputs['Emission Strength'].default_value = rgb(depth_tint), 0.35
    c = t.add('ShaderNodeTexCoord').outputs['Object']
    phase = t.add('ShaderNodeValue')
    phase.label = 'time'
    phase.outputs[0].default_value = 0
    phase.outputs[0].keyframe_insert('default_value', frame=1)
    phase.outputs[0].default_value = 3
    phase.outputs[0].keyframe_insert('default_value', frame=250)

    def wave(sx, sy, scale, detail):
        mp = t.add('ShaderNodeMapping', {'Vector': c, 'Scale': (sx, sy, 1)})
        n = t.add('ShaderNodeTexNoise', {'Vector': mp.outputs[0], 'W': phase.outputs[0], 'Scale': scale, 'Detail': detail, 'Roughness': 0.5}, noise_dimensions='4D')
        return n.outputs[0]
    h = t.math('ADD', t.math('MULTIPLY', wave(1, 2.2, 0.9, 2), 1.0), t.math('ADD', t.math('MULTIPLY', wave(1, 3, 5, 3), 0.35), t.math('MULTIPLY', wave(1, 2, 22, 2), 0.06)))
    if rings:
        d = t.add('ShaderNodeVectorMath', {0: c, 1: (rings[0], rings[1], 0)}, operation='DISTANCE').outputs['Value']
        s = t.math('SINE', t.math('SUBTRACT', t.math('MULTIPLY', d, 9), t.math('MULTIPLY', phase.outputs[0], 6)))
        fall = t.math('DIVIDE', 0.35, t.math('ADD', d, 0.6))
        h = t.math('ADD', h, t.math('MULTIPLY', s, fall))
    t.l.new(t.bump(h, ripple, 0.12), p.inputs['Normal'])
    return m


def petal_material(name='petal', deep='#5c0410', mid='#c00f22', tip='#f0404a', translucency=0.35):
    """Velvet petals: a dark throat, a lighter rim, fine veins, light shining through, and no two of one colour."""
    m, t, p, out = material(name)
    uv = t.add('ShaderNodeTexCoord').outputs['UV']
    sep = t.add('ShaderNodeSeparateXYZ', {0: uv})
    along = t.ramp(sep.outputs[1], [(0.0, deep), (0.35, mid), (0.85, mid), (1.0, tip)])
    veins = t.noise(t.add('ShaderNodeMapping', {'Vector': uv, 'Scale': (26, 2.2, 1)}).outputs[0], 2.2, 6, 0.6, 0.8)
    col = t.mix(0.35, along, t.ramp(veins, [(0.35, '#7a2028'), (0.65, '#ffffff')]), 'MULTIPLY')
    rnd = t.add('ShaderNodeObjectInfo').outputs['Random']
    hsv = t.add('ShaderNodeHueSaturation', {'Color': col})
    t.l.new(t.math('ADD', 0.485, t.math('MULTIPLY', rnd, 0.03)), hsv.inputs['Hue'])
    t.l.new(t.math('ADD', 0.45, t.math('MULTIPLY', t.math('FRACT', t.math('MULTIPLY', rnd, 7.31)), 0.85)), hsv.inputs['Value'])
    t.l.new(hsv.outputs[0], p.inputs['Base Color'])
    p.inputs['Roughness'].default_value = 0.42
    p.inputs['Sheen Weight'].default_value, p.inputs['Sheen Roughness'].default_value = 0.35, 0.35
    t.l.new(t.bump(veins, 0.35, 0.002), p.inputs['Normal'])
    tr = t.add('ShaderNodeBsdfTranslucent', {'Color': hsv.outputs[0]})
    mx = t.add('ShaderNodeMixShader', {0: translucency, 1: p.outputs[0], 2: tr.outputs[0]})
    t.l.new(mx.outputs[0], out.inputs['Surface'])
    return m


def gold(name='gold', colour='#d9a441', rough=0.22):
    m, t, p, _ = material(name)
    p.inputs['Base Color'].default_value, p.inputs['Metallic'].default_value = rgb(colour), 1
    t.l.new(t.ramp(t.noise(t.coords(), 30, 6), [(0.3, rough * 0.6), (0.7, rough * 1.8)]), p.inputs['Roughness'])
    return m


def skin(name='skin', tone='#6b3a28', blood='#a02818', cracks=0.0, crack_scale=9, wet=0.0, size=1.0):
    """Skin with light under it, uneven colour, pores and fine creases; cracks > 0 adds molten-gold seams, kintsugi style.
    size: how many times larger than life the figure is; crack_scale: seams per metre of a life-size body."""
    m, t, p, out = material(name)
    v = t.coords('Object')
    blotch = t.noise(v, 6, 6)
    col = t.mix(t.math('MULTIPLY', t.ramp(blotch, [(0.4, 0.0), (0.7, 1.0)]), 0.16), tone, blood)
    t.l.new(col, p.inputs['Base Color'])
    p.inputs['Subsurface Weight'].default_value = 0.22
    p.inputs['Subsurface Radius'].default_value = (1.0, 0.35, 0.2)
    p.inputs['Subsurface Scale'].default_value = 0.008 * size
    p.inputs['Coat Weight'].default_value, p.inputs['Coat Roughness'].default_value = 0.05 + 0.7 * wet, 0.22
    pores = t.add('ShaderNodeTexVoronoi', {'Vector': v, 'Scale': 420.0}).outputs[0]
    fine = t.noise(v, 160, 6, 0.7)
    t.l.new(t.ramp(t.noise(v, 24, 5), [(0.3, 0.44 - 0.2 * wet), (0.7, 0.66 - 0.25 * wet)]), p.inputs['Roughness'])
    crease = t.add('ShaderNodeTexVoronoi', {'Vector': v, 'Scale': 190.0}, feature='DISTANCE_TO_EDGE').outputs[0]
    h = t.math('ADD', t.math('MULTIPLY', pores, 0.5), t.math('ADD', t.math('MULTIPLY', fine, 0.45), t.math('MULTIPLY', t.ramp(crease, [(0.0, 0.0), (0.10, 1.0)]), 0.10)))
    nrm = t.bump(h, 0.32, 0.0014 * size)
    if cracks > 0:
        shake = t.add('ShaderNodeVectorMath', {0: t.noise(v, crack_scale * 3, 8, 0.7, 0, 'Color'), 1: (.5, .5, .5)}, operation='SUBTRACT').outputs[0]
        shake = t.add('ShaderNodeVectorMath', {0: shake, 'Scale': .55 / crack_scale}, operation='SCALE').outputs[0]
        bent = t.add('ShaderNodeVectorMath', {0: v, 1: shake}, operation='ADD').outputs[0]
        cell = t.add('ShaderNodeTexVoronoi', {'Vector': bent, 'Scale': crack_scale}, feature='DISTANCE_TO_EDGE').outputs[0]
        some = t.ramp(t.noise(v, crack_scale * .55, 2), [(0.40, 0.0), (0.5, 1.0)])
        line = t.math('MULTIPLY', t.ramp(cell, [(0.0, 1.0), (0.006 * cracks, 1.0), (0.013 * cracks, 0.0)]), some)
        au = t.add('ShaderNodeBsdfPrincipled', {'Base Color': rgb('#f2b85a'), 'Metallic': 1.0, 'Roughness': 0.2,
                                                'Emission Color': rgb('#ff9a30'), 'Emission Strength': 0.12})
        gn = t.bump(t.math('ADD', line, t.math('MULTIPLY', t.noise(v, 80, 5), 0.5)), 0.7, 0.003 * size)
        t.l.new(gn, au.inputs['Normal'])
        nrm = t.bump(line, 0.6, 0.004 * size, nrm)
        mx = t.add('ShaderNodeMixShader', {0: line, 1: p.outputs[0], 2: au.outputs[0]})
        t.l.new(mx.outputs[0], out.inputs['Surface'])
    t.l.new(nrm, p.inputs['Normal'])
    return m


def glow(name, colour, strength):
    m, t, _, out = material(name)
    e = t.add('ShaderNodeEmission', {'Color': rgb(colour), 'Strength': strength})
    t.l.new(e.outputs[0], out.inputs['Surface'])
    return m

# ---------------------------------------------------------------- architecture (Rajput and Mughal forms)

def cusped_arch(width, height, spring=0.52, lobes=9, cusp=0.16, point=0.10, steps=10):
    """Outline of a scalloped arch opening from the left foot over the crown to the right foot, as (x, z)."""
    r, z0 = width / 2, height * spring
    rise = height - z0
    out = [(-r, 0), (-r, z0 * 0.5), (-r, z0)]
    for i in range(lobes):
        a0, a1 = math.pi * (1 - i / lobes), math.pi * (1 - (i + 1) / lobes)
        for k in range(steps + 1):
            f = k / steps
            a = a0 + (a1 - a0) * f
            # Each lobe bulges outward between two cusps that hang into the opening.
            k_in = 1 - cusp * (1 - math.sin(math.pi * f) ** 0.75)
            peak = 1 + point * max(0, 1 - abs(a - math.pi / 2) / 0.5) ** 2
            out.append((r * math.cos(a) * k_in, z0 + rise / (1 + point) * math.sin(a) * k_in * peak))
    return out + [(r, z0), (r, z0 * 0.5), (r, 0)]


def scaled(outline, k, foot=True):
    """An outline moved outward by a factor, feet kept on the ground."""
    zc = max(z for _, z in outline) * 0.5
    return [(x * k, z if (foot and z <= 0) else zc + (z - zc) * k) for x, z in outline]


def rosette(name, radius, mat, petals=12, layers=2, parent=None, relief=1.0):
    """A carved lotus medallion facing -y; relief near 0 makes a flat inlay."""
    verts, faces = [], []
    for layer in range(layers):
        rr = radius * (1 - 0.38 * layer)
        for i in range(petals):
            a = TAU * (i + 0.5 * layer) / petals
            w = math.pi / petals * 0.92
            b = len(verts)
            y = -0.05 * radius * (layer + 1)
            for f, s, lift in ((0.25, 0.25, 0.0), (0.6, 1.0, 0.5), (0.85, 0.75, 0.35), (1.0, 0.0, 0.0)):
                for side in (-1, 0, 1):
                    an = a + side * w * s
                    verts.append((rr * f * math.cos(an), relief * (y - (0.13 * radius * lift if side == 0 else 0) - 0.02 * radius), rr * f * math.sin(an)))
            for j in range(3):
                for k in range(2):
                    q = b + j * 3 + k
                    faces.append((q, q + 1, q + 4, q + 3))
    o = mesh_object(name, verts, faces, mat, smooth=True, parent=parent)
    sol = o.modifiers.new('thick', 'SOLIDIFY')
    sol.thickness = 0.05 * radius * max(relief, .15)
    c = lathe(name + ' heart', [(0, -0.02), (0.16, -0.02), (0.2, 0.03), (0.13, 0.09), (0, 0.11)], mat, 20, parent=o)
    c.scale = (radius, radius, radius * relief)
    c.rotation_euler = (math.radians(90), 0, 0)
    return o


def arch_wall(name, width, height, depth, opening, mat, trim=None, medallions=True, beads=True, parent=None):
    """A wall with a scalloped opening, stepped mouldings, a beaded rim and lotus medallions in the corners."""
    trim = trim or mat
    root = empty(name)
    if parent:
        root.parent = parent
    w = width / 2
    wall = slab(name + ' wall', [[(-w, 0), (w, 0), (w, height), (-w, height)], opening], depth, mat, 0.012, root)
    top = max(z for _, z in opening)
    half = max(x for x, _ in opening)
    for k, r, y in ((1.05, 0.035, 0.0), (1.13, 0.05, 0.015), (1.22, 0.03, 0.0)):
        if half * k < w and top * (0.5 + 0.5 * k) < height:
            for side in (-1, 1):
                moulding(f'{name} band', scaled(opening, k), r * half, trim, y=side * (depth / 2 + y), parent=root)
    if beads:
        bead = lathe('bead', [(0, -1), (0.6, -0.8), (1, 0), (0.6, 0.8), (0, 1)], trim, 10)
        pts = scaled(opening, 1.09)
        places, run = [], 0.0
        for (x0, z0), (x1, z1) in zip(pts, pts[1:]):
            d = math.hypot(x1 - x0, z1 - z0)
            while run < d:
                f = run / d
                places.append(((x0 + (x1 - x0) * f, -depth / 2 - 0.01, z0 + (z1 - z0) * f), (0, 0, 0), 0.022 * half))
                run += 0.075 * half
            run -= d
        scatter(name + ' beads', collection_of(name + ' bead', [bead]), places, root)
    if medallions:
        r = min(w - half * 0.55, height - top) * 0.42
        for side in (-1, 1):
            ro = rosette(name + ' lotus', max(r, 0.08), trim, parent=root)
            ro.location = (side * (w - r * 1.35), -depth / 2, height - r * 1.35)
    return root


def column(name, height, radius, mat, parent=None):
    """A lotus column: stepped base, bulbous foot, fluted shaft, rings and a flared capital."""
    h, r = height, radius
    p = [(0, 0), (1.7, 0), (1.7, .035), (1.5, .045), (1.5, .07), (1.25, .085), (1.42, .115), (1.3, .15), (1.0, .175), (1.12, .19), (1.12, .2), (.95, .21),
         (.92, .3), (.86, .5), (.82, .7), (1.0, .712), (1.0, .725), (.82, .737), (.95, .76), (1.25, .8), (1.32, .83), (1.05, .85), (1.05, .865), (1.5, .905), (1.75, .945),
         (1.8, .96), (1.8, 1.0), (0, 1.0)]
    return lathe(name, [(a * r, b * h) for a, b in p], mat, 48, flutes=16, flute_depth=0.10, flute_range=(0.21 * h, 0.70 * h), parent=parent)


def dome(name, radius, mat, parent=None, ribs=16):
    """An onion dome with ribs, a lotus collar and a finial."""
    r = radius
    p = [(1.02, 0), (1.08, .04), (1.0, .08), (1.04, .14), (1.12, .3), (1.13, .45), (1.05, .62), (.88, .8), (.64, .95), (.4, 1.07), (.22, 1.17), (.12, 1.27),
         (.16, 1.3), (.16, 1.33), (.07, 1.36), (.12, 1.42), (.13, 1.47), (.05, 1.54), (.03, 1.7), (0, 1.85)]
    return lathe(name, [(a * r, b * r) for a, b in p], mat, 96, flutes=ribs, flute_depth=0.055, flute_range=(0.12 * r, 1.1 * r), parent=parent)


def chhatri(name, size, mat, loc=(0, 0, 0), parent=None):
    """A domed kiosk on eight columns with a deep sloping eave."""
    root = empty(name, loc)
    if parent:
        root.parent = parent
    s = size
    box('plinth', (s * 1.25, s * 1.25, s * .12), (0, 0, s * .06), mat, .02, root)
    for x in (-1, 0, 1):
        for y in (-1, 0, 1):
            if x or y:
                c = column('post', s * .85, s * .045, mat, root)
                c.location = (x * s * .48, y * s * .48, s * .12)
    box('beam', (s * 1.15, s * 1.15, s * .09), (0, 0, s * 1.01), mat, .015, root)
    eave = lathe('eave', [(1.05, .02), (1.42, -.12), (1.42, -.09), (1.0, .09)], mat, 4, parent=root)
    eave.scale, eave.location, eave.rotation_euler = (s * .72,) * 3, (0, 0, s * 1.1), (0, 0, math.radians(45))
    lathe('drum', [(.62, 0), (.62, .1), (.58, .12)], mat, 48, parent=root).matrix_local = Matrix.Translation((0, 0, s * 1.12)) @ Matrix.Scale(s, 4)
    d = dome('dome', s * .52, mat, root)
    d.location = (0, 0, s * 1.22)
    return root


def balustrade(name, length, height, mat, pitch=0.28, parent=None):
    """A pierced stone screen between two rails."""
    root = empty(name)
    if parent:
        root.parent = parent
    n = max(1, round(length / pitch))
    p = length / n
    holes = []
    for i in range(n):
        cx = -length / 2 + p * (i + .5)
        for cz, k in ((height * .5, 1.0),):
            holes.append([(cx + math.cos(a) * p * .36 * k * (1 + .22 * math.cos(4 * a)), cz + math.sin(a) * height * .3 * k * (1 + .22 * math.cos(4 * a)))
                          for a in (TAU * j / 28 for j in range(28))])
    slab(name + ' screen', [[(-length / 2, 0), (length / 2, 0), (length / 2, height), (-length / 2, height)]] + holes, .07, mat, .008, root, 1)
    box('rail', (length, .16, .07), (0, 0, height + .03), mat, .015, root)
    box('foot', (length, .18, .07), (0, 0, .02), mat, .015, root)
    return root


def parapet(name, length, height, mat, pitch=0.32, parent=None):
    """A row of leaf-shaped merlons."""
    n = max(1, round(length / pitch))
    p = length / n
    leaf = [(-.46, 0), (-.46, .35), (-.3, .62), (-.1, .84), (0, 1), (.1, .84), (.3, .62), (.46, .35), (.46, 0)]
    one = slab(name + ' leaf', [[(x * p, z * height) for x, z in leaf]], .09, mat, .012)
    places = [((-length / 2 + p * (i + .5), 0, 0), (0, 0, 0), 1) for i in range(n)]
    return scatter(name, collection_of(name + ' leaves', [one]), places, parent)


def brackets(name, length, mat, pitch=0.5, size=0.28, parent=None):
    """Carved brackets under a cornice."""
    prof = [(0, 0), (.25, .02), (.42, .2), (.75, .3), (.8, .55), (1, .7), (1, 1), (0, 1)]
    one = slab(name + ' piece', [[(x * size, z * size) for x, z in prof]], size * .45, mat, .012)
    one.data.transform(Matrix.Rotation(math.radians(-90), 4, 'Z'))
    n = max(1, round(length / pitch))
    p = length / n
    return scatter(name, collection_of(name + ' pieces', [one]), [((-length / 2 + p * (i + .5), 0, 0), (0, 0, 0), 1) for i in range(n)], parent)


def palace(mat, dark=None, bays=4, bay=2.3, storey=3.0, gate=(4.6, 7.4), parent=None):
    """A two-storey courtyard front in the xz plane facing -y: a tall gate, arcaded wings, balconies, parapets and kiosks."""
    root = empty('palace')
    if parent:
        root.parent = parent
    gw, gh = gate
    opening = cusped_arch(gw * .62, gh * .80, .55, 9)
    arch_wall('gate', gw, gh, 1.3, opening, mat, parent=root)
    box('gate cornice', (gw + .5, 1.8, .22), (0, 0, gh + .1), mat, .03, root)
    brackets('gate brackets', gw + .2, mat, .42, .34, root).location = (0, -.66, gh - .34)
    parapet('gate parapet', gw + .4, .55, mat, .36, root).location = (0, -.6, gh + .2)
    wing = bays * bay
    arch = cusped_arch(bay * .72, storey * .80, .5, 7, .13)
    module = arch_wall('bay', bay, storey, .55, arch, mat, medallions=True, parent=root)
    parts = [module] + list(module.children_recursive)
    first = True
    for side in (-1, 1):
        for level in (0, 1):
            for i in range(bays):
                x, z = side * (gw / 2 + bay * (i + .5)), level * (storey + .35)
                if first:
                    module.location, first = (x, 0, z), False
                    continue
                again = empty('bay', (x, 0, z))
                again.parent = root
                for p in parts[1:]:
                    if p.parent == module:
                        c = copy_of(p, p.location, p.rotation_euler, p.scale, again)
                        for ch in p.children:
                            copy_of(ch, ch.location, ch.rotation_euler, ch.scale, c)
        cx = side * (gw / 2 + wing / 2)
        for level in (0, 1):
            z = level * (storey + .35)
            for i in range(bays + 1):
                c = column('pier', storey, .13, mat, root) if (side == -1 and level == 0 and i == 0) else None
                c = c or copy_of(bpy.data.objects['pier'], parent=root)
                c.location = (side * (gw / 2 + bay * i), -.42, z)
            box('cornice', (wing + .2, 1.15, .16), (cx, -.1, z + storey + .1), mat, .02, root)
            brackets('brackets', wing, mat, .46, .26, root).location = (cx, -.5, z + storey - .24)
        balustrade('balcony', wing, .7, mat, parent=root).location = (cx, -.55, storey + .35)
        parapet('parapet', wing, .45, mat, parent=root).location = (cx, -.45, 2 * storey + .55)
        chhatri('kiosk', 2.1, mat, (side * (gw / 2 + .2), .2, gh + .25), root)
        # Rooms behind the arches are deep and dark.
        box('room', (wing, .2, 2 * storey + .8), (cx, 2.2, storey + .3), dark or mat, 0, root)
        box('room floor', (wing, 2.4, .15), (cx, 1.1, storey + .2), dark or mat, 0, root)
        box('room roof', (wing, 2.6, .15), (cx, 1.0, 2 * storey + .5), dark or mat, 0, root)
    return root


def arcade(mat, count=6, spacing=3.0, width=4.4, height=6.0, parent=None):
    """A hall of nested arches along +y to move the camera through."""
    root = empty('arcade')
    if parent:
        root.parent = parent
    opening = cusped_arch(width * .74, height * .84, .55, 9)
    first = arch_wall('hall arch', width + 1.4, height, .5, opening, mat, parent=root)
    for i in range(1, count):
        again = empty('hall arch', (0, i * spacing, 0))
        again.parent = root
        for p in first.children:
            c = copy_of(p, p.location, p.rotation_euler, p.scale, again)
            for ch in p.children:
                copy_of(ch, ch.location, ch.rotation_euler, ch.scale, c)
    post = column('hall column', height * .47, .17, mat, root)
    post.location = (-width * .40, -.42, 0)
    for i in range(count):
        for side in (-1, 1):
            for y in (-.42, .42):
                if i or side > 0 or y > 0:
                    copy_of(post, (side * width * .40, i * spacing + y, 0), parent=root)
    for side in (-1, 1):
        box('hall wall', (.4, spacing * count, height), (side * (width / 2 + .75), spacing * (count - 1) / 2, height / 2), mat, .02, root)
    box('hall roof', (width + 2, spacing * count, .3), (0, spacing * (count - 1) / 2, height + .15), mat, .02, root)
    return root


def steps(name, width, count, mat, tread=0.42, rise=0.18, loc=(0, 0, 0), parent=None):
    """A flight that descends towards -y."""
    root = empty(name, loc)
    if parent:
        root.parent = parent
    for i in range(count):
        box('step', (width + i * .24, tread * (i + 1) * 2, rise), (0, 0, -rise * (i + .5)), mat, .02, root)
    return root

# ---------------------------------------------------------------- petals

def petal_pieces(mat, size=0.05, variants=6, seed=3):
    """Different curled petals, tips along +y and faces along +z."""
    rnd = random.Random(seed)
    made = []
    for k in range(variants):
        nu, nv = 9, 11
        cup, curl, twist, notch = rnd.uniform(.18, .5), rnd.uniform(.05, .6), rnd.uniform(-.25, .25), rnd.uniform(0, .12)
        verts, uvs = [], []
        for j in range(nv):
            v = j / (nv - 1)
            half = .54 * (v + .03) ** .62 * max(0, 1 - v ** 5) ** .5 + .012
            for i in range(nu):
                u = i / (nu - 1) * 2 - 1
                x, y = u * half, v * (1 - notch * (1 - abs(u)) * v ** 8)
                z = cup * (u * u) * half + curl * v ** 3 * .5 - .12 * math.sin(v * math.pi)
                z += .035 * math.sin(u * 5 + k) * v + twist * u * v * .4 + .02 * noise.noise(Vector((u * 3, v * 3, k * 9)))
                verts.append((x * size, (y - .1) * size, z * size))
                uvs.append((i / (nu - 1), v))
        faces = [(j * nu + i, j * nu + i + 1, (j + 1) * nu + i + 1, (j + 1) * nu + i) for j in range(nv - 1) for i in range(nu - 1)]
        o = mesh_object(f'petal {k}', verts, faces, mat, smooth=True)
        layer = o.data.uv_layers.new(name='UVMap')
        for loop in o.data.loops:
            layer.data[loop.index].uv = uvs[loop.vertex_index]
        made.append(o)
    return collection_of('petals', made)


def cover(obj, pieces, count, size=(0.7, 1.4), tilt=(20, 65), seed=5, keep=None, lift=0.0):
    """Clothe a surface in overlapping petals."""
    rnd = random.Random(seed)
    places = []
    for p, n in surface_points(obj, count, seed, keep):
        places.append((p + n * lift, facing(n, math.radians(rnd.uniform(*tilt)), rnd), rnd.uniform(*size)))
    return scatter(obj.name + ' petals', pieces, places)


def blown(pieces, origin, wind, count, spread=0.5, reach=3.0, size=(0.6, 1.3), seed=8):
    """Petals torn off by the wind: dense at the source, thinning out along it. origin: points to start from."""
    rnd = random.Random(seed)
    w = Vector(wind).normalized()
    places = []
    for _ in range(count):
        t = rnd.random() ** 2.2
        o = Vector(rnd.choice(origin))
        drift = Vector((rnd.gauss(0, 1), rnd.gauss(0, 1), rnd.gauss(0, 1))) * spread * (.12 + t)
        swirl = noise.noise_vector(o * 1.3 + w * t * 3) * spread * t * 1.6
        places.append((o + w * t * reach + drift + swirl, [rnd.uniform(0, TAU) for _ in range(3)], rnd.uniform(*size)))
    return scatter('blown petals', pieces, places)


def floating(pieces, centre, radii, count, z=0.004, size=(0.7, 1.3), seed=9):
    """Petals on water, gathered in drifting rings around a centre."""
    rnd = random.Random(seed)
    places = []
    for _ in range(count):
        r = rnd.choice(radii) * (1 + rnd.gauss(0, .055)) if rnd.random() < .8 else rnd.uniform(.3, 1.35) * max(radii)
        a = rnd.uniform(0, TAU)
        dens = noise.noise(Vector((math.cos(a) * 1.6, math.sin(a) * 1.6, r * .8)))
        if dens < rnd.uniform(-.5, .25):
            continue
        r *= 1 + .1 * math.sin(a * 2 + r)
        places.append(((centre[0] + r * math.cos(a), centre[1] + r * math.sin(a), z), (rnd.gauss(0, .13), rnd.gauss(0, .13), rnd.uniform(0, TAU)), rnd.uniform(*size)))
    return scatter('floating petals', pieces, places)

# ---------------------------------------------------------------- figure

def bust(name='bust', height=1.0, mat=None, loc=(0, 0, 0), voxel=0.012):
    """Head, neck and shoulders of a mannequin from blended ellipsoids, facing -y. Good at a distance or clothed in petals.
    For a face that fills the frame, import a sculpted or scanned head instead."""
    mb = bpy.data.metaballs.new(name)
    mb.resolution, mb.render_resolution, mb.threshold = voxel * 1.6, voxel, .55
    # (centre, radii, negative) in units of the figure's height; z = 0 is the waterline under the shoulders.
    parts = [((0, .02, .77), (.150, .185, .195)), ((0, -.035, .70), (.118, .150, .165)), ((0, -.075, .615), (.080, .092, .070)), ((0, -.03, .60), (.105, .11, .07)),
             ((0, -.19, .70), (.022, .035, .055)), ((0, -.206, .672), (.030, .026, .021)), ((.052, -.15, .752), (.062, .045, .022)), ((-.052, -.15, .752), (.062, .045, .022)),
             ((0, -.168, .635), (.045, .028, .013)), ((0, -.163, .616), (.040, .030, .014)), ((0, -.148, .578), (.036, .035, .028)),
             ((.075, -.105, .675), (.045, .06, .04)), ((-.075, -.105, .675), (.045, .06, .04)), ((.150, .02, .70), (.018, .036, .055)), ((-.150, .02, .70), (.018, .036, .055)),
             ((0, .035, .50), (.092, .098, .16)), ((0, .05, .36), (.20, .13, .12)), ((.17, .05, .27), (.17, .13, .13)), ((-.17, .05, .27), (.17, .13, .13)),
             ((.30, .05, .19), (.11, .12, .15)), ((-.30, .05, .19), (.11, .12, .15)), ((0, .03, .12), (.33, .19, .22)), ((0, -.05, .16), (.24, .14, .16))]
    holes = [((.055, -.188, .712), (.036, .03, .023)), ((-.055, -.188, .712), (.036, .03, .023))]
    for group, neg in ((parts, False), (holes, True)):
        for c, r in group:
            e = mb.elements.new(type='ELLIPSOID')
            e.co = c
            m = max(r)
            e.radius, e.stiffness, e.use_negative = m * 1.55, 8 if not neg else 3, neg
            e.size_x, e.size_y, e.size_z = (v / m for v in r)
    tmp = link(bpy.data.objects.new(name, mb))
    bpy.context.view_layer.update()
    me = bpy.data.meshes.new_from_object(tmp.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    bpy.data.objects.remove(tmp)
    o = link(bpy.data.objects.new(name, me))
    me.polygons.foreach_set('use_smooth', [True] * len(me.polygons))
    if mat:
        me.materials.clear()
        me.materials.append(mat)
    o.scale, o.location = (height,) * 3, loc
    sm = o.modifiers.new('smooth', 'SMOOTH')
    sm.iterations = 3
    bpy.context.view_layer.update()
    return o

def human(path, part='Realistic - Head', mat=None, loc=(0, 0, 0), height=None, levels=3, turn=0.0):
    """A sculpted human from a .blend with Blender's free Human Base Meshes (CC0): part is the name, or a piece of it, of an
    asset collection or object. Returns (skin object, [eye objects]); height scales the whole; it faces -y."""
    with bpy.data.libraries.load(path, assets_only=True) as (src, dst):
        want = part.lower()
        cols = [c for c in src.collections if want in c.lower()]
        objs = [] if cols else [o for o in src.objects if want in o.lower()]
        if not cols and not objs:
            raise ValueError(f'no asset like {part!r}; there are {list(src.collections)} and {list(src.objects)}')
        dst.collections, dst.objects = cols[:1], objs[:1]
    found = [o for o in (dst.collections[0].all_objects if dst.collections else dst.objects) if o.type == 'MESH']
    root = empty('human')
    for o in found:
        link(o)
        if o.parent is None or o.parent not in found:
            o.parent = root
        for m in o.modifiers:
            if m.type in ('MULTIRES', 'SUBSURF'):
                top = getattr(m, 'total_levels', levels)
                m.levels = m.render_levels = min(levels, top) if m.type == 'MULTIRES' else levels
    body = max(found, key=lambda o: len(o.data.vertices) * (0.01 if 'eye' in o.name.lower() else 1))
    eyes = [o for o in found if 'eye' in o.name.lower() and 'brow' not in o.name.lower() and 'lash' not in o.name.lower()]
    # The assets stand side by side in their file; bring this one to the middle, feet on the ground.
    shift = Vector((body.location.x, body.location.y, 0))
    for o in found:
        if o.parent is root:
            o.location -= shift
    bpy.context.view_layer.update()
    if height:
        root.scale = (height / body.dimensions.z,) * 3
    root.location, root.rotation_euler = loc, (0, 0, turn)
    if mat is not None:
        body.data.materials.clear()
        body.data.materials.append(mat)
    bpy.context.view_layer.update()
    return body, eyes, root

def eyeball(eye, colour='#8a4a14', inner='#e09a3a', pupil=0.17, iris_size=0.47, look=(0, 0)):
    """Give a plain eyeball object an iris, a pupil, veins and a wet shine. look turns it, in degrees (right, up)."""
    r = max(eye.dimensions) / 2 / max(eye.matrix_world.to_scale())
    me = eye.data
    mid = sum((v.co for v in me.vertices), Vector()) / len(me.vertices)
    m, t, p, _ = material('eye')
    c = t.add('ShaderNodeVectorMath', {0: t.add('ShaderNodeTexCoord').outputs['Object'], 1: tuple(mid)}, operation='SUBTRACT').outputs[0]
    # The eyeball may be turned in its own space, so its right, back and up are measured from the head that faces -y.
    turn = Euler((math.radians(look[1]), 0, math.radians(look[0]))).to_matrix()
    back = eye.matrix_world.to_3x3().inverted_safe()
    axes = [(back @ (turn @ Vector(a))).normalized() for a in ((1, 0, 0), (0, 1, 0), (0, 0, 1))]
    sep = t.add('ShaderNodeSeparateXYZ', {0: t.add('ShaderNodeCombineXYZ', {k: t.add('ShaderNodeVectorMath', {0: c, 1: tuple(a)}, operation='DOT_PRODUCT').outputs['Value'] for k, a in enumerate(axes)}).outputs[0]})
    rad = t.math('DIVIDE', t.math('SQRT', t.math('ADD', t.math('POWER', sep.outputs[0], 2.0), t.math('POWER', sep.outputs[2], 2.0))), r)
    front = t.math('LESS_THAN', sep.outputs[1], 0.0)
    ang = t.math('ARCTAN2', sep.outputs[2], sep.outputs[0])
    polar = t.add('ShaderNodeCombineXYZ', {0: t.math('MULTIPLY', t.math('SINE', ang), 9.0), 1: t.math('MULTIPLY', t.math('COSINE', ang), 9.0), 2: t.math('MULTIPLY', rad, 3.0)}).outputs[0]
    fib = t.noise(polar, 3.5, 8, .6, .3)
    ir = t.ramp(rad, [(pupil, '#050201'), (pupil + .02, inner), (iris_size * .75, colour), (iris_size - .03, '#1a0a04')])
    ir = t.mix(.75, ir, t.ramp(fib, [(.3, '#3a1c08'), (.7, '#ffffff')]), 'MULTIPLY')
    vein = t.ramp(t.noise(t.add('ShaderNodeMapping', {'Vector': c, 'Scale': (1 / r,) * 3}).outputs[0], 5, 9, .7, 2.2), [(.485, 0.0), (.5, 1.0), (.515, 0.0)])
    white = t.mix(t.math('MULTIPLY', vein, t.ramp(rad, [(.5, .1), (.95, .8)])), '#d8c8bc', '#9a3028')
    white = t.mix(t.ramp(rad, [(.6, 0.0), (1.0, .55)]), white, '#8a5a4c')
    is_iris = t.math('MULTIPLY', t.ramp(rad, [(iris_size - .02, 1.0), (iris_size + .02, 0.0)]), front)
    t.l.new(t.mix(is_iris, white, ir), p.inputs['Base Color'])
    p.inputs['Roughness'].default_value, p.inputs['Coat Weight'].default_value, p.inputs['Coat Roughness'].default_value = .25, 1, .01
    p.inputs['Subsurface Weight'].default_value, p.inputs['Subsurface Scale'].default_value = .15, .1 * r
    me.materials.clear()
    me.materials.append(m)
    for poly in me.polygons:
        poly.use_smooth = True
    return m


def _strand(mat, length, width, curl):
    """One tapered hair along +y that curls towards +z."""
    v, f = [], []
    for j in range(7):
        k = j / 6
        w = width * (1 - k) ** .7 + width * .03
        y, z = length * (k - curl * .3 * k ** 3), length * curl * k ** 2
        v += [(w * math.cos(a), y, z + w * math.sin(a)) for a in (0, TAU / 3, 2 * TAU / 3)]
    for j in range(6):
        for i in range(3):
            f.append((j * 3 + i, j * 3 + (i + 1) % 3, j * 3 + 3 + (i + 1) % 3, j * 3 + 3 + i))
    return mesh_object('hair', v, f, mat, smooth=True)


def brows_and_lashes(skin_obj, eyes, colour='#140a06', seed=2):
    """Brows above and lashes around each eye, rooted on the sculpted skin."""
    rnd = random.Random(seed)
    m, t, p, _ = material('hair')
    p.inputs['Base Color'].default_value, p.inputs['Roughness'].default_value = rgb(colour), .35
    dg = bpy.context.evaluated_depsgraph_get()
    ev = skin_obj.evaluated_get(dg)
    me = ev.to_mesh()
    mw, nm = skin_obj.matrix_world, skin_obj.matrix_world.to_3x3().inverted_safe().transposed()
    centres = [e.matrix_world @ (sum((v.co for v in e.data.vertices), Vector()) / len(e.data.vertices)) for e in eyes]
    size = max(eyes[0].dimensions) / 2
    middle = sum(centres, Vector()) / len(centres)
    near = [(mw @ v.co, (nm @ v.normal).normalized()) for v in me.vertices if (mw @ v.co - middle).length < size * 7]
    ev.to_mesh_clear()
    front = [q for q in near if q[0].y < middle.y]
    tree = KDTree(len(front))
    for i, (q, _) in enumerate(front):
        tree.insert((q.x, 0, q.z), i)
    tree.balance()
    pieces = collection_of('hairs', [_strand(m, size * .60, size * .010, c) for c in (.25, .45, .65)])
    places = []
    for c in centres:
        side = 1 if c.x > middle.x else -1
        for _ in range(420):
            u, w = rnd.random() ** .9, max(-1.6, min(1.6, rnd.gauss(0, 1)))
            arch = size * (1.55 + .55 * math.sin(math.pi * min(1, u * 1.15)) - .35 * u)
            want = Vector((c.x + side * size * (-1.0 + 2.7 * u), 0, c.z + arch + w * size * .17 * (1.25 - u * .85)))
            q, n = min((front[i] for _, i, _ in tree.find_n((want.x, 0, want.z), 4)), key=lambda a: a[0].y)
            d = (Vector((side * (.5 + u), 0, .55 - 1.0 * u)) + Vector((rnd.gauss(0, .12), 0, rnd.gauss(0, .12)))).normalized()
            d = (d - n * d.dot(n) + n * .22).normalized()
            places.append((Vector((want.x, q.y, want.z)) + n * size * .01, _aim(d, n), rnd.uniform(.6, .95)))
        for upper, count, length in ((True, 130, 1.35), (False, 70, .7)):
            for _ in range(count):
                a = rnd.uniform(-1.15, 1.15)
                x = c.x + math.sin(a) * size * 1.02
                rim = [q for q in (front[i] for _, i, _ in tree.find_range((x, 0, c.z), size * 1.35)) if abs(q[0].x - x) < size * .07 and q[0].y < c.y and ((q[0].z > c.z) == upper) and (q[0] - c).length < size * 1.32]
                if not rim:
                    continue
                q, n = min(rim, key=lambda q: abs(q[0].z - c.z))
                d = Vector((math.sin(a) * .75 + rnd.gauss(0, .08), -1, (.35 if upper else -.55) + rnd.gauss(0, .07))).normalized()
                places.append((q, _aim(d, Vector((0, 0, 1 if upper else -1))), length * rnd.uniform(.75, 1.1)))
    return scatter('brows and lashes', pieces, places)


def _aim(direction, up):
    """Euler that points +y along a direction with +z towards up."""
    y = Vector(direction).normalized()
    x = y.cross(Vector(up)).normalized()
    z = x.cross(y)
    return Matrix((x, y, z)).transposed().to_euler()

# ---------------------------------------------------------------- effects that move

def particles(name, pieces, seeds, gravity=-2.0, drag=0.6, turbulence=0.6, fade=True, spin=4.0, parent=None):
    """Pieces that fly: seeds are [(start, velocity, first frame, life in frames, scale), ...]. Sparks, petals, dust, debris.
    They move by the scene's own time, so any frame can be rendered alone."""
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(q[0]) for q in seeds], [], [])
    rnd = random.Random(len(seeds))
    for key, kind, field, values in (('vel', 'FLOAT_VECTOR', 'vector', [v for q in seeds for v in q[1]]), ('born', 'FLOAT', 'value', [q[2] for q in seeds]),
                                     ('life', 'FLOAT', 'value', [q[3] for q in seeds]), ('size', 'FLOAT', 'value', [q[4] for q in seeds]),
                                     ('pick', 'INT', 'value', [rnd.randrange(1 << 16) for _ in seeds]),
                                     ('rot', 'FLOAT_VECTOR', 'vector', [rnd.uniform(0, TAU) for _ in range(3 * len(seeds))]),
                                     ('turn', 'FLOAT_VECTOR', 'vector', [rnd.uniform(-spin, spin) for _ in range(3 * len(seeds))])):
        me.attributes.new(key, kind, 'POINT').data.foreach_set(field, values)
    g = bpy.data.node_groups.new(name, 'GeometryNodeTree')
    g.interface.new_socket('Geometry', in_out='INPUT', socket_type='NodeSocketGeometry')
    g.interface.new_socket('Geometry', in_out='OUTPUT', socket_type='NodeSocketGeometry')
    t = Nodes(g)

    def attr(key, kind='FLOAT'):
        n = t.add('GeometryNodeInputNamedAttribute', data_type=kind)
        n.inputs['Name'].default_value = key
        return n.outputs['Attribute']

    def vec(op, a, b=None, k=None):
        n = t.add('ShaderNodeVectorMath', {0: a, **({} if b is None else {1: b}), **({} if k is None else {'Scale': k})}, operation=op)
        return n.outputs[0]
    fps = bpy.context.scene.render.fps
    frame = t.add('GeometryNodeInputSceneTime').outputs['Frame']
    age = t.math('SUBTRACT', frame, attr('born'))
    sec = t.math('DIVIDE', t.math('MAXIMUM', age, 0.0), float(fps))
    done = t.math('DIVIDE', age, attr('life'))
    # Air slows a light thing down: the way it goes approaches velocity / drag.
    gone = t.math('DIVIDE', t.math('SUBTRACT', 1.0, t.math('EXPONENT', t.math('MULTIPLY', sec, -drag))), drag)
    pos = t.add('GeometryNodeInputPosition').outputs[0]
    move_ = vec('SCALE', attr('vel', 'FLOAT_VECTOR'), None, gone)
    fall = t.add('ShaderNodeCombineXYZ', {2: t.math('MULTIPLY', t.math('MULTIPLY', sec, sec), gravity / 2)}).outputs[0]
    n = t.add('ShaderNodeTexNoise', {'Vector': vec('ADD', pos, move_), 'W': t.math('MULTIPLY', sec, 0.5), 'Scale': 0.9, 'Detail': 3.0}, noise_dimensions='4D')
    curl = vec('SCALE', vec('SUBTRACT', n.outputs[1], (.5, .5, .5)), None, t.math('MULTIPLY', sec, turbulence * 2))
    gi, go = t.n.new('NodeGroupInput'), t.n.new('NodeGroupOutput')
    alive = t.math('MULTIPLY', t.math('GREATER_THAN', done, 0.0), t.math('LESS_THAN', done, 1.0))
    size = t.math('MULTIPLY', attr('size'), alive)
    if fade:
        size = t.math('MULTIPLY', size, t.math('SUBTRACT', 1.0, t.math('POWER', t.math('MAXIMUM', done, 0.0), 2.0)))
    sp = t.add('GeometryNodeSetPosition', {'Geometry': gi.outputs[0], 'Offset': vec('ADD', vec('ADD', move_, fall), curl)})
    info = t.add('GeometryNodeCollectionInfo', {'Collection': pieces, 'Separate Children': True, 'Reset Children': True})
    rot = t.add('FunctionNodeEulerToRotation', {0: vec('ADD', attr('rot', 'FLOAT_VECTOR'), vec('SCALE', attr('turn', 'FLOAT_VECTOR'), None, sec))})
    inst = t.add('GeometryNodeInstanceOnPoints', {'Points': sp.outputs[0], 'Instance': info.outputs[0], 'Pick Instance': True, 'Instance Index': attr('pick', 'INT'), 'Rotation': rot.outputs[0], 'Scale': size})
    t.l.new(inst.outputs[0], go.inputs[0])
    o = link(bpy.data.objects.new(name, me), parent)
    o.modifiers.new('fly', 'NODES').node_group = g
    return o


def spark_pieces(colour='#ff9a20', strength=25, size=0.012):
    """Tiny glowing shards."""
    m = glow('spark', colour, strength)
    made = []
    for k in (1.0, 2.4, .7):
        v = [(0, 0, k), (1, 0, 0), (0, 1, 0), (-1, 0, 0), (0, -1, 0), (0, 0, -k)]
        made.append(mesh_object('spark', [tuple(c * size * .5 for c in q) for q in v], [(0, 1, 2), (0, 2, 3), (0, 3, 4), (0, 4, 1), (5, 2, 1), (5, 3, 2), (5, 4, 3), (5, 1, 4)], m))
    return collection_of('sparks', made)


def burst(points, frame, count, speed=1.6, life=(14, 48), size=(0.5, 1.6), direction=(0, 0, .6), seed=6):
    """Seeds for particles(): something breaks into bits at a frame."""
    rnd = random.Random(seed)
    out = []
    for _ in range(count):
        d = Vector((rnd.gauss(0, 1), rnd.gauss(0, 1), rnd.gauss(0, 1))).normalized() * speed * rnd.uniform(.2, 1) + Vector(direction) * speed * rnd.random()
        out.append((rnd.choice(points), tuple(d), frame + rnd.uniform(0, 4), rnd.uniform(*life), rnd.uniform(*size)))
    return out


def energy(name, path, strands=9, radius=0.05, thickness=0.004, turns=3.0, colour='#ff8a12', strength=7, jitter=0.35, seed=7, parent=None):
    """Living light that winds along a path [(x, y, z), ...]: thin strands of different brightness around a hot core."""
    rnd = random.Random(seed)
    pts = [Vector(q) for q in path]
    root = empty(name)
    if parent:
        root.parent = parent
    for k in range(strands):
        cu = bpy.data.curves.new(name, 'CURVE')
        cu.dimensions, cu.bevel_depth, cu.bevel_resolution = '3D', thickness * rnd.uniform(.35, 1.5), 1
        sp = cu.splines.new('POLY')
        n = 160
        sp.points.add(n - 1)
        phase, wind, wide = rnd.uniform(0, TAU), turns * rnd.choice((-1, 1)) * rnd.uniform(.5, 1.4), radius * rnd.uniform(.15, 1.25)
        for i in range(n):
            f = i / (n - 1) * (len(pts) - 1)
            j = min(int(f), len(pts) - 2)
            q = pts[j].lerp(pts[j + 1], f - j)
            along = (pts[j + 1] - pts[j]).normalized()
            side = along.orthogonal().normalized()
            up = along.cross(side)
            a = phase + wind * TAU * i / n
            w = wide * (1 + jitter * noise.noise(Vector((i * .06, k * 3.1, seed))) * 2)
            q = q + side * math.cos(a) * w + up * math.sin(a) * w + noise.noise_vector(Vector((i * .11, k * 7.7, 0))) * radius * jitter
            sp.points[i].co = (*q, 1)
            sp.points[i].radius = max(.05, .4 + 1.2 * noise.noise(Vector((i * .09, k, 5))) + .5) * math.sin(math.pi * min(1, .04 + i / n)) ** .35
        o = link(bpy.data.objects.new(name, cu), root)
        cu.materials.append(glow(f'{name} light', colour, strength * rnd.uniform(.25, 1.5)))
    return root


def sigil(radius=1.0, colour='#ff8a12', strength=7, thickness=0.006, seed=5):
    """A sphere of turning rings and star figures, drawn in light. Rotate or scale the returned group to animate it."""
    rnd = random.Random(seed)
    root = empty('sigil')
    mats = [glow('sigil light', colour, strength * k) for k in (.35, .7, 1.4)]

    def ring(points, euler, k, wide=1.0):
        cu = bpy.data.curves.new('sigil line', 'CURVE')
        cu.dimensions, cu.bevel_depth, cu.bevel_resolution = '3D', thickness * wide, 1
        sp = cu.splines.new('POLY')
        sp.points.add(len(points) - 1)
        for q, (x, z) in zip(sp.points, points):
            q.co = (x * radius, 0, z * radius, 1)
        sp.use_cyclic_u = True
        cu.materials.append(mats[k])
        o = link(bpy.data.objects.new('sigil line', cu), root)
        o.rotation_euler = euler
        return o
    circle = [(math.cos(TAU * i / 128), math.sin(TAU * i / 128)) for i in range(128)]
    ring(circle, (0, 0, 0), 2, 1.4)
    ring([(x * .94, z * .94) for x, z in circle], (0, 0, 0), 1, .7)
    for i in range(9):
        ring(circle, (rnd.uniform(0, TAU), rnd.uniform(0, TAU), rnd.uniform(0, TAU)), rnd.choice((0, 1)), .7)
    for n, step in ((12, 5), (9, 4), (16, 7)):
        ring([(.94 * math.cos(TAU * i * step / n), .94 * math.sin(TAU * i * step / n)) for i in range(n)], (0, rnd.uniform(0, 1), 0), rnd.choice((0, 1)), .55)
    return root


def arrow(length=0.9, mat=None, head=None):
    """An arrow that points along +y, its tip at the origin."""
    root = empty('arrow')
    wood = mat or polished_floor('shaft', '#4a2a16', '#2a160a', (9, 9), .4)
    steel = head or gold('arrow head', '#8a6a48', .35)
    box('shaft', (.012, length, .012), (0, -length / 2 - .06, 0), wood, .005, root)
    v = [(0, 0, 0), (.032, -.10, 0), (0, -.075, .009), (-.032, -.10, 0), (0, -.075, -.009), (.009, -.13, .006), (-.009, -.13, .006), (.009, -.13, -.006), (-.009, -.13, -.006)]
    mesh_object('head', v, [(0, 1, 2), (0, 2, 3), (0, 4, 1), (0, 3, 4), (2, 1, 5), (2, 5, 6), (3, 2, 6), (4, 7, 1), (4, 8, 7), (3, 8, 4), (1, 7, 5), (3, 6, 8)], steel, parent=root)
    fl = stone('fletching', '#2a1a14', '#0a0504', '#5a3a28', 12, .1, .7)
    for k in range(3):
        f = mesh_object('fletch', [(0, -length, 0), (.035, -length - .02, 0), (.03, -length + .10, 0), (0, -length + .15, 0)], [(0, 1, 2, 3)], fl, parent=root)
        f.rotation_euler = (0, TAU * k / 3, 0)
    return root


def rock(name, size, mat, seed=0, detail=5):
    """A broken boulder."""
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=detail, radius=1)
    off = Vector((seed * 13.7, seed * 5.1, seed * 9.3))
    big = Vector(size if hasattr(size, '__len__') else (size,) * 3)  # In the mesh: scatter() would drop an object's own scale.
    for v in bm.verts:
        d = v.co.normalized()
        cut = min(1.0, .72 + .5 * abs(noise.cell(d * 1.7 + off)))
        v.co = big * (d * (cut + .28 * noise.noise(d * 1.4 + off) + .10 * noise.noise(d * 4 + off) + .035 * noise.noise(d * 13 + off)))
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    me.materials.append(mat)
    o = link(bpy.data.objects.new(name, me))
    with bpy.context.temp_override(object=o, active_object=o, selected_objects=[o], selected_editable_objects=[o]):
        bpy.ops.object.shade_smooth_by_angle(angle=math.radians(32))
    return o


def ruins(mat, rows=9, spacing=5.0, aisle=11.0, height=9.0, seed=3):
    """A road between two rows of broken columns, with fallen drums, rubble and cracked ground."""
    rnd = random.Random(seed)
    root = empty('ruins')
    whole = column('great column', height, .62, mat, root)
    whole.location = (0, -400, 0)
    lintel = box('lintel', (1.7, spacing * 1.05, 1.0), (0, -400, 0), mat, .06, root)
    for side in (-1, 1):
        for i in range(rows):
            h = rnd.choice((1, 1, 1, .8, .55, .35))
            c = copy_of(whole, (side * aisle / 2 + rnd.uniform(-.2, .2), i * spacing, 0), (rnd.gauss(0, .015), rnd.gauss(0, .015), rnd.uniform(0, TAU)), (1, 1, h), root)
            if h == 1 and i + 1 < rows and rnd.random() < .6:
                copy_of(lintel, (side * aisle / 2, i * spacing + spacing / 2, height + .5), (rnd.gauss(0, .02), rnd.gauss(0, .02), 0), parent=root)
            if h < 1:
                copy_of(whole, (side * (aisle / 2 - rnd.uniform(1, 2.4)), i * spacing + rnd.uniform(-1.5, 1.5), .5), (math.pi / 2, rnd.uniform(0, 1), rnd.uniform(0, TAU)), (1, 1, .28), root)
    stones = collection_of('rubble', [rock('rubble', .28, mat, k, 4) for k in range(5)])
    places = [((side * (aisle / 2 + rnd.gauss(0, 1.5)), rnd.uniform(-3, rows * spacing), rnd.uniform(-.05, .1)), [rnd.uniform(0, TAU) for _ in range(3)], rnd.uniform(.15, 1.7) ** 2)
              for side in (-1, 1) for _ in range(420)]
    places = [q for q in places if abs(q[0][0]) > aisle * .33]
    scatter('rubble', stones, places, root)
    return root


def ground(mat, size=120, rough=0.35, segments=220, seed=2):
    """Uneven earth."""
    n = segments
    v = []
    for j in range(n + 1):
        for i in range(n + 1):
            x, y = (i / n - .5) * size, (j / n - .5) * size
            q = Vector((x * .11, y * .11, seed))
            v.append((x, y, rough * (noise.fractal(q, 1, 2, 5) * .6 + noise.noise(q * 6) * .12)))
    f = [(j * (n + 1) + i, j * (n + 1) + i + 1, (j + 1) * (n + 1) + i + 1, (j + 1) * (n + 1) + i) for j in range(n) for i in range(n)]
    return mesh_object('ground', v, f, mat, smooth=True)


def dust(size, loc, density=0.05, colour='#ff9a55', drift=(0.4, 0, 0.02), height=2.5):
    """Low rolling dust: thick near the ground, torn into clouds, drifting with time."""
    o = box('dust', size, loc, bevel=0)
    m = bpy.data.materials.new('dust')
    t = Nodes(nodes_of(m))
    t.n.clear()
    w = t.add('ShaderNodeNewGeometry').outputs['Position']
    mp = t.add('ShaderNodeMapping', {'Vector': w})
    s = bpy.context.scene
    for f in (s.frame_start, s.frame_end):
        mp.inputs['Location'].default_value = tuple(-d * f / s.render.fps for d in drift)
        mp.inputs['Location'].keyframe_insert('default_value', frame=f)
    cloud = t.ramp(t.noise(mp.outputs[0], .22, 5, .6), [(.42, 0.0), (.72, 1.0)])
    z = t.add('ShaderNodeSeparateXYZ', {0: w}).outputs[2]
    low = t.math('EXPONENT', t.math('DIVIDE', t.math('MULTIPLY', z, -1.0), height))
    sc = t.add('ShaderNodeVolumeScatter', {'Color': rgb(colour), 'Density': t.math('MULTIPLY', t.math('ADD', t.math('MULTIPLY', cloud, 1.0), .12), t.math('MULTIPLY', low, density)), 'Anisotropy': .55})
    t.l.new(sc.outputs[0], t.add('ShaderNodeOutputMaterial').inputs['Volume'])
    o.data.materials.append(m)
    return o


def shake(cam, frame, strength=0.06, length=14, seed=1):
    """An impact felt through the camera: a kick that dies away."""
    base = cam.location.copy()
    rnd = random.Random(seed)
    for i in range(length + 1):
        k = strength * math.exp(-i * 3.2 / length)
        cam.delta_location = (rnd.uniform(-k, k), 0, rnd.uniform(-k, k))
        cam.delta_rotation_euler = (rnd.uniform(-k, k) * .12, rnd.uniform(-k, k) * .2, 0)
        cam.keyframe_insert('delta_location', frame=frame + i)
        cam.keyframe_insert('delta_rotation_euler', frame=frame + i)
    return base


def key(obj, path, frames, ease='BEZIER'):
    """Animate any property: key(light.data, 'energy', {1: 0, 24: 500})."""
    for f, v in frames.items():
        target, name = obj, path
        if '.' in path:
            owner, name = path.rsplit('.', 1)
            target = obj.path_resolve(owner)
        setattr(target, name, v)
        target.keyframe_insert(name, frame=f)

# ---------------------------------------------------------------- sky, light, lens

def flock(count, centre, spread, wing=0.55, mat=None, seed=12):
    """Birds in flight, each with its own beat; dark shapes against the sky."""
    rnd = random.Random(seed)
    mat = mat or stone('feathers', '#0c0c10', '#020203', '#22222a', 4, 0.2, 0.5)
    made = []
    for k in range(6):
        up = math.radians(-35 + 80 * k / 5)
        v = [(0, -.32, 0), (.055, -.1, .02), (.05, .12, .02), (0, .3, .0), (-.05, .12, .02), (-.055, -.1, .02), (0, 0, -.06), (.07, .46, 0), (-.07, .46, 0)]
        f = [(0, 1, 6), (1, 2, 6), (2, 3, 6), (3, 4, 6), (4, 5, 6), (5, 0, 6), (0, 5, 4, 3, 2, 1), (3, 7, 8)]
        for side in (-1, 1):
            b = len(v)
            mid = (side * .42 * math.cos(up), -.1, .42 * math.sin(up))
            tip = (mid[0] + side * .55 * math.cos(up * .3 - .15), .12, mid[2] + .55 * math.sin(up * .3 - .15))
            v += [(side * .04, -.12, .02), mid, tip, (tip[0] * .86, .24, tip[2] * .95), (mid[0] * 1.05, .2, mid[2]), (side * .04, .12, .02)]
            f += [(b, b + 1, b + 4, b + 5), (b + 1, b + 2, b + 3, b + 4)]
        made.append(mesh_object('bird', [tuple(c * wing for c in p) for p in v], f, mat))
    pieces = collection_of('birds', made)
    places = []
    for _ in range(count):
        p = [centre[i] + rnd.gauss(0, 1) * spread[i] for i in range(3)]
        places.append((p, (rnd.gauss(0, .35), rnd.gauss(0, .5), rnd.uniform(0, TAU)), rnd.uniform(.6, 1.25)))
    return scatter('flock', pieces, places)


def iris(radius=1.0, fibres=260, inner='#ffc24a', outer='#8a3c08', rim='#1a0803', pupil=0.36, seed=4):
    """The coloured part of an eye for extreme close-ups, facing -y: a relief of radial fibres, a dark rim and a wet cornea.
    Returns the group; put something in front of the eye and it shows as a reflection, or use reflection() for a picture."""
    rnd = random.Random(seed)
    root = empty('eye')
    m, t, p, _ = material('iris')
    c = t.add('ShaderNodeTexCoord').outputs['Object']
    sep = t.add('ShaderNodeSeparateXYZ', {0: c})
    rad = t.math('SQRT', t.math('ADD', t.math('POWER', sep.outputs[0], 2.0), t.math('POWER', sep.outputs[2], 2.0)))
    rad = t.math('DIVIDE', rad, radius)
    ang = t.math('ARCTAN2', sep.outputs[2], sep.outputs[0])
    polar = t.add('ShaderNodeCombineXYZ', {0: t.math('MULTIPLY', t.math('SINE', ang), 9.0), 1: t.math('MULTIPLY', t.math('COSINE', ang), 9.0), 2: t.math('MULTIPLY', rad, 1.3)}).outputs[0]
    fib = t.noise(polar, 5.5, 9, 0.62, 0.35)
    blotch = t.noise(polar, 1.1, 4, 0.5)
    col = t.ramp(t.math('ADD', rad, t.math('MULTIPLY', t.math('SUBTRACT', blotch, 0.5), 0.35)), [(pupil, '#2a0f04'), (pupil + .06, inner), (.62, inner), (.84, outer), (.97, rim)])
    col = t.mix(0.85, col, t.ramp(fib, [(.32, '#2a0d03'), (.5, '#c98a4a'), (.68, '#ffffff')]), 'MULTIPLY')
    t.l.new(col, p.inputs['Base Color'])
    t.l.new(col, p.inputs['Emission Color'])
    p.inputs['Emission Strength'].default_value = 0.25
    p.inputs['Roughness'].default_value = 0.35
    t.l.new(t.bump(fib, 0.9, 0.05 * radius), p.inputs['Normal'])
    verts, faces = [], []
    rings, seg = 60, 360
    phase = [rnd.uniform(0, TAU) for _ in range(8)]
    for j in range(rings):
        f = pupil + (1.02 - pupil) * j / (rings - 1)
        for i in range(seg):
            a = TAU * i / seg
            ridge = sum(math.sin(a * k + ph + f * 3 * math.sin(a * 3)) / (n + 2) for n, (k, ph) in enumerate(zip((fibres // 8, fibres // 5, fibres // 3, 37, 23), phase)))
            y = radius * (.20 * (1 - f) + .018 * ridge * math.sin(math.pi * min(1, (f - pupil) / (1 - pupil))) + .03 * math.exp(-((f - pupil - .13) / .03) ** 2))
            verts.append((radius * f * math.cos(a), y, radius * f * math.sin(a)))
    for j in range(rings - 1):
        for i in range(seg):
            faces.append((j * seg + i, (j + 1) * seg + i, (j + 1) * seg + (i + 1) % seg, j * seg + (i + 1) % seg))
    mesh_object('iris', verts, faces, m, smooth=True, parent=root)
    black, tb, pb, _ = material('pupil')
    pb.inputs['Base Color'].default_value, pb.inputs['Roughness'].default_value = (0, 0, 0, 1), 1
    lathe('pupil', [(0, 0), (radius * (pupil + .05), 0)], black, 96, parent=root).matrix_local = Matrix.Translation((0, radius * .24, 0)) @ Matrix.Rotation(math.radians(90), 4, 'X')
    white, tw, pw, _ = material('sclera')
    veins = tw.ramp(tw.noise(tw.coords('Object', (1.5 / radius,) * 3), 5, 10, .7, 2.5), [(.49, 1.0), (.505, 0.0), (.52, 1.0)])
    tw.l.new(tw.mix(0.35, '#e6d8cc', tw.mix(veins, '#a83a30', '#e6d8cc')), pw.inputs['Base Color'])
    pw.inputs['Subsurface Weight'].default_value, pw.inputs['Subsurface Scale'].default_value, pw.inputs['Roughness'].default_value = .3, .1 * radius, .2
    ball = 2.05 * radius
    prof = [(ball * math.sin(a), -ball * math.cos(a)) for a in [math.asin(1.0 * radius / ball) + (math.pi - math.asin(1.0 * radius / ball)) * i / 48 for i in range(49)]]
    sc = lathe('sclera', prof, white, 128, parent=root)
    sc.matrix_local = Matrix.Translation((0, ball * math.cos(math.asin(radius / ball)), 0)) @ Matrix.Rotation(math.radians(-90), 4, 'X')
    wet, tg, _, out = material('cornea')
    g = tg.add('ShaderNodeBsdfGlossy', {'Color': (1, 1, 1, 1), 'Roughness': 0.0})
    fr = tg.add('ShaderNodeFresnel', {'IOR': 1.38})
    mx = tg.add('ShaderNodeMixShader', {0: tg.math('MULTIPLY', fr.outputs[0], 2.2, True), 1: tg.add('ShaderNodeBsdfTransparent').outputs[0], 2: g.outputs[0]})
    tg.l.new(mx.outputs[0], out.inputs[0])
    arc = [(1.06 * radius * math.sin(a), -.36 * radius * math.cos(a)) for a in [math.pi / 2 * i / 40 for i in range(41)]]
    co = lathe('cornea', arc, wet, 160, parent=root)
    co.matrix_local = Matrix.Rotation(math.radians(-90), 4, 'X')
    co.visible_shadow = False
    return root


def dusk_sky(horizon='#f2b796', mid='#b8502f', top='#3a1512', clouds=0.6, strength=1.0):
    """A burning sky with torn cloud layers."""
    w = bpy.data.worlds.new('dusk')
    bpy.context.scene.world = w
    t = Nodes(nodes_of(w))
    t.n.clear()
    d = t.add('ShaderNodeTexCoord').outputs['Generated']
    z = t.add('ShaderNodeSeparateXYZ', {0: d}).outputs[2]
    col = t.ramp(z, [(0.0, horizon), (0.12, horizon), (0.34, mid), (0.85, top)])
    # Clouds lie flat: seen from below they stretch towards the horizon.
    flat = t.add('ShaderNodeMapping', {'Vector': d, 'Scale': (2.2, 2.2, 9)}).outputs[0]
    c = t.ramp(t.noise(flat, 1.7, 9, 0.62, 0.35), [(0.42, 0.0), (0.68, 1.0)])
    col = t.mix(t.math('MULTIPLY', c, clouds), col, '#5e2016')
    lit = t.ramp(t.noise(flat, 3.1, 8, 0.6), [(0.55, 0.0), (0.75, 1.0)])
    col = t.mix(t.math('MULTIPLY', lit, clouds * .35), col, '#ffd0a0')
    bg = t.add('ShaderNodeBackground', {'Color': col, 'Strength': strength})
    t.l.new(bg.outputs[0], t.add('ShaderNodeOutputWorld').inputs[0])
    return w


def moon(radius, loc, strength=2.2, colour='#ffe6c0', shade='#a9764c'):
    """A huge cratered moon that glows."""
    bpy.ops.mesh.primitive_uv_sphere_add(segments=96, ring_count=64, radius=radius, location=loc)
    o = bpy.context.object
    o.name = 'moon'
    bpy.ops.object.shade_smooth()
    m, t, _, out = material('moon')
    v = t.coords('Object', (1 / radius,) * 3)
    seas = t.ramp(t.noise(v, 1.6, 8, .6, .5), [(.42, 0.0), (.6, 1.0)])
    cr = t.ramp(t.add('ShaderNodeTexVoronoi', {'Vector': v, 'Scale': 5.0}).outputs[0], [(.05, 0.0), (.16, 1.0)])
    col = t.mix(seas, colour, shade)
    col = t.mix(0.3, col, t.mix(cr, '#fff6e0', col), 'SCREEN')
    fres = t.add('ShaderNodeLayerWeight', {'Blend': .25}).outputs['Facing']
    e = t.add('ShaderNodeEmission', {'Color': col})
    t.l.new(t.math('MULTIPLY', strength, t.math('SUBTRACT', 1.0, t.math('MULTIPLY', fres, .45))), e.inputs['Strength'])
    t.l.new(e.outputs[0], out.inputs[0])
    o.data.materials.append(m)
    return o


def area(name, loc, target, size, power, colour='#ffffff', spread=180):
    """A soft light that looks at a target."""
    d = bpy.data.lights.new(name, 'AREA')
    d.energy, d.color, d.size, d.spread = power, rgb(colour)[:3], size, math.radians(spread)
    o = link(bpy.data.objects.new(name, d))
    o.location = loc
    o.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
    return o


def haze(size, loc, density=0.01, colour='#ffb088', anisotropy=0.6):
    """Thin air that shows the light; keep the density low."""
    o = box('haze', size, loc, bevel=0)
    m = bpy.data.materials.new('haze')
    t = Nodes(nodes_of(m))
    t.n.clear()
    s = t.add('ShaderNodeVolumeScatter', {'Color': rgb(colour), 'Density': density, 'Anisotropy': anisotropy})
    t.l.new(s.outputs[0], t.add('ShaderNodeOutputMaterial').inputs['Volume'])
    o.data.materials.append(m)
    o.visible_shadow = False
    return o


def camera(loc, target, lens=35, fstop=2.8, focus=None, roll=0.0):
    """A camera with a real lens. focus: a point or object that stays sharp."""
    d = bpy.data.cameras.new('camera')
    d.lens, d.clip_end, d.sensor_width = lens, 500, 36
    d.dof.use_dof, d.dof.aperture_fstop, d.dof.aperture_blades = True, fstop, 7
    o = link(bpy.data.objects.new('camera', d))
    aim = empty('camera aim', target)
    o.location = loc
    c = o.constraints.new('TRACK_TO')
    c.target, c.track_axis, c.up_axis = aim, 'TRACK_NEGATIVE_Z', 'UP_Y'
    if isinstance(focus, bpy.types.Object):
        d.dof.focus_object = focus
    else:
        d.dof.focus_object = empty('focus', focus or target)
    bpy.context.scene.camera = o
    o['aim'] = aim.name
    return o


def follow(cam, target, height=None):
    """Keep a moving subject sharp: target is an object, or the rig of a person (sharp at the eyes)."""
    e = empty('focus')
    e.parent = target
    if target.type == 'ARMATURE':
        bones = target.data.bones
        b = next(bones[n] for n in ('head', 'chest') if n in bones)
        e.parent_type, e.parent_bone = 'BONE', b.name
        eyes = [bones[n].head_local for n in ('eye.L', 'eye.R') if n in bones]
        if eyes:   # The bone ends in the crown, a hand's breadth behind the eyes: in a close-up that blurs the whole face.
            front = sum(eyes, Vector()) / len(eyes) + Vector((0, -.012, 0))
            e.location = b.matrix_local.inverted() @ front - Vector((0, b.length, 0))
    elif height is not None:
        e.location = (0, 0, height)
    cam.data.dof.focus_object = e
    return cam


def curves(owner):
    """All animation curves of an object, a mesh's shapes, a material ... in every version of Blender."""
    act = owner.animation_data and owner.animation_data.action
    if not act:
        return []
    return list(act.fcurves) if hasattr(act, 'fcurves') else [c for layer in act.layers for strip in layer.strips for bag in strip.channelbags for c in bag.fcurves]


def move(obj, keys, ease='BEZIER'):
    """Animate a location: keys {frame: (x, y, z)}; eased like a dolly unless told otherwise."""
    for f, loc in keys.items():
        obj.location = loc
        obj.keyframe_insert('location', frame=f)
    for c in curves(obj):
        for k in c.keyframe_points:
            k.interpolation = ease


def finish(bloom=0.35, threshold=1.0, vignette=0.35, grain=0.03, dispersion=0.0):
    """What a lens and film add: glow around lights, darker corners, a hint of colour fringing."""
    try:
        _finish(bloom, threshold, dispersion)
    except Exception as error:  # A changed compositor only costs the finish, not the render.
        print('cine: no compositor finish:', error)


def _strands(t):
    """The picture with crisp hair and skin. Cleaning smooths what guides it first, and strands thinner than a pixel, or pores, look
    like noise to it. So they are cleaned once more with the raw guides, and only they, which the shaders mark in a pass of its own."""
    bpy.context.scene.render.engine = 'CYCLES'  # Only then does it offer its passes.
    view = bpy.context.view_layer
    hairy = [(m.node_tree, m.get('crisp', 1.0)) for m in bpy.data.materials if m.users and m.node_tree and (
        'crisp' in m or any(n.bl_idname == 'ShaderNodeBsdfHairPrincipled' for n in m.node_tree.nodes))]
    if not hairy:
        return t.add('CompositorNodeRLayers').outputs['Image']
    view.cycles.denoising_store_passes = True
    if 'hair' not in view.aovs:
        aov = view.aovs.add()
        aov.name, aov.type = 'hair', 'VALUE'
    for tree, much in hairy:
        mark = tree.nodes.new('ShaderNodeOutputAOV')
        mark.aov_name = 'hair'
        mark.inputs['Value'].default_value = much
    out = t.add('CompositorNodeRLayers').outputs
    d = t.add('CompositorNodeDenoise', {'Image': out['Noisy Image'], 'Albedo': out['Denoising Albedo'], 'Normal': out['Denoising Normal']})
    if hasattr(d, 'prefilter'):  # Before Blender 5 this was not a socket.
        d.prefilter = 'NONE'
    else:
        d.inputs['Prefilter'].default_value = 'None'
    return t.mix(t.math('MULTIPLY', out['hair'], .9, True), out['Image'], d.outputs[0])


def _finish(bloom=0.35, threshold=1.0, dispersion=0.0):
    s = bpy.context.scene
    stack = hasattr(s, 'compositor_effects')  # From Blender 5.3; one tree for a scene in 5.0; the scene's own nodes before.
    if stack or hasattr(s, 'compositing_node_group'):
        tree = bpy.data.node_groups.new('finish', 'CompositorNodeTree')
        tree.interface.new_socket('Image', in_out='OUTPUT', socket_type='NodeSocketColor')
        if stack:
            s.compositor_effects.clear()
            s.compositor_effects.new('finish').node_group = tree
        else:
            s.compositing_node_group = tree
        out = tree.nodes.new('NodeGroupOutput')
    else:
        s.use_nodes = True
        tree = s.node_tree
        tree.nodes.clear()
        out = tree.nodes.new('CompositorNodeComposite')
    n, l = tree.nodes, tree.links
    img = _strands(Nodes(tree))
    g = n.new('CompositorNodeGlare')
    if hasattr(g, 'glare_type'):  # Before Blender 5 these two were not sockets.
        g.glare_type, g.quality = 'BLOOM', 'HIGH'
    for key, value in (('Type', 'Bloom'), ('Threshold', threshold), ('Strength', bloom), ('Size', .6), ('Quality', 'High')):
        if key in g.inputs:
            g.inputs[key].default_value = value
    l.new(img, g.inputs['Image'])
    img = g.outputs['Image']
    if dispersion:
        d = n.new('CompositorNodeLensdist')
        d.inputs['Dispersion'].default_value = dispersion
        l.new(img, d.inputs['Image'])
        img = d.outputs['Image']
    l.new(img, out.inputs[0])
    s.render.use_compositing = True
