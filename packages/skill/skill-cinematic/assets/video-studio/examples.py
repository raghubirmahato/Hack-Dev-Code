"""Scenes that are known to work: print one with kit.py example NAME, and change it into yours."""
import math, random
import bpy, cine, world, library, people
from mathutils import Vector
SIZE, FPS = (1920, 1080), 24

def woods(frames=72, mood=-.1):
    """A person walks a foggy forest path towards the morning sun."""
    # needs: forest_ground_04 mossy_forest fir_sapling_medium tree_small_02 fern_02 grass_medium_01 nettle_plant rock_moss_set_01 tree_stump_01 people
    land, at = world.terrain('hills', 120, 3.2, flat=5, seed=3); land.hide_render = True
    way = lambda y: math.sin(y * .16) * 1.6
    path = lambda x, y: abs(x - way(y))
    library.ground('forest_ground_04', 120, .07, 2.4, at, near=20, centre=(0, 2))
    library.sky('mossy_forest', 1.0, turn=140)
    cine.area('sun', (14, 26, 13), (0, 4, 0), 1.2, 26000, '#ffc98a')
    r = random.Random(4); up = lambda k=1.0: (0, 0, r.uniform(0, 6.283))
    put = lambda name, coll, pts, lo, hi, lift=0: cine.scatter(name, coll, [((x, y, z - lift), (r.gauss(0, .05), r.gauss(0, .05), r.uniform(0, 6.283)), r.uniform(lo, hi)) for x, y, z in pts])
    firs = library.pieces('fir_sapling_medium'); put('firs', firs, world.spots(90, (-34, 3, 34, 70), at, lambda x, y: path(x, y) > 3.4, 2.6, 5), 1.0, 1.9, .05)
    if library.has('tree_small_02'): put('small trees', library.pieces('tree_small_02', least=1.5), world.spots(26, (-26, 5, 26, 50), at, lambda x, y: path(x, y) > 3.0, 3.5, 8), 1.2, 2.3, .05)
    put('ferns', library.pieces('fern_02'), world.spots(1500, (-16, -5, 16, 34), at, lambda x, y: path(x, y) > 1.3 + r.random() * 1.5, 0, 6), .7, 1.7)
    put('grass', library.pieces('grass_medium_01', least=.1), world.spots(9000, (-9, -6, 9, 16), at, lambda x, y: path(x, y) > .7 + r.random() ** 2 * 1.2, 0, 7), .6, 1.4)
    put('nettles', library.pieces('nettle_plant', least=.15), world.spots(260, (-10, -4, 10, 18), at, lambda x, y: path(x, y) > 1.2, 0, 9), .8, 1.5)
    put('rocks', library.pieces('rock_moss_set_01'), world.spots(26, (-14, 0, 14, 26), at, lambda x, y: path(x, y) > 1.8, 2, 10), .25, .8, .12)
    put('stumps', library.pieces('tree_stump_01'), [(2.3, 3.2, at(2.3, 3.2))], 1, 1)
    p = people.person('female', top='#b8442e', hair='#2a160c', hair_length=.22, loc=(way(5), 5, at(way(5), 5)))
    world.act(p, 'walk', path=[(way(y), y, at(way(y), y)) for y in [4.5 + k * .8 for k in range(9)]])
    cine.haze((90, 110, 24), (0, 40, 10), .010, '#ffe6c4', .7)
    cam = cine.camera((way(-1.6) - .2, -1.6, at(0, -1.6) + 1.15), (way(6), 6, at(0, 6) + 1.35), 32, 2.4, focus=(way(5), 5, at(0, 5) + 1.2)); cine.move(cam, {1: tuple(cam.location), frames: tuple(cam.location + Vector((.1, .9, .05)))}, 'LINEAR')
    return dict(bloom=.45)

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
