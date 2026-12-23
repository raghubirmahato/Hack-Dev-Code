---
description: Make or edit any video, animation, 3D scene or render - films, ads, explainers, hand-drawn (Ghibli- or anime-like) stories, painted collage music videos - with Blender and FFmpeg, plus original music, sound, voice-over, captions. Studies reference videos.
---

# Video studio

You direct, build, shoot, score and cut. Everything runs through one command in this skill's folder (`KIT` below):

```sh
python KIT/kit.py doctor                       # Blender, FFmpeg, numpy: what is there
python KIT/kit.py help tree rain               # building blocks that match, with their arguments
python KIT/kit.py still scene.py harbour       # one draft picture in seconds
python KIT/kit.py shot scene.py harbour        # all frames, into frames/harbour_%04d.png
python KIT/kit.py run film.py                  # sound and edit
python KIT/kit.py check film.mp4               # test the result
```

Run `doctor` first. `help` and `example` tell everything needed; reading the kit's own code only costs time. Start from the nearest `example` (forest: `walk`, `close`, `ferns`, `dawn`; `street`, `stroll`, `night`, `living`, `kitchen`, `talk`, `coast`, `product`, `chart`; drawn: `evening`, `glance`, `umbrella`; `cutouts`): they are tested, and list the assets they need. If something is missing, say what and how large it is, and ask before installing it. No `python`? Blender brings one: `<Blender folder>/<version>/python/bin/python`. Without Blender you can still edit footage, make motion graphics with titles, and make sound.

## How to work

1. **Understand.** With a reference video, run `kit.py brief video.mp4 study` and look at every contact sheet with `read_image`: note light direction, palette, lens, camera moves, shot lengths, what each cut or sound marks. Copy the *craft*, not protected characters, logos, music or a real person's face.
2. **Write the shot list** in a file: for each shot its seconds, what is seen, the one thing the eye should land on, light, lens, camera move, and its sound. A 15 s film needs 5-9 shots. Vary size: wide, medium, close, detail.
3. **Build** one function per shot in `scene.py`. Start from the building blocks, then add what makes it *this* place.
4. **Look.** Render a still of every shot and open it with `read_image`. Compare it with the shot list and judge it hard (list below). Fix and repeat; two to four rounds is normal. Never render frames of a shot whose still you have not seen.
5. **Shoot** at `--quality good` (Full HD) in the background, `final` for the version you deliver. Draft is half size and only for stills: a film from drafts looks blurry and will be rejected. Always deliver at least 1080p at 24 fps; for a "quick" video make it shorter instead. It renders on the graphics card; if `shot` reports the processor, say so. Frames already made are kept, so a stopped render continues. Settle light and camera on stills first: changing them later means shooting again. `shot` prints seconds per frame: tell the person if it will take long.
6. **Score and cut** in `film.py`, then `check` it, take a few frames with `edit.frame()`, look at them, and fix what is wrong.
7. **Deliver** the file with its length and size, and say honestly what is not as good as asked.

## Pick the style first

| They ask for | Do this |
|---|---|
| Real, cinematic, an ad | The next two sections |
| Ghibli-like, anime, hand-drawn, storybook, a painted love story | Read `kit.py help drawn`: the same people and places, but inked, flat-shaded and painted, on every second frame |
| Painted cut-outs, paper, a surreal music video | Read `kit.py help collage`: paint cut-outs as stills, then lay them on a `Stage` with shadows, parallax and flashes |

A song film cuts on `beats` (style `ballad`), writes its lines with `film.write()` in any script, and gives every line its own picture. Own characters, story and words, also when a studio or film is named: take its craft, not its figures or lyrics.

## Photoreal means scanned

Math alone looks like a game. For anything meant to look real, use scans of real things: `kit.py find model fern`, `find texture brick`, `find hdri sunset` list free ones (Poly Haven, CC0) with their sizes. Pick the few the shot list needs (often 100-400 MB), tell the person the names, source and total size, and fetch them after a yes with `get NAME ... --yes`. `have` lists what is here already; `get cast` brings the people.

