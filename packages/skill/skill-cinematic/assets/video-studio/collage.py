"""Films of painted cut-outs: figures, faces and things on paper that slide, turn and hang before each other with real shadows,
under a camera that looks through the layers. First make the cut-outs, as shots of their own; then lay them on a Stage.

    def her(frames=1):                                   # python kit.py still scene.py her --out cuts
        p = people.meet('maya', hair='long', detail=3); people.face(p, 'calm')
        cine.camera((.3, -1.5, 1.45), (0, 0, 1.38), 70, 8); cine.area('key', (1.2, -1.2, 2), (0, 0, 1.4), .8, 60)
        return collage.cutout()                          # painted, with nothing behind

    def meeting(frames=96):
        s = collage.Stage(collage.ground('sky'))
        s.layer('cuts/her-still.png', width=.6, z=.8, keys={1: dict(x=.8), 30: dict(x=.34)})
        s.layer(collage.heart(), x=0, y=.02, width=.12, z=1.2, sway=.01)
        s.camera({1: (0, 0, 0), 96: (.02, 0, .18)}, focus={1: 1.2, 60: .8})
        s.words('...', 1.0, 2.5); s.scribbles(); s.flash(48)
        return s.finish()                                # always the last line

Places are in shares of the picture's width from its middle, x to the right and y up. z is how far a layer hangs from the camera:
1 is the table, less is nearer and larger."""
import math, os
import numpy as np
import paint


# ---------------------------------------------------------------- cut-outs

def cutout(brush=1.0, thick=1.0, colours=1.15, edge=None):
    """The last line of a shot that shall become a cut-out: only what is built, painted, with nothing behind it. brush: size of the
    strokes; thick: how much of them one sees; colours: how strong; edge: a rim of paper round it, such as '#f3ead8'."""
    return dict(cutout=dict(brush=brush, thick=thick, colours=colours, edge=edge), bloom=0, grain=0)


def paint_cutout(path, brush=1.0, thick=1.0, colours=1.15, edge=None):
    """Paints a picture with see-through parts in place, and trims it."""
    a = paint.load(path)
    h, w = a.shape[:2]
    al = a[..., 3:]
    solid = a[..., :3] / np.maximum(al, 1e-3)
    off = [n for n, e in (('top', al[0]), ('left', al[:, 0]), ('right', al[:, -1])) if .04 < (e > .5).mean() < .9]
    if off:   # A straight cut through a head cannot be hidden later.
        print(f'studio: the figure is cut off at the {" and ".join(off)}; move the camera back if that shall not show', flush=True)
    # Colours run on beyond the edge, so that no stroke picks up the emptiness.
    out, m = solid * al, al.copy()
    for r in (6, 24, 90):
        b, k = paint.blur(solid * al, r), paint.blur(al, r)
        out = out + (b / np.maximum(k, 1e-4)) * (1 - m) * (k > 1e-3)
        m = np.maximum(m, (k > 1e-3).astype(np.float32))
    u = max(w, h) / 1920
    fine = paint.gouache(np.clip(out, 0, 1), max(2.5, 6 * u * brush), .2)
    fat = paint.strokes(fine, tuple(max(4, s * u * brush) for s in (34, 16, 8)), 4, dry=.8, relief=.05, colour=.025, detail=.035)
    k = min(1.0, .55 * thick)
    fine = fine * (1 - k) + fat * k
    fine = _rich(fine, colours)
    # Scissors, not a pixel edge.
    cut = paint.smooth(paint.blur(al[..., 0], 1.6 * u) + (paint.noise(w, h, 26 * u, 3, 2) - .5) * .10, .36, .66)
    rim = paint.smooth(paint.blur(cut, 3.2 * u), .62, .98)[..., None]
    fine = fine * (.62 + .38 * rim)   # A painter closes a figure with a darker line.
    if edge:
        wide = paint.smooth(paint.blur(cut, 7 * u), .03, .20)
        fine = fine * cut[..., None] + paint.hexed(edge) * paint.paper(w, h, 3) * (1 - cut[..., None])
        cut = wide
    b = np.argwhere(cut > .02)
    if not len(b):
        raise RuntimeError('there is nothing in the picture to cut out')
    (y0, x0), (y1, x1) = np.maximum(b.min(0) - 3, 0), b.max(0) + 4
    paint.save(np.dstack([fine, cut])[y0:y1, x0:x1], path)
    return path


def _rich(a, colours=1.15):
    """Paint is bolder than a photograph: deeper darks, fuller skin, stronger colours."""
    a = a ** 1.25 * .5 + paint.smooth(a, .02, 1.08) * .5
    g = paint.grey(a)[..., None]
    return np.clip(g + (a - g) * colours, 0, 1)


def _sheet(w, h, scale, origin=None):
    return paint.Canvas(w, h, scale, origin or (w / 2, h / 2))


def _painted(c, brush=14, seed=3):
    """A drawing on a sheet, gone over with a brush."""
    a = c.a
    al = a[..., 3:]
    base = a[..., :3] * al + paint.blur(a[..., :3] * al, 12) / np.maximum(paint.blur(al, 12), 1e-3) * (1 - al)
    b = paint.strokes(np.clip(base, 0, 1), (brush * 2, brush), seed, relief=.10, colour=.05)
    return np.dstack([b, al])


