"""Films that look drawn: people with inked lines, flat shades and large eyes before painted places, moving on every second frame.

    def lamp(frames=72):
        places.living_room()                                       # any place, scanned or built: it becomes a painting
        p = drawn.meet('maya', hair='flowing', dress={'sweater': '#a8433a'})   # one of the cast, redrawn
        motion.act(p, 'stand'); people.face(p, 'smile'); people.blink(p); motion.look(p, (1, -2, 1.3))
        cine.camera((0, -2.6, 1.4), (0, 0, 1.4), 50, 2)            # a small fstop paints the place out of focus
        drawn.light((1.2, -.6, 1.3), '#ffb45a')                    # the lamp that shades all people
        drawn.embers(30)
        return drawn.finish('lamplight', push=1.05)                # always the last line

motion.act, look, people.face, blink and talk work as on the photographed cast. Ink is drawn anew on every second frame.

How such films are made:
- A shot is a painting that comes alive: 3 to 6 seconds, one slow push= or pan=, and one small act such as a glance, a smile, a turn
  of the head. Keep the 3D camera still: the place is then painted once and a frame takes seconds. A moving one paints it every time.
- One lamp tells the story. Put drawn.light() where the picture shows it, to the side of or behind the people, so edges shine.
  Night: deep blue or brown and warm lamps. LOOKS: lamplight, golden hour, garden, moonlit, rain, daylight, old paper.
- Something moves in the air in every shot: petals, leaves, embers, rain, snow, bokeh; drawn.wind() moves hair and a scarf().
- Faces fill the picture often: 65-85 mm, 1.2 to 1.6 m away, turned 20 to 50 degrees. Straight from the front is the weakest view.
- Two people close together: motion.act(p, 'listen', begin=2) or 'shift weight', turned 40 to 55
  degrees to each other, .7 m apart; 'stand' and 'wait' take steps and wander off.
- Two or three colours for clothes, taken from the place, and one that stands out.
- Things: jewels (earrings, a bindi), umbrella, lantern, hold, thing (any mesh of yours), photo (a framed picture), thought (a picture in a cloud).
- In film.py: into='ink', 'brush' or 'dissolve', and film.write() for words that a pen writes. look=None, grain=0: the pictures are graded.
- Say 'in the manner of hand-drawn films'. Never copy the characters, places or pictures of a studio or an artist."""
import math, os, random, sys, time
import bpy
import numpy as np
from mathutils import Matrix, Vector
import cine, paint
from cine import Nodes, rgb

_PEOPLE, _FX, _LIGHT, _FRONT = [], [], {}, []
_HALOS = []   # (object, middle, radius, colour) of what shines by itself.
LINE = '#34180e'   # Lines are never black: they are the darkest brown of the picture.


# ---------------------------------------------------------------- shades

def _linear(c):
    return rgb(c) if isinstance(c, str) else tuple(c[:3]) + (1,)


def _marks():
    """Extra channels the ink is drawn from: what a thing is, and which piece of it."""
    v = bpy.context.view_layer
    for name in ('mask', 'ident'):
        if name not in v.aovs:
            a = v.aovs.add()
            a.name, a.type = name, 'COLOR'


def ink_shade(name, colour=None, kind='cloth', image=None, shade=None, ident=None, fold=.0, soft=.045, pattern=.6, lines=1.0, dye=None):
    """A flat, two-step shade that knows no light but drawn.light(). kind: 'cloth', 'skin', 'hair' or 'thing'. colour: hex, or
    None for the colours of the image; image: a picture whose pattern shows through by `pattern`. dye: a second colour, for below the waist. shade: the colour of its dark side. lines: how strong its ink is."""
    _marks()
    m = bpy.data.materials.new(name)
    t = Nodes(cine.nodes_of(m))
    t.n.clear()
    out = t.add('ShaderNodeOutputMaterial')
    sun = t.add('ShaderNodeCombineXYZ', {0: .4, 1: -.6, 2: .7})
    sun.name = 'light'
    n = t.add('ShaderNodeNewGeometry').outputs['Normal']
    d = t.add('ShaderNodeVectorMath', {0: n, 1: sun.outputs[0]}, operation='DOT_PRODUCT').outputs['Value']
    if colour is None and image is not None:
        base = t.add('ShaderNodeTexImage', {'Vector': t.add('ShaderNodeUVMap').outputs[0]}, image=_flat(image), interpolation='Linear').outputs[0]
    else:
        base = t.add('ShaderNodeRGB').outputs[0]
        base.default_value = _linear(colour or '#8a7a70')
    if dye:
        base = t.mix(t.math('GREATER_THAN', t.add('ShaderNodeAttribute', attribute_name='below').outputs['Fac'], .5), base, _linear(dye))
    if image is not None and pattern:
        pic = t.add('ShaderNodeTexImage', {'Vector': t.add('ShaderNodeUVMap').outputs[0]}, image=image, interpolation='Cubic').outputs[0]
        lum = t.add('ShaderNodeRGBToBW', {0: pic}).outputs[0]
        level = t.math('ADD', 1 - pattern * .55, t.math('MULTIPLY', t.math('DIVIDE', lum, max(.004, _median(image))), pattern * .55))
        base = t.mix(1.0, base, t.math('MAXIMUM', t.math('MINIMUM', level, 1.4), .80), 'MULTIPLY')   # Photographed seams would look like dirt.
    dark = t.mix(1.0, base, _linear(shade or ('#c98a76' if kind == 'skin' else '#8d6a78')), 'MULTIPLY')
    dark.node.name = 'shade'
    step = t.add('ShaderNodeMapRange', {0: d, 1: .05 - soft + fold, 2: .05 + soft + fold}, interpolation_type='SMOOTHSTEP').outputs[0]
    deep = t.add('ShaderNodeMapRange', {0: d, 1: -.62, 2: -.45}, interpolation_type='SMOOTHSTEP').outputs[0]
    col = t.mix(step, dark, base)
    col = t.mix(t.math('MULTIPLY', t.math('SUBTRACT', 1.0, deep), .45), col, dark, 'MULTIPLY')
    _end(t, out, col, kind, ident, lines)
    m['drawn'] = kind
    return m


