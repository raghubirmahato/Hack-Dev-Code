"""Scenes that are known to work: print one with kit.py example NAME, and change it into yours."""
import math, random
import bpy, cine, world, library, people
from mathutils import Vector
SIZE, FPS = (1920, 1080), 24

def forest(frames, near=22, centre=(0, 4)):
    """The old forest itself, for several shots. Returns (at, way)."""
    # needs: forest_leaves_02 mossy_forest fir_tree_01 fir_sapling_medium tree_small_02 fern_02 grass_medium_01 periwinkle_plant
    # nettle_plant dry_branches_medium_01 moss_01 rock_moss_set_01 rock_moss_set_02 tree_stump_01 dead_tree_trunk people
    land, at = world.terrain('hills', 160, 4, flat=6, seed=3); land.hide_render = True
    way = lambda y: math.sin(y * .16) * 1.5
    off = lambda x, y: abs(x - way(y))
    library.ground('forest_leaves_02', 160, .05, 1.6, at, near=near, centre=centre)
    library.sky('mossy_forest', .75, turn=140)
    cine.area('sunrise', (13, 46, 15), (0, 6, 0), 1.0, 90000, '#ffbe78'); cine.area('sky', (-9, -6, 13), (0, 6, 0), 9, 900, '#a8c4e8')
    r = random.Random(11)
    def put(name, asset, pts, lo, hi, sink=0.0, lean=.05, **kw):
        if library.has(asset): cine.scatter(name, library.pieces(asset, **kw), [((x, y, z - sink), (r.gauss(0, lean), r.gauss(0, lean), r.uniform(0, 6.283)), r.uniform(lo, hi)) for x, y, z in pts])
    firs = world.spots(120, (-40, 7, 40, 92), at, lambda x, y: off(x, y) > 2.7, 3.2, 5); close = [q for q in firs if q[1] < 26]
    put('old firs', 'fir_tree_01', close, .85, 1.25, .1, only='_b_'); put('far firs', 'fir_tree_01', [q for q in firs if q not in close], .85, 1.25, .1, far=True)
    young = world.spots(46, (-26, 5, 26, 60), at, lambda x, y: off(x, y) > 3.4, 2.4, 6)
    put('young firs', 'fir_sapling_medium', [q for q in young if q[1] < 24], .45, 1.05, .05); put('far young firs', 'fir_sapling_medium', [q for q in young if q[1] >= 24], .45, 1.05, .05, far=True)
    put('undergrowth', 'tree_small_02', world.spots(14, (-20, 9, 20, 44), at, lambda x, y: off(x, y) > 3.4, 4, 8), .6, 1.1, .05, least=1.5)
    edge = lambda a, b: lambda x, y: off(x, y) > a + r.random() ** 1.5 * b
    put('ferns', 'fern_02', world.spots(3600, (-16, -3, 16, 30), at, edge(1.25, 2.0), 0, 6), .7, 1.9); put('far ferns', 'fern_02', world.spots(9000, (-46, 26, 46, 90), at, edge(1.3, 1.0), 0, 61), 1.2, 2.8, far=True)
    put('grass', 'grass_medium_01', world.spots(12000, (-10, -4, 10, 18), at, edge(.75, 1.3), 0, 7), .6, 1.5, least=.1)
    put('low plants', 'periwinkle_plant', world.spots(900, (-9, -3, 9, 14), at, edge(.95, 1.6), 0, 9), .8, 1.6)
    put('nettles', 'nettle_plant', world.spots(700, (-10, -3, 10, 18), at, edge(1.1, 1.6), 0, 19), .8, 1.7, least=.1)
    put('twigs', 'dry_branches_medium_01', world.spots(420, (-9, -3, 9, 18), at, None, 0, 23), .25, .9, .02, .1)
    put('moss', 'moss_01', world.spots(9000, (-5, -2, 5, 9), at, edge(.6, .9), 0, 29), 1.0, 2.4)
    put('stones', 'rock_moss_set_01', world.spots(34, (-13, -1, 13, 26), at, lambda x, y: off(x, y) > 1.6 and not (-4 < x < 0 and y < 5), 1.6, 10), .18, .7, .10)
    put('pebbles', 'rock_moss_set_02', world.spots(420, (-6, -3, 6, 14), at, None, 0, 33), .015, .06, .005)
    put('stumps', 'tree_stump_01', [(2.5, 4.4, at(2.5, 4.4)), (-3.4, 9.5, at(-3.4, 9.5))], .8, 1.1, .04)
    put('fallen', 'dead_tree_trunk', [(-2.6, 5.6, at(-2.6, 5.6)), (4.2, 11, at(4.2, 11))], 1.1, 1.5, .05)
    # Leaves in the air, lit from behind.
    leaf = cine.petal_pieces(world.leaf_material('falling leaf', '#b8741e', '#d8a83a'), .035)
    cine.particles('falling leaves', leaf, [((r.uniform(-5, 5), r.uniform(0, 14), r.uniform(1, 6)), (r.uniform(-.3, .3), r.uniform(-.2, .2), -.35), r.uniform(-90, frames), r.uniform(70, 160), r.uniform(.6, 1.3)) for _ in range(90)], gravity=-.12, drag=1.2, turbulence=.8, fade=False)
    cine.haze((120, 120, 30), (0, 48, 13), .0065, '#ffdcb0', .75)
    return at, way


