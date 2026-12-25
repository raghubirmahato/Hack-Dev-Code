"""Runs inside Blender: builds one shot of a scene file and renders it, or tests the kit itself. Started by kit.py."""
import importlib.util, inspect, json, os, random, shutil, sys, threading, time, traceback

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cine

job = json.loads(sys.argv[sys.argv.index('--') + 1])


def still_wanted():
    """Whether kit.py is still there. When it was cancelled, Blender must not go on using the graphics card alone."""
    pid = job['kit']
    if sys.platform == 'win32':
        import ctypes
        k = ctypes.windll.kernel32
        k.OpenProcess.restype = ctypes.c_void_p
        h = k.OpenProcess(0x1000, False, pid)
        if not h:
            return k.GetLastError() == 5  # It exists, but may not be asked.
        code = ctypes.c_ulong()
        k.GetExitCodeProcess(ctypes.c_void_p(h), ctypes.byref(code))
        k.CloseHandle(ctypes.c_void_p(h))
        return code.value == 259
    return os.getppid() == pid


def watch():
    while still_wanted():
        time.sleep(2)
    os._exit(4)


def metered(mood, frame):
    """cine.meter(), the first render of all; it says why when that takes long."""
    slow = threading.Timer(25, print, ['studio: a new Blender or a new kind of scene has to be prepared for the graphics card, up to five minutes, but only once'], {'flush': True})
    slow.daemon = True
    slow.start()
    try:
        return cine.meter(mood, frame)
    finally:
        slow.cancel()


