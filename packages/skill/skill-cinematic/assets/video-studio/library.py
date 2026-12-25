"""Scanned real things for photoreal scenes: plants, rocks, furniture, ground and wall materials, and real skies.

They come from Poly Haven (polyhaven.com), free of copyright (CC0), and are kept in one folder so nothing is fetched twice.
Find and fetch them with kit.py; ask the person before fetching. In a scene:

    library.sky('kloofendal_48d_partly_cloudy_puresky', turn=40)
    library.ground('forest_ground_04', size=60, relief=.06)
    library.dress(wall, 'brick_wall_10', size=2)
    pines = library.pieces('fir_tree_01');  cine.scatter('wood', pines, places)
"""
import errno, hashlib, http.client, json, math, os, re, shutil, sys, time, urllib.request, zipfile
import zlib
from concurrent.futures import ThreadPoolExecutor

try:
    import bpy
    from mathutils import Matrix, Vector
    import cine
except ImportError:  # Searching and fetching work without Blender.
    bpy = None

API = 'https://api.polyhaven.com'
AGENT = {'User-Agent': 'video-studio-kit/1.0'}
_here = os.path.dirname(os.path.abspath(__file__))
ROOT = os.environ.get('STUDIO_LIBRARY') or (os.path.join(os.path.dirname(_here), 'library') if os.path.basename(os.path.dirname(_here)) == 'skill-kits' else os.path.expanduser('~/.hackdevcode/skill-kits/library'))


def _bundle():
    """The folder with the people and scans that came with the app, or None. index.ts writes its place beside the kit. It is
    only read: an installed app may lie where nobody can write."""
    d = os.environ.get('STUDIO_BUNDLE')
    if not d:
        try:
            d = _read(os.path.join(_here, 'bundle.json'))['library']
        except (OSError, ValueError, KeyError, TypeError):
            return None
    return d if isinstance(d, str) and os.path.isdir(d) else None  # The app may have been removed or moved since.


def _read(file):
    with open(file, encoding='utf8') as f:
        return json.load(f)


def _write(file, value):
    """Write JSON so that another kit running at the same time never reads half of it."""
    part = f'{file}.{os.getpid()}.part'
    with open(part, 'w', encoding='utf8') as f:
        json.dump(value, f)
    os.replace(part, file)


BUNDLE = _bundle()
KINDS = ('hdris', 'textures', 'models')
# Blender's Human Base Meshes, free of copyright (CC0), from the Blender Foundation's own server.
PEOPLE = {'url': 'https://download.blender.org/demo/asset-bundles/human-base-meshes/human-base-meshes-bundle-v1.4.1.zip', 'size': 50643039,
          'sha256': '811f43accbb31a88266d932f8f5563b2d13586fca0ba2693aad1f5fe582b3515'}

# The ten people of people.meet(), made for this kit from MakeHuman's CC0 assets; free of copyright. Until size and sha256
# (printed by tools/bundle.py) are filled in, there is nothing to fetch, and `get cast` says so.
CAST = {'url': 'https://github.com/raghubirmahato/Hack-Dev-Code/releases/download/video-library-1/video-studio-cast.zip', 'size': 243598752,
        'sha256': '46d9e8f72c758d22dee634f75f27a92315e00f0e977a7b70fa0ac639873e51a2'}

# ---------------------------------------------------------------- finding and fetching

BROKEN = (OSError, http.client.HTTPException)  # How a connection fails.
_offline = []


def _json(path):
    """Ask Poly Haven. Once it could not be reached, further questions fail at once."""
    for attempt in range(4):
        if _offline:
            break
        try:
            with urllib.request.urlopen(urllib.request.Request(API + path, headers=AGENT), timeout=45) as r:
                return json.load(r)
        except BROKEN as error:
            if getattr(error, 'code', 500) == 404:
                raise ValueError(f'Poly Haven does not know {path}') from error
            if attempt == 3:
                _offline.append(error)
            else:
                time.sleep(2 ** attempt)
    raise ConnectionError(f'polyhaven.com cannot be reached ({_offline[0]}); "python kit.py have" lists what works without it')


