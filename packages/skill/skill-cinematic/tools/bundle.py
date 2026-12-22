"""Gathers what the installer brings along for the video studio: the cast and a starter set of scans.

    python bundle.py <assets folder> [release folder]

<assets folder> holds `cast` (from cast.py) and `polyhaven` (from kit.py get). The result is <assets folder>/bundle, which the
desktop packaging copies beside the app; with a release folder, the cast is also written there as one zip for `kit.py get cast`.
It fails, and leaves an earlier bundle alone, when something is missing or the result is too large for an installer."""
import hashlib
import json
import os
import shutil
import sys
import zipfile

# An installer may hold 2 GB (NSIS, and one file of a GitHub release); the app itself needs about 0.4 GB of that.
LIMIT = 1.5e9
PEOPLE = 'amara ana ingrid kenji kofi leo maya mei raj walter'.split()
# The scenes of examples.py and the scans SKILL.md names work from this set alone. Only the young firs of the forest (63 MB)
# are left out, for the house fronts. The limit is nearly reached: to add something, take something away.
SCANS = {
    'skies by day': 'kloofendal_48d_partly_cloudy_puresky noon_grass kloppenheim_06_puresky autumn_park wide_street_01',
    'overcast skies': 'overcast_soil_puresky mossy_forest',
    'dawn and sunset': 'belfast_sunset_puresky the_sky_is_on_fire',
    'night': 'moonless_golf shanghai_bund',
    'studio and room': 'studio_small_09 fireplace',
    'grounds': 'forest_leaves_02 forest_ground_04 asphalt_02 sand_01 snow_02',
    'walls and roofs': 'red_brick_03 plastered_wall beige_wall_001 stone_brick_wall_001',
    'floors and surfaces': 'wood_floor concrete_floor_worn_001 floor_tiles_06 marble_01 wood_table_001 weathered_brown_planks',
    'trees': 'fir_tree_01 tree_small_02',
    'plants': 'fern_02 grass_medium_01 periwinkle_plant nettle_plant moss_01 dandelion_01 shrub_04 potted_plant_04',
    'rocks and wood': 'rock_moss_set_01 dry_branches_medium_01 ',
    'street': 'modular_urban_apartments_facade street_lamp_01 trashbag WetFloorSign_01 wooden_crate_01 cardboard_box_01 Barrel_01',
    'furniture': '''sofa_02 sofa_03 mid_century_lounge_chair ArmChair_01 modern_coffee_table_01 side_table_01 wooden_table_02 dining_chair_02
        GothicBed_01 ClassicNightstand_01 Shelf_01 drawer_cabinet metal_office_desk SchoolDesk_01 SchoolChair_01 modern_ceiling_lamp_01''',
    'small things': '''Television_01 classic_laptop alarm_clock_01 hanging_picture_frame_01 ornate_mirror_01 book_encyclopedia_set_01 throw_pillows_01
        ceramic_vase_01 ceramic_vase_02 wooden_bowl_01 food_apple_01 Ukulele_01 rubber_duck_toy''',
    'what the example scenes also use': '''CashRegister_01 CheeseBox_01 CoffeeCart_01 GreenChair_01 Ottoman_01 anthurium_botany_01 antique_ceramic_vase_01
        bar_chair_round_01 boombox brass_goblets brass_pan_01 brass_pot_01 brass_pot_02 brass_vase_01 brass_vase_02 brass_vase_03
        brass_vase_04 brick_4 calathea_orbifolia_01 carved_wooden_elephant carved_wooden_plate ceramic_vase_04 chinese_cabinet
        coastal_cliff_01 compost_bag_02 concrete_road_barrier_02 covered_car croissant electric_stove
        fancy_picture_frame_01 fancy_picture_frame_02 fire_hydrant flower_empodium flower_ursinia food_avocado_01 food_lime_01
        food_pears_asian_01 food_pomegranate_01 grass_medium_02 hanging_picture_frame_03 horse_head horse_statue_01 jug_01 leafy_grass
        lemon magnifying_glass_01 mantel_clock_01 modern_wooden_cabinet namaqualand_boulder_03 namaqualand_boulder_04
        pachira_aquatica_01 painted_wooden_cabinet painted_wooden_chair_01 planter_box_01 planter_box_02 planter_pot_clay
        plastic_monobloc_chair_01 potted_plant_01 red_bricks_04 rock_2 rock_face_01 rock_face_02 round_wooden_table_01
        russian_food_cans_01 shrub_02 shrub_sorrel_01 side_table_tall_01 standing_picture_frame_01 standing_picture_frame_02 tea_set_01
        utility_box_01 utility_box_02 vintage_grandfather_clock_01 wall_clock water_manhole_cover watering_can_metal_01 weed_plant_02
        wicker_basket_01 wicker_basket_02 wild_rooibos_bush wooden_bookshelf_worn wooden_candlestick wooden_crate_02
        wooden_cutting_board wooden_display_shelves_01''',
}
NOTE = '''People and scans for the video studio. Everything here is free of copyright (CC0 1.0,
creativecommons.org/publicdomain/zero/1.0): use it for anything, without naming anybody.

cast/      Ten people made for Hack Dev Code with MPFB from MakeHuman's CC0 assets: base mesh, targets, skins, clothes, eyes
           (static.makehumancommunity.org/assets/assetpacks.html).
all others Scans by Poly Haven (polyhaven.com/license).
'''
CAST_NOTE = NOTE.split('all others')[0].replace('People and scans', 'People').replace('cast/      Ten', 'Ten').replace('\n           ', '\n')


