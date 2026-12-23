"""Painting on pictures, for films that look made by hand: brushes, ink lines, paper, glow and lettering, with nothing but numpy.
Pictures are arrays (height, width, 3 or 4), 0 to 1, as they look on the screen. drawn.py and collage.py use it; so can you."""
import math, os
import numpy as np


# ---------------------------------------------------------------- pictures

def load(path, size=None):
    """A picture file as an array. size: (width, height) to fit it to."""
    import OpenImageIO as oiio
    f = oiio.ImageInput.open(path)
    if not f:
        raise RuntimeError(f'cannot read {path}: {oiio.geterror()}')
    sp = f.spec()
    a = f.read_image(oiio.FLOAT).reshape(sp.height, sp.width, sp.nchannels)
    f.close()
    if sp.nchannels == 1:
        a = np.repeat(a, 3, 2)
    a = np.array(a[..., :4], np.float32)
    return resize(a, *size) if size else a


def passes(path):
    """Every channel of a multilayer EXR: {'Combined': (h, w, 4), 'Depth': (h, w, 1), ...}."""
    import OpenImageIO as oiio
    f = oiio.ImageInput.open(path)
    if not f:
        raise RuntimeError(f'cannot read {path}: {oiio.geterror()}')
    sets, out, k = {}, {}, 0
    order = {c: k for k, c in enumerate('RGBAXYZWVUT')}
    while f.seek_subimage(k, 0):   # From Blender 5 every pass is a part of its own.
        sp = f.spec()
        a = np.array(f.read_image(k, 0, 0, sp.nchannels, oiio.FLOAT), np.float32).reshape(sp.height, sp.width, sp.nchannels)
        for i, name in enumerate(sp.channelnames):
            parts = name.split('.')
            sets.setdefault(parts[-2] if len(parts) > 1 else 'Combined', []).append((order.get(parts[-1], 99), a[..., i]))
        k += 1
    f.close()
    for name, chans in sets.items():
        out[name] = np.stack([c for _, c in sorted(chans, key=lambda c: c[0])], 2)
    return out


def save(a, path):
    """Writes a picture; the name's ending says as what."""
    import OpenImageIO as oiio
    a = np.asarray(a)
    a = np.ascontiguousarray((np.clip(a, 0, 1) * 255 + .5).astype(np.uint8))
    f = oiio.ImageOutput.create(path)
    spec = oiio.ImageSpec(a.shape[1], a.shape[0], a.shape[2], 'uint8')
    spec.attribute('png:compressionLevel', 3)
    if not f or not f.open(path, spec):
        raise RuntimeError(f'cannot write {path}: {oiio.geterror()}')
    f.write_image(a)
    f.close()
    return path


def screen(a):
    """Light as it was measured, to light as it looks on the screen."""
    a = np.clip(a, 0, None)
    return np.where(a <= .0031308, a * 12.92, 1.055 * np.power(np.maximum(a, 1e-8), 1 / 2.4) - .055).astype(np.float32)


def hexed(c):
    """'#rrggbb' as three numbers; numbers stay."""
    if isinstance(c, str):
        c = c.lstrip('#')
        return np.array([int(c[i:i + 2], 16) / 255 for i in (0, 2, 4)], np.float32)
    return np.asarray(c[:3], np.float32)


def _axis(n, m):
    x = (np.arange(m) + .5) * n / m - .5
    i = np.clip(np.floor(x).astype(int), 0, n - 1)
    return i, np.clip(i + 1, 0, n - 1), np.clip(x - i, 0, 1).astype(np.float32)


