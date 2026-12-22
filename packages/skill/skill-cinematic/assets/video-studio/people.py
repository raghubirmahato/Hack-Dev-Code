"""People with real anatomy: sculpted bodies with a skeleton, clothes that fold, hair, brows, lashes and living eyes.

The bodies are Blender's free Human Base Meshes (CC0, 49 MB): python kit.py get people. Use world.act() to make them move:

    ana = people.person('female', top='#a83226', bottom='#26303c', hair='#2a1a10', loc=(0, 3, 0))
    world.act(ana, 'walk')
"""
import bpy, bmesh, math, os, random
import numpy as np
from mathutils import Vector, noise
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
    t = cine.Nodes(m.node_tree)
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


def settle(last=None):
    """Work out the cloth from before the first frame up to `last`. kit.py does this before it renders."""
    s = bpy.context.scene
    cloth = [(o, m) for o in s.objects for m in o.modifiers if m.type == 'CLOTH']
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
