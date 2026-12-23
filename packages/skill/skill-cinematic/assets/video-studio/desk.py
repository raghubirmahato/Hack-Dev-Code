"""The sound desk: repair, shape, measure, line up and deliver recorded sound. Music, effects and the mix itself are in sound.py.

    import desk
    x = desk.load('interview.mp4')                         # samples at 48 kHz
    print(desk.measure(x))                                 # what is wrong with it, in numbers
    x = desk.voice(x, 'podcast')                           # hum, noise, clicks, booms, hiss on s, uneven level: all in the right order
    desk.deliver(x, 'interview.wav', 'youtube')            # loudness and peaks as the platform wants them

Every tool takes and gives samples, mono (n,) or stereo (n, 2), so they chain in any order. Times are seconds.
"""
import json
import math
import os
import shutil

import numpy as np

from sound import RATE, balance, band, compress, ff, limit, load, loudness, reverb, scratch, write  # noqa: F401

SIZE, HOP = 2048, 512
WHERE = {'youtube': (-14, -1), 'web': (-14, -1), 'podcast': (-16, -1), 'spotify': (-14, -1), 'tv': (-23, -1), 'us tv': (-24, -2), 'cinema': (-27, -2), 'phone': (-13, -1)}


def _each(f):
    """Make a mono tool work on stereo too."""
    def g(x, *a, **k):
        x = np.asarray(x, float)
        return f(x, *a, **k) if x.ndim == 1 else np.stack([f(x[:, i], *a, **k) for i in range(x.shape[1])], 1)
    g.__doc__, g.__name__ = f.__doc__, f.__name__
    return g


def _mono(x):
    x = np.asarray(x, float)
    return x if x.ndim == 1 else x.mean(1)


def _db(v):
    return 20 * np.log10(np.maximum(v, 1e-9))


def _split(x):
    """Short overlapping pieces as tones: (pieces, frequencies)."""
    p = np.concatenate([np.zeros(SIZE), x, np.zeros(SIZE * 2)])
    return np.fft.rfft(np.lib.stride_tricks.sliding_window_view(p, SIZE)[::HOP] * np.hanning(SIZE + 1)[:-1], axis=1)