def _index():
    for root in (ROOT, BUNDLE):
        try:
            return _read(os.path.join(root, 'index.json'))
        except (OSError, ValueError, TypeError):
            pass  # Not there, damaged, or no bundle: the next one, or a new one.
    out = {}
    for t in KINDS:
        for k, v in _json('/assets?t=' + t).items():
            out[k] = {'kind': t[:-1], 'name': v['name'], 'words': ' '.join([*v.get('categories', []), *v.get('tags', [])]).lower(), 'size': [round(x / 1000, 2) for x in v.get('dimensions') or []], 'used': v.get('download_count', 0)}
    os.makedirs(ROOT, exist_ok=True)
    _write(os.path.join(ROOT, 'index.json'), out)
    return out


def here(name, res=None):
    """The folder of an asset that is on this computer, whole and in this size (None: any), or None."""
    for root in (ROOT, BUNDLE):
        if root and re.fullmatch(r'[A-Za-z0-9_-]+', name):
            d = os.path.join(root, name)
            try:
                if _read(os.path.join(d, 'asset.json'))['res'] == res or res is None:
                    return d
            except (OSError, ValueError, KeyError, TypeError):
                pass  # Not in this library, or not finished.
    return None


def find(words, kind=None, most=20):
    """Assets whose name or tags hold every word, the most used first: [(id, facts), ...]."""
    hits = [(k, v) for k, v in _index().items() if (not kind or v['kind'] == kind) and all(w.lower() in f"{k} {v['name'].lower()} {v['words']}" for w in words)]
    return sorted(hits, key=lambda q: -q[1]['used'])[:most]


def files(name, res=None):
    """What fetching an asset would load: [(path under its folder, address, bytes, checksum), ...]."""
    if not re.fullmatch(r'[A-Za-z0-9_-]+', name):
        raise ValueError(f'"{name}" is not an asset id')
    info = _index().get(name)
    if info is None:
        near = ', '.join(k for k, _ in find(re.split('[_ ]', name)[:1], most=6))
        raise ValueError(f'the library has no "{name}"' + (f'; close: {near}' if near else ''))
    f = _json('/files/' + name)
    if info['kind'] == 'hdri':
        sizes = f['hdri']
        r = _res(sizes, res or '4k')
        return [(f'{name}.hdr', sizes[r]['hdr'])], r
    if info['kind'] == 'model':
        r = _res(f['blend'], res or '1k')
        main = f['blend'][r]['blend']
        return [(f'{name}.blend', main), *main.get('include', {}).items()], r
    out, r = [], None
    for m, sizes in f.items():
        part = {'diffuse': 'color', 'rough': 'rough', 'nor_gl': 'normal', 'displacement': 'height', 'ao': 'ao', 'metal': 'metal'}.get(m.lower()) or ('color' if m.lower().startswith('col') else None)
        if part and isinstance(sizes, dict) and any('jpg' in v for v in sizes.values() if isinstance(v, dict)):
            r = _res(sizes, res or '2k')
            if part not in {p.split('.')[0] for p, _ in out}:
                out.append((f'{part}.jpg', sizes[r]['jpg']))
    return out, r


def _res(sizes, wanted):
    if wanted in sizes:
        return wanted
    have = sorted(sizes, key=lambda k: int(k[:-1]) if k[:-1].isdigit() else 99)
    return next((k for k in have if k[:-1].isdigit() and int(k[:-1]) >= int(wanted[:-1])), have[-1])


def _load_file(url, part, size):
    """Load a file, going on where a broken connection stopped, also in a later run."""
    idle, error = 0, None
    while True:
        have = os.path.getsize(part) if os.path.exists(part) else 0
        if have >= size:
            return
        if idle == 8:
            raise ConnectionError(f'the connection broke at {have / 1e6:.0f} of {size / 1e6:.0f} MB ({error or "no more data"}); what is here is kept, and the next try goes on from there')
        if idle:
            time.sleep(min(20, 2 ** idle))
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={**AGENT, 'Range': f'bytes={have}-'}), timeout=45) as src, open(part, 'ab' if src.status == 206 else 'wb') as out:
                shutil.copyfileobj(src, out, 1 << 18)
        except BROKEN as problem:
            if getattr(problem, 'code', 500) in (403, 404, 410) or getattr(problem, 'errno', None) in (errno.ENOSPC, errno.EACCES, errno.EROFS):
                raise  # Trying again would not help.
            error = problem
        idle = 0 if os.path.exists(part) and os.path.getsize(part) > have else idle + 1


