"""Film editing: understand a film shot by shot, find beats, cut, move between shots, title, caption and grade.

Sounds, music and the mix are in sound.py.

Needs numpy and FFmpeg on the path. Without a Python that has numpy, use Blender's own:
    <blender folder>/5.x/python/bin/python script.py
    import sys; sys.path.insert(0, r"<this folder>"); import edit
"""
import json, math, os, re, shutil, subprocess, sys, textwrap
import numpy as np

from sound import RATE, Mix, ff, load, loudness, music, place, say, scratch, voice  # noqa: F401 - one import gives the whole kit


def probe(path):
    r = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height,r_frame_rate', '-of', 'json', str(path)], capture_output=True)
    d = json.loads(r.stdout)
    v = next((s for s in d['streams'] if s['codec_type'] == 'video'), {})
    a, b = (v.get('r_frame_rate') or '0/1').split('/')
    return {'duration': float(d['format'].get('duration') or 0), 'width': v.get('width'), 'height': v.get('height'), 'fps': float(a) / float(b or 1),
            'sound': any(s['codec_type'] == 'audio' for s in d['streams'])}

# ---------------------------------------------------------------- listening

def listen(path, low=70, high=180):
    """Tempo, beats, onsets (every audible hit) and loudness of a sound or film. Times are seconds."""
    sr, n, h = 22050, 1024, 256
    x = load(path, sr)
    if len(x) < sr:
        return {'duration': len(x) / sr, 'tempo': 0, 'beats': [], 'onsets': [], 'loud': []}
    f = np.lib.stride_tricks.sliding_window_view(x, n)[::h] * np.hanning(n)
    m = np.log1p(60 * np.abs(np.fft.rfft(f)))
    d = np.maximum(0, np.diff(m, axis=0)).sum(1)
    d = np.maximum(0, d - np.convolve(d, np.ones(43) / 43, 'same'))
    t = (np.arange(len(d)) + 1) * h / sr + n / 2 / sr
    pk = [i for i in range(3, len(d) - 3) if d[i] == d[i - 3:i + 4].max() and d[i] > d.std() * 1.2]
    ac = np.correlate(d, d, 'full')[len(d) - 1:]
    lag = np.arange(len(ac)) * h / sr
    ok = (lag > 60 / high) & (lag < 60 / low)
    period = lag[ok][np.argmax(ac[ok] * np.exp(-.5 * (np.log2(lag[ok] / .5) / .9) ** 2))]
    # Beats: the evenly spaced comb that catches the most energy, then each tooth pulled to the nearest hit.
    step = period * sr / h
    phases = np.arange(0, step)
    best = max(phases, key=lambda p: d[(np.arange(p, len(d) - 1, step)).astype(int)].sum())
    beats = []
    for i in np.arange(best, len(d) - 1, step):
        a, b = int(max(0, i - step * .12)), int(min(len(d), i + step * .12 + 1))
        beats.append(float(t[a + int(np.argmax(d[a:b]))] if d[a:b].max() > d.std() else t[int(i)]))
    loud = [float(20 * np.log10(np.sqrt((x[i:i + sr] ** 2).mean()) + 1e-6)) for i in range(0, len(x) - sr // 2, sr)]
    return {'duration': len(x) / sr, 'tempo': round(60 / float(period), 1), 'beats': beats, 'onsets': [float(t[i]) for i in pk], 'loud': [round(v, 1) for v in loud]}


def snap(time, marks, within=0.25):
    """The nearest mark (a beat or hit), or the time itself when none is close."""
    if not len(marks):
        return time
    near = min(marks, key=lambda m: abs(m - time))
    return near if abs(near - time) <= within else time

# ---------------------------------------------------------------- understanding a film

def _move(a, b):
    """How the picture moved between two small grey frames: (x, y) in shares of the width, zoom, and how much changed."""
    def shift(p, q):
        w = np.outer(np.hanning(p.shape[0]), np.hanning(p.shape[1]))
        c = np.fft.fft2((p - p.mean()) * w) * np.conj(np.fft.fft2((q - q.mean()) * w))
        r = np.fft.ifft2(c / (np.abs(c) + 1e-6)).real
        y, x = np.unravel_index(np.argmax(r), r.shape)
        return (x - r.shape[1] if x > r.shape[1] / 2 else x), (y - r.shape[0] if y > r.shape[0] / 2 else y), r.max()

    hh, ww = a.shape[0] // 2, a.shape[1] // 2
    dx, dy, sure = shift(a, b)
    # Zoom: the left and right halves drift apart, or towards each other.
    lx, _, ls = shift(a[:, :ww], b[:, :ww])
    rx, _, rs = shift(a[:, ww:2 * ww], b[:, ww:2 * ww])
    zoom = (lx - rx) / ww if min(ls, rs) > .06 else 0.0
    return -dx / a.shape[1], -dy / a.shape[0], zoom, float(np.abs(a - b).mean() / 255), sure


def brief(path, folder, frames=120, threshold=0.30):
    """Take a film apart: contact sheets with times, and brief.json/brief.md with every shot's length, camera move, energy,
    colours, and how its cut sits on the sound. Look at the sheets, then at single frames with frame()."""
    os.makedirs(folder, exist_ok=True)
    info = probe(path)
    w, h = 96, max(2, round(96 * info['height'] / info['width'] / 2) * 2)
    fps = min(12, info['fps'])
    raw = np.frombuffer(ff('-i', path, '-an', '-vf', f'fps={fps},scale={w}:{h}', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-', binary=True), np.uint8).reshape(-1, h, w, 3)
    grey = raw.astype(np.float32).mean(3)
    hist = np.stack([np.histogramdd(f.reshape(-1, 3), (6, 6, 6), ((0, 256),) * 3)[0].ravel() / (w * h) for f in raw])
    jump = np.abs(np.diff(hist, axis=0)).sum(1) / 2
    diff = np.abs(np.diff(grey, axis=0)).mean((1, 2)) / 255
    score = jump * .6 + np.minimum(1, diff * 4) * .4
    usual = np.array([np.median(score[max(0, i - 8):i + 9]) for i in range(len(score))])
    cuts = [i + 1 for i in range(1, len(score) - 1) if score[i] == score[max(0, i - 3):i + 4].max() and score[i] > threshold * .7 and score[i] > usual[i] * 2.6]
    marks = [0] + cuts + [len(raw)]
    sound = listen(path) if info['sound'] else {'tempo': 0, 'beats': [], 'onsets': [], 'loud': []}
    shots = []
    for a, b in zip(marks, marks[1:]):
        if b - a < 2:
            continue
        moves = np.array([_move(grey[i], grey[i + 1]) for i in range(a, b - 1)])
        good = moves[moves[:, 4] > .05] if len(moves) else moves
        x, y, z = (good[:, k].mean() * fps if len(good) else 0 for k in range(3))
        act = float(moves[:, 3].mean() * fps)
        words = []
        if abs(x) > .06:
            words.append(('whip ' if abs(x) > .9 else '') + ('pan right' if x > 0 else 'pan left'))
        if abs(y) > .06:
            words.append('tilt down' if y > 0 else 'tilt up')
        if abs(z) > .05:
            words.append('push in' if z > 0 else 'pull out')
        px = raw[a:b:max(1, (b - a) // 6)].reshape(-1, 3)
        q = (px // 32).astype(int)
        keys, counts = np.unique(q[:, 0] * 64 + q[:, 1] * 8 + q[:, 2], return_counts=True)
        cols = []
        for k in keys[np.argsort(-counts)][:4]:
            c = px[(q[:, 0] * 64 + q[:, 1] * 8 + q[:, 2]) == k].mean(0)
            cols.append('#%02x%02x%02x' % tuple(int(v) for v in c))
        start = a / fps
        near = min((abs(o - start), o) for o in sound['onsets']) if sound['onsets'] else (9, 0)
        shots.append({'shot': len(shots) + 1, 'start': round(start, 2), 'end': round(b / fps, 2), 'seconds': round((b - a) / fps, 2), 'camera': ', '.join(words) or 'still',
                      'energy': round(act, 2), 'brightness': round(float(px.mean() / 255), 2), 'colours': cols, 'cut_on_sound': bool(a == 0 or near[0] < .08)})
    lens = [s['seconds'] for s in shots]
    synced = sum(s['cut_on_sound'] for s in shots[1:])
    chance = min(1, len(sound['onsets']) * .16 / info['duration']) if sound['onsets'] else 0
    out = {'film': {**info, 'duration': round(info['duration'], 2)}, 'tempo': sound['tempo'], 'beats': [round(b, 2) for b in sound['beats']], 'loudness_per_second': sound['loud'], 'cuts': len(shots) - 1,
           'median_shot': round(float(np.median(lens)), 2) if lens else 0, 'cuts_on_sound': f'{synced} of {max(0, len(shots) - 1)} (chance: about {round(chance * max(0, len(shots) - 1))})', 'shots': shots}
    json.dump(out, open(os.path.join(folder, 'brief.json'), 'w'), indent=1)
    wide = info['width'] >= info['height']
    cols, rows = (6, 5) if wide else (8, 3)
    font = _font()
    stamp = f"drawtext=fontfile='{_esc(font)}':text='%{{pts\\:hms}}':x=6:y=6:fontsize=18:fontcolor=yellow:box=1:boxcolor=black@0.6," if font else ''
    ff('-i', path, '-vf', f"fps={frames / info['duration']},scale={320 if wide else 220}:-2,{stamp}tile={cols}x{rows}", '-fps_mode', 'vfr', os.path.join(folder, 'sheet%02d.png'))
    sheets = sorted(f for f in os.listdir(folder) if f.startswith('sheet'))
    lines = [f"# {os.path.basename(str(path))}", f"{out['film']['duration']} s, {info['width']}x{info['height']}, {info['fps']:.0f} fps; {out['cuts']} cuts, median shot {out['median_shot']} s; "
             f"tempo {out['tempo']} bpm; cuts on a sound hit: {out['cuts_on_sound']}", f"Contact sheets: {', '.join(sheets)}", '', '| # | start | length | camera | energy | light | colours |', '|---|---|---|---|---|---|---|']
    lines += [f"| {s['shot']} | {s['start']} | {s['seconds']} | {s['camera']} | {s['energy']} | {s['brightness']} | {' '.join(s['colours'])} |" for s in shots]
    open(os.path.join(folder, 'brief.md'), 'w', encoding='utf8').write('\n'.join(lines) + '\n')
    return out


def frame(path, time, out, width=1280):
    """One frame at full quality."""
    ff('-ss', time, '-i', path, '-frames:v', 1, '-vf', f'scale={width}:-2', out)
    return out

# ---------------------------------------------------------------- cutting

def _font(bold=False, script='latin'):
    names = {'deva': ['Nirmala.ttc', 'NirmalaB.ttf', 'mangal.ttf', 'NotoSerifDevanagari-Bold.ttf', 'NotoSansDevanagari-Bold.ttf', 'Lohit-Devanagari.ttf', 'DevanagariMT.ttc'],
             'latin': ['georgiab.ttf', 'DejaVuSerif-Bold.ttf', 'Georgia Bold.ttf'] if bold else ['segoeuib.ttf', 'DejaVuSans-Bold.ttf', 'Arial Bold.ttf'],
             'plain': ['segoeui.ttf', 'DejaVuSans.ttf', 'Arial.ttf']}[script]
    roots = [os.path.join(os.environ.get('WINDIR', 'C:/Windows'), 'Fonts'), '/usr/share/fonts', '/System/Library/Fonts', '/Library/Fonts']
    for n in names:
        for root in roots:
            for base, _, files in os.walk(root) if os.path.isdir(root) else ():
                if n in files:
                    return os.path.join(base, n)
    return None


def _esc(path):
    return path.replace('\\', '/').replace(':', '\\:')


# Colour grades: use a name, or any FFmpeg filter text.
LOOKS = {
    'film': "curves=master='0/0.02 0.25/0.22 0.75/0.80 1/0.98',colorbalance=rs=-.02:bs=.03:rh=.03:bh=-.03",
    'teal orange': "colorbalance=rs=-.10:gs=.01:bs=.10:rm=.03:bm=-.02:rh=.10:gh=.02:bh=-.10,eq=saturation=1.08:contrast=1.04",
    'warm': 'colorbalance=rm=.06:bm=-.05:rh=.06:bh=-.06,eq=saturation=1.05', 'cold': 'colorbalance=rs=-.05:bs=.08:rm=-.04:bm=.05,eq=saturation=.88',
    'noir': "hue=s=0,curves=master='0/0 0.3/0.18 0.7/0.80 1/1'", 'faded': "curves=master='0/0.10 0.5/0.52 1/0.92',eq=saturation=.78",
    'vivid': 'eq=saturation=1.28:contrast=1.06', 'night': 'colorbalance=rs=-.05:bs=.09:rm=-.05:bm=.05,eq=brightness=-.02:saturation=.85', 'dream': "split[a][b];[b]gblur=sigma=18[c];[a][c]blend=all_mode=screen:all_opacity=.28,eq=saturation=.95"}

# Transitions that overlap two shots, by plain name; any name of FFmpeg's xfade filter works too.
SOFT = {'dissolve': ('fade', .5), 'wipe': ('wipeleft', .4), 'slide': ('slideleft', .4), 'push': ('smoothleft', .45), 'up': ('slideup', .4), 'circle': ('circleopen', .5), 'zoom': ('zoomin', .4), 'blur': ('hblur', .4), 'pixel': ('pixelize', .4), 'radial': ('radial', .5)}


HARD = ('cut', 'flash', 'whip', 'dip')
PAINTED = {'ink': 1.0, 'brush': .6, 'torn': .45}   # Seconds they take.


def _raw(frames, fps, out, kind, more='null'):
    """Frames in memory as a film without loss."""
    n, h, w = frames.shape[:3]
    p = subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', kind, '-s', f'{w}x{h}', '-r', str(fps), '-i', '-', '-vf', more, '-c:v', 'png' if kind == 'rgba' else 'ffv1', out], input=frames.tobytes(), capture_output=True)
    if p.returncode:
        raise RuntimeError(p.stderr.decode('utf8', 'replace')[-400:])
    return out


class Film:
    """A timeline. Shots are laid end to end; every length is in seconds and is rounded to whole frames."""

    def __init__(self, width=1080, height=1920, fps=24):
        self.w, self.h, self.fps, self.shots, self.titles, self.at = width, height, fps, [], [], 0.0
        self.cuts, self.soft, self.written = [], [], []

    def shot(self, source, length, start=0.0, speed=1.0, into='cut', punch=0.0, shake=0.0, flip=False, keep=0.0):
        """source: a film, a still, or a frame pattern such as 'sea_%04d.png'. speed: a rate, or (first, last) for a ramp.
        into: how it begins: 'cut', 'flash', 'whip', 'dip' (from black), 'dissolve', 'wipe', 'slide', 'push', 'up', 'circle',
        'zoom', 'blur', 'pixel', 'radial', or as if painted over: 'ink', 'brush', 'torn'. punch: a quick zoom that settles, such as 0.08, for a cut on a beat. shake: strength
        of an impact at its start. keep: how loud the source's own sound stays; see own_sound(). Returns when it begins."""
        length = round(length * self.fps) / self.fps
        begin = self.at
        self.shots.append(dict(source=str(source), length=length, start=start, speed=speed, into=into, punch=punch, shake=shake, flip=flip, keep=keep, at=begin))
        if begin:
            self.cuts.append(begin)
        self.at += length
        return begin

    def until(self, time, *a, **k):
        """Like shot(), but says when it ends: film.until(beats[8], 'sea_%04d.png')."""
        return self.shot(a[0], time - self.at, *a[1:], **k)

    def own_sound(self, mix, bus='place'):
        """Lay the sound of every shot that was added with keep > 0 into a sound.Mix, at its place in the film."""
        for s in self.shots:
            if s['keep'] and probe(s['source'])['sound']:
                rate = s['speed'] if not hasattr(s['speed'], '__len__') else sum(s['speed']) / 2
                raw = ff('-ss', s['start'], '-t', s['length'] * rate, '-i', s['source'], '-vn', *(['-af', f'atempo={min(2, max(.5, rate))}'] if rate != 1 else []), '-ac', 2, '-ar', RATE, '-f', 'f32le', '-', binary=True)
                x = np.frombuffer(raw, np.float32).reshape(-1, 2).copy()[:int(s['length'] * RATE)]
                n = min(len(x) // 2, RATE // 50)
                if n:
                    x[:n] *= np.linspace(0, 1, n)[:, None]
                    x[-n:] *= np.linspace(1, 0, n)[:, None]
                mix.add(x, s['at'], s['keep'], bus=bus)
        return mix

    def title(self, text, at, length, y=0.5, size=0.07, colour='white', gold=False, small=None, script=None, bold=True, x=None):
        """Words that fade and drift in. y: height in the picture, 0-1; x: left edge 0-1, or centred. small: a plain line below."""
        script = script or ('deva' if re.search(r'[\u0900-\u097f]', text) else 'latin')
        self.titles.append(dict(text=text, at=at, length=length, y=y, x=x, size=size, colour='#f0c987' if gold else colour, script=script, bold=bold, box=False))
        if small:
            self.titles.append(dict(text=small, at=at + .12, length=length - .12, y=y + size * .95, x=x, size=size * .42, colour='white', script='deva' if re.search(r'[\u0900-\u097f]', small) else 'plain', bold=False, box=False))
        return self

    def write(self, text, at, length, x=.5, y=.72, size=.062, colour='#f6dc9c', writing=None, hand=True, shade='soft'):
        """Words that a pen writes from left to right, as in song films, and that fade at the end. A line break starts a second row,
        set in a little. at, length: seconds; writing: how long the pen takes (by itself about as fast as one sings); x, y: their
        middle, as shares of the picture; hand: lettering by hand, also for Devanagari."""
        self.written.append(dict(text=text, at=at, length=length, x=x, y=y, size=size, colour=colour, writing=writing or min(length * .7, .5 + .085 * len(text)), hand=hand, shade=shade))
        return self

    def captions(self, lines, at=0.0, y=None, size=None, box=True):
        """Subtitles from [{'start', 'end', 'text'}, ...], as create_speech and read_audio give them, starting at `at`.
        Long lines are split into parts that stay up as long as their share of the words."""
        tall = self.h > self.w
        size, wide = size or (.030 if tall else .042), 26 if tall else 46
        for q in lines:
            rows = textwrap.wrap(q['text'], wide)
            parts = ['\n'.join(rows[i:i + 2]) for i in range(0, len(rows), 2)]
            total, start, span = sum(map(len, parts)), q['start'], q['end'] - q['start'] + .15
            for p in parts:
                d = span * len(p) / total
                self.titles.append(dict(text=p, at=at + start, length=d, y=y or (.78 if tall else .88), x=None, size=size, colour='white', script='deva' if re.search(r'[\u0900-\u097f]', p) else 'latin', bold=False, box=box))
                start += d
        return self

    def _mask(self, kind, seed, tmp):
        """The growing mask of a painted transition as a small film."""
        import collage, paint
        n, w, h = round(PAINTED[kind] * self.fps) + 1, self.w // 2, self.h // 2
        out = os.path.join(tmp, f'mask{seed}.mkv')
        soft = paint.noise(w, h, w / 6, seed + 3, 4) * .75 + paint.noise(w, h, w / 40, seed + 5, 3, 3.0) * .25
        frames = []
        for i in range(n):
            t = i / max(1, n - 1)
            if kind == 'torn':
                m = collage.torn(w, h, seed + 2, 'torn', t * t * 4.2)
            elif kind == 'brush':
                m = collage.torn(w, h, seed + 2, 'brush', t * 1.15) if t < 1 else np.ones((h, w))
            else:   # Ink that spreads through wet paper.
                m = paint.smooth(t * 1.5 - .25 - (soft - .5) * 1.9 - .30, -.10, .10) if t < 1 else np.ones((h, w))
            frames.append((np.clip(m, 0, 1) * 255).astype(np.uint8))
        _raw(np.stack(frames)[..., None], self.fps, out, 'gray', f'scale={self.w}:{self.h}:flags=bicubic')
        return out

    def _pen(self, q, j, tmp):
        """The words of write() as a see-through film: (file, x, y)."""
        import letters
        a = letters.picture(q['text'], round(min(self.w, self.h * 1.78) * q['size'] * .5625), q['colour'], hand=q['hand'], shade=q['shade'])
        a = a[:a.shape[0] // 2 * 2, :a.shape[1] // 2 * 2]
        n, rows, frames = round(q['length'] * self.fps), q['text'].count('\n') + 1, []
        for i in range(n):
            t = i / self.fps
            b = letters.written(a, t / q['writing'], rows)
            b[..., 3] *= min(1, (q['length'] - t) / .45)
            frames.append((np.clip(b, 0, 1) * 255 + .5).astype(np.uint8))
        out = os.path.join(tmp, f'pen{j}.mkv')
        _raw(np.stack(frames), self.fps, out, 'rgba')
        return out, round(q['x'] * self.w - a.shape[1] / 2), round(q['y'] * self.h - a.shape[0] / 2)

    def save(self, path, sound=None, grain=5, vignette=True, look='film', letterbox=0.0, quality=17, fade=0.0):
        """Render the film. look: a name from LOOKS, FFmpeg filters, or None. letterbox: black bars, as a share of the height each.
        fade: seconds in which the end goes to black."""
        for i, x in enumerate(self.shots):
            w = probe(x['source'] % (1 + round(x['start'] * self.fps)) if '%' in x['source'] else x['source'])['width'] or self.w
            if w < self.w * .9:
                self.soft.append(f"shot {i + 1} is only {w} pixels wide in a film of {self.w}: it will look blurry; render it at --quality good or final")
                print('edit: WARNING:', self.soft[-1])
        tmp = scratch('film')
        try:
            parts = []
            for i, s in enumerate(self.shots):
                n = round(s['length'] * self.fps)
                pattern = '%' in s['source']
                still = s['source'].lower().endswith(('.png', '.jpg', '.jpeg', '.webp')) and not pattern
                src = ['-framerate', self.fps, '-start_number', 1 + round(s['start'] * self.fps), '-i', s['source']] if pattern else ['-loop', 1, '-framerate', self.fps, '-i', s['source']] if still else ['-ss', s['start'], '-i', s['source']]
                v = []
                if s['speed'] != 1.0 and not still:
                    a, b = s['speed'] if hasattr(s['speed'], '__len__') else (s['speed'],) * 2
                    L = s['length']
                    # Source time runs as a*t + (b-a)*t*t/(2L); its inverse gives when each source frame is shown.
                    v.append(f"setpts='(PTS-STARTPTS)/{a}'" if abs(a - b) < 1e-6 else
                             f"setpts='(({L}*(sqrt({a}*{a}+2*({b}-{a})/{L}*(T-STARTT))-{a}))/({b}-{a}))/TB'")
                v.append(f'fps={self.fps}')
                v.append(f'scale={self.w}:{self.h}:force_original_aspect_ratio=increase:flags=lanczos,crop={self.w}:{self.h}')
                if s['flip']:
                    v.append('hflip')
                if s['punch'] or s['shake'] or still:
                    zoom = f"1+{s['punch']}*exp(-on/{self.fps * .11})" + (f'+0.00045*on' if still else '')
                    k = s['shake'] * self.w
                    dx, dy = (f"+{k}*exp(-on/{self.fps * .16})*sin(on*2.3)", f"+{k}*exp(-on/{self.fps * .16})*cos(on*2.9)") if s['shake'] else ('', '')
                    if s['shake']:
                        zoom = f"({zoom})*{1 + 2.2 * s['shake']}"
                    v.append(f"scale={self.w * 2}:-2,zoompan=z='{zoom}':x='iw/2-(iw/zoom/2){dx}':y='ih/2-(ih/zoom/2){dy}':d=1:s={self.w}x{self.h}:fps={self.fps}")
                if s['into'] == 'whip':
                    v.append(f"gblur=sigma={self.w * .05}:sigmaV=0.1:enable='lt(n,2)',gblur=sigma={self.w * .02}:sigmaV=0.1:enable='between(n,2,3)'")
                if i + 1 < len(self.shots) and self.shots[i + 1]['into'] == 'whip':
                    v.append(f"gblur=sigma={self.w * .02}:sigmaV=0.1:enable='between(n,{n - 4},{n - 3})',gblur=sigma={self.w * .05}:sigmaV=0.1:enable='gte(n,{n - 2})'")
                if s['into'] == 'flash':
                    v.append(f'fade=t=in:s=0:n={max(3, round(self.fps * .2))}:color=#fff1d8')
                if s['into'] == 'dip':
                    v.append(f'fade=t=in:s=0:n={max(6, round(self.fps * .5))}')
                v += ['setsar=1', 'format=yuv420p']
                after = self.shots[i + 1]['into'] if i + 1 < len(self.shots) else 'cut'
                extra = 0 if after in HARD else round((PAINTED.get(after) or SOFT.get(after, (0, .5))[1]) * self.fps)
                out = os.path.join(tmp, f'{i:03d}.mkv')
                ff(*src, '-an', '-vf', ','.join(v) + f',tpad=stop_mode=clone:stop_duration=2', '-frames:v', n + extra, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', 10, out)
                parts.append((out, n / self.fps, None if s['into'] in HARD else SOFT.get(s['into'], (s['into'], .5))))
                if s['into'] in PAINTED:
                    parts[-1] = parts[-1][:2] + ((self._mask(s['into'], i, tmp), PAINTED[s['into']], 'mask'),)
            args, graph, last, t = [], [f'[{i}:v]settb=1/{self.fps * 1000},setpts=PTS-STARTPTS[s{i}]' for i in range(len(parts))], '[s0]', 0.0
            for p, _, _ in parts:
                args += ['-i', p]
            masks = 0
            for i, (_, length, soft) in enumerate(parts):
                if i and soft and len(soft) == 3:   # Painted over: a mask that grows decides where the new shot shows.
                    args += ['-i', soft[0]]
                    k, d, one = len(parts) + masks, soft[1], f'settb=1/{self.fps * 1000}'
                    masks += 1
                    graph += [f'{last}split[p{i}][q{i}]', f'[p{i}]trim=0:{t:.5f},setpts=PTS-STARTPTS[pa{i}]', f'[q{i}]trim={t:.5f}:{t + d:.5f},setpts=PTS-STARTPTS,format=gbrp[qa{i}]',
                              f'[s{i}]split[n{i}][m{i}]', f'[n{i}]trim=0:{d:.5f},setpts=PTS-STARTPTS,format=gbrp[na{i}]', f'[m{i}]trim={d:.5f},setpts=PTS-STARTPTS[ma{i}]',
                              f'[{k}:v]fps={self.fps},{one},setpts=PTS-STARTPTS,format=gbrp[k{i}]', f'[qa{i}][na{i}][k{i}]maskedmerge,format=yuv420p,{one}[x{i}]',
                              f'[pa{i}]{one}[pb{i}]', f'[ma{i}]{one}[mb{i}]', f'[pb{i}][x{i}][mb{i}]concat=n=3:v=1,fps={self.fps},{one}[v{i}]']
                    last = f'[v{i}]'
                elif i:
                    graph.append(f'{last}[s{i}]' + (f'xfade=transition={soft[0]}:duration={soft[1]}:offset={t:.5f}' if soft else 'concat=n=2:v=1') + f',fps={self.fps},settb=1/{self.fps * 1000}[v{i}]')
                    last = f'[v{i}]'
                t += length
            fin = []
            if look:
                fin.append(LOOKS.get(look, look))
            fin.append('cas=0.25')  # A touch of sharpness, as film scans get.
            if vignette:
                fin.append('vignette=PI/9')
            if grain:
                fin.append(f'noise=alls={grain}:allf=t')
            if letterbox:
                bar = int(self.h * letterbox)
                fin.append(f'drawbox=0:0:iw:{bar}:black:fill,drawbox=0:ih-{bar}:iw:{bar}:black:fill')
            for k, x in enumerate(self.titles):
                f = _font(x['bold'], x['script'])
                txt = os.path.join(tmp, f't{k}.txt')
                open(txt, 'w', encoding='utf8', newline='').write(x['text'])
                a, b, d = x['at'], x['at'] + x['length'], min(.12 if x['box'] else .35, x['length'] / 3)
                px = int(self.h * x['size'] * (.62 if self.h > self.w and not x['box'] else 1))
                left = f"w*{x['x']}" if x['x'] is not None else '(w-tw)/2'
                rise = '' if x['box'] else f"+{int(self.h * .012)}*exp(-(t-{a})*5)"
                look_ = 'box=1:boxcolor=black@0.55:boxborderw=' + str(px // 3) if x['box'] else 'shadowcolor=black@0.55:shadowx=0:shadowy=3'
                font = f"fontfile='{_esc(f)}':" if f else ''
                fin.append(f"drawtext={font}textfile='{_esc(txt)}':fontsize={px}:fontcolor={x['colour']}:line_spacing={px // 5}:text_align=C:x={left}:"
                           f"y=h*{x['y']}-th/2{rise}:{look_}:enable='between(t,{a},{b})':alpha='min(1,min((t-{a})/{d},({b}-t)/{d}))'")
            graph.append(f"{last}{','.join(fin) or 'null'},format=yuv420p[w0]")
            for j, q in enumerate(self.written):
                film_, x, y = self._pen(q, j, tmp)
                args += ['-i', film_]
                graph.append(f"[{len(parts) + masks + j}:v]setpts=PTS-STARTPTS+{q['at']:.4f}/TB,format=rgba[t{j}]")
                graph.append(f"[w{j}][t{j}]overlay={x}:{y}:eof_action=pass:enable='between(t,{q['at']:.4f},{q['at'] + q['length']:.4f})'[w{j + 1}]")
            out_ = f'fade=t=out:st={self.at - fade:.4f}:d={fade},' if fade else ''
            graph.append(f'[w{len(self.written)}]{out_}format=yuv420p[out]')
            music = ['-i', sound] if sound else []
            # One steady gain to -14 LUFS, then catch peaks: the balance of quiet and loud stays as it was mixed.
            gain = max(-20, min(20, -14 - loudness(sound)['loudness'])) if sound else 0
            tail = ['-map', f'{len(parts) + masks + len(self.written)}:a', '-af', f'volume={gain:.2f}dB,aresample=192000,alimiter=limit=0.75:attack=2:release=60:level=disabled', '-ar', RATE, '-c:a', 'aac', '-b:a', '256k'] if sound else []
            rate_ = round(self.w * self.h * self.fps * .00026)  # Film grain must not make a file nobody can send.
            made = [*args, *music, '-filter_complex', ';'.join(graph), '-map', '[out]', *tail, '-t', f'{self.at:.4f}']
            end = ['-maxrate', f'{rate_}k', '-bufsize', f'{rate_ * 2}k', '-movflags', '+faststart', path]
            try:  # The graphics card encodes; the processor steps in where there is none.
                ff(*made, '-c:v', 'h264_nvenc', '-preset', 'p7', '-tune', 'hq', '-rc', 'vbr', '-cq', quality + 1, '-b:v', 0, '-spatial-aq', 1, *end)
            except RuntimeError:
                ff(*made, '-c:v', 'libx264', '-preset', 'slow', '-crf', quality, *end)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
        return str(path)


def check(path, cuts=None, film=None):
    """Look and listen before you say it is done: size, length, black or frozen stretches, loudness, and how far the sound is
    from the picture's cuts. Pass film.cuts to test those, and film=film to
    hear about shots that are too small. Returns the facts and a list of problems."""
    info, bad = probe(path), list(film.soft) if film else []
    if min(info['width'], info['height']) < 1080 or info['fps'] < 23:
        bad.append(f"{info['width']}x{info['height']} at {info['fps']:.0f} frames a second is a draft, not a finished film")
    r = subprocess.run(['ffmpeg', '-hide_banner', '-nostats', '-i', str(path), '-an', '-vf', 'blackdetect=d=0.4:pix_th=0.06,freezedetect=n=0.0008:d=1.2', '-f', 'null', '-'], capture_output=True).stderr.decode('utf8', 'replace')
    black = [(float(a), float(b)) for a, b in re.findall(r'black_start:([\d.]+) black_end:([\d.]+)', r)]
    frozen = [float(a) for a in re.findall(r'freeze_start: ([\d.]+)', r)]
    for a, b in black:
        if a > .6 and b < info['duration'] - .6:
            bad.append(f'black from {a:.1f} to {b:.1f} s')
    bad += [f'nothing moves from {a:.1f} s' for a in frozen]
    out = {**info, 'black': black, 'frozen': frozen}
    if info['sound']:
        out.update(loudness(path))
        if not -17 < out['loudness'] < -11:
            bad.append(f"loudness {out['loudness']} LUFS; aim for about -14")
        if out['peak'] > -.5:
            bad.append(f"peak {out['peak']} dB can distort; keep it under -1")
        heard = listen(path)['onsets']
        if cuts is None:
            d = scratch('check')
            cuts = [s['start'] for s in brief(path, d, 30)['shots'][1:]]
            shutil.rmtree(d, ignore_errors=True)
        off = [min((abs(o - c) for o in heard), default=9) for c in cuts]
        out['cut_to_sound_ms'] = [round(v * 1000) for v in off]
        out['cuts_with_sound'] = f"{sum(v < .07 for v in off)} of {len(off)}"
    else:
        bad.append('no sound')
    out['problems'] = bad
    return out


if __name__ == '__main__':
    if len(sys.argv) >= 4 and sys.argv[1] == 'brief':
        brief(sys.argv[2], sys.argv[3], int(sys.argv[4]) if len(sys.argv) > 4 else 120)
        print(open(os.path.join(sys.argv[3], 'brief.md'), encoding='utf8').read())
    elif len(sys.argv) == 3 and sys.argv[1] in ('listen', 'check'):
        print(json.dumps((listen if sys.argv[1] == 'listen' else check)(sys.argv[2])))
    else:
        print('usage: edit.py brief <film> <folder> [frames] | edit.py listen <sound or film> | edit.py check <film>')