def walk(frames=96, mood=-.15):
    """A woman walks an old forest path into the sunrise."""
    at, way = forest(frames)
    p = people.person('female', top='#a8402a', bottom='#2c3648', hair='#3a2012', hair_length=.27, shoes='#3a2618', loc=(way(3), 3, at(way(3), 3)), detail=3)
    world.act(p, 'walk', path=[(way(y), y, at(way(y), y)) for y in [2.6 + k * .7 for k in range(16)]])
    cine.area('rim', (3.4, 9.5, 4.2), (0, 4, 1.3), .8, 260, '#ffc890')
    a, b = (way(-1) + .95, -.9, at(1, -.9) + 1.25), (way(3) + .75, 3.0, at(1, 3) + 1.35)
    cam = cine.camera(a, (way(9) - .35, 9, at(0, 9) + 1.35), 45, 2.8); cine.move(cam, {1: a, frames: b}, 'LINEAR'); cine.follow(cam, p)
    return dict(bloom=.3)


def ferns(frames=54, mood=-.25):
    """Close to the ground: ferns against the light, the path soft behind."""
    at, way = forest(frames, 9, (.2, 2.4))
    a, b = (way(1) - .75, 1.0, at(-.7, 1) + .42), (way(1) - .55, 1.7, at(-.5, 1.7) + .50)
    cam = cine.camera(a, (way(3) - 2.1, 3.6, at(-2, 3.6) + .55), 40, 4.0, focus=(way(3) - 1.75, 2.9, at(-1.7, 2.9) + .35)); cine.move(cam, {1: a, frames: b}, 'LINEAR')
    return dict(bloom=.35, motion_blur=False)


def dawn(frames=66, mood=-.2):
    """The whole forest wakes: a slow rise over the path."""
    at, way = forest(frames, 22, (0, 4))
    a, b = (way(-2) - .4, -3.0, at(0, -3) + 1.1), (way(-1) - .2, -1.0, at(0, -1) + 2.6)
    cam = cine.camera(a, (way(14), 14, at(0, 14) + 4.2), 26, 5.6, focus=(way(9), 9, at(0, 9) + 1.5)); cine.move(cam, {1: a, frames: b})
    return dict(bloom=.35, motion_blur=False)