def _checked(part, digest, wanted, what):
    """Compare a loaded file with its published checksum; a damaged one is removed, so the next try starts anew."""
    with open(part, 'rb') as f:
        for block in iter(lambda: f.read(1 << 20), b''):
            digest.update(block)
    if digest.hexdigest() != wanted:
        os.remove(part)
        raise ValueError(f'{what} arrived damaged; try again')


def fetch(name, res=None):
    """Load one asset into the library. Files that are there and whole are kept. Returns (folder, new bytes)."""
    folder = os.path.join(ROOT, name)
    todo, r = files(name, res)
    new = 0
    for path, f in todo:
        target = os.path.normpath(os.path.join(folder, path))
        if not target.startswith(os.path.normpath(folder) + os.sep) or not f['url'].startswith('https://dl.polyhaven.org/'):
            raise ValueError(f'{name}: the file list names a place outside the library')
        if os.path.exists(target) and os.path.getsize(target) == f['size']:
            continue
        os.makedirs(os.path.dirname(target), exist_ok=True)
        part = f"{target}.{f['md5'][:8]}.part"  # Another size of the same picture must not go on from this one.
        _load_file(f['url'], part, f['size'])
        _checked(part, hashlib.md5(), f['md5'], path)
        os.replace(part, target)
        new += f['size']
    _write(os.path.join(folder, 'asset.json'), {'res': r, 'kind': _index()[name]['kind']})
    return folder, new


def fetch_people():
    """The sculpted bodies people.py dresses."""
    folder = os.path.join(ROOT, 'human-base-meshes')
    target = os.path.join(folder, 'human_base_meshes_bundle.blend')
    if os.path.exists(target):
        return folder, 0
    os.makedirs(folder, exist_ok=True)
    part = os.path.join(folder, 'bundle.zip.part')
    _load_file(PEOPLE['url'], part, PEOPLE['size'])
    _checked(part, hashlib.sha256(), PEOPLE['sha256'], 'the file with the bodies')
    with zipfile.ZipFile(part) as z:
        name = next(n for n in z.namelist() if n.endswith('/human_base_meshes_bundle.blend'))
        with z.open(name) as src, open(target + '.part', 'wb') as out:
            shutil.copyfileobj(src, out)
    os.replace(target + '.part', target)
    os.remove(part)
    return folder, PEOPLE['size']


def _cast(root):
    """The names of the people in a library."""
    d = os.path.join(root, 'cast') if root else ''
    return sorted(f[:-6] for f in os.listdir(d) if re.fullmatch(r'[a-z]+\.blend', f)) if os.path.isdir(d) else []


def fetch_cast():
    """The people people.meet() brings into a scene."""
    for root in (ROOT, BUNDLE):
        if 'ana' in _cast(root):
            return os.path.join(root, 'cast'), 0
    if not CAST['size'] or not CAST['sha256']:
        raise ValueError('the people cannot be fetched yet, this version names no download for them. They come with the desktop app; without them, build scenes with the simpler world.person()')
    folder = os.path.join(ROOT, 'cast')
    new = folder + '.part'  # The folder appears only with everybody in it.
    os.makedirs(new, exist_ok=True)
    part = os.path.join(ROOT, 'cast.zip.part')
    _load_file(CAST['url'], part, CAST['size'])
    _checked(part, hashlib.sha256(), CAST['sha256'], 'the file with the people')
    with zipfile.ZipFile(part) as z:
        for n in z.namelist():
            if re.fullmatch(r'[a-z]+\.blend', n):
                with z.open(n) as src, open(os.path.join(new, n), 'wb') as out:
                    shutil.copyfileobj(src, out)
    if os.path.isdir(folder):
        for n in os.listdir(new):
            os.replace(os.path.join(new, n), os.path.join(folder, n))
        os.rmdir(new)
    else:
        os.rename(new, folder)
    os.remove(part)
    return folder, CAST['size']


def _image3d():
    import figure
    return figure


def fetch_image3d():
    """The two AI models that `kit.py sculpt` works with, at the versions it was tested with."""
    figure, new = _image3d(), 0
    folder = figure.folder() or os.path.join(ROOT, 'image3d')
    for name, (repo, version, files_) in figure.FILES.items():
        for path, (size, sha) in files_.items():
            target = os.path.join(folder, name, path)
            if os.path.exists(target) and os.path.getsize(target) == size:
                continue
            os.makedirs(os.path.dirname(target), exist_ok=True)
            _load_file(f'https://huggingface.co/{repo}/resolve/{version}/{path}', target + '.part', size)
            _checked(target + '.part', hashlib.sha256(), sha, path)
            os.replace(target + '.part', target)
            new += size
    return folder, new


