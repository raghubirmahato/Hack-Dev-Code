"""Scenes that are known to work: print one with kit.py example NAME, and change it into yours."""
import json, math, os, random
import bpy, cine, world, library, people, motion, places, drawn, collage
from mathutils import Vector
SIZE, FPS = (1920, 1080), 24

def forest(frames, near=22, centre=(0, 4)):
    """The old forest itself, for several shots. Returns (at, way)."""
    # needs: forest_leaves_02 mossy_forest fir_tree_01 fir_sapling_medium tree_small_02 fern_02 grass_medium_01 periwinkle_plant
    # nettle_plant dry_branches_medium_01 moss_01 rock_moss_set_01 rock_moss_set_02 tree_stump_01 dead_tree_trunk cast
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
    p = people.meet('ana', hair='long', detail=3)
    motion.act(p, 'walk', path=[(way(y), y, at(way(y), y)) for y in [6.4 - k * .7 for k in range(14)]], begin=0); people.face(p, 'calm'); people.blink(p)
    motion.look(p, (way(-2) + 2.2, -3, at(0, -3) + 1.9), 1, 1, .4)
    cine.area('rim', (3.4, 9.5, 4.2), (0, 4, 1.3), .8, 260, '#ffc890'); cine.area('bounce', (-2.5, -1.5, 2.2), (0, 3.5, 1.4), 1.8, 170, '#ffcf9e')
    a, b = (way(0) + .95, .1, at(1, .1) + 1.30), (way(-1) + .85, -1.2, at(1, -1) + 1.36)
    cam = cine.camera(a, (way(9) - .35, 9, at(0, 9) + 1.35), 50, 2.8); cine.move(cam, {1: a, frames: b}, 'LINEAR'); cine.follow(cam, p)
    return dict(bloom=.3)


def close(frames=72, mood=-.05):
    """She stops, turns her eyes to us and smiles."""
    at, way = forest(frames, 12, (0, 3))
    x, y = way(3), 3.0; z = at(x, y)
    p = people.meet('ana', hair='long', detail=3, loc=(x, y, z), turn=28); motion.act(p, 'wait', begin=2, speed=.8)
    people.face(p, 'calm'); people.face(p, 'smile', 46, ease=20); people.blink(p, seed=4)
    a, b = (x + .62, y - 1.75, z + 1.52), (x + .50, y - 1.45, z + 1.51)
    cam = cine.camera(a, (x, y, z + 1.44), 70, 4); cine.move(cam, {1: a, frames: b}, 'LINEAR'); cine.follow(cam, p)
    motion.look(p, (x - 1.6, y - 3, z + 1.3), 1, 1, .6, until=22); motion.look(p, cam, 26, 15, .95)
    cine.area('rim', (x - .9, y + 1.6, z + 2.3), (x, y, z + 1.45), .7, 120, '#ffc890'); cine.area('key', (x + 1.9, y - 1.6, z + 2.2), (x, y, z + 1.45), 1.2, 65, '#ffe0bc')
    return dict(bloom=.25)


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


def living(frames=72, mood=.0):
    """A lived-in flat with tall windows, in the sun of a clear afternoon."""
    # needs: kloofendal_48d_partly_cloudy_puresky wood_floor plastered_wall sofa_02 mid_century_lounge_chair Ottoman_01 modern_coffee_table_01 drawer_cabinet
    # modern_wooden_cabinet side_table_tall_01 pachira_aquatica_01 potted_plant_01 potted_plant_04 planter_pot_clay throw_pillows_01 decorative_book_set_01 tea_set_01 Ukulele_01
    # fancy_picture_frame_01 fancy_picture_frame_02 hanging_picture_frame_03 standing_picture_frame_02 wall_clock wicker_basket_02 modular_urban_apartments_facade tree_small_02
    # and small things that are left out when missing: magnifying_glass_01 anthurium_botany_01 calathea_orbifolia_01 boombox ceramic_vase_02 antique_ceramic_vase_01 mantel_clock_01 ornate_mirror_01
    places.living_room()
    cam = cine.camera((2.0, -2.35, 1.32), (-.35, 1.6, .95), 25, 5.6, focus=(.4, 1.2, .6)); cine.move(cam, {1: (2.15, -2.45, 1.32), frames: (1.75, -2.1, 1.28)})
    return dict(bloom=.2)


