---
description: Make or edit any video, animation, 3D scene or 3D model with Blender and FFmpeg - films, ads, anime- or Ghibli-like and collage stories, raw clips into reels, a photo into a 3D model - plus music, sound, voice, captions. Studies reference videos.
---

# Video studio

**A photographic, painted or animated film from words?** Four steps, nothing else first:
1. `python KIT/kit.py doctor`. If it says READY, do not search for models.
2. `kit.py story` prints the form. Write `film.json`.
3. `kit.py story film.json [--quick]` in the background does everything, in Full HD.
4. Look once at the sheet. A clearly wrong shot: change its words, run once more. Then hand it over and say what is not perfect.

The rest is for 3D, drawn films and editing.

Everything runs through one command in this skill's folder (`KIT` below):

```sh
python KIT/kit.py doctor                       # Blender, FFmpeg, numpy: what is there
python KIT/kit.py help tree rain               # name blocks for their arguments and an example; other words search
python KIT/kit.py still scene.py harbour       # one draft picture in seconds
python KIT/kit.py shot scene.py harbour        # all frames, into frames/harbour_%04d.png
python KIT/kit.py model thing.py kettle        # build one 3D model, inspect it, see it from all sides
python KIT/kit.py sculpt photo.png --name owl  # a picture into a solid 3D model
python KIT/kit.py reel raw --voice memo.wav --say "What is said."   # raw clips into a finished film
python KIT/kit.py run film.py                  # sound and edit
python KIT/kit.py check film.mp4               # test the result
```

`help` and `example` tell everything needed; never read the kit's own code. Start from the nearest `example` (forest: `walk`, `close`, `ferns`, `dawn`; `street`, `stroll`, `night`, `living`, `kitchen`, `talk`, `coast`, `product`, `chart`; drawn: `evening`, `glance`, `umbrella`; `cutouts`): tested, and they list their assets. If something is missing, say what and how large it is, and ask before installing. No `python`? Use Blender's: `<Blender>/<version>/python/bin/python`.

**Clips or a recording to edit?** `kit.py reel` (or `talk`) is your first step after `read_audio`, before any study: it repairs, cuts, grades, captions and delivers in a minute. Hand that over, then improve it with `kit.py guide edit`.

## How to work

1. **Understand.** With a reference video, run `kit.py brief video.mp4 study` and look at every contact sheet with `read_image`: note light direction, palette, lens, camera moves, shot lengths, what each cut or sound marks. Copy the *craft*, not protected characters, logos, music or a real person's face.
2. **Write the shot list** in a file: for each shot its seconds, what is seen, the one thing the eye should land on, light, lens, camera move, and its sound. A 15 s film needs 5-9 shots. Vary size.
3. **Build** one function per shot in `scene.py`. Start from the building blocks, then add what makes it *this* place.
4. **Look.** Render a still of every shot and open it with `read_image`. Judge it hard against the shot list (list below), fix and repeat, two to four rounds.
5. **Shoot** at `--quality good` (Full HD) in the background, `final` for the version you deliver. Draft is half size and only for stills. Always deliver at least 1080p at 24 fps. If `shot` reports the processor, say so. A stopped render continues where it was.
6. **Score and cut** in `film.py`, then `check` it, take a few frames with `edit.frame()`, look, and fix.
7. **Deliver** the file; say honestly what is not as good as asked.

## Pick the style

| They ask for | Do this |
|---|---|
| Real, cinematic, an ad | The next two sections |
| Ghibli-like, anime, hand-drawn, storybook, a painted love story | Read `KIT/kit.py help drawn`: the same people and places, inked and painted, on every second frame |
| Painted cut-outs, paper, a surreal music video | Read `KIT/kit.py help collage`: paint cut-outs as stills, then lay them on a `Stage` with shadows, parallax and flashes |

A song film cuts on `beats` (style `ballad`), writes its lines with `film.write()` in any script, one picture a line. Own characters, story and words, also when a studio or film is named: take its craft, not its figures or lyrics.

## Photoreal means scanned

Math alone looks like a game. For anything meant to look real, use scans of real things: `kit.py find model fern`, `find texture brick`, `find hdri sunset` list free ones (Poly Haven, CC0) with their sizes. Pick the few the shot list needs (often 100-400 MB), tell the person the names, source and total size, and fetch them after a yes with `get NAME ... --yes`. `get cast` brings the people.

