"""Post-production for one shot at a time: colour, matching, green screen, tracking, stabilising, slow motion, reframing, captions, export.

    from post import Clip, scopes, captions
    a = Clip('raw.mp4', start=12, length=4).steady().denoise().grade(exposure=.3, temperature=.15, shadows=.1)
    b = Clip('phone.mp4').match('raw.mp4', at=13).save('b.mkv')      # two cameras, one look
    film.shot(a.save('a.mkv'), 4)                                    # then cut it with edit.Film

Each step works on the result of the one before. Files between steps are nearly lossless; the originals are never changed.
Look at the result with edit.frame() and scopes(): numbers show clipped light and colour casts that a glance misses.
"""
import json
import math
import os
import re
import shutil
import subprocess
import sys

import numpy as np

from edit import _esc, _font, probe
from sound import RATE, ff, load, scratch, write

EDGE = 33   # Points along each side of a colour cube.

# ---------------------------------------------------------------- colour

M1 = np.array([[.4122214708, .5363325363, .0514459929], [.2119034982, .6806995451, .1073969566], [.0883024619, .2817188376, .6299787005]])
M2 = np.array([[.2104542553, .7936177850, -.0040720468], [1.9779984951, -2.4285922050, .4505937099], [.0259040371, .7827717662, -.8086757660]])


def _linear(c):
    return np.where(c <= .04045, c / 12.92, ((np.maximum(c, 0) + .055) / 1.055) ** 2.4)


def _screen(c):
    c = np.maximum(c, 0)
    return np.where(c <= .0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - .055)


def _lab(rgb):
    """Screen colours as lightness and two colour axes, spaced as the eye sees them (Oklab)."""
    return np.cbrt(_linear(rgb) @ M1.T) @ M2.T


def _rgb(lab):
    return _screen(((lab @ np.linalg.inv(M2).T) ** 3) @ np.linalg.inv(M1).T)


HUES = {'red': 25, 'skin': 55, 'orange': 60, 'yellow': 105, 'green': 142, 'leaves': 130, 'cyan': 195, 'sky': 240, 'blue': 262, 'purple': 305, 'pink': 350}


def _three(v):
    return np.broadcast_to(np.asarray(v, float), 3)


def tone(rgb, exposure=0.0, contrast=0.0, temperature=0.0, tint=0.0, saturation=1.0, vibrance=0.0, blacks=0.0, shadows=0.0, highlights=0.0, whites=0.0,
         lift=0.0, gamma=1.0, gain=1.0, shadow_tint=None, light_tint=None, curve=None, hue=0.0, only=None, width=35.0, bleach=0.0, amount=1.0):
    """The grading maths on colours 0-1, any shape (..., 3); see Clip.grade."""
    rgb = np.asarray(rgb, float)
    x = _linear(rgb) * 2.0 ** exposure
    # White balance on light itself, as a camera does it.
    w = np.array([1 + .32 * temperature + .10 * tint, 1 - .16 * tint, 1 - .36 * temperature + .10 * tint])
    x = _screen(x * w / (w @ np.array([.2126, .7152, .0722])))
    over = np.maximum(x - .82, 0)   # Bright things roll off like film instead of hitting a wall.
    x = np.where(x > .82, .82 + .18 * (1 - np.exp(-over / .18)), x) if exposure > 0 or temperature or tint else x
    x = np.maximum(x * _three(gain) + _three(lift) * (1 - x), 0) ** (1 / np.maximum(_three(gamma), .05))
    lab = _lab(x)
    L = lab[..., 0]
    s = np.clip(L, 0, 1)
    if contrast:
        k = 1 + 3.2 * abs(contrast)
        mid = .56
        curve_ = np.where(s < mid, mid * (s / mid) ** k, 1 - (1 - mid) * (np.maximum(1 - s, 0) / (1 - mid)) ** k)
        s = s + (curve_ - s) * .6 if contrast > 0 else s + (mid - s) * min(.8, -contrast)
    s = s + shadows * .28 * np.exp(-((s - .30) / .17) ** 2) + highlights * .24 * np.exp(-((s - .82) / .15) ** 2)
    s = s + blacks * .16 * np.exp(-(s / .16) ** 2) + whites * .14 * np.exp(-((1 - s) / .14) ** 2)
    if curve:
        px, py = np.array(sorted(curve)).T
        s = np.interp(s, px, py)
    lab = np.concatenate([s[..., None], lab[..., 1:]], -1)
    C = np.hypot(lab[..., 1], lab[..., 2])
    ang = np.degrees(np.arctan2(lab[..., 2], lab[..., 1])) % 360
    skin = np.exp(-(((ang - 55 + 180) % 360 - 180) / 24) ** 2)
    k = saturation * (1 + vibrance * np.exp(-(C / .11) ** 2) * (1 - .65 * skin))
    k = k * np.where(L > 1e-4, np.clip(s / np.maximum(L, 1e-4), .6, 1.35), 1) * (1 - .55 * bleach)
    a = np.radians(ang + hue)
    lab = np.stack([lab[..., 0], np.cos(a) * C * k, np.sin(a) * C * k], -1)
    for col, where in ((shadow_tint, np.clip(1 - s / .55, 0, 1)), (light_tint, np.clip((s - .5) / .4, 0, 1))):
        if col is not None:
            t = _lab(_colour(col))
            lab[..., 1:] += (t[1:] * .30) * (where * np.clip(s / .12, 0, 1))[..., None]
    if bleach:
        g = lab[..., :1]
        lab = np.concatenate([g + (np.where(g < .5, 2 * g * g, 1 - 2 * (1 - g) ** 2) - g) * bleach * .7, lab[..., 1:]], -1)
    out = np.clip(_rgb(lab), 0, 1)
    if only is not None:   # Change one colour and leave the rest alone.
        base = _lab(rgb)
        c0, h0 = np.hypot(base[..., 1], base[..., 2]), np.degrees(np.arctan2(base[..., 2], base[..., 1])) % 360
        at = HUES[only] if isinstance(only, str) else float(only)
        m = np.exp(-np.maximum(0, np.abs((h0 - at + 180) % 360 - 180) - width * .5) ** 2 / (2 * (width * .32) ** 2)) * np.clip((c0 - .02) / .035, 0, 1)
        out = rgb + (out - rgb) * m[..., None]
    return rgb + (out - rgb) * amount


def _colour(c):
    if isinstance(c, str):
        return np.array([int(c.lstrip('#')[i:i + 2], 16) / 255 for i in (0, 2, 4)])
    return np.asarray(c, float)


GRADES = {   # Whole looks, as grade() words. Use grade('teal orange', amount=.7).
    'teal orange': dict(contrast=.22, shadow_tint='#0f6f86', light_tint='#ffb070', vibrance=.15, blacks=-.1), 'blockbuster': dict(contrast=.34, shadow_tint='#0b5a78', light_tint='#ffa860', saturation=.95, blacks=-.15),
    'golden': dict(temperature=.30, shadows=.12, light_tint='#ffcc80', vibrance=.2, contrast=.1), 'moonlight': dict(exposure=-.7, temperature=-.42, saturation=.62, shadow_tint='#1c3f7a', contrast=.15),
    'film print': dict(contrast=.18, blacks=.18, whites=-.2, shadow_tint='#1f5148', light_tint='#ffd9a0', saturation=.92), 'bleach': dict(bleach=.75, contrast=.15), 'faded': dict(blacks=.55, contrast=-.12, saturation=.78, light_tint='#ffe2b8'),
    'noir': dict(saturation=0, contrast=.42, blacks=-.15), 'clean': dict(contrast=.10, vibrance=.18, shadows=.08), 'neon': dict(contrast=.24, vibrance=.35, shadow_tint='#5a1f9a', light_tint='#4fd8ff', temperature=-.12),
    'pastel': dict(contrast=-.18, shadows=.3, saturation=.82, light_tint='#ffd4e0', exposure=.12), 'desert': dict(temperature=.24, saturation=.88, contrast=.22, light_tint='#ffd08a', shadow_tint='#5a3a22'),
    'forest': dict(contrast=.16, shadow_tint='#173f34', vibrance=.1, temperature=-.05), 'winter': dict(temperature=-.2, saturation=.8, whites=.12, light_tint='#d9ecff'), 'horror': dict(exposure=-.35, saturation=.5, shadow_tint='#1f3f2a', contrast=.28)}


def cube(path, fn, points=EDGE):
    """Write a colour change as a .cube file, which every editor opens."""
    g = np.linspace(0, 1, points)
    b, gr, r = np.meshgrid(g, g, g, indexing='ij')
    out = np.clip(fn(np.stack([r, gr, b], -1).reshape(-1, 3)), 0, 1)
    with open(path, 'w', newline='\n') as f:
        f.write(f'TITLE "video studio"\nLUT_3D_SIZE {points}\n')
        f.write('\n'.join('%.6f %.6f %.6f' % tuple(c) for c in out) + '\n')
    return path