def _painter():
    import painter
    return painter


def _painter_packages(where):
    import subprocess
    p = _painter()
    packages = os.path.join(where, 'python')
    if not os.path.isdir(packages) and not os.environ.get('STUDIO_PAINTER_PYTHON'):
        import kit
        py = kit.torch_python(kit.FILMS)
        if not py:
            raise OSError('the models are here, but they need a Python with PyTorch, transformers and accelerate: set STUDIO_TORCH to one')
        subprocess.run([py, '-m', 'pip', 'install', '--quiet', '--no-deps', '--target', packages, *p.NEEDS], check=True)


def fetch_sounds():
    """What `kit.py hear` and `score` need; it lives beside the painter and shares its two small packages."""
    import recordist as r
    where, new = _painter().folder() or os.path.join(ROOT, 'painter'), 0
    for path, (repo, inside, size, sha) in r.FILES.items():
        target = os.path.join(where, 'sound', path)
        if os.path.exists(target) and os.path.getsize(target) == size:
            continue
        os.makedirs(os.path.dirname(target), exist_ok=True)
        _load_file(f'https://huggingface.co/{r.REPOS[repo][0]}/resolve/{r.REPOS[repo][1]}/{inside}', target + '.part', size)
        _checked(target + '.part', hashlib.sha256(), sha, path)
        os.replace(target + '.part', target)
        new += size
    _painter_packages(where)
    return os.path.join(where, 'sound'), new


def _recordist():
    import recordist
    return recordist


def fetch_painter():
    """The painter and the mover of `kit.py paint` and `animate`, at the versions they were tested with, and two small Python packages."""
    p, new = _painter(), 0
    where = p.folder() or os.path.join(ROOT, 'painter')
    for path, (repo, size, sha) in p.FILES.items():
        target = os.path.join(where, path)
        if os.path.exists(target) and os.path.getsize(target) == size:
            continue
        os.makedirs(os.path.dirname(target), exist_ok=True)
        name, version = p.REPOS[repo]
        inside = p.INSIDE.get(path) or (path.rsplit('/', 1)[1] if path.endswith('.gguf') or path.startswith('fast/') else path.split('/', 1)[1])
        _load_file(f'https://huggingface.co/{name}/resolve/{version}/{inside}', target + '.part', size)
        _checked(target + '.part', hashlib.sha256(), sha, path)
        os.replace(target + '.part', target)
        new += size
    _painter_packages(where)
    return where, new


IMAGE3D = {'size': 8124215284}   # TripoSG by VAST-AI and BiRefNet_lite by Peng Zheng, both under the MIT licence.
PAINTER = {'size': 18399398654}   # FLUX.2-klein-4B by Black Forest Labs and Wan2.2-TI2V-5B by Wan-AI, both under the Apache 2.0 licence.
SOUNDS = {'size': 12200522838}   # MOSS-SoundEffect v2.0 by OpenMOSS (Apache 2.0) and ACE-Step 1.5 XL turbo by ACE Studio (MIT).
EXTRA = {'sounds': (SOUNDS, fetch_sounds, 'huggingface.co (MOSS-SoundEffect v2.0, Apache 2.0 licence, and ACE-Step 1.5 XL turbo, MIT licence)'), 'painter': (PAINTER, fetch_painter, 'huggingface.co (FLUX.2-klein-4B, Wan2.2-TI2V-5B and Qwen3-VL-4B, Apache 2.0 licence)'), 'image3d': (IMAGE3D, fetch_image3d, 'huggingface.co (TripoSG and BiRefNet_lite, MIT licence)'), 'people': (PEOPLE, fetch_people, 'blender.org'), 'cast': (CAST, fetch_cast, 'github.com/raghubirmahato/Hack-Dev-Code')}


