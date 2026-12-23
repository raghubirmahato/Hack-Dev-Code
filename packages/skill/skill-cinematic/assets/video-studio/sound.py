"""Sound for film, made from numbers: instruments, whole pieces of music, places, effects, voices and a proper mix.

Needs numpy, and FFmpeg for files. Every maker returns samples at 48 kHz: one column (mono) or two (stereo).
Times are seconds, notes are MIDI numbers (60 is middle C). Everything here is original, so it is free to publish.
"""
import functools, json, math, os, re, subprocess, sys, tempfile, time, wave
import numpy as np

RATE = 48000
_r = np.random.default_rng(7)

# ---------------------------------------------------------------- basics

def ff(*args, binary=False):
    r = subprocess.run(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', *map(str, args)], capture_output=True)
    if r.returncode:
        raise RuntimeError('ffmpeg: ' + r.stderr.decode('utf8', 'replace')[-900:])
    return r.stdout if binary else None


def scratch(name='studio'):
    """A new temporary folder. Python's own ones open only for the user that made them, which a sandboxed Blender is not."""
    path = os.path.join(tempfile.gettempdir(), f'{name}-{os.getpid()}-{time.time_ns() % 10 ** 9}')
    os.makedirs(path)
    return path


def load(path, rate=RATE, mono=True):
    """Samples of any sound or film."""
    x = np.frombuffer(ff('-i', path, '-vn', '-ac', 1 if mono else 2, '-ar', rate, '-f', 'f32le', '-', binary=True), np.float32)
    return x if mono else x.reshape(-1, 2)


def write(path, x):
    x = np.asarray(x)
    x = x if x.ndim == 2 else np.stack([x, x], 1)
    with wave.open(str(path), 'wb') as w:
        w.setnchannels(2), w.setsampwidth(2), w.setframerate(RATE)
        w.writeframes((np.clip(x, -1, 1) * 32767).astype('<i2').tobytes())
    return str(path)


def seconds(x):
    return len(x) / RATE


def _t(sec):
    return np.arange(int(sec * RATE)) / RATE


def _hz(note):
    return 440 * 2 ** ((note - 69) / 12)


def _norm(x, peak=0.9):
    return x / (np.abs(x).max() + 1e-9) * peak


def _noise(n):
    return _r.standard_normal(n)


def _fast(n):
    """The next length a Fourier transform handles quickly."""
    k = 2 ** max(0, math.ceil(math.log2(n)) - 3)
    return next(k * j for j in (5, 6, 8) if k * j >= n) if k > 1 else n


def band(x, low=0, high=RATE / 2, steep=4):
    """Keep the tones between low and high (Hz)."""
    if np.ndim(x) == 2:
        return np.stack([band(x[:, k], low, high, steep) for k in range(x.shape[1])], 1)
    n = _fast(len(x))
    q = np.maximum(np.fft.rfftfreq(n, 1 / RATE), 1)
    g = 1 / (1 + (low / q) ** steep) if low else 1.0
    return np.fft.irfft(np.fft.rfft(x, n) * g / (1 + (q / high) ** steep), n)[:len(x)]


def _sweep(x, freqs, width=0.5):
    """A band whose centre moves: blocks cross-faded, each filtered at its own pitch."""
    n = 4096
    out = np.zeros(len(x) + n)
    win = np.hanning(n)
    q = np.maximum(np.fft.rfftfreq(n, 1 / RATE), 1)
    for i in range(0, len(x) - n, n // 2):
        c = np.interp(i / len(x), np.linspace(0, 1, len(freqs)), freqs)
        g = 1 / (1 + (c * (1 - width / 2) / q) ** 4) / (1 + (q / (c * (1 + width))) ** 4)
        out[i:i + n] += np.fft.irfft(np.fft.rfft(x[i:i + n]) * g, n) * win
    return out[:len(x)]


def _env(n, attack, release, hold=1.0):
    e = np.full(n, hold)
    a, r = min(n, int(attack * RATE)), min(n, int(release * RATE))
    if a:
        e[:a] *= np.sin(np.linspace(0, math.pi / 2, a)) ** 2
    if r:
        e[-r:] *= np.cos(np.linspace(0, math.pi / 2, r)) ** 2
    return e


SPACES = {'room': (.45, .006, 6500), 'studio': (.25, .003, 9000), 'hall': (2.4, .022, 5200), 'church': (4.8, .035, 4200), 'plate': (1.6, .002, 9500), 'cave': (3.6, .045, 2600), 'street': (.9, .030, 4000), 'open': (.6, .080, 3000), 'huge': (7.5, .050, 3600)}


@functools.lru_cache(16)
def _space(kind):
    sec, pre, dark = SPACES[kind]
    t = _t(sec * 1.15)
    out = []
    rnd = np.random.default_rng(11)
    for _ in range(2):
        tail = rnd.standard_normal(len(t)) * np.exp(-t * 6.9 / sec)
        # High tones die first, as air and walls take them.
        bright = band(tail, 160, dark) * np.exp(-t * 3.5 / sec) + band(tail, 160, dark * .35) * 1.2
        ir = np.zeros(len(t) + int(pre * RATE) + 1)
        ir[int(pre * RATE):int(pre * RATE) + len(t)] = bright
        for _ in range(9):
            ir[int((pre * .4 + rnd.random() * .045) * RATE)] += rnd.uniform(-1, 1) * 4
        out.append(ir / math.sqrt((ir ** 2).sum()))
    return np.stack(out, 1)


def reverb(x, space='hall', wet=0.3):
    """Put a sound in a place: 'studio', 'room', 'plate', 'hall', 'church', 'cave', 'street', 'open' or 'huge'. Gives stereo."""
    x = np.asarray(x, float)
    x = x if x.ndim == 2 else np.stack([x, x], 1)
    ir = _space(space)
    n = len(x) + len(ir)
    m = 2 ** math.ceil(math.log2(n))
    y = np.fft.irfft(np.fft.rfft(x, m, axis=0) * np.fft.rfft(ir, m, axis=0), m, axis=0)[:n]
    y[:len(x)] = y[:len(x)] * wet + x * (1 - wet * .5)
    y[len(x):] *= wet
    return y


def echo(x, time=0.375, feedback=0.4, wet=0.3):
    """Repeats that jump from side to side."""
    x = np.asarray(x, float)
    x = x if x.ndim == 2 else np.stack([x, x], 1)
    d, k = int(time * RATE), max(1, int(math.log(.02) / math.log(max(.05, feedback))))
    out = np.concatenate([x, np.zeros((d * k, 2))])
    for i in range(1, k + 1):
        out[i * d:i * d + len(x)] += band(x, 200, 5000 / i ** .4)[:, ::-1 if i % 2 else 1] * np.array([[1, .5]] if i % 2 else [[.5, 1]]) * wet * feedback ** (i - 1)
    return out


def chorus(x, depth=0.0022, rate=0.6):
    """Thicker and wider: copies whose pitch drifts."""
    x = np.asarray(x, float)
    m = x if x.ndim == 1 else x.mean(1)
    i = np.arange(len(m), dtype=float)
    t = i / RATE
    out = [m * .6 + .45 * sum(np.interp(i - (depth * (1.5 + np.sin(2 * math.pi * rate * k * t + p + s * 1.7))) * RATE, i, m) for k, p in ((1, 0), (1.31, 2.1))) for s in (0, 1)]
    return np.stack(out, 1)


def compress(x, threshold=-18.0, ratio=3.0, attack=0.008, release=0.16, makeup=None):
    """Even out loud and quiet. Works on 2 ms steps, so it is quick."""
    x = np.asarray(x, float)
    h = RATE // 500
    m = np.abs(x) if x.ndim == 1 else np.abs(x).max(1)
    n = len(m) // h + 1
    lev = np.array([m[i * h:(i + 1) * h].max() if i * h < len(m) else 0 for i in range(n)])
    db = 20 * np.log10(lev + 1e-6)
    want = -np.maximum(0, db - threshold) * (1 - 1 / ratio)
    g, now = np.empty(n), 0.0
    a, r = math.exp(-.002 / attack), math.exp(-.002 / release)
    for i, w in enumerate(want):
        now = (a if w < now else r) * now + (1 - (a if w < now else r)) * w
        g[i] = now
    gain = 10 ** (np.interp(np.arange(len(m)), np.arange(n) * h, g) / 20) * 10 ** ((makeup if makeup is not None else -threshold * (1 - 1 / ratio) * .4) / 20)
    return x * (gain if x.ndim == 1 else gain[:, None])


def limit(x, ceiling=0.89):
    """Catch peaks without the crunch of cutting them off."""
    h = RATE // 500
    m = np.abs(x) if x.ndim == 1 else np.abs(x).max(1)
    n = len(m) // h + 1
    lev = np.array([m[i * h:(i + 1) * h].max() if i * h < len(m) else 0 for i in range(n)])
    need = np.minimum(1, ceiling / np.maximum(lev, 1e-9))
    need = np.array([need[max(0, i - 2):i + 3].min() for i in range(n)])
    for i in range(1, n):
        need[i] = min(need[i], need[i - 1] + .012)
    g = np.interp(np.arange(len(m)), np.arange(n) * h + h / 2, need)
    return np.clip(x * (g if x.ndim == 1 else g[:, None]), -ceiling, ceiling)

CURVE = ((45, -2.0), (90, 0.0), (180, -2.5), (360, -5.0), (720, -8.0), (1440, -11.0), (2880, -14.5), (5760, -18.5), (11520, -24.0))


def balance(x, strength=0.7, most=9.0, curve=CURVE):
    """Bring dull, thin or boomy sound towards the balance of finished recordings (energy per octave, in dB)."""
    m = x if x.ndim == 1 else x.mean(1)
    m = m[:RATE * 60]
    f, q = np.abs(np.fft.rfft(m)) ** 2, np.fft.rfftfreq(len(m), 1 / RATE)
    have = np.array([10 * math.log10(f[(q >= c / 1.414) & (q < c * 1.414)].sum() + 1e-9) for c, _ in curve])
    want = np.array([g for _, g in curve])
    gain = (want - want.mean()) - (have - np.median(have - want) - want.mean())
    gain = np.clip(gain * strength, -most, most)
    n = 2 ** math.ceil(math.log2(len(x)))
    w = 10 ** (np.interp(np.log(np.maximum(np.fft.rfftfreq(n, 1 / RATE), 1)), np.log([c for c, _ in curve]), gain) / 20)
    y = np.fft.irfft(np.fft.rfft(x, n, axis=0) * (w if x.ndim == 1 else w[:, None]), n, axis=0)
    return y[:len(x)]

# ---------------------------------------------------------------- instruments: note, length, how hard (0-1)

def _saws(f, sec, voices=5, spread=0.09, bright=1.0):
    t = _t(sec)
    out = np.zeros((len(t), 2))
    for k in range(voices):
        d = f * 2 ** ((k / max(1, voices - 1) - .5) * 2 * spread / 12)
        ph = (d * (t + .0012 * np.sin(2 * math.pi * (4.6 + k * .23) * t + k) / 6) + _r.random()) % 1.0
        s = 2 * ph - 1
        # Round the jump of the saw so high notes do not whistle.
        dt = d / RATE
        s -= np.where(ph < dt, 2 * ph / dt - (ph / dt) ** 2 - 1, 0) + np.where(ph > 1 - dt, ((ph - 1) / dt) ** 2 + 2 * (ph - 1) / dt + 1, 0)
        p = k / max(1, voices - 1) * .8 + .1
        out += s[:, None] * np.array([math.cos(p * math.pi / 2), math.sin(p * math.pi / 2)])
    return out / math.sqrt(voices)


@functools.lru_cache(512)
def piano(note, sec=2.5, hard=0.7):
    """A grand piano: stretched partials that die at their own speed, two strings, and the knock of the hammer."""
    f, L = _hz(note), min(7.0, max(sec + .35, .6))
    t = _t(L)
    b = 7e-5 * 2 ** ((note - 60) / 12 * 1.1)
    out = np.zeros((len(t), 2))
    decay = 1.15 * 2 ** ((note - 60) / 22)
    for k in range(1, 26):
        fk = f * k * math.sqrt(1 + b * k * k)
        if fk > 11000:
            break
        a = abs(math.sin(math.pi * k / 7.6)) * k ** (-1.05 - 1.1 * (1 - hard)) + .02 / k
        e = .72 * np.exp(-t * decay * (1 + .22 * k)) + .28 * np.exp(-t * decay * .28 * (1 + .12 * k))
        pan = .5 + .22 * math.sin(k * 1.9) + (note - 60) / 200
        for s, d in ((0, 1.00025), (1, .99978)):
            out[:, s] += np.sin(2 * math.pi * fk * d * t + k * s * .8) * e * a * (1 - pan if s == 0 else pan) * 1.4
    knock = band(_noise(len(t)), 90, 1500) * np.exp(-t * 90) * .05 * hard
    out += knock[:, None]
    n = int(min(sec, L - .3) * RATE)
    out[n:] *= np.exp(-np.arange(len(t) - n) / RATE * 11)[:, None]
    out[:48] *= np.linspace(0, 1, 48)[:, None]
    return out / (np.abs(out).max() + 1e-9) * (.25 + .6 * hard)


@functools.lru_cache(256)
def strings(note, sec=3.0, hard=0.6, short=False):
    """A string section. short=True plays spiccato, for driving rhythms."""
    f = _hz(note)
    x = _saws(f, sec + .5, 7, .11)
    x = band(x, f * .7, 1300 + 4200 * hard, 2)
    body = 1 + .5 * hard
    x += band(x, 350, 900) * .5 * body
    e = _env(len(x), .012, .28) * np.exp(-_t(sec + .5) * 9)[:len(x)] if short else _env(len(x), .16 + .28 * (1 - hard), .5)
    if short:
        x += (band(_noise(len(x)), 1500, 6000) * np.exp(-_t(sec + .5) * 60)[:len(x)] * .5)[:, None]
    return _norm(x * e[:, None], .3 + .5 * hard)


@functools.lru_cache(256)
def brass(note, sec=2.0, hard=0.8):
    """Horns and trombones; when hard they open up and rasp."""
    f, t = _hz(note), _t(sec + .3)
    grow = np.minimum(1, t / (.05 + .12 * (1 - hard))) * (.8 + .2 * np.sin(np.minimum(t * 1.4, 1.57)))
    out = np.zeros((len(t), 2))
    for v, d in enumerate((-.05, .0, .06)):
        ph = 2 * math.pi * f * 2 ** (d / 12) * (t + .0009 * np.sin(2 * math.pi * 5.2 * t + v))
        s = sum(np.sin(ph * k) * grow ** (1 + k * .45 * (1.3 - hard)) / k ** (.75 + .7 * (1 - hard)) for k in range(1, 16) if f * k < 9000)
        out[:, 0] += s * (.8 - .25 * v)
        out[:, 1] += s * (.3 + .25 * v)
    return _norm(np.tanh(out * .5 * (1 + hard)) * _env(len(t), .02, .25)[:, None], .3 + .55 * hard)


@functools.lru_cache(256)
def choir(note, sec=3.0, hard=0.6, vowel='ah'):
    """Voices on an open vowel: 'ah', 'oh' or 'oo'."""
    x = _saws(_hz(note), sec + .8, 9, .16)
    forms = {'ah': ((700, 1.0), (1150, .55), (2800, .22)), 'oh': ((450, 1.0), (800, .5), (2600, .12)), 'oo': ((320, 1.0), (700, .28), (2300, .06))}[vowel]
    y = sum(band(x, c * .86, c * 1.16, 6) * g for c, g in forms)
    y += (band(_noise(len(x)), 2500, 7000) * .012)[:, None]
    return _norm(y * _env(len(x), .35, .8)[:, None], .3 + .4 * hard)


@functools.lru_cache(256)
def pad(note, sec=4.0, hard=0.5, bright=0.35):
    """A warm synthesizer bed that slowly opens."""
    x = _saws(_hz(note), sec + 1.2, 6, .13) + _saws(_hz(note - 12), sec + 1.2, 3, .06) * .6
    lo = band(x, 60, 500 + 900 * bright, 2)
    hi = band(x, 500, 1500 + 6000 * bright, 2)
    t = _t(sec + 1.2)[:len(x)]
    return _norm((lo + hi * (.35 + .3 * np.sin(2 * math.pi * .11 * t + note))[:, None]) * _env(len(x), min(1.4, sec * .3), 1.2)[:, None], .3 + .3 * hard)


@functools.lru_cache(512)
def pluck(note, sec=1.8, hard=0.7, kind='guitar'):
    """A plucked string: 'guitar', 'harp', 'sitar' or 'bass'."""
    f = _hz(note)
    n = max(2, int(RATE / f))
    rnd = np.random.default_rng(int(note * 7))
    buf = rnd.uniform(-1, 1, n)
    soft = {'guitar': 2, 'harp': 3, 'sitar': 1, 'bass': 6}[kind]
    for _ in range(max(1, int(soft * (1.6 - hard)))):
        buf = .5 * (buf + np.roll(buf, 1))
    keep = {'guitar': .9965, 'harp': .9985, 'sitar': .999, 'bass': .998}[kind]
    rows = np.empty((int(sec * RATE / n) + 2, n))
    q = np.fft.rfft(buf - buf.mean())
    w = np.cos(math.pi * np.arange(len(q)) / n) * keep  # One trip along the string takes this from each partial.
    for i in range(len(rows)):
        rows[i] = np.fft.irfft(q * w ** i, n)
    x = rows.ravel()
    x = np.interp(np.arange(int(sec * RATE)) * (n * f / RATE), np.arange(len(x)), x)  # Exact tuning.
    t = np.arange(len(x)) / RATE
    if kind == 'sitar':
        x = np.tanh(x * 3 * (1 + .6 * np.exp(-t * 3))) * .5 + band(x, 1500, 7000) * 1.4 * (1 + .4 * np.sin(2 * math.pi * 3 * t))
    if kind in ('guitar', 'harp'):
        x = x + band(x, 90, 260) * .8
    x[-600:] *= np.linspace(1, 0, 600)
    return _norm(x * _env(len(x), .001, .08), .3 + .55 * hard)


@functools.lru_cache(256)
def epiano(note, sec=2.0, hard=0.6):
    """An electric piano, soft and bell-like."""
    f, t = _hz(note), _t(sec + .3)
    m = np.sin(2 * math.pi * f * 14 * t) * np.exp(-t * 9) * .35 * hard + np.sin(2 * math.pi * f * t) * np.exp(-t * 1.8) * (.7 + hard)
    x = np.sin(2 * math.pi * f * t + m) * np.exp(-t * (1.1 + note / 90))
    trem = .5 + .22 * np.sin(2 * math.pi * 4.6 * t)
    return _norm(np.stack([x * trem, x * (1 - trem)], 1) * _env(len(t), .003, .3)[:, None], .3 + .4 * hard)


@functools.lru_cache(256)
def bell(note, sec=3.0, hard=0.5):
    f, t = _hz(note), _t(sec)
    x = sum(np.sin(2 * math.pi * f * r * t) * a * np.exp(-t * d) for r, a, d in ((1, 1, 1.3), (2.0, .5, 2.2), (2.76, .45, 2.8), (4.1, .2, 4), (5.4, .22, 5.5), (8.93, .1, 9)))
    return _norm(x * _env(len(t), .001, .1), .2 + .5 * hard)


@functools.lru_cache(256)
def mallet(note, sec=0.9, hard=0.6):
    """Marimba."""
    f, t = _hz(note), _t(sec)
    x = np.sin(2 * math.pi * f * t) * np.exp(-t * 6) + .35 * np.sin(2 * math.pi * f * 3.93 * t) * np.exp(-t * 17) + .12 * np.sin(2 * math.pi * f * 9.6 * t) * np.exp(-t * 40)
    return _norm(x * _env(len(t), .001, .05), .3 + .5 * hard)


@functools.lru_cache(256)
def flute(note, sec=1.5, hard=0.5):
    f, t = _hz(note), _t(sec + .15)
    vib = 1 + .004 * np.minimum(1, t / .5) * np.sin(2 * math.pi * 5.3 * t)
    ph = 2 * math.pi * np.cumsum(f * vib * (1 - .03 * np.exp(-t * 30))) / RATE
    x = np.sin(ph) + .28 * np.sin(2 * ph) + .1 * np.sin(3 * ph) + band(_noise(len(t)), f * .9, f * 3.5) * (.06 + .3 * np.exp(-t * 28))
    return _norm(x * _env(len(t), .045, .14), .25 + .4 * hard)


@functools.lru_cache(256)
def bass(note, sec=0.5, hard=0.7, kind='round'):
    """'round' (finger), 'sub', 'saw' (synth) or 'acid'."""
    f, t = _hz(note), _t(sec + .06)
    if kind == 'sub':
        x = np.sin(2 * math.pi * f * t) + .15 * np.sin(4 * math.pi * f * t)
    elif kind == 'round':
        x = sum(np.sin(2 * math.pi * f * k * t) * np.exp(-t * (1.5 + k * 2.2)) / k ** 1.2 for k in range(1, 9)) + band(_noise(len(t)), 400, 2500) * np.exp(-t * 90) * .12
    else:
        s = _saws(f, sec + .06, 2, .05).mean(1)
        x = _sweep(np.concatenate([s, np.zeros(4096)]), (2400 * hard + 300, 500, 260) if kind == 'acid' else (1400 * hard + 200, 420, 300), 1.6)[:len(t)] * 2 + s * .12
        x = np.tanh(x * (3 if kind == 'acid' else 1.6))
        x += .7 * np.sin(2 * math.pi * f * t)
    return _norm(x * _env(len(t), .003, .05), .4 + .45 * hard)


@functools.lru_cache(512)
def lead(note, sec=0.3, hard=0.6):
    x = _saws(_hz(note), sec + .25, 5, .12)
    t = _t(sec + .25)[:len(x)]
    y = band(x, 200, 7000) * np.exp(-t * 7)[:, None] + band(x, 100, 1600) * np.exp(-t * 3)[:, None]
    return _norm(y * _env(len(x), .003, .2)[:, None], .25 + .45 * hard)


@functools.lru_cache(128)
def drum(kind='kick', hard=0.8):
    """'kick', 'house', 'snare', 'clap', 'hat', 'open', 'tom', 'crash', 'shaker', 'rim', 'taiko', 'boom', 'tabla', 'dha', 'tick'."""
    def tone(f0, f1, fall, die, sec=.8):
        t = _t(sec)
        return np.sin(2 * math.pi * (f1 * t + (f0 - f1) / fall * (1 - np.exp(-t * fall)))) * np.exp(-t * die), t
    if kind in ('kick', 'house', 'boom', 'taiko', 'tom'):
        a = {'kick': (160, 48, 32, 8, .5), 'house': (240, 50, 38, 6.5, .5), 'boom': (110, 32, 14, 1.7, 2.4), 'taiko': (170, 68, 26, 5.0, 1.3), 'tom': (220, 95, 20, 7, .7)}[kind]
        x, t = tone(*a)
        x = np.tanh(x * 1.7) + band(_noise(len(t)), *((1500, 6500) if kind in ('kick', 'house') else (250, 2400))) * np.exp(-t * (150 if kind != 'taiko' else 55)) * .45
        if kind == 'taiko':
            x += tone(330, 156, 30, 9, 1.3)[0] * .4
            return reverb(_norm(x), 'hall', .22) * (.4 + .55 * hard)
        return reverb(_norm(x), 'huge', .25) * (.4 + .5 * hard) if kind == 'boom' else _norm(x, .4 + .5 * hard)
    if kind in ('snare', 'rim'):
        x, t = tone(330, 185, 50, 17 if kind == 'snare' else 50, .45)
        x = x * .8 + band(_noise(len(t)), 1200, 9500) * (np.exp(-t * 17) * .9 if kind == 'snare' else np.exp(-t * 120))
    elif kind == 'clap':
        t = _t(.45)
        e = sum(np.where(t > d, np.exp(-(t - d) * 170), 0) for d in (0, .011, .021)) + np.where(t > .03, np.exp(-(t - .03) * 19), 0) * .8
        x = band(_noise(len(t)), 800, 5500) * e
    elif kind in ('hat', 'open', 'shaker', 'tick'):
        t = _t({'open': .5, 'shaker': .14}.get(kind, .12))
        metal = sum(np.sign(np.sin(2 * math.pi * f * t)) for f in (3051, 4170, 5231, 6413, 7819, 9127)) / 6
        x = band(metal * .6 + _noise(len(t)), 6500, 16000) * (np.exp(-t * {'open': 9, 'tick': 95}.get(kind, 48)) if kind != 'shaker' else np.sin(np.pi * t / .14) ** 2)
        return _norm(x, .15 + .35 * hard)
    elif kind == 'crash':
        t = _t(2.8)
        x = band(_noise(len(t)), 2500, 15000) * np.exp(-t * 1.9) + band(_noise(len(t)), 5000, 12000) * np.exp(-t * 14)
        return _norm(np.stack([x, np.roll(x, 331)], 1), .2 + .4 * hard)
    else:  # tabla: na (high ring), dha (high ring over a sliding low drum)
        t = _t(.8)
        x = sum(np.sin(2 * math.pi * 294 * k * t) * a * np.exp(-t * d) for k, a, d in ((1, .5, 13), (2, 1, 8), (3, .6, 11), (4, .3, 16))) + band(_noise(len(t)), 1500, 6000) * np.exp(-t * 130) * .5
        if kind == 'dha':
            x = x * .7 + np.sin(2 * math.pi * (78 * t + 1.6 * np.minimum(t * 5, 1) ** 2)) * np.exp(-t * 5) * 1.5
        return _norm(x, .3 + .5 * hard)
    return _norm(x, .3 + .55 * hard)

# ---------------------------------------------------------------- whole pieces of music

SCALES = {'minor': (0, 2, 3, 5, 7, 8, 10), 'major': (0, 2, 4, 5, 7, 9, 11), 'dorian': (0, 2, 3, 5, 7, 9, 10), 'phrygian': (0, 1, 3, 5, 7, 8, 10), 'lydian': (0, 2, 4, 6, 7, 9, 11), 'bhairav': (0, 1, 4, 5, 7, 8, 11), 'yaman': (0, 2, 4, 6, 7, 9, 11)}
STYLES = {  # beats a minute, scale, root, chord roots as scale steps (one bar each)
    'epic': (100, 'minor', 50, (0, 5, 2, 6)), 'calm': (72, 'major', 53, (0, 4, 5, 3)), 'piano': (76, 'major', 48, (0, 4, 5, 3, 0, 4, 3, 3)), 'sad': (66, 'minor', 50, (0, 5, 3, 4)),
    'happy': (118, 'major', 55, (0, 4, 5, 3)), 'corporate': (112, 'major', 50, (0, 4, 5, 3)), 'lofi': (80, 'dorian', 50, (0, 3, 6, 2)), 'house': (124, 'minor', 45, (0, 5, 2, 6)), 'synthwave': (104, 'minor', 45, (0, 5, 2, 6)),
    'trap': (140, 'phrygian', 45, (0, 0, 1, 0)), 'tense': (90, 'phrygian', 45, (0, 0, 1, 0)), 'horror': (60, 'phrygian', 38, (0, 1)), 'ambient': (60, 'lydian', 50, (0, 4, 1, 4)), 'space': (60, 'lydian', 45, (0, 1)),
    'indian': (92, 'bhairav', 50, (0, 0, 3, 0)), 'indian calm': (70, 'yaman', 50, (0,)), 'folk': (104, 'major', 55, (0, 3, 0, 4)), 'action': (138, 'minor', 45, (0, 0, 5, 6)),
    'ballad': (84, 'minor', 50, (0, 5, 2, 6, 3, 5, 4, 0))}


def music(style, length, bpm=None, root=None, hits=(), build=None, seed=1, swing=None, melody=True):
    """An original piece in a style (see STYLES), exactly `length` long, that starts, grows and ends.
    hits: seconds where a big accent must land, such as the main cuts. build: [(second, energy 0-1), ...]; by default it
    grows to a peak at 80% and then closes. Returns (stereo samples, beat times)."""
    if style not in STYLES:
        raise ValueError(f'no style "{style}"; there are: {", ".join(STYLES)}')
    b0, scale, r0, prog = STYLES[style]
    bpm, root, sc = bpm or b0, root if root is not None else r0, SCALES[scale]
    beat, bar = 60 / bpm, 240 / bpm
    rnd = np.random.default_rng(seed)
    curve = build or ((0, .30), (length * .30, .55), (length * .60, .80), (length * .80, 1.0), (max(length * .8 + .01, length - bar), .9), (length, .35))
    xs, ys = zip(*curve)

    def power(at):
        return float(np.interp(at, xs, ys))

    def note(step, octave=0):
        return root + 12 * (octave + step // 7) + sc[step % 7]

    def chord(i, size=3):
        s = prog[i % len(prog)]
        return [note(s + 2 * k) for k in range(size)]
    m = Mix(length + 6)
    bars = math.ceil(length / bar)
    push = swing if swing is not None else {'lofi': .16, 'folk': .06}.get(style, 0)
    # A tune: a short idea that is answered, repeated and varied, on strong notes of the chord.
    idea = [(p, int(rnd.choice((0, 1, 2, 4, 4, 5))), d) for p, d in (((0, 1.5), (1.5, .5), (2, 1), (3, 1)) if rnd.random() < .5 else ((0, 1), (1, .5), (1.5, 1.5), (3, 1)))]

    def tune(play, i, gain, octave=1, pan=0.1, every=1):
        if not melody or i % every:
            return
        s = prog[i % len(prog)]
        for p, st, d in idea:
            st2 = st + (0 if i % 4 < 2 else int(rnd.integers(-1, 2)))
            if i % 4 == 3 and p >= 2:
                st2 = 0 if p > 2 else 1
            m.add(play(note(s + st2, octave), d * beat * .95, .55 + .2 * (p == 0)), i * bar + p * beat, gain, pan, bus='music wet')
    for i in range(bars):
        at, e, ch = i * bar, power(i * bar), chord(i)
        last = i == bars - 1

        def low(n):
            return n - 12

        def step(k, of=16):
            return at + k * bar / of + (push * beat / 2 if of == 16 and k % 4 == 2 else 0)

        def beatline(kind, where, gain, pan=0.0, of=16):
            for k in where:
                if step(k, of) < length - .05:
                    m.add(drum(kind, round(.55 + .4 * float(rnd.random()), 1)), step(k, of), gain, pan, bus='drums')
        if style in ('epic', 'action'):
            for n in ch + [low(ch[0])]:
                m.add(strings(n, bar * 1.05, round(.4 + .5 * e, 1)), at, .20 + .14 * e, (n % 5 - 2) * .18, bus='music wet')
            if e > .45:
                pat = (0, 0, 7, 0, 0, 7, 0, 3) if style == 'action' else (0, 7, 12, 7)
                for k in range(16):
                    m.add(strings(ch[0] + pat[k % len(pat)], beat * .25, round(.5 + .3 * (k % 4 == 0), 1), True), step(k), .20 * e, -.3, bus='music')
            if e > .6:
                for n in (low(ch[0]), low(ch[0]) + 7):
                    m.add(brass(n, bar * .9, round(e, 1)), at, .26 * e, .15, bus='music wet')
                m.add(choir(ch[1] + 12, bar, .6), at, .16 * e, 0, bus='music wet')
            if e > .4:
                beatline('taiko', (0, 6, 8, 14) if style == 'epic' else (0, 3, 6, 8, 11, 14), .50 * e)
            if e > .75:
                beatline('taiko', (2, 4, 10, 12, 15), .24 * e, .3)
                beatline('hat', range(0, 16, 2), .10)
            tune(lambda n, d, h: brass(n, d, .8) if e > .8 else strings(n, d, .7), i, .22 * e + .06)
        elif style in ('piano', 'sad', 'calm'):
            arp = (0, 2, 4, 7, 9, 7, 4, 2)
            s0 = prog[i % len(prog)]
            for k in range(8):
                if not last or k == 0:
                    m.add(piano(note(s0 + arp[k] * (1 if k else 0)), beat * 1.6, round(.35 + .25 * e + .1 * (k % 4 == 0), 1)), at + k * beat / 2 + rnd.normal(0, .006), .42, -.12, bus='music wet')
            m.add(piano(low(ch[0]), bar, .5), at, .5, -.2, bus='music wet')
            if e > .45:
                for n in ch:
                    m.add(strings(n, bar * 1.1, .4), at, .13 * e, .25, bus='music wet')
            tune(lambda n, d, h: piano(n, d * 1.3, h), i, .5)
        elif style in ('happy', 'corporate', 'folk'):
            for k in ((0, 3, 6, 8, 11, 14) if style != 'corporate' else range(0, 16, 2)):
                for q, n in enumerate(ch):
                    m.add(pluck(n + (12 if style == 'corporate' and q == 0 else 0), beat * .9, round(.5 + .2 * (k % 8 == 0), 1)), step(k) + q * .009, .20, .3 - .2 * q, bus='music')
            for k in (0, 6, 8, 14):
                m.add(bass(low(ch[0]), beat * .45), step(k), .38, bus='music')
            if e > .4:
                beatline('kick', (0, 8), .55)
                beatline('clap', (4, 12), .30 * e)
                beatline('shaker', range(0, 16, 2), .14, .3)
            if style == 'happy':
                for k in (2, 6, 10, 14):
                    m.add(mallet(ch[(k // 4) % 3] + 12, .5), step(k), .24, -.35, bus='music')
            if e > .7:
                for n in ch:
                    m.add(pad(n, bar, .5), at, .16, bus='music wet')
            tune((lambda n, d, h: bell(n, d + .8, h)) if style == 'corporate' else (lambda n, d, h: flute(n, d, h)) if style == 'folk' else (lambda n, d, h: mallet(n + 12, d, h)), i, .26)
        elif style == 'ballad':   # A love song: picked guitar, low strings, a bamboo flute, hand drums.
            for k in range(8 if e < .45 else 16):
                g = 8 if e < .45 else 16
                n = (low(ch[0]), ch[1], ch[2], ch[0] + 12, ch[2], ch[1], ch[0] + 12, ch[2])[k % 8]
                if not last or k == 0:
                    m.add(pluck(n, beat * 1.8, round(.34 + .16 * e + .12 * (k % 4 == 0), 1)), at + k * bar / g + rnd.normal(0, .005), .30 if g == 8 else .24, -.22 + .1 * (k % 3), bus='music wet')
            for n in [low(ch[0])] + (ch if e > .4 else []):
                m.add(strings(n, bar * 1.12, .4), at, .10 + .11 * e, (n % 5 - 2) * .16, bus='music wet')
            if e > .55:
                m.add(bass(low(ch[0]), beat * 1.4), at, .34, bus='music')
                m.add(bass(low(ch[0]), beat * .8), step(10), .28, bus='music')
                beatline('dha', (0, 10), .30 * e, -.1)
                beatline('tabla', (3, 4, 7, 8, 12, 14), .22 * e, .2)
                beatline('shaker', range(0, 16, 2), .09, .35)
            if e > .85:
                beatline('kick', (0, 8), .30)
                m.add(choir(ch[2], bar, .5), at, .10 * e, .1, bus='music wet')
            tune(lambda n, d, h: flute(n, d * 1.15, h), i, .20 + .08 * e, 1, -.05)
        elif style == 'lofi':
            seven = chord(i, 5)
            for k in (0, 7) if i % 2 else (0, 10):
                for n in seven[1:]:
                    m.add(epiano(n, beat * 1.7, .45), step(k) + rnd.random() * .012, .24, bus='music')
            for k in (0, 7, 10):
                m.add(bass(low(seven[0]), beat * .8, .6), step(k), .42, bus='music')
            if e > .35:
                beatline('kick', (0, 7, 10), .62)
                beatline('snare', (4, 12), .30)
                beatline('hat', range(0, 16, 2), .15, .25)
            tune(lambda n, d, h: epiano(n, d, .5), i, .22, every=2)
        elif style in ('house', 'synthwave'):
            if e > .35:
                beatline('house', (0, 4, 8, 12), .78)
            if e > .5:
                beatline('clap' if style == 'house' else 'snare', (4, 12), .34)
                beatline('open', (2, 6, 10, 14), .16, .2)
            for k in range(16) if style == 'synthwave' else (2, 3, 6, 7, 10, 11, 14, 15):
                m.add(bass(low(ch[0]), beat * .22, round(.4 + .4 * e, 1), 'saw'), step(k), .34, bus='pump')
            for n in ch + [ch[0] + 12]:
                m.add(pad(n, bar, .5, round(.2 + .5 * e, 1)), at, .20, bus='pump')
            for k in range(16):
                if e > .45 and (k * 5) % 16 < 11:
                    m.add(lead(ch[k % 3] + 12 * (1 + (k // 3) % 2), beat * .2, .5), step(k), .15 * e, .5 * math.sin(k), bus='echo')
            tune(lambda n, d, h: lead(n, d, .7), i, .20 * e, 1, every=2)
        elif style == 'trap':
            m.add(bass(low(ch[0]), beat * 1.6, .9, 'sub'), at, .62, bus='music')
            m.add(bass(low(ch[0]), beat * .8, .9, 'sub'), step(10), .55, bus='music')
            beatline('kick', (0, 5, 10), .75)
            beatline('clap', (8,), .42)
            beatline('hat', [k for k in range(32) if k % 2 == 0 or (i % 2 and k > 25)], .16, .2, 32)
            for k in (0, 3, 6, 8, 11):
                m.add(bell(ch[k % 3] + 12, .9, .4), step(k), .22, -.3, bus='music wet')
        elif style in ('tense', 'horror'):
            m.add(pad(low(ch[0]), bar * 1.1, .6, .1), at, .42, bus='music wet')
            m.add(strings(ch[0] + 12, bar * 1.1, .3), at, .08 + .10 * e, .4, bus='music wet')
            m.add(strings(ch[0] + 13, bar * 1.1, .3), at, .05 + .14 * e, -.4, bus='music wet')
            if style == 'tense':
                for k in range(0, 16, 2 if e < .6 else 1):
                    m.add(strings(low(ch[0]) + (0 if k % 8 else 12), beat * .2, .5, True), step(k), .22 * e, bus='music')
                beatline('tick', range(0, 16, 4), .28)
                beatline('boom', (0,), .30 * e)
            elif rnd.random() < .7:
                m.add(piano(ch[0] + int(rnd.choice((24, 25, 30))), 3, .3), at + float(rnd.random()) * bar * .6, .3, float(rnd.uniform(-.6, .6)), bus='music wet')
        elif style in ('ambient', 'space'):
            for n in chord(i, 4) + [low(ch[0])]:
                m.add(pad(n, bar * 1.5, .5, round(.15 + .3 * e, 1)), at, .22, (n % 5 - 2) * .2, bus='music wet')
            for _ in range(2 + int(3 * e)):
                m.add(bell(chord(i, 5)[int(rnd.integers(0, 5))] + 12, 3, .3), at + float(rnd.random()) * bar, .13, float(rnd.uniform(-.7, .7)), bus='echo')
        else:  # indian: drone, sitar, tabla
            for k, n in enumerate((root + 7 - 12, root, root, root - 12)):
                m.add(pluck(n, 3.5, .5, 'sitar'), at + k * beat, .17, (-.4, .4, .2, -.1)[k], bus='music wet')
            s0 = prog[i % len(prog)]
            line = [0, 1, 2, 3, 4, 3, 2, 1] if i % 4 < 2 else [4, 5, 6, 7, 6, 5, 4, 2]
            for k in range(8 if e > .5 else 4):
                g = 8 if e > .5 else 4
                if rnd.random() < .85:
                    m.add(pluck(note(s0 + line[k * 8 // g] + int(rnd.integers(0, 2)), 1), beat * 1.3, round(.4 + .4 * e, 1), 'sitar'), at + k * bar / g, .30, .15, bus='music wet')
            if e > .35 and style == 'indian':
                beatline('dha', (0, 6, 8), .42)
                beatline('tabla', (2, 4, 10, 12, 14, 15) if e > .6 else (4, 12), .28, .25)
            tune(lambda n, d, h: flute(n, d, h), i, .24, every=2)
    for h in hits:
        m.add(drum('boom', .9), h, .85, bus='drums')
        m.add(drum('crash', .7), h, .28, bus='drums')
        if style in ('epic', 'action', 'tense'):
            m.add(brass(root - 12, .9, 1.0), h, .35, bus='music wet')
    end = min(length - .02, bars * bar)
    x = m.blend({'music wet': ('hall', .34), 'drums': ('room', .12), 'echo': ('plate', .25), 'music': ('room', .10), 'pump': ('room', .05)},
                pump=[k * beat for k in range(int(length / beat))] if style in ('house', 'synthwave') else ())
    n = int(length * RATE)
    x = x[:n]
    f = min(n, int(min(1.8, length * .18) * RATE))
    x[-f:] *= (np.cos(np.linspace(0, math.pi / 2, f)) ** 1.3)[:, None]
    if style == 'lofi':
        x = band(x, 40, 7500) + (band(_noise(n), 1000, 6000) * .0025 + (_r.random(n) > .99985) * _noise(n) * .05)[:, None]
    x = compress(balance(_norm(x)), -16, 2.2)
    return limit(x / max(1e-9, np.percentile(np.abs(x), 99.8)) * .8, .89), [k * beat for k in range(int(end / beat) + 1)]

# ---------------------------------------------------------------- places

def _wide(make, sec):
    return np.stack([make(sec), make(sec)], 1)


def place(kind, sec=10.0):
    """The sound of a place, wide and never looping: 'rain', 'storm', 'sea', 'stream', 'wind', 'forest', 'night', 'city', 'cafe',
    'crowd', 'fire', 'room', 'underwater', 'spaceship', 'train', 'desert', 'office'."""
    n = int(sec * RATE)
    t = _t(sec)[:n]

    def slow(speed, lo=.4, hi=1.0):
        k = max(4, int(sec * speed) + 4)
        return np.interp(t, np.linspace(0, sec, k), _r.uniform(lo, hi, k))

    def drops(rate, low, high, die, gain=1.0):
        x = np.zeros(n + 4000)
        k = np.arange(1600) / RATE
        for _ in range(int(rate * sec)):
            f, i = _r.uniform(low, high), int(_r.integers(0, n))
            x[i:i + 1600] += np.sin(2 * math.pi * f * k * (1 + 2 * k)) * np.exp(-k * die) * _r.random() ** 3 * gain
        return x[:n]

    def chirps(count, base):
        x = np.zeros((n, 2))
        for _ in range(count):
            at, f, p = _r.uniform(0, max(.1, sec - 1)), base * _r.uniform(.8, 1.4), _r.random()
            g = _r.uniform(.15, .8)
            for j in range(int(_r.integers(2, 7))):
                d = _r.uniform(.05, .13)
                k = _t(d)
                s = np.sin(2 * math.pi * (f * k + f * _r.uniform(-.8, .8) * k * k / d * .5 + 18 * np.sin(2 * math.pi * 28 * k) / 28)) * np.sin(math.pi * k / d) ** 2 * g
                i = int((at + j * d * 1.5) * RATE)
                s = s[:max(0, n - i)]
                x[i:i + len(s)] += s[:, None] * np.array([1 - p, p])
        return reverb(x, 'open', .4)[:n]
    if kind in ('rain', 'storm'):
        x = _wide(lambda s: band(_noise(n), 500, 9000, 2) * .20 * slow(.7, .75, 1) + band(_noise(n), 90, 500) * .16 + drops(160, 1500, 5200, 260, .35), sec)
        if kind == 'storm':
            x = x * 1.3 + place('wind', sec)[:n] * .8
            for a in np.arange(_r.uniform(.5, 3), sec, 7.5):
                m = thunder()
                i = int(a * RATE)
                m = m[:n - i]
                x[i:i + len(m)] += m * _r.uniform(.6, 1.1)
    elif kind == 'sea':
        def wave_(s):
            y = np.zeros(n)
            for p, off in ((7.3, _r.uniform(0, 3)), (9.1, _r.uniform(0, 5))):
                k = ((t + off) % p) / p
                y += band(_noise(n), 130, 5200, 2) * np.where(k < .38, (k / .38) ** 2.4, np.exp(-(k - .38) * 6)) * .7
            return y + band(_noise(n), 40, 260) * .25 * slow(.3)
        x = _wide(wave_, sec)
    elif kind == 'stream':
        x = _wide(lambda s: band(_noise(n), 350, 2600, 2) * .22 * slow(4, .7, 1) + drops(110, 450, 1500, 60, .28), sec)
    elif kind in ('wind', 'desert'):
        x = _wide(lambda s: _sweep(np.pad(_noise(n), (0, 4096)), _r.uniform(230, 720, max(3, int(sec / 1.3))), .7)[:n] * slow(.6, .25, 1) + band(_noise(n), 40, 200) * .3 * slow(.4), sec)
    elif kind == 'forest':
        x = place('wind', sec)[:n] * .10 + chirps(int(sec * 1.3) + 1, 3400) * .35 + chirps(int(sec * .35) + 1, 2100) * .3
    elif kind == 'night':
        c = lambda s: sum(np.sin(2 * math.pi * f * t) * (np.sin(2 * math.pi * r * t + p) > .2) * (np.sin(2 * math.pi * .9 * t + p) > -.3) * a for f, r, p, a in ((4350, 31, _r.uniform(0, 6), .06), (4810, 27, _r.uniform(0, 6), .05), (3900, 38, _r.uniform(0, 6), .035)))
        x = np.stack([band(c(0), 2500, 9000), band(c(1), 2500, 9000)], 1) + place('wind', sec)[:n] * .12
    elif kind in ('city', 'train'):
        x = _wide(lambda s: band(_noise(n), 35, 420, 2) * .5 * slow(.5, .6, 1) + band(_noise(n), 400, 2500) * .05 * slow(1), sec)
        if kind == 'city':
            for _ in range(int(sec / 2.2) + 1):
                m, i = pass_by(_r.uniform(2.5, 4.5)), int(_r.uniform(-1, sec) * RATE)
                m = m[max(0, -i):]
                i = max(0, i)
                m = m[:n - i]
                x[i:i + len(m)] += m * _r.uniform(.15, .5)
        else:
            for a in np.arange(.2, sec, .92):
                for d in (0, .16):
                    m, i = drum('tom', .5) * .35, int((a + d) * RATE)
                    m = m[:max(0, n - i)]
                    x[i:i + len(m)] += m[:, None]
    elif kind in ('crowd', 'cafe'):
        def talk(s):
            y = np.zeros(n)
            for _ in range(16 if kind == 'crowd' else 9):
                f = _r.uniform(95, 230)
                v = np.sign(np.sin(2 * math.pi * f * t * 1 + 3 * np.sin(2 * math.pi * _r.uniform(.3, .8) * t))) * .5 + _noise(n) * .15
                k = np.interp(t, np.linspace(0, sec, int(sec * 5) + 4), np.clip(_r.normal(.25, .6, int(sec * 5) + 4), 0, 1))
                y += band(v, _r.uniform(280, 520), _r.uniform(900, 2400)) * k
            return y * .1
        x = reverb(_wide(talk, sec), 'room', .55)[:n]
        if kind == 'cafe':
            for _ in range(int(sec * .9)):
                m, i = bell(int(_r.integers(94, 108)), .25, .3) * _r.uniform(.05, .2), int(_r.integers(0, n))
                m = m[:n - i]
                x[i:i + len(m)] += m[:, None] * np.array([_r.random(), _r.random()])
    elif kind == 'fire':
        x = _wide(lambda s: band(_noise(n), 60, 500) * .22 * slow(5, .5, 1) + band((_r.random(n) > .9996) * _noise(n) * 14, 700, 8000) * .9 + band(_noise(n), 1500, 6000) * .035 * slow(6), sec)
    elif kind == 'underwater':
        x = _wide(lambda s: band(_noise(n), 30, 330) * .6 * slow(.4) + drops(7, 180, 620, 18, .5), sec)
    elif kind == 'spaceship':
        x = _wide(lambda s: sum(np.sin(2 * math.pi * f * t + _r.uniform(0, 6)) * a for f, a in ((48, .4), (72.3, .2), (96.6, .12), (143, .05))) + band(_noise(n), 60, 700) * .12 * slow(.4), sec)
    elif kind in ('room', 'office'):
        x = _wide(lambda s: band(_noise(n), 60, 900, 2) * .05 + np.sin(2 * math.pi * 100 * t) * .004, sec)
        if kind == 'office':
            for _ in range(int(sec * 5)):
                m, i = click(.5) * _r.uniform(.05, .3), int(_r.integers(0, n))
                m = m[:n - i]
                x[i:i + len(m)] += m[:, None] * np.array([.8, .3])
    else:
        raise ValueError(f'no place "{kind}"')
    f = min(n // 2, int(.4 * RATE))
    x[:f] *= np.linspace(0, 1, f)[:, None]
    x[-f:] *= np.linspace(1, 0, f)[:, None]
    x = np.tanh(x * (.5 / max(np.percentile(np.abs(x), 99.5), 1e-6)))
    return x * {'room': .10, 'office': .25, 'forest': .5, 'night': .45}.get(kind, .6)

# ---------------------------------------------------------------- effects

def whoosh(sec=0.7, peak=0.6, pitch=(300, 2600, 500), across=0.8):
    """Air rushing by, from one side to the other; loudest at `peak` (0-1): add it with peak_at=peak to put that moment on a cut."""
    t = _t(sec) / sec
    env = np.where(t < peak, (t / peak) ** 2.6, np.exp(-(t - peak) * 7))
    x = _sweep(_noise(len(t)), pitch, .9) * env + band(_noise(len(t)), 40, 160) * env * 2
    p = (np.clip((t - peak) * 2.2, -1, 1) * across + 1) / 2
    return _norm(np.stack([x * np.cos(p * math.pi / 2), x * np.sin(p * math.pi / 2)], 1), .7)


def impact(sec=2.2, pitch=52, grit=0.5, space='hall'):
    """A deep cinematic hit with a cracking front."""
    t = _t(sec)
    body = np.sin(2 * math.pi * (pitch * t + 5.5 * (1 - np.exp(-t * 24)))) * np.exp(-t * 3.2)
    front = band(_noise(len(t)), 900, 9000) * np.exp(-t * 55) * grit + band(_noise(len(t)), 180, 900) * np.exp(-t * 20) * grit
    rumble = band(_noise(len(t)), 25, 120) * np.exp(-t * 2.2) * 3.2
    return _norm(reverb(np.tanh(1.8 * (body + front + rumble * .5)), space, .30))


def riser(sec=2.0, low=160, high=2600):
    """Tension that climbs and stops dead at its end: add it with peak_at=1."""
    t = _t(sec) / sec
    f = low * (high / low) ** (t ** 1.4)
    tone = sum(np.sin(2 * math.pi * np.cumsum(f * k) / RATE) / (i + 2) for i, k in enumerate((.5, 1, 1.007, 1.5)))
    trem = 1 + .5 * np.sin(2 * math.pi * np.cumsum(4 + 16 * t) / RATE)
    x = (tone * .5 * trem + _sweep(_noise(len(t)), (low * 2, high * 2), .7) * 1.6) * t ** 2.2
    return _norm(chorus(x), .7)


def reverse(x):
    """A sound that swells backwards into its first moment, such as reverse(drum('crash'))."""
    return np.asarray(x)[::-1].copy()


def shimmer(sec=1.6, base=1400):
    """Sparks and magic: many small bells at random."""
    out = np.zeros((int(sec * RATE), 2))
    for _ in range(int(46 * sec)):
        at, p = int(len(out) * _r.random() ** 1.6 * .85), _r.random()
        t = np.arange(len(out) - at) / RATE
        f = base * 2 ** (_r.choice([0, 2, 4, 7, 9, 12, 14, 19]) / 12) * (1 + _r.normal(0, .004))
        out[at:] += (np.sin(2 * math.pi * f * t) * np.exp(-t * _r.uniform(6, 16)) * _r.uniform(.2, 1))[:, None] * np.array([1 - p, p])
    return _norm(reverb(out, 'hall', .45), .5)


def crackle(sec=1.2):
    """Electric fire."""
    n = int(sec * RATE)
    x = _noise(n) * (_r.random(n) > .985) * np.abs(_noise(n))
    return _norm(band(x, 900, 9000) + .25 * band(_noise(n), 60, 240) * (1 + np.sin(2 * math.pi * 47 * _t(sec)))[:n], .5)


def thunder(sec=5.0):
    t = _t(sec)
    e = sum(np.where(t > d, np.exp(-(t - d) * r), 0) * a for d, r, a in ((0, 9, 1), (.18, 3, .7), (.7, 1.6, .55), (1.5, 1.1, .4)))
    x = band(_noise(len(t)), 25, 240) * e * 3 + band(_noise(len(t)), 300, 4000) * np.exp(-t * 14) * .5
    return _norm(reverb(np.tanh(x), 'huge', .35), .85)


def explosion(sec=3.0):
    t = _t(sec)
    x = band(_noise(len(t)), 30, 900) * np.exp(-t * 3) * 2 + np.sin(2 * math.pi * (34 * t + 4 * (1 - np.exp(-t * 14)))) * np.exp(-t * 2.4) * 1.6 + band(_noise(len(t)), 1000, 9000) * np.exp(-t * 22)
    debris = band((_r.random(len(t)) > .9992) * _noise(len(t)) * 12, 900, 7000) * np.exp(-((t - .8) ** 2) * 2)
    return _norm(reverb(np.tanh(x * 1.6) + debris * .4, 'huge', .3))


def heartbeat(pitch=52):
    x = np.zeros((int(.95 * RATE), 2))
    for at, g, p in ((0, 1, pitch), (.25, .7, pitch * 1.12)):
        t = _t(.4)
        s = np.sin(2 * math.pi * (p * t + 1.2 * (1 - np.exp(-t * 40)))) * np.exp(-t * 14) * g
        i = int(at * RATE)
        x[i:i + len(s)] += s[:, None]
    return _norm(x, .9)


def step(ground='stone', hard=0.6):
    """One footstep on 'stone', 'wood', 'grass', 'gravel', 'sand', 'snow', 'metal' or 'water'."""
    t = _t(.32)
    low, high, die, grain, tone = {'stone': (500, 6500, 55, 0, 0), 'wood': (140, 1700, 40, 0, 160), 'grass': (900, 6500, 22, .5, 0), 'gravel': (900, 9000, 18, 1, 0), 'sand': (400, 3600, 20, .7, 0), 'snow': (700, 4200, 15, .9, 0), 'metal': (600, 7500, 26, 0, 520), 'water': (300, 4200, 12, .3, 380)}[ground]
    x = band(_noise(len(t)), low, high) * np.exp(-t * die * _r.uniform(.85, 1.15))
    if grain:
        x = x * (1 - grain) + band(_noise(len(t)) * (_r.random(len(t)) > .97) * 5, low, high) * np.exp(-((t - .06) ** 2) * 220) * grain * 2
    if tone:
        x += np.sin(2 * math.pi * tone * _r.uniform(.95, 1.05) * t) * np.exp(-t * 28) * .35
    x += np.sin(2 * math.pi * 75 * t) * np.exp(-t * 45) * .5
    toe = np.roll(x, int(.085 * RATE)) * .45
    toe[:int(.085 * RATE)] = 0
    return _norm(x + toe, .25 + .45 * hard)


def steps(sec, ground='stone', pace=1.9, hard=0.6):
    """Walking: `pace` steps a second. world.act() at normal speed walks about 1.9 a second and runs 2.7."""
    out = np.zeros((int(sec * RATE), 2))
    for i, at in enumerate(np.arange(0, sec - .3, 1 / pace)):
        x, k = step(ground, hard * _r.uniform(.8, 1.1)), int((at + _r.normal(0, .008) + .01) * RATE)
        x = x[:len(out) - k]
        out[k:k + len(x)] += x[:, None] * np.array([.75, .55] if i % 2 else [.55, .75])
    return out


def click(hard=0.7):
    t = _t(.05)
    return _norm(band(_noise(len(t)), 1800, 9000) * (np.exp(-t * 700) + .5 * np.where(t > .012, np.exp(-(t - .012) * 500), 0)) + np.sin(2 * math.pi * 2300 * t) * np.exp(-t * 300) * .3, .2 + .5 * hard)


def typing(sec=2.0, speed=8.0):
    out = np.zeros(int(sec * RATE))
    at = .02
    while at < sec - .1:
        x, i = click(_r.uniform(.3, .8)) * _r.uniform(.5, 1), int(at * RATE)
        out[i:i + len(x)] += x[:len(out) - i]
        at += max(.05, _r.normal(1 / speed, .35 / speed))
    return out


def pop_(pitch=480):
    """A round bubble pop for things that appear in motion graphics."""
    t = _t(.16)
    return _norm(np.sin(2 * math.pi * (pitch * t + pitch * 2.2 * t * t)) * np.exp(-t * 26) * _env(len(t), .002, .02), .6)


def ding(note=84):
    return _norm(reverb(bell(note, 1.6, .6), 'plate', .2), .5)


def swish(sec=.28):
    return whoosh(sec, .45, (900, 5200, 1800), .5) * .7


def door(shut=True):
    t = _t(1.1)
    x = band(_noise(len(t)), 70, 700) * np.exp(-t * 15) * 2 + np.sin(2 * math.pi * 82 * t) * np.exp(-t * 13) if shut else np.sin(2 * math.pi * np.cumsum(260 + 90 * np.sin(2 * math.pi * 2.3 * t) + 35 * _r.normal(0, 1, len(t)).cumsum() / 400) / RATE) * _env(len(t), .2, .4) * .25
    k = int(.03 * RATE) if shut else int(.05 * RATE)
    c = click(1)
    x[k:k + len(c)] += c * .5
    return _norm(reverb(x, 'room', .3), .75)


def glass_break():
    out = np.zeros((int(1.8 * RATE), 2))
    for _ in range(90):
        at, p = _r.random() ** 2.2 * .9, _r.random()
        i = int(at * RATE)
        t = np.arange(min(len(out) - i, int(.4 * RATE))) / RATE
        out[i:i + len(t)] += (np.sin(2 * math.pi * _r.uniform(2200, 9500) * t) * np.exp(-t * _r.uniform(14, 60)) * _r.random() * np.exp(-at * 2))[:, None] * np.array([1 - p, p])
    x = band(_noise(len(out)), 2500, 14000) * np.exp(-np.arange(len(out)) / RATE * 26)
    return _norm(reverb(out + x[:, None] * 2, 'room', .2), .8)


def engine(sec=3.0, revs=(30, 85), rough=0.5):
    """A motor whose speed follows `revs` (firings a second)."""
    t = _t(sec)
    f = np.interp(t / sec, np.linspace(0, 1, len(revs)), revs) * (1 + .01 * np.interp(t, np.linspace(0, sec, int(sec * 14) + 2), _r.normal(0, 1, int(sec * 14) + 2)))
    ph = np.cumsum(f) / RATE
    x = sum(np.sin(2 * math.pi * ph * k + k) * a for k, a in ((.5, .5), (1, 1), (1.5, .4), (2, .7), (3, .45), (4, .3), (6, .18)))
    x = np.tanh(x * (1 + rough)) + band(_noise(len(t)), 200, 2600) * (.25 + .6 * (ph % 1 < .3)) * rough * .5
    return _norm(chorus(band(x, 35, 3200, 2)) * _env(len(t), .06, .3)[:, None], .7)


def pass_by(sec=3.0, speed=14.0, revs=62):
    """A vehicle that comes, passes in the middle, and goes: it turns lower as it leaves, and crosses from left to right."""
    t = _t(sec) - sec / 2
    d = np.sqrt((t * speed) ** 2 + 16)
    f = revs / (1 + (t * speed) * speed / d / 343)
    ph = np.cumsum(f) / RATE
    x = np.tanh(sum(np.sin(2 * math.pi * ph * k) / k ** .8 for k in (1, 2, 3, 4, 6))) * .5 + band(_noise(len(t)), 180, 2800) * .8
    x = x * (4 / d) ** 1.5 * _env(len(t), sec * .2, sec * .2)
    p = (np.clip(t * speed / 14, -1, 1) + 1) / 2
    return _norm(np.stack([x * np.cos(p * math.pi / 2), x * np.sin(p * math.pi / 2)], 1), .7)


def laser():
    t = _t(.5)
    return _norm(echo(np.tanh(np.sin(2 * math.pi * (300 * t + 3200 / 16 * (1 - np.exp(-t * 16)))) * 2) * np.exp(-t * 9), .11, .35, .35), .5)


def glitch(sec=.35):
    n = int(sec * RATE)
    k = max(1, n // 1400)
    x = np.concatenate([(_noise(1400) if _r.random() < .4 else np.sign(np.sin(2 * math.pi * _r.uniform(120, 3500) * _t(1400 / RATE + .001)[:1400]))) * (_r.random() > .25) for _ in range(k)])
    return _norm(np.round(x * 6) / 6, .45)

# ---------------------------------------------------------------- voices

def _made(what, prompt, sec, more):
    """Ask `kit.py hear` or `score` once and keep the answer."""
    import hashlib
    here = os.path.dirname(os.path.abspath(__file__))
    args = [what, prompt, '--seconds', str(sec), *(str(m) for m in more)]
    path = os.path.join(tempfile.gettempdir(), 'studio-' + hashlib.sha1('|'.join(args).encode()).hexdigest()[:16] + '.wav')
    if not os.path.exists(path):
        done = subprocess.run([sys.executable, os.path.join(here, 'kit.py'), *args, '--out', path])
        if done.returncode or not os.path.exists(path):
            raise RuntimeError(f'kit.py {what} made no sound: {prompt}')
    return load(path, mono=False)


def heard(prompt, sec=10.0, wide=False, seed=0):
    """A real-sounding effect or place from a sentence, by a model on this computer (`kit.py get sounds`); far better than `place` and the effects here.
    Say what makes the sound, on what, how close: "leather boots walk slowly on wet stone, close". wide for places."""
    return _made('hear', prompt, sec, ['--seed', seed] + (['--wide'] if wide else []))


def composed(prompt, sec=30.0, bpm=None, seed=1):
    """Film music from a sentence, by a model on this computer (`kit.py get sounds`): mood, instruments, tempo, "studio recording"."""
    return _made('score', prompt, sec, ['--seed', seed] + (['--bpm', bpm] if bpm else []))


def say(text, speaker=None, speed=1.0, language='en'):
    """A spoken line from the voice built into this computer. The app's create_speech tool sounds more human and speaks Hindi
    and Nepali too: make its file first and load it with voice(). Raises when this computer has no voice for the language."""
    out = os.path.join(scratch('say'), 'say.wav')
    if sys.platform == 'win32':
        script = ("Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; "
                  "$v = $s.GetInstalledVoices() | ForEach-Object { $_.VoiceInfo } | Where-Object { ($env:SAY_WHO -and $_.Name -like ('*' + $env:SAY_WHO + '*')) -or (-not $env:SAY_WHO -and $_.Culture.Name -like ($env:SAY_LANG + '*')) } | Select-Object -First 1; "
                  "if (-not $v) { exit 3 }; $s.SelectVoice($v.Name); $s.Rate = [int]$env:SAY_RATE; $s.SetOutputToWaveFile($env:SAY_OUT); $s.Speak($env:SAY_TEXT); $s.Dispose()")
        r = subprocess.run(['powershell', '-NoProfile', '-Command', script], capture_output=True, env={**os.environ, 'SAY_TEXT': text, 'SAY_WHO': speaker or '', 'SAY_LANG': language, 'SAY_RATE': str(round((speed - 1) * 10)), 'SAY_OUT': out})
    elif sys.platform == 'darwin':
        r = subprocess.run(['say', *(['-v', speaker] if speaker else []), '-r', str(int(175 * speed)), '--data-format=LEI16@22050', '-o', out, text], capture_output=True)
    else:
        r = subprocess.run(['espeak-ng', '-v', speaker or language, '-s', str(int(160 * speed)), '-w', out, text], capture_output=True)
    if r.returncode or not os.path.exists(out):
        raise RuntimeError(f'This computer has no voice for "{language}": use the create_speech tool, or a recording.')
    return voice(out)


def voice(source, warmth=0.35, space=None):
    """A recorded or synthesized voice made ready for a film: silence trimmed, rumble out, even, clear, not harsh."""
    x = load(source) if isinstance(source, (str, os.PathLike)) else np.asarray(source)
    x = x if x.ndim == 1 else x.mean(1)
    loud = np.abs(x) > .02 * np.abs(x).max()
    if loud.any():
        a, b = np.argmax(loud), len(x) - np.argmax(loud[::-1])
        x = x[max(0, a - 480):b + 2400]
    x = band(x, 75, 15000)
    x = x + band(x, 110, 260) * warmth + band(x, 2600, 5200) * .35
    hiss = band(x, 5500, 10000)
    x = x - hiss * .35 * (np.abs(hiss) > np.percentile(np.abs(hiss), 97))
    x = _norm(compress(_norm(x), -20, 3.2), .85)
    return reverb(x, space, .18) if space else x

# ---------------------------------------------------------------- the mix

class Mix:
    """Tracks laid on by time, each on a bus: 'music', 'voice', 'effects', 'place' (or your own names).
    save() makes room for the voice and the hits, adds a little shared space, and holds the peaks."""

    def __init__(self, seconds_):
        self.n, self.bus, self.marks = int(seconds_ * RATE), {}, []

    def add(self, x, at=0.0, gain=1.0, pan=0.0, bus='effects', peak_at=None, name=None):
        """Lay a sound so it starts at `at`; with peak_at (0-1 of its length) that moment lands on `at`. name: remember it for check()."""
        x = np.asarray(x)
        i = int(round((at - (peak_at * len(x) / RATE if peak_at else 0)) * RATE))
        if name:
            self.marks.append((name, at))
        if i < 0:
            x, i = x[-i:], 0
        if bus not in self.bus:
            self.bus[bus] = np.zeros((self.n, 2))
        track = self.bus[bus]
        k = min(len(x), self.n - i)
        if k <= 0:
            return self
        if x.ndim == 1:
            x = x[:k, None] * np.array([math.cos((pan + 1) * math.pi / 4), math.sin((pan + 1) * math.pi / 4)]) * 1.2
        elif pan:
            x = x[:k] * np.array([min(1, 1 - pan), min(1, 1 + pan)])
        track[i:i + k] += x[:k] * gain
        return self

    def blend(self, spaces=None, pump=()):
        """All buses together, each in its space: {'bus': (space, wet)}."""
        out = np.zeros((self.n, 2))
        for name, x in self.bus.items():
            if name == 'echo':
                x = echo(x, .33, .45, .4)[:self.n]
            if name == 'pump' and len(pump):
                g = np.ones(self.n)
                for b in pump:
                    i = int(b * RATE)
                    k = min(int(.30 * RATE), self.n - i)
                    if k > 0:
                        g[i:i + k] = .25 + .75 * np.linspace(0, 1, k) ** 1.2
                x = x * g[:, None]
            s = (spaces or {}).get(name)
            out += reverb(x, *s)[:self.n] if s else x
        return out

    def _level(self, name, step_=.01):
        h = int(step_ * RATE)
        x = np.abs(self.bus[name]).max(1)
        return np.maximum.reduceat(x, np.arange(0, self.n, h)), h

    def _duck(self, under, over, depth, release=.35, floor=.03):
        """Lower one bus while another sounds: quick down, slow back, and a moment early so words start in the clear."""
        if under not in self.bus or over not in self.bus:
            return
        lev, h = self._level(over)
        on = np.clip(lev / max(floor, np.percentile(lev, 98) * .12), 0, 1)
        g, now = np.empty(len(on)), 0.0
        ahead = np.array([on[max(0, i - 25):i + 12].max() for i in range(len(on))])  # Stay down between words.
        for i, v in enumerate(ahead):
            now = v if v > now + .25 else now + (v - now) * (.35 if v > now else .01 / release)
            g[i] = now
        self.bus[under] = self.bus[under] * (1 - depth * np.interp(np.arange(self.n), np.arange(len(g)) * h, g))[:, None]

    @staticmethod
    def _heard(x, where=None):
        """How loud a track is while it sounds, in dB, and which 50 ms blocks those are."""
        h = RATE // 20
        n = len(x) // h
        p = (x[:n * h] ** 2).reshape(n, -1).mean(1)
        on = p > np.percentile(p, 99) * .03 if where is None else where
        return 10 * math.log10(p[on].mean() + 1e-12) if on.any() else -120.0, on

    def render(self, voice_clear=13.0, hits_over_music=0.35, space=('hall', .07)):
        """The finished stereo sound. voice_clear: how many dB the music stays below speech while someone talks."""
        keep = {k: v.copy() for k, v in self.bus.items()}
        depth = {'music': .5, 'place': .4}
        if 'voice' in self.bus:
            level, on = self._heard(self.bus['voice'])
            self.bus['voice'] = self.bus['voice'] * 10 ** ((-17 - level) / 20)
            for b, clear in (('music', voice_clear), ('place', voice_clear + 5)):
                if b in self.bus:
                    over = self._heard(self.bus[b], on)[0] - (-17 - clear)
                    depth[b] = 1 - 10 ** (-min(24, max(0, over)) / 20)
        if 'voice' in self.bus and 'music' in self.bus:  # Cut a gap in the music where speech lives, not only its volume.
            m = self.bus['music']
            self.bus['music'] = m - band(m, 900, 3800) * .22
        self._duck('music', 'effects', hits_over_music, .30)
        for b in ('music', 'place', 'effects'):
            self._duck(b, 'voice', depth.get(b, .35), .5)
        x = self.blend({'effects': space, 'music': (space[0], space[1] * .5)} if space else None)
        self.bus = keep
        x = balance(band(x, 28, 18500, 2), .3, 4)
        return limit(compress(x / max(1e-9, np.percentile(np.abs(x), 99.7)) * .6, -14, 1.8, .02, .25))

    def save(self, path, fade=0.5, **how):
        x = self.render(**how)
        n = min(len(x), int(fade * RATE))
        if n:
            x[-n:] *= np.linspace(1, 0, n)[:, None] ** 1.5
        return write(path, x)


def loudness(path):
    """Loudness (LUFS), range and true peak of a sound or film. Online video wants about -14 LUFS and a peak below -1."""
    r = subprocess.run(['ffmpeg', '-hide_banner', '-nostats', '-i', str(path), '-vn', '-af', 'loudnorm=print_format=json', '-f', 'null', '-'], capture_output=True)
    d = json.loads(re.findall(r'\{[^{}]+\}', r.stderr.decode('utf8', 'replace'))[-1])
    return {'loudness': float(d['input_i']), 'range': float(d['input_lra']), 'peak': float(d['input_tp'])}


if __name__ == '__main__':
    if len(sys.argv) >= 4 and sys.argv[1] == 'music':
        x, _ = music(sys.argv[2], float(sys.argv[4]) if len(sys.argv) > 4 else 20)
        print(write(sys.argv[3], x))
    elif len(sys.argv) >= 4 and sys.argv[1] == 'place':
        print(write(sys.argv[3], place(sys.argv[2], float(sys.argv[4]) if len(sys.argv) > 4 else 10)))
    else:
        print('usage: sound.py music <style> <out.wav> [seconds] | sound.py place <kind> <out.wav> [seconds]\nstyles:', ', '.join(STYLES))