def living(frames=72, mood=.35):
    """A living room with afternoon sun through the window."""
    # needs: kloofendal_48d_partly_cloudy_puresky wood_floor plastered_wall sofa_02 mid_century_lounge_chair modern_coffee_table_01
    library.sky('kloofendal_48d_partly_cloudy_puresky', 1.0, turn=-128)
    rm = world.room((6.4, 5.4, 2.9), window=(3.0, 1.9), sun=70)
    for o in rm.children_recursive:
        if o.name.startswith('floor'): library.dress(o, 'wood_floor', 2.2)
        elif 'wall' in o.name: library.dress(o, 'plastered_wall', 2.6, tint='#fff4e4')
    world.sun(5.5, 32, -68, '#ffe9ce')
    library.model('sofa_02', (.75, 1.95, 0), turn=0)
    library.model('mid_century_lounge_chair', (-1.65, 1.2, 0), turn=48); library.model('modern_coffee_table_01', (.45, .55, .012), turn=4)
    world.furnish('rug', (.2, .75, 0), 3, '#b9a78c'); world.furnish('cup', (.25, .5, .42), 30); world.furnish('books', (.8, .62, .42), 12); world.furnish('lamp', (2.25, 2.2, 0)); world.furnish('shelf', (-2.35, 2.48, 0)); world.furnish('plant', (2.75, .9, 0), 0, '#a8927c')
    for x in (.35, 1.2): world.furnish('frame', (x, 2.66, 1.75))
    for y in (-1.85, 1.15): world.furnish('curtain', (-3.05, y, .15), colour='#efe6d6')
    cam = cine.camera((1.9, -3.4, 1.35), (-.15, 1.4, .85), 27, 5.6, focus=(.4, .8, .6)); cine.move(cam, {1: (2.1, -3.5, 1.35), frames: (1.5, -3.0, 1.3)})
    return dict(bloom=.25)

def night(frames=72, mood=-.8):
    """A wet shopping street at night, with rain."""
    # needs: asphalt_02 red_brick_03 plastered_wall street_lamp_01 people; what is missing is replaced by built-in materials
    world.sky(20.6, clouds=.6, stars=.2, strength=.6); world.street(lit=.45, wet=.75, signs=('RAMEN', 'HOTEL', 'BOOKS', 'CAFE'))
    for k, (x, y) in enumerate(((2.9, 6), (-2.9, 13), (2.9, 24))):
        c = world.car(('#7a1212', '#d8d8dc', '#1a2a44')[k], lights=k == 1, seed=k); c.location = (x, y, 0); c.rotation_euler = (0, 0, 0 if x > 0 else math.pi)
    p = people.person('male', top='#23272e', bottom='#1a1c20', trousers='wool', fabric_='wool', hair_length=.05, loc=(-.6, -4.2, 0), turn=180); world.act(p, 'walk')
    world.weather('rain', (0, 1.5, 0), (13, 18, 8), 1.0); cine.haze((60, 160, 30), (0, 60, 14), .004, '#a8b8e0')
    cam = cine.camera((-1.1, -9.2, 1.35), (.3, 8, 2.7), 30, 2.0, focus=(-.6, -4.2, 1.3)); cine.move(cam, {1: (-1.1, -9.4, 1.35), frames: (-1.0, -8.2, 1.35)}, 'LINEAR')
    return dict(bloom=.5)


def product(frames=96, mood=.6):
    """A bottle turns under studio lights. Needs no downloads."""
    world.studio('#d9e2ea')
    steel = world.brushed('steel', '#c8ccd2', .22, 'z')
    cine.lathe('bottle', [(0, 0), (.33, 0), (.36, .04), (.36, 1.15), (.33, 1.32), (.20, 1.45), (.17, 1.52), (.17, 1.60)], world.surface('enamel', '#0f5a50', .3, .2, 1, .04), 96)
    cine.lathe('cap', [(0, 1.92), (.18, 1.92), (.20, 1.90), (.20, 1.60), (0, 1.60)], steel, 96)
    world.words('NORD', .17, world.surface('print', '#f4f6f4', .4), .03, loc=(0, -.375, .66))
    world.orbit((0, 0, .95), 6.6, .6, -100, -70, 60, 4)


def chart(frames=72, mood=-.7):
    """Bars grow and count up under a title. Needs no downloads."""
    world.studio('#101828', light=1.4)
    world.bars([42, 67, 58, 91, 124], ['2021', '2022', '2023', '2024', '2025'], tall=2.6, suffix='k')
    world.pop(world.words('GROWTH', .62, loc=(0, 1.2, 3.1), letters=True), 2, 2)
    cine.camera((1.8, -8.8, 2.8), (0, 0, 1.75), 42, 8)