def _have():
    """What scenes can use at once, in few lines, by kind."""
    found, cast = {}, set()
    for root in (BUNDLE, ROOT):  # What was fetched wins over what came with the app.
        for n in sorted(os.listdir(root)) if root and os.path.isdir(root) else []:
            try:
                found[n] = {**_read(os.path.join(root, n, 'asset.json')), 'app': root == BUNDLE}
            except (OSError, ValueError):
                pass  # No asset, or one that is not finished.
        cast.update(_cast(root))
    for kind, title in (('hdri', 'skies'), ('texture', 'materials'), ('model', 'models')):
        names = [f"{n} ({v['res']})" if v.get('res') not in (None, {'hdri': '2k', 'texture': '2k', 'model': '1k'}[kind]) else n for n, v in sorted(found.items()) if v.get('kind') == kind]
        if names:
            print(f'{title}: ' + ', '.join(names))
    if cast:
        print('cast: ' + ', '.join(sorted(cast)))
    if os.path.exists(os.path.join(ROOT, 'human-base-meshes', 'human_base_meshes_bundle.blend')):
        print('people: the bodies of people.person()')
    came = sum(v['app'] for v in found.values())
    print(f'{len(found)} scans, {came} of them came with the app; more are kept in {ROOT}' if found or cast else f'nothing yet; "find" and "get" bring scans into {ROOT}')
    return 0


def command(what, words):
    """kit.py find / get / have."""
    if what == 'have':
        return _have()
    res = next((w for w in words if re.fullmatch(r'\d+k', w)), None)
    words = list(dict.fromkeys(w for w in words if w != res and w != '--yes'))
    if what == 'find':
        kind = words.pop(0) if words and words[0] in ('hdri', 'texture', 'model') else None
        hits = find(words, kind)

        def load(name):
            if here(name, res):
                return 'here'
            try:
                return f"{sum(f['size'] for _, f in files(name, res)[0]) / 1e6:.1f} MB"
            except (ValueError, *BROKEN):
                return '? MB'
        with ThreadPoolExecutor(5) as ex:
            loads = list(ex.map(load, [k for k, _ in hits]))
        for (k, v), b in zip(hits, loads):
            print(f"{v['kind']:8}{k:38}{b:>10}  {'x'.join(map(str, v['size'])) + ' m  ' if v['size'] else ''}{v['words'][:90]}")
        print('From Poly Haven, free to use (CC0).' if hits else 'nothing found; use fewer or other words')
        if '? MB' in loads:
            print('Poly Haven cannot be reached now; only what is marked "here" can be used.')
        return 0
    if not words:
        print('Name what to fetch; "find" lists the names.')
        return 2
    if 'cast' in words and not CAST['size'] and not any('ana' in _cast(r) for r in (ROOT, BUNDLE)):
        fetch_cast()  # Says why, before anybody is asked.
    ready = [w for w in words if (w == 'painter' and _painter().ready()) or (w == 'sounds' and _recordist().ready()) or (w == 'image3d' and all(_image3d().ready(k) for k in _image3d().FILES)) or here(w, res) or (w == 'cast' and any('ana' in _cast(r) for r in (ROOT, BUNDLE)))]
    for w in ready:
        print(f'{w}: already there')
    words = [w for w in words if w not in ready]
    if not words:
        return 0
    plans = [(w, files(w, res)) for w in words if w not in EXTRA]
    total = sum(f['size'] for _, (fs, _) in plans for _, f in fs) + sum(EXTRA[w][0]['size'] for w in words if w in EXTRA)
    sources = (['Poly Haven'] if plans else []) + [EXTRA[w][2] for w in words if w in EXTRA]
    print(f'{len(words)} assets, {total / 1e6:.0f} MB from {", ".join(sources)} into {ROOT}')
    if '--yes' not in sys.argv:
        print('Ask the person, then run this again with --yes.')
        return 0
    failed = []

    def one(w):
        try:
            b = (EXTRA[w][1]() if w in EXTRA else fetch(w, res))[1]
            print(f'{w}: ' + (f'{b / 1e6:.0f} MB' if b else 'already there'), flush=True)
        except (ValueError, zipfile.BadZipFile, *BROKEN) as error:
            failed.append(w)
            print(f'{w}: failed: {error}', flush=True)
    with ThreadPoolExecutor(6) as ex:
        list(ex.map(one, words))
    if failed:
        print('Run this again for: ' + ' '.join(failed))
        return 1
    return 0

# ---------------------------------------------------------------- using them in a scene

def _folder(name):
    d = here(name)
    if d is None:
        raise ValueError(f'"{name}" is not in the library yet: python kit.py get {name}')
    return d