def kitchen(frames=72, mood=.0):
    """Breakfast on a wooden table in an old kitchen, in low morning sun."""
    # needs: kloofendal_48d_partly_cloudy_puresky floor_tiles_06 plastered_wall wood_table_001 wooden_table_02 painted_wooden_chair_01 painted_wooden_cabinet electric_stove
    # brass_pan_01 brass_pot_01 brass_pot_02 jug_01 tea_set_01 croissant wooden_cutting_board wooden_bowl_01 food_apple_01 lemon food_pears_asian_01 food_lime_01 food_pomegranate_01
    # food_avocado_01 ceramic_vase_01 ceramic_vase_02 ceramic_vase_04 wicker_basket_01 wicker_basket_02 modern_ceiling_lamp_01 shrub_04 planter_pot_clay calathea_orbifolia_01
    # tree_small_02 shrub_02 leafy_grass brass_goblets brass_vase_02 antique_ceramic_vase_01 mantel_clock_01 wall_clock CheeseBox_01
    places.kitchen_room()
    cam = cine.camera((1.05, -1.75, 1.32), (-.15, 1.2, .98), 30, 3.5, focus=(.2, -.05, .85)); cine.move(cam, {1: (1.15, -1.85, 1.34), frames: (.90, -1.6, 1.28)})
    return dict(bloom=.2)


def talk(frames=96, mood=.1):
    """Someone speaks to us at home. voice.wav and voice.json (the lines create_speech returned) lie beside the scene file."""
    # needs: cast and what living() needs
    living(frames)
    p = people.meet('amara', loc=(-.2, -.6, 0), turn=6, detail=3); motion.act(p, 'talk', begin=2, speed=.9)
    people.face(p, {'mouthSmile': .22, 'browInnerUp': .08}); people.blink(p, seed=2)
    if os.path.exists('voice.json'): people.talk(p, json.load(open('voice.json', encoding='utf8')), 6, 'voice.wav')
    a, b = (.30, -3.05, 1.42), (.22, -2.75, 1.42)   # From the waist up: hands speak too.
    cam = cine.camera(a, (-.10, -.6, 1.31), 47, 3.5); cine.move(cam, {1: a, frames: b}, 'LINEAR'); cine.follow(cam, p); motion.look(p, cam, 1, 1, .85)
    cine.area('key', (-1.3, -2.3, 1.9), (-.2, -.6, 1.5), 1.2, 38, '#fff0dc')
    return dict(bloom=.15)


def stroll(frames=96, mood=-.2):
    """Two people walk towards us along the street in the morning; she tells him something, and he looks at her."""
    # needs: what street() needs, and voice.wav and voice.json as in talk()
    places.daylight('kloofendal_48d_partly_cloudy_puresky', (-.8, .55), 1.35, 5.5)
    places.avenue()
    way = lambda x: [(x, 3.5, .13), (x, -2.5, .13), (x, -9, .13)]
    she, he = people.meet('ana', detail=3), people.meet('raj', detail=3)
    motion.act(she, 'stroll', path=way(-5.1), begin=.2); motion.act(he, 'stroll', path=way(-5.95), begin=1.3)
    people.face(she, 'calm'); people.face(he, 'calm'); people.blink(she, seed=3); people.blink(he, seed=8)
    if os.path.exists('voice.json'): people.talk(she, json.load(open('voice.json', encoding='utf8')), 6, 'voice.wav')
    motion.look(she, he, 30, 12, .5, until=74); motion.look(he, she, 12, 14, .6)
    a = (-5.75, -4.2, 1.42); cam = cine.camera(a, (-5.5, 3, 1.05), 42, 4)
    cine.move(cam, {1: a, frames: (-5.75, -7.4, 1.42)}, 'LINEAR'); cine.follow(cam, she)
    cine.area('fill', (-3.2, -3.5, 2.6), (-5.4, 1, 1.4), 2.0, 90, '#ffeede')
    return dict(bloom=.2)


def street(frames=96, mood=-.25):
    """A quiet city street of old town houses in the morning sun; two people walk by."""
    # needs: kloofendal_48d_partly_cloudy_puresky modular_urban_apartments_facade red_brick_03 red_bricks_04 brick_4 asphalt_02 concrete_floor_worn_001 forest_ground_04 cast
    # tree_small_02 grass_medium_01 weed_plant_02 street_lamp_01 covered_car fire_hydrant metal_trash_can trashbag utility_box_01 utility_box_02 cardboard_box_01 planter_box_01 water_manhole_cover
    # and in the shop windows: decorative_book_set_01 wooden_bookshelf_worn potted_plant_01 potted_plant_04 dining_chair_02 jug_01 mantel_clock_01 ceramic_vase_02
    places.daylight('kloofendal_48d_partly_cloudy_puresky', (-.8, .55), 1.35, 5.5)
    places.avenue()
    places.passer_by('kofi', [(5.6, 8, .13), (5.6, 2, .13), (5.6, -6, .13)])
    places.passer_by('mei', [(-5.3, 9 + k * 2, .13) for k in range(6)], cloth=False, strands=20000)
    cam = cine.camera((1.6, -5.2, 1.5), (.6, 14, 2.6), 30, 5.6, focus=(5.4, 4, 1.3)); cine.move(cam, {1: (1.6, -5.4, 1.5), frames: (1.3, -4.0, 1.5)}, 'LINEAR')
    cine.haze((90, 200, 40), (0, 70, 18), .0016, '#ffe9cc', .7)
    return dict(bloom=.2)


