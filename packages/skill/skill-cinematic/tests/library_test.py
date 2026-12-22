"""Tests of the kit's library and of tools/bundle.py, without Blender, numpy or a network. skill-cinematic.spec.ts runs them."""
import ast, contextlib, hashlib, importlib.util, io, json, os, shutil, sys, tempfile, tokenize, types, unittest, urllib.error, zipfile
from unittest import mock

sys.dont_write_bytecode = True
PACKAGE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
KIT = os.path.join(PACKAGE, 'assets', 'video-studio')


def load(file):
    spec = importlib.util.spec_from_file_location('under_test', file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def write(file, content):
    os.makedirs(os.path.dirname(file), exist_ok=True)
    with open(file, 'wb') as f:
        f.write(content if isinstance(content, bytes) else json.dumps(content).encode())


class Answer(io.BytesIO):
    status = 200


class Net:
    """Stands in for the internet: address -> bytes. It honours ranges and can break off every answer after `cut` bytes."""
    def __init__(self, pages, cut=None):
        self.pages, self.cut, self.asked = pages, cut, []

    def urlopen(self, request, timeout=None):
        start = request.get_header('Range')
        self.asked.append((request.full_url, start))
        if request.full_url not in self.pages:
            raise urllib.error.URLError('no network')
        body = self.pages[request.full_url]
        if start:
            body = body[int(start[6:-1]):]
        answer = Answer(body[:self.cut] if self.cut else body)
        answer.status = 206 if start else 200
        return answer


class LibraryTest(unittest.TestCase):
    def setUp(self):
        self.home = tempfile.mkdtemp(prefix='studio library ')
        self.addCleanup(shutil.rmtree, self.home, True)
        self.kit = os.path.join(self.home, 'skill-kits', 'video-studio')
        self.root = os.path.join(self.home, 'skill-kits', 'library')
        self.app = os.path.join(self.home, 'Hack Dev Code', 'resources', 'video-library')
        os.makedirs(self.kit)
        shutil.copy2(os.path.join(KIT, 'library.py'), self.kit)
        for name in ('STUDIO_LIBRARY', 'STUDIO_BUNDLE'):
            old = os.environ.pop(name, None)
            if old is not None:
                self.addCleanup(os.environ.__setitem__, name, old)
        index = {n: {'kind': k, 'name': n, 'words': 'plant', 'size': [], 'used': u} for n, k, u in (('fern_02', 'model', 3), ('fern_03', 'model', 2), ('dusk', 'hdri', 1))}
        write(os.path.join(self.app, 'index.json'), index)
        write(os.path.join(self.app, 'fern_02', 'asset.json'), {'res': '1k', 'kind': 'model'})
        write(os.path.join(self.app, 'cast', 'ana.blend'), b'ana')

    def library(self, pages=None, cut=None, note=None):
        write(os.path.join(self.kit, 'bundle.json'), {'library': self.app} if note is None else note)
        module = load(os.path.join(self.kit, 'library.py'))
        self.net = Net(pages or {}, cut)
        real, module.urllib.request.urlopen = module.urllib.request.urlopen, self.net.urlopen
        self.addCleanup(setattr, module.urllib.request, 'urlopen', real)
        nap, module.time.sleep = module.time.sleep, lambda seconds: None
        self.addCleanup(setattr, module.time, 'sleep', nap)
        return module

    def run_command(self, module, what, *words):
        out, before = io.StringIO(), sys.argv
        sys.argv = ['kit.py', what, *words]
        try:
            with contextlib.redirect_stdout(out):
                code = module.command(what, list(words))
        finally:
            sys.argv = before
        return code, out.getvalue()

    def dusk(self, body, **change):
        """The answers of Poly Haven for one sky."""
        file = {'url': 'https://dl.polyhaven.org/dusk.hdr', 'size': len(body), 'md5': hashlib.md5(body).hexdigest(), **change}
        return {'https://api.polyhaven.com/files/dusk': json.dumps({'hdri': {'2k': {'hdr': file}}}).encode(), 'https://dl.polyhaven.org/dusk.hdr': body}

    def test_the_bundle_is_found_beside_the_app_and_ignored_once_it_is_gone(self):
        self.assertEqual(self.library().BUNDLE, self.app)
        self.assertEqual(self.library().ROOT, self.root)
        for note in ({}, [], {'library': 7}, {'library': os.path.join(self.home, 'removed')}, b'{"libr'):
            self.assertIsNone(self.library(note=note).BUNDLE, note)
        os.remove(os.path.join(self.kit, 'bundle.json'))
        self.assertIsNone(load(os.path.join(self.kit, 'library.py')).BUNDLE)
        os.environ['STUDIO_BUNDLE'] = self.app
        self.addCleanup(os.environ.pop, 'STUDIO_BUNDLE', None)
        self.assertEqual(load(os.path.join(self.kit, 'library.py')).BUNDLE, self.app)

    def test_what_came_with_the_app_works_offline_and_is_never_written_to(self):
        lib = self.library()
        before = sorted(os.path.join(d, f) for d, _, fs in os.walk(self.app) for f in fs)
        self.assertTrue(lib.has('fern_02'))
        self.assertFalse(lib.has('fern_03'))
        self.assertEqual(lib._folder('fern_02'), os.path.join(self.app, 'fern_02'))
        self.assertEqual(self.run_command(lib, 'get', 'fern_02', 'cast', '--yes'), (0, 'fern_02: already there\ncast: already there\n'))
        self.assertEqual(self.net.asked, [])
        code, out = self.run_command(lib, 'find', 'fern')
        self.assertEqual(code, 0)
        self.assertRegex(out, r'fern_02 +here')
        self.assertRegex(out, r'fern_03 +\? MB')
        self.assertIn('cannot be reached', out)
        with self.assertRaisesRegex(OSError, 'cannot be reached'):
            self.run_command(lib, 'get', 'fern_03', '--yes')
        self.assertEqual(before, sorted(os.path.join(d, f) for d, _, fs in os.walk(self.app) for f in fs))

    def test_have_lists_both_libraries_by_kind(self):
        write(os.path.join(self.root, 'dusk', 'asset.json'), {'res': '4k', 'kind': 'hdri'})
        write(os.path.join(self.root, 'fern_03', 'fern_03.blend.part'), b'half')
        code, out = self.run_command(self.library(), 'have')
        self.assertEqual((code, out.splitlines()), (0, ['skies: dusk (4k)', 'models: fern_02', 'cast: ana', f'2 scans, 1 of them came with the app; more are kept in {self.root}']))
        shutil.rmtree(self.root)
        code, out = self.run_command(self.library(note={}), 'have')
        self.assertEqual((code, out), (0, f'nothing yet; "find" and "get" bring scans into {self.root}\n'))

    def test_get_asks_first_then_fetches_and_the_fetched_copy_wins(self):
        body = bytes(range(256)) * 40
        lib = self.library(self.dusk(body))
        code, out = self.run_command(lib, 'get', 'dusk')
        self.assertEqual(code, 0)
        self.assertIn('Ask the person', out)
        self.assertFalse(os.path.exists(self.root))
        self.assertEqual(self.run_command(lib, 'get', 'dusk', 'dusk', '--yes')[0], 0)
        with open(os.path.join(self.root, 'dusk', 'dusk.hdr'), 'rb') as f:
            self.assertEqual(f.read(), body)
        write(os.path.join(self.app, 'dusk', 'asset.json'), {'res': '4k', 'kind': 'hdri'})
        self.assertEqual(lib._folder('dusk'), os.path.join(self.root, 'dusk'))
        self.assertEqual(lib.here('dusk', '4k'), os.path.join(self.app, 'dusk'))
        self.assertIsNone(lib.here('dusk', '8k'))

    def test_a_broken_download_goes_on_where_it_stopped(self):
        body = os.urandom(5000)
        lib = self.library(self.dusk(body), cut=2000)
        lib.fetch('dusk')
        self.assertEqual([r for u, r in self.net.asked if u.endswith('.hdr')], ['bytes=0-', 'bytes=2000-', 'bytes=4000-'])
        with open(os.path.join(self.root, 'dusk', 'dusk.hdr'), 'rb') as f:
            self.assertEqual(f.read(), body)
        self.assertEqual(sorted(os.listdir(os.path.join(self.root, 'dusk'))), ['asset.json', 'dusk.hdr'])

    def test_a_download_that_ends_early_keeps_its_part_and_a_damaged_one_does_not(self):
        body = os.urandom(3000)
        lib = self.library(self.dusk(body, size=9000))
        code, out = self.run_command(lib, 'get', 'dusk', '--yes')
        self.assertEqual(code, 1)
        self.assertIn('goes on from there', out)
        self.assertEqual([os.path.getsize(os.path.join(self.root, 'dusk', f)) for f in os.listdir(os.path.join(self.root, 'dusk'))], [3000])
        self.assertFalse(lib.has('dusk'))
        lib = self.library(self.dusk(body, md5='0' * 32))
        code, out = self.run_command(lib, 'get', 'dusk', '--yes')
        self.assertEqual(code, 1)
        self.assertIn('arrived damaged', out)
        self.assertFalse(lib.has('dusk'))
        self.assertEqual([f for f in os.listdir(os.path.join(self.root, 'dusk')) if '00000000' in f], [])

    def test_nothing_leaves_the_library_or_comes_from_elsewhere(self):
        lib = self.library()
        for name in ('../cast', 'a/b', 'C:x', '..', ''):
            self.assertIsNone(lib.here(name))
            with self.assertRaisesRegex(ValueError, 'not an asset id'):
                lib.files(name)
        good = {'url': 'https://dl.polyhaven.org/x', 'size': 1, 'md5': ''}
        for path, file in (('../../x.py', good), ('textures/../../x', good), (os.path.abspath(self.kit), good), ('x.jpg', {**good, 'url': 'https://example.com/x'}), ('x.jpg', {**good, 'url': 'file:///x'})):
            lib.files = lambda name, res=None: ([(path, file)], '1k')
            with self.assertRaisesRegex(ValueError, 'outside the library'):
                lib.fetch('fern_03')
        self.assertEqual(self.net.asked, [])

    def test_the_cast_is_fetched_whole_or_says_why_not(self):
        shutil.rmtree(os.path.join(self.app, 'cast'))
        lib = self.library()
        lib.CAST.update(size=0, sha256='')
        with self.assertRaisesRegex(ValueError, 'cannot be fetched yet'):
            self.run_command(lib, 'get', 'cast')
        packed = io.BytesIO()
        with zipfile.ZipFile(packed, 'w') as z:
            for name in ('ana.blend', 'leo.blend', 'LICENSE.txt', '../evil.blend'):
                z.writestr(name, name)
        body = packed.getvalue()
        lib = self.library({lib.CAST['url']: body})
        lib.CAST.update(size=len(body), sha256=hashlib.sha256(body).hexdigest())
        self.assertEqual(self.run_command(lib, 'get', 'cast', '--yes')[0], 0)
        self.assertEqual(sorted(os.listdir(self.root)), ['cast'])
        self.assertEqual(sorted(os.listdir(os.path.join(self.root, 'cast'))), ['ana.blend', 'leo.blend'])


class BundleTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix='studio assets ')
        self.addCleanup(shutil.rmtree, self.root, True)
        self.tool = load(os.path.join(PACKAGE, 'tools', 'bundle.py'))
        for p in self.tool.PEOPLE:
            write(os.path.join(self.root, 'cast', p + '.blend'), p.encode())
            write(os.path.join(self.root, 'cast', p + '.blend1'), b'backup')
        for n in self.tool.names():
            write(os.path.join(self.root, 'polyhaven', n, 'asset.json'), {'res': '1k', 'kind': 'model'})
        write(os.path.join(self.root, 'polyhaven', self.tool.names()[0], 'x.jpg.part'), b'half')
        write(os.path.join(self.root, 'polyhaven', 'index.json'), {n: {} for n in self.tool.names()})

    def test_it_gathers_a_complete_bundle_and_the_release_zip(self):
        out, size = self.tool.gather(self.root)
        held = sorted(f for _, _, fs in os.walk(out) for f in fs)
        self.assertEqual(len(held), len(self.tool.PEOPLE) + len(self.tool.names()) + 2)
        self.assertGreater(size, 0)
        with open(os.path.join(out, 'LICENSE.txt'), encoding='utf8') as f:
            self.assertIn('CC0', f.read())
        bytes_, digest = self.tool.release(self.root, os.path.join(self.root, 'release'))
        with open(os.path.join(self.root, 'release', 'video-studio-cast.zip'), 'rb') as f:
            body = f.read()
        self.assertEqual((bytes_, digest), (len(body), hashlib.sha256(body).hexdigest()))

    def test_it_keeps_the_earlier_bundle_when_something_is_missing_or_too_large(self):
        out, _ = self.tool.gather(self.root)
        with self.assertRaisesRegex(SystemExit, 'more than'):
            self.tool.gather(self.root, limit=10)
        os.remove(os.path.join(self.root, 'cast', 'mei.blend'))
        with self.assertRaisesRegex(SystemExit, 'cast/mei.blend'):
            self.tool.gather(self.root)
        self.assertTrue(os.path.exists(os.path.join(out, 'cast', 'mei.blend')))

    def test_no_scan_is_listed_twice(self):
        self.assertEqual(len(self.tool.names()), len(set(self.tool.names())))