def sky(name, strength=1.0, turn=0.0, tint=None):
    """Light the scene with a real sky or room, photographed all around. turn: degrees, to bring its sun where you want it."""
    img = bpy.data.images.load(os.path.join(_folder(name), name + '.hdr'), check_existing=True)
    w = bpy.data.worlds.new(name)
    bpy.context.scene.world = w
    t = cine.Nodes(cine.nodes_of(w))
    t.n.clear()
    v = t.add('ShaderNodeMapping', {'Vector': t.add('ShaderNodeTexCoord').outputs['Generated'], 'Rotation': (0, 0, math.radians(turn))}).outputs[0]
    col = t.add('ShaderNodeTexEnvironment', {'Vector': v}, image=img).outputs[0]
    if tint:
        col = t.mix(1.0, col, tint, 'MULTIPLY')
    t.l.new(t.add('ShaderNodeBackground', {'Color': col, 'Strength': strength}).outputs[0], t.add('ShaderNodeOutputWorld').inputs[0])
    return w


def _mean(img):
    """The average brightness of a picture, in linear light."""
    if 'mean' not in img:
        import numpy as np
        px = np.empty(len(img.pixels), np.float32)
        img.pixels.foreach_get(px)
        img['mean'] = float((px.reshape(-1, 4)[::37, :3] @ np.array([.2126, .7152, .0722])).mean())
    return max(.02, img['mean'])


def material(name, size=2.0, relief=0.0, tint=None, shine=0.0, wet=0.0, vary=True, bumps=1.0, dye=None):
    """A scanned surface, `size` metres to one tile. relief: real height in metres, for objects with fine geometry (see ground()).
    wet: 0-1, darker and with puddles in the low places. dye: a new colour that keeps the pattern, for cloth.
    It reads the UV map, which dress() and ground() make."""
    d = _folder(name)
    m, t, p, out = cine.material(name)
    uv = t.add('ShaderNodeUVMap').outputs[0]

    def picture(file, vec, data=True):
        img = bpy.data.images.load(os.path.join(d, file + '.jpg'), check_existing=True)
        if data:
            img.colorspace_settings.name = 'Non-Color'
        return t.add('ShaderNodeTexImage', {'Vector': vec}, image=img).outputs[0]
    one = t.add('ShaderNodeMapping', {'Vector': uv, 'Scale': (1 / size,) * 3}).outputs[0]
    two = t.add('ShaderNodeMapping', {'Vector': uv, 'Scale': (.83 / size,) * 3, 'Rotation': (0, 0, 1.94), 'Location': (.37, .61, 0)}).outputs[0]
    # Two turned copies change places along soft, torn borders, so no tile is seen to repeat.
    patch = t.ramp(t.noise(uv, .9 / size, 5, .6), [(.46, 0.0), (.54, 1.0)]) if vary else None

    def layer(file, data=True):
        a = picture(file, one, data)
        return a if patch is None or file == 'normal' else t.mix(patch, a, picture(file, two, data))
    has = lambda f: os.path.exists(os.path.join(d, f + '.jpg'))
    col = layer('color', False)
    if dye:
        grey = t.add('ShaderNodeRGBToBW', {0: col}).outputs[0]
        k = t.math('DIVIDE', grey, _mean(bpy.data.images.load(os.path.join(d, 'color.jpg'), check_existing=True)))
        col = t.add('ShaderNodeVectorMath', {0: cine.rgb(dye)[:3], 'Scale': t.math('POWER', k, .8)}, operation='SCALE').outputs[0]
    if has('ao'):
        col = t.mix(.55, col, layer('ao'), 'MULTIPLY')
    big = t.ramp(t.noise(uv, .23 / size, 4), [(.3, .82), (.7, 1.1)])
    col = t.mix(1.0, col, big, 'MULTIPLY') if vary else col
    if tint:
        col = t.mix(1.0, col, tint, 'MULTIPLY')
    rough = t.math('SUBTRACT', layer('rough'), shine, True) if has('rough') else None
    high = layer('height') if has('height') else None
    if wet:
        low = t.math('SUBTRACT', 1.0, high) if high is not None else t.noise(uv, 1.2 / size, 5)
        pool = t.ramp(t.math('ADD', t.math('MULTIPLY', low, .35), t.math('MULTIPLY', t.noise(uv, .35 / size, 5, .55), .75)), [(.62 - wet * .28, 0.0), (.68 - wet * .24, 1.0)])
        col = t.mix(t.math('ADD', wet * .45, t.math('MULTIPLY', pool, .25)), col, '#050505')
        rough = t.math('MULTIPLY', t.math('SUBTRACT', 1.0, t.math('MULTIPLY', pool, .97)), t.math('SUBTRACT', rough if rough is not None else .7, wet * .25, True))
    t.l.new(col, p.inputs['Base Color'])
    if rough is not None:
        t.l.new(rough, p.inputs['Roughness'])
    if has('metal'):
        t.l.new(layer('metal'), p.inputs['Metallic'])
    if has('normal'):
        nm = t.add('ShaderNodeNormalMap', {'Color': layer('normal'), 'Strength': bumps * (1 - .5 * wet)})
        if patch is not None and high is not None:  # Where the turned copy shows, its own height gives the bumps.
            t.l.new(t.bump(high, .35, size * .02, nm.outputs[0]), p.inputs['Normal'])
        else:
            t.l.new(nm.outputs[0], p.inputs['Normal'])
    if relief and high is not None:
        disp = t.add('ShaderNodeDisplacement', {'Height': high, 'Midlevel': .5, 'Scale': relief})
        t.l.new(disp.outputs[0], out.inputs['Displacement'])
        for owner in (m, getattr(m, 'cycles', None)):
            if hasattr(owner, 'displacement_method'):
                owner.displacement_method = 'BOTH'
    return m


