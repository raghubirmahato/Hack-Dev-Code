"""One command for the whole video studio. It needs only Python 3; it finds Blender, FFmpeg and a Python with numpy itself.

    python kit.py doctor                              what is installed, and what is missing
    python kit.py help [word ...]                     every building block, or only those that match, with its arguments
    python kit.py example [NAME]                      a tested scene to start from; without a name, the list
    python kit.py still scene.py SHOT [frame] [--quality draft|good|final]      one picture, to look at
    python kit.py shot scene.py SHOT [first last] [--quality good|final] [--out DIR]   all frames; finished ones are kept
    python kit.py find [hdri|texture|model] word ...  scanned real plants, rocks, furniture, materials and skies, with sizes
    python kit.py get NAME ... [2k] [--yes]           fetch them; ask the person first. "people" fetches the bodies
    python kit.py have                                what is already here
    python kit.py run film.py                         run an editing script that imports edit, sound
    python kit.py brief FILM FOLDER [frames]          take a film apart, shot by shot
    python kit.py check FILM                          test a finished film

scene.py holds one function per shot. Its defaults say how long the shot is; it may return settings for the finish:

    import cine, world
    SIZE, FPS = (1920, 1080), 24
    def harbour(frames=72, mood=-0.2):
        world.sky(17.4, turn=12); world.ocean(200, 1.2)
        cine.camera((0, 0, 2), (0, 20, 2), 35)
        return dict(bloom=.4)
"""
import ast, glob, json, os, re, shutil, subprocess, sys, tempfile, time

HERE = os.path.dirname(os.path.abspath(__file__))
# Size in percent, light samples. Only 'draft' is smaller than the film: it is for judging stills, never for a film.
QUALITY = {'draft': (50, 32), 'good': (100, 64), 'final': (100, 144)}


def blender():
    """The newest Blender on this computer, or None. BLENDER can name one."""
    named = os.environ.get('BLENDER') or shutil.which('blender')
    if named:
        return named
    found = []
    for pattern in (r'C:\Program Files\Blender Foundation\Blender *\blender.exe', os.path.expandvars(r'%LOCALAPPDATA%\Programs\Blender*\blender.exe'), r'C:\Program Files (x86)\Steam\steamapps\common\Blender\blender.exe',
                    '/Applications/Blender*.app/Contents/MacOS/Blender', os.path.expanduser('~/blender*/blender'), '/opt/blender*/blender', '/snap/bin/blender', '/var/lib/flatpak/exports/bin/org.blender.Blender', os.path.expanduser('~/Downloads/blender-*/blender')):
        found += glob.glob(pattern)
    return max(found, key=lambda p: [int(n) for n in re.findall(r'\d+', p)] or [0]) if found else None


def python():
    """A Python with numpy: this one, else the one inside Blender."""
    def ok(exe):
        try:
            return subprocess.run([exe, '-c', 'import numpy'], capture_output=True).returncode == 0
        except OSError:
            return False
    if ok(sys.executable):
        return sys.executable
    b = blender()
    root = os.path.dirname(os.path.realpath(b)) if b else ''
    for p in glob.glob(os.path.join(root, '*', 'python', 'bin', 'python*')) + glob.glob(os.path.join(root, '..', 'Resources', '*', 'python', 'bin', 'python3*')):
        if ok(p):
            return p
    return None


def doctor():
    b = blender()
    print('Blender:', b or 'missing. Free from blender.org; ask the person before installing it (about 400 MB).')
    if b:
        print('  ' + subprocess.run([b, '--version'], capture_output=True, text=True).stdout.split('\n')[0])
    print('FFmpeg:', shutil.which('ffmpeg') or 'missing. It is needed for sound and editing; ask the person before installing it.')
    print('Python with numpy:', python() or 'missing. Install numpy, or Blender, which brings its own.')
    return 0 if b and shutil.which('ffmpeg') and python() else 1


def helps(words_):
    """Signatures and first lines, read from the files, so nothing has to be imported."""
    shown = 0
    for name in ('cine', 'world', 'people', 'library', 'sound', 'edit'):
        tree = ast.parse(open(os.path.join(HERE, name + '.py'), encoding='utf8').read())
        items = [(n, '') for n in tree.body if isinstance(n, (ast.FunctionDef, ast.ClassDef))]
        items += [(m, n.name + '.') for n, _ in items if isinstance(n, ast.ClassDef) and n.name != 'Nodes' for m in n.body if isinstance(m, ast.FunctionDef)]
        for n, owner in items:
            if n.name.startswith('_'):
                continue
            doc = ast.get_docstring(n) or ''
            if words_ and not any(w.lower() in (name + ' ' + owner + n.name + ' ' + doc).lower() for w in words_):
                continue
            args = '(' + re.sub(r'^self(, )?', '', ast.unparse(n.args)) + ')' if isinstance(n, ast.FunctionDef) else ''
            print(f"{name}.{owner}{n.name}{args}" + ((': ' + ' '.join((doc if words_ else doc.split('\n')[0]).split())) if doc else ''))
            shown += 1
    if not shown:
        print('nothing matches; run help without a word to see everything')
    return 0