def heart(colour='#b3121f', size=700):
    """A heavy, glossy heart."""
    c = _sheet(size, size, size / 2.5)
    t = np.linspace(0, math.tau, 120, endpoint=False)
    P = np.stack([np.sin(t) ** 3, (13 * np.cos(t) - 5 * np.cos(2 * t) - 2 * np.cos(3 * t) - np.cos(4 * t)) / 16 + .08], 1)
    k = paint.hexed(colour)
    c.fill(P, k * .55)
    m = c.mask(P)
    c.oval((.08, .10), .95, .95, k, .9, soft=.8, clip=m)
    c.oval((-.32, .42), .42, .36, np.clip(k * 1.5 + .06, 0, 1), .8, soft=.9, clip=m)
    c.oval((.40, .46), .30, .30, np.clip(k * 1.4 + .05, 0, 1), .6, soft=.9, clip=m)
    a = _painted(c, 16)
    d = paint.Canvas(size, size, size / 2.5, (size / 2, size / 2))
    d.a = a
    d.line([(-.62, .58), (-.44, .70), (-.24, .66)], .055, '#ffe6dc', alpha=.85)
    d.oval((-.70, .40), .035, .05, '#ffe6dc', .8)
    d.line([(.30, .66), (.44, .68)], .035, '#ffe0d4', alpha=.6)
    return d.a


def polaroid(picture, tape='#d9c48a', size=640, colour='#f2ebdc', centre=(.5, .5), zoom=1.0, back='#b9a184'):
    """A small photograph with a white border, from a picture file or array. centre, zoom: the part it shows, such as a face;
    back: what lies behind a cut-out in it."""
    p = paint.load(picture) if isinstance(picture, str) else np.asarray(picture, np.float32)
    if p.shape[2] == 4:
        p = p[..., :3] * p[..., 3:] + paint.hexed(back) * (1 - p[..., 3:])
    s = int(min(p.shape[:2]) / zoom)
    y, x = (int(np.clip(c * n - s / 2, 0, n - s)) for c, n in ((centre[1], p.shape[0]), (centre[0], p.shape[1])))
    p = paint.resize(p[y:y + s, x:x + s, :3], int(size * .84), int(size * .84))
    h = int(size * 1.2)
    a = np.ones((h, size, 4), np.float32)
    a[..., :3] = paint.hexed(colour) * paint.paper(size, h, 7)
    o = int(size * .08)
    a[o:o + p.shape[0], o:o + p.shape[1], :3] = p
    y, x = np.mgrid[0:h, 0:size]
    a[..., 3] = np.clip(np.minimum.reduce([x, size - 1 - x, y, h - 1 - y]) * .7, 0, 1)
    if tape:
        q = np.zeros((h + 60, size, 4), np.float32)
        q[60:] = a
        c = paint.Canvas(size, h + 60, 1, (0, h + 60))
        c.a = q
        c.fill([(size * .36, h + 34), (size * .64, h + 56), (size * .66, h - 10), (size * .38, h - 34)], tape, .72)
        a = c.a
    return a


def tear(picture, border=.018, colour='#efe7d8', seed=1, centre=(.5, .5), zoom=1.0):
    """A picture torn out of a page: ragged edges with the white of the paper. border: how wide that is, as a share of its width."""
    p = paint.load(picture) if isinstance(picture, str) else np.asarray(picture, np.float32)
    H, W = p.shape[:2]
    if zoom > 1:
        h, w = int(H / zoom), int(W / zoom)
        y, x = int(np.clip(centre[1] * H - h / 2, 0, H - h)), int(np.clip(centre[0] * W - w / 2, 0, W - w))
        p = p[y:y + h, x:x + w]
    h, w = p.shape[:2]
    if w > 1400:
        p = paint.resize(p, 1400, round(1400 * h / w))
        h, w = p.shape[:2]
    y, x = np.mgrid[0:h, 0:w].astype(np.float32)
    rough = (paint.noise(w, h, w / 9, seed, 3) - .5) * .085 + (paint.noise(w, h, w / 55, seed + 1, 3) - .5) * .022
    d = np.minimum.reduce([x, w - 1 - x, y, h - 1 - y]) / w - .030 + rough
    inner = d - border * (.35 + 1.3 * paint.noise(w, h, w / 24, seed + 2, 3))
    k = paint.smooth(inner, 0, .0022)[..., None]
    page = paint.hexed(colour) * paint.paper(w, h, seed + 4, 1.6)
    out = p[..., :3] * k + page * (1 - k)
    if p.shape[2] == 4:
        out = out * p[..., 3:] + page * (1 - p[..., 3:])
    return np.dstack([np.clip(out, 0, 1), paint.smooth(d, 0, .0022)]).astype(np.float32)