def unwrap(obj, spin=0.0):
    """A UV map in metres: every face is seen from the side it faces most, so scans keep their true size."""
    me = obj.data
    uv = me.uv_layers.get('metres') or me.uv_layers.new(name='metres')
    me.uv_layers.active = uv
    uv.active_render = True
    s = obj.matrix_world.to_scale()
    off = (zlib.crc32(obj.name.encode()) % 97) / 9.7   # The same in every run, so a resumed shot matches.
    for poly in me.polygons:
        n = poly.normal
        a = max(range(3), key=lambda k: abs(n[k]))
        for li in poly.loop_indices:
            c = me.vertices[me.loops[li].vertex_index].co
            c = (c.x * s.x, c.y * s.y, c.z * s.z)
            u, v = ((c[1], c[2]), (c[0], c[2]), (c[0], c[1]))[a]
            if spin:
                u, v = u * math.cos(spin) - v * math.sin(spin), u * math.sin(spin) + v * math.cos(spin)
            uv.data[li].uv = (u + off, v + off)
    return obj


def has(name):
    """Whether an asset is here, for scenes that should also work without it."""
    return here(name) is not None


def dress(obj, name, size=2.0, spin=0.0, vary=False, **how):
    """Cover an object, or everything in a group, with a scanned surface in its true size. how: see material()."""
    mat = name if not isinstance(name, str) else bpy.data.materials.get(name) or material(name, size, vary=vary, **how)
    for o in [obj, *obj.children_recursive]:
        if o.type == 'MESH':
            unwrap(o, spin)
            o.data.materials.clear()
            o.data.materials.append(mat)
    return obj


def ground(name, size=60.0, relief=0.05, tile=2.5, at=None, near=14.0, centre=(0, 0), **how):
    """Scanned earth with real relief. at(x, y): heights, such as terrain() gives. The middle `near` metres get geometry fine
    enough for every stone and twig; put the camera there, with centre on the ground before it."""
    mat = material(name, tile, relief, **how)
    made = []
    for part, n, half in (('near', 700, near / 2), ('far', 260, size / 2)):
        v, f, u = [], [], []
        for j in range(n + 1):
            for i in range(n + 1):
                x, y = centre[0] + (i / n * 2 - 1) * half, centre[1] + (j / n * 2 - 1) * half
                v.append((x, y, at(x, y) if at else 0.0))
        inside = lambda q: part == 'far' and abs(q[0] - centre[0]) < near / 2 - 2 * half / n and abs(q[1] - centre[1]) < near / 2 - 2 * half / n
        for j in range(n):
            for i in range(n):
                k = j * (n + 1) + i
                if not all(inside(v[c]) for c in (k, k + 1, k + n + 2, k + n + 1)):
                    f.append((k, k + 1, k + n + 2, k + n + 1))
        o = cine.mesh_object(f'ground {part}', v, f, mat, smooth=True)
        uv = o.data.uv_layers.new(name='metres')
        uv.data.foreach_set('uv', [c for l in o.data.loops for c in v[l.vertex_index][:2]])
        made.append(o)
    return made