def selftest():
    """Every main kind of block once, as small as it gets, then one picture of them. Returns how many failed."""
    import warnings
    import bpy, world, library, people, motion
    from mathutils import Vector
    where = cine.scratch('selftest')
    s, end = cine.reset(320, 180, 24, 4), 4
    random.seed(1)
    failed, old = [], {}

    def seen(o):
        """The object as it is after its modifiers, and how many copies of some size it makes."""
        dg = bpy.context.evaluated_depsgraph_get()
        ev = o.evaluated_get(dg)
        return ev, sum(i.is_instance and i.parent == ev and min(i.matrix_world.to_scale()) > 1e-4 for i in dg.object_instances)

    def need(true, what):
        if not true:
            raise RuntimeError(what)

    def shapes():
        o = cine.lathe('turned', [(0, 0), (.3, 0), (.3, .8), (0, .8)], cine.gold(), 24, flutes=6, flute_depth=.1)
        o.location = (-1.2, 0, 0)
        cine.slab('cut', [[(-.3, 0), (.3, 0), (0, .8)], [(-.08, .15), (.08, .15), (0, .35)]], .1, cine.stone())
        b = cine.box('block', (.5, .5, .5), (1.2, 0, .25), cine.skin(cracks=1), .03)
        need(len(seen(b)[0].to_mesh().vertices) > 8, 'the bevel does nothing')
        world.words('OK', .5, loc=(0, 1, .9), letters=True)

    def copies():
        bits = cine.petal_pieces(cine.petal_material(), .05, 2)
        o = cine.scatter('bits', bits, [((x * .1 - 1, -.8, .02), (0, 0, x), 1.0) for x in range(20)])
        need(seen(o)[1] == 20, f'{seen(o)[1]} of 20 copies')

    def flying():
        o = cine.particles('sparks', cine.spark_pieces(), cine.burst([(0, 0, 1)], -4, 30, life=(30, 60)))
        s.frame_set(3)
        need(seen(o)[1] > 0, 'nothing flies')

    def nature():
        land, at = world.terrain('hills', 30, 1, segments=30)
        world.plant([world.tree('broad', 3, density=.2)], [(-3, 5, at(-3, 5)), (3, 6, at(3, 6))])
        world.grass(world.spots(60, (-3, 1, 3, 5), at))
        o = world.ocean(20, .3, detail=6, level=-3)
        world.weather('snow', (0, 1, 0), (3, 3, 3), .02)
        world.sky(17)

    def figure():
        rig = world.person(loc=(-2, 1, 0))
        world.act(rig, 'walk', path=[(-2, 1, 0), (-2, 0, 0)])

    def cloth():
        o = cine.mesh_object('cloth', [(x * .1, 2 + y * .1, 1) for y in range(9) for x in range(9)], [(y * 9 + x, y * 9 + x + 1, y * 9 + x + 10, y * 9 + x + 9) for y in range(8) for x in range(8)], world.cloth())
        o.modifiers.new('cloth', 'CLOTH').point_cache.frame_end = end
        bpy.ops.ptcache.bake_all(bake=True)
        s.frame_set(end)
        need(min(v.co.z for v in seen(o)[0].data.vertices) < .999, 'the cloth does not fall')

    def cast():
        p = people.meet(people.names()[0], loc=(2, .5, 0), hair='long', strands=1500, detail=1)
        motion.act(p, 'walk', path=[(2, .5, 0), (2, -.5, 0)])
        people.face(p, 'smile')
        people.blink(p)
        motion.look(p, (0, -5, 1.6))
        focus = cine.follow(cine.camera((2, -2, 1.6), (2, 0, 1.5), 70, 2.8), p).data.dof.focus_object
        people.settle(end)
        s.frame_set(end)
        eyes = [p.matrix_world @ p.pose.bones[b].head for b in ('eye.L', 'eye.R')]
        need((focus.matrix_world.translation - sum(eyes, Vector()) / 2).length < .03, 'the focus is not on the eyes')
        tilt = eyes[0] - eyes[1]
        need(abs(tilt.z) < .3 * tilt.length, 'the head hangs to one side')
        need(any('zone lips' in o.data.attributes and o.data.materials[0].get('crisp') for o in s.objects if o.type == 'MESH' and len(o.data.materials)), 'the skin is not renewed')
        # A tooth keeps its shape when the mouth opens, and the lower row goes down with the jaw.
        teeth = next(o for o in s.objects if o.type == 'MESH' and 'tooth' in o.data.attributes)
        rest, wide = teeth.data.shape_keys.key_blocks[0].data, teeth.data.shape_keys.key_blocks['say aa'].data
        solid = [q.value > .5 for q in teeth.data.attributes['tooth'].data]
        bent = max(abs((wide[a].co - wide[b].co).length - (rest[a].co - rest[b].co).length) for a, b in (e.vertices for e in teeth.data.edges) if solid[a] and solid[b])
        need(bent < 2e-5, f'the teeth are stretched by {bent * 1000:.2f} mm')
        drop = [(teeth.matrix_world.to_3x3() @ (wide[i].co - rest[i].co)).z for i in range(len(rest)) if solid[i]]
        need(min(drop) < -.004 and max(drop) < 1e-5, 'the lower teeth do not follow the jaw')
        # Beside a parting the hair lies low, also after it has been moved.
        guides = next(o for o in s.objects if o.name.startswith('hair guides')).data
        combed, moved = ([k.co.copy() for k in b.data] for b in (guides.shape_keys.key_blocks[0], guides.shape_keys.key_blocks[-1]))
        crown = max(v.z for v in combed)
        rise = [b.z - a.z for a, b in zip(combed, moved) if a.z > crown - .03]
        need(max(rise) < .007, f'the hair rises {max(rise) * 1000:.0f} mm off the head')

    def speaking():
        import math, struct, tempfile, wave
        # Two loud words and a pause between them stand in for a voice.
        voice = os.path.join(tempfile.gettempdir(), f'studio-selftest-{os.getpid()}.wav')   # Several self-tests may run at once.
        with wave.open(voice, 'wb') as w:
            w.setparams((1, 2, 8000, 0, 'NONE', ''))
            w.writeframes(b''.join(struct.pack('<h', int(9000 * math.sin(i * .5) * max(0, math.sin(i / 8000 * 5)))) for i in range(16000)))
        last, s.frame_end = s.frame_end, 48
        p = people.meet(people.names()[1], loc=(4, .5, 0), hair='none', cloth=False, detail=1)
        motion.act(p, 'stand')
        people.talk(p, [{'start': .1, 'end': 1.9, 'text': 'this is a test'}], 1, voice)
        hand, foot = [], []
        for f in range(1, 49, 3):
            s.frame_set(f)
            at = lambda n: p.matrix_world @ p.pose.bones[n].head
            hand.append(max(at(f'wrist.{q}').z for q in 'LR'))
            foot.append(at('toe3-1.L'))
            need(all(at(f'lowerarm01.{q}').z < at(f'upperarm01.{q}').z + .02 for q in 'LR'), 'the elbows fly up')
        s.frame_end = last
        os.remove(voice)
        need(max(hand) - min(hand) > .06, 'the hands do not speak along')
        slide = max((a - b).length for a, b in zip(foot, foot[1:]))
        need(slide < .004, f'a standing foot slides {slide * 1000:.0f} mm')
        need(abs(min(list(p['soles'])[3::3]) + p['soles'][0]) < .001, 'the shoes stand in the ground')

    def scans():
        names = [n for r in (library.ROOT, library.BUNDLE) if r and os.path.isdir(r) for n in sorted(os.listdir(r)) if library.has(n)]
        surface = next((n for n in names if os.path.exists(os.path.join(library._folder(n), 'color.jpg'))), None)
        thing = next((n for n in ('fern_02', 'periwinkle_plant', 'moss_01', 'sofa_02') if n in names), None)
        need(surface or thing, 'SKIP')
        if surface:
            library.dress(cine.box('scan', (.5, .5, .5), (0, 0, .25)), surface, .5)
        if thing:
            library.pieces(thing)

    def export():
        import json, model, struct
        oak = model.stuff('wood', '#9a6238', name='oak')
        parts = [cine.box('board', (.6, .1, .03), (0, 0, .4), oak), cine.box('post', (.05, .05, .4), (0, 0, .2), oak)]
        path = model.export(os.path.join(where, 'bench.glb'), parts)
        with open(path, 'rb') as f:
            f.seek(12)
            told = json.loads(f.read(struct.unpack('<I4s', f.read(8))[0]))
        need([o['grain'] for o in parts] == [1.0, 0.0], 'the wood does not grow along the boards')
        need(len(told['meshes']) == 2 and len(told['images']) == 3, 'the wood is not in the exported file')
        need(all('TEXCOORD_0' in m['primitives'][0]['attributes'] for m in told['meshes']), 'the exported parts cannot show pictures')
        need(all(o.name in s.objects and not o.hide_render for o in parts), 'the export changed the scene')

    def moves():
        cam = cine.camera((0, -7, 1.6), (0, 0, .8), 35, 4)
        cine.move(cam, {1: (0, -7, 1.6), end: (.2, -6.8, 1.6)}, 'LINEAR')
        cine.key(cine.area('key', (-3, -4, 4), (0, 0, .5), 2, 400).data, 'energy', {1: 300, end: 500})
        s.frame_set(1)
        first = cam.matrix_world.translation.copy()
        s.frame_set(end)
        need((cam.matrix_world.translation - first).length > .1, 'the camera does not move')

    def picture():
        cine.haze((20, 20, 6), (0, 0, 3), .004)
        cine._finish(bloom=.4, dispersion=.01)
        way = cine.render_settings(8, 100, motion_blur=True)
        metered(0, 2)
        img = bpy.data.images.load(cine.render(os.path.join(where, 'x.png'), 2))
        light = list(img.pixels)[::4]
        need(max(light) - min(light) > .2, 'the picture is empty')
        need(way != 'CPU' or not cine.cards(), 'the graphics card is not used')

    def cutouts():
        import collage, paint
        s.render.film_transparent = True
        box = cine.box('paper', (.6, .6, .6), (0, 1, .9))
        shot = collage.paint_cutout(cine.render(os.path.join(where, 'cut.png'), 1))
        s.render.film_transparent = False
        bpy.data.objects.remove(box)
        a = paint.load(shot)
        need(a.shape[2] == 4 and a[..., 3].max() > .9, 'a cut-out is not see-through')
        table = collage.Stage('sky')
        table.layer(shot, width=.3, z=.9, keys={1: dict(x=-.3), 3: dict(x=.1)})
        table.layer(collage.heart(size=200), width=.1, y=.1)
        table.scribbles().flash(4, 1, 'whole').projector(4)
        if shutil.which('ffmpeg'):
            table.words('\u0928\u092e\u0938\u094d\u0924\u0947', 0, 5)
        look = table.finish()['look']
        one, two = (paint.load(collage.shoot(table, look, 320, 180, 24, f, os.path.join(where, f'c{f}.png'))) for f in (3, 4))
        need(one.std() > .03 and abs(one - two).mean() > .1, 'the cut-outs or the flash are missing')

    def drawing():
        import drawn, paint
        p = drawn.meet(people.names()[0], loc=(0, -3, 0), turn=25, cloth=False)
        motion.act(p, 'stand')
        people.face(p, 'smile')
        drawn.scarf(p)
        drawn.hold(p, drawn.umbrella())
        drawn.light((1.5, -4, 2))
        drawn.petals(5)
        people.settle(end)
        cine.camera((0, -5.4, 1.5), (0, -3, 1.4), 50, 4)
        table = drawn.Table(drawn.finish('lamplight', push=1.05)['drawn'], 100, 8, 0, where, end)
        a = paint.load(table.frame(3, os.path.join(where, 'd.png')))
        over = table.over[..., 3]
        need(.05 < over.mean() < .9, 'nobody is drawn, or nothing else')
        need(a.std() > .03, 'the drawing is empty')
        need(table.z.min() < 50, 'the place has no depth')

    def modelling():
        import model, review
        for o in list(s.objects):
            o.hide_render = True
        steel, red = model.stuff('steel', scale=6), model.stuff('paint', '#a02018', scale=6)
        body = model.loft('body', [(0, y * .1, .1, .1, .08, 4) for y in range(-1, 2)], red)
        lens = model.turned('lens', [(0, 0), (.02, 0), (.02, .02), (0, .02)], steel)
        lens.location = (0, -.09, .1)
        clay = model.Clay(.01)
        clay.ball((.25, 0, .05), .05)
        clay.limb([(.25, 0, .08, .02), (.25, 0, .16, .015)])
        soft = clay.mesh('soft', red)
        holed = model.cut(model.block('plate', (.1, .02, .1), steel, loc=(-.25, 0, .05)), model.block('hole', (.04, .06, .04), steel, loc=(-.25, 0, .05)))
        lost = model.block('lost', (.03, .03, .03), steel, loc=(0, 0, .5))
        bpy.context.view_layer.update()
        need(min(len(seen(o)[0].to_mesh().polygons) for o in (body, lens, soft, holed)) > 5, 'a shape is empty')
        facts, bad = review.faults([body, lens, soft, holed, lost])
        need(any('FLOATING' in b and 'lost' in b for b in bad), 'the inspector does not see a floating part')

    for block in (shapes, copies, flying, nature, figure, cloth, scans, cast, speaking, moves, picture, cutouts, drawing, modelling, export):   # Modelling hides everything else, so it comes last.
        began = time.time()
        try:
            with warnings.catch_warnings(record=True) as told:
                warnings.simplefilter('always')
                if block in (cast, speaking, drawing) and not people.cast_folder():
                    raise RuntimeError('SKIP')
                block()
            print(f'studio: {block.__name__} ok, {time.time() - began:.1f} s', flush=True)
        except Exception as error:
            if str(error) == 'SKIP':
                print(f'studio: {block.__name__} not tried: its assets are not here', flush=True)
                continue
            failed.append(block.__name__)
            at = traceback.extract_tb(error.__traceback__)[-1]
            print(f'studio: {block.__name__} FAILED: {type(error).__name__}: {error} ({os.path.basename(at.filename)} line {at.lineno})', flush=True)
        for w in told:
            if issubclass(w.category, DeprecationWarning):
                old[str(w.message)] = f'{os.path.basename(w.filename)} line {w.lineno}'
    for text, place in old.items():
        print(f'studio: works, but will not for ever: {text} ({place})')
    shutil.rmtree(where, ignore_errors=True)
    return len(failed)