class SyntaxTest(unittest.TestCase):
    def test_the_kit_runs_on_python_3_9(self):
        """An f-string that holds its own kind of quote needs 3.12, and the Python inside Blender is older."""
        for name in sorted(f for f in os.listdir(KIT) if f.endswith('.py')):
            with open(os.path.join(KIT, name), 'rb') as f:
                source = f.read()
            ast.parse(source, name, feature_version=(3, 9))
            if sys.version_info < (3, 12):
                continue
            outer = []
            for t in tokenize.tokenize(io.BytesIO(source).readline):
                kind = tokenize.tok_name[t.type]
                if kind in ('STRING', 'FSTRING_START') and outer:
                    quote = t.string.lstrip('rRbBfFuU')[0]
                    self.assertNotIn(quote, outer, f'{name}:{t.start[0]} reuses the quote of its f-string')
                    self.assertNotIn('\\', t.string if kind == 'STRING' else '', f'{name}:{t.start[0]} has a backslash inside an f-string')
                if kind == 'FSTRING_START':
                    outer.append(t.string.lstrip('rRfF')[0] if not t.string.endswith(('"""', "'''")) else t.string.lstrip('rRfF'))
                if kind == 'FSTRING_END':
                    outer.pop()



class CutTest(unittest.TestCase):
    def test_a_rendered_frame_has_no_duration(self):
        """A film is cut from numbered pictures, and FFprobe 9 names no duration for a picture."""
        sound = types.ModuleType('sound')
        for name in ('RATE', 'Mix', 'ff', 'load', 'loudness', 'music', 'place', 'say', 'scratch', 'voice'):
            setattr(sound, name, None)
        said = {'streams': [{'codec_type': 'video', 'width': 1920, 'height': 1080, 'r_frame_rate': '25/1'}], 'format': {'format_name': 'png_pipe'}}
        with mock.patch.dict(sys.modules, {'numpy': types.ModuleType('numpy'), 'sound': sound}):
            edit = load(os.path.join(KIT, 'edit.py'))
        with mock.patch.object(edit.subprocess, 'run', return_value=types.SimpleNamespace(stdout=json.dumps(said).encode())):
            self.assertEqual(edit.probe('shot_0001.png'), {'duration': 0.0, 'width': 1920, 'height': 1080, 'fps': 25.0, 'sound': False})


if __name__ == '__main__':
    unittest.main()