def _load(name, far=False):
    """The objects of a model file, one copy of the data for the whole scene."""
    path = os.path.join(_folder(name), name + '.blend')
    with bpy.data.libraries.load(path, link=False) as (src, dst):
        dst.objects = list(src.objects)
    # Files also hold simpler copies for a distance, the parts plants are grown from, and handles for animators.
    part = re.compile(r'needle|twig|trunk|branch|geonode|geometry_nodes|_leaf|_leaves|_stem|_petal', re.I)
    level = lambda o: int((re.search(r'_lod(\d)', o.name, re.I) or [0, 0])[1])
    found = [o for o in dst.objects if o is not None and o.type in ('MESH', 'CURVE', 'EMPTY', 'ARMATURE', 'LATTICE') and not re.match(r'wdg_|hlp_', o.name)]
    keep = 1 if far and any(level(o) == 1 for o in found) else 0
    objs = [o for o in found if level(o) == keep]
    whole = [o for o in objs if not part.search(o.name.replace(name, ''))]
    # The leaves of a potted plant stand in its pot; the leaves a plant is grown from lie beside it.
    spot = lambda o: o.matrix_world.translation
    body = [o for o in whole if o.type == 'MESH']
    grown = [o for o in objs if o.type == 'MESH' and o not in whole and re.search(r'_leaf|_leaves|_stem|_petal|trunk|branch', o.name, re.I) and not re.search(r'geonode|geometry_nodes|needle|twig', o.name, re.I)]
    whole += [o for o in grown if any((spot(o) - spot(b)).to_2d().length < .02 and max(o.dimensions) > .5 * max(b.dimensions[:2]) for b in body)]
    objs = whole if any(o.type == 'MESH' for o in whole) else objs
    for img in bpy.data.images:
        if img.filepath and img.library is None and not os.path.exists(bpy.path.abspath(img.filepath)):
            local = os.path.join(_folder(name), 'textures', os.path.basename(img.filepath.replace('\\', '/')))
            if os.path.exists(local):
                img.filepath = local
    return objs


def pieces(name, only=None, least=0.0, far=False):
    """Every separate plant, rock or part of a scanned model as a collection for cine.scatter(), each standing at the origin.
    only: part of a name, to choose some; least: leave out pieces lower than this many metres.
    far: the light version for things more than about 25 m away; it saves much graphics memory."""
    objs = _load(name, far)
    coll = bpy.data.collections.new(f'{name} pieces')
    tops = [o for o in objs if o.type == 'MESH' and (o.parent is None or o.parent.type == 'EMPTY')]
    for o in tops:
        if only and only not in o.name:
            continue
        coll.objects.link(o)
        o.parent = None
    vl = bpy.context.view_layer
    bpy.context.scene.collection.children.link(coll)
    vl.update()
    for o in list(coll.objects):
        corners = [o.matrix_world @ Vector(c) for c in o.bound_box]
        lo, hi = [min(c[i] for c in corners) for i in range(3)], [max(c[i] for c in corners) for i in range(3)]
        if hi[2] - lo[2] < least:
            coll.objects.unlink(o)
            continue
        m = o.matrix_world.copy()
        m.translation = (0, 0, 0)
        o.data = o.data.copy() if o.data.users > 1 else o.data
        o.data.transform(m)
        o.matrix_world = Matrix()
        o['height'] = hi[2] - lo[2]
    bpy.context.scene.collection.children.unlink(coll)
    if not coll.objects:
        raise ValueError(f'{name} has no such pieces; it has: ' + ', '.join(o.name for o in tops))
    return coll


def model(name, loc=(0, 0, 0), turn=0.0, scale=1.0, height=None):
    """Place one scanned model as it was built, standing on the ground at loc. Returns its group."""
    objs = _load(name)
    root = cine.empty(name)
    for o in objs:
        cine.link(o)
    for o in objs:
        if o.parent is None:
            o.parent = root
    bpy.context.view_layer.update()
    pts = [o.matrix_world @ Vector(c) for o in objs if o.type == 'MESH' for c in o.bound_box]
    lo, hi = [min(q[i] for q in pts) for i in range(3)], [max(q[i] for q in pts) for i in range(3)]
    k = height / (hi[2] - lo[2]) if height else scale
    root.matrix_world = Matrix.Translation(loc) @ Matrix.Rotation(math.radians(turn), 4, 'Z') @ Matrix.Scale(k, 4) @ Matrix.Translation((-(lo[0] + hi[0]) / 2, -(lo[1] + hi[1]) / 2, -lo[2]))
    return root