def render(args, one):
    """Run a shot in Blender in the background and report only what matters."""
    q = args[args.index('--quality') + 1] if '--quality' in args else ('draft' if one else 'good')
    out = args[args.index('--out') + 1] if '--out' in args else 'frames'
    plain = [a for i, a in enumerate(args) if not a.startswith('--') and (i == 0 or args[i - 1] not in ('--quality', '--out'))]
    if len(plain) < 2 or q not in QUALITY:
        print(__doc__)
        return 2
    if q == 'draft' and not one and '--test' not in args:
        print('Draft frames are half size and would make a soft, blurry film. Use --quality good or final, or --test to try out a movement.')
        return 2
    exe = blender()
    if not exe:
        return doctor()
    os.makedirs(out, exist_ok=True)
    job = json.dumps({'scene': os.path.abspath(plain[0]), 'shot': plain[1], 'frames': [int(v) for v in plain[2:4]], 'one': one, 'kit': os.getpid(), 'quality': QUALITY[q], 'name': q, 'out': os.path.abspath(out), 'fresh': '--fresh' in args})
    start, log = time.time(), []
    p = subprocess.Popen([exe, '--background', '--factory-startup', '--python-exit-code', '3', '--python', os.path.join(HERE, 'run.py'), '--', job], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding='utf8', errors='replace')
    for line in p.stdout:
        log.append(line)
        if line.startswith(('studio:', 'cine:', 'world:')):
            print(line.rstrip(), flush=True)
    p.wait()
    if p.returncode:
        text = ''.join(log)
        i = text.rfind('Traceback')
        print((text[i:] if i >= 0 else text)[-1800:])
    print(f'{"failed" if p.returncode else "done"} in {time.time() - start:.0f} s')
    return p.returncode


def temp_here():
    """Where writing is confined to the working folder, temporary files go there too."""
    try:
        probe = os.path.join(tempfile.gettempdir(), f'studio-{os.getpid()}')
        os.makedirs(probe, exist_ok=True)
        with open(os.path.join(probe, 'x'), 'w') as f:
            f.write('x')
        shutil.rmtree(probe, ignore_errors=True)
    except OSError:
        folder = os.path.abspath('.studio-tmp')
        os.makedirs(folder, exist_ok=True)
        os.environ.update(TEMP=folder, TMP=folder, TMPDIR=folder)


def driver_cache():
    """The graphics driver keeps its compiled programs in the person's profile. Where that is locked, as in a sandbox, every
    start of Blender would compile them again for minutes; a folder beside the project keeps them."""
    usual = os.path.join(os.environ.get('LOCALAPPDATA', ''), 'NVIDIA', 'OptixCache') if sys.platform == 'win32' else '/var/tmp'
    probe = os.path.join(usual, f'studio-{os.getpid()}')
    try:
        os.makedirs(usual, exist_ok=True)
        with open(probe, 'w') as f:
            f.write('x')
        os.remove(probe)
    except OSError:
        folder = os.path.abspath(os.path.join('.studio-tmp', 'optix'))
        os.makedirs(folder, exist_ok=True)
        os.environ.setdefault('OPTIX_CACHE_PATH', folder)
        print('The first render here prepares the graphics driver and takes about two minutes longer.', flush=True)


def main(argv):
    if not argv or argv[0] not in ('doctor', 'help', 'still', 'shot', 'run', 'brief', 'check', 'find', 'get', 'have', 'example'):
        print(__doc__)
        return 2
    what, rest = argv[0], argv[1:]
    if what not in ('help', 'have'):
        temp_here()
    if what == 'doctor':
        return doctor()
    if what == 'help':
        return helps(rest)
    if what == 'example':
        text = open(os.path.join(HERE, 'examples.py'), encoding='utf8').read()
        parts = re.split(r'\n\n\n(?=def )|\n\n(?=def )', text)
        named = {p.split('(')[0][4:]: p for p in parts[1:]}
        if rest and rest[0] in named:
            body = named[rest[0]].strip()
            shared = named['forest'].strip() + '\n\n' if 'forest(' in body and rest[0] != 'forest' else ''
            print(parts[0].split('\n', 1)[1] + '\n\n' + shared + body)
            return 0
        for k, p in named.items():
            if k != 'forest':
                print(f"{k}: {re.search(chr(34) * 3 + '(.*?)' + chr(34) * 3, p).group(1)}")
        return 0
    if what in ('find', 'get', 'have'):
        sys.path.insert(0, HERE)
        import library
        try:
            return library.command(what, rest)
        except (ValueError, OSError) as error:
            print(error)
            return 1
    if what in ('still', 'shot'):
        driver_cache()
        return render(rest, what == 'still')
    exe = python()
    if not exe or not shutil.which('ffmpeg'):
        return doctor()
    command = rest if what == 'run' else [os.path.join(HERE, 'edit.py'), what, *rest]
    return subprocess.run([exe, *command], env={**os.environ, 'PYTHONPATH': HERE + os.pathsep + os.environ.get('PYTHONPATH', ''), 'PYTHONDONTWRITEBYTECODE': '1'}).returncode


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
