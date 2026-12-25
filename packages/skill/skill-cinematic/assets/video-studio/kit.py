"""One command for the whole video studio. It needs only Python 3; it finds Blender, FFmpeg and a Python with numpy itself.

    python kit.py doctor                              what is installed or missing, and whether the graphics card will render
    python kit.py selftest                            try the main blocks with this Blender, in about a minute: "OK", or what fails
    python kit.py help [word ...]                     every building block, or only those that match, with its arguments
    python kit.py example [NAME]                      a tested scene or model to start from; without a name, the list
    python kit.py guide [edit|paint]                  how to model what no asset exists for; to finish a film like a studio; to paint and animate pictures
    python kit.py still scene.py SHOT [frame] [--quality draft|good|final]      one picture, to look at
    python kit.py shot scene.py SHOT [first last] [--quality good|final] [--out DIR]   all frames; finished ones are kept
    python kit.py model thing.py NAME [--like photo.jpg] [--tall 0.3] [--glb] [--photo NAME.png] [--out DIR]   build and inspect one model from all sides
    python kit.py sculpt photo.png --name owl [--tall 0.3] [--fine] [--seed 1] [--glb]   one picture into a solid, coloured model
    python kit.py cut photo.png [--on white|none|RRGGBB] [--trim] [--fill X,Y] [--out cutout.png]   takes a person or thing out of its background
    python kit.py story film.json [--quick]           a whole painted or photographic film from one description: pictures, movement, sound, music, words, cut
    python kit.py paint "words" [--from still.png] [--out x.png] [--size 1280x720]   a picture painted by a model on this computer; --from repaints a 3D frame
    python kit.py animate picture.png "what moves" [--out x.mp4] [--quick] [--seconds 2] [--size 3840x2160]   brings a picture to life; 2 GB on the card are enough, up to 4 are used
    python kit.py enlarge film.mp4|picture.png [--out x] [--size 3840x2160]           to 4K, with new fine detail
    python kit.py look a.png [b.png ...] "How many oars are visible?" "Is he standing?" ...   all pictures and questions in one call; a small vision model answers questions about a picture; counts are reliable, open questions are not
    python kit.py hear "what is heard" [--out x.wav] [--seconds 10] [--wide]            a real-sounding effect or place, up to 30 seconds; --wide for places
    python kit.py score "the music in words" [--out x.wav] [--seconds 30] [--bpm 72] [--words song.txt --language hi]   film music, or a song
    python kit.py find [hdri|texture|model] word ...  scanned real plants, rocks, furniture, materials and skies, with sizes
    python kit.py get NAME ... [2k] [--yes]           fetch them; ask the person first. "cast" fetches the ten people
    python kit.py have                                what is already here
    python kit.py reel CLIPS|FOLDER [--voice memo.wav] [--say "what is said"] [--out reel.mp4] [--size 1080x1920] [--look "film print"] [--tune calm | --song x.mp3] [--title T]
                                                      raw clips into a finished film: repairs, matching, cuts, clean voice, music, captions
    python kit.py talk FILM [--name N --what W] [--say "..."] [--out talk.mp4]      the same for somebody who speaks to the camera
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
import ast, functools, glob, json, os, re, shutil, subprocess, sys, tempfile, time

HERE = os.path.dirname(os.path.abspath(__file__))
# Size in percent, light samples. Only 'draft' is smaller than the film: it is for judging stills, never for a film.
QUALITY = {'draft': (50, 24), 'good': (100, 40), 'final': (100, 72)}

OLDEST = (4, 5)  # The oldest Blender that the kit is tested with.


def blenders():
    """Every Blender on this computer, the best first: new enough, finished rather than a test version, then the newest."""
    home, data = os.path.expanduser('~'), os.environ.get('LOCALAPPDATA', '')
    if sys.platform == 'win32':
        roots = {os.environ.get(k, '') for k in ('ProgramFiles', 'ProgramW6432', 'ProgramFiles(x86)')} - {''}
        places = [p for r in roots for p in (rf'{r}\Blender Foundation\Blender*', rf'{r}\Blender*', rf'{r}\Steam\steamapps\common\Blender')] + [rf'{data}\Programs\Blender*', r'C:\Blender*']
        name = 'blender.exe'
    elif sys.platform == 'darwin':
        places, name = [f'{r}/Blender*.app' for r in ('/Applications', home + '/Applications')], 'Contents/MacOS/Blender'
    else:
        places, name = ['/opt/blender*', '/usr/local/blender*', home + '/.local/share/Steam/steamapps/common/Blender', home + '/.steam/steam/steamapps/common/Blender'], 'blender'
    # A portable Blender is only unpacked; Windows often puts its folder into a second one of the same name.
    places += [os.path.join(home, *q) for d in ([], ['Downloads'], ['Desktop'], ['Applications']) for q in (d + ['[bB]lender*'], d + ['[bB]lender*', '[bB]lender*'])]
    found = [f for p in places for f in glob.glob(os.path.join(p, name))] + [shutil.which('blender'), '/snap/bin/blender', '/var/lib/flatpak/exports/bin/org.blender.Blender']
    found = {os.path.realpath(f) if 'snap' not in f else f: f for f in found if f and os.path.isfile(f)}
    return sorted(found.values(), key=lambda f: (version(f) >= OLDEST, not re.search('alpha|beta|candidate', f.lower()), version(f)), reverse=True)


@functools.lru_cache(None)
def blender():
    """The Blender to use, or None: the one that BLENDER names (the program or its folder), else the best one here."""
    named = os.environ.get('BLENDER', '').strip(' "')
    if not named:
        return next(iter(blenders()), None)
    inside = [os.path.join(named, n) for n in ('blender.exe', 'blender', 'Contents/MacOS/Blender')]
    exe = next((f for f in [named, *inside] if os.path.isfile(f)), shutil.which(named))
    if not exe:
        print(f'BLENDER names "{named}", but there is no Blender. Correct it, or remove it to use the newest one here.')
    return exe


def version(exe):
    """(5, 3) for a Blender 5.3. Each one keeps its files in a folder with that name; only without it is Blender asked."""
    root = os.path.dirname(os.path.realpath(exe))
    names = [os.path.basename(os.path.dirname(d)) for q in (root, os.path.join(root, '..', 'Resources')) for d in glob.glob(os.path.join(glob.escape(q), '*', 'scripts'))]
    found = [tuple(map(int, n.split('.'))) for n in names if re.fullmatch(r'\d+\.\d+', n)]
    if found:
        return max(found)
    m = re.search(r'Blender (\d+)\.(\d+)', said_by(exe))
    return (int(m[1]), int(m[2])) if m else (0, 0)


def said_by(exe):
    """What `blender --version` prints, or nothing where it does not run."""
    try:
        return subprocess.run([exe, '--version'], capture_output=True, text=True, encoding='utf8', errors='replace', timeout=120).stdout
    except (OSError, subprocess.TimeoutExpired):
        return ''


def too_old(exe):
    """Say so when this Blender is older than the kit needs."""
    v = version(exe)
    if v >= OLDEST:
        return False
    print(f"This Blender is {'.'.join(map(str, v)) if v != (0, 0) else 'of an unknown version'}: {exe}\nThe studio needs {'.'.join(map(str, OLDEST))} or newer. A new one from blender.org can stay beside it; ask the person first (about 400 MB).")
    return True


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
    for p in glob.glob(os.path.join(glob.escape(root), '*', 'python', 'bin', 'python*')) + glob.glob(os.path.join(glob.escape(root), '..', 'Resources', '*', 'python', 'bin', 'python3*')):
        if ok(p):
            return p
    return None


def doctor():
    b, fine = blender(), False
    if b:
        print('Blender:', (said_by(b).split('\n')[0].replace('Blender', '').strip() or 'does not start') + ',', b)
        others = [o for o in blenders() if os.path.realpath(o) != os.path.realpath(b)]
        if others:
            print('  also here:', ', '.join(f"{'.'.join(map(str, version(o)))} ({o})" for o in others) + '. Set BLENDER to one of them to use it.')
        if not too_old(b):
            code, log = inside(b, {'doctor': True, 'kit': os.getpid()})
            fine = code == 0
            if any('PROCESSOR' in line for line in log):
                for line in sorted({re.sub(r'^[\d:. ]+', '', line).strip() for line in log if 'driver' in line and 'PROCESSOR' not in line}):
                    print('  ' + line)
            if not fine:
                print('  it does not run the kit here:\n' + ''.join(log)[-900:])
    elif not os.environ.get('BLENDER'):
        print('Blender: missing. Free from blender.org; ask the person before installing it (about 400 MB).')
    print('FFmpeg:', shutil.which('ffmpeg') or 'missing. It is needed for sound and editing; ask the person before installing it.')
    print('Python with numpy:', python() or 'missing. Install numpy, or Blender, which brings its own.')
    painted()
    return 0 if fine and shutil.which('ffmpeg') and python() else 1


def painted():
    """Say whether films can be painted here, so that nobody has to search the disk for models."""
    sys.path.insert(0, HERE)
    import painter
    import recordist
    lack = [f'{what} (kit.py get {name}, {size / 1e9:.1f} GB, ask the person first)' for what, name, there, size in
            (('the painter', 'painter', painter.ready(), painter.SIZE), ('sound and music', 'sounds', recordist.ready(), recordist.SIZE)) if not there]
    says = []
    if not torch_python(FILMS, says):
        lack.append('a Python with PyTorch, transformers and accelerate (set STUDIO_TORCH to it' + ''.join('; ' + s for s in says) + '; put what is lacking into that Python, never into the '
                    'folder of STUDIO_PAINTER_PYTHON, and ask the person first)')
    if lack:
        print('Painted and photographic films: not yet; missing:', '; '.join(lack))
    else:
        print(f'Painted and photographic films: READY, everything is in {painter.folder()}\n  Write film.json (kit.py story prints the form) and run: kit.py story film.json. It paints, animates, checks,\n'
              '  repairs, adds sound and music and cuts, in Full HD. Two shots take about 14 minutes (with --quick 11, a little soft: only when a quick film was asked for, never as a trial); put together\n'
              '  by hand from paint, animate, hear and score took 35 to 40. Start it in the background. These two steps are\n  all: do not look for models, read the code, paint stills first or mix the sound again; at the end it says what it has checked and what is left to do.')


def helps(words_):
    """Signatures and descriptions, read from the files, so nothing has to be imported. A word that is the name of a block shows that block
    alone, with example lines from a tested model or scene; any other word searches names and descriptions. No word gives the names alone,
    `all` everything."""
    short, words_ = not words_, [] if words_ == ['all'] else words_
    blocks, wanted = [], [w.lower().split('.')[-1] for w in words_]
    for name in ('story', 'painter', 'recordist', 'judge', 'model', 'cine', 'world', 'places', 'people', 'hair', 'motion', 'drawn', 'collage', 'letters', 'paint', 'library', 'sound', 'edit', 'review', 'post', 'desk', 'edits'):
        if not os.path.exists(os.path.join(HERE, name + '.py')):
            continue
        tree = ast.parse(open(os.path.join(HERE, name + '.py'), encoding='utf8').read())
        if words_ == [name]:   # The whole guide to one part, before its blocks.
            print((ast.get_docstring(tree) or '') + '\n')
        items = [(n, '') for n in tree.body if isinstance(n, (ast.FunctionDef, ast.ClassDef))]
        items += [(m, n.name + '.') for n, _ in items if isinstance(n, ast.ClassDef) and n.name != 'Nodes' for m in n.body if isinstance(m, ast.FunctionDef)]
        blocks += [(name, owner, n, ast.get_docstring(n) or '') for n, owner in items if not (owner or n.name).startswith('_')]
    names = {n.name.lower() for _, _, n, _ in blocks}
    exact, loose = {w for w in wanted if w in names}, [w for w in wanted if w not in names]
    if short:
        for part in dict.fromkeys(b[0] for b in blocks):
            print(f"{part}: " + ', '.join(n.name + ('()' if isinstance(n, ast.FunctionDef) else '') for name, owner, n, _ in blocks if name == part and not owner))
        print('\nhelp <name> [<name> ...] explains blocks, help <part> a whole part, and any other word searches; a film from words needs none of this, only kit.py story.')
        return 0
    shown = 0
    for name, owner, n, doc in blocks:
        named = n.name.lower() in exact or owner[:-1].lower() in exact
        if words_ and not named and not any(w in (name + ' ' + owner + n.name + ' ' + doc).lower() for w in loose):
            continue
        args = '(' + re.sub(r'^self(, )?', '', ast.unparse(n.args)) + ')' if isinstance(n, ast.FunctionDef) else ''
        print(f"{name}.{owner}{n.name}{args}" + ((': ' + ' '.join((doc if words_ else doc.split('\n')[0]).split())) if doc else ''))
        for line in _uses(name, n.name) if n.name.lower() in exact and not owner else ():
            print('    e.g. ' + line)
        if n.name == 'stuff' and n.name in exact:
            kinds = next(q.value.keys for q in ast.parse(open(os.path.join(HERE, 'model.py'), encoding='utf8').read()).body if isinstance(q, ast.Assign) and q.targets[0].id == 'STUFF')
            print('    all kinds: ' + ', '.join(k.value for k in kinds))
        shown += 1
    if not shown:
        print('nothing matches; run help without a word to see all names')
    return 0


def _uses(part, name):
    """Up to two short lines of tested code that call a block."""
    found = []
    for file in ('models.py', 'examples.py'):
        path = os.path.join(HERE, file)
        if os.path.exists(path):
            found += [line.strip() for line in open(path, encoding='utf8') if re.search(rf'\b(?:{part}\.)?{name}\(', line) and 'def ' not in line and not line.lstrip().startswith('#')]
    return sorted((q for q in dict.fromkeys(found) if len(q) < 220), key=lambda q: abs(len(q) - 110))[:2]


def inside(exe, job):
    """Run a job in Blender, in the background and with none of the person's settings; show only what the kit says."""
    log = []
    p = subprocess.Popen([exe, '--background', '--factory-startup', '--python-exit-code', '3', '--python', os.path.join(HERE, 'run.py'), '--', json.dumps(job)], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding='utf8', errors='replace')
    for line in p.stdout:
        log.append(line)
        if line.startswith(('studio:', 'cine:', 'world:')):
            print(line.rstrip(), flush=True)
    return p.wait(), log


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
    if too_old(exe):
        return 1
    os.makedirs(out, exist_ok=True)
    job = {'scene': os.path.abspath(plain[0]), 'shot': plain[1], 'frames': [int(v) for v in plain[2:4]], 'one': one, 'kit': os.getpid(), 'quality': QUALITY[q], 'name': q, 'out': os.path.abspath(out), 'fresh': '--fresh' in args}
    start = time.time()
    code, log = inside(exe, job)
    if code:
        text = ''.join(log)
        i = text.rfind('Traceback')
        print((text[i:] if i >= 0 else text)[-1800:])
    print(f'{"failed" if code else "done"} in {time.time() - start:.0f} s')
    return code