def names():
    """Every scan of the starter set."""
    return [n for group in SCANS.values() for n in group.split()]


def missing(root):
    """What the set needs and the assets folder does not have, or has only in part."""
    out = [f'cast/{p}.blend' for p in PEOPLE if not os.path.exists(os.path.join(root, 'cast', p + '.blend'))]
    if not os.path.exists(os.path.join(root, 'polyhaven', 'index.json')):
        out.append('polyhaven/index.json')
    return out + [n for n in names() if not os.path.exists(os.path.join(root, 'polyhaven', n, 'asset.json'))]


def size(folder):
    return sum(os.path.getsize(os.path.join(d, f)) for d, _, fs in os.walk(folder) for f in fs)


def gather(root, limit=LIMIT):
    """Build <root>/bundle. An earlier one is replaced only by a complete new one."""
    gone = missing(root)
    if gone:
        raise SystemExit('bundle: not in the assets folder: ' + ' '.join(gone))
    out, new = os.path.join(root, 'bundle'), os.path.join(root, 'bundle.part')
    shutil.rmtree(new, ignore_errors=True)
    os.makedirs(os.path.join(new, 'cast'))
    for p in PEOPLE:
        shutil.copy2(os.path.join(root, 'cast', p + '.blend'), os.path.join(new, 'cast'))
    for n in names():
        shutil.copytree(os.path.join(root, 'polyhaven', n), os.path.join(new, n), ignore=shutil.ignore_patterns('*.part', '*.blend[0-9]*', '__pycache__'))
    with open(os.path.join(root, 'polyhaven', 'index.json'), encoding='utf8') as f:
        index = json.load(f)
    strange = [n for n in names() if n not in index]  # Only what Poly Haven lists is known to be CC0.
    if strange:
        raise SystemExit('bundle: not in the list of Poly Haven: ' + ' '.join(strange))
    with open(os.path.join(new, 'index.json'), 'w', encoding='utf8') as f:
        json.dump(index, f)
    with open(os.path.join(new, 'LICENSE.txt'), 'w', encoding='utf8', newline='\n') as f:
        f.write(NOTE)
    total = size(new)
    if total > limit:
        raise SystemExit(f'bundle: {total / 1e6:.0f} MB is more than the {limit / 1e6:.0f} MB an installer can take; it is in {new}')
    if os.path.exists(out):
        shutil.rmtree(out)
    os.rename(new, out)
    return out, total


def release(root, folder):
    """Write the cast as one zip, and return what library.CAST must say about it."""
    os.makedirs(folder, exist_ok=True)
    z = os.path.join(folder, 'video-studio-cast.zip')
    with zipfile.ZipFile(z, 'w', zipfile.ZIP_STORED) as q:
        for p in PEOPLE:
            q.write(os.path.join(root, 'bundle', 'cast', p + '.blend'), p + '.blend')
        q.writestr('LICENSE.txt', CAST_NOTE)
    digest = hashlib.sha256()
    with open(z, 'rb') as f:
        for block in iter(lambda: f.read(1 << 20), b''):
            digest.update(block)
    return os.path.getsize(z), digest.hexdigest()


if __name__ == '__main__':
    if len(sys.argv) not in (2, 3):
        raise SystemExit(__doc__)
    assets = os.path.abspath(sys.argv[1])
    made, weight = gather(assets)
    print(f'{len(PEOPLE)} people, {len(names())} scans, {weight / 1e6:.0f} MB in {made}')
    if len(sys.argv) > 2:
        print("library.CAST: 'size': %d, 'sha256': '%s'" % release(assets, sys.argv[2]))