```python
library.sky('kloofendal_48d_partly_cloudy_puresky', turn=40)              # light from a real sky
library.ground('forest_ground_04', 120, relief=.07, at=at, centre=(0, 2)) # every stone is geometry near the camera
library.dress(wall, 'red_brick_03', size=2)                               # true size, on any object
cine.scatter('ferns', library.pieces('fern_02'), [((x, y, z), (0, 0, random.uniform(0, 6)), random.uniform(.7, 1.6)) for x, y, z in places])
library.model('sofa_02', (0, 2, 0), turn=10)
```

Use `library.pieces(NAME, far=True)` beyond about 25 m, or a dense forest overflows a 6 GB graphics card. Stay two metres or more from a scanned rock or wall.

## People

Ten finished people with photographed skin, grown hair, fitted clothes and faces that act: ana, maya, amara, mei, ingrid (older), leo, raj, kofi, kenji, walter (older). No one is a real person.

```python
p = people.meet('ana', hair='wavy', loc=(0, 3, 0), detail=3)              # styles: hair.STYLES, colours: hair.COLOURS or hex; strands=20000, cloth=False far away
motion.act(p, 'walk', path=[(0, 3, 0), (0.4, 0, 0), (0, -4, 0)])          # recorded from real people; motion.moves() lists all. Calm people: 'stand', 'wait', 'listen', 'shift weight', 'look around'; 'talk' and 'argue' gesture without a voice
people.face(p, 'calm'); people.face(p, 'smile', frame=50); people.blink(p) # looks: people.LOOKS, or any of the 52 standard shapes
motion.look(p, cam, frame=30)                                             # eyes, then head
people.talk(p, lines, start=1, sound='voice.wav')                         # after act(): lips, hands, head and brows follow the voice (English, Hindi, Nepali); gestures=0 still hands, 1.5 a stage; also while walking
cine.follow(cam, p)                                                       # keeps the face sharp
```

Clothes and long hair are simulated before the first frame (20-60 s a person): at most five simulated people in a shot. Light a face from the side with a soft `cine.area`, 65-90 mm, `fstop` 2.8.

Without downloads, stay with looks that suit math: graphics, night, fog, silhouettes, stone, metal, glass.

## Scene file

```python
import math, random, cine, world, library, people
SIZE, FPS = (1920, 1080), 24          # (1080, 1920) for phones

def harbour(frames=96, mood=-0.2):    # mood: stops darker or brighter than a neutral exposure
    world.sky(17.4, haze=2, clouds=.5, turn=12)     # low sun nearly behind the subject
    world.ocean(200, wave=.8)
    boat = world.import_model('boat.glb', height=6, loc=(2, 16, 0))[0]
    cam = cine.camera((-2, -2, 2), (1.5, 20, 2.2), lens=38, fstop=4, focus=(2, 16, 1))
    cine.move(cam, {1: (-2, -2, 2), 96: (0, 1, 1.7)})
    return dict(bloom=.4)
```

Metres, z up, things face -y towards the camera; a person is 1.75. `help` lists everything. The main blocks:

| Need | Blocks |
|---|---|
| Sky, weather | `world.sky(hour)`, `space`, `weather('rain'/'snow')`, `clouds`, `cine.dusk_sky`, `haze`, `dust` |
| Land, plants, water | `terrain(kind)` gives `(land, at)`; `stand(at, x, y)`; `spots` + `grass` / `plant([tree(...)], ...)`; `ocean`, `cine.dark_water`, `rock` |
| Buildings | `street` and `building` to walk past (real windows, rooms, shops), `city`, `tower`, `facade` for far away, `car`, `neon`; `cine.palace`, `arcade`, `column`, `ruins`, `dome` |
| Places from scans | `places.avenue()` (day; night with lit=.5, wet=.95), `places.living_room`, `kitchen_room`, `interior`, `shopfront`, `coast`, `passer_by`; `places.put(NAME, loc)` for one thing |
| Inside | `room` + `furnish(kind)`; `studio` for products and portraits |
| People | `people.meet` + `motion.act`, `look`, `people.face`, `blink`, `talk`; `world.person` + `world.act` is a simple figure without downloads, for crowds far away |
| Materials | `surface`, `glass`, `brushed`, `planks`, `tiles`, `cloth`, `asphalt`, `cine.stone`, `gold`, `skin`, `glow` |
| Effects | `cine.particles` + `burst`, `energy`, `sigil`, `scatter`, `cover`, `flock`, `shake` |
| Graphics | `words(letters=True)` + `pop`, `bars`, `planet` |
| Camera | `cine.camera`, `move`, `world.orbit`, `cine.key` for any property |