FILMS = ('transformers', 'accelerate')   # What painting and sound need beside PyTorch.


def torch_python(more=(), says=None):
    """A Python with PyTorch and the packages in `more`: the one STUDIO_TORCH names, this one, or the one that `get image3d` made. What the
    others lack is added to the list `says`."""
    names = ('torch', 'PIL', 'numpy', *more)
    test = ('import importlib\nfor n in %r:\n try: importlib.import_module(n)\n except Exception as e: print("lacks", getattr(e, "name", None) or n)' % (names,))
    for exe in (os.environ.get('STUDIO_TORCH'), sys.executable, *glob.glob(os.path.join(os.path.expanduser('~'), '.studio-library', 'torch', '*', 'python*'))):
        if exe and os.path.isfile(exe):
            try:
                run = subprocess.run([exe, '-c', test], capture_output=True, text=True)
                lacks = list(dict.fromkeys(re.findall(r'^lacks (\S+)', run.stdout, re.M)))
                if run.returncode == 0 and not lacks:
                    return exe
                if says is not None and lacks:
                    says.append(f'{exe} lacks {", ".join(lacks)}')
            except OSError:
                continue
    return None


def sculpt(args):
    """One picture into a solid model: the form in PyTorch, the skin and the colours in Blender."""
    def given(flag, other=None):
        return args[args.index(flag) + 1] if flag in args and args.index(flag) + 1 < len(args) else other
    plain = [a for i, a in enumerate(args) if not a.startswith('--') and (i == 0 or args[i - 1] not in ('--name', '--tall', '--out', '--seed', '--steps', '--up'))]
    if not plain or not os.path.exists(plain[0]):
        print(__doc__ if not plain else f'there is no picture {plain[0]}')
        return 2
    exe, py = blender(), torch_python()
    if not exe:
        return doctor()
    if too_old(exe):
        return 1
    if not py:
        print('This needs a Python with PyTorch (about 3 GB), Pillow and numpy; ask the person before installing it, then set STUDIO_TORCH to that Python.')
        return 2
    out, name = os.path.abspath(given('--out', 'models')), given('--name', re.sub(r'\W+', '-', os.path.splitext(os.path.basename(plain[0]))[0]))
    os.makedirs(out, exist_ok=True)
    start = time.time()
    if '--again' not in args or not os.path.exists(os.path.join(out, name + '-form.npz')):
        extra = [q for f in ('--seed', '--steps') if given(f) for q in (f, given(f))] + (['--fine'] if '--fine' in args else [])
        code = subprocess.run([py, os.path.join(HERE, 'figure.py'), os.path.abspath(plain[0]), out, name, *extra], env={**os.environ, 'PYTHONDONTWRITEBYTECODE': '1'}).returncode
        if code:
            return code
    job = {'sculpt': name, 'kit': os.getpid(), 'out': out, 'glb': '--glb' in args, 'like': os.path.join(out, name + '-cut.png'), 'mask': None, 'tall': float(given('--tall', 0)) or None, 'up': given('--up', 'y')}
    code, log = inside(exe, job)
    text = ''.join(log)
    if code and 'studio: REPAIR' not in text:
        i = text.rfind('Traceback')
        print((text[i:] if i >= 0 else text)[-1800:])
    print(f'done in {time.time() - start:.0f} s: {os.path.join(out, name)}.blend; put it into a scene with model.load()')
    return 0 if 'review.png' in text else 1