def build_model(scene):
    """Builds one model, inspects it, shows it from all sides and saves it. Returns 1 while there is something to repair."""
    import bpy, model, review
    make = getattr(scene, job['model'], None)
    if not callable(make):
        names = [k for k, v in vars(scene).items() if inspect.isfunction(v) and v.__module__ == 'scene' and not k.startswith('_')]
        raise SystemExit(f"studio: {job['scene']} has no model \"{job['model']}\"; it has: {', '.join(names)}")
    cine.reset(960, 720, 24, 1)
    random.seed(1)
    start = time.time()
    make()
    return inspected(start)


def inspected(start, told=()):
    """What `kit.py model` and `kit.py sculpt` do with a finished model."""
    import bpy, model, review
    bpy.context.view_layer.update()
    things = [o for o in bpy.context.scene.objects if o.type in ('MESH', 'CURVE', 'FONT', 'SURFACE', 'META') and not o.hide_render]
    print(f"studio: {job['model']} built in {time.time() - start:.1f} s", flush=True)
    facts, bad = review.faults(things, job.get('tall'))
    for line in [*told, *facts]:
        print('studio:', line, flush=True)
    stem = os.path.join(job['out'], job['model'])
    if things and not job.get('blind'):
        cine.use_gpu()
        bpy.ops.wm.save_as_mainfile(filepath=stem + '.blend', compress=True, copy=True)
        if job.get('glb'):
            model.export(stem + '.glb', things)
        start = time.time()
        said = review.pictures(things, stem + '-review.png', job.get('like'), job.get('mask'), photo=job.get('photo'))
        for line in said:
            (bad if line.startswith('PROPORTIONS') else facts).append(line)
            print('studio:', line, flush=True)
        if job.get('photo'):
            print(f"studio: the picture is {job['photo']}", flush=True)
        print(f'studio: look at {stem}-review.png with read_image ({time.time() - start:.0f} s)', flush=True)
    if model.PRINTED:   # Looks do not matter to a printer.
        bad = [line for line in bad if not line.startswith(('NO MATERIAL', 'KNIFE EDGES', 'TOO COARSE'))]
    for line in bad:
        print('studio: REPAIR', line, flush=True)
    print('studio: ' + (f'{len(bad)} things to repair; then look at the sheet again' if bad else 'no measurable faults. Now judge the sheet by eye: form, proportions, what is missing'), flush=True)
    return 1 if bad else 0