def cloud(size=900, colour='#f4f1ea', shade='#9fb4c4', seed=2):
    """A painted heap of cloud."""
    h = int(size * .62)
    c = paint.Canvas(size, h, size, (0, h))
    r = np.random.default_rng(seed)
    H = h / size
    P = [(r.uniform(.18, .82), 0) for _ in range(34)]
    for x, _ in P:
        top = .10 + .30 * math.exp(-((x - .5) / .22) ** 2)
        y = H * .22 + r.random() * top
        s = r.uniform(.05, .11)
        c.oval((x, y), s, s * .86, shade)
    for x, _ in P * 2:
        x += r.normal(0, .02)
        top = .10 + .30 * math.exp(-((x - .5) / .22) ** 2)
        y = H * .24 + r.random() * top + .018
        s = r.uniform(.03, .085)
        c.oval((x - .008, y + .008), s, s * .84, colour, .8, soft=.35)
    return _painted(c, 13, seed)


def scrap(size=420, colour='#d8c39a', lines=True, seed=1):
    """A torn piece of lined paper."""
    r = np.random.default_rng(seed)
    c = _sheet(size, int(size * 1.1), size)
    P = []
    for (x0, y0), (x1, y1) in zip([(-.40, .46), (.38, .44), (.42, -.42), (-.36, -.47)], [(.38, .44), (.42, -.42), (-.36, -.47), (-.40, .46)]):
        for t in np.linspace(0, 1, 26, endpoint=False):
            P.append((x0 + (x1 - x0) * t + r.normal(0, .006), y0 + (y1 - y0) * t + r.normal(0, .006)))
    c.fill(P, colour)
    m = c.mask(P)
    if lines:
        for y in np.linspace(-.36, .36, 9):
            c.line([(-.34, y), (.36, y - .01)], .004, '#8a6f4a', alpha=.5, clip=m)
    c.a[..., :3] *= paint.paper(c.w, c.h, seed + 3, 1.6)
    return np.clip(c.a, 0, 1)


def flower(size=700, petals='#f0b51c', middle='#4a2a14', count=22, seed=4):
    """A sunflower, or another round flower in other colours."""
    c, r = _sheet(size, size, size / 2.2), np.random.default_rng(seed)
    k = paint.hexed(petals)
    for ring, (rad, tone) in enumerate(((1.0, .78), (.94, 1.0))):
        for i in range(count):
            a = (i + ring * .5) / count * math.tau + r.normal(0, .04)
            L, w = rad * r.uniform(.9, 1.04), .115 * r.uniform(.85, 1.15)
            d, n = np.array([math.cos(a), math.sin(a)]), np.array([-math.sin(a), math.cos(a)])
            P = [d * .30 - n * w * .5, d * .62 - n * w, d * L, d * .62 + n * w, d * .30 + n * w * .5]
            c.fill(paint.polyline(P, 24), np.clip(k * tone * r.uniform(.9, 1.1), 0, 1))
            c.line([d * .34, d * L * .86], .018, k * .55, alpha=.45)
    c.oval((0, 0), .38, .38, middle)
    for i in range(420):
        q, a = .37 * math.sqrt(i / 420), i * 2.39996
        c.oval((q * math.cos(a), q * math.sin(a)), .010, .010, '#c98a2a' if q > .22 else '#8a5a22', .8)
    return _painted(c, 10, seed)