def _join(s, n):
    f = np.fft.irfft(s, SIZE, axis=1) * np.hanning(SIZE + 1)[:-1]
    out = np.zeros(SIZE + HOP * len(f))
    for k in range(SIZE // HOP):   # Every fourth piece does not overlap: add those in one go.
        g = f[k::SIZE // HOP]
        out[k * HOP:k * HOP + g.size] += g.ravel()
    return out[SIZE:SIZE + n] / 1.5


def _rms(x, h):
    n = max(1, len(x) // h)
    x = x[:n * h] if len(x) >= h else np.pad(x, (0, h - len(x)))
    return np.sqrt((x.reshape(n, -1) ** 2).mean(1) + 1e-18)

# ---------------------------------------------------------------- measuring

def measure(x):
    """What an engineer looks for: noise floor, speech over noise (dB), hum, clipped share, clicks, sharp s, boom, left/right agreement."""
    m = _mono(x)
    lev = _db(_rms(m, RATE // 50))
    lev = lev[lev > -90] if (lev > -90).any() else lev
    floor, loud = float(np.percentile(lev, 8)), float(np.percentile(lev, 92))
    f = np.abs(np.fft.rfft(m[:RATE * 40] * np.hanning(min(len(m), RATE * 40)))) ** 2
    q = np.fft.rfftfreq(min(len(m), RATE * 40), 1 / RATE)
    e = lambda a, b: float(10 * np.log10(f[(q >= a) & (q < b)].mean() + 1e-15))
    top = np.abs(np.asarray(x)).max()
    out = {'seconds': round(len(m) / RATE, 2), 'peak': round(float(_db(top)), 1), 'floor': round(floor, 1), 'speech_over_noise': round(loud - floor, 1),
           'hum': hum(m), 'clipped': round(float((np.abs(m) > top * .995).mean() * 100), 3) if top > .5 else 0.0, 'clicks': len(_clicks(m)[0]),
           'sharp_s': round(e(5000, 9000) - e(1000, 3000), 1), 'boom': round(e(60, 160) - e(300, 1200), 1)}
    if np.ndim(x) == 2:
        a, b = x[:, 0] - x[:, 0].mean(), x[:, 1] - x[:, 1].mean()
        out['left_right'] = round(float((a * b).sum() / math.sqrt((a * a).sum() * (b * b).sum() + 1e-18)), 2)
    bad = []
    if out['speech_over_noise'] < 30:
        bad.append('noisy: denoise()')
    if out['hum']:
        bad.append(f"mains hum at {out['hum']} Hz: dehum()")
    if out['clipped'] > .02:
        bad.append('recorded too hot: declip()')
    if out['clicks'] > out['seconds'] * .5:
        bad.append('clicks: declick()')
    if out.get('left_right', 1) < -.2:
        bad.append('the two sides cancel each other on a phone: turn one round, or use mono')
    out['problems'] = bad
    return out


def hum(x):
    """Mains hum: 50, 60 or 0 for none."""
    m = _mono(x)[:RATE * 30]
    if len(m) < RATE:
        return 0
    f, q = np.abs(np.fft.rfft(m * np.hanning(len(m)))), np.fft.rfftfreq(len(m), 1 / RATE)
    def stands(base):
        return np.median([_db(f[np.abs(q - k * base) < .8].max()) - _db(np.median(f[(np.abs(q - k * base) < 12) & (np.abs(q - k * base) > 2.5)])) for k in range(1, 6)])
    best = max((50, 60), key=stands)
    return best if stands(best) > 17 else 0

# ---------------------------------------------------------------- repair

@_each
def dehum(x, base=None, many=12):
    """Take out mains hum and its overtones, and nothing beside them."""
    base = base or hum(x)
    if not base:
        return x
    q = np.fft.rfftfreq(len(x), 1 / RATE)
    near = np.abs(q - 3 * base) < .9   # Mains drifts a little: find the pitch from the third overtone.
    f = np.abs(np.fft.rfft(x * np.hanning(len(x))))
    pitch = q[near][np.argmax(f[near])] / 3 if near.any() and len(x) > 4 * RATE else base
    size, out, total = min(len(x), 4 * RATE), np.zeros(len(x)), np.zeros(len(x)) + 1e-9
    quiet = 1 / (_rms(band(x, 300, 6000), RATE // 50) + 1e-3)
    calm = np.interp(np.arange(len(x)), np.arange(len(quiet)) * (RATE // 50), quiet)   # Listen to it where nobody speaks.
    t = np.arange(size) / RATE * 2 * math.pi * pitch
    waves = np.stack([w(t * k) for k in range(1, many + 1) for w in (np.sin, np.cos)], 1)
    for i in sorted({*range(0, len(x) - size + 1, max(1, size // 2)), len(x) - size}):
        w = calm[i:i + size, None]
        fit = np.linalg.lstsq((waves * w)[::7], (x[i:i + size, None] * w)[::7], rcond=None)[0]
        fade = np.hanning(size + 2)[1:-1] + 1e-4
        out[i:i + size] += (waves @ fit)[:, 0] * fade
        total[i:i + size] += fade
    return x - out / total


@_each
def denoise(x, amount=0.85, quiet=None):
    """Remove steady noise: air, fans, traffic, tape. amount: 0-1, how much of it goes; leave a little, or a voice sounds under
    water. quiet: (start, end) of a stretch with only the noise; found by itself when not given."""
    s = _split(x)
    p = np.abs(s) ** 2
    if quiet:
        noise = p[int(quiet[0] * RATE / HOP) + 4:max(int(quiet[0] * RATE / HOP) + 6, int(quiet[1] * RATE / HOP))].mean(0)
    else:   # The quietest tenth of the pieces, tone by tone smoothed.
        lev = p.sum(1)
        some = lev > lev.max() * 1e-9
        noise = p[some & (lev <= np.percentile(lev[some], 10))].mean(0) * 1.3
    noise = np.convolve(np.pad(noise, 3, 'edge'), np.ones(7) / 7, 'valid') + 1e-15
    floor, gain, before = 10 ** (-(6 + 24 * amount) / 20), np.empty(p.shape), np.ones(p.shape[1])
    for i, frame in enumerate(p):   # Follow each tone from piece to piece: no twinkling left-overs.
        after = frame / noise
        prior = .96 * before + .04 * np.maximum(after - 1, 0)
        w = np.maximum(floor, prior / (1 + prior))
        before = w * w * after
        gain[i] = w
    k = np.array([.25, .5, .25])
    gain[:, 1:-1] = gain[:, :-2] * k[0] + gain[:, 1:-1] * k[1] + gain[:, 2:] * k[2]
    return _join(s * gain, len(x))


def _clicks(x):
    d = np.abs(np.diff(x, 2, prepend=0, append=0))
    h = 256
    n = len(d) // h + 1
    near = np.median(np.pad(d, (0, n * h - len(d))).reshape(n, h), 1)
    near = np.maximum.reduce([np.roll(near, 1), near, np.roll(near, -1)])
    hot = np.flatnonzero(d > np.maximum(np.repeat(near, h)[:len(d)] * 22, 4e-3))
    if not len(hot):
        return [], []
    cut = np.flatnonzero(np.diff(hot) > 48)
    a, b = np.r_[hot[0], hot[cut + 1]], np.r_[hot[cut], hot[-1]]
    ok = b - a < 90   # Longer things are sound, not clicks.
    return a[ok], b[ok]


def _bridge(x, a, b, order=32):
    """Fill x[a:b] so that it goes on as the sound around it does (least squares over a short predictor)."""
    lo, hi = max(0, a - 420), min(len(x), b + 420)
    y, u = x[lo:hi].copy(), np.arange(a - lo, b - lo)
    if len(y) < order * 4:
        return
    y[u] = np.interp(u, [u[0] - 1, u[-1] + 1], [y[max(0, u[0] - 1)], y[min(len(y) - 1, u[-1] + 1)]])
    for _ in range(2):
        r = np.correlate(y, y, 'full')[len(y) - 1:len(y) + order]
        r[0] *= 1.0001
        r[0] += 1e-9
        c = np.linalg.solve(r[np.abs(np.arange(order)[:, None] - np.arange(order))], r[1:order + 1])
        h = np.r_[1, -c]
        rows = np.arange(max(order, u[0]), min(len(y), u[-1] + order + 1))
        A = np.zeros((len(rows), len(y)))
        for k in range(order + 1):
            A[np.arange(len(rows)), rows - k] = h[k]
        known = np.ones(len(y), bool)
        known[u] = False
        y[u] = np.linalg.lstsq(A[:, u], -A[:, known] @ y[known], rcond=None)[0]
    x[a:b] = np.clip(y[u], -1.5, 1.5)


@_each
def declick(x):
    """Take out clicks, crackle and mouth noise, and mend the holes."""
    x = x.copy()
    for a, b in list(zip(*_clicks(x)))[:4000]:
        _bridge(x, max(2, a - 3), min(len(x) - 2, b + 4))
    return x


@_each
def declip(x):
    """Rebuild the tops of a recording that was too loud."""
    top = np.abs(x).max()
    flat = np.flatnonzero(np.abs(x) > top * .985)
    if len(flat) < 8:
        return x
    y, cut = x.copy(), np.flatnonzero(np.diff(flat) > 1)
    a, b = np.r_[flat[0], flat[cut + 1]], np.r_[flat[cut], flat[-1]]
    for i, j in list(zip(a, b))[:6000]:
        if 2 <= j - i < 160:
            side = np.sign(x[i])
            _bridge(y, i, j + 1, 24)
            y[i:j + 1] = side * np.maximum(np.abs(y[i:j + 1]) * (np.sign(y[i:j + 1]) == side), top)
    return y * min(1, .98 / np.abs(y).max())


@_each
def deess(x, amount=0.7, low=5000, high=10000):
    """Soften sharp s, sh and t, only while they sound."""
    s = band(x, low, high)
    h = RATE // 200
    a, b = _db(_rms(s, h)), _db(_rms(band(x, 300, 3500), h))
    k = np.arange(len(a))
    over = np.clip((a - b) + 6, 0, 14) * (a > np.percentile(a, 60)) * amount
    over = np.convolve(over, np.ones(5) / 5, 'same')
    g = 10 ** (-np.interp(np.arange(len(x)), k * h + h / 2, over) / 20)
    return x - s + s * g


@_each
def gate(x, below=None, depth=14):
    """Turn the pauses down (not off: silence between words sounds like a fault)."""
    h = RATE // 100
    lev = _db(_rms(x, h))
    below = below if below is not None else (np.percentile(lev, 10) + np.percentile(lev, 85)) / 2 - 4
    on = (lev > below).astype(float)
    on = np.array([on[max(0, i - 18):i + 5].max() for i in range(len(on))])
    on = np.convolve(on, np.hanning(13) / np.hanning(13).sum(), 'same')
    return x * 10 ** (-(1 - np.interp(np.arange(len(x)), np.arange(len(on)) * h + h / 2, on)) * depth / 20)

# ---------------------------------------------------------------- shaping

@_each
def eq(x, *points, low=0, high=0):
    """Tone controls: eq(x, (200, -3), (3000, 2.5, 1.2), low=80). Each is (Hz, dB[, width in octaves]); low and high cut what is beyond."""
    n = 2 ** math.ceil(math.log2(len(x) + 4096))
    q = np.maximum(np.fft.rfftfreq(n, 1 / RATE), 1)
    g = np.ones(len(q))
    for p in points:
        hz, db, wide = (*p, 1.0)[:3]
        g *= 10 ** (db * np.exp(-.5 * (np.log2(q / hz) / (wide / 2)) ** 2) / 20)
    if low:
        g /= np.sqrt(1 + (low / q) ** 8)
    if high:
        g /= np.sqrt(1 + (q / high) ** 8)
    return np.fft.irfft(np.fft.rfft(x, n) * g, n)[:len(x)]


def bands(x, amount=0.6, at=(140, 900, 5000)):
    """Even out bass, body, presence and air each by itself: how a finished master holds together."""
    x = np.asarray(x, float)
    edges, out, rest = [*at], np.zeros_like(x), x
    for hz in edges:
        part = band(rest, 0, hz, 8)
        rest = rest - part
        out += compress(part, float(_db(np.percentile(np.abs(part), 97))) - 6 * amount, 1 + 2 * amount, .02, .2, 0)
    return out + compress(rest, float(_db(np.percentile(np.abs(rest), 97))) - 6 * amount, 1 + 2 * amount, .005, .1, 0)


@_each
def ride(x, most=10.0):
    """Move the fader as an engineer does: quiet sentences up, loud ones down, over about a second."""
    h = RATE // 20
    lev = _db(_rms(band(x, 150, 6000), h))
    talk = lev > np.percentile(lev, 90) - 22
    if not talk.any():
        return x
    want = np.median(lev[talk])
    k = np.arange(len(lev))
    line = np.interp(k, k[talk], lev[talk])
    win = np.hanning(27)
    line = np.convolve(np.pad(line, 13, 'edge'), win / win.sum(), 'valid')
    return x * 10 ** (np.interp(np.arange(len(x)), k * h + h / 2, np.clip(want - line, -most, most)) / 20)


@_each
def match(x, like, strength=0.8, most=12):
    """Give a recording the tone of another one: two microphones, or a line recorded later, sound like one place."""
    def tone(v):
        p = (np.abs(_split(v)) ** 2)
        e = p.sum(1)
        return 10 * np.log10(p[e > np.percentile(e, 50)].mean(0) + 1e-12)
    d = tone(_mono(like)) - tone(x)
    q = np.maximum(np.fft.rfftfreq(SIZE, 1 / RATE), 20)
    o = np.linspace(math.log2(60), math.log2(16000), 40)
    lines = np.array([np.average(d, weights=np.exp(-.5 * ((np.log2(q) - c) / .22) ** 2)) for c in o])
    lines = np.clip((lines - np.median(lines)) * strength, -most, most)
    n = 2 ** math.ceil(math.log2(len(x) + 4096))
    f = np.maximum(np.fft.rfftfreq(n, 1 / RATE), 1)
    return np.fft.irfft(np.fft.rfft(x, n) * 10 ** (np.interp(np.log2(f), o, lines) / 20), n)[:len(x)]


def wide(x, amount=1.4):
    """Wider (above 1) or narrower stereo; the bass stays in the middle."""
    x = np.asarray(x, float)
    if x.ndim == 1:
        return np.stack([x, x], 1)
    mid, side = x.mean(1), (x[:, 0] - x[:, 1]) / 2
    side = band(side, 160, RATE / 2) * amount
    return np.stack([mid + side, mid - side], 1)


def stretch(x, speed=1.0, pitch=0.0):
    """Faster or slower without changing pitch, or higher and lower (half tones) without changing length."""
    d = scratch('stretch')
    try:
        ff('-i', write(d + '/a.wav', np.asarray(x) * .5), '-af', f'rubberband=tempo={speed}:pitch={2 ** (pitch / 12)}:pitchq=quality:formant=preserved', d + '/b.wav')
        return load(d + '/b.wav', mono=np.ndim(x) == 1) * 2.0
    finally:
        shutil.rmtree(d, ignore_errors=True)


THROUGH = {'phone': lambda x: np.tanh(eq(x, (1800, 6), low=380, high=3300) * 3) * .5, 'radio': lambda x: np.tanh(eq(x, (1500, 4), low=250, high=4800) * 2.4) * .5,
           'megaphone': lambda x: np.tanh(eq(x, (1400, 12, .8), low=500, high=4000) * 6) * .4, 'next room': lambda x: reverb(eq(x, low=70, high=520) * 1.5, 'room', .35),
           'under water': lambda x: reverb(eq(x, (250, 6), high=430), 'cave', .3), 'old film': lambda x: np.tanh(eq(x, (900, 4), low=180, high=5200) * 1.8) * .6,
           'thought': lambda x: reverb(eq(x, (3000, 2), low=140), 'plate', .45), 'dream': lambda x: reverb(eq(x, (4000, 3), low=200), 'huge', .5), 'outside': lambda x: eq(x, (300, -3), low=110)}


def through(x, what='phone'):
    """As heard through something: phone, radio, megaphone, next room, under water, old film, thought, dream, outside."""
    return THROUGH[what](np.asarray(x, float))


VOICES = {'podcast': ((180, 1.5), (380, -2.5), (3200, 2.0), (11000, 1.5)), 'film': ((350, -2.0), (2600, 1.2)), 'trailer': ((110, 5), (400, -3), (2800, 2.5)), 'plain': ()}


def voice(x, kind='podcast', noise=0.85):
    """A recorded voice made ready: repairs only what measure() finds, then low cut, tone, s, level and compression, in the order an
    engineer uses. kind: 'podcast' (close, warm), 'film' (natural), 'trailer' (big), 'plain'."""
    x = _mono(x)
    m = measure(x)
    if m['clipped'] > .02:
        x = declip(x)
    if m['clicks'] > m['seconds'] * .5:
        x = declick(x)
    if m['hum']:
        x = dehum(x, m['hum'])
    if m['speech_over_noise'] < 45 and noise:
        x = denoise(x, noise)
    x = ride(eq(x, *VOICES[kind], low=60 if kind == 'trailer' else 80))
    x = x / (np.percentile(np.abs(x), 99.5) + 1e-9) * .5
    x = compress(x, -20, 3 if kind != 'film' else 2, .006, .14)
    if measure(x)['sharp_s'] > -14:
        x = deess(x)
    x = gate(x, depth=8)
    return limit(x / (np.percentile(np.abs(x), 99.8) + 1e-9) * .75)

# ---------------------------------------------------------------- lining up and cutting

def sync(a, b, most=None):
    """How many seconds later the same moment comes in b than in a (a clap, a talk filmed by two cameras, a song under a dance).
    a, b: files or samples. Returns (seconds, how sure 0-1): in the edit start b that much later."""
    def beat(v):   # Loudness changes in four bands agree even when microphones differ.
        v = load(v) if isinstance(v, (str, os.PathLike)) else _mono(v)
        e = [np.log(_rms(band(v, lo, hi), RATE // 200) + 1e-4) for lo, hi in ((100, 400), (400, 1500), (1500, 5000), (5000, 12000))]
        e = [np.maximum(0, np.diff(k)) for k in e]
        return v, [(k - k.mean()) / (k.std() + 1e-9) for k in e]
    (xa, ea), (xb, eb) = beat(a), beat(b)
    n = 2 ** math.ceil(math.log2(len(ea[0]) + len(eb[0])))
    c = sum(np.fft.irfft(np.conj(np.fft.rfft(p, n)) * np.fft.rfft(q, n), n) for p, q in zip(ea, eb))
    lag = np.arange(n)
    lag[lag > n // 2] -= n
    share = np.minimum(len(ea[0]), len(eb[0]) - lag) - np.maximum(0, -lag)
    c = np.where((share > 60) & (np.abs(lag) <= (most or 1e9) * 200), c / np.sqrt(np.maximum(share, 200)), -1e9)
    k = int(np.argmax(c))
    others = c[(np.abs(lag - lag[k]) > 20) & (c > -1e8)]
    sure = float(np.clip((c[k] / (others.max() + 1e-9) - 1) / 1.0, 0, 1)) if len(others) else 1.0
    rough = lag[k] / 200
    i = max(0, int(-rough * RATE))   # Then to the sample, on two loud seconds.
    m = min(len(xa) - i, len(xb) - max(0, int(rough * RATE)), RATE * 20)
    if m > RATE // 2:
        p, w = xa[i:i + m], RATE // 100
        q = xb[max(0, int(rough * RATE)):][:m]
        z = np.fft.irfft(np.conj(np.fft.rfft(band(p, 150, 5000), 2 * m)) * np.fft.rfft(band(q, 150, 5000), 2 * m), 2 * m)
        z = np.r_[z[-w:], z[:w + 1]]
        rough += (int(np.argmax(np.abs(z))) - w) / RATE
    return round(float(rough), 4), round(sure, 2)


def talking(x, pause=0.45, before=0.10, after=0.18):
    """Where someone speaks: [(start, end), ...]. Pauses shorter than `pause` stay in."""
    x = load(x) if isinstance(x, (str, os.PathLike)) else _mono(x)
    h = RATE // 100
    lev = _db(_rms(band(x, 120, 7000), h))
    lo, hi = np.percentile(lev, 8), np.percentile(lev, 95)
    if hi - lo < 9:
        return [(0.0, len(x) / RATE)]
    on = np.flatnonzero(lev > lo + (hi - lo) * .38)
    cut = np.flatnonzero(np.diff(on) > pause * 100)
    a, b = np.r_[on[0], on[cut + 1]] / 100, (np.r_[on[cut], on[-1]] + 1) / 100
    return [(round(float(max(0, p - before)), 3), round(float(min(len(x) / RATE, q + after)), 3)) for p, q in zip(a, b) if q - p > .09]


def timed(text, x):
    """When each word of a known text is said: [{'start', 'end', 'text', 'words': [...]}, ...], one per sentence, for Words.live() and captions().
    Needs no speech recognition: the words are laid along the sounding parts, sentence ends on the pauses, word ends on the dips between."""
    x = load(x) if isinstance(x, (str, os.PathLike)) else _mono(x)
    h = RATE // 100
    lev = np.convolve(_rms(band(x, 150, 4500), h), np.hanning(7) / np.hanning(7).sum(), 'same')
    db = _db(lev)
    lo, hi = np.percentile(db, 6), np.percentile(db, 95)
    on = db > lo + (hi - lo) * .42
    on = np.array([on[max(0, i - 4):i + 5].any() for i in range(len(on))]) & (db > lo + (hi - lo) * .22)
    if not on.any() or not text.split():
        return []
    first, last = np.flatnonzero(on)[[0, -1]]
    edge = np.flatnonzero(np.diff(np.r_[1, on[first:last + 1], 1]))   # Pauses inside: (begin, end).
    gaps = [(first + a, first + b) for a, b in zip(edge[::2], edge[1::2]) if b - a >= 9]
    words_ = text.split()
    vowels = 'aeiouy\u0905\u0906\u0907\u0908\u0909\u090a\u090f\u0910\u0913\u0914'
    size = np.array([len(w.strip('.,!?;:')) * .55 + 1.1 + sum(c.lower() in vowels or '\u093e' <= c <= '\u094c' for c in w) * .8 for w in words_])
    ends = np.array([w.endswith(('.', '!', '?', '\u0964')) * 2 + w.endswith((',', ';', ':')) * 1 for w in words_])
    # Words between two pauses share the time between them: try which word each long pause follows, best first.
    n, best = len(words_), [(0.0, [])]
    sound_ = np.cumsum(np.r_[0, on.astype(float)])
    whole, share = sound_[last + 1] - sound_[first], np.r_[0, np.cumsum(size)] / size.sum()
    big = sorted(sorted(gaps, key=lambda g: g[0] - g[1])[:max(1, min(8, n - 1))])
    for a, b in big:
        at, grown = (sound_[a] - sound_[first]) / whole, []
        for cost, cut in best:
            for k in [None, *range((cut[-1][0] + 1) if cut else 1, n)]:
                if k is None:
                    grown.append((cost + (b - a) * .012, cut))
                elif abs(share[k] - at) < .16:
                    grown.append((cost + (abs(share[k] - at) * 9) ** 2 - min(.5, (b - a) * .012) * ends[k - 1] * .8, cut + [(k, a, b)]))
        best = sorted(grown, key=lambda g: g[0])[:60]
    cuts = [(0, first, first), *best[0][1], (n, last + 1, last + 1)]
    times = []
    for (i, _, begin), (j, stop, _) in zip(cuts, cuts[1:]):
        part = np.r_[0, np.cumsum(size[i:j])] / size[i:j].sum()
        run = np.r_[0, np.cumsum(on[begin:stop].astype(float) + 1e-3)]
        marks = np.interp(part * run[-1], run, np.arange(len(run))) + begin
        for k in range(1, len(marks) - 1):   # A word ends in the nearest dip.
            a, b = int(max(marks[k - 1] + 6, marks[k] - 8)), int(min(marks[k] + 9, stop - 3))
            if b - a > 3:
                marks[k] = a + int(np.argmin(db[a:b] + .35 * np.abs(np.arange(a, b) - marks[k])))
        times += [(p / 100, q / 100) for p, q in zip(marks, marks[1:])]
    out, row = [], []
    for w, (a, b), e in zip(words_, times, ends):
        row.append(dict(start=round(float(a), 3), end=round(float(b), 3), text=w))
        if e == 2:
            out.append(dict(start=row[0]['start'], end=row[-1]['end'], text=' '.join(q['text'] for q in row), words=row))
            row = []
    return out + ([dict(start=row[0]['start'], end=row[-1]['end'], text=' '.join(q['text'] for q in row), words=row)] if row else [])


def jumpcut(film, path, pause=0.45, zoom=0.0, bus_gain=1.0, start=0.0, end=None):
    """Lay a talking shot into an edit.Film without its pauses. zoom: such as .05 to jump nearer on every second cut, which hides
    the joins. Returns the parts used; call film.own_sound(mix, 'voice') for the sound."""
    used = [(max(a, start), min(b, end or 1e9)) for a, b in talking(path, pause) if b > start and a < (end or 1e9)]
    for i, (a, b) in enumerate(used):
        film.shot(path, b - a, start=a, keep=bus_gain, punch=zoom if i % 2 else 0)
    return used


def cameras(files, shortest=1.8, wide=None):
    """Several cameras or microphones of one talk: lines them up and says whom to show when, by who is loudest in their own microphone.
    wide: the number of the camera that sees everyone; it is shown when people talk over each other. Returns
    {'late': seconds each starts later, 'show': [(camera, start, end), ...]} on the clock of the first file."""
    xs = [load(f) for f in files]
    late = [0.0] + [sync(xs[0], x)[0] for x in xs[1:]]
    n = int(min(len(x) / RATE - s for x, s in zip(xs, late)) * 10)
    lev = np.stack([_db(_rms(band(np.pad(x, (max(0, int(-s * RATE)), 0))[max(0, int(s * RATE)):][:n * RATE // 10], 150, 5000), RATE // 10)) for x, s in zip(xs, late)])
    lev = lev[:, :min(n, lev.shape[1])]
    lev = lev - np.percentile(lev, 70, axis=1, keepdims=True)
    k = np.hanning(13)
    lev = np.stack([np.convolve(np.pad(v, 6, 'edge'), k / k.sum(), 'valid') for v in lev])
    who = lev.argmax(0)
    if wide is not None and len(files) > 2:
        others = np.sort(np.delete(lev, wide, 0), 0)
        who = np.where(others[-1] - others[-2] < 2.0, wide, who)
    show, at = [], 0
    for i in range(1, len(who) + 1):
        if i == len(who) or who[i] != who[at]:
            if show and (i - at) / 10 < shortest or show and show[-1][0] == who[at]:
                show[-1] = (show[-1][0], show[-1][1], i / 10)
            else:
                show.append((int(who[at]), at / 10, i / 10))
            at = i
    return {'late': late, 'show': show}

# ---------------------------------------------------------------- delivering

def deliver(x, path, where='youtube', fade=0.0):
    """Finished sound at the loudness and peak a place asks for: youtube, podcast, spotify, tv, us tv, cinema, phone.
    One steady gain and a true-peak limiter; the balance of loud and quiet stays. Returns the measured result."""
    want, peak = WHERE[where]
    d = scratch('deliver')
    try:
        x = np.asarray(x, float)
        x = x / max(1.0, np.abs(x).max())
        if fade:
            n = int(fade * RATE)
            x[-n:] = (x[-n:].T * np.linspace(1, 0, n) ** 1.5).T
        w, gain = write(d + '/a.wav', x), 0.0
        for _ in range(3):   # The limiter takes a little away: aim again.
            ff('-i', w, '-af', f'volume={gain:.2f}dB,aresample=192000,alimiter=limit={10 ** ((peak - .3) / 20):.4f}:level=disabled:attack=2:release=60,aresample={RATE}', '-c:a', 'pcm_s24le', d + '/b.wav')
            got = loudness(d + '/b.wav')
            if abs(got['loudness'] - want) < .3:
                break
            gain += want - got['loudness']
        ff('-i', d + '/b.wav', *(['-c:a', 'pcm_s24le'] if str(path).endswith('.wav') else ['-b:a', '256k']), path)
        return {**got, 'wanted': want}
    finally:
        shutil.rmtree(d, ignore_errors=True)


def stems(mix, folder):
    """Every bus of a sound.Mix as its own file, for another editor or another language: music, voice, effects, place."""
    os.makedirs(folder, exist_ok=True)
    return [write(os.path.join(folder, f'{k}.wav'), limit(v)) for k, v in mix.bus.items()]


if __name__ == '__main__':
    import sys
    if len(sys.argv) == 3 and sys.argv[1] == 'measure':
        print(json.dumps(measure(load(sys.argv[2], mono=False))))
    elif len(sys.argv) in (4, 5) and sys.argv[1] == 'voice':
        print(json.dumps(deliver(voice(load(sys.argv[2]), *(sys.argv[4:] or ['podcast'])), sys.argv[3])))
    else:
        print('usage: desk.py measure <file> | desk.py voice <in> <out.wav> [podcast|film|trailer|plain]')