def night(frames=72, mood=-.9):
    """A wet shopping street at night, with rain."""
    # needs: moonless_golf and what street() needs; what is missing is replaced by built-in materials
    library.sky('moonless_golf', .035, tint='#7f9cff') if library.has('moonless_golf') else world.sky(20.6, clouds=.6, stars=.2, strength=.6)
    places.avenue(lit=.5, wet=.95, shops=1.0, signs=('RAMEN', 'HOTEL', 'BOOKS', 'CAFE', 'JAZZ'), seed=8)
    places.passer_by('leo', [(-.6, -4.2 + k * 2, 0) for k in range(5)])
    world.weather('rain', (0, 1.5, 0), (13, 18, 8), .8, light=.6); cine.haze((60, 160, 30), (0, 60, 14), .004, '#a8b8e0')
    cam = cine.camera((-1.1, -9.2, 1.35), (.3, 8, 2.7), 30, 2.0, focus=(-.6, -4.2, 1.3)); cine.move(cam, {1: (-1.1, -9.4, 1.35), frames: (-1.0, -8.2, 1.35)}, 'LINEAR')
    return dict(bloom=.45)


def coast(frames=96, mood=.45):
    """Turf and flowers high above the sea; the cliffs curve away into the haze."""
    # needs: kloppenheim_06_puresky coastal_cliff_01 rock_face_01 rock_face_02 rock_2 leafy_grass grass_medium_01 grass_medium_02 flower_empodium flower_ursinia dandelion_01 wild_rooibos_bush shrub_02
    # rock_moss_set_01 rock_moss_set_02 namaqualand_boulder_02 namaqualand_boulder_03 namaqualand_boulder_04 boulder_01
    places.daylight('kloppenheim_06_puresky', (.75, -.35), .8, 11, '#ffd6a8', height=22)
    at = places.coast()
    cine.haze((1400, 1400, 1400), (0, 250, 0), .0006, '#dfe6ee', .5)
    a = (-1.2, -5.0, at(-1.2, -5) + 1.55)
    cam = cine.camera(a, (2, 60, at(0, 0) - 5.0), 26, 8, focus=(2, 8, at(2, 8) + .3)); cam.data.clip_end = 12000; cine.move(cam, {1: a, frames: (-.6, -4.0, at(-.6, -4) + 1.55)})
    return dict(bloom=.25)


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


def evening(frames=96, mood=.15):
    """Hand-drawn: a girl walks down a painted street in the last sun, her scarf in the wind."""
    # needs: cast kloofendal_48d_partly_cloudy_puresky and what street() needs
    places.daylight('kloofendal_48d_partly_cloudy_puresky', (.55, -.85), 1.0, 5.5, '#ffb066', height=15); places.avenue()
    drawn.wind((3.2, 1.6, .5))
    p = drawn.meet('maya', hair='flowing', loc=(-5.35, 2.4, .13), head=1.3, dress={'sweater': '#d8a24c', 'skirt': '#8f2f2c'})
    motion.act(p, 'stroll', path=[(-5.35, 2.4, .13), (-5.4, -2, .13), (-5.5, -8, .13)], begin=.3)
    people.face(p, 'calm'); people.blink(p); motion.look(p, (-6.4, -8, 1.6), 1, 1, .4); drawn.scarf(p, '#c4502f')
    cine.camera((-6.15, -4.4, 1.15), (-5.15, 3, 1.28), 36, 8)
    drawn.light((-9, -1, 4), '#ffcf86'); drawn.petals(22, ('#e07a4a', '#c8502c', '#e8a050'), shape='leaf')
    return drawn.finish('golden hour', push=1.07)


def glance(frames=72, mood=-.35):
    """Hand-drawn: a close-up at night before blurred lamps; she sees someone, and smiles."""
    # needs: cast and what street() needs
    places.avenue(lit=.8); drawn.wind((2.6, .4, .3))
    p = drawn.meet('maya', hair='flowing', loc=(-5.2, 0, .13), turn=32, dress={'sweater': '#d8a24c'}); motion.act(p, 'listen', begin=2); drawn.jewels(p)
    people.face(p, 'calm'); people.face(p, 'smile', 36, ease=10); people.blink(p, seed=7)
    motion.look(p, (-7.2, -1.6, 1.62), 1, 1, .35); motion.look(p, (-4.6, -3, 1.7), 26, 8, .5)
    cam = cine.camera((-5.06, -1.32, 1.57), (-5.16, 0, 1.585), 75, 1.0); cine.follow(cam, p)
    drawn.light((-3.6, -.9, 1.9), '#ffb45a'); drawn.bokeh(30); drawn.embers(14)
    return drawn.finish('lamplight', push=1.05)