threading.Thread(target=watch, daemon=True).start()
if 'doctor' in job:
    cine.reset()
    print('studio: rendering will be on', cine.use_gpu()[1], flush=True)
    sys.exit(0)
if 'selftest' in job:
    sys.exit(1 if selftest() else 0)
sys.path.insert(1, os.path.dirname(job.get('scene', '')) or '.')
if 'sculpt' in job:
    import likeness
    cine.reset(960, 720, 24, 1)
    began = time.time()
    job['model'] = job['sculpt']
    thing, told = likeness.make(os.path.join(job['out'], job['sculpt']), job['sculpt'], job.get('tall'), job.get('up', 'y'))
    if job.get('glb'):
        likeness.bake(thing, os.path.join(job['out'], job['sculpt'] + '-colour.png'))
    sys.exit(inspected(began, told))
spec = importlib.util.spec_from_file_location('scene', job['scene'])
scene = importlib.util.module_from_spec(spec)
spec.loader.exec_module(scene)
if job.get('model'):
    sys.exit(build_model(scene))
make = getattr(scene, job['shot'], None)
if not callable(make):
    names = [k for k, v in vars(scene).items() if inspect.isfunction(v) and v.__module__ == 'scene' and not k.startswith('_')]
    raise SystemExit(f"studio: {job['scene']} has no shot \"{job['shot']}\"; it has: {', '.join(names)}")