**Nothing fits?** Build it: `cine.lathe` for round things, `slab` for cut-out shapes, `box`, `mesh_object` for points and faces, `Nodes` for materials, or any `bpy` call. Model the outline first, then edges and joints, then wear; every edge needs a small bevel. For an animal, a vehicle or a particular character, ask for a model file or permission to download a free (CC0) one: from numbers they look like toys.

## What makes a picture look real

- **Light first.** One clear key light from the side or behind, a weaker fill of another colour, darkness somewhere. Front light looks flat.
- **Depth.** Something near and out of focus, the subject, something far in haze.
- **Lens.** 24-35 mm for places, 50-85 for people and products, 90+ for details. `fstop` 1.8-2.8 blurs, 8 keeps all sharp. Put the camera at a height where a person would hold it.
- **Three sizes of detail** everywhere: big form, middle parts, fine surface.
- **Motion** in every shot: the camera *or* the subject leads; add small life such as dust, leaves, water, cloth.

Judge each still: Where does the eye go first? Is anything floating, cut off, repeated, too clean, too dark? What gives it away as made by a computer? Fix that first. Look at one frame at full size before shooting: bare ground, plain surfaces, empty edges and a soft subject (`cine.follow`) are the usual faults. Fill ground with six or more kinds of things, from pebbles to trees.

## Sound and edit

```python
from edit import *; import sound

film = Film(1920, 1080, 24)
music_, beats = sound.music('epic', 15, hits=(5.0,))          # styles: python KIT/sound.py
film.until(beats[4], 'frames/harbour_%04d.png', into='dip')   # shots end on beats
film.until(5.0, 'frames/storm_%04d.png')
film.shot('frames/wave_%04d.png', 10 - film.at, into='whip', punch=.06, shake=.02)
film.title('THE CROSSING', 11, 3, gold=True, small='a short film')
mix = sound.Mix(film.at)
mix.add(music_, 0, .7, bus='music').add(sound.place('sea', film.at), 0, .4, bus='place')
mix.add(sound.whoosh(), film.cuts[1], .5, peak_at=.6).add(sound.impact(), 5.0, .9)
mix.add(sound.voice('voice.wav'), 1.0, bus='voice'); film.captions(lines, at=1.0)
film.save('film.mp4', mix.save('mix.wav'), look='teal orange', letterbox=.06)
print(check('film.mp4', film.cuts, film))
```

- **Sync is two things:** put cuts on `beats`, and put a sound on every visible action (a step, a landing, a flash) at its own frame: time = shot start + (frame - 1) / fps.
- **Layers:** music, the sound of the place, effects, voice. Always give a place its sound. Let it go quiet just before the biggest moment.
- **Voice:** use the `create_speech` tool (English, Hindi, Nepali), one caption per line; it returns the times for `captions`. The music moves out of the way of the `'voice'` bus by itself. `sound.say` is a plainer stand-in.
- **Pace:** calm 3-5 s a shot, trailer 1-2 s, action under 1 s. Mostly plain cuts; a flash, whip or wipe only where it means something.
- **The person's own footage or music:** `film.shot('clip.mp4', 3, start=12, keep=.8)` with `film.own_sound(mix)`; `listen('song.mp3')` gives beats and hits. Never overwrite their files.
- You cannot hear the result: say that you measured it with `check`.

## Limits to be honest about

People hold up in close-ups, walk, gesture, smile and speak, but they do not pick things up, touch each other or cry, and their outfits are fixed apart from hair. Fights, fur, and animals that move like film characters need animated models or a video-generation service. Smoke and water that splash need a slow Blender simulation. Say so early, and offer the closest thing you can do well.