def model(args):
    """Build one model in Blender, inspect it and make a sheet of views."""
    def given(flag, other=None):
        return args[args.index(flag) + 1] if flag in args and args.index(flag) + 1 < len(args) else other
    plain = [a for i, a in enumerate(args) if not a.startswith('--') and (i == 0 or args[i - 1] not in ('--like', '--tall', '--out', '--mask', '--photo'))]
    if len(plain) < 2:
        print(__doc__)
        return 2
    exe = blender()
    if not exe:
        return doctor()
    if too_old(exe):
        return 1
    out = os.path.abspath(given('--out', 'models'))
    os.makedirs(out, exist_ok=True)
    like = given('--like')
    if like and not os.path.exists(like):
        print(f'there is no picture {like}')
        return 2
    photo = given('--photo')
    job = {'photo': os.path.abspath(photo) if photo else None, 'scene': os.path.abspath(plain[0]), 'model': plain[1], 'kit': os.getpid(), 'out': out, 'glb': '--glb' in args, 'like': os.path.abspath(like) if like else None, 'mask': given('--mask'), 'tall': float(given('--tall', 0)) or None}
    start = time.time()
    code, log = inside(exe, job)
    text = ''.join(log)
    if code and 'studio: REPAIR' not in text:
        i = text.rfind('Traceback')
        print((text[i:] if i >= 0 else text)[-1800:])
    print(f'{"not finished" if code else "done"} in {time.time() - start:.0f} s')
    return code