def frames(path, count=8, width=192, start=None, length=None):
    """A few frames as an array (n, h, w, 3), 0-1."""
    i = probe(path)
    span = length or max(.05, i['duration'] - (start or 0)) if i['duration'] else 1
    h = max(2, round(width * i['height'] / i['width'] / 2) * 2)
    cut = ['-ss', start] if start else []
    raw = ff(*cut, '-i', path, '-t', span, '-an', '-vf', f'fps={max(.01, count / span)},scale={width}:{h}:flags=area,format=rgb24', '-frames:v', count, '-f', 'rawvideo', '-', binary=True)
    return np.frombuffer(raw, np.uint8).reshape(-1, h, width, 3) / 255.0


def alike(source, target, strength=1.0):
    """A colour change that makes one set of pixels look as if it came from the same camera and light as another."""
    a, b = _lab(source.reshape(-1, 3)), _lab(target.reshape(-1, 3))
    p = np.linspace(1, 99, 25)
    qa, qb = np.percentile(a[:, 0], p), np.percentile(b[:, 0], p)
    qb = qa + (qb - qa) * strength
    slope = np.clip(np.diff(qb) / np.maximum(np.diff(qa), 1e-3), .35, 2.6)   # Never tear one tone into bands.
    line = np.r_[0, np.cumsum(slope * np.diff(qa))]
    line += np.median(qb - line)
    xs, ys = np.r_[0, qa, 1], np.r_[max(0, min(line[0], line[0] - qa[0])), line, min(1, line[-1] + (1 - qa[-1]) * .8)]
    ys = np.maximum.accumulate(ys)

    def spread(v, lo, hi):
        m = (v[:, 0] >= np.percentile(v[:, 0], lo)) & (v[:, 0] <= np.percentile(v[:, 0], hi))
        c = v[m, 1:]
        return c.mean(0), c.std(0) + 1e-4
    parts = [(lo, hi, spread(a, lo, hi), spread(b, lo, hi)) for lo, hi in ((0, 40), (30, 70), (60, 100))]
    mids = [np.percentile(a[:, 0], (lo + hi) / 2) for lo, hi, *_ in parts]
    mids = np.maximum.accumulate(np.array(mids) + np.arange(3) * 1e-4)

    def change(rgb):
        v = _lab(rgb)
        L, out = v[:, 0], []
        for k in (0, 1):
            ma, sa, mb, sb = (np.interp(L, mids, [f(q)[k] for q in parts]) for f in (lambda q: q[2][0], lambda q: q[2][1], lambda q: q[3][0], lambda q: q[3][1]))
            ratio = 1 + (np.clip(sb / sa, .5, 2.0) - 1) * strength
            out.append((v[:, 1 + k] - ma) * ratio + ma + (mb - ma) * strength)
        return _rgb(np.stack([np.interp(L, xs, ys), *out], -1))
    return change

# ---------------------------------------------------------------- looking at numbers

def scopes(path, out=None, at=None):
    """Measure a shot's colour as a colourist does. out: also draw waveform, parade and vectorscope beside the picture.
    Returns light and dark ends, clipped shares, cast of the greys and of the skin, saturation, and what to change."""
    f = frames(path, 6 if at is None else 1, 256, at, .2 if at is not None else None)
    v, y = _lab(f.reshape(-1, 3)), (f.reshape(-1, 3) @ np.array([.2126, .7152, .0722]))
    C, ang = np.hypot(v[:, 1], v[:, 2]), np.degrees(np.arctan2(v[:, 2], v[:, 1])) % 360
    grey = (C < np.percentile(C, 35)) & (v[:, 0] > .25) & (v[:, 0] < .9)
    skin = (np.abs((ang - 55 + 180) % 360 - 180) < 28) & (C > .035) & (C < .16) & (v[:, 0] > .35) & (v[:, 0] < .88)
    r = {'black': round(float(np.percentile(y, 1)), 3), 'middle': round(float(np.percentile(y, 50)), 3), 'white': round(float(np.percentile(y, 99)), 3),
         'crushed': round(float((y < .008).mean() * 100), 1), 'burnt': round(float((f.reshape(-1, 3).min(1) > .992).mean() * 100), 1), 'saturation': round(float(C.mean()), 3),
         'cast': [round(float(k), 3) for k in (np.median(v[grey, 1:], 0) if grey.any() else (0, 0))], 'skin_share': round(float(skin.mean() * 100), 1),
         'skin_hue': round(float(np.median(ang[skin])), 0) if skin.mean() > .01 else None}
    todo = []
    if r['crushed'] > 12:
        todo.append('dark parts are gone: grade(blacks=.2, shadows=.2)')
    if r['burnt'] > 3:
        todo.append('bright parts are burnt: grade(highlights=-.4, whites=-.3)')
    if r['white'] < .55 and r['middle'] < .2:
        todo.append('dull and dark: grade(exposure=.4)')
    if r['white'] - r['black'] < .45:
        todo.append('flat: grade(contrast=.25)')
    if math.hypot(*r['cast']) > .03:
        warm = r['cast'][1] > 0
        todo.append(f"the greys lean {'yellow' if warm else 'blue'}{' and red' if r['cast'][0] > .015 else ' and green' if r['cast'][0] < -.015 else ''}: grade(temperature={-.2 if warm else .2}), unless the light is meant so")
    if r['skin_hue'] is not None and not 38 <= r['skin_hue'] <= 72:
        todo.append(f"skin leans {'red' if r['skin_hue'] < 38 else 'green'}: grade(tint={-.15 if r['skin_hue'] < 38 else .15}) or grade(only='skin', hue={round(55 - r['skin_hue'])})")
    r['todo'] = todo
    if out:
        pick = ['-ss', at if at is not None else probe(path)['duration'] / 2]
        if not probe(path)['duration'] or probe(path)['duration'] < .2:
            pick = []
        ff(*pick, '-i', path, '-frames:v', 1, '-filter_complex', "[0:v]format=yuv444p,split=4[a][b][c][d];[a]scale=960:540:force_original_aspect_ratio=decrease,pad=960:540:-1:-1[p];"
           "[b]scale=960:-2,waveform=m=column:i=.12:g=green:o=.6,format=yuv444p,scale=960:540[w];[c]scale=960:-2,format=gbrp,waveform=m=column:d=parade:c=7:i=.12:g=green:o=.6,format=yuv444p,scale=960:540[r];"
           "[d]scale=720:-2,format=yuv444p,vectorscope=m=color3:g=color:o=.8:i=.3,format=yuv444p,scale=540:540,pad=960:540:-1:-1[v];[p][w]hstack[t];[r][v]hstack[u];[t][u]vstack", out)
    return r

# ---------------------------------------------------------------- following