def umbrella(frames=96, mood=-.45):
    """Hand-drawn: two people under one umbrella in the rain, on a wet street at night."""
    # needs: cast and what street() needs
    places.avenue(lit=.75, wet=.95); x, y = -5.80, -1.9
    a = drawn.meet('maya', hair='flowing', loc=(x - .33, y, .13), turn=52, dress={'sweater': '#d8a24c', 'skirt': '#8f2f2c'})
    b = drawn.meet('raj', hair='tousled', loc=(x + .33, y, .13), turn=-52, dress={'top': '#d3c3a4', 'bottom': '#4a3a34'})
    motion.act(a, 'listen', begin=3); motion.act(b, 'shift weight', begin=1)
    for p, q in ((a, b), (b, a)): people.face(p, 'smile', strength=.6); people.blink(p, seed=len(p.name)); motion.look(p, q, 1, 1, .6)
    drawn.hold(b, drawn.umbrella('#a3342e'), 'R', (-.26, -.26, .10))
    cine.camera((x + .05, y - 3.9, 1.5), (x + .05, y, 1.5), 40, 5)
    drawn.light((x - 1.6, y - 1.4, 2.5), '#ffbe72'); drawn.rain()
    return drawn.finish('rain', push=1.06, sat=1.0, warm=.75, people='#dcae84', gain=1.12, pull=.24)


def cut_her(frames=2):
    """A painted cut-out of a face. First: kit.py still scene.py cut_her 1 --quality good --out cuts"""
    p = people.meet('maya', hair='wavy', detail=3, turn=38); people.face(p, 'calm')
    z = (p.matrix_world @ p.data.bones['head'].head_local).z
    cine.area('key', (1.5, -1.6, z + .7), (0, 0, z), .9, 70, '#ffe2c0'); cine.area('rim', (-1.2, 1.2, z + .6), (0, 0, z), .6, 60, '#cfe0ff')
    motion.look(p, (-1.5, -1, z + .1), 1, 1, .5); cine.camera((0, -1.2, z + .04), (0, 0, z + .02), 85, 11)
    return collage.cutout()


def cut_him(frames=2):
    """The other cut-out: a man from the waist up."""
    p = people.meet('raj', hair='swept', detail=3, turn=18); motion.act(p, 'listen', begin=2); people.face(p, 'sad', strength=.7)
    z = (p.matrix_world @ p.data.bones['head'].head_local).z
    cine.area('key', (1.5, -1.6, z + .7), (0, 0, z), .9, 70, '#ffe2c0'); cine.area('rim', (-1.2, 1.2, z + .6), (0, 0, z), .6, 60, '#cfe0ff')
    motion.look(p, (1.5, -1.2, z + .1), 1, 1, .7); cine.camera((0, -2.3, z - .05), (0, 0, z - .16), 70, 11)
    return collage.cutout()


def cutouts(frames=96):
    """Painted cut-outs: two faces slide in, a photograph falls, a flower pops up, and the picture flashes to its negative."""
    # needs: cast, and the stills cuts/cut_her-still.png and cuts/cut_him-still.png made by the two shots above
    her, him = 'cuts/cut_her-still.png', 'cuts/cut_him-still.png'
    s = collage.Stage('wall')
    s.layer(collage.scrap(), x=-.36, y=.17, width=.13, z=1.6, turn=10, sway=.004)
    s.layer(collage.polaroid(him, centre=(.5, .2), zoom=1.4), x=.02, z=1.5, keys={1: dict(width=.15, turn=-40, y=.5), 18: dict(width=.15, turn=-7, y=.165)}, ease='pop')
    s.layer(her, z=.85, width=.50, keys={1: dict(x=.95, y=-.03), 26: dict(x=.33, y=-.03)}, ease='out', swing=.5)
    s.layer(him, z=1.0, width=.52, keys={6: dict(x=-.90, y=-.09), 34: dict(x=-.27, y=-.09)}, ease='out', swing=.5)
    s.layer(collage.flower(), x=.02, z=.8, swing=5, keys={30: dict(y=-.55, width=.24), 46: dict(y=-.215, width=.24)}, ease='pop')
    s.camera({1: (0, 0, 0), 60: (0, 0, .08), frames: (.05, 0, .20)}, focus={1: 1.0, 58: 1.0, 74: .85})
    s.scribbles(8, ('#7a5a40', '#f2efe6', '#a8433a')); s.flash(48, 3, 'torn'); s.flash(70, 3, 'brush'); s.words('two windows, one sky', 1.2, 2.4)
    return s.finish()
