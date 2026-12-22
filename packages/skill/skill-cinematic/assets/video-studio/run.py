"""Runs inside Blender: builds one shot of a scene file and renders it. Started by kit.py."""
import importlib.util, inspect, json, os, random, sys, threading, time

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


threading.Thread(target=watch, daemon=True).start()
sys.path.insert(1, os.path.dirname(job['scene']))
spec = importlib.util.spec_from_file_location('scene', job['scene'])
scene = importlib.util.module_from_spec(spec)
spec.loader.exec_module(scene)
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
if s.camera is None:
    raise SystemExit('studio: the shot has no camera; end it with cine.camera(...) or world.orbit(...)')
last = (job['frames'][0] if job['frames'] else frames // 2) if job['one'] else (job['frames'][1] if len(job['frames']) == 2 else frames)
if any(m.type == 'CLOTH' for o in s.objects for m in o.modifiers):
    import people
    began = time.time()
    print(f'studio: {people.settle(last)} pieces of cloth worked out in {time.time() - began:.0f} s', flush=True)
print(f'studio: built in {time.time() - start:.1f} s, {len(s.objects)} objects')
percent, samples = job['quality']
mood = finish.pop('mood', given.get('mood', 0.0))
exposure = finish.pop('exposure', None)
blur = finish.pop('motion_blur', True)
cine.finish(**finish)
cine.render_settings(samples, percent, motion_blur=blur)
stem = os.path.join(job['out'], job['shot'])
# One exposure for the whole shot, kept beside its frames, so parts rendered later match.
note = f"{stem}.json"
saved = json.load(open(note)) if os.path.exists(note) and not job['one'] and not job['fresh'] else {}
if exposure is None:
    exposure = saved.get('exposure') if saved.get('quality') == job['name'] else None
if exposure is None:
    exposure = cine.meter(mood, frames // 2)
s.view_settings.exposure = exposure
if job['one']:
    f = job['frames'][0] if job['frames'] else frames // 2
    path = cine.render(f'{stem}-still.png', f)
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
        cine.render(f'{stem}_{f:04d}.part.png', f)
        os.replace(f'{stem}_{f:04d}.part.png', f'{stem}_{f:04d}.png')
        if i in (0, len(todo) - 1) or i % 12 == 11:
            each = (time.time() - start) / (i + 1)
            print(f'studio: {i + 1} of {len(todo)} frames, {each:.1f} s each, {each * (len(todo) - i - 1):.0f} s left', flush=True)
    print(f'studio: {stem}_%04d.png, frames {first} to {last}')