def selftest():
    """Build a tiny scene from the main blocks, render it, and say which block fails. For any new version of Blender."""
    exe = blender()
    if not exe:
        return doctor()
    print(said_by(exe).split('\n')[0].strip() + ',', exe, flush=True)
    if too_old(exe):
        return 1
    start = time.time()
    code, log = inside(exe, {'selftest': True, 'kit': os.getpid()})
    if code and not any('FAILED' in line for line in log):  # Blender itself went down.
        print(''.join(log)[-1800:])
    exe = python()
    if exe and shutil.which('ffmpeg'):   # The editing side needs no Blender.
        code = subprocess.run([exe, os.path.join(HERE, 'post.py'), 'selftest'], env={**os.environ, 'PYTHONPATH': HERE, 'PYTHONDONTWRITEBYTECODE': '1'}).returncode or code
    print(f'{"FAILED" if code else "OK"} in {time.time() - start:.0f} s')
    return code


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
    if not argv or argv[0] not in ('doctor', 'selftest', 'help', 'guide', 'still', 'shot', 'model', 'sculpt', 'cut', 'paint', 'animate', 'enlarge', 'hear', 'score', 'look', 'story', 'reel', 'talk', 'run', 'brief', 'check', 'find', 'get', 'have', 'example'):
        print(__doc__)
        return 2
    what, rest = argv[0], argv[1:]
    if what not in ('help', 'have'):
        temp_here()
    if what == 'doctor':
        return doctor()
    if what == 'selftest':
        driver_cache()
        return selftest()
    if what == 'help':
        return helps(rest)
    if what == 'guide':
        told = {n.targets[0].id: n.value for n in ast.parse(open(os.path.join(HERE, 'guide.py'), encoding='utf8').read()).body if isinstance(n, ast.Assign)}
        print(ast.literal_eval(told[{'edit': 'EDIT', 'paint': 'PAINT'}.get(rest[0] if rest else '', 'TEXT')]))
        return 0
    if what == 'example':
        def read(file):
            parts = re.split(r'\n\n\n(?=def )|\n\n(?=def )', open(os.path.join(HERE, file), encoding='utf8').read())
            return parts, {p.split('(')[0][4:]: p for p in parts[1:]}
        parts, named = read('examples.py')
        if rest and rest[0] not in named:
            parts, named = read('edits.py' if rest[0] in ('reel', 'talk') and rest[0] not in named else 'models.py')
        elif not rest:
            named.update({k: p for k, p in read('models.py')[1].items() if not k.startswith('_')})
            named['reel'] = read('edits.py')[1]['reel']
        if rest and rest[0] in named:
            body = named[rest[0]].strip()
            shared = ''.join(named[k].strip() + '\n\n\n' for k in named if k != rest[0] and (k == 'forest' and 'forest(' in body or k.startswith('cut_') and k + '-still' in body))
            shared += ''.join(p.strip() + '\n\n' for k, p in named.items() if k.startswith('_') and k + '(' in body)
            print(parts[0].split('\n', 1)[1] + '\n\n' + shared + body)
            return 0
        for k, p in named.items():
            if k != 'forest' and not k.startswith('cut_'):
                print(f"{k}: {re.search(chr(34) * 3 + '(.*?)' + chr(34) * 3, p, re.S).group(1).split(chr(10))[0]}")
        return 0
    if what in ('find', 'get', 'have'):
        sys.path.insert(0, HERE)
        import library
        try:
            return library.command(what, rest)
        except (ValueError, OSError) as error:
            print(error)
            return 1
    if what in ('paint', 'animate', 'enlarge', 'hear', 'score', 'look'):
        says = []
        py = torch_python(FILMS, says)
        if not py:
            print('This needs a Python with PyTorch (about 3 GB), transformers and accelerate; ask the person before installing it, then set STUDIO_TORCH to that Python.', *says, sep='\n  ')
            return 2
        return subprocess.run([py, os.path.join(HERE, 'recordist.py' if what in ('hear', 'score') else 'judge.py' if what == 'look' else 'painter.py'), *([] if what == 'look' else [what]), *rest], env={**os.environ, 'PYTHONDONTWRITEBYTECODE': '1'}).returncode
    if what == 'cut':
        if not rest or not os.path.isfile(rest[0]):
            print('kit.py cut photo.png [--on white|none|RRGGBB] [--trim] [--fill X,Y] [--out cutout.png]')
            return 2
        py = torch_python()
        if not py:
            print('This needs a Python with PyTorch (about 3 GB), Pillow and numpy; ask the person before installing it, then set STUDIO_TORCH to that Python.')
            return 2
        return subprocess.run([py, os.path.join(HERE, 'figure.py'), 'cut', *rest], env={**os.environ, 'PYTHONDONTWRITEBYTECODE': '1'}).returncode
    if what == 'sculpt':
        driver_cache()
        return sculpt(rest)
    if what == 'model':
        driver_cache()
        return model(rest)
    if what in ('still', 'shot'):
        driver_cache()
        return render(rest, what == 'still')
    exe = python()
    if not exe or not shutil.which('ffmpeg'):
        return doctor()
    command = rest if what == 'run' else [os.path.join(HERE, 'story.py'), *rest] if what == 'story' else [os.path.join(HERE, 'edits.py'), what, *rest] if what in ('reel', 'talk') else [os.path.join(HERE, 'edit.py'), what, *rest]
    return subprocess.run([exe, *command], env={**os.environ, 'PYTHONPATH': HERE + os.pathsep + os.environ.get('PYTHONPATH', ''), 'PYTHONDONTWRITEBYTECODE': '1'}).returncode


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