def globe(size=800, sea='#2f6f8f', land='#8a9a4a', turn=0.0, seed=8):
    """The earth as a painted ball. turn: degrees it has turned; give layer() a list of a few to let it roll."""
    y, x = np.mgrid[0:size, 0:size].astype(np.float32)
    X, Y = (x / size - .5) / .47, (.5 - y / size) / .47
    r2 = X * X + Y * Y
    Z = np.sqrt(np.clip(1 - r2, 0, 1))
    lon, lat = np.arctan2(X, Z) + math.radians(turn), np.arcsin(np.clip(Y, -1, 1))
    W, H = 1024, 512
    m = paint.noise(W, H, 150, seed, 4)
    m = m * .5 + np.roll(m, W // 2, 1) * .5   # So that it closes behind.
    v = m[((lat / math.pi + .5) * (H - 1)).astype(int) % H, ((lon / math.tau) % 1 * (W - 1)).astype(int)]
    on = paint.smooth(v, .515, .535)[..., None]
    c = paint.hexed(sea) * (1 - on) + paint.hexed(land) * on
    c = c * (1 - on * .3 * paint.smooth(v, .56, .66)[..., None])
    ice = paint.smooth(np.abs(lat) + (v - .5) * .5, 1.12, 1.18)[..., None]
    c = c * (1 - ice) + .93 * ice
    light = np.clip(.30 + .95 * (X * -.45 + Y * .50 + Z * .74), .18, 1.15)[..., None]
    a = np.dstack([np.clip(c * light, 0, 1), np.clip((1 - np.sqrt(r2)) * size * .47, 0, 1)]).astype(np.float32)
    b = paint.strokes(a[..., :3], (30, 14), seed, relief=.10, colour=.05)
    return np.dstack([b, a[..., 3:]])


def television(picture, size=900, body='#8a4a2a', centre=(.5, .5), zoom=1.0):
    """An old television set that shows a picture: a file, an array, or a Stage frame."""
    p = paint.load(picture) if isinstance(picture, str) else np.asarray(picture, np.float32)
    if p.shape[2] == 4:
        p = p[..., :3] * p[..., 3:] + paint.hexed('#8fa6ac') * (1 - p[..., 3:])
    h = int(size * .78)
    c = paint.Canvas(size, h, size, (size / 2, h / 2 + size * .03))

    def slab(x0, y0, x1, y1, r):
        P = []
        for cx, cy, a0 in ((x1 - r, y1 - r, 0), (x0 + r, y1 - r, 90), (x0 + r, y0 + r, 180), (x1 - r, y0 + r, 270)):
            P += [(cx + r * math.cos(math.radians(a0 + a)), cy + r * math.sin(math.radians(a0 + a))) for a in range(0, 91, 9)]
        return P
    for s in (-1, 1):   # Feet and aerial.
        c.line([(s * .26, -.27), (s * .30, -.35)], .030, '#2a1a12', ends=(1, .6))
        c.line([(0, .27), (s * .15, .40)], .010, '#3a3632', ends=(1, 1))
        c.oval((s * .15, .40), .010, .010, '#c9b89a')
    k = paint.hexed(body)
    c.fill(slab(-.46, -.29, .46, .29, .045), k * .62)
    c.fill(slab(-.445, -.275, .445, .28, .04), k)
    for i in range(14):   # The grain of the wood.
        y = -.26 + i * .038
        c.line([(-.44, y), (-.1, y + .006 * math.sin(i * 2)), (.2, y - .006), (.44, y + .004 * math.cos(i))], .006, k * .72, alpha=.5, ends=(1, 1))
    screen = slab(-.41, -.235, .235, .235, .075)
    c.fill(slab(-.43, -.255, .255, .255, .085), '#1d1613')
    for i in range(2):
        c.oval((.35, .15 - i * .13), .045, .045, '#cdb58a')
        c.oval((.35, .15 - i * .13), .034, .034, '#8a7048')
        c.line([(.35, .15 - i * .13), (.35 + .026 * math.cos(1 + i), .15 - i * .13 + .026 * math.sin(1 + i))], .008, '#2a1a12', ends=(1, 1))
    for i in range(6):
        c.line([(.295, -.09 - i * .025), (.405, -.09 - i * .025)], .009, '#2a1a12', ends=(1, 1))
    m = paint.blur(c.mask(screen), size * .003)
    w0, h0 = int(size * .645), int(size * .47)
    q = max(w0 / p.shape[1], h0 / p.shape[0]) * zoom
    p = paint.resize(p[..., :3], max(w0, round(p.shape[1] * q)), max(h0, round(p.shape[0] * q)))
    oy, ox = (int(np.clip(k_ * n - v / 2, 0, n - v)) for k_, n, v in ((centre[1], p.shape[0], h0), (centre[0], p.shape[1], w0)))
    x0, y0 = int(size / 2 - .41 * size), int(h / 2 + size * .03 - .235 * size)
    show = np.zeros((h, size, 3), np.float32)
    show[y0:y0 + h0, x0:x0 + w0] = p[oy:oy + h0, ox:ox + w0]
    yy = np.arange(h, dtype=np.float32)[:, None, None]
    show = show * (.90 + .10 * np.sin(yy * math.tau / 5)) * paint.hexed('#dfeef0') + .03
    a = _painted(c, 9)
    a[..., :3] = a[..., :3] * (1 - m[..., None]) + np.clip(show, 0, 1) * m[..., None]
    d = paint.Canvas(size, h, size, (size / 2, h / 2 + size * .03))
    d.a = a
    d.line([(-.37, .13), (-.355, .19), (-.29, .205)], .012, '#ffffff', alpha=.35)
    return d.a


def silhouette(picture, colour='#0c0a10', specks='#f4efe2', count=900, line=None, seed=1):
    """A cut-out as a dark shape full of small lights. line: a colour for a chalk outline; give layer() several seeds and it lives."""
    a = (paint.load(picture) if isinstance(picture, str) else np.asarray(picture, np.float32)).copy()
    h, w = a.shape[:2]
    r = np.random.default_rng(seed)
    out = np.ones((h, w, 3), np.float32) * paint.hexed(colour)
    fixed = np.random.default_rng(5)
    dots = np.zeros((h, w), np.float32)
    n = int(count)
    y, x, s = fixed.integers(0, h, n), fixed.integers(0, w, n), fixed.exponential(1.0, n) * max(h, w) / 900
    on = fixed.random(n) + .5 * r.random(n) > .45   # Some go out and come back.
    for i in np.flatnonzero(on):
        k = max(1, int(s[i] + .5))
        dots[y[i]:y[i] + k, x[i]:x[i] + k] = r.uniform(.5, 1)
    dots = np.clip(paint.blur(dots, max(.6, max(h, w) / 1600)) * 1.3, 0, 1)[..., None]
    out = out * (1 - dots) + paint.hexed(specks) * dots
    if line:
        m = a[..., 3]
        k = max(h, w) / 300
        edge = np.clip(paint.blur(m, k) * (1 - paint.blur(m, k)) * 4, 0, 1)
        edge = paint.smooth(edge + (paint.noise(w, h, max(h, w) / 40, seed, 2) - .5) * .7, .62, .82)[..., None]
        out = out * (1 - edge) + paint.hexed(line) * edge
    a[..., :3] = out
    return a


GROUNDS = {'sky': ('#7ea3b8', '#a9c4cc', '#6d8fa8'), 'storm': ('#1d3f5c', '#2f6f96', '#0f2438'), 'dusk': ('#d98a4a', '#e8bd8a', '#8a5a6a'), 'wall': ('#c9a884', '#dcc4a4', '#a98560'), 'ochre': ('#d99a2a', '#eebb55', '#b0701c'),
           'grey': ('#b4b4b0', '#cfcfca', '#8c8c8a'), 'teal': ('#2b7f80', '#3f9a98', '#1c5f64'), 'night': ('#141a30', '#26345a', '#0a0c18'), 'rose': ('#c98078', '#e0a89a', '#a55c5c')}


def ground(kind='wall', size=(2200, 1300), brush=1.0, seed=5, light=(.5, .4)):
    """A painted ground for the table: a name from GROUNDS, or three colours (middle, light, dark). light: where it is brightest."""
    a, b, d = (paint.hexed(c) for c in (GROUNDS[kind] if isinstance(kind, str) else kind))
    w, h = size
    n = paint.noise(w, h, w / 5, seed, 4, 1.8)[..., None]
    y, x = np.mgrid[0:h, 0:w].astype(np.float32)
    r = np.sqrt(((x / w - light[0]) * 1.2) ** 2 + (y / h - light[1]) ** 2)[..., None]
    t = np.clip((n - .5) * 2.4 + .75 - r * 1.35, -1, 1)
    c = a + (b - a) * np.clip(t, 0, 1) + (d - a) * np.clip(-t, 0, 1)
    return paint.strokes(np.clip(c, 0, 1), (110 * brush, 52 * brush, 26 * brush), seed, dry=1.0, relief=.16, colour=.07)


# ---------------------------------------------------------------- the stage

def _ease(t, how):
    if how == 'linear':
        return t
    if how == 'pop':   # Past its place, and back.
        return 1 + 2.4 * (t - 1) ** 3 + 1.4 * (t - 1) ** 2
    if how == 'out':
        return 1 - (1 - t) ** 3
    if how == 'in':
        return t ** 3
    return t * t * (3 - 2 * t)


def _at(keys, f, ease):
    """The values of keys {frame: {...} or tuple} at a frame."""
    ks = sorted(keys)
    names = sorted({n for k in ks for n in keys[k]})
    out = {}
    for n in names:
        mine = [k for k in ks if n in keys[k]]
        if f <= mine[0]:
            out[n] = keys[mine[0]][n]
        elif f >= mine[-1]:
            out[n] = keys[mine[-1]][n]
        else:
            i = next(i for i in range(len(mine) - 1) if mine[i] <= f < mine[i + 1])
            a, b = keys[mine[i]][n], keys[mine[i + 1]][n]
            how = keys[mine[i + 1]].get('ease', ease)
            out[n] = a if isinstance(a, str) else a + (b - a) * _ease((f - mine[i]) / (mine[i + 1] - mine[i]), how)
    return out


class Stage:
    """The table with its layers. ground: an array from collage.ground(), a picture file, or a colour."""

    def __init__(self, ground_='wall', drift=.35):
        self.layers, self.cam, self.focus, self.text, self.marks, self.flashes, self.gate, self.dust_, self.drift = [], {1: dict(x=0, y=0, z=0)}, None, [], None, [], None, None, drift
        self.back = globals()['ground'](ground_) if isinstance(ground_, str) and ground_ in GROUNDS else ground_

    def layer(self, picture, x=0.0, y=0.0, width=.4, z=1.0, turn=0.0, alpha=1.0, keys=None, ease='soft', shadow=1.0, sway=0.0, swing=0.0, every=5, inside=None, start=None, end=None, foot=False, flip=False, tone=None):
        """Lays a picture on the table: a file, an array, or a list of them that change every `every` frames (a burst). keys:
        {frame: dict(x=, y=, width=, turn=, alpha=, z=)}; ease: 'soft', 'pop', 'out', 'in', 'linear'. sway, swing: how far it
        drifts and turns by itself (.01, 2). inside: only shows within this other picture's outline, laid the same way as this
        layer's own `inside_at` (x, y, width, z). foot: x and y mean its lower edge. tone: a colour it is tinted with.
        Returns the layer; change its values freely."""
        many = picture if isinstance(picture, (list, tuple)) else [picture]
        self.layers.append(dict(pics=[self._get(p, flip) for p in many], rest=dict(x=x, y=y, width=width, z=z, turn=turn, alpha=alpha), keys=keys or {}, ease=ease, shadow=shadow, sway=sway, swing=swing, every=every, start=start, end=end, foot=foot,
                                seed=len(self.layers), inside=self._get(inside, False) if inside is not None else None, inside_at=None, tone=tone, order=len(self.layers)))
        return self.layers[-1]

    @staticmethod
    def _get(p, flip):
        a = paint.load(p) if isinstance(p, str) else np.asarray(p, np.float32)
        if a.shape[2] == 3:
            a = np.dstack([a, np.ones(a.shape[:2], np.float32)])
        a = np.dstack([a[..., :3] * a[..., 3:], a[..., 3:]])
        if flip:
            a = a[:, ::-1]
        out = [a]
        while min(out[-1].shape[:2]) > 60:   # Smaller copies, so that far things do not flicker.
            q = out[-1]
            h, w = q.shape[0] // 2 * 2, q.shape[1] // 2 * 2
            out.append(q[:h, :w].reshape(h // 2, 2, w // 2, 2, 4).mean((1, 3)))
        return out

    def camera(self, keys, focus=None, ease='soft', drift=None):
        """keys: {frame: (x, y, z)}: it slides over the table and, with z up to .9, dives between the layers. focus: {frame: z} the
        distance that is sharp; leave it out and everything is. drift: how much it breathes like a camera in the hand."""
        self.cam = {f: dict(zip(('x', 'y', 'z'), p)) for f, p in keys.items()}
        self.focus = {f: dict(z=v) for f, v in focus.items()} if focus else None
        if drift is not None:
            self.drift = drift
        return self

    def words(self, text, start, length, y=-.238, size=.030, colour='#f3d9a0', script=None, x=0.0):
        """A line of lettering at the foot of the picture, from second `start`, with a hard dark shadow."""
        self.text.append(dict(text=text, at=start, length=length, y=y, x=x, size=size, colour=colour, script=script))
        return self

    def scribbles(self, count=9, colours=('#f2efe6', '#e8c9b8', '#c8d4d8'), start=1, end=None, every=4, strength=.5):
        """Chalk lines behind the figures, drawn anew every few frames."""
        self.marks = dict(count=count, colours=colours, start=start, end=end, every=every, strength=strength)
        return self

    def flash(self, frame, length=3, how='torn', seed=None):
        """For a few frames the picture turns into its negative: all of it ('whole'), or through a torn hole ('torn') or strokes ('brush')."""
        self.flashes.append(dict(f=frame, n=length, how=how, seed=seed if seed is not None else frame))
        return self

    def projector(self, start=1, end=None, grey=.0):
        """Shows the layers as a film strip with worn edges that shakes and flickers. grey: how black and white it is."""
        self.gate = dict(start=start, end=end, grey=grey)
        return self

    def dust(self, count=50, colour='#fff3d8', size=.004):
        """Bright specks that float before everything."""
        self.dust_ = dict(kind='ember', count=count, colours=(colour,), size=size, wind=(.012, .03), front=1.0, shape='dot', calm=True, seed=9)
        return self

    def finish(self, look='collage', **change):
        """The last line of a collage shot: `return s.finish()`."""
        return dict(collage=self, look={**LOOKS[look], **change})

    # ---- drawing

    def _lay(self, out, pics, p, cam, w, h, blur, shadow, tone=None, clip=None, foot=False):
        s = 1 / max(.04, p['z'] - cam['z'])
        big = pics[0]
        H, W = big.shape[:2]
        wide = p['width'] * s * w
        y = p['y'] + (p['width'] * H / W / 2 if foot else 0)
        cx, cy = w / 2 + (p['x'] - cam['x']) * s * w, h / 2 - (y - cam['y']) * s * w
        k = W / max(1.0, wide)
        level = min(len(pics) - 1, max(0, int(math.floor(math.log2(max(1.0, k)) + .3))))
        a = pics[level]
        H, W = a.shape[:2]
        k = W / max(1.0, wide)
        c, si = math.cos(math.radians(p['turn'])), math.sin(math.radians(p['turn']))
        tall = wide * H / W
        rx, ry = abs(c) * wide / 2 + abs(si) * tall / 2, abs(si) * wide / 2 + abs(c) * tall / 2
        off = shadow * w * .011 * s
        pad = int(blur * 2.5 + off * 3 + 4)
        x0, x1, y0, y1 = int(max(0, cx - rx - pad)), int(min(w, cx + rx + pad)), int(max(0, cy - ry - pad)), int(min(h, cy + ry + pad))
        if x1 <= x0 or y1 <= y0 or p['alpha'] <= 0:
            return
        Y, X = np.mgrid[y0:y1, x0:x1].astype(np.float32)
        X, Y = X + .5 - cx, Y + .5 - cy
        U, V = (X * c - Y * si) * k + W / 2 - .5, (X * si + Y * c) * k + H / 2 - .5
        ok = np.clip(np.minimum(np.minimum(U + 1, W - U), np.minimum(V + 1, H - V)), 0, 1)
        U, V = np.clip(U, 0, W - 1.001), np.clip(V, 0, H - 1.001)
        i, j = V.astype(np.int32), U.astype(np.int32)
        fy, fx = (V - i)[..., None], (U - j)[..., None]
        q = (a[i, j] * (1 - fx) + a[i, j + 1] * fx) * (1 - fy) + (a[i + 1, j] * (1 - fx) + a[i + 1, j + 1] * fx) * fy
        q = q * ok[..., None]
        if clip is not None:
            q = q * clip[y0:y1, x0:x1, None]
        if tone is not None:
            q[..., :3] *= paint.hexed(tone)
        if blur > .6:
            q = paint.blur(q, blur)
        part = out[y0:y1, x0:x1]
        if shadow:
            m = paint.blur(paint.shifted(q[..., 3], off * .8, off), max(1.0, off * .8 + blur * .5))[..., None]
            part *= 1 - m * .50 * p['alpha']
        part[:] = part * (1 - q[..., 3:] * p['alpha']) + q[..., :3] * p['alpha']

    def picture(self, f, w, h, fps, look, words):
        t = (f - 1) / fps
        cam = _at(self.cam, f, 'soft')
        d = self.drift * .010
        cam['x'] += d * (math.sin(t * .9) + .5 * math.sin(t * 2.3 + 1))
        cam['y'] += d * (.7 * math.sin(t * 1.2 + 2) + .4 * math.sin(t * 2.9))
        far = 2.2   # The ground lies behind all layers.
        g = self.back
        s = 1 / (far - cam['z']) * far
        if isinstance(g, str) and g.startswith('#'):
            out = np.ones((h, w, 3), np.float32) * paint.hexed(g)
        else:
            if isinstance(g, str):
                g = self.back = paint.load(g)[..., :3]
            fit = max(1.0, (h / w) / (g.shape[0] / g.shape[1]))
            zoom = s * 1.08
            out = paint.framed(g, zoom, cam['x'] / far * .8, -cam['y'] / far * .8, (w, h)) if abs(g.shape[0] / g.shape[1] - h / w) < .02 else paint.framed(_fitted(g, w, h), zoom, cam['x'] / far * .8, -cam['y'] / far * .8, (w, h))
        sharp = _at(self.focus, f, 'soft')['z'] if self.focus else None
        soft = lambda z: 0.0 if sharp is None else min(w * .03, abs(1 / max(.05, z - cam['z']) - 1 / max(.05, sharp - cam['z'])) * w * .014)
        if soft(far) > .6:
            out = paint.blur(out, soft(far))
        if self.marks and self.marks['start'] <= f <= (self.marks['end'] or 1e9):
            self._scribble(out, (f - 1) // self.marks['every'], w, h)
        ready = []
        for l in self.layers:
            if (l['start'] or 1) <= f <= (l['end'] or 1e9):
                p = {**l['rest'], **{k: v for k, v in _at(l['keys'], f, l['ease']).items() if k != 'ease'}}
                a = l['seed'] * 1.7
                p['x'] += l['sway'] * math.sin(t * 1.3 + a)
                p['y'] += l['sway'] * .7 * math.sin(t * 1.7 + a * 2)
                p['turn'] += l['swing'] * math.sin(t * 1.5 + a)
                ready.append((p, l))
        for p, l in sorted(ready, key=lambda q: (-q[0]['z'], q[1]['order'])):
            clip = None
            if l['inside'] is not None:
                c = np.zeros((h, w, 3), np.float32)
                x, y, wide, z = l['inside_at'] or (p['x'], p['y'], p['width'], p['z'])
                white = [np.dstack([q[..., 3:]] * 3 + [q[..., 3:]]) for q in l['inside']]
                self._lay(c, white, dict(x=x, y=y, width=wide, z=z, turn=0, alpha=1.0), cam, w, h, 0, 0)
                clip = c[..., 0]
            pic = l['pics'][((f - (l['start'] or 1)) // l['every']) % len(l['pics'])]
            self._lay(out, pic, p, cam, w, h, soft(p['z']), l['shadow'], l['tone'], clip, l['foot'])
        if self.dust_:
            import drawn
            _, add = drawn._air(self.dust_, t, w, h, True, f)
            out = 1 - (1 - np.clip(out, 0, 1)) * (1 - np.clip(add, 0, 1))
        if self.gate and self.gate['start'] <= f <= (self.gate['end'] or 1e9):
            out = self._projected(out, f, w, h)
        for q in self.flashes:
            if q['f'] <= f < q['f'] + q['n']:
                neg = 1 - out
                if q['how'] == 'whole':
                    out = neg
                else:
                    m = torn(w, h, q['seed'], q['how'])[..., None]
                    out = out * (1 - m) + neg * m
        import drawn
        out = drawn.graded(out, look, frame=f, still=self.sheet)
        for q, a in words:
            if q['at'] <= t <= q['at'] + q['length']:
                k = min(1, (t - q['at']) / .18, (q['at'] + q['length'] - t) / .18)
                hh, ww = a.shape[:2]
                x, y = int(w / 2 + q['x'] * w - ww / 2), int(h / 2 - q['y'] * w - hh / 2)
                a0, b0 = max(0, -y), max(0, -x)
                part = out[y + a0:y + hh, x + b0:x + ww]
                a = a[a0:a0 + part.shape[0], b0:b0 + part.shape[1]]
                part[:] = part * (1 - a[..., 3:] * k) + a[..., :3] * a[..., 3:] * k
        return out

    def _scribble(self, out, n, w, h):
        k, r = self.marks, np.random.default_rng(n * 7 + 1)
        c = paint.Canvas(w, h, w, (w / 2, h / 2))
        H = h / w / 2
        for _ in range(k['count']):
            x, y, L, a = r.uniform(-.5, .5), r.uniform(-H, H), r.uniform(.06, .35), r.normal(0, .35)
            if r.random() < .3:
                a += math.pi / 2
            P = [(x + math.cos(a) * L * u + r.normal(0, .012), y + math.sin(a) * L * u + r.normal(0, .012) + .05 * math.sin(u * 3) * r.normal()) for u in np.linspace(-1, 1, 5)]
            wide = r.uniform(.0008, .0016) if r.random() < .75 else r.uniform(.006, .014)
            c.line(P, wide, k['colours'][r.integers(len(k['colours']))], ends=(.3, .3), alpha=k['strength'] * (r.uniform(.4, 1) if wide < .004 else .30))
        rough = np.clip(.45 + 1.3 * paint.noise(w, h, max(2, w / 500), n + 5, 2), 0, 1)[..., None]
        al = c.a[..., 3:] * rough
        out[:] = out * (1 - al) + c.a[..., :3] * al

    def _projected(self, a, f, w, h):
        r = np.random.default_rng(f)
        g = self.gate['grey']
        a = a * (1 - g) + paint.grey(a)[..., None] * g
        a = paint.framed(a, 1.18, r.normal(0, .0018), r.normal(0, .0035), (w, h))
        a = a * (1 + r.normal(0, .06)) + .02
        for _ in range(r.integers(0, 4)):   # Scratches.
            x = r.integers(0, w)
            a[:, max(0, x - 1):x + 1] *= r.choice([.6, 1.5])
        y, x = np.mgrid[0:h, 0:w].astype(np.float32)
        jx, jy = r.normal(0, w * .0015), r.normal(0, h * .004)
        u, v = np.abs((x - jx) / w - .53) / .405, np.abs((y - jy) / h - .5) / .445
        d = (np.maximum(u, 0) ** 9 + np.maximum(v, 0) ** 9) ** (1 / 9)
        m = paint.smooth(1.02 - d, 0, .035)[..., None]
        out = a * m
        hole = ((y / h * 4.2 + f * .0 + jy * .004) % 1)
        s = paint.smooth(.5 - np.abs(hole - .5) * 1.55, 0, .06) * paint.smooth(.022 - np.abs(x / w - .055), 0, .006)
        return out * (1 - s[..., None]) + np.array([.62, .54, .44], np.float32) * s[..., None] * .55


def _fitted(g, w, h):
    H, W = g.shape[:2]
    if W / H > w / h:
        n = int(H * w / h)
        return g[:, (W - n) // 2:(W - n) // 2 + n]
    n = int(W * h / w)
    return g[(H - n) // 2:(H - n) // 2 + n]


def torn(w, h, seed=1, how='torn', open_=1.0):
    """A mask with ragged edges: a hole torn in paper, or broad strokes ('brush'). open_: from 0, nothing, to 2, everything."""
    r = np.random.default_rng(seed)
    if how == 'brush':
        m = np.zeros((h, w), np.float32)
        c = paint.Canvas(w, h, w, (w / 2, h / 2))
        n = int(3 + 5 * open_)
        for i in range(n):
            y = (i / max(1, n - 1) - .5) * h / w * 1.1 + r.normal(0, .02)
            c.line([(-.6, y + r.normal(0, .06)), (0, y), (-.6 + 1.25 * min(1, open_) * r.uniform(.7, 1.1), y + r.normal(0, .06))], r.uniform(.08, .16), '#ffffff', ends=(1, 1))
        m = paint.blur(c.a[..., 3], w * .018)
        dry = paint.noise(w, h, 5 * w / 1920, seed, 2, 14.0) * .7 + paint.noise(w, h, w / 26, seed + 4, 3) * .3   # Bristles run along the stroke.
        return paint.smooth(m + (dry - .5) * 1.7 * (1 - np.abs(m * 2 - 1) * .8), .44, .56)
    x0, y0 = r.uniform(.15, .85), r.uniform(.1, .9)
    y, x = np.mgrid[0:h, 0:w].astype(np.float32)
    d = np.sqrt((x / w - x0) ** 2 + ((y / h - y0) * h / w) ** 2)
    edge = .30 * open_ + (paint.noise(w, h, w / 7, seed, 3) - .5) * .45 + (paint.noise(w, h, w / 60, seed + 1, 3) - .5) * .035
    return paint.smooth(edge - d, 0, .004)


LOOKS = {
    'collage': dict(dark='#1e1410', lit='#fff2dc', pull=.08, sat=1.06, paper=.7, glow=.15, corner=.34, gain=1.0),
    'faded': dict(dark='#2a2018', lit='#f0dcb4', pull=.30, sat=.80, paper=1.2, glow=.18, corner=.45, gain=1.0),
    'blue hour': dict(dark='#0a1226', lit='#cfe0ee', pull=.18, sat=1.0, paper=.7, glow=.25, corner=.45, gain=1.0),
}


def shoot(stage, look, w, h, fps, f, path):
    """One frame of a stage as a picture file."""
    if not hasattr(stage, 'sheet'):
        stage.sheet = paint.paper(w, h, 6, look['paper'])
        import letters
        stage.ready = [(q, letters.picture(q['text'], round(h * q['size'] * 1.78), q['colour'], script=q['script'], shade='hard')) for q in stage.text]
    paint.save(stage.picture(f, w, h, fps, look, stage.ready), path)
    return path