given = {k: p.default for k, p in inspect.signature(make).parameters.items() if p.default is not inspect.Parameter.empty}
frames, (width, height) = int(given.get('frames', 72)), getattr(scene, 'SIZE', (1920, 1080))
start = time.time()
s = cine.reset(width, height, getattr(scene, 'FPS', 24), frames)
random.seed(1)
finish = make() or {}
if s.camera is None and 'collage' not in finish:
    raise SystemExit('studio: the shot has no camera; end it with cine.camera(...) or world.orbit(...)')
last = (job['frames'][0] if job['frames'] else frames // 2) if job['one'] else (job['frames'][1] if len(job['frames']) == 2 else frames)
if 'people' in sys.modules:
    import people
    began = time.time()
    # The exposure is measured in the middle of the shot: beyond the last frame worked out, cloth would fall apart.
    pieces = people.settle(max(last, frames // 2))
    if time.time() - began > 1:
        print(f'studio: clothes and hair worked out in {time.time() - began:.0f} s', flush=True)
print(f'studio: built in {time.time() - start:.1f} s, {len(s.objects)} objects')
percent, samples = job['quality']
mood = finish.pop('mood', given.get('mood', 0.0))
exposure = finish.pop('exposure', None)
blur = finish.pop('motion_blur', True)
hand = finish.pop('drawn', None)   # A drawn film is painted and inked after it is rendered: drawn.py.
table = finish.pop('collage', None)      # A film of cut-outs is laid by collage.py and needs no renderer.
paper = finish.pop('cutout', None)       # A picture with nothing behind it, for collage.py.
if hand:
    finish.setdefault('bloom', .15)
laid = finish.pop('look', None) if table else None
if not table:
    cine.finish(**finish)
cine.render_settings(samples, percent, motion_blur=blur)
stem = os.path.join(job['out'], job['shot'])
# One exposure for the whole shot, kept beside its frames, so parts rendered later match.
note = f"{stem}.json"
saved = json.load(open(note)) if os.path.exists(note) and not job['one'] and not job['fresh'] else {}
if exposure is None:
    exposure = saved.get('exposure') if saved.get('quality') == job['name'] else None
if table:
    exposure = 0.0
if paper:
    s.render.film_transparent = True
if exposure is None:
    exposure = metered(mood, frames // 2)
s.view_settings.exposure = exposure
picture = cine.render
if table:
    import collage
    size = round(width * percent / 100), round(height * percent / 100)
    picture = lambda path, f: collage.shoot(table, laid, *size, s.render.fps, f, path)
if paper:
    import collage
    s.render.film_transparent, s.render.use_compositing = True, False
    s.render.image_settings.color_mode = 'RGBA'
    picture = lambda path, f: collage.paint_cutout(cine.render(path, f), **paper)
if hand:
    import drawn
    desk = drawn.Table(hand, percent, samples, exposure, job['out'], frames)
    picture = lambda path, f: desk.frame(f, path)
if job['one']:
    f = job['frames'][0] if job['frames'] else frames // 2
    path = picture(f'{stem}-still.png', f)
    print(f'studio: frame {f} of {frames}: {path}')
else:
    if saved.get('quality') != job['name'] or job['fresh']:  # Frames of another quality must not mix in.
        for f in range(1, frames + 1):
            if os.path.exists(f'{stem}_{f:04d}.png'):
                os.remove(f'{stem}_{f:04d}.png')
    json.dump({'exposure': exposure, 'quality': job['name'], 'frames': frames, 'fps': s.render.fps}, open(note, 'w'))
    first, last = (job['frames'] + [1, frames])[:2] if len(job['frames']) == 2 else (1, frames)
    todo = [f for f in range(first, last + 1) if not os.path.exists(f'{stem}_{f:04d}.png')]
    start = time.time()
    for i, f in enumerate(todo):
        # Cycles keeps the scene between frames. Up to Blender 5.3.0 materials could turn black after many hundreds of them, so it starts anew at times.
        s.render.use_persistent_data = i % 100 != 99
        picture(f'{stem}_{f:04d}.part.png', f)
        os.replace(f'{stem}_{f:04d}.part.png', f'{stem}_{f:04d}.png')
        if i in (0, len(todo) - 1) or i % 12 == 11:
            each = (time.time() - start) / (i + 1)
            print(f'studio: {i + 1} of {len(todo)} frames, {each:.1f} s each, {each * (len(todo) - i - 1):.0f} s left', flush=True)
    print(f'studio: {stem}_%04d.png, frames {first} to {last}')