class Track:
    """Where something is in every frame: x, y as shares of the picture, and how sure."""

    def __init__(self, x, y, sure, fps, scale=None):
        self.x, self.y, self.sure, self.fps, self.scale = map(np.asarray, (x, y, sure, fps, scale if scale is not None else np.ones(len(x))))

    def soft(self, seconds=0.25):
        """Without the shiver."""
        n = max(1, int(seconds * self.fps)) | 1
        k = np.hanning(n + 2)[1:-1]
        s = lambda v: np.convolve(np.pad(v, n // 2, 'edge'), k / k.sum(), 'valid')
        return Track(s(self.x), s(self.y), self.sure, self.fps, s(self.scale))

    @property
    def lost(self):
        """Seconds at which it was not found."""
        return [round(float(i / self.fps), 2) for i in np.flatnonzero(self.sure < .5)]


def _shift(a, b):
    """Where picture b sits best on a (normalised correlation); both small and grey: (x, y, sure)."""
    h, w = b.shape
    H, W = a.shape
    n = (2 ** math.ceil(math.log2(H + h)), 2 ** math.ceil(math.log2(W + w)))
    t = b - b.mean()
    c = np.fft.irfft2(np.fft.rfft2(a, n) * np.conj(np.fft.rfft2(t, n)), n)[:H - h + 1, :W - w + 1]
    S = np.pad(np.cumsum(np.cumsum(a, 0), 1), ((1, 0), (1, 0)))
    Q = np.pad(np.cumsum(np.cumsum(a * a, 0), 1), ((1, 0), (1, 0)))
    box = lambda I: I[h:, w:] - I[:-h, w:] - I[h:, :-w] + I[:-h, :-w]
    r = c / (np.sqrt(np.maximum(box(Q) - box(S) ** 2 / (h * w), 1e-6)) * math.sqrt((t * t).sum() + 1e-9))
    y, x = np.unravel_index(np.argmax(r), r.shape)
    fine = []
    for v, k, m in ((r[y], x, W - w), (r[:, x], y, H - h)):   # Between the pixels.
        d = (v[k - 1] - v[k + 1]) / (2 * (v[k - 1] - 2 * v[k] + v[k + 1]) - 1e-12) if 0 < k < m else 0
        fine.append(k + float(np.clip(d, -.5, .5)))
    return fine[0], fine[1], float(r[y, x])


def follow(path, x, y, size=0.08, start=0.0, length=None, reach=0.10, wide=640):
    """Follow a point through a shot: x, y in its first frame, size of the patch, all as shares of the width or height. Pick a spot with
    a clear corner or pattern. Returns a Track; look at .lost before you trust it."""
    i = probe(path)
    W, H = wide, round(wide * i['height'] / i['width'] / 2) * 2
    raw = ff(*(['-ss', start] if start else []), '-i', path, *(['-t', length] if length else []), '-an', '-vf', f'scale={W}:{H}:flags=area,format=gray', '-f', 'rawvideo', '-', binary=True)
    v = np.frombuffer(raw, np.uint8).reshape(-1, H, W).astype(np.float32)
    r, R = max(6, int(size * W / 2)), int(reach * W)
    cx, cy, zoom, speed = x * W, y * H, 1.0, np.zeros(2)

    def patch(f, px, py, r_):
        gx, gy = px + np.arange(-r_, r_ + 1), py + np.arange(-r_, r_ + 1)
        ix, iy = np.clip(gx, 0, W - 1.001), np.clip(gy, 0, H - 1.001)
        x0, y0 = ix.astype(int), iy.astype(int)
        fx, fy = ix - x0, (iy - y0)[:, None]
        return (f[y0][:, x0] * (1 - fx) + f[y0][:, x0 + 1] * fx) * (1 - fy) + (f[y0 + 1][:, x0] * (1 - fx) + f[y0 + 1][:, x0 + 1] * fx) * fy

    def resized(p, k):
        n = max(5, int(round((p.shape[0] - 1) * k / 2)))
        g = np.linspace(0, p.shape[0] - 1.001, 2 * n + 1)
        j = g.astype(int)
        f = g - j
        a = p[:, j] * (1 - f) + p[:, j + 1] * f
        return a[j] * (1 - f[:, None]) + a[j + 1] * f[:, None]
    first = patch(v[0], cx, cy, r)
    look, out = first.copy(), [(cx, cy, 1.0, 1.0)]
    for f in v[1:]:
        gx, gy = cx + speed[0], cy + speed[1]
        best = None
        for k in (zoom, zoom * .985, zoom * 1.015):
            t = resized(look, k)
            q = t.shape[0] // 2
            a = patch(f, gx, gy, R + q)
            sx, sy, sure = _shift(a, t)
            if best is None or sure > best[2] + .002:
                best = (gx - R + sx, gy - R + sy, sure, k)
        nx, ny, sure, k = best
        if sure > .45:
            speed = .6 * speed + .4 * np.array([nx - cx, ny - cy])
            cx, cy, zoom = nx, ny, k
            if sure > .8:   # Learn how it changes, but never forget what it was.
                new = resized(patch(f, cx, cy, max(5, int(round(r * zoom)))), 1 / zoom)
                if new.shape == look.shape:
                    look = .90 * look + .06 * new + .04 * first
        else:
            cx, cy = cx + speed[0], cy + speed[1]
            speed = speed * .8
        out.append((cx, cy, sure, zoom))
    o = np.array(out)
    return Track(o[:, 0] / W, o[:, 1] / H, o[:, 2], i['fps'], o[:, 3])


def subject(path, start=0.0, length=None):
    """Where the eye goes in each frame, found from movement, contrast and colour: for reframing when there is nothing to track."""
    i = probe(path)
    W, H, fps = 96, max(8, round(96 * i['height'] / i['width'] / 2) * 2), min(12, i['fps'])
    raw = ff(*(['-ss', start] if start else []), '-i', path, *(['-t', length] if length else []), '-an', '-vf', f'fps={fps},scale={W}:{H}:flags=area,format=rgb24', '-f', 'rawvideo', '-', binary=True)
    v = np.frombuffer(raw, np.uint8).reshape(-1, H, W, 3).astype(float) / 255
    lab = np.stack([_lab(f) for f in v])
    move = np.abs(np.diff(lab[..., 0], axis=0, append=lab[-1:, ..., 0]))
    move = np.maximum(0, move - np.median(move, (1, 2), keepdims=True))
    odd = np.linalg.norm(lab - np.median(lab, (1, 2), keepdims=True), axis=-1)
    edge = np.abs(np.gradient(lab[..., 0], axis=1)) + np.abs(np.gradient(lab[..., 0], axis=2))
    ang = np.degrees(np.arctan2(lab[..., 2], lab[..., 1]))
    skin = (np.abs(ang - 55) < 22) & (np.hypot(lab[..., 1], lab[..., 2]) > .04) & (lab[..., 0] > .35)
    n = lambda a: a / (a.mean((1, 2), keepdims=True) + 1e-6)
    s = n(move) * 1.2 + n(odd) * .7 + n(edge) * .5 + skin * 2.5
    s = s ** 2 * np.exp(-((np.arange(W) / W - .5) / .5) ** 2)
    x = (s.sum(1) * np.arange(W)).sum(1) / s.sum((1, 2)) / W
    y = (s.sum(2) * np.arange(H)).sum(1) / s.sum((1, 2)) / H
    t = np.arange(int(round(len(x) / fps * i['fps']))) / i['fps'] * fps
    return Track(np.interp(t, np.arange(len(x)), x), np.interp(t, np.arange(len(y)), y), np.ones(len(t)), i['fps']).soft(1.6)

# ---------------------------------------------------------------- the shot itself

class Clip:
    """A shot to work on; see the top of this file. Every method returns the clip, so they chain."""

    def __init__(self, source, start=0.0, length=None, fps=None):
        """source: a film, a still, or a frame pattern such as 'sea_%04d.png' (then give fps)."""
        self.tmp, self.n, self.fps = scratch('post'), 0, fps
        source = str(source)
        still, pattern = source.lower().endswith(('.png', '.jpg', '.jpeg', '.webp')) and '%' not in source, '%' in source
        args = ['-framerate', fps or 24, '-start_number', 1 + round(start * (fps or 24)), '-i', source] if pattern else ['-loop', 1, '-framerate', fps or 24, '-t', length or 3, '-i', source] if still else [*(['-ss', start] if start else []), '-i', source]
        self.path = self._next()
        self.sound = not (still or pattern) and probe(source)['sound']
        size = 'scale=trunc(iw/2)*2:trunc(ih/2)*2'
        ff(*args, *(['-t', length] if length else []), '-vf', f'{size}' + (f',fps={fps}' if fps and not (still or pattern) else ''), *self._good(), *(['-c:a', 'pcm_s16le', '-ar', RATE] if self.sound else ['-an']), self.path)

    def __del__(self):
        shutil.rmtree(getattr(self, 'tmp', ''), ignore_errors=True)

    def _next(self, end='mkv'):
        self.n += 1
        return os.path.join(self.tmp, f'{self.n:03d}.{end}')

    @staticmethod
    def _good():
        return ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', 6, '-pix_fmt', 'yuv444p10le']

    @property
    def info(self):
        return probe(self.path)

    def _run(self, vf=None, inputs=(), graph=None, af=None, more=(), keep=True):
        """One step: a filter line, or a graph that ends in [out]."""
        out = self._next()
        sound = ['-map', '0:a?', *(['-af', af] if af else []), '-c:a', 'pcm_s16le'] if keep and self.sound else ['-an']
        put = ['-filter_complex', graph, '-map', '[out]'] if graph else ['-vf', vf, '-map', '0:v']
        ff('-i', self.path, *inputs, *put, *sound, *self._good(), *more, out)
        os.remove(self.path)
        self.path = out
        return self

    def filter(self, text):
        """Any FFmpeg video filters."""
        return self._run(text)

    # -- colour

    def _colours(self, fn, window=None):
        lut = cube(self._next('cube'), fn)
        f = f"format=gbrp16le,lut3d=file='{_esc(lut)}':interp=tetrahedral"
        if window is None:
            return self._run(f)
        return self._through(f, window)

    def grade(self, look=None, inside=None, **how):
        """Colour. look: a name in GRADES, to which `how` adds. exposure (stops); contrast, temperature (+ warm), tint (+ magenta), vibrance,
        blacks, shadows, highlights, whites: about -1 to 1; saturation (1 = as is); lift, gamma, gain: one number or (r, g, b);
        shadow_tint, light_tint: colours; curve: [(in, out), ...]; bleach; amount 0-1. only: change one colour ('sky', 'leaves',
        'skin', 'red', ... or degrees), with hue= to turn it. inside: a window() so that only part of the picture changes."""
        words = {**(GRADES[look] if look else {}), **how}
        return self._colours(lambda c: tone(c, **words), inside)

    def match(self, other, at=None, strength=0.9):
        """Give this shot the light and colour of another one. at: seconds in the other film; stills work too."""
        a, b = frames(self.path, 8), frames(other, 6 if at is None else 1, 192, at, .2 if at is not None else None)
        return self._colours(alike(a, b, strength))

    def lut(self, path, amount=1.0):
        """A look from a .cube file."""
        f = f"lut3d=file='{_esc(str(path))}':interp=tetrahedral"
        return self._run(f'format=gbrp16le,{f}') if amount >= 1 else self._run(graph=f'[0:v]format=gbrp16le,split[a][b];[b]{f}[c];[a][c]blend=all_mode=normal:all_opacity={1 - amount}[out]')

    # -- part of the picture

    def window(self, x=.5, y=.5, w=.3, h=.3, soft=.35, shape='round', track=None, outside=False):
        """A soft area for grade(inside=...) and blur(inside=...): centre and size as shares of the picture; track: a Track it follows."""
        return dict(x=x, y=y, w=w, h=h, soft=soft, shape=shape, track=track, outside=outside)

    def _through(self, vf, m):
        """Apply filters inside a window only."""
        i = self.info
        W, H, n = 320, max(2, round(320 * i['height'] / i['width'] / 2) * 2), max(1, round(i['duration'] * i['fps']))
        t = m['track']
        count = 1 if t is None else n
        gx, gy = (np.arange(W) + .5) / W, ((np.arange(H) + .5) / H)[:, None]
        out = np.empty((count, H, W), np.uint8)
        for k in range(count):
            j = min(k, len(t.x) - 1) if t is not None else 0
            cx, cy, z = (t.x[j] + (m['x'] - t.x[0] if m['x'] != .5 else 0), t.y[j] + (m['y'] - t.y[0] if m['y'] != .5 else 0), t.scale[j]) if t is not None else (m['x'], m['y'], 1)
            u, v = (gx - cx) / (m['w'] * z / 2), (gy - cy) / (m['h'] * z / 2)
            d = np.hypot(u, v) if m['shape'] == 'round' else np.maximum(np.abs(u), np.abs(v))
            a = np.clip((1 + m['soft'] / 2 - d) / max(.02, m['soft']), 0, 1)
            a = a * a * (3 - 2 * a)
            out[k] = ((1 - a if m['outside'] else a) * 255).astype(np.uint8)
        p = self._next('gray')
        out.tofile(p)
        mask = ['-f', 'rawvideo', '-pix_fmt', 'gray', '-s', f'{W}x{H}', '-r', i['fps'], '-i', p]
        still = f",loop=loop=-1:size=1" if count == 1 else ',tpad=stop=-1:stop_mode=clone'
        return self._run(inputs=mask, graph=f"[0:v]format=gbrp10le,split[a][b];[b]{vf},format=gbrp10le[c];[1:v]format=gray{still},scale={i['width']}:{i['height']}:flags=bicubic,format=gbrp10le[m];[a][c][m]maskedmerge[out]", more=['-frames:v', n])

    def blur(self, amount=.02, inside=None):
        """Blur; inside a window() that follows a Track it hides a face or a number plate."""
        f = f"gblur=sigma={self.info['width'] * amount:.1f}"
        return self._run(f) if inside is None else self._through(f, inside)

    # -- repair

    def shaking(self):
        """How far the picture jumps from frame to frame beside its smooth movement, as a share of the width; a hand is .004 to .02."""
        i = self.info
        W, H = 384, round(384 * i['height'] / i['width'] / 2) * 2
        raw = ff('-i', self.path, '-t', 4, '-an', '-vf', f'scale={W}:{H}:flags=area,format=gray', '-f', 'rawvideo', '-', binary=True)
        v = np.frombuffer(raw, np.uint8).reshape(-1, H, W).astype(np.float32)
        win = np.outer(np.hanning(H), np.hanning(W))
        F = np.fft.rfft2((v - v.mean((1, 2), keepdims=True)) * win)
        r = np.conj(F[:-1]) * F[1:]
        r = np.fft.irfft2(r / (np.abs(r) + 1e-3), (H, W))
        y, x = np.unravel_index(r.reshape(len(r), -1).argmax(1), (H, W))
        step = np.stack([np.where(x > W / 2, x - W, x), np.where(y > H / 2, y - H, y)], 1).astype(float)
        step[np.hypot(*step.T) > W * .09] = 0   # A cut, not a hand.
        way = np.cumsum(step, 0)
        if len(way) < 12:
            return 0.0
        k = np.ones(9) / 9
        calm = np.stack([np.convolve(np.pad(way[:, q], 4, 'edge'), k, 'valid') for q in (0, 1)], 1)
        return float(np.hypot(*(way - calm).T).mean() / W)

    def worth(self):
        """How good its light is as it stands: to choose the shot the others are matched to."""
        s = scopes(self.path)
        return s['white'] - s['black'] - abs(s['middle'] - .28) - 6 * math.hypot(*s['cast']) - s['crushed'] / 40 - s['burnt'] / 20 + min(.1, s['saturation'])

    def repair(self):
        """Measures shake, light and colour, and repairs only what is off. Returns what it did, in words."""
        did, shake = [], self.shaking()
        if shake > .004:
            self.steady(min(1, .4 + shake * 20))
            did.append(f'steadied (it shook by {shake * 100:.1f} % of the width)')
        for _ in range(3):
            s, how = scopes(self.path), {}
            a, b = s['cast']
            if math.hypot(a, b) > .012:
                how.update(temperature=float(np.clip(-b * 6, -.5, .5)), tint=float(np.clip(-a * 7, -.5, .5)))
            if s['middle'] < .13 and s['white'] < .75 or s['white'] < .5:
                how['exposure'] = float(np.clip(math.log2(.80 / max(s['white'], .2)), .1, 1.2))
            elif s['burnt'] > 4:
                how.update(highlights=-.35, whites=-.25)
            if s['white'] - s['black'] < .5 and 'exposure' not in how:
                how['contrast'] = .2
            if not how:
                break
            self.grade(**how)
            did.append('corrected ' + ', '.join({'temperature': 'the colour of the light', 'tint': 'its tint', 'exposure': 'the exposure', 'highlights': 'burnt parts', 'whites': 'burnt parts', 'contrast': 'the contrast'}[k] for k in how))
        return list(dict.fromkeys(did))

    def steady(self, strength=.5):
        """Take the shake out of a hand-held shot. It has to zoom in a little to hide the edges."""
        i, trf = self.info, self._next('trf').replace('\\', '/')
        name = os.path.basename(trf)
        here = os.getcwd()
        src, out = os.path.abspath(self.path), os.path.abspath(self._next())
        try:   # vid.stab cannot read a path with a drive letter.
            os.chdir(self.tmp)
            ff('-i', src, '-vf', f'format=yuv420p,vidstabdetect=shakiness=8:accuracy=15:result={name}', '-f', 'null', '-')
            ff('-i', src, '-vf', f"format=yuv420p,vidstabtransform=input={name}:smoothing={max(3, int(i['fps'] * (.4 + strength * 1.6)))}:optzoom=1:maxangle=.02:interpol=bicubic,unsharp=5:5:.35:3:3:.0", *(['-c:a', 'copy'] if self.sound else ['-an']), *self._good(), out)
        finally:
            os.chdir(here)
        self.path = out
        return self

    def denoise(self, amount=.5):
        """Less grain and blotches from a dark or old recording."""
        return self._run(f'hqdn3d={1.5 + 5 * amount:.1f}:{1 + 4 * amount:.1f}:{3 + 9 * amount:.1f}:{3 + 8 * amount:.1f},atadenoise=0a={.01 + .03 * amount:.3f}:1a={.01 + .03 * amount:.3f}:s=7,deband=1thr=.012:2thr=.012:3thr=.012')

    def deflicker(self):
        """Even out light that pumps: lamps, time-lapses."""
        return self._run('deflicker=size=9:mode=pm')

    def sharpen(self, amount=.4):
        return self._run(f'cas={min(1, amount)}')

    def size(self, width, height=None, fit='fill'):
        """Scale cleanly. fit: 'fill' crops, 'whole' puts the rest over a blurred copy of itself."""
        i = self.info
        h = height or round(width * i['height'] / i['width'] / 2) * 2
        up = ',cas=.35' if width > i['width'] * 1.1 else ''
        if fit == 'whole':
            return self._run(graph=f'[0:v]split[a][b];[a]scale={width}:{h}:force_original_aspect_ratio=increase,crop={width}:{h},gblur=sigma={width * .03:.0f},eq=brightness=-.10:saturation=.8[c];[b]scale={width}:{h}:force_original_aspect_ratio=decrease:flags=lanczos{up}[d];[c][d]overlay=(W-w)/2:(H-h)/2:format=yuv444p10[out]')
        return self._run(f'scale={width}:{h}:force_original_aspect_ratio=increase:flags=lanczos+accurate_rnd,crop={width}:{h}{up},setsar=1')

    # -- time

    def slow(self, rate=.5, smooth=True):
        """Slow motion. smooth: works out new frames between the old ones (about 1-3 s of computing for each frame in Full HD); look for
        tearing where things cross. Sound is slowed with its pitch kept."""
        i = self.info
        f = f"setpts=(PTS-STARTPTS)/{rate}" + (f",minterpolate=fps={i['fps']:.4f}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1:scd=none" if smooth and rate < 1 else f",fps={i['fps']:.4f}")
        return self._run(f, af=f'rubberband=tempo={rate}' if self.sound else None)

    def ramp(self, *points):
        """Speed that changes: ramp((0, 1), (1.0, 1), (1.3, .3), (2.2, .3), (2.6, 1.5)). Seconds of the source and the speed there;
        it slides from one to the next. The sound follows like a tape."""
        i = self.info
        p = sorted(points)
        s = np.linspace(0, i['duration'], 241)
        v = np.maximum(.05, np.interp(s, [q[0] for q in p], [q[1] for q in p]))
        t = np.r_[0, np.cumsum(np.diff(s) / ((v[1:] + v[:-1]) / 2))]
        n = max(1, int(t[-1] * i['fps']))
        want = np.interp(np.arange(n) / i['fps'], t, s) * i['fps']
        pick = np.clip(np.round(want).astype(int), 0, max(0, round(i['duration'] * i['fps']) - 1))
        wave_ = None
        if self.sound:
            x = load(self.path, mono=False)
            u = np.interp(np.arange(int(t[-1] * RATE)) / RATE, t, s) * RATE
            wave_ = write(self._next('wav'), np.stack([np.interp(u, np.arange(len(x)), x[:, k]) for k in (0, 1)], 1))
        out, fold = self._next(), os.path.join(self.tmp, f'f{self.n}')
        os.makedirs(fold)
        ff('-i', self.path, '-an', '-pix_fmt', 'rgb48be', '-compression_level', 1, '-start_number', 0, os.path.join(fold, '%05d.png'))
        last = len(os.listdir(fold)) - 1
        with open(os.path.join(fold, 'list.txt'), 'w', newline='\n') as f:
            f.writelines(f"file '{min(k, last):05d}.png'\nduration {1 / i['fps']:.6f}\n" for k in pick)
        ff('-f', 'concat', '-safe', 0, '-i', os.path.join(fold, 'list.txt'), *(['-i', wave_] if wave_ else []), '-vf', f"fps={i['fps']:.4f}", *self._good(), *(['-c:a', 'pcm_s16le'] if wave_ else []), '-frames:v', n, out)
        shutil.rmtree(fold, ignore_errors=True)
        self.path = out
        return self

    def reverse(self):
        return self._run('reverse', af='areverse' if self.sound else None)

    def freeze(self, at, seconds=1.0):
        """Hold the picture at a moment; the sound pauses with it."""
        i = self.info
        k = round(at * i['fps'])
        g = f"[0:v]split[a][b];[a]trim=end_frame={k + 1},tpad=stop_mode=clone:stop_duration={seconds}[c];[b]trim=start_frame={k + 1},setpts=PTS-STARTPTS[d];[c][d]concat=n=2:v=1[out]"
        if not self.sound:
            return self._run(graph=g)
        x = load(self.path, mono=False)
        c = int(at * RATE)
        w = write(self._next('wav'), np.concatenate([x[:c], np.zeros((int(seconds * RATE), 2)), x[c:]]))
        self._run(graph=g, keep=False)
        out = self._next()
        ff('-i', self.path, '-i', w, '-map', '0:v', '-map', '1:a', '-c', 'copy', out)
        self.path = out
        return self

    # -- several pictures in one

    def key(self, over, colour=None, clean=.09, solid=.03, spill=1.0, start=0.0):
        """Green or blue screen: put this shot over another film, a still or a colour such as '#203040'. Keeps hair, glass and motion blur
        see-through. colour: the screen's; found from the edges when not given. clean: raise it when the screen still shows (shadows, folds);
        solid: raise it when the subject gets holes; spill: how much of the screen's light is taken off the edges.
        Then match() or grade() the subject to the new place."""
        i = self.info
        if colour is None:
            f = frames(self.path, 4, 96)
            rim = np.concatenate([f[:, :6].reshape(-1, 3), f[:, :, :5].reshape(-1, 3), f[:, :, -5:].reshape(-1, 3)])
            strong = rim.max(1) - np.sort(rim, 1)[:, 1]
            colour = np.median(rim[strong >= np.percentile(strong, 45)], 0)
        c = _colour(colour)
        n = 2 if c[2] > c[1] else 1
        others = [k for k in range(3) if k != n]
        full = c[n] - max(c[others])
        if full < .12:
            raise ValueError('no green or blue screen found at the edges: give its colour')
        W, H = i['width'], i['height']

        def light(rgb):   # How much of the screen shines through: green beyond what red and blue explain.
            return np.clip((rgb[:, n] - rgb[:, others].max(1)) / full, 0, 1)

        def screen(rgb):
            return np.clip((light(rgb) - solid) / (1 - clean - solid), 0, 1)

        def subject_(rgb):
            q = np.maximum(rgb - light(rgb)[:, None] * c, 0) * (1 - np.clip((screen(rgb) - .9) / .1, 0, 1))[:, None]
            q[:, n] = np.minimum(q[:, n], q[:, n] * (1 - spill) + spill * (q[:, others].max(1) * .6 + q[:, others].mean(1) * .4))
            return q
        la, lb = cube(self._next('cube'), lambda v: np.repeat(1 - screen(v)[:, None], 3, 1), 65), cube(self._next('cube'), subject_, 65)
        flat = isinstance(over, str) and over.startswith('#')
        still = not flat and str(over).lower().endswith(('.png', '.jpg', '.jpeg', '.webp'))
        back = ['-f', 'lavfi', '-i', f"color=0x{over[1:]}:s={W}x{H}:r={i['fps']}"] if flat else ['-loop', 1, '-framerate', i['fps'], '-i', over] if still else ['-ss', start, '-stream_loop', -1, '-i', over]
        g = (f"[0:v]scale=flags=bicubic+full_chroma_int+accurate_rnd,format=gbrp10le,split[a][b];[a]lut3d=file='{_esc(la)}':interp=tetrahedral,lutrgb=r='maxval-val':g='maxval-val':b='maxval-val'[m];[b]lut3d=file='{_esc(lb)}':interp=tetrahedral[f];"
             f"[1:v]fps={i['fps']:.4f},scale={W}:{H}:force_original_aspect_ratio=increase,crop={W}:{H},setsar=1,format=gbrp10le[g];[g][m]blend=all_mode=multiply:shortest=1[h];[h][f]blend=all_mode=addition[out]")
        return self._run(inputs=back, graph=g)

    def pin(self, image, track, x=0.0, y=0.0, width=.2, at=0.0, length=None):
        """Stick a picture (with see-through parts), or a film, onto something that moves. x, y: how far from the tracked point; width: share of the
        picture. For words, make the picture with label()."""
        i = self.info
        W, H = i['width'], i['height']
        still = str(image).lower().endswith(('.png', '.webp', '.jpg', '.jpeg'))
        w = round(W * width / 2) * 2
        cmd = self._next('txt')
        t = track
        with open(cmd, 'w', newline='\n') as f:
            f.writelines(f"{max(0, k / i['fps'] - .001):.4f} overlay@pin x {(t.x[k] + x) * W:.2f}-w/2, overlay@pin y {(t.y[k] + y) * H:.2f}-h/2;\n" for k in range(len(t.x)))
        end = at + (length or 1e5)
        return self._run(inputs=[*(['-loop', 1, '-framerate', i['fps']] if still else []), '-i', image],
                         graph=f"[1:v]scale={w}:-2:flags=lanczos,format=rgba[p];[0:v]sendcmd=f='{_esc(cmd)}'[v];[v][p]overlay@pin=x={(t.x[0] + x) * W:.2f}-w/2:y={(t.y[0] + y) * H:.2f}-h/2:eval=frame:format=yuv444p10:shortest={int(still)}:eof_action=pass:enable='between(t,{at},{end})'[out]")

    def beside(self, other, corner='bottom right', width=.30, round_=.12, margin=.03, at=0.0, start=0.0):
        """Picture in picture, with round corners and a shadow: a speaker over a screen, a reaction over a game."""
        i = self.info
        o = probe(other)
        W, H = i['width'], i['height']
        w = round(W * width / 2) * 2
        h = round(w * o['height'] / o['width'] / 2) * 2
        r, m = round_ * min(w, h), round(margin * W)
        x = m if 'left' in corner else (W - w) // 2 if 'middle' in corner else W - w - m
        y = m if 'top' in corner else H - h - m
        gy, gx = np.mgrid[0:h, 0:w]
        d = np.hypot(np.maximum(0, np.abs(gx - w / 2 + .5) - (w / 2 - r)), np.maximum(0, np.abs(gy - h / 2 + .5) - (h / 2 - r)))
        p = self._next('gray')
        (np.clip(r - d + .5, 0, 1) * 255).astype(np.uint8).tofile(p)
        pad = max(8, w // 20)
        return self._run(inputs=['-ss', start, '-i', other, '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', f'{w}x{h}', '-r', i['fps'], '-i', p],
                         graph=f"[2:v]loop=loop=-1:size=1,split[m][n];[1:v]fps={i['fps']:.4f},scale={w}:{h}:flags=lanczos,format=yuv444p[a];[a][m]alphamerge[c];"
                               f"[n]pad={w + 4 * pad}:{h + 4 * pad}:{2 * pad}:{2 * pad}:black,gblur=sigma={pad * .7:.1f},lut=y=val*.55[sm];color=black:s={w + 4 * pad}x{h + 4 * pad}:r={i['fps']}[bk];[bk][sm]alphamerge[s];"
                               f"[0:v][s]overlay={x - 2 * pad}:{y - 2 * pad + pad // 2}:shortest=1:enable='gte(t,{at})'[t];[t][c]overlay={x}:{y}:format=yuv444p10:eof_action=pass:enable='gte(t,{at})'[out]")

    def reframe(self, width=1080, height=1920, track=None, soft=1.0):
        """Another shape, such as 9:16 from 16:9, with the frame following the subject: a Track, or what subject() finds."""
        i = self.info
        t = (track or subject(self.path)).soft(soft)
        k = max(width / i['width'], height / i['height'])
        w, h = round(i['width'] * k / 2) * 2, round(i['height'] * k / 2) * 2
        cmd = self._next('txt')
        with open(cmd, 'w', newline='\n') as f:
            f.writelines(f"{max(0, q / i['fps'] - .001):.4f} crop@frame x {np.clip(t.x[q] * w - width / 2, 0, w - width):.2f}, crop@frame y {np.clip(t.y[q] * h - height * .45, 0, h - height):.2f};\n" for q in range(len(t.x)))
        return self._run(f"scale={w}:{h}:flags=lanczos,sendcmd=f='{_esc(cmd)}',crop@frame={width}:{height}:{np.clip(t.x[0] * w - width / 2, 0, w - width):.1f}:{np.clip(t.y[0] * h - height * .45, 0, h - height):.1f},setsar=1")

    # -- effects

    def effect(self, kind='glow', amount=.5, at=0.0, length=None):
        """glow, halation (red light round lamps), split (coloured edges), vhs, old film, tilt shift, trails, zoom blur, leak (light leaking in)."""
        a, W, H, fps = amount, self.info['width'], self.info['height'], self.info['fps']
        on = f"between(t,{at},{at + (length or 1e5)})"
        g = {'glow': f"split[a][b];[b]lutrgb=r='max(val-maxval*.55,0)*2':g='max(val-maxval*.55,0)*2':b='max(val-maxval*.55,0)*2',gblur=sigma={W * .018:.1f}[c];[a][c]blend=all_mode=screen:all_opacity={a}",
             'halation': f"split[a][b];[b]lutrgb=r='max(val-maxval*.62,0)*2.4':g='max(val-maxval*.62,0)*.7':b='max(val-maxval*.62,0)*.2',gblur=sigma={W * .009:.1f}[c];[a][c]blend=all_mode=screen:all_opacity={a}",
             'split': f"rgbashift=rh={-round(W * .006 * a)}:bh={round(W * .006 * a)}",
             'vhs': f"rgbashift=rh={-round(W * .004 * a)}:bh={round(W * .004 * a)},gblur=sigma={W * .0012:.1f}:sigmaV=.1,noise=alls={round(26 * a)}:allf=t,eq=saturation={1 + .25 * a}:contrast=.94,drawgrid=w=iw:h=4:t=1:c=black@{.22 * a}",
             'old film': f"hue=s={1 - a},noise=alls={round(30 * a)}:allf=t,eq=contrast=1.1:brightness='.025*sin(t*31)*{a}':eval=frame,vignette=PI/{5.5 - a:.1f}",
             'tilt shift': f"split=3[a][b][m];[b]gblur=sigma={W * .012 * a:.1f}[c];[m]format=yuv444p10le,geq=lum='1023*clip(abs(Y/H-.55)*4.2-.55,0,1)':cb=512:cr=512,format=gray10le,format=gbrp10le[n];[a][c][n]maskedmerge",
             'trails': f"lagfun=decay={.80 + .17 * a}", 'zoom blur': ','.join(f"split[z{k}][y{k}];[y{k}]scale=iw*{1 + .012 * a * 2 ** k}:-2,crop={W}:{H}[x{k}];[z{k}][x{k}]blend=all_mode=average" for k in range(4)),
             'leak': f"split[a][b];[b]geq=r='1023*clip(1.25-hypot(X/W-.02-.10*sin(T*1.3),Y/H-.35-.2*sin(T*.9))*1.7,0,1)':g='1023*.42*clip(1.1-hypot(X/W+.02-.10*sin(T*1.3),Y/H-.35-.2*sin(T*.9))*1.9,0,1)':b='1023*.10*clip(1-hypot(X/W+.06,Y/H-.35)*2,0,1)'[c];[a][c]blend=all_mode=screen:all_opacity={a}"}[kind]
        if at or length:
            return self._run(graph=f"[0:v]format=gbrp10le,split[k][w];[w]{g},format=gbrp10le[e];[k][e]blend=all_mode=normal:all_opacity=0:enable='{on}'[out]")
        return self._run(graph=f'[0:v]format=gbrp10le,{g}[out]')

    # -- out

    def save(self, path, kind=None, quality=16):
        """Write the shot. kind: 'edit' for .mkv (nearly lossless, for edit.Film), 'web' for .mp4, 'prores' for .mov, 'hevc' (10 bit), 'gif'."""
        kind = kind or {'mp4': 'web', 'mov': 'prores', 'gif': 'gif'}.get(str(path).rsplit('.', 1)[-1].lower(), 'edit')
        a = ['-c:a', 'aac', '-b:a', '256k'] if kind in ('web', 'hevc') else ['-c:a', 'pcm_s16le']
        v = {'edit': ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', 10, '-pix_fmt', 'yuv420p'], 'web': ['-c:v', 'libx264', '-preset', 'slow', '-crf', quality, '-pix_fmt', 'yuv420p', '-movflags', '+faststart'],
             'prores': ['-c:v', 'prores_ks', '-profile:v', 3, '-pix_fmt', 'yuv422p10le', '-vendor', 'apl0'], 'hevc': ['-c:v', 'libx265', '-preset', 'medium', '-crf', quality + 2, '-pix_fmt', 'yuv420p10le', '-tag:v', 'hvc1', '-x265-params', 'log-level=error'],
             'gif': ['-an', '-vf', "fps=15,scale='min(640,iw)':-2:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=sierra2_4a"]}[kind]
        ff('-i', self.path, *v, *(a if self.sound and kind != 'gif' else ['-an']), path)
        return str(path)


def wall(sources, path, width=1920, height=1080, gap=.006, length=None, fps=24, back='black'):
    """Several films at once: 2 side by side (or above each other in a tall film), 3 or 4 in a grid, up to 16."""
    n = len(sources)
    cols = 1 if n <= 3 and height > width else n if n <= 3 else math.ceil(math.sqrt(n))
    rows, g = math.ceil(n / cols), round(gap * width / 2) * 2
    w, h = (width - g * (cols + 1)) // cols // 2 * 2, (height - g * (rows + 1)) // rows // 2 * 2
    span = length or min(probe(s)['duration'] for s in sources)
    parts = [f'color={back}:s={width}x{height}:r={fps}:d={span}[b0]']
    for k, _ in enumerate(sources):
        parts.append(f'[{k}:v]fps={fps},scale={w}:{h}:force_original_aspect_ratio=increase:flags=lanczos,crop={w}:{h},setsar=1[c{k}]')
        parts.append(f'[b{k}][c{k}]overlay={g + (k % cols) * (w + g)}:{g + (k // cols) * (h + g)}:eof_action=repeat[b{k + 1}]')
    ff(*sum((['-i', s] for s in sources), []), '-filter_complex', ';'.join(parts), '-map', f'[b{n}]', '-t', span, '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', 10, '-pix_fmt', 'yuv420p', path)
    return str(path)

# ---------------------------------------------------------------- words on screen

STYLES = {   # size, colour, colour of the spoken word, outline, words at once, all capitals, y
    'pop': (.075, '#ffffff', '#ffe14d', 5, 3, True, .70), 'karaoke': (.050, '#ffffff', '#4dd2ff', 3, 7, False, .84), 'clean': (.042, '#ffffff', '#ffffff', 2, 8, False, .88),
    'bold': (.095, '#ffffff', '#ff5a3c', 6, 2, True, .60), 'soft': (.046, '#fff6e6', '#ffd9a0', 0, 6, False, .84)}


def _ass(t):
    c = max(0, round(t * 100))
    return f'{c // 360000}:{c // 6000 % 60:02d}:{c // 100 % 60:02d}.{c % 100:02d}'


def _bgr(c, alpha=0):
    r, g, b = (int(c[i:i + 2], 16) for i in (1, 3, 5))
    return f'&H{alpha:02X}{b:02X}{g:02X}{r:02X}'


def _clean(text):
    return re.sub(r'[{}\\]', '', text)


def words(lines):
    """Single words with times, from [{'start', 'end', 'text'}, ...]; lines that already have 'words' keep them."""
    out = []
    for q in lines:
        if q.get('words'):
            out += [dict(start=w['start'], end=w['end'], text=w.get('text') or w.get('word')) for w in q['words']]
            continue
        p = q['text'].split()
        size = np.cumsum([0] + [len(w) + 2.2 + 3 * w.endswith((',', '.', '?', '!', '\u0964')) for w in p])
        t = q['start'] + (q['end'] - q['start']) * size / max(1e-6, size[-1])
        out += [dict(start=float(a), end=float(b), text=w) for a, b, w in zip(t, t[1:], p)]
    return out


class Words:
    """Animated words for a film: live captions, name straps, counters, typing, credits. Then burn(film, out), or give .look to Film.save(look=...)."""

    def __init__(self, width=1080, height=1920):
        self.w, self.h, self.events, self.styles = width, height, [], []

    def _style(self, size, colour, edge=0, bold=True, align=5, box=None, spacing=0.0, latin=True):
        f = 'Segoe UI' if sys.platform == 'win32' else 'Helvetica Neue' if sys.platform == 'darwin' else 'DejaVu Sans'
        f = f if latin else 'Nirmala UI' if sys.platform == 'win32' else 'Noto Sans Devanagari'
        px = round(size * min(self.h, self.w * 1.35))
        name = f's{len(self.styles)}'
        self.styles.append(f"Style: {name},{f},{px},{_bgr(colour)},{_bgr(colour)},{_bgr(box or '#000000', 0x30 if box else 0x20)},&H90000000,{-int(bold)},0,0,0,100,100,{spacing},0,{3 if box else 1},{edge if not box else px * .28:.1f},{0 if box else px * .035:.1f},{align},40,40,40,1")
        return name, px

    def _say(self, style, a, b, text, layer=1):
        self.events.append(f'Dialogue: {layer},{_ass(a)},{_ass(b)},{style},,0,0,0,,{text}')

    def live(self, lines, style='pop', at=0.0, y=None):
        """Captions that light up word by word, as in short films. lines: from create_speech or read_audio (with 'words' when they have them)."""
        size, col, hot, edge, many, caps, y0 = STYLES[style]
        ws = words(lines)
        latin = not any(re.search(r'[\u0900-\u097f]', w['text']) for w in ws)
        name, px = self._style(size, col, edge, latin=latin)
        room, groups = self.w * .86 / (px * .56), [[]]
        for i, w in enumerate(ws):
            g = groups[-1]
            if g and (len(g) >= many or sum(len(v['text']) + 1 for v in g) + len(w['text']) > room or w['start'] - g[-1]['end'] > .5 or g[-1]['text'].endswith(('.', '?', '!', '\u0964'))):
                groups.append([])
            groups[-1].append(w)
        X, Y = self.w // 2, round(self.h * (y or y0))
        for j, g in enumerate(groups):
            after = groups[j + 1][0]['start'] if j + 1 < len(groups) else 1e9
            for i, w in enumerate(g):
                a, b = w['start'], g[i + 1]['start'] if i + 1 < len(g) else min(w['end'] + .22, after)
                row = [(_clean(v['text']).upper() if caps else _clean(v['text'])) for v in g]
                big = 112 if style in ('pop', 'bold') else 100
                row[i] = f'{{\\c{_bgr(hot)}\\fscx{big}\\fscy{big}}}{row[i]}{{\\c{_bgr(col)}\\fscx100\\fscy100}}'
                rise = f'\\fscx86\\fscy86\\t(0,90,\\fscx100\\fscy100)' if i == 0 and style in ('pop', 'bold') else '\\fad(90,0)' if i == 0 else ''
                self._say(name, at + a, at + b, f'{{\\pos({X},{Y}){rise}}}' + ' '.join(row))
        return self

    def strap(self, name, what='', at=0.0, length=4.0, colour='#ffb02e', side='left', y=.80):
        """A name strap (lower third) that slides in with a coloured bar."""
        s, px = self._style(.050, '#ffffff', 1.5, True, 4)
        t, py = self._style(.030, '#e8e8e8', 1.0, False, 4)
        x, Y, b = round(self.w * (.07 if side == 'left' else .60)), round(self.h * y), at + length
        tall = round(px * (1.9 if what else 1.2))
        self._say(s, at, b, f'{{\\an7\\pos({x - round(px * .45)},{Y - round(px * .62)})\\bord0\\shad0\\c{_bgr(colour)}\\fscy0\\t(0,260,.5,\\fscy100)\\fad(0,220)\\p1}}m 0 0 l {max(4, px // 9)} 0 {max(4, px // 9)} {tall} 0 {tall}')
        self._say(s, at + .12, b, f'{{\\move({x - px},{Y},{x},{Y},0,300)\\fad(220,220)}}{_clean(name)}')
        if what:
            self._say(t, at + .24, b, f'{{\\move({x - px},{Y + round(px * .85)},{x},{Y + round(px * .85)},0,320)\\fad(240,200)}}{_clean(what)}')
        return self

    def count(self, first, last, at=0.0, length=2.0, hold=1.5, form='{:,.0f}', x=.5, y=.5, size=.16, colour='#ffffff'):
        """A number that runs up and settles: form='${:,.0f}', '{:.1f} %'."""
        s, _ = self._style(size, colour, 2)
        n = round(length * 24)
        for i in range(n):
            k = 1 - (1 - (i + 1) / n) ** 3
            a, b = at + i / 24, at + (i + 1) / 24 + (hold if i == n - 1 else 0)
            self._say(s, a, b, f'{{\\pos({round(self.w * x)},{round(self.h * y)})}}' + _clean(form.format(first + (last - first) * k)))
        return self

    def typed(self, text, at=0.0, speed=18.0, hold=1.5, x=.5, y=.5, size=.06, colour='#ffffff'):
        """Words typed letter by letter, with a cursor."""
        s, _ = self._style(size, colour, 1.5, False)
        t = _clean(text)
        for i in range(1, len(t) + 1):
            a, b = at + (i - 1) / speed, at + i / speed + (hold if i == len(t) else 0)
            self._say(s, a, b, f'{{\\pos({round(self.w * x)},{round(self.h * y)})}}{t[:i]}{{\\alpha&H{"00" if i % 6 < 4 else "FF"}&}}|{{\\alpha&HFF&}}{t[i:]}')
        return self

    def letters(self, text, at=0.0, length=3.0, x=.5, y=.5, size=.10, colour='#ffffff', gap=.035, spacing=.12):
        """A film title whose letters come out of a blur one by one while it slowly grows wider."""
        s, px = self._style(size, colour, 0, False, spacing=0)
        t, body = _clean(text), ''
        for i, c in enumerate(t):
            a = round(i * gap * 1000)
            body += f'{{\\alpha&HFF&\\blur{px * .12:.0f}\\t({a},{a + 700},\\alpha&H00&\\blur0)}}{c}'
        self._say(s, at, at + length, f'{{\\pos({round(self.w * x)},{round(self.h * y)})\\fsp{px * spacing:.0f}\\t(\\fsp{px * spacing * 1.5:.0f})\\fad(0,500)}}{body}')
        return self

    def credits(self, rows, at=0.0, length=12.0, size=.034, colour='#ffffff'):
        """A credit roll: rows of 'Job|Name' or single lines."""
        s, px = self._style(size, colour, 0, False)
        body = '\\N'.join(f'{{\\alpha&H60&}}{_clean(r.split("|")[0])}{{\\alpha&H00&}}\\N{{\\b1}}{_clean(r.split("|")[1])}{{\\b0}}\\N' if '|' in r else _clean(r) for r in rows)
        tall = px * 1.35 * sum(3 if '|' in r else 1 for r in rows)
        X = self.w // 2
        self._say(s, at, at + length, f'{{\\an5\\move({X},{round(self.h + tall / 2)},{X},{round(-tall / 2)})}}{body}')
        return self

    def file(self, path):
        with open(path, 'w', encoding='utf-8-sig', newline='\n') as f:
            f.write(f'[Script Info]\nScriptType: v4.00+\nPlayResX: {self.w}\nPlayResY: {self.h}\nWrapStyle: 2\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding\n')
            f.write('\n'.join(self.styles) + '\n\n[Events]\nFormat: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text\n' + '\n'.join(self.events) + '\n')
        return str(path)

    def burn(self, film, out, quality=16):
        """Put the words into a finished film; its sound is copied as it is."""
        d = scratch('words')
        try:
            f = _esc(self.file(os.path.join(d, 'w.ass')))
            ff('-i', film, '-vf', f"ass='{f}'", '-c:v', 'libx264', '-preset', 'medium', '-crf', quality, '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-movflags', '+faststart', out)
        finally:
            shutil.rmtree(d, ignore_errors=True)
        return str(out)


def sheet(film, out, many=12, wide=300):
    """One picture of a whole film, for a last look."""
    i = probe(film)
    cols = 6 if i['width'] < i['height'] else 4
    ff('-i', film, '-vf', f"fps={many / i['duration']:.5f}:start_time=0:round=down,scale={wide}:-2,tile={cols}x{math.ceil(many / cols)}:padding=4", '-frames:v', 1, out)
    return str(out)


def label(text, path, size=90, colour='#ffffff', bold=True):
    """Words as a picture with a see-through ground, for Clip.pin()."""
    f = _font(bold) or ''
    font = f"fontfile='{_esc(f)}':" if f else ''
    t = str(path) + '.txt'
    with open(t, 'w', encoding='utf8', newline='') as q:
        q.write(text)
    w = max(2, int(size * .68 * max(len(r) for r in text.split('\n')) + size)) // 2 * 2
    h = max(2, int(size * 1.5 * (text.count('\n') + 1) + size * .4)) // 2 * 2
    ff('-f', 'lavfi', '-i', f'color=black@0:s={w}x{h},format=rgba', '-vf', f"drawtext={font}textfile='{_esc(t)}':fontsize={size}:fontcolor={colour}:x=(w-tw)/2:y=(h-th)/2:shadowcolor=black@.6:shadowx={size // 28}:shadowy={size // 22}", '-frames:v', 1, path)
    os.remove(t)
    return str(path)


def selftest():
    """Every kind of tool once on a small made-up film whose truth is known. Returns how many failed."""
    import desk
    d, failed = scratch('posttest'), []
    f = lambda n: os.path.join(d, n)
    rnd = np.random.default_rng(1)
    W, H, n = 320, 180, 16
    big = np.kron(.2 + .4 * rnd.random((30, 50, 3)), np.ones((12, 12, 1)))
    film = np.stack([big[60 + round(20 * math.sin(k / 4)):][:H, 80 + 3 * k:][:, :W] for k in range(n)])
    raw = lambda name, v: ff('-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{v.shape[2]}x{v.shape[1]}', '-r', 24, '-i', _put(f(name + '.rgb'), v), '-f', 'lavfi', '-i', 'sine=440:r=48000', '-shortest', '-c:v', 'libx264', '-crf', 6, '-pix_fmt', 'yuv444p', f(name))

    def _put(path, v):
        (np.clip(v, 0, 1) * 255).astype(np.uint8).tofile(path)
        return path

    def need(true, what):
        if not true:
            raise RuntimeError(what)

    def colour():
        off = lambda a: float(np.abs(frames(a, 4) - frames(f('a.mkv'), 4)).mean())
        bad = Clip(f('a.mkv')).grade(exposure=-.5, temperature=.4).save(f('bad.mkv'))
        need(off(bad) > .05, 'the grade does nothing')
        need(off(Clip(bad).match(f('a.mkv')).save(f('good.mkv'))) < off(bad) * .5, 'the match does not match')
        need(scopes(f('a.mkv'), f('s.png'))['white'] > .4 and os.path.getsize(f('s.png')) > 2000, 'no scopes')

    def tracking():
        t = follow(f('a.mkv'), .5, .5, .16, wide=W)
        need(abs((t.x[-1] - t.x[0]) * W + 45) < 4, f'the point is lost: {(t.x[-1] - t.x[0]) * W:.0f} instead of -45')
        c = Clip(f('a.mkv'))
        c.blur(.03, inside=c.window(w=.3, h=.3, track=t)).pin(label('A', f('l.png'), 40), t).beside(f('a.mkv')).reframe(120, 180, t)
        need(c.info['width'] == 120 and c.info['height'] == 180, 'the frame has the wrong shape')

    def screen():
        g = np.tile(np.array([.1, .65, .2]), (n, H, W, 1))
        g[:, 50:130, 100:220] = (.8, .5, .4)
        raw('g.mkv', g)
        out = frames(Clip(f('g.mkv')).key('#2040a0').save(f('k.mkv')), 1, W)[0]
        need(np.abs(out[10, 10] - np.array([32, 64, 160]) / 255).max() < .06 and np.abs(out[90, 160] - (.8, .5, .4)).max() < .06, 'the key is wrong')

    def timing():
        need(abs(Clip(f('a.mkv')).slow(.5).info['duration'] - 2 * n / 24) < .1, 'slow motion has the wrong length')
        Clip(f('a.mkv')).ramp((0, 1), (.3, .4)).freeze(.2, .2).steady().denoise().effect('glow').effect('leak', .5, .1, .2)
        wall([f('a.mkv')] * 4, f('w.mkv'), W, H)

    def lettering():
        Words(W, H).live([dict(start=0, end=.6, text='one two three')]).strap('Name', 'What').count(0, 9, 0, .3).letters('END').burn(f('a.mkv'), f('t.mp4'))
        need(np.abs(frames(f('t.mp4'), 4, W) - frames(f('a.mkv'), 4, W)).mean() > .004, 'no words in the picture')

    def sound():
        t = np.arange(RATE * 6) / RATE
        v = desk.band(rnd.standard_normal(len(t)), 200, 3000) * np.clip(np.sin(t * 5), 0, 1) ** 2 * (.6 + .4 * np.sin(t * 1.7)) * .3
        near = lambda y: 10 * math.log10((v ** 2).sum() / ((y - v) ** 2).sum())
        hums = v + sum(.05 / k * np.sin(2 * math.pi * 50 * k * t) for k in range(1, 6))
        need(desk.hum(hums) == 50 and near(desk.dehum(hums)) > near(hums) + 6, 'hum stays')
        hiss = v + rnd.standard_normal(len(t)) * .012
        need(near(desk.denoise(hiss)) > near(hiss) + .5, 'noise stays')
        need(abs(desk.sync(v, np.concatenate([np.zeros(RATE // 2), v]))[0] - .5) < .01, 'sync is off')
        need(abs(desk.deliver(desk.voice(v), f('v.wav'), 'podcast')['loudness'] + 16) < .8, 'wrong loudness')
    raw('a.mkv', film)
    for block in (colour, tracking, screen, timing, lettering, sound):
        try:
            block()
        except Exception as error:   # noqa: BLE001 - name every block that fails, not only the first.
            failed.append(block.__name__)
            print(f'post: FAILED {block.__name__}: {type(error).__name__}: {str(error)[-300:]}', flush=True)
    shutil.rmtree(d, ignore_errors=True)
    print(f"post: {'OK' if not failed else str(len(failed)) + ' of 6 parts of the editing side fail'}", flush=True)
    return len(failed)


if __name__ == '__main__':
    if sys.argv[1:] == ['selftest']:
        sys.exit(1 if selftest() else 0)
    if len(sys.argv) in (3, 4) and sys.argv[1] == 'scopes':
        print(json.dumps(scopes(*sys.argv[2:])))
    else:
        print('usage: post.py scopes <film or picture> [out.png]')