def resize(a, w, h):
    """To another size; smaller ones are averaged, so lines stay clean."""
    H, W = a.shape[:2]
    if (W, H) == (w, h):
        return a
    if W >= 2 * w and H >= 2 * h and W % w == 0 and H % h == 0:
        ky, kx = H // h, W // w
        return a[:h * ky, :w * kx].reshape(h, ky, w, kx, -1).mean((1, 3)).reshape(h, w, *a.shape[2:]).astype(np.float32)
    if W > w * 1.5:
        a = blur(a, W / w * .35)
    i, j, f = _axis(H, h)
    a = a[i] * (1 - f)[:, None, None] + a[j] * f[:, None, None]
    i, j, f = _axis(W, w)
    return (a[:, i] * (1 - f)[None, :, None] + a[:, j] * f[None, :, None]).astype(np.float32)


def shifted(a, dx, dy):
    """Moved by whole pixels; what comes in is empty."""
    dx, dy = int(round(dx)), int(round(dy))
    out = np.zeros_like(a)
    H, W = a.shape[:2]
    if abs(dx) < W and abs(dy) < H:
        out[max(0, dy):H + min(0, dy), max(0, dx):W + min(0, dx)] = a[max(0, -dy):H + min(0, -dy), max(0, -dx):W + min(0, -dx)]
    return out


def framed(a, zoom=1.0, x=0.0, y=0.0, size=None, turn=0.0):
    """The part of a picture a camera sees: zoom in, moved by x and y (shares of the frame), turned by degrees. Edges repeat."""
    H, W = a.shape[:2]
    w, h = size or (W, H)
    u = ((np.arange(w, dtype=np.float32) + .5) / w - .5)
    v = ((np.arange(h, dtype=np.float32) + .5) / h - .5)
    if turn:
        c, s = math.cos(math.radians(turn)), math.sin(math.radians(turn))
        U, V = np.meshgrid(u * w / h, v)
        U, V = (U * c - V * s) * h / w, U * s + V * c
    else:
        U, V = u[None, :], v[:, None]
    X = np.clip((U / zoom + .5 + x) * W - .5, 0, W - 1.001)
    Y = np.clip((V / zoom + .5 + y) * H - .5, 0, H - 1.001)
    if turn:
        i, j = Y.astype(int), X.astype(int)
        fy, fx = (Y - i)[..., None], (X - j)[..., None]
        return ((a[i, j] * (1 - fx) + a[i, j + 1] * fx) * (1 - fy) + (a[i + 1, j] * (1 - fx) + a[i + 1, j + 1] * fx) * fy).astype(np.float32)
    i, j = Y[:, 0].astype(int), X[0].astype(int)
    fy, fx = (Y[:, 0] - i)[:, None, None].astype(np.float32), (X[0] - j)[None, :, None].astype(np.float32)
    out = np.empty((h, w, a.shape[2]), np.float32)

    def job(y0, y1):
        b = a[i[y0:y1]] * (1 - fy[y0:y1]) + a[i[y0:y1] + 1] * fy[y0:y1]
        out[y0:y1] = b[:, j] * (1 - fx) + b[:, j + 1] * fx
    _shared(job, h)
    return out


# ---------------------------------------------------------------- softening