```python
library.sky('kloofendal_48d_partly_cloudy_puresky', turn=40)              # light from a real sky
library.ground('forest_ground_04', 120, relief=.07, at=at, centre=(0, 2)) # every stone is geometry near the camera
library.dress(wall, 'red_brick_03', size=2)                               # true size, on any object
cine.scatter('ferns', library.pieces('fern_02'), [((x, y, z), (0, 0, random.uniform(0, 6)), random.uniform(.7, 1.6)) for x, y, z in places])
library.model('sofa_02', (0, 2, 0), turn=10)
```

Use `library.pieces(NAME, far=True)` beyond about 25 m, or a dense forest overflows a 6 GB graphics card.

## People

Ten finished people with photographed skin, grown hair, fitted clothes and faces that act: ana, maya, amara, mei, ingrid (older), leo, raj, kofi, kenji, walter (older). No one is a real person.

```python
p = people.meet('ana', hair='wavy', loc=(0, 3, 0), detail=3)              # styles: hair.STYLES, colours: hair.COLOURS or hex; strands=20000, cloth=False far away
motion.act(p, 'walk', path=[(0, 3, 0), (0.4, 0, 0), (0, -4, 0)])          # recorded from real people; motion.moves() lists all. Calm people: 'stand', 'wait', 'listen', 'shift weight', 'look around'; 'talk' and 'argue' gesture without a voice
people.face(p, 'calm'); people.face(p, 'smile', frame=50); people.blink(p) # looks: people.LOOKS, or any of the 52 standard shapes
motion.look(p, cam, frame=30)                                             # eyes, then head
people.talk(p, lines, start=1, sound='voice.wav')                         # after act(): lips, hands, head and brows follow the voice (English, Hindi, Nepali)
cine.follow(cam, p)                                                       # keeps the face sharp
```

Clothes and long hair are simulated before the first frame (20-60 s a person): at most five simulated people in a shot. Light a face from the side with a soft `cine.area`, 65-90 mm, `fstop` 2.8.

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
| Materials | `model.stuff(kind, colour, wear, dirt)`, `surface`, `glass`, `brushed`, `planks`, `tiles`, `cloth`, `asphalt`, `cine.stone`, `gold`, `skin`, `glow` |
| Effects | `cine.particles` + `burst`, `energy`, `sigil`, `scatter`, `cover`, `flock`, `shake` |
| Graphics | `words(letters=True)` + `pop`, `bars`, `planet` |
| Camera | `cine.camera`, `move`, `world.orbit`, `cine.key` for any property |

**Nothing fits?** Model it: never settle for boxes, and never say it cannot be done.

1. Read `kit.py guide`, and the nearer of `kit.py example camera` (machines, products, vehicles) and `example fox` (animals, characters).
2. Write down its real sizes and parts, then one function in `thing.py` with the tools of `model.py` (`kit.py help model`).
3. `kit.py model thing.py NAME [--like photo.jpg]` builds and inspects it in seconds. Repair every `REPAIR` line, open the sheet with `read_image`, improve what you see, run it again: three rounds at least.
4. From a clear picture of a thing, person or character, `kit.py sculpt` makes a solid coloured model (needs `get image3d` once, 8.1 GB: ask first). A real person only with their consent.
5. Use it: `model.load('models/NAME.blend', loc, turn, height)`.

## What makes a picture look real

- **Light first.** One clear key light from the side or behind, a weaker fill of another colour, darkness somewhere. Front light looks flat.
- **Depth.** Something near and out of focus, the subject, something far in haze.
- **Lens.** 24-35 mm for places, 50-85 for people and products, 90+ for details. `fstop` 1.8-2.8 blurs, 8 keeps all sharp.

Judge each still: Where does the eye go first? Is anything floating, cut off, repeated, too clean, too dark? What gives it away as made by a computer? Fix that first. Look at one frame at full size before shooting: bare ground, plain surfaces, empty edges and a soft subject (`cine.follow`) are the usual faults.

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
- **Voice:** use the `create_speech` tool (English, Hindi, Nepali), one caption per line; it returns the times for `captions`. The music moves out of the way of the `'voice'` bus by itself.
- **Pace:** calm 3-5 s a shot, trailer 1-2 s, action under 1 s.
- **Their own music:** `listen('song.mp3')` gives beats and hits. Never overwrite their files.
- You cannot hear the result: say that you measured it with `check`.

## Limits to be honest about

People hold up in close-ups, walk, gesture, smile and speak, but photoreal ones do not pick things up, touch each other or cry (drawn ones can hold an umbrella or lantern), and their outfits are fixed apart from hair. Animals can be modelled with real fur, but not yet walk by themselves; fights and animals that act need animated models or a video-generation service. Say so early.