def _flat(image):
    """The colours of a photographed cloth as clean areas: shirt, belt and trousers keep apart, threads and dirt go."""
    name = image.name + ' flat'
    if name in bpy.data.images:
        return bpy.data.images[name]
    w, h = image.size
    a = np.empty(len(image.pixels), np.float32)
    image.pixels.foreach_get(a)
    a = a.reshape(h, w, image.channels)
    k = max(1, min(w, h) // 384)
    a = a[:h // k * k, :w // k * k].reshape(h // k, k, w // k, k, -1).mean((1, 3))
    a = a[..., :3] if a.shape[2] > 2 else np.repeat(a[..., :1], 3, 2)
    a = paint.gouache(paint.gouache(a, 7, 0), 5)
    g = paint.grey(a)[..., None]
    a = np.clip((g + (a - g) * 1.3) * 1.10 + .03, 0, 1)
    out = bpy.data.images.new(name, a.shape[1], a.shape[0])
    out.pixels.foreach_set(np.dstack([a, np.ones(a.shape[:2])]).astype(np.float32).reshape(-1))
    out.update()
    return out


def _median(image):
    if 'median' not in image:
        a = np.empty(len(image.pixels), np.float32)
        image.pixels.foreach_get(a)
        a = a.reshape(-1, image.channels)[::37]
        if image.channels > 3:
            a = a[a[:, 3] > .5] if (a[:, 3] > .5).any() else a
        lum = paint.grey(a[:, :3]) if image.channels > 2 else a[:, 0]
        lum = lum[lum > .02] if (lum > .02).any() else lum
        v = float(np.median(lum)) if len(lum) else .5
        image['median'] = v / 12.92 if v < .04045 else ((v + .055) / 1.055) ** 2.4
    return image['median']


def _end(t, out, col, kind, ident, lines, piece=None):
    t.l.new(t.add('ShaderNodeEmission', {'Color': col, 'Strength': 1.0}).outputs[0], out.inputs['Surface'])
    mask = {'face': (1, 0, 0, 1), 'hair': (0, 1, 0, 1)}.get(kind, (0, 0, 1, 1))
    a = t.add('ShaderNodeOutputAOV', {'Color': mask})
    a.aov_name = 'mask'
    c = t.add('ShaderNodeCombineColor', {0: ident if ident is not None else random.random(), 1: lines, 2: 0.0})
    if piece is not None:
        t.l.new(piece, c.inputs[2])
    b = t.add('ShaderNodeOutputAOV', {'Color': c.outputs[0]})
    b.aov_name = 'ident'


def _skin_head(name, colour, image, head):
    """The face: its shade turns with a plain ball and not with every bump, as people draw it."""
    _marks()
    m = bpy.data.materials.new(name)
    t = Nodes(cine.nodes_of(m))
    t.n.clear()
    out = t.add('ShaderNodeOutputMaterial')
    sun = t.add('ShaderNodeCombineXYZ', {0: .4, 1: -.6, 2: .7})
    sun.name = 'light in head'
    p = t.add('ShaderNodeTexCoord').outputs['Object']
    ball = t.add('ShaderNodeVectorMath', {0: t.add('ShaderNodeVectorMath', {0: p, 1: (0, .10 * head['H'], .05 * head['H'])}, operation='ADD').outputs[0]}, operation='NORMALIZE').outputs[0]
    n = t.add('ShaderNodeVectorTransform', {0: t.add('ShaderNodeNewGeometry').outputs['Normal']}, vector_type='NORMAL', convert_from='WORLD', convert_to='OBJECT').outputs[0]
    n = t.add('ShaderNodeVectorMath', {0: t.add('ShaderNodeMix', {0: .22, 4: ball, 5: n}, data_type='VECTOR').outputs[1]}, operation='NORMALIZE').outputs[0]
    d = t.add('ShaderNodeVectorMath', {0: n, 1: sun.outputs[0]}, operation='DOT_PRODUCT').outputs['Value']
    step = t.add('ShaderNodeMapRange', {0: d, 1: -.10, 2: .02}, interpolation_type='SMOOTHSTEP').outputs[0]
    base = t.add('ShaderNodeRGB').outputs[0]
    base.default_value = _linear(colour)
    lit = t.mix(step, t.mix(1.0, base, _linear('#c98a76'), 'MULTIPLY'), base)
    at = t.add('ShaderNodeAttribute', attribute_name='face at')
    pic = t.add('ShaderNodeTexImage', {'Vector': at.outputs['Vector']}, image=image, interpolation='Linear', extension='CLIP')
    z = t.add('ShaderNodeSeparateXYZ', {0: at.outputs['Vector']}).outputs[2]
    shaded = t.mix(step, t.mix(1.0, pic.outputs[0], _linear('#dcaea0'), 'MULTIPLY'), pic.outputs[0])
    col = t.mix(t.math('MULTIPLY', pic.outputs['Alpha'], z), lit, shaded)
    _end(t, out, col, 'face', None, 1.0)
    m['drawn'] = 'face'
    return m


def _hair_shade(name, colour, head):
    """Hair in locks, each a little lighter or darker, with one soft band of shine."""
    _marks()
    m = bpy.data.materials.new(name)
    t = Nodes(cine.nodes_of(m))
    t.n.clear()
    out = t.add('ShaderNodeOutputMaterial')
    sun = t.add('ShaderNodeCombineXYZ', {0: .4, 1: -.6, 2: .7})
    sun.name = 'light in head'
    p = t.add('ShaderNodeTexCoord', object=head).outputs['Object']
    ball = t.add('ShaderNodeVectorMath', {0: p}, operation='NORMALIZE').outputs[0]
    rand = t.add('ShaderNodeHairInfo').outputs['Random']
    d = t.add('ShaderNodeVectorMath', {0: ball, 1: sun.outputs[0]}, operation='DOT_PRODUCT').outputs['Value']
    own = t.math('SUBTRACT', rand, .5)
    d = t.math('ADD', d, t.math('MULTIPLY', own, .50))
    base, light = _linear(colour), _linear(_lift(colour, 1.55, .04))
    step = t.add('ShaderNodeMapRange', {0: d, 1: .10, 2: .30}, interpolation_type='SMOOTHSTEP').outputs[0]
    col = t.mix(step, _linear(_lift(colour, .60, 0)), base)
    z = t.add('ShaderNodeSeparateXYZ', {0: ball}).outputs[2]
    band = t.math('ABSOLUTE', t.math('SUBTRACT', t.math('ADD', z, t.math('MULTIPLY', own, .16)), .60))
    shine = t.add('ShaderNodeMapRange', {0: band, 1: .11, 2: .05}, interpolation_type='SMOOTHSTEP').outputs[0]
    lit = t.add('ShaderNodeMapRange', {0: d, 1: .25, 2: .55}, interpolation_type='SMOOTHSTEP').outputs[0]
    col = t.mix(t.math('MULTIPLY', t.math('MULTIPLY', shine, lit), .75), col, light)
    _end(t, out, col, 'hair', .5, .62, rand)
    m['drawn'] = 'hair'
    return m


def _lift(colour, k, plus=0.0):
    c = np.clip(paint.hexed(colour) * k + plus, 0, 1)
    return '#' + ''.join(f'{int(v * 255 + .5):02x}' for v in c)


# ---------------------------------------------------------------- the head

# Heights in half heads from the crown to the chin, and there: half the width, how far the front and the back reach.
_Z = np.array([1.0, .985, .94, .85, .70, .50, .25, .0, -.2, -.4, -.55, -.70, -.82, -.91, -.97, -1.0])
_W = np.array([.0, .17, .33, .50, .65, .765, .825, .835, .815, .755, .665, .525, .375, .245, .135, .0])
_F = np.array([.0, .16, .32, .49, .63, .725, .76, .745, .72, .715, .715, .70, .685, .645, .575, .45])
_B = np.array([.0, .19, .37, .57, .76, .91, .985, .955, .86, .68, .48, .22, -.02, -.20, -.32, -.42])

FACES = {
    'girl': dict(eye=(.40, .345), at=(.355, -.135), iris='#5b3418', brow=.040, lash=1.0, lips=.55, jaw=.93, nose=.9, blush=.55, lines=0, mouth=1.0),
    'boy': dict(eye=(.340, .268), at=(.338, -.105), iris='#4a2a16', brow=.062, lash=.35, lips=.12, jaw=1.0, nose=1.2, blush=.34, lines=0, mouth=1.18),
    'child': dict(eye=(.43, .40), at=(.36, -.22), iris='#5a3a20', brow=.040, lash=.7, lips=.25, jaw=1.04, nose=.7, blush=.65, lines=0, mouth=.85),
    'old woman': dict(eye=(.31, .22), at=(.345, -.12), iris='#4a3424', brow=.034, lash=.5, lips=.35, jaw=1.0, nose=1.15, blush=.45, lines=1, mouth=1.05),
    'old man': dict(eye=(.29, .19), at=(.340, -.11), iris='#4a3828', brow=.070, lash=.15, lips=.10, jaw=1.08, nose=1.35, blush=.35, lines=1, mouth=1.2),
}
_KINDS = {'ana': 'girl', 'maya': 'girl', 'amara': 'girl', 'mei': 'girl', 'ingrid': 'old woman', 'leo': 'boy', 'raj': 'boy', 'kofi': 'boy', 'kenji': 'boy', 'walter': 'old man'}
_SKINS = {'ana': '#f2c49c', 'maya': '#e2a878', 'amara': '#8a5636', 'mei': '#f3cba2', 'ingrid': '#efc3a0', 'leo': '#efbf98', 'raj': '#d09463', 'kofi': '#7d4d31', 'kenji': '#edc094', 'walter': '#e6b48e'}
_HAIRS = {'black': '#33201b', 'dark brown': '#4a2b1d', 'brown': '#653c25', 'light brown': '#80532f', 'auburn': '#7a3420', 'red': '#a3492a', 'blonde': '#d3a45a', 'light blonde': '#e6c885', 'grey': '#a39c96', 'white': '#ddd6cc'}


def _round(z, table):
    """A profile read from its table as one smooth curve, by the angle from the crown."""
    a, b = np.arccos(np.clip(_Z, -1, 1)), np.arccos(np.clip(z, -1, 1))
    slope = np.gradient(table, a)
    i = np.clip(np.searchsorted(a, b, 'right') - 1, 0, len(a) - 2)
    h = a[i + 1] - a[i]
    t = (b - a[i]) / h
    return ((1 + 2 * t) * (1 - t) ** 2 * table[i] + t * (1 - t) ** 2 * h * slope[i] + t * t * (3 - 2 * t) * table[i + 1] + t * t * (t - 1) * h * slope[i + 1])


HEAD = (96, 144)   # Rows from crown to chin, and columns round it.


def _head_mesh(name, H, style):
    rows, cols = HEAD
    u = np.linspace(0, 1, rows)
    z = np.cos(u * math.pi) * 1.0
    w, f, b = (_round(z, v) for v in (_W, _F, _B))
    w = np.maximum(w, 0)
    low = paint.smooth(-z, .15, .75)
    w = w * (1 + (style['jaw'] - 1) * low)
    a = np.linspace(0, math.tau, cols, endpoint=False)
    c, s = np.cos(a), np.sin(a)
    n = 2.08
    sq = lambda v: np.sign(v) * np.abs(v) ** (2 / n)
    x = w[:, None] * sq(c)[None]
    mid = (b - f)[:, None] / 2   # Middle of front (towards -y) and back.
    y = mid + (b + f)[:, None] / 2 * sq(s)[None]
    zz = np.repeat(z[:, None], cols, 1)
    front = paint.smooth(-y, .05, .45)
    # A small nose, the hollows of the eyes, cheeks and lips.
    k = style['nose']
    ridge = np.exp(-(x / (.075 + .05 * paint.smooth(-zz, .12, .34))) ** 2)
    nose = ridge * np.interp(-zz, (-.02, .08, .20, .315, .37, .42), (0, .02, .070, .175, .095, 0)) * k
    eye = np.exp(-(((np.abs(x) - style['at'][0]) / .20) ** 2 + ((zz - style['at'][1]) / .17) ** 2)) * .045
    cheek = np.exp(-(((np.abs(x) - .40) / .22) ** 2 + ((zz + .42) / .20) ** 2)) * .035
    lip = np.exp(-(x / .16) ** 2) * (np.exp(-((zz + .525) / .035) ** 2) * .022 + np.exp(-((zz + .605) / .035) ** 2) * .026 - np.exp(-((zz + .69) / .05) ** 2) * .015)
    y -= (nose - eye + cheek + lip) * front
    P = np.stack([x, y, zz], -1).reshape(-1, 3) * H
    faces = []
    for i in range(rows - 1):
        for j in range(cols):
            q = (j + 1) % cols
            faces.append((i * cols + j, (i + 1) * cols + j, (i + 1) * cols + q, i * cols + q))
    me = bpy.data.meshes.new(name)
    me.from_pydata(P.tolist(), [], faces)
    me.validate()
    me.polygons.foreach_set('use_smooth', [True] * len(me.polygons))
    at = np.stack([P[:, 0] / H / 2 + .5, (P[:, 2] / H + 1.05) / 2.1, paint.smooth(-P[:, 1] / H, -.02, .10)], 1).astype(np.float32)
    me.attributes.new('face at', 'FLOAT_VECTOR', 'POINT').data.foreach_set('vector', at.reshape(-1))
    return me


def _ear_mesh(name, H):
    v, f = [], []
    rows, cols = 14, 20
    for i in range(rows + 1):
        t = i / rows * math.pi
        for j in range(cols):
            a = j / cols * math.tau
            x, y, z = math.cos(t), math.sin(t) * math.cos(a), math.sin(t) * math.sin(a)
            y *= .62 + .30 * (z > 0) * z
            hollow = .35 * math.exp(-((y / .33) ** 2 + ((z - .05) / .5) ** 2)) if x > 0 else 0
            v.append(((x * .30 - hollow * .8) * .20 * H, (y + .18 * z) * .21 * H, z * .235 * H))
    for i in range(rows):
        for j in range(cols):
            q = (j + 1) % cols
            f.append((i * cols + j, (i + 1) * cols + j, (i + 1) * cols + q, i * cols + q))
    me = bpy.data.meshes.new(name)
    me.from_pydata(v, [], f)
    me.validate()
    me.polygons.foreach_set('use_smooth', [True] * len(me.polygons))
    return me


# ---------------------------------------------------------------- hair in locks

# Drawn hair is a few hundred locks with a plan, not a hundred thousand strands. Lengths in half heads.
HAIRS = {
    'flowing': dict(long=2.9, wave=(.20, 1.5), volume=.20, part=.20, front=.30, size=.066, count=340),    # waves that fall over the shoulders
    'straight': dict(long=2.9, wave=(.012, .6), volume=.07, part=.10, front=.30, size=.058, count=300),
    'curls': dict(long=2.2, wave=(.17, 3.0), volume=.28, part=.14, front=.30, size=.060, count=340),
    'bob': dict(long=.95, wave=(.03, .9), volume=.12, part=.18, front=.60, size=.062, count=260),
    'braid': dict(long=2.6, wave=(.02, .5), volume=.08, part=.16, front=.10, size=.060, count=230, braid=1),   # over one shoulder
    'bun': dict(long=.0, wave=(.0, 0), volume=.07, part=None, front=.08, size=.055, count=230, knot=(.95, -.05, .34)),
    'tousled': dict(short=(.84, .48, .50), volume=.23, swirl=1.0, size=.075, count=300),
    'neat': dict(short=(.62, .28, .30), volume=.11, swirl=.35, size=.058, count=300),
    'thin': dict(short=(.55, .30, .32), volume=.08, swirl=.5, size=.050, count=240),
}
_WAYS = {'girl': 'flowing', 'boy': 'tousled', 'child': 'tousled', 'old woman': 'bun', 'old man': 'neat'}
_RAD = np.array([.84, .80, 1.0])


def _shell(p):
    """How far points are from the middle of the head, 1 on its surface, and the way out."""
    rad = np.stack([np.full(len(p), .845), np.where(p[:, 1] > 0, .985, .78), np.where(p[:, 2] > 0, 1.0, 1.02)], 1)
    q = p / rad
    r = np.linalg.norm(q, axis=1)
    n = q / rad
    return r, n / (np.linalg.norm(n, axis=1, keepdims=True) + 1e-9), rad


def _locks(st, seed=1):
    """Every lock as points in half heads from the middle of the head, how thick it is along them, and the wave on it."""
    r = np.random.default_rng(seed)
    S, N = st['count'], 34
    unit = lambda v: v / (np.linalg.norm(v, axis=-1, keepdims=True) + 1e-9)
    if 'short' in st:
        # From the whorl at the back of the crown hair turns forward, over the brow and down the sides.
        d = r.normal(0, 1, (S * 6, 3))
        d = unit(d)
        front = np.interp(-d[:, 1], (-1, -.2, .2, .6, 1), (-.62, -.30, .10, .52, .70))
        d = d[d[:, 2] > front][:S]
        S = len(d)
        p = d * _RAD * np.where(d[:, 1:2] > 0, (1, 1.23, 1), 1)
        top, side, back = st['short']
        k = np.clip(d[:, 2] * 1.5 - .35, 0, 1)
        L = top * k + (1 - k) * np.where(d[:, 1] > .2, back, side)
        L *= r.uniform(.75, 1.2, S)
        whorl = np.array([.06, .45, .88])
        away = unit(d - unit(whorl))
        turn = np.sign(st.get('part', .3) or .3)
        lean = np.where(d[:, 0] + .22 * turn > 0, 1.0, -1.0)
        flow0 = away + np.stack([lean * .55 * k + d[:, 0] * .5, -.75 * k, -.55 * (1 - k)], 1)
        curl = st['swirl'] * r.normal(.0, 1.0, S)
        way, P = unit(flow0 + d * .8), [p.copy()]
        for i in range(1, N):
            t = i / (N - 1)
            rr, n, _ = _shell(p)
            want = 1 + st['volume'] * (.55 + .75 * k) * math.sin(min(1, t * 1.6) * math.pi / 2)
            f = flow0 - n * (flow0 * n).sum(1)[:, None]
            f = unit(f) + n * np.clip((want - rr) * 5, -1.4, 1.4)[:, None] + np.array([0, 0, -.65 * t])
            f += np.cross(n, unit(f)) * (curl * (.15 + 1.1 * t))[:, None]
            way = unit(way * .60 + unit(f) * .40)
            p = p + way * (L / (N - 1))[:, None]
            rr, n, _ = _shell(p)
            p = p + n * np.maximum(0, 1.015 - rr)[:, None]
            P.append(p.copy())
        P = np.stack(P, 1)
        w = st['size'] * r.uniform(.6, 1.35, S)[:, None] * np.interp(np.linspace(0, 1, N), (0, .25, .6, 1), (.75, 1, .85, .05))[None]
        w[r.random(S) < .05] *= .25
        return _eased(P), w, 0
    part = st['part'] if st['part'] is not None else 0.0
    side = np.where(r.random(S) < .5 - part * .25, -1.0, 1.0)
    knot = st.get('knot')
    # Roots lie along the parting and, under it, further down both sides.
    y0 = r.uniform(-.69, .62, S)
    y0[:S // 7] = r.uniform(-.72, -.50, S // 7)   # Enough of them along the brow.
    down = r.random(S) ** 1.35 * 1.25
    X, Z = .845 * np.sqrt(np.clip(1 - (y0 / np.where(y0 > 0, .985, .78)) ** 2, .05, 1)), np.sqrt(np.clip(1 - (y0 / np.where(y0 > 0, .985, .80)) ** 2, .05, 1))
    a0 = math.asin(np.clip(part, -.5, .5)) * side + down
    p = np.stack([np.sin(a0) * X * side, y0, np.cos(a0) * Z], 1)
    hair_line = np.interp(y0, (-.70, -.60, -.42, -.2, .1, .7), (.50, .47, .30, .06, -.16, -.58))   # Nothing grows on the brow or the cheek.
    p[:, 2] = np.maximum(p[:, 2], hair_line)
    if knot:   # Everything is drawn back into the bun.
        K, P = np.array(knot[:0] or (0, knot[0], knot[1])), []
        for i in range(N):
            t = i / (N - 1)
            q = p * (1 - t) + K * t + np.array([0, 0, .28]) * (math.sin(t * math.pi) * (p[:, 2:3] > .2))
            rr, n, _ = _shell(q)
            q = q + n * np.maximum(0, 1 + st['volume'] * (.4 + .6 * r.random(1)) * math.sin(t * math.pi) + .02 - rr)[:, None]
            P.append(q)
        P = np.stack(P, 1)
        w = st['size'] * r.uniform(.6, 1.3, S)[:, None] * np.interp(np.linspace(0, 1, N), (0, .3, 1), (.7, 1, .8))[None]
        # The bun itself: locks wound round a ball.
        B, R = 60, knot[2]
        a = r.uniform(0, math.tau, B)
        tilt = r.normal(0, .55, B)
        t = np.linspace(0, 1, N)[None] * 3.6 + a[:, None]
        ax = np.stack([np.cos(t), np.sin(t) * np.sin(tilt)[:, None], np.sin(t) * np.cos(tilt)[:, None]], -1)
        ax = ax[..., [0, 1, 2]] * R * r.uniform(.78, 1.02, B)[:, None, None]
        P = np.vstack([P, ax + K + np.array([0, R * .62, 0])])
        w = np.vstack([w, st['size'] * 1.05 * np.interp(np.linspace(0, 1, N), (0, .3, .7, 1), (.3, 1, 1, .2))[None].repeat(B, 0)])
        return _eased(P), w, 0
    braid = st.get('braid')
    if braid:
        goal = np.array([braid * .62, .42, -.78])
    fore = r.random(S) < st['front']    # Some fall before the shoulder, the others behind it.
    yT = np.interp(y0, (-.6, -.3, 0, .62), (.16, .30, .52, .86)) + r.normal(0, .06, S)
    yT = np.where(fore, np.minimum(yT, .10 + .12 * r.random(S)), yT)
    wisp = (r.random(S) < .10) & (y0 < -.30)   # Loose locks beside the face.
    yT[wisp] = -.30
    ph_ = r.random(S)
    L = st['long'] * r.uniform(.82, 1.08, S) * np.where(wisp, .30 + .3 * ph_, 1)
    amp, turns = st['wave']
    ph = y0 * 2.4 + side * .8 + r.normal(0, .35, S)
    vol = st['volume'] * r.uniform(.35, 1.0, S)
    T = np.stack([side * 1.02, yT, np.full(S, -.12)], 1)
    ds = (L + 1.35) / (N - 1)
    way, P = unit(np.stack([side, np.full(S, .25), np.full(S, .35)], 1)), [p.copy()]
    done, gone = np.zeros(S), np.zeros(S, bool)
    for i in range(1, N):
        rr, n, _ = _shell(p)
        gone |= p[:, 2] < -.05
        to = T - p
        to = unit(to - n * (to * n).sum(1)[:, None]) + n * np.clip((1.02 + vol - rr) * 4, -1, 1)[:, None]
        fall = np.stack([-side * .05 * np.ones(S), np.where(fore | wisp, -.05, .10), np.full(S, -1.0)], 1)
        if braid:
            fall = unit(goal - p) + np.array([0, 0, -.25])
        f = np.where(gone[:, None], fall, to)
        way = unit(way * .45 + unit(f) * .55)
        p = p + way * ds[:, None]
        if braid:
            near = np.linalg.norm(goal - p, axis=1) < ds * 1.2
            p = np.where(near[:, None], goal + r.normal(0, .03, (S, 3)), p)
        done += ds * gone
        rr, n, _ = _shell(p)
        p = p + n * np.maximum(0, np.where(p[:, 2] > -.9, 1.02 + vol * .55, 0) - rr)[:, None] * (p[:, 2:3] > -.85)
        # The cheek stays free.
        P.append(p.copy())
    P = np.stack(P, 1)
    wave = np.zeros_like(P)
    if amp and not braid:
        t = np.clip(np.linspace(0, 1, N)[None] * (L + 1.35)[:, None] - .7, 0, None)
        g = np.clip(t / 1.2, 0, 1)
        k = turns * math.tau / 2.6
        wave[..., 0] = amp * g * np.sin(k * t + ph[:, None])
        wave[..., 1] = amp * g * np.cos(k * t + ph[:, None] * 1.3) * .8
    w = st['size'] * r.uniform(.55, 1.3, S)[:, None] * np.interp(np.linspace(0, 1, N), (0, .15, .45, .78, 1), (.6, 1, 1, .55, .03))[None]
    w[wisp] *= .5
    w[r.random(S) < .04] *= .22
    if braid:   # Three strands that cross, and a tuft at the end.
        B = []
        t = np.linspace(0, 1, 66)
        for j in range(3):
            a = t * math.tau * 3.4 + j * math.tau / 3
            c = goal + np.stack([-braid * .10 * t + 0 * t, -.72 * np.clip(t * 2.2, 0, 1), -st['long'] * .62 * t], 1)
            c += np.stack([np.sin(a) * .105, np.sin(2 * a) * .055, 0 * a], 1) * (1 - .35 * t)[:, None]
            B.append((c, .105 * (1 - .35 * t)))
        for c, q in B:   # Cut into pieces of the same number of points.
            for i in range(0, 60, 15):
                j = np.linspace(max(0, i - 4), min(65, i + 21), N)
                P = np.vstack([P, np.stack([np.interp(j, np.arange(66), c[:, a]) for a in range(3)], 1)[None]])
                w = np.vstack([w, (np.interp(j, np.arange(66), q) * np.interp(np.linspace(0, 1, N), (0, .22, .70, 1), (.45, 1, 1, .12)))[None]])
        end = goal + np.array([-braid * .10, -.72, -st['long'] * .62])
        for _ in range(16):
            o = r.normal(0, .035, 3)
            q = np.linspace(0, 1, N)[:, None]
            P = np.vstack([P, (end + o + q * np.array([o[0] * 1.5, o[1], -.42]) + np.sin(q * 3) * o * .6)[None]])
            w = np.vstack([w, (.040 * np.interp(q[:, 0], (0, .4, 1), (.8, 1, .05)))[None]])
    return _eased(P), w, np.vstack([wave, np.zeros((len(P) - len(wave), N, 3))])


def _eased(P):
    """No corner in any lock."""
    for _ in range(4):
        P[:, 1:-1] = P[:, 1:-1] * .5 + (P[:, :-2] + P[:, 2:]) * .25
    return P


# ---------------------------------------------------------------- the face, drawn anew for every picture

TEX = (1100, 1155)


def draw_face(style, skin, hair, mood, open_=(1, 1), gaze=(0, 0), turn=0.0, extra=None):
    """The features on a see-through sheet, in half heads. mood: smile, frown, open, wide, round, brow, inner, angry, squint from 0
    to 1. gaze: -1 to 1. turn: which way the head is turned from the camera, so the line of the nose falls on the far side."""
    c = paint.Canvas(*TEX, scale=TEX[0] / 2, origin=(TEX[0] / 2, TEX[1] / 2.1 * 1.05))
    line = _lift(hair, .55, .02) if paint.hexed(hair).mean() < .45 else LINE
    skin_line = _lift(skin, .50, .0)
    brows = line if paint.hexed(hair).mean() < .45 else _lift(hair, .62)
    red = _lift(skin, 1.0)
    warm = paint.hexed(skin) * (1.02, .66, .58)
    ew, eh = style['eye']
    ex, ez = style['at']
    get = lambda k: float(mood.get(k, 0))
    smile, squint = get('smile'), min(1.0, get('squint') + .35 * get('smile') ** 2)
    if style['blush']:
        for s in (-1, 1):
            c.oval((s * (ex + .07), ez - .30), .25, .155, warm, style['blush'] * (1 + .5 * smile), soft=1.0)
            if not style['lines']:
                for k in range(3):   # Pencil strokes in the blush.
                    x0 = s * (ex + .02 + k * .055)
                    c.line([(x0 - .012, ez - .325), (x0 + .018, ez - .265)], .008, warm * .86, alpha=.5, count=8)
        c.oval((0, ez - .235), .10, .07, warm, style['blush'] * .55, soft=1.0)
    for i, s in enumerate((-1, 1)):
        _eye(c, s, ex, ez, ew, eh, style, line, skin_line, warm, float(np.clip(open_[i], 0, 1.15)), squint, smile, gaze)
        _brow(c, s, ex, ez + eh * .62, ew, style, brows, mood)
    # The nose: one line on the side away from us, and one below.
    n = .105 * style['nose']
    s = 1 if turn >= 0 else -1
    nz = ez - .195
    c.line([(s * n * .15, nz + .045), (s * n * .62, nz - .012), (s * n * .40, nz - .040), (-s * n * .10, nz - .048)], .014, skin_line, ends=(.1, .4), alpha=.85)
    c.line([(-s * n * .72, nz - .020), (-s * n * .92, nz - .002), (-s * n * .80, nz + .018)], .010, skin_line, alpha=.55, count=20)
    if abs(turn) > .25:
        far = min(1.0, (abs(turn) - .25) / .3)
        c.line([(s * .075, ez + .10), (s * .060, ez - .02), (s * n * .55, nz + .03)], .012, skin_line, ends=(.0, .6), alpha=.55 * far)
    _mouth(c, ez - .400, style, skin_line, warm, mood)
    if style['lines']:
        fine = dict(alpha=.55, colour=skin_line)
        for s in (-1, 1):
            c.line([(s * .17, ez - .215), (s * .235, ez - .30), (s * .235, ez - .40)], .011, **fine)
            c.line([(s * (ex + ew * .56), ez + .02), (s * (ex + ew * .72), ez + .05)], .009, **fine, count=12)
            c.line([(s * (ex + ew * .56), ez - .02), (s * (ex + ew * .74), ez - .035)], .009, **fine, count=12)
            c.line([(s * (ex - ew * .30), ez - eh * .72), (s * ex, ez - eh * .88), (s * (ex + ew * .32), ez - eh * .70)], .009, **fine)
        for k in range(2):
            c.line([(-.24, ez + .42 + k * .085), (0, ez + .445 + k * .085), (.24, ez + .42 + k * .085)], .009, alpha=.38, colour=skin_line)
    if extra:
        extra(c)
    return c.a


def _eye(c, s, ex, ez, w, h, style, line, skin_line, warm, open_, squint, smile, gaze):
    P = lambda pts: [(s * (ex + x * w), ez + y * h) for x, y in pts]
    o = open_ * (1 - .28 * squint)
    if o < .12:   # Shut: one full curve of lashes; it bends up when they smile.
        bend = -.20 if smile < .35 else .24
        lid = [(-.50, -.10), (-.22, -.10 + bend * .8), (.10, -.10 + bend), (.38, -.10 + bend * .55), (.56, -.02 if bend < 0 else -.16)]
        c.line(P(lid), .050 * (.75 + .25 * style['lash']), line, ends=(.25, .35))
        for x, y, dx, dy in ((.18, bend - .10, .06, -.13), (.36, bend * .6 - .10, .09, -.12), (.50, -.08, .12, -.09)):
            if style['lash'] > .4:
                c.line(P([(x, y), (x + dx, y + dy)]), .018, line, ends=(1, .05), count=10)
        c.line(P([(-.36, .20), (.05, .30), (.44, .16)]), .010, skin_line, alpha=.6)
        return
    top = [(-.50, -.16), (-.40, .16 * o), (-.16, .46 * o), (.12, .50 * o), (.36, .33 * o), (.52, -.02)]
    up = .20 * squint
    low = [(.52, -.02), (.40, -.27 + up), (.12, -.44 + up), (-.18, -.42 + up), (-.40, -.30 + up * .8), (-.50, -.16)]
    T, L = paint.polyline(P(top), 40), paint.polyline(P(low), 40)
    ring = np.vstack([T, L[1:-1]])
    inside = c.mask(ring)
    c.fill(ring, '#fbf1e2')
    # The iris is tall, dark above and clear below, and sits behind the lid.
    gx, gz = float(np.clip(gaze[0], -1, 1)), float(np.clip(gaze[1], -1, 1))
    at = (s * ex + gx * w * .20, ez + .035 * h * o + gz * h * .16)
    rx, ry = w * .265, h * .46
    iris = paint.hexed(style['iris'])
    c.oval(at, rx, ry, _dark(iris, .42), clip=inside)
    c.oval(at, rx * .86, ry * .88, iris, clip=inside)
    c.oval((at[0], at[1] - ry * .36), rx * .66, ry * .46, np.clip(iris * 1.9 + (.13, .05, 0), 0, 1), .85, soft=.9, clip=inside)
    c.oval((at[0], at[1] + ry * .04), rx * .46, ry * .50, _dark(iris, .16), clip=inside)
    c.oval((at[0], at[1] + ry * .75), rx * 1.0, ry * .55, _dark(iris, .15), .55, soft=.7, clip=inside)
    shadow = np.vstack([T, (T - (0, h * .13))[::-1]])
    c.fill(shadow, '#6b4a48', .32, clip=inside)
    k = .115 * w
    paint.star(c, (at[0] + rx * .34, at[1] + ry * .30), k * 1.35)
    c.oval((at[0] + rx * .34, at[1] + ry * .30), k * .50, k * .56, '#fffaf0')
    c.oval((at[0] - rx * .38, at[1] - ry * .36), k * .34, k * .34, '#fff3dc', .85)
    # The upper lid is the strongest line of the face.
    t = .052 + .030 * style['lash']
    c.line(T, t, line, smooth_=False, widths=(.16, .50, .80, 1.0, .95, .50))
    wing = P([(.30, .37 * o), (.47, .13 * o), (.60, .02), (.72 if style['lash'] > .4 else .62, .05)])
    c.line(wing, t * .92, line, widths=(.4, .8, .55, .28, .03), count=26)
    if style['lash'] > .4:
        for x, y, dx, dy in ((.10, .50, .03, .10), (.27, .43, .09, .11), (.41, .28, .13, .09)):
            c.line(P([(x, y * o), (x + dx * .5, (y + dy * .7) * o), (x + dx, (y + dy) * o)]), .016 * style['lash'], line, ends=(1, .05), count=12)
        for x, dx in ((.30, .05), (.42, .07)):
            c.line(P([(x, -.33 + up), (x + dx, -.44 + up)]), .012, line, ends=(1, .05), count=8, alpha=.5)
    c.line(L[4:26], .017, line, smooth_=False, ends=(.5, .05), alpha=.75)
    c.line(P([(-.36, .36 * o + .12), (-.08, .56 * o + .13), (.22, .55 * o + .12), (.46, .32 * o + .11)]), .010, skin_line, alpha=.6)


def _dark(c, k):
    return np.clip(c * k, 0, 1)


def _brow(c, s, ex, z, w, style, line, mood):
    get = lambda k: float(mood.get(k, 0))
    up, inner, angry = get('brow'), get('inner'), get('angry')
    a = (s * (ex - w * .56), z + .060 + .12 * inner + .06 * up - .10 * angry)
    b = (s * (ex - w * .08), z + .135 + .10 * up + .02 * inner - .035 * angry)
    d = (s * (ex + w * .58), z + .065 + .09 * up - .03 * inner)
    c.line([a, b, d], style['brow'] * 1.45, line, widths=(.45, 1.0, .95, .70, .40, .06))
    for k in range(3 if style['lash'] < .4 else 0):   # Loose hairs where a heavy brow begins.
        x = a[0] + s * k * w * .055
        c.line([(x, a[1] - .018), (x + s * .012, a[1] + .040)], .010, line, ends=(.6, .1), count=8, alpha=.8)


def _mouth(c, z, style, line, warm, mood):
    get = lambda k: float(mood.get(k, 0))
    smile, frown, op, wide, rnd = get('smile'), get('frown'), get('open'), get('wide'), get('round')
    w = .165 * style.get('mouth', 1) * (1 + .38 * smile + .22 * wide - .42 * rnd)
    lift = .070 * smile - .050 * frown
    lip = _dark(warm, .80) if style['lips'] > .3 else _dark(warm, .90)
    sag = .032 * smile - .012 * frown
    top = [(-w, z + lift), (-w * .45, z - sag * .55 + .006), (0, z - sag), (w * .45, z - sag * .55 + .006), (w, z + lift)]
    if op > .06:
        deep = .20 * op * (1 - .25 * wide) + .02
        low = [(w * .97, z + lift - .004), (w * .60, z - sag - deep * .82), (0, z - sag - deep), (-w * .60, z - sag - deep * .82), (-w * .97, z + lift - .004)]
        T, L = paint.polyline(top, 40), paint.polyline(low, 40)
        ring = np.vstack([T, L])
        inside = c.mask(ring)
        c.fill(ring, '#6e2320')
        c.oval((0, z - sag - deep * 1.05), w * .62, deep * .50, '#c8655a', clip=inside)
        c.fill(np.vstack([T, (T - (0, min(.05, deep * .38)))[::-1]]), '#fbf0e2', clip=inside)
        if style['lips'] > .3:
            c.line(L, .030, lip, smooth_=False, ends=(.1, .1), alpha=style['lips'])
        c.line(L, .013, line, smooth_=False, ends=(.3, .3), alpha=.75)
        c.line(T, .019, line, smooth_=False, ends=(.5, .5))
    else:
        if style['lips'] > .05:
            U = [(-w * .74, z + lift * .55 - sag * .2), (-w * .30, z - sag + .034), (0, z - sag + .022), (w * .30, z - sag + .034), (w * .74, z + lift * .55 - sag * .2)]
            D = [(w * .66, z + lift * .45 - sag * .4), (w * .30, z - sag - .046), (0, z - sag - .055), (-w * .30, z - sag - .046), (-w * .66, z + lift * .45 - sag * .4)]
            c.fill(np.vstack([paint.polyline(U, 30), paint.polyline(D, 30)]), lip, style['lips'])
            c.oval((w * .10, z - sag - .030), w * .22, .010, '#fff0e0', .35 * style['lips'], soft=.8)
        c.line(top, .019, line, ends=(.35, .35))
        c.line([(-w * .30, z - sag - .078), (0, z - sag - .086), (w * .30, z - sag - .078)], .009, line, alpha=.45, count=20)
    for s in (-1, 1):
        c.line([(s * (w + .006), z + lift - .014), (s * (w + .020), z + lift + .006), (s * (w + .012), z + lift + .026 * (1 + smile))], .011, line, alpha=.25 + .3 * smile, count=14)


# ---------------------------------------------------------------- people

class _Person:
    def __init__(self, rig, head, face, body, style, skin, hair, things, extra):
        self.rig, self.head, self.face, self.body, self.style, self.skin, self.hair, self.things, self.extra = rig, head, face, body, style, skin, hair, things, extra
        self.seen, self.each = None, []

    def mood(self):
        """What people.face(), blink() and talk() want of the face now."""
        keys = self.body.data.shape_keys.key_blocks
        v = lambda n: float(keys[n].value) if n in keys else 0.0
        both = lambda n: (v(f'face {n}Left') + v(f'face {n}Right')) / 2 + v(f'face {n}')
        say = lambda n: v('say ' + n)
        m = dict(smile=both('mouthSmile') * 1.45, frown=both('mouthFrown') * 1.4, squint=both('eyeSquint') * 1.3 + both('cheekSquint') * .3,
                 brow=both('browOuterUp') * .8 + both('browInnerUp') * .35, inner=both('browInnerUp') * (1 if both('mouthFrown') > .1 or both('mouthPress') > .1 else .25), angry=both('browDown'),
                 open=both('jawOpen') * 1.5 + .75 * say('aa') + .42 * say('E') + .26 * say('I') + .55 * say('O') + .28 * say('U') + .22 * (say('CH') + say('SS') + say('kk') + say('DD') + say('nn') + say('RR') + say('TH')) + .1 * say('FF'),
                 wide=.8 * say('E') + 1.0 * say('I') + .5 * say('SS') + both('mouthStretch'), round=1.0 * say('U') + .8 * say('O') + .5 * say('CH') + both('mouthPucker'))
        if v('say PP') > .4:
            m['open'] = 0.0
        opening = tuple(1 + .15 * both('eyeWide') - v(f'face eyeBlink{q}') for q in ('Right', 'Left'))   # As we see them: their right eye is on the left.
        return {k: float(np.clip(q, 0, 1)) for k, q in m.items()}, opening

    def update(self, cam, light):
        """Draws the face as it is in this frame and tells the shades where the light is."""
        M = self.head.matrix_world
        eye = cam.matrix_world.translation
        c = M.inverted() @ eye
        turn = math.atan2(c.x, -c.y)
        gx = gz = 0.0
        bones, B = self.rig.pose.bones, self.rig.data.bones
        if 'eye.L' in bones:
            b = bones['eye.L']
            d = (self.rig.matrix_world @ b.matrix @ B['eye.L'].matrix_local.inverted()).to_3x3() @ Vector((0, -1, 0))
            d = (M.to_3x3().inverted() @ d).normalized()
            gx, gz = d.x / .42, d.z / .42
        mood, opening = self.mood()
        now = (tuple(round(v, 2) for v in mood.values()), tuple(round(v, 2) for v in opening), round(gx, 2), round(gz, 2), round(turn, 1))
        if now != self.seen:
            a = draw_face(self.style, self.skin, self.hair, mood, opening, (gx, gz), -turn, self.extra)
            self.face.pixels.foreach_set(a[::-1].reshape(-1))
            self.face.update()
            self.seen = now
        for f in self.each:
            f(bpy.context.scene.frame_current)
        centre = M.translation
        for o in self.things:
            for m in o.data.materials:
                for n in m.node_tree.nodes if m else ():
                    if n.name.startswith('light'):
                        L = light - centre if isinstance(light, Vector) else Vector(light)
                        if n.name == 'light in head':
                            L = M.to_3x3().inverted() @ L
                        L = L.normalized()
                        for i in range(3):
                            n.inputs[i].default_value = L[i]


def meet(who='maya', loc=(0, 0, 0), turn=0.0, hair=None, colour=None, skin=None, face=None, dress=None, height=None, head=1.2, cloth=True, seed=1, extra=None, **style):
    """One of the cast, redrawn: inked, in flat colours, with a drawn face. hair: drawn.HAIRS, or 'none'; colour: of the hair, hex or hair.COLOURS.
    skin: hex. face: a name from drawn.FACES, or changes to it such as dict(iris='#2f5d3a', eye=(.42, .37)). dress: colours for
    what they wear, by a part of its name or as 'top' and 'bottom': {'sweater': '#a8433a', 'bottom': '#d9a441'}. head: how
    large the head is (1 as in life, 1.3 for a child). extra: draw(canvas) adds marks to the face, in half heads from its middle.
    More hair settings may follow, such as long=2.2 or part=-.2. Returns the rig for motion.act(), people.face(), blink() and talk()."""
    import people
    rig = people.meet(who, hair='none', cloth=cloth, detail=1)
    root = rig.parent
    parts = [bpy.data.objects[n] for n in rig['parts']]
    body = next(o for o in parts if 'zone lips' in o.data.attributes)
    kind = face if isinstance(face, str) else _KINDS.get(who, 'girl')
    look = {**FACES[kind], **(face if isinstance(face, dict) else {})}
    skin = skin or _SKINS.get(who, '#e8b48a')
    tint = colour or rig.get('colour', 'dark brown')
    tint = _HAIRS.get(tint, tint)
    bones = rig.data.bones
    at = lambda n: rig.matrix_world @ bones[n].head_local
    eyes = (at('eye.L') + at('eye.R')) / 2
    co = np.array([body.matrix_world @ v.co for v in body.data.vertices])
    neck = at('neck03') if 'neck03' in bones else at('head')
    near = (np.abs(co[:, 0]) < .02) & (co[:, 1] < eyes.y + .012) & (co[:, 2] > neck.z - .05) & (co[:, 2] < eyes.z)
    chin = float(co[near][:, 2].min())
    crown = float(co[:, 2].max())
    H = (crown - chin) / 2 * head
    centre = Vector((0, eyes.y - .016 + .745 * H, chin + H * .985))
    # The photographed head goes; the neck, hands and arms stay.
    import bmesh
    q = (co - np.array(centre)) / H
    side = np.abs(q[:, 0]) / np.maximum(np.interp(-q[:, 2], -_Z, _W), 1e-3)
    deep = np.where(q[:, 1] < 0, -q[:, 1] / np.maximum(np.interp(-q[:, 2], -_Z, _F), 1e-3), q[:, 1] / np.maximum(np.interp(-q[:, 2], -_Z, _B), 1e-3))
    outside = (side ** 2 + deep ** 2 > .92) | (q[:, 2] > .4)
    gone = np.flatnonzero((co[:, 2] > chin - .014) & (np.abs(co[:, 0]) < .16) & outside | (np.abs(co[:, 0]) < .12) & (co[:, 2] > at('neck01').z + .03))
    bm = bmesh.new()
    bm.from_mesh(body.data)
    bm.verts.ensure_lookup_table()
    bmesh.ops.delete(bm, geom=[bm.verts[i] for i in gone], context='VERTS')
    bm.to_mesh(body.data)
    bm.free()
    ring = co[(np.abs(co[:, 2] - (at('neck01').z * .45 + chin * .55)) < .012) & (np.abs(co[:, 0]) < .09)]
    throat = _neck(rig, chin, H, float(np.median(np.abs(ring[:, 0]))) * 1.42 if len(ring) > 8 else .045)
    keep = [body]
    for o in parts:
        if o is body:
            continue
        zs = [(o.matrix_world @ v.co).z for v in o.data.vertices]
        if ' wear ' in o.name and min(zs) < chin - .05:
            keep.append(o)
        else:   # Eyes, teeth, brows and glasses belong to the photographed face.
            o.hide_render = o.hide_viewport = True
    pic = bpy.data.images.new(f'face {who}', *TEX, alpha=True)
    ball = cine.link(bpy.data.objects.new(f'head {who}', _head_mesh(f'head {who}', H, look)))
    ball['H'] = H
    ball.data.materials.append(_skin_head(f'face {who}', skin, pic, ball))
    ears = []
    for s in (-1, 1):
        o = cine.link(bpy.data.objects.new(f'ear {who}', _ear_mesh(f'ear {who}', H)))
        o.data.materials.append(ink_shade(f'ear {who}', skin, 'face'))
        o.location, o.rotation_euler = centre + Vector((s * .825, .10, -.16)) * H, (0, 0, math.radians(-18 if s > 0 else 198))
        o.scale = (1, 1, 1)
        ears.append(o)
    ball.location = centre
    bpy.context.view_layer.update()
    for o in [ball] + ears:
        m = o.matrix_world.copy()
        o.parent, o.parent_type, o.parent_bone = rig, 'BONE', 'head'
        bpy.context.view_layer.update()
        o.matrix_world = m
    bpy.context.view_layer.update()
    # Skin lies a little deeper than life under the clothes, so that it never shows through them.
    me = body.data
    v, n = np.empty(len(me.vertices) * 3, np.float32), np.empty(len(me.vertices) * 3, np.float32)
    me.vertices.foreach_get('co', v)
    me.vertices.foreach_get('normal', n)
    v, n = v.reshape(-1, 3), n.reshape(-1, 3)
    world_ = v @ np.array(body.matrix_world)[:3, :3].T + np.array(body.matrix_world)[:3, 3]
    far_ = np.abs(world_[:, 0]) < abs(at('wrist.L').x) - .06
    k = paint.smooth(at('neck01').z + .005 - world_[:, 2], 0, .06) * far_ * (world_[:, 2] > at('foot.L').z + .05)
    move = -n * (k * .011)[:, None]
    if me.shape_keys:
        for b in me.shape_keys.key_blocks:
            q = np.empty(len(v) * 3, np.float32)
            b.data.foreach_get('co', q)
            b.data.foreach_set('co', q + move.reshape(-1))
    me.vertices.foreach_set('co', (v + move).reshape(-1))
    me.update()
    # Clothes keep their folds and lose their photograph.
    body.data.materials.clear()
    body.data.materials.append(ink_shade(f'skin {who}', skin, 'skin', ident=.31))
    throat.data.materials.append(body.data.materials[0])
    for o in keep[1:]:
        want, low = next((c for k, c in (dress or {}).items() if k in o.name), None), None
        zs = np.array([(o.matrix_world @ v.co).z for v in o.data.vertices])
        waist = at('upperleg01.L').z + .10 * (chin - at('upperleg01.L').z)
        if not want and dress and not o.get('solid'):
            whole = zs.max() > waist + .15 and zs.min() < waist - .25
            want = dress.get('top') if zs.mean() > waist or whole else dress.get('bottom')
            if whole and 'bottom' in dress:   # Shirt and trousers in one piece.
                low = dress['bottom']
                o.data.attributes.new('below', 'FLOAT', 'POINT').data.foreach_set('value', np.clip(.5 + (waist - zs) / .08, 0, 1).astype(np.float32))
        for k, old in enumerate(list(o.data.materials)):
            image = _colour_image(old)
            o.data.materials[k] = ink_shade(f'{o.name} drawn', want or (None if image else '#6a4a38'), 'cloth', image if image and (not o.get('solid') or not want) else None, dye=low)
    things = keep + [ball, throat] + ears
    # Hair: a cap, and locks over it that swing as real hair does.
    way = hair or _WAYS[kind]
    rig['body'] = ball.name
    if way != 'none':
        if way not in HAIRS:
            raise ValueError(f'no drawn hair is called "{way}"; there are: {", ".join(HAIRS)}, none')
        st = {**HAIRS[way], **style}
        strands = _grow(st, H, centre, f'hair {who}', seed)
        strands.data.materials.append(_hair_shade(f'hair {who}', tint, ball))
        cap = _cap(ball, st, f'cap {who}', _lift(tint, .66), H)
        for o in (strands, cap):
            m = o.matrix_world.copy()
            o.parent, o.parent_type, o.parent_bone = rig, 'BONE', 'head'
            bpy.context.view_layer.update()
            o.matrix_world = m
        things += [strands, cap]
        shape = next((o for o in rig.children_recursive if o.name.split('.')[0].endswith(' shape')), None)
        if shape and st.get('long', 0) > 1.2:
            people._LONG.append((strands, rig, shape))
    for o in things:
        o['drawn'] = True
    if height:
        root.scale = (height / (crown + (head - 1) * 2 * H / head),) * 3
    root.location, root.rotation_euler = loc, (0, 0, math.radians(turn))
    bpy.context.view_layer.update()
    _PEOPLE.append(_Person(rig, ball, pic, body, look, skin, tint, things, extra))
    return rig


def _neck(rig, chin, H, thick):
    """A plain neck between the collar and the drawn head, which bends with the bones."""
    bones = rig.data.bones
    names = [n for n in ('neck01', 'neck02', 'neck03', 'head') if n in bones]
    P = [np.array(rig.matrix_world @ bones[n].head_local) for n in names]
    zs = np.array([p[2] for p in P])
    rows, cols = 16, 28
    v, f = [], []
    for i in range(rows):
        t = i / (rows - 1)
        z = zs[0] - .035 + t * (chin + .75 * H - zs[0] + .035)
        c = [np.interp(z, zs, [p[k] for p in P]) for k in (0, 1)]
        low = max(0, .30 - t) / .30   # Low down it widens a little and leans back, under the collar.
        r = thick * (1 + .12 * low)
        for j in range(cols):
            a = j / cols * math.tau
            v.append((c[0] + math.cos(a) * r, c[1] - .010 + .020 * low + math.sin(a) * r * 1.08, z))
    for i in range(rows - 1):
        for j in range(cols):
            q = (j + 1) % cols
            f.append((i * cols + j, i * cols + q, (i + 1) * cols + q, (i + 1) * cols + j))
    me = bpy.data.meshes.new('neck')
    me.from_pydata(v, [], f)
    me.polygons.foreach_set('use_smooth', [True] * len(me.polygons))
    o = cine.link(bpy.data.objects.new('neck', me))
    for k, n in enumerate(names):
        g = o.vertex_groups.new(name=n)
        for i, p in enumerate(v):
            x = np.interp(p[2], zs, range(len(zs)))
            w = max(0.0, 1 - abs(x - k))
            if w:
                g.add([i], w, 'REPLACE')
    m = o.modifiers.new('bones', 'ARMATURE')
    m.object = rig
    world = o.matrix_world.copy()
    o.parent = rig
    o.matrix_parent_inverse = rig.matrix_world.inverted()
    o.matrix_world = world
    return o


def _grow(st, H, centre, name, seed):
    """The locks as Blender's hair, and what hair.sway() needs to know to let them swing."""
    import hair as hairs
    P, w, wave = _locks(st, seed)
    S, N = P.shape[:2]
    P = P * H + np.array(centre)   # This swings; the waves ride on it, so gravity does not pull them straight.
    cu = bpy.data.hair_curves.new(name)
    cu.add_curves([N] * S)
    cu.points.foreach_set('position', (P + wave * H).reshape(-1).astype(np.float32))
    cu.points.foreach_set('radius', (w * H).reshape(-1).astype(np.float32))
    o = cine.link(bpy.data.objects.new(name, cu))
    c = np.array(centre)
    one = np.zeros((S, 3))
    one[:, 0] = 1
    hairs._GROWN[o.name] = dict(P=P, near=np.repeat(np.arange(S)[:, None], 3, 1), w=one, along=np.repeat(np.linspace(0, N - 1, N)[None], S, 0).astype(np.float32), seg=np.linalg.norm(np.diff(P, axis=1), axis=2).mean(1),
                                long=st.get('long', 0) * H, tie=False, wide=.84 * H, deep=.9 * H, lo=c - np.array([.84, .78, 1.0]) * H, hi=c + np.array([.84, .98, 1.0]) * H, mid=c, fringe=True, face=(1.0, 1.0, 1.0), ease=5, gap=.022 + st.get('wave', (0,))[0] * H * .75)   # Over a thick sweater and not through it.
    return o


def _cap(ball, st, name, colour, H):
    """Under the locks lies hair and not skin, down to one clean hairline."""
    rows, cols = HEAD
    me = ball.data
    P = np.array([v.co for v in me.vertices]).reshape(rows, cols, 3)
    N = np.array([v.normal for v in me.vertices]).reshape(rows, cols, 3)
    y = P[..., 1] / H
    line = np.interp(y, (-.78, -.66, -.50, -.30, 0, .2, .7), (.60, .54, .42, .20, -.08, -.24, -.66)) if 'short' not in st else np.interp(y, (-.78, -.55, -.25, .02, .3, .9), (.70, .60, .30, -.02, -.38, -.62))
    under = P[..., 2] / H - line
    n = 40
    V = []
    for j in range(cols):
        i = int(np.argmax(under[:, j] < 0)) if (under[:, j] < 0).any() else rows - 1
        end = i - 1 + under[i - 1, j] / max(1e-6, under[i - 1, j] - under[i, j]) if i else 0
        t = np.linspace(0, end, n)
        k = np.minimum(t.astype(int), rows - 2)
        f = (t - k)[:, None]
        thick = np.interp(np.linspace(0, 1, n), (0, .85, 1), (.022, .022, .004))[:, None]
        V.append(P[k, j] * (1 - f) + P[k + 1, j] * f + (N[k, j] * (1 - f) + N[k + 1, j] * f) * H * thick)
    V = np.array(V).reshape(-1, 3)
    faces = [(j * n + i, j * n + i + 1, (j + 1) % cols * n + i + 1, (j + 1) % cols * n + i) for j in range(cols) for i in range(n - 1)]
    new = bpy.data.meshes.new(name)
    new.from_pydata(V.tolist(), [], faces)
    new.polygons.foreach_set('use_smooth', [True] * len(new.polygons))
    o = cine.link(bpy.data.objects.new(name, new))
    o.matrix_world = ball.matrix_world
    o.data.materials.append(ink_shade(name, colour, 'hair', shade='#b0a0a0', ident=.5, lines=.3))
    return o


def _colour_image(m):
    if not m or not m.node_tree:
        return None
    pics = [n.image for n in m.node_tree.nodes if n.type == 'TEX_IMAGE' and n.image]
    good = [i for i in pics if not any(x in i.name.lower() for x in ('spec', 'rough', 'normal', 'bump', '_ao', 'alpha', '_nor', '_nrm'))]
    return (good or pics or [None])[0]


def _mean_colour(image):
    if image is None:
        return '#8a7a70'
    a = np.empty(len(image.pixels), np.float32)
    image.pixels.foreach_get(a)
    a = a.reshape(-1, image.channels)[::61]
    if image.channels > 3 and (a[:, 3] > .5).any():
        a = a[a[:, 3] > .5]
    c = np.median(a[:, :3], 0) if image.channels > 2 else np.repeat(np.median(a[:, 0]), 3)
    g = c.mean()
    c = np.clip((g + (c - g) * 1.25) * 1.12 + .03, 0, 1)   # Colours of a paint box, not of a photograph.
    return '#' + ''.join(f'{int(v * 255 + .5):02x}' for v in c)


def thing(obj, colour=None, kind='thing', **more):
    """Any object of yours drawn with ink and flat shades too, such as a cup or an umbrella; it moves with the people's drawings."""
    for o in [obj] + list(obj.children_recursive):
        if o.type not in ('MESH', 'CURVE', 'FONT', 'CURVES'):
            continue
        olds = list(o.data.materials) or [None]
        o.data.materials.clear()
        for old in olds:
            image = _colour_image(old)
            o.data.materials.append(ink_shade(f'{o.name} drawn', colour or _mean_colour(image), kind, image, **more))
        o['drawn'] = True
        _FRONT.append(o)
    return obj


# ---------------------------------------------------------------- things they wear and hold

def wind(way=(3.0, 1.0, .4)):
    """Hair, scarves and clothes blow this way: metres a second, each second. 3 is a breeze, 8 a storm. Say it before drawn.scarf()."""
    import hair
    hair.WIND[:] = [float(v) for v in way]
    if not bpy.data.objects.get('wind'):
        bpy.ops.object.effector_add(type='WIND')
        o = bpy.context.object
        o.name = 'wind'
        o.field.noise = 2.0
    o = bpy.data.objects['wind']
    v = Vector(way)
    o.rotation_mode, o.rotation_quaternion = 'QUATERNION', v.to_track_quat('Z', 'Y')
    o.field.strength = v.length * 9


def _part(name, verts, faces, colour, kind='thing', **k):
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(v) for v in verts], [], faces)
    me.polygons.foreach_set('use_smooth', [True] * len(me.polygons))
    o = cine.link(bpy.data.objects.new(name, me))
    o.data.materials.append(ink_shade(name, colour, kind, **k))
    return o


def _own(o):
    o['drawn'] = True
    _FRONT.append(o)
    return o


def _sheet(rows, cols):
    return [(i * cols + j, i * cols + j + 1, (i + 1) * cols + j + 1, (i + 1) * cols + j) for i in range(rows - 1) for j in range(cols - 1)]


def _rod(name, path, radius, colour, sides=8):
    P = np.asarray(path, float)
    d = np.gradient(P, axis=0)
    d /= np.linalg.norm(d, axis=1, keepdims=True)
    u = np.cross(d, (.31, .86, .40))
    u /= np.linalg.norm(u, axis=1, keepdims=True)
    v = np.cross(d, u)
    rad = np.broadcast_to(radius, len(P))
    pts = [P[i] + (u[i] * math.cos(a) + v[i] * math.sin(a)) * rad[i] for i in range(len(P)) for a in np.linspace(0, math.tau, sides, endpoint=False)]
    f = [(i * sides + j, i * sides + (j + 1) % sides, (i + 1) * sides + (j + 1) % sides, (i + 1) * sides + j) for i in range(len(P) - 1) for j in range(sides)]
    return _part(name, pts, f, colour)


def scarf(rig, colour='#a8342f', length=1.5, width=.26, side=1, border='#d9a441'):
    """A long scarf round the neck whose end blows in the drawn.wind(). side: 1 for their left shoulder, -1 for the right."""
    p = next(q for q in _PEOPLE if q.rig is rig)
    bones = rig.data.bones
    M = rig.matrix_world
    base, neck = M @ bones['neck01'].head_local, M @ bones['neck03' if 'neck03' in bones else 'head'].head_local
    rows, cols, v = 26, 9, []
    size = M.to_scale().x
    for i in range(rows):   # Laid round the neck once, lower in front.
        a = i / (rows - 1) * math.tau
        x, y = math.sin(a), -math.cos(a)
        for j in range(cols):
            b = j / (cols - 1) * math.pi * 1.25 - .4
            r = (.088 + .034 * math.sin(b) + .012 * (y < 0)) * size
            z = (-.014 - .046 * math.cos(b) - .035 * (-y > 0) * -y) * size
            q = Vector((x * r, y * r * 1.08, z + .004 * math.sin(a * 5) * size))
            v.append(base.lerp(neck, .02) + (rig.matrix_world.to_3x3().normalized() @ q))
    loop = _part('scarf', v, _sheet(rows, cols), colour, 'cloth')
    m = loop.matrix_world.copy()
    loop.parent, loop.parent_type, loop.parent_bone = rig, 'BONE', 'neck01'
    bpy.context.view_layer.update()
    loop.matrix_world = m
    n, w = 44, 13
    end = _part('scarf end', [(0, 0, 0)] * (n * w), _sheet(n, w), colour, 'cloth', dye=border)
    edge = np.zeros((n, w), np.float32)
    edge[:, :1] = edge[:, -1:] = 1
    edge[-4:] = 1
    end.data.attributes.new('below', 'FLOAT', 'POINT').data.foreach_set('value', edge.reshape(-1))
    for o in (loop, end):
        _own(o)

    root_ = M.inverted() @ (base + (M.to_3x3().normalized() @ Vector((side * .095, .020, .005))) * size)

    def blow(frame):
        """Waves run along the cloth, slow where it hangs and quick at its end."""
        import hair
        t = frame / bpy.context.scene.render.fps
        R = (rig.matrix_world @ rig.pose.bones['spine01'].matrix @ bones['spine01'].matrix_local.inverted())
        at = R @ root_
        g = np.array(hair.WIND) * (.55 + .22 * math.sin(t * 1.7) + .15 * math.sin(t * 3.9 + 1.3))
        push = float(np.linalg.norm(g))
        back = np.array((R.to_3x3() @ Vector((side * .12, .55, 0))).normalized())
        down = np.array([0, 0, -9.0])
        way = g * 3.2 + back * 1.2
        s_ = np.linspace(0, 1, n)
        P, d = [np.array(at)], np.array((R.to_3x3() @ Vector((side * .5, .75, .25))).normalized())
        ds = length * size / (n - 1)
        for i in range(1, n):
            lift = 1 + .55 * math.sin(s_[i] * 7.0 - t * 6.2) * min(1, push / 3)
            want = down * (1 - min(.86, push * .17) * min(1, s_[i] * 4)) + way * min(1, .35 + s_[i] * 2) * lift + np.array([0, 0, 4.5 * min(1, push / 4) * math.sin(s_[i] * 6.3 - t * 5.0)])
            d = d * .80 + want / (np.linalg.norm(want) + 1e-6) * .20
            d /= np.linalg.norm(d)
            P.append(P[-1] + d * ds)
        P = np.array(P)
        d = np.gradient(P, axis=0)
        d /= np.linalg.norm(d, axis=1, keepdims=True)
        up = np.cross(d, np.cross(np.array([0, 0, 1.0]) + back * .4, d))
        up /= np.linalg.norm(up, axis=1, keepdims=True) + 1e-9
        out = np.cross(d, up)
        k = np.linspace(-1, 1, w)
        wide = width * size * np.interp(s_, (0, .10, .4, 1), (.22, .45, .92, 1.0))
        V = P[:, None] + up[:, None] * (k[None, :, None] * wide[:, None, None] / 2)
        V = V + out[:, None] * (np.sin(k[None] * 5.0 + s_[:, None] * 9 - t * 5) * .020 * size * np.minimum(1, s_[:, None] * 3))[..., None]
        end.data.vertices.foreach_set('co', V.reshape(-1).astype(np.float32))
        end.data.update()
    p.each.append(blow)
    return end


def jewels(rig, earrings='#e2ae4a', bindi='#8f1f1c', size=.13):
    """Hoops in the ears and a dot on the brow; None leaves one out. size: of the hoops, in half heads."""
    p = next(q for q in _PEOPLE if q.rig is rig)
    H = p.head['H']
    if earrings:
        for s in (-1, 1):
            a = np.linspace(0, math.tau, 40)
            path = np.stack([np.cos(a) * .75, np.cos(a) * -.66 * s, np.sin(a)], 1) * size * H
            o = _own(_rod('earring', path, .016 * H, earrings, 6))
            o.location = p.head.matrix_world @ (Vector((s * .94, -.16, -.42 - size)) * H)   # Before the hair, not in it.
            _hang(o, rig)
    if bindi:
        old, y = p.extra, p.style['at'][1] + p.style['eye'][1] * .62 + .13

        def marks(c):
            if old:
                old(c)
            c.oval((0, y), .026, .026, bindi)
        p.extra = marks
    return rig


def _hang(o, rig, bone='head'):
    """Fixes a thing to a bone where it is now."""
    bpy.context.view_layer.update()
    m = o.matrix_world.copy()
    o.parent, o.parent_type, o.parent_bone = rig, 'BONE', bone
    bpy.context.view_layer.update()
    o.matrix_world = m


def umbrella(colour='#2f3440', radius=.60, handle='#5a3a24', spots=None):
    """An open umbrella, upright, its grip at the origin: give it to someone with drawn.hold()."""
    root = cine.empty('umbrella')
    n, rows, v = 8, 9, []
    fine = n * 6
    top = .80
    for i in range(rows):
        t = i / (rows - 1)
        for j in range(fine + 1):
            a = j / fine * math.tau
            sag = .10 * t * t * abs(math.sin(a * n / 2)) ** .8
            r = radius * math.sin(t * 1.35) / math.sin(1.35) * (1 - sag * .9)
            v.append((r * math.cos(a), r * math.sin(a), top - .30 * radius / .6 * (1 - math.cos(t * 1.35)) / (1 - math.cos(1.35)) + sag * .20))
    top_ = _part('canopy', v, _sheet(rows, fine + 1), colour, 'cloth', dye=spots or _lift(colour, 1.18, .01))
    pan = [(int((j % fine) / 6) % 2) * 1.0 for i in range(rows) for j in range(fine + 1)]
    top_.data.attributes.new('below', 'FLOAT', 'POINT').data.foreach_set('value', np.array(pan, np.float32))
    stick = _rod('stick', [(0, 0, .06), (0, 0, .5), (0, 0, top + .06)], .008, '#3a2c28')
    grip = _rod('grip', [(0, 0, .10), (0, 0, -.06)] + [(.035 - .035 * math.cos(a), 0, -.06 - .035 * math.sin(a)) for a in np.linspace(.3, 3.0, 8)], .013, handle)
    ribs = [_rod('rib', [(0, 0, .52), (radius * .55 * math.cos(a), radius * .55 * math.sin(a), top - .10)], .0035, '#2a2422', 5) for a in np.linspace(0, math.tau, n, endpoint=False)]
    for o in [top_, stick, grip] + ribs:
        o.parent = root
        _own(o)
    return root


def lantern(colour='#ff9d3c', size=.105, frame='#4a2a1a', heart='#ffd68a'):
    """A paper lantern that hangs from its handle at the origin and shines by itself. heart: its colour round the flame."""
    root = cine.empty('lantern')
    rows, cols = 40, 48
    top, tall = -.15, size * 2.25
    t = np.linspace(0, 1, rows)
    r = size * np.sin(t * math.pi * .84 + .25) * (1 + .018 * np.cos(t * math.tau * 10))   # Ten hoops hold the paper.
    v = [(r[i] * math.cos(a), r[i] * math.sin(a), top - t[i] * tall) for i in range(rows) for a in np.linspace(0, math.tau, cols)]
    body = _part('lantern paper', v, _sheet(rows, cols), colour, 'thing', shade='#fff0e0', lines=.7, dye=heart)
    body.data.attributes.new('below', 'FLOAT', 'POINT').data.foreach_set('value', np.repeat(np.clip(1.15 - np.abs(t - .56) * 3.4, 0, 1), cols).astype(np.float32))
    lo = top - tall
    bits = [body, _rod('ring', [(0, 0, top + .004), (0, 0, top + .02)], size * .36, frame, 20), _rod('foot', [(0, 0, lo - .004), (0, 0, lo - .018)], size * .36, frame, 20), _rod('cord', [(0, 0, 0), (0, 0, top + .01)], .0028, frame, 6),
            _rod('tassel', [(0, 0, lo - .01), (.003, 0, lo - .05), (0, 0, lo - .13)], np.array([.003, .008, .011]), '#b03028', 8)]
    for o in bits:
        o.parent = root
        _own(o)
    _HALOS.append((body, Vector((0, 0, top - tall * .55)), size * 5.5, colour))
    return root


def hold(rig, thing_, hand='R', at=(-.20, -.30, .02), upright=True, elbow=(-.5, .6, -.6), place=None):
    """Someone holds a thing: its origin lies in their fist. at: where the hand is, in metres from the breast bone (to their left,
    behind them, up), so (-.2, -.3, 0) is before the right side of the chest. upright: it stays upright however the arm moves.
    place: instead of at, a fixed spot in the scene within reach, such as a lantern between two people. Call it after motion.act()."""
    import motion
    bones = rig.data.bones
    chest = bones['spine01']
    size = rig.matrix_world.to_scale().x
    goal, pole = cine.empty('hand goes to'), cine.empty('elbow goes to')
    for e, p in ((goal, at), (pole, elbow)):
        e.parent, e.parent_type, e.parent_bone = rig, 'BONE', 'spine01'
        bpy.context.view_layer.update()
        rest = rig.matrix_world @ chest.matrix_local @ Matrix.Translation((0, chest.length, 0))
        e.matrix_parent_inverse = Matrix()
        e.matrix_basis = rest.inverted() @ Matrix.Translation(rig.matrix_world @ chest.head_local + rig.matrix_world.to_3x3().normalized() @ Vector(p) * size)
    if place:
        goal.parent, goal.location = None, place
        goal.matrix_basis = Matrix.Translation(place)
    arm = rig.pose.bones[f'lowerarm02.{hand}']
    c = arm.constraints.new('IK')
    c.target, c.chain_count = goal, 4
    c.use_tail = True
    motion.hands(rig, {hand: 1.0, 'L' if hand == 'R' else 'R': .3})
    grip = cine.empty('grip')
    g = grip.constraints.new('COPY_LOCATION')
    g.target, g.subtarget, g.head_tail = rig, f'finger3-1.{hand}', .35
    if not upright:
        q = grip.constraints.new('COPY_ROTATION')
        q.target, q.subtarget = rig, f'wrist.{hand}'
    thing_.parent = grip
    thing_.location = (0, 0, 0)
    bpy.context.view_layer.update()
    return grip


# ---------------------------------------------------------------- pictures in the picture

def photo(path, loc, width=.9, turn=0.0, frame='#4a2c18', grey=.0):
    """A framed picture on a wall, from a picture file such as an earlier still. grey: how far its colours have faded."""
    a = paint.load(path)[..., :3]
    h, w = a.shape[:2]
    if grey:
        g = paint.grey(a)[..., None] * np.array([1.0, .93, .82])
        a = a * (1 - grey) + g * grey
    img = bpy.data.images.new('photo', w, h)
    img.pixels.foreach_set(np.dstack([a[::-1], np.ones((h, w))]).astype(np.float32).reshape(-1))
    img.update()
    img.pack()
    high = width * h / w
    root = cine.empty('photo', loc)
    root.rotation_euler = (0, 0, math.radians(turn))
    m, t, p, out = cine.material('photo')
    pic = t.add('ShaderNodeTexImage', {'Vector': t.add('ShaderNodeUVMap').outputs[0]}, image=img).outputs[0]
    pic = t.mix(1.0, pic, (.62, .60, .58, 1), 'MULTIPLY')   # As dull as a print behind glass, or a lamp bleaches it.
    t.l.new(pic, p.inputs['Base Color'])
    p.inputs['Roughness'].default_value = .5
    t.l.new(pic, p.inputs['Emission Color'])
    p.inputs['Emission Strength'].default_value = .06
    o = cine.mesh_object('picture', [(-width / 2, 0, -high / 2), (width / 2, 0, -high / 2), (width / 2, 0, high / 2), (-width / 2, 0, high / 2)], [(0, 1, 2, 3)], m, parent=root)
    uv = o.data.uv_layers.new(name='UVMap')
    for l, c in zip(uv.data, ((0, 0), (1, 0), (1, 1), (0, 1))):
        l.uv = c
    wood = cine.material('frame')
    wood[2].inputs['Base Color'].default_value, wood[2].inputs['Roughness'].default_value = rgb(frame), .45
    b = width * .07
    for s in (-1, 1):
        cine.box('frame', (width + 2 * b, .05, b), (0, -.01, s * (high / 2 + b / 2)), wood[0], bevel=.012, parent=root)
        cine.box('frame', (b, .05, high), (s * (width / 2 + b / 2), -.01, 0), wood[0], bevel=.012, parent=root)
        cine.box('frame', (width + b * .4, .058, b * .25), (0, -.012, s * (high / 2 + b * .15)), wood[0], bevel=.004, parent=root)
        cine.box('frame', (b * .25, .058, high), (s * (width / 2 + b * .15), -.012, 0), wood[0], bevel=.004, parent=root)
    return root


def thought(path, at=(.70, .27), size=.30, start=10, frames=9, tail=(.50, .45), colour='#fbeed2', end=None, centre=(.5, .5), zoom=1.0):
    """A thought in a cloud: a picture file, such as an earlier still, that opens beside someone's head. at: its middle and
    tail: where the thinker's head is, both as shares of the picture; size: its width; start: the frame it opens.
    centre, zoom: which part of the file is shown, such as a face."""
    _FX.append(dict(kind='thought', path=path, at=at, size=size, start=start, frames=frames, tail=tail, colour=colour, end=end, seed=len(_FX) + 3, count=0, front=1.0, centre=centre, zoom=zoom))


def _cloud(k, f, w, h):
    t = np.clip((f - k['start']) / k['frames'], 0, 1)
    if k['end']:
        t = min(t, np.clip((k['end'] - f) / 6, 0, 1))
    out = np.zeros((h, w, 4), np.float32)
    if t <= 0:
        return out
    c = paint.Canvas(w, h, w, (0, h))
    t_ = 1 + 2.0 * (t - 1) ** 3 + 1.0 * (t - 1) ** 2   # A little too large first, as things that pop open are.
    R = k['size'] / 2 * t_
    cx, cy = k['at'][0], (1 - k['at'][1]) * h / w
    n, r = 11, np.random.default_rng(k['seed'])
    bob = .0016 * math.sin(f * .16)
    ring = []
    size = r.uniform(.85, 1.15, n)
    for i in range(n):
        a0 = i / n * math.tau
        for u in np.linspace(0, 1, 10, endpoint=False):
            a = a0 + u * math.tau / n
            puff = .13 * size[i] * math.sin(u * math.pi) ** .7
            ring.append((cx + math.cos(a) * R * (.90 + puff), cy + bob + math.sin(a) * R * .74 * (.90 + puff)))
    ring = np.array(ring)
    c.fill(ring + (.004, -.006), '#1a0c06', .30)
    tx, ty = k['tail'][0], (1 - k['tail'][1]) * h / w
    d = np.array([tx - cx, ty - cy])
    edge = R * .95 / np.linalg.norm(d / np.array([1, .74]))
    for i, u in enumerate((.18, .48, .76)):
        if t > .25 * (3 - i) / 3:
            q = np.array([cx, cy + bob]) + d * (edge + (1 - edge) * u)
            c.oval(q, k['size'] * (.052 - .014 * i) * t, k['size'] * (.044 - .012 * i) * t, k['colour'])
            P = np.stack([q[0] + np.cos(np.linspace(0, 6.4, 30)) * k['size'] * (.052 - .014 * i) * t, q[1] + np.sin(np.linspace(0, 6.4, 30)) * k['size'] * (.044 - .012 * i) * t], 1)
            c.line(P, .0016, LINE, smooth_=False, alpha=.6)
    c.fill(ring, k['colour'])
    if 'image' not in k:
        k['image'] = paint.load(k['path'])[..., :3]
    inner = np.array([cx, cy + bob]) + (ring - (cx, cy + bob)) * .90
    mask = paint.blur(c.mask(inner), w * .004)
    pic = k['image']
    ph, pw = pic.shape[:2]
    x0, x1, y0, y1 = [int(v) for v in ((cx - R) * w, (cx + R) * w, h - (cy + R * .82) * w, h - (cy - R * .82) * w)]
    ww, hh = max(2, x1 - x0), max(2, y1 - y0)
    s = max(ww / pw, hh / ph) * k['zoom']
    p = paint.resize(pic, max(ww, round(pw * s)), max(hh, round(ph * s)))
    oy, ox = (int(np.clip(c_ * n_ - m_ / 2, 0, n_ - m_)) for c_, n_, m_ in ((k['centre'][1], p.shape[0], hh), (k['centre'][0], p.shape[1], ww)))
    p = p[oy:oy + hh, ox:ox + ww]
    a0, b0, a1, b1 = max(0, -y0), max(0, -x0), min(hh, h - y0), min(ww, w - x0)
    m = mask[y0 + a0:y0 + a1, x0 + b0:x0 + b1, None]
    q = c.a[y0 + a0:y0 + a1, x0 + b0:x0 + b1, :3]
    c.a[y0 + a0:y0 + a1, x0 + b0:x0 + b1, :3] = q * (1 - m) + p[a0:a1, b0:b1] * m
    c.line(np.vstack([ring, ring[:1]]), .0022, LINE, smooth_=False, alpha=.75, ends=(1, 1))
    c.a[..., 3] *= min(1, t * 2)
    return c.a


# ---------------------------------------------------------------- light and small things in the air

def light(at=(1.5, -1.5, 2.2), colour='#ffc27a', rim=.55, sun=False):
    """The one light all drawn people are shaded by. at: where the lamp, window or moon is; with sun=True only a direction, from the
    people towards it. rim: how brightly their edges shine on that side."""
    _LIGHT.update(at=tuple(at), colour=colour, rim=rim, sun=sun)


def _add(kind, **k):
    _FX.append(dict(kind=kind, seed=len(_FX) + 3, **k))


def petals(count=30, colours=('#c2213a', '#d9465c', '#a3152c'), size=.0085, wind=(.05, .09), front=.45, shape='petal'):
    """Petals or leaves (shape='leaf') that drift through the picture. size: share of its width; wind: how much of the picture they
    cross in a second, to the side and down; front: how many are nearer than the people, larger and softer."""
    _add('fall', count=count, colours=colours, size=size, wind=wind, front=front, shape=shape)


def embers(count=40, colour='#ffb648', size=.0022, rise=.05, front=.5):
    """Glowing specks that rise and swing: a lamp, a fire, or fireflies with rise=0."""
    _add('ember', count=count, colours=(colour,), size=size, wind=(.008, -rise), front=front, shape='dot')


def snow(count=90, colour='#fff4e6', size=.0035, fall=.10, front=.5):
    """Soft white dots: snow, or dust in a sunbeam with fall=.01."""
    _add('ember', count=count, colours=(colour,), size=size, wind=(.015, fall), front=front, shape='dot', calm=True)


def rain(count=170, colour='#cfd8e6', length=.055, slant=.10, strength=.42):
    """Pencil strokes of rain, new ones in every drawing."""
    _add('rain', count=count, colours=(colour,), size=length, wind=(slant, 1), front=1.0, shape='line', strength=strength)


def bokeh(count=26, colours=('#ffcf7a', '#ff9d4a', '#ffe2a8'), size=.020, area=(0, 0, 1, .75), strength=.55):
    """Far lamps out of focus, as round soft lights behind the people. area: left, top, right, bottom as shares of the picture."""
    _add('bokeh', count=count, colours=colours, size=size, wind=(0, 0), front=0.0, shape='dot', area=area, strength=strength)


def _petal(size, colour, a, flip, shape):
    """One petal on a small sheet, turned by a and seen at a slant."""
    n = max(6, int(size * 2.6))
    c = paint.Canvas(n, n, size, (n / 2, n / 2))
    if shape == 'leaf':
        P = [(-1, 0), (-.45, .34), (.25, .32), (1, 0), (.25, -.32), (-.45, -.34)]
    else:
        P = [(-1, 0), (-.55, .52), (.25, .62), (.92, .30), (.78, 0), (.92, -.26), (.25, -.55), (-.55, -.45)]
    ca, sa = math.cos(a), math.sin(a)
    turn = lambda q: [(x * ca - y * flip * sa, x * sa + y * flip * ca) for x, y in q]
    ring = paint.polyline(turn(P), 40, closed=True)
    c.fill(ring, colour)
    dark = _dark(paint.hexed(colour), .72)
    c.fill(np.vstack([paint.polyline(turn([(-1, 0), (0, .04), (.78, 0)]), 16), paint.polyline(turn([(.92, -.26), (.25, -.55), (-.55, -.45), (-1, 0)]), 20)]), dark, .55)
    c.line(turn([(-.95, 0), (0, .05), (.6, .02)]), .07, dark, count=12, alpha=.7)
    return c.a


def _air(k, t, w, h, front, drawing):
    """One kind of small things at time t as a see-through sheet, or as light to be added."""
    r = np.random.default_rng(k['seed'])
    n = k['count']
    sheet, add = np.zeros((h, w, 4), np.float32), np.zeros((h, w, 3), np.float32)
    near = r.random(n) < k['front']
    x0, y0, ph, sp, sz, spin = r.random(n), r.random(n), r.random(n) * math.tau, r.uniform(.7, 1.35, n), r.uniform(.6, 1.35, n), r.uniform(-1, 1, n)
    pick = r.integers(0, len(k['colours']), n)
    if k['kind'] == 'rain':
        if not front:
            return sheet, add
        r = np.random.default_rng(k['seed'] * 1000 + drawing)
        c = paint.Canvas(w, h, w, (0, h))
        for _ in range(n):
            x, y, s = r.random() * 1.1 - .05, r.random() * h / w * 1.1, r.uniform(.4, 1.2)
            L = k['size'] * s
            c.line([(x, y), (x - L * k['wind'][0], y - L)], .0011 * s, k['colours'][0], ends=(.1, .6), alpha=k['strength'] * r.uniform(.4, 1), count=2, smooth_=False)
        for _ in range(n // 6):   # Where drops land.
            x, y = r.random(), r.random() * .10 * h / w
            c.oval((x, y), .006 * r.uniform(.5, 1.2), .0012, k['colours'][0], .35)
        return c.a, add
    for i in np.flatnonzero(near == front) if k['kind'] != 'bokeh' else (range(n) if not front else ()):
        if k['kind'] == 'bokeh':
            l, u, rr, b = k['area']
            x, y = l + (rr - l) * x0[i], u + (b - u) * y0[i]
            s = k['size'] * sz[i] * w
            glow_ = k['strength'] * (.75 + .25 * math.sin(ph[i] + t * 1.3 * sp[i]))
            _spot(add, x * w, y * h, s, paint.hexed(k['colours'][pick[i]]) * glow_, .35)
            continue
        wx, wy = k['wind']
        far = 1.55 if near[i] else 1.0
        x = (x0[i] + wx * t * sp[i] * far + .022 * math.sin(t * 1.4 * sp[i] + ph[i])) % 1.12 - .06
        y = (y0[i] + wy * t * sp[i] * far + .012 * math.sin(t * 1.9 * sp[i] + ph[i] * 2)) % 1.12 - .06
        s = k['size'] * sz[i] * w * (1.7 if near[i] and k['kind'] == 'fall' else 1.0)
        if k['kind'] == 'ember':
            pulse = 1.0 if k.get('calm') else .55 + .45 * math.sin(t * 3.1 * sp[i] + ph[i])
            _spot(add, x * w, y * h, max(1.2, s), paint.hexed(k['colours'][0]) * pulse, .6)
            if not k.get('calm'):
                _spot(add, x * w, y * h, s * 5, paint.hexed(k['colours'][0]) * pulse * .22, 1.0)
            continue
        a = ph[i] + t * spin[i] * 1.8
        flip = .35 + .65 * abs(math.sin(t * 1.5 * sp[i] + ph[i]))
        p = _petal(s, k['colours'][pick[i]], a, flip, k['shape'])
        if near[i]:
            p = paint.blur(np.dstack([p[..., :3] * p[..., 3:], p[..., 3:]]), s * .10)
            p[..., :3] /= np.maximum(p[..., 3:], 1e-4)
        _lay(sheet, p, x * w, y * h)
    return sheet, add


def _spot(a, x, y, s, colour, soft):
    h, w = a.shape[:2]
    x0, x1, y0, y1 = max(0, int(x - s - 2)), min(w, int(x + s + 3)), max(0, int(y - s - 2)), min(h, int(y + s + 3))
    if x1 <= x0 or y1 <= y0:
        return
    Y, X = np.mgrid[y0:y1, x0:x1].astype(np.float32)
    d = np.sqrt((X + .5 - x) ** 2 + (Y + .5 - y) ** 2) / s
    a[y0:y1, x0:x1] += paint.smooth(1 - d, 0, soft)[..., None] * colour


def _lay(sheet, p, x, y):
    h, w = sheet.shape[:2]
    n, m = p.shape[:2]
    j, i = int(x - m / 2), int(y - n / 2)
    a0, b0, a1, b1 = max(0, -i), max(0, -j), min(n, h - i), min(m, w - j)
    if a1 <= a0 or b1 <= b0:
        return
    q, part = p[a0:a1, b0:b1], sheet[i + a0:i + a1, j + b0:j + b1]
    al = q[..., 3:] + part[..., 3:] * (1 - q[..., 3:])
    part[..., :3] = (q[..., :3] * q[..., 3:] + part[..., :3] * part[..., 3:] * (1 - q[..., 3:])) / np.maximum(al, 1e-5)
    part[..., 3:] = al


# ---------------------------------------------------------------- ink

def _step(a):
    """How much each pixel differs from its right and lower neighbour."""
    a = a if a.ndim == 3 else a[..., None]
    d = np.zeros(a.shape[:2], np.float32)
    x, y = np.abs(np.diff(a, axis=1)).max(2), np.abs(np.diff(a, axis=0)).max(2)
    d[:, :-1] = x
    d[:-1] = np.maximum(d[:-1], y)
    return d


def _bend(z):
    """Where depth breaks off or folds, as a share of the distance."""
    d = np.zeros_like(z)
    d[:, 1:-1] = np.abs(z[:, 2:] + z[:, :-2] - 2 * z[:, 1:-1])
    d[1:-1] = np.maximum(d[1:-1], np.abs(z[2:] + z[:-2] - 2 * z[1:-1]))
    return d / np.maximum(z, .01)


def _inked(P, line, drawing, sun, look, size):
    """The people of one drawing: flat colours, lines, the shadow of hair and chin, and a shining edge. sun: which way the light is
    on the screen, and how far off, in heads. size: pixels in half a head."""
    A = P['Combined'][..., 3]
    H, W = A.shape
    u = W / 1920
    rgb_ = paint.screen(P['Combined'][..., :3] / np.maximum(A, 1e-3)[..., None])
    z = np.minimum(P['Depth'][..., 0], 200.0)
    n = P['Normal']
    M, I = P['mask'], P['ident']
    face, hair, rest = M[..., 0], M[..., 1], M[..., 2]
    # Shadows people draw without thinking: under the hair, and under the chin.
    k = size * .085
    under = paint.blur(np.clip(paint.shifted(hair, -sun[0] * k * .6, k * .9), 0, 1), u * .8) * face * (1 - hair)
    head = np.clip(face + hair, 0, 1)
    chin = paint.blur(np.clip(paint.shifted(face, -sun[0] * size * .20, size * .30), 0, 1), u * 1.2) * rest * (1 - head) * (z > 0)
    rgb_ *= 1 - under[..., None] * (1 - paint.hexed('#d79c8a')) * .85
    rgb_ *= 1 - chin[..., None] * (1 - paint.hexed('#b98078')) * .75
    # Lines.
    g = I[..., 1] / np.maximum(A, .5)
    outer = paint.smooth(_step(A), .15, .6)
    parts = paint.smooth(_step(I[..., 0]), .012, .05) + paint.smooth(_step(np.stack([face, hair], 2)), .3, .9)
    folds = paint.smooth(_bend(z), .004, .016) * (1 - hair * .75)
    crease = np.zeros_like(A)
    q = max(1, int(round(u)))
    for dx, dy in ((q, 0), (0, q)):
        d = (n * np.roll(n, (dy, dx), (0, 1))).sum(2)
        crease = np.maximum(crease, paint.smooth(1 - d, .16, .55))
    crease *= rest * (A > .9)
    locks = paint.smooth(_step(I[..., 2]), .08, .30) * hair * .80
    E = np.maximum.reduce([outer, np.clip(parts, 0, 1) * .95, np.clip(folds, 0, 1) * .8, crease * .60, locks]) * np.clip(g * 1.3, 0, 1)
    E = np.maximum(E, outer * .9)
    r = np.random.default_rng(drawing)
    press = paint.noise(W, H, 34 * u, int(r.integers(1 << 30)), 2)   # The hand presses more here and less there.
    L = paint.blur(E, u * .62 * line)
    L = paint.smooth(L * (1.55 + .9 * (press - .5)), .16, .62) * np.clip(A * 1.2, 0, 1)
    ink = rgb_ * .34 * (1 - .42) + paint.hexed(LINE) * .42 * (.6 + .4 * rgb_.mean(2, keepdims=True) * 1.4)
    rgb_ = rgb_ * (1 - L[..., None] * .92) + ink * L[..., None] * .92
    # Light from the lamp: warm near it, and on every edge that looks towards it.
    c = paint.hexed(_LIGHT.get('colour', '#ffc27a'))
    rim = _LIGHT.get('rim', .55)
    if rim:
        w = 4.2 * u + size * .018
        there = paint.shifted(A, -sun[0] * w, -sun[1] * w)
        zt = paint.shifted(z, -sun[0] * w, -sun[1] * w)
        edge = np.clip(1 - there + paint.smooth(zt - z, .10, .30) * (zt > 0), 0, 1)
        edge = paint.blur(edge * A, u * 1.1) * A * (1 - L * .7)
        edge *= (1 + .9 * hair)
        rgb_ = 1 - (1 - np.clip(rgb_, 0, 1)) * (1 - np.clip(edge[..., None] * c * rim, 0, 1))
        wide = paint.blur(np.clip(1 - paint.shifted(A, -sun[0] * w * 5, -sun[1] * w * 5), 0, 1), w * 1.6)[..., None] * A[..., None]
        rgb_ = 1 - (1 - np.clip(rgb_, 0, 1)) * (1 - wide * c * rim * .26)
    return np.dstack([np.clip(rgb_, 0, 1), A])


# ---------------------------------------------------------------- the finished picture

LOOKS = {
    # shadows and lights are pulled towards two colours, by `pull`; then paper, grain, glow and dark corners
    'lamplight': dict(dark='#38160a', lit='#ffb660', pull=.40, sat=1.16, paper=.9, glow=.46, corner=.46, gain=1.06, people='#e8a066', warm=.72),
    'golden hour': dict(dark='#5a2612', lit='#ffbb62', pull=.46, sat=1.18, paper=.9, glow=.60, corner=.38, gain=1.12, people='#ffd49a', warm=.50),
    'garden': dict(dark='#2c2c14', lit='#fff0b8', pull=.20, sat=1.05, paper=.8, glow=.35, corner=.28, gain=1.04, people='#fff0cc', warm=.12),
    'moonlit': dict(dark='#0c1430', lit='#c9d4f0', pull=.28, sat=.98, paper=.7, glow=.55, corner=.48, gain=1.0, people='#b9c4e6', warm=.30),
    'rain': dict(dark='#1c1e26', lit='#c8c4b8', pull=.34, sat=.72, paper=.9, glow=.25, corner=.44, gain=.96, people='#c6c6cc', warm=.26),
    'daylight': dict(dark='#3a3040', lit='#fff6e0', pull=.14, sat=1.08, paper=.6, glow=.22, corner=.18, gain=1.06, people='#fff8ea', warm=.05),
    'old paper': dict(dark='#3a2414', lit='#f4deb0', pull=.55, sat=.55, paper=1.4, glow=.25, corner=.50, gain=1.0, people='#f0d8ac', warm=.30),
}


def finish(look='lamplight', push=1.0, pan=(0, 0), hold=2, plate=None, brush=1.0, paint_='gouache', line=1.0, flicker=0.0, mood=None, near=1.35, fog=0.0, **change):
    """The last line of a drawn shot: `return drawn.finish(...)`. look: drawn.LOOKS, and any of its values as a change.
    push, pan: the camera on the drawing table: how far it moves in, and how far it slides (shares of the picture), over the shot;
    the painting behind follows more slowly than the people. hold: how many frames a drawing stands (2 as in most drawn films, 3 for
    calm, 1 for speed). plate: how often the place is painted anew; by itself once, or with every drawing when the 3D camera moves.
    paint_: 'gouache', 'strokes' for thick brushes, or None. line: weight of the ink. flicker: of a flame, 0 to 1. fog: mist before
    the place, 0 to 1. mood: exposure of the place."""
    if look not in LOOKS:
        raise ValueError(f'no look "{look}"; there are: {", ".join(LOOKS)}')
    out = dict(drawn=dict(look={**LOOKS[look], **change}, push=push, pan=pan, hold=max(1, int(hold)), plate=plate, brush=brush, paint=paint_, line=line, flicker=flicker, near=near, fog=fog))
    if mood is not None:
        out['mood'] = mood
    return out


def painted(a, how, brush=1.0, seed=1, P=None, line=1.0):
    """A photographed or rendered place as a painting. P: its depth and normals, if faint pencil lines shall stay under the paint."""
    W = a.shape[1]
    u = W / 1920
    a = np.asarray(a[..., :3], np.float32)
    if how == 'strokes':
        out = paint.strokes(a, tuple(max(5, s * u * brush) for s in (64, 32, 15)), seed, relief=.13)
    elif how == 'gouache':
        out = paint.gouache(a, max(2.2, 6.0 * u * brush))
        broad = paint.strokes(out, (max(8, 34 * u * brush), max(5, 15 * u * brush), max(4, 8 * u * brush)), seed, dry=.9, relief=.03, colour=.03, detail=.05)
        out = out * .66 + broad * .34
    else:
        return a
    # Paint is never as dark, nor as even, as a photograph.
    g = paint.grey(out)[..., None]
    out = np.clip(g + (out - g) * 1.16, 0, 1)
    if P is not None and 'Depth' in P:
        z = np.minimum(P['Depth'][..., 0], 400)
        n = P['Normal']
        E = paint.smooth(_bend(z), .012, .05) * .8
        for dx, dy in ((1, 0), (0, 1)):
            E = np.maximum(E, paint.smooth(1 - (n * np.roll(n, (dy, dx), (0, 1))).sum(2), .35, .9) * .55)
        E *= np.interp(z, (1, 9, 40), (1, .8, .15))
        press = paint.noise(W, a.shape[0], 40 * u, seed + 9, 2)
        L = paint.smooth(paint.blur(E.astype(np.float32), u * .9 * line) * (1.2 + press), .25, .9)[..., None] * .62
        out = out * (1 - L) + (out * .38 + paint.hexed(LINE) * .10) * L
    return np.clip(out, 0, 1)


def graded(a, look, seed=1, frame=1, still=None):
    """Pulls a picture into a look: its colours, paper, glow, corners and grain."""
    h, w = a.shape[:2]
    a = np.clip(a * look['gain'], 0, 1)
    a = paint.glow(a, .62, .022, look['glow'], None)
    l = paint.grey(a)[..., None]
    pull = paint.hexed(look['dark']) * (1 - l) + paint.hexed(look['lit']) * l
    a = a * (1 - look['pull']) + pull * look['pull']
    l = paint.grey(a)[..., None]
    a = l + (a - l) * look['sat']
    y, x = np.mgrid[0:h, 0:w].astype(np.float32)
    d = np.sqrt(((x / w - .5) * 1.05) ** 2 + ((y / h - .5) * .95) ** 2)
    a = a * (1 - look['corner'] * paint.smooth(d, .28, .78) ** 1.3)[..., None]
    if still is not None:
        a = a * still
    r = np.random.default_rng(frame + 77)
    g = r.normal(0, 1, (h // 2 + 1, w // 2 + 1, 1)).astype(np.float32)
    a = a + np.repeat(np.repeat(g, 2, 0), 2, 1)[:h, :w] * (.008 if w > 1400 else .005)
    return np.clip(a, 0, 1)


def _exr(path, frame):
    s = bpy.context.scene
    s.frame_set(frame)
    v = bpy.context.view_layer
    v.use_pass_z = v.use_pass_normal = True
    i = s.render.image_settings
    if hasattr(i, 'media_type'):   # From Blender 5.
        i.media_type = 'MULTI_LAYER_IMAGE'
    i.file_format = 'OPEN_EXR_MULTILAYER'
    i.color_depth, i.exr_codec = '32', 'ZIP'
    s.render.filepath = path
    bpy.ops.render.render(write_still=True)
    if hasattr(i, 'media_type'):
        i.media_type = 'IMAGE'
    i.file_format, i.color_depth = 'PNG', '8'
    if not os.path.exists(path):
        raise RuntimeError('Blender made no picture; often the graphics card is full: use fewer or lighter things')
    P = paint.passes(path)
    os.remove(path)
    return P


class Table:
    """The drawing table: paints the place, draws the people, and lays one over the other for every frame."""

    def __init__(self, opts, percent, samples, exposure, folder, frames):
        s = bpy.context.scene
        self.o, self.percent, self.samples, self.exposure, self.folder, self.frames = opts, percent, samples, exposure, folder, frames
        self.w, self.h = round(s.render.resolution_x * percent / 100), round(s.render.resolution_y * percent / 100)
        self.fps = s.render.fps
        self.ours = [o for p in _PEOPLE for o in p.things] + _FRONT
        names = {o.name for o in self.ours}
        self.place = [o for o in s.objects if o.type not in ('EMPTY', 'CAMERA', 'ARMATURE') and o.name not in names and not o.hide_render]
        for o in self.ours:   # The painting does not show them, but they stand in its light.
            o.visible_camera = o.visible_diffuse = o.visible_glossy = o.visible_transmission = False
        cam = s.camera
        aim = bpy.data.objects.get(cam.get('aim', ''))
        moving = bool(cine.curves(cam) or cine.curves(cam.data) or (aim and cine.curves(aim)))
        self.every = opts['plate'] or (opts['hold'] if moving else 0)
        self.sheet = paint.paper(self.w, self.h, 5, opts['look']['paper'])
        self.back, self.back_at, self.over, self.over_at, self.z = None, None, None, None, None
        self.feet = []
        if hasattr(s.render, 'use_motion_blur'):
            s.render.use_motion_blur = False

    def paint_place(self, f):
        s, o = bpy.context.scene, self.o
        for x in self.ours:
            x.visible_camera = False
        for x in self.place:
            x.hide_render = False
        cine.render_settings(self.samples, self.percent)
        s.view_settings.exposure = self.exposure
        s.render.film_transparent = s.render.use_compositing = False   # With a compositor Blender writes no passes; paint.glow() shines instead.
        cam = s.camera
        dof = cam.data.dof.use_dof
        P = _exr(os.path.join(self.folder, f'plate-{os.getpid()}.exr'), f)
        png = os.path.join(self.folder, f'plate-{os.getpid()}.png')
        bpy.data.images['Render Result'].save_render(png)
        a = paint.load(png)[..., :3]
        os.remove(png)
        cam.data.dof.use_dof = dof
        a = painted(a, o['paint'], o['brush'], 3, P, o['line'])
        if o['fog']:
            z = np.minimum(P['Depth'][..., 0], 80)[..., None]
            k = np.clip(1 - np.exp(-z / 14), 0, 1) * o['fog']
            a = a * (1 - k) + paint.hexed(o['look']['lit']) * .9 * k
        self.back, self.z = a, np.minimum(P['Depth'][..., 0], 1000)

    def draw_people(self, f):
        s, o = bpy.context.scene, self.o
        s.frame_set(f)
        cam = s.camera
        if _LIGHT.get('sun'):
            L = tuple(_LIGHT['at'])
        else:
            L = Vector(_LIGHT.get('at', (1.5, -1.5, 2.2)))
        for p in _PEOPLE:
            p.update(cam, L)
        for x in _FRONT:
            for m in x.data.materials:
                n = m and m.node_tree.nodes.get('light')
                if n:
                    d = (L - x.matrix_world.translation if isinstance(L, Vector) else Vector(L)).normalized()
                    for i in range(3):
                        n.inputs[i].default_value = d[i]
        for x in self.ours:
            x.visible_camera = True
        for x in self.place:
            x.hide_render = True
        fine = 2
        cine.use_gpu()
        c = s.cycles
        c.samples, c.use_adaptive_sampling, c.use_denoising = 6, False, False
        s.render.film_transparent, s.render.use_compositing = True, False
        s.render.resolution_percentage = self.percent * fine
        cam.data.dof.use_dof, dof = False, cam.data.dof.use_dof
        P = _exr(os.path.join(self.folder, f'people-{os.getpid()}.exr'), f)
        cam.data.dof.use_dof = dof
        s.render.resolution_percentage = self.percent
        from bpy_extras.object_utils import world_to_camera_view as seen
        size, sun = self.w * fine * .1, np.array([.6, -.8])
        if _PEOPLE:
            p = min(_PEOPLE, key=lambda p: (p.head.matrix_world.translation - cam.matrix_world.translation).length)
            m = p.head.matrix_world.translation
            up = cam.matrix_world.to_3x3() @ Vector((0, 1, 0))
            a, b = seen(s, cam, m), seen(s, cam, m + up * p.head['H'])
            size = abs(b.y - a.y) * self.h * fine
            to = m + (Vector(L).normalized() * .5 if not isinstance(L, Vector) else (L - m).normalized() * .5)
            q = seen(s, cam, to)
            d = np.array([(q.x - a.x) * self.w, -(q.y - a.y) * self.h])
            sun = d / max(np.linalg.norm(d), 1e-6)
        ink = _inked(P, o['line'], f, sun, o['look'], size)
        # Things of the place that stand before the people cover them.
        z = np.minimum(P['Depth'][..., 0], 1000)
        if self.z is not None:
            zb = np.repeat(np.repeat(self.z, fine, 0), fine, 1)[:z.shape[0], :z.shape[1]]
            ink[..., 3] *= paint.blur((z <= zb + .02).astype(np.float32), .8)
        k = o['look']['warm']
        ink[..., :3] *= (1 - k) + k * paint.hexed(o['look']['people'])
        pre = np.dstack([ink[..., :3] * ink[..., 3:], ink[..., 3:]])
        pre = paint.resize(pre, self.w, self.h)
        for o_, mid, wide, colour in _HALOS:   # What shines by itself lights the air round it.
            m = o_.matrix_world @ mid
            c, e = seen(s, cam, m), seen(s, cam, m + cam.matrix_world.to_3x3() @ Vector((wide, 0, 0)))
            r = abs(e.x - c.x) * self.w
            if c.z > 0 and r > 2:
                Y, X = np.mgrid[0:self.h, 0:self.w].astype(np.float32)
                q = np.sqrt((X - c.x * self.w) ** 2 + (Y - (1 - c.y) * self.h) ** 2) / r
                pre[..., :3] += (np.exp(-q * 3.2) * .55 + np.exp(-(q * 1.4) ** 2) * .16)[..., None] * paint.hexed(colour) * (1 - pre[..., :3])
        self.over = pre
        # Where they stand, the ground is darker.
        self.feet = []
        for p in _PEOPLE:
            for q in 'LR':
                b = p.rig.pose.bones.get(f'toe3-1.{q}')
                if b:
                    m = p.rig.matrix_world @ b.head
                    ground = Vector((m.x, m.y, p.rig.parent.location.z if p.rig.parent else 0))
                    c, e = seen(s, cam, ground), seen(s, cam, ground + cam.matrix_world.to_3x3() @ Vector((.24 * p.rig.matrix_world.to_scale().x, 0, 0)))
                    if c.z > 0 and -.2 < c.y < 1.2:
                        self.feet.append((c.x * self.w, (1 - c.y) * self.h, abs(e.x - c.x) * self.w, max(0.0, 1 - max(0.0, m.z - ground.z - .06) * 5)))

    def frame(self, f, path):
        o = self.o
        d = (f - 1) // o['hold'] * o['hold'] + 1
        plate = (d - 1) // self.every * self.every + 1 if self.every else 1
        if self.back is None or (self.every and plate != self.back_at):
            self.paint_place(plate if self.every else max(1, self.frames // 2))
            self.back_at = plate
        if self.ours and self.over_at != d:
            self.draw_people(d)
            self.over_at = d
        x = (f - 1) / max(1, self.frames - 1)
        x = x * x * (3 - 2 * x) * .5 + x * .5   # Hands on a table start and stop softly.
        z1, (px, py) = o['push'], o['pan']
        at = lambda k: dict(zoom=(1 + (z1 - 1) * k * x if z1 >= 1 else 1 + (1 / z1 - 1) * k * (1 - x)) * (1 + 2.2 * max(abs(px), abs(py)) * k), x=px * k * (x - .5), y=py * k * (x - .5))
        still = z1 == 1 and not px and not py
        a = self.back
        if self.feet:
            dark = np.zeros((self.h, self.w), np.float32)
            for x_, y_, r, k in self.feet:
                x0, x1, y0, y1 = int(max(0, x_ - 2 * r)), int(min(self.w, x_ + 2 * r)), int(max(0, y_ - r)), int(min(self.h, y_ + r))
                if x1 > x0 and y1 > y0 and r > 2:
                    Y, X = np.mgrid[y0:y1, x0:x1].astype(np.float32)
                    dark[y0:y1, x0:x1] = np.maximum(dark[y0:y1, x0:x1], k * paint.smooth(1 - np.sqrt(((X - x_) / (1.7 * r)) ** 2 + ((Y - y_) / (.42 * r)) ** 2), 0, .8))
            a = a * (1 - dark[..., None] * .55)
        a = a if still else paint.framed(a, **at(.72))
        t = (f - 1) / self.fps
        air = [_air(k, t if k['kind'] in ('ember', 'bokeh') else (d - 1) / self.fps, self.w, self.h, False, d) for k in _FX if k['kind'] != 'thought']
        for sheet, add in air:
            if sheet.any():
                a = paint.over(a, sheet)
            a = 1 - (1 - np.clip(a, 0, 1)) * (1 - np.clip(add, 0, 1))
        if self.over is not None:
            q = self.over if still else paint.framed(self.over, **at(1.0))
            a = a * (1 - q[..., 3:]) + q[..., :3]
        for k in _FX:
            if k['kind'] == 'thought':
                a = paint.over(a, _cloud(k, f, self.w, self.h))
                continue
            sheet, add = _air(k, t if k['kind'] == 'ember' else (d - 1) / self.fps, self.w, self.h, True, d)
            if sheet.any():
                a = paint.over(a, sheet)
            a = 1 - (1 - np.clip(a, 0, 1)) * (1 - np.clip(add, 0, 1))
        look = dict(o['look'])
        if o['flicker']:
            r = math.sin(t * 9.1) * .5 + math.sin(t * 14.3 + 1) * .3 + math.sin(t * 5.3 + 2) * .4
            look['gain'] *= 1 + .035 * o['flicker'] * r
            look['glow'] *= 1 + .25 * o['flicker'] * r
        a = graded(a, look, frame=f, still=self.sheet)
        paint.save(a, path)
        return path