def _shared(job, rows, least=120):
    """Lets the processor's cores each do some rows: job(first, last). numpy frees them while it counts."""
    from concurrent.futures import ThreadPoolExecutor
    n = max(1, min(os.cpu_count() or 1, 8, rows // least))
    if n == 1:
        return job(0, rows)
    cut = [rows * k // n for k in range(n + 1)]
    with ThreadPoolExecutor(n) as pool:
        list(pool.map(job, cut[:-1], cut[1:]))


def blur(a, radius):
    """A soft, round blur; radius in pixels."""
    if radius < .3:
        return a
    a = np.asarray(a, np.float32)
    H, W = a.shape[:2]
    k = int(min(radius // 2, 16))
    if k >= 2 and min(H, W) > 12 * k:   # Large ones on a smaller copy, which looks the same and is far quicker.
        h, w = -(-H // k), -(-W // k)
        flat = a[..., None] if a.ndim == 2 else a
        if H % k or W % k:
            flat = np.pad(flat, ((0, h * k - H), (0, w * k - W), (0, 0)), 'edge')
        small = np.empty((h, w, flat.shape[2]), np.float32)

        def shrink(y0, y1):
            part = flat[y0 * k:y1 * k]
            t = part[::k].copy()
            for q in range(1, k):
                t += part[q::k]
            t = t[:, :w * k].reshape(y1 - y0, w, k, -1).sum(2)
            small[y0:y1] = t / (k * k)
        _shared(shrink, h, 40)
        big = _grow(blur(small, math.sqrt(max(.1, (radius / k) ** 2 - .15))), W, H, w * k, h * k)
        return big[..., 0] if a.ndim == 2 else big
    n = max(1, int(math.ceil(radius * 2.6)))
    g = np.exp(-.5 * (np.arange(n + 1) / radius) ** 2)
    g = (g / (g[0] + 2 * g[1:].sum())).astype(np.float32)
    pad = [(0, 0)] * (a.ndim - 1)
    tall = np.pad(a, [(n, n)] + pad, 'edge')
    out = np.empty_like(a)

    def job(y0, y1):
        t = tall[y0 + n:y1 + n] * g[0]
        for d in range(1, n + 1):
            t += (tall[y0 + n - d:y1 + n - d] + tall[y0 + n + d:y1 + n + d]) * g[d]
        t = np.pad(t, [(0, 0), (n, n)] + pad[1:], 'edge')
        o = t[:, n:W + n] * g[0]
        for d in range(1, n + 1):
            o += (t[:, n - d:W + n - d] + t[:, n + d:W + n + d]) * g[d]
        out[y0:y1] = o
    _shared(job, H)
    return out


def _grow(a, W, H, w, h):
    x = np.clip((np.arange(W) + .5) / w * a.shape[1] - .5, 0, a.shape[1] - 1)
    y = np.clip((np.arange(H) + .5) / h * a.shape[0] - .5, 0, a.shape[0] - 1)
    i, j = np.minimum(y.astype(int), a.shape[0] - 2), np.minimum(x.astype(int), a.shape[1] - 2)
    fy, fx = (y - i)[:, None, None].astype(np.float32), (x - j)[None, :, None].astype(np.float32)
    out = np.empty((H, W, a.shape[2]), np.float32)

    def job(y0, y1):
        b = a[i[y0:y1]] * (1 - fy[y0:y1]) + a[i[y0:y1] + 1] * fy[y0:y1]
        out[y0:y1] = b[:, j] * (1 - fx) + b[:, j + 1] * fx
    _shared(job, H)
    return out


def noise(w, h, cell, seed=1, octaves=1, stretch=1.0):
    """Soft random clouds, 0 to 1, about .5. cell: size of a cloud in pixels; stretch: how much longer they are sideways."""
    r, out, amp, total = np.random.default_rng(seed), np.zeros((h, w), np.float32), 1.0, 0.0
    for _ in range(octaves):
        nx, ny = max(2, int(w / (cell * stretch)) + 2), max(2, int(h / cell) + 2)
        g = r.random((ny, nx, 1)).astype(np.float32)
        x, y = np.arange(w) / (cell * stretch), np.arange(h) / cell
        i, j = np.minimum(y.astype(int), ny - 2), np.minimum(x.astype(int), nx - 2)
        fy, fx = y - i, x - j
        fy, fx = (fy * fy * (3 - 2 * fy))[:, None], (fx * fx * (3 - 2 * fx))[None, :]
        g = g[..., 0]
        out += amp * ((g[i][:, j] * (1 - fx) + g[i][:, j + 1] * fx) * (1 - fy) + (g[i + 1][:, j] * (1 - fx) + g[i + 1][:, j + 1] * fx) * fy)
        total += amp
        amp *= .5
        cell = max(1.0, cell / 2)
    return out / total


def smooth(x, a, b):
    """0 below a, 1 above b, an S between."""
    t = np.clip((x - a) / (b - a + 1e-9), 0, 1)
    return t * t * (3 - 2 * t)


# ---------------------------------------------------------------- brushes

def grey(a):
    return a[..., 0] * .3 + a[..., 1] * .59 + a[..., 2] * .11


def flow(a, size=6.0):
    """Which way the forms run at every pixel, as (cosine, sine, how clearly): strokes follow it."""
    g = blur(grey(a), max(.8, size * .15))
    gy, gx = np.gradient(g)
    xx, yy, xy = blur(gx * gx, size), blur(gy * gy, size), blur(gx * gy, size)
    ang = .5 * np.arctan2(2 * xy, xx - yy) + np.pi / 2
    sure = np.sqrt((xx - yy) ** 2 + 4 * xy * xy) / (xx + yy + 1e-6)
    return np.cos(ang), np.sin(ang), sure


def gouache(a, brush=7, soften=.35):
    """Flat, clean patches of colour with crisp borders, as poster paint leaves them. brush: its width in pixels."""
    a = np.asarray(a[..., :3], np.float32)
    H, W = a.shape[:2]
    c, s, sure = flow(a, brush * .8)
    long_, thin = brush * (1 + .7 * sure), brush / (1 + .7 * sure)
    Y, X = np.mgrid[0:H, 0:W].astype(np.float32)
    best, low = np.zeros_like(a), np.zeros((H, W, 1), np.float32)
    # Eight fans round every pixel, laid along the forms; the calmest ones win.
    rings = [(.35, 1), (.70, 2), (1.0, 2)]
    for k in range(8):
        m, q, n = np.zeros_like(a), np.zeros((H, W), np.float32), 0
        for rad, spokes in rings:
            for j in range(spokes):
                t = (k + (j + .5) / spokes) * math.tau / 8
                u, v = math.cos(t) * rad * long_, math.sin(t) * rad * thin
                x = np.clip(X + u * c - v * s, 0, W - 1).astype(np.int32)
                y = np.clip(Y + u * s + v * c, 0, H - 1).astype(np.int32)
                p = a[y, x]
                m += p
                q += (p * p).sum(2)
                n += 1
        m = (m + a) / (n + 1)
        var = np.maximum(q / n - (m * m).sum(2), 0)[..., None]
        w = 1 / (1e-5 + var) ** 1.6
        best += m * w
        low += w
    out = best / low
    return out * (1 - soften) + blur(out, brush * .12) * soften if soften else out


def _stamp(r, length, width, hairs):
    """One brush mark, pointing right: thick where it lands, dry at its end."""
    h, w = max(3, int(width)), max(4, int(length))
    y = np.linspace(-1, 1, h)[:, None]
    x = np.linspace(0, 1, w)[None]
    edge = 1 + .16 * np.interp(np.arange(w), np.linspace(0, w - 1, 7), r.normal(0, 1, 7))[None]
    body = np.clip((1 - np.abs(y) / np.maximum(edge * (1 - .3 * x ** 3), .1)) * 3.0, 0, 1) * np.clip(x * 7, 0, 1)
    fibre = np.interp(np.arange(h), np.linspace(0, h - 1, max(3, int(h * .45))), r.random(max(3, int(h * .45))))[:, None]
    return (body * np.clip(1.5 - hairs * (1 - fibre) * (.45 + 1.4 * x ** 1.5), 0, 1)).astype(np.float32), (fibre - .5).astype(np.float32)


def strokes(a, sizes=(46, 22, 10), seed=1, dry=.8, relief=.10, colour=.06, detail=.055):
    """Paints a picture anew, stroke upon stroke along its forms, broad ones first and small ones where it still differs.
    sizes: widths of the brushes in pixels; dry: how much single bristles show; relief: how thick the paint is; colour: how much
    neighbouring strokes differ; detail: how exact it gets (smaller is more exact)."""
    a = np.asarray(a[..., :3], np.float32)
    H, W = a.shape[:2]
    r = np.random.default_rng(seed)
    out = blur(a, max(sizes) * .8).copy()
    high = np.zeros((H, W), np.float32)
    for level, wide in enumerate(sizes):
        ref = blur(a, wide * .28)
        c, s, sure = flow(ref, wide * .7)
        marks = [_stamp(r, wide * q, wide, dry) for q in r.uniform(2.2, 4.6, 14)]
        # Turned copies of every mark, so laying them down is only copying.
        turns = 24
        ready = [[_turned(m, f, k * math.pi / turns) for k in range(turns)] for m, f in marks]
        step = wide * .55
        ys, xs = np.mgrid[step / 2:H + step:step, step / 2:W + step:step]
        pts = np.stack([ys.ravel(), xs.ravel()], 1) + r.uniform(-.5, .5, (ys.size, 2)) * step
        r.shuffle(pts)
        diff = np.abs(out - ref).sum(2)
        diff = blur(diff, wide * .4)
        for y, x in pts:
            i, j = int(min(max(y, 0), H - 1)), int(min(max(x, 0), W - 1))
            if level and diff[i, j] < detail * 3:
                continue
            t = math.atan2(s[i, j], c[i, j]) + r.normal(0, .12 + .5 * (1 - min(1, sure[i, j] * 1.6)))
            m, f = ready[r.integers(len(ready))][int(round((t % math.pi) / math.pi * turns)) % turns]
            h, w = m.shape
            y0, x0 = i - h // 2, j - w // 2
            a0, b0, a1, b1 = max(0, -y0), max(0, -x0), min(h, H - y0), min(w, W - x0)
            if a1 <= a0 or b1 <= b0:
                continue
            mm = m[a0:a1, b0:b1, None]
            col = ref[i, j] * (1 + r.normal(0, colour)) + r.normal(0, colour * .25, 3)
            part = out[y0 + a0:y0 + a1, x0 + b0:x0 + b1]
            part += (col + f[a0:a1, b0:b1, None] * .05 - part) * mm * .93
            hh = high[y0 + a0:y0 + a1, x0 + b0:x0 + b1]
            hh += (.5 + f[a0:a1, b0:b1] - hh) * mm[..., 0]
    if relief:   # Light from the upper left finds every ridge of paint.
        gy, gx = np.gradient(high)
        out = out * (1 + np.clip(-(gx + gy) * relief * 6, -.16, .16))[..., None]
    return np.clip(out, 0, 1)


def _turned(m, f, t):
    h, w = m.shape
    c, s = math.cos(t), math.sin(t)
    W, H = int(abs(w * c) + abs(h * s)) + 2, int(abs(w * s) + abs(h * c)) + 2
    y, x = np.mgrid[0:H, 0:W].astype(np.float32)
    y, x = y - H / 2, x - W / 2
    u, v = x * c + y * s + w / 2, -x * s + y * c + h / 2
    ok = (u >= 0) & (u < w - 1) & (v >= 0) & (v < h - 1)
    i, j = np.clip(v, 0, h - 1).astype(int), np.clip(u, 0, w - 1).astype(int)
    fr = np.broadcast_to(f, m.shape)
    return np.where(ok, m[i, j], 0).astype(np.float32), np.where(ok, fr[i, j], 0).astype(np.float32)


def paper(w, h, seed=1, strength=1.0):
    """The tooth and age of drawing paper: multiply a picture by it."""
    u = w / 1920
    strength = strength * min(1.0, .35 + .65 * u)
    fine = noise(w, h, max(1.6, 2.6 * u), seed, 2) - .5
    fibre = noise(w, h, max(2.0, 3.4 * u), seed + 1, 2, 5.0) - .5
    stain = noise(w, h, w / 5, seed + 2, 4) - .5
    return (1 + strength * (fine * .07 + fibre * .03 + stain * .10))[..., None].astype(np.float32)


def glow(a, threshold=.72, radius=.03, amount=.5, colour=None):
    """Bright places shine over their surroundings. radius: share of the picture's width."""
    lum = a[..., :3].max(2, keepdims=True)
    light = a[..., :3] * smooth(lum, threshold, min(1.0, threshold + .25))
    W = a.shape[1]
    halo = blur(light, W * radius * .3) * .5 + blur(light, W * radius) * .7 + blur(light, W * radius * 3) * .8
    if colour is not None:
        halo = halo.mean(2, keepdims=True) * hexed(colour) * 1.6
    out = a.copy()
    out[..., :3] = 1 - (1 - np.clip(a[..., :3], 0, 1)) * (1 - np.clip(halo * amount, 0, 1))
    return out


def over(under, top, alpha=None, strength=1.0):
    """Lays a picture with see-through parts over another."""
    al = (top[..., 3:4] if alpha is None else alpha) * strength
    return under[..., :3] * (1 - al) + top[..., :3] * al


# ---------------------------------------------------------------- lines and shapes

def polyline(points, count=60, closed=False):
    """A smooth curve through points, as `count` points."""
    P = np.asarray(points, float)
    if len(P) == 2:
        return P[0] + (P[1] - P[0]) * np.linspace(0, 1, count)[:, None]
    if closed:
        P = np.vstack([P[-1], P, P[0], P[1]])
    else:
        P = np.vstack([2 * P[0] - P[1], P, 2 * P[-1] - P[-2]])
    n = len(P) - 3
    t = np.linspace(0, n, count, endpoint=not closed)
    i = np.minimum(t.astype(int), n - 1)
    f = (t - i)[:, None]
    a, b, c, d = P[i], P[i + 1], P[i + 2], P[i + 3]
    return .5 * (2 * b + (c - a) * f + (2 * a - 5 * b + 4 * c - d) * f ** 2 + (3 * b - a - 3 * c + d) * f ** 3)


class Canvas:
    """A sheet to draw on, with coordinates of your own: x to the right, y up, `scale` pixels to a unit, `origin` in pixels.

        c = Canvas(800, 600, 200, (400, 300)); c.fill(points, '#ffeecc'); c.line(points, .01, '#30180c')"""

    def __init__(self, w, h, scale=1.0, origin=(0, 0)):
        self.a = np.zeros((h, w, 4), np.float32)
        self.w, self.h, self.scale, self.origin = w, h, scale, origin

    def px(self, P):
        P = np.asarray(P, float)
        return np.stack([self.origin[0] + P[:, 0] * self.scale, self.origin[1] - P[:, 1] * self.scale], 1)

    def lay(self, box, mask, colour, clip=None):
        y0, x0 = box
        m = mask if clip is None else mask * clip[y0:y0 + mask.shape[0], x0:x0 + mask.shape[1]]
        part = self.a[y0:y0 + mask.shape[0], x0:x0 + mask.shape[1]]
        col = colour if isinstance(colour, np.ndarray) and colour.ndim == 3 else hexed(colour)
        m = m[..., None]
        al = m + part[..., 3:4] * (1 - m)
        part[..., :3] = (col * m + part[..., :3] * part[..., 3:4] * (1 - m)) / np.maximum(al, 1e-6)
        part[..., 3:4] = al

    def _box(self, p, pad):
        x0, y0 = np.floor(p.min(0) - pad).astype(int)
        x1, y1 = np.ceil(p.max(0) + pad).astype(int) + 1
        x0, y0, x1, y1 = max(0, x0), max(0, y0), min(self.w, x1), min(self.h, y1)
        return (x0, y0, x1, y1) if x1 > x0 and y1 > y0 else None

    def inside(self, P):
        """How much of each pixel lies inside an outline: (corner, mask)."""
        p = self.px(P)
        b = self._box(p, 2)
        if not b:
            return (0, 0), np.zeros((0, 0), np.float32)
        x0, y0, x1, y1 = b
        n = 4   # Four lines a pixel, and exact along them.
        rows = (np.arange((y1 - y0) * n) + .5) / n + y0
        cov = np.zeros((len(rows), x1 - x0 + 1), np.float32)
        q = np.roll(p, -1, 0)
        for (ax, ay), (bx, by) in zip(p, q):
            if ay == by:
                continue
            sign = 1.0 if by > ay else -1.0
            lo, hi = min(ay, by), max(ay, by)
            i0, i1 = np.searchsorted(rows, lo), np.searchsorted(rows, hi)
            if i1 <= i0:
                continue
            x = np.clip(ax + (rows[i0:i1] - ay) * (bx - ax) / (by - ay) - x0, 0, x1 - x0 - 1e-3)
            j = x.astype(int)
            f = (x - j).astype(np.float32)
            r = np.arange(i0, i1)
            np.add.at(cov, (r, j), sign * (1 - f))
            np.add.at(cov, (r, j + 1), sign * f)
        m = np.clip(np.abs(np.cumsum(cov, 1)[:, :-1]), 0, 1)
        return (y0, x0), m.reshape(y1 - y0, n, x1 - x0).mean(1)

    def mask(self, P):
        out = np.zeros((self.h, self.w), np.float32)
        (y0, x0), m = self.inside(P)
        out[y0:y0 + m.shape[0], x0:x0 + m.shape[1]] = m
        return out

    def fill(self, P, colour, alpha=1.0, clip=None):
        at, m = self.inside(P)
        if m.size:
            self.lay(at, m * alpha, colour, clip)

    def oval(self, centre, rx, ry=None, colour='#000000', alpha=1.0, turn=0.0, clip=None, soft=0.0):
        """An ellipse; soft: how much of it fades out, up to 1 for a breath of colour."""
        ry = rx if ry is None else ry
        c = self.px([centre])[0]
        R = max(rx, ry) * self.scale
        b = self._box(np.array([c - R, c + R]), 2)
        if not b:
            return
        x0, y0, x1, y1 = b
        y, x = np.mgrid[y0:y1, x0:x1].astype(np.float32)
        u, v = x + .5 - c[0], -(y + .5 - c[1])
        co, si = math.cos(math.radians(turn)), math.sin(math.radians(turn))
        u, v = u * co + v * si, -u * si + v * co
        d = np.sqrt((u / (rx * self.scale)) ** 2 + (v / (ry * self.scale)) ** 2)
        if soft:
            m = smooth(1 - d, 0, soft)
        else:
            m = np.clip((1 - d) * min(rx, ry) * self.scale + .5, 0, 1)
        self.lay((y0, x0), m.astype(np.float32) * alpha, colour, clip)

    def line(self, P, width, colour='#2a160c', ends=(.15, .15), alpha=1.0, clip=None, count=70, smooth_=True, widths=None):
        """A pen line along points, thin where the pen lands and lifts. ends: how thin; widths: its shape along the way instead."""
        P = polyline(P, count) if smooth_ else np.asarray(P, float)
        t = np.linspace(0, 1, len(P))
        if widths is not None:
            w = np.interp(t, np.linspace(0, 1, len(widths)), widths)
        else:
            w = np.minimum(ends[0] + (1 - ends[0]) * np.clip(t / .35, 0, 1) ** .7, ends[1] + (1 - ends[1]) * np.clip((1 - t) / .35, 0, 1) ** .7)
        d = np.gradient(P, axis=0)
        d /= np.linalg.norm(d, axis=1, keepdims=True) + 1e-12
        n = np.stack([-d[:, 1], d[:, 0]], 1)
        half = np.maximum(w * width / 2, .22 / self.scale)[:, None]
        self.fill(np.vstack([P + n * half, (P - n * half)[::-1]]), colour, alpha, clip)


def star(canvas, centre, size, colour='#fff8e6', alpha=1.0, thin=.13):
    """A four-pointed glint."""
    P = []
    for k in range(8):
        r = size if k % 2 == 0 else size * thin
        a = k * math.pi / 4 + math.pi / 2
        P.append((centre[0] + math.cos(a) * r * (.72 if k in (2, 6) else 1), centre[1] + math.sin(a) * r))
    canvas.fill(P, colour, alpha)
