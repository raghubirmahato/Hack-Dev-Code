"""How to model anything from nothing, and how to finish a film. `kit.py guide` and `kit.py guide edit` print them."""

TEXT = """\
# Modelling anything from nothing

Use this when there is no scan or finished file for a thing. `python KIT/kit.py guide` prints it; `kit.py help model` lists every tool with its arguments; `kit.py example camera` (hard, precise) and `example fox` (soft, alive) are tested models to learn from. Read the nearer one before you start.

## Which way

| What you have | Way |
|---|---|
| A clear picture of one thing, creature or person | `kit.py sculpt photo.png --name x --tall 1.8`: a solid, coloured model in about two minutes. Best for people, animals, characters, food, clothing, rough props. Hands, faces and thin parts come out soft |
| Something made by people with crisp parts, or a drawing with sizes | Build it: `model.py`. Sharper than sculpting, every part separate and movable |
| Both | Sculpt it to see its form from all sides, then build it over that, with the picture as `--like` |
| Something common | `kit.py find model NAME` first: a scan is better than either |

A picture of a real person: only of the one who asks or someone who agreed; never a public figure, never undressed, never to deceive.

## How a master works

1. **Research, in numbers.** Write down the true width, depth, height, and the sizes of ten parts, before any code. Name the parts in the order they are assembled. With a picture, measure in shares of the whole: "the lens is 0.43 of the width, its middle at 0.59 from the left".
2. **Big forms first.** Three to eight bodies that already read as the thing in black silhouette. Run `kit.py model` now, with `--like photo.jpg` if there is one, and correct proportions until the outlines are 93 % alike. Never add detail to wrong proportions.
3. **Middle parts.** Panels, frames, joints, handles, housings. Things sit *on* or run *into* each other: use `seat()`, or let parts overlap by a millimetre. Where metal meets metal there is a gap: `groove()`, or two plates 0.3 mm apart.
4. **Small parts.** Screws, rivets, hinges, vents, labels, feet, seams, cables, knobs. This is what makes it believable: aim for 40 or more on a machine. `ring()`, `row()`, `along()` and `mirror()` repeat them.
5. **Surface.** `stuff(kind, colour, wear=, dirt=, scale=)`. Set `scale` to about 1 / size in metres (a 14 cm camera: 8). At least three materials; one of them rough, one shiny. Nothing is one flat colour.
6. **Inspect and repair.** `kit.py model thing.py NAME` prints every measurable fault as `REPAIR ...` and makes a sheet from all sides. Open the sheet with `read_image`. Repair *all* of them, then judge by eye: what would a person who owns this thing miss? Three to six rounds are normal; one round is never enough.

Keep one function per model and give every part a name. Put sizes into variables at the top, so that a correction is one number.

## The right tool

| Form | Tool |
|---|---|
| Round about an axis: lens, cup, wheel, bottle, knob | `turned(name, [(radius, height), ...])` |
| Changes its section along its length: car body, hull, shoe, spoon, handle, fuselage, leg | `loft(name, [(x, y, z, width, height, square), ...])`; `square` 2 round, 4 soft box, 10 box; `dome` closes ends |
| Same section along a path: pipe, frame, cable, rail, tyre bead, horn | `sweep(name, [(x, y, z, radius), ...])`, or with your own `profile` |
| Flat with an outline: bracket, blade, gear, panel, letter, leaf | `plate(name, outline("M0 0 L..."), thick)`; draw it as an SVG path; inner outlines are holes |
| A curved skin: bonnet, sail, seat, petal, visor | `sheet(name, rows of points, thick)` |
| A box | `block(name, size)`; edges are rounded already |
| Soft, melted together, alive | `Clay`: `ball`, `limb`, `block`, `disc`, `ring`, `cut=True`, `mirror=True`, then `mesh()`; `fur()` for a coat |
| Holes, slots, doors, engraving | `cut(body, tool, edge=)`, `groove()`, `hollow()` |
| Machine parts | `bolt`, `spring`, `gear`, `tyre`, `wheel`, `chain`, `knob`, `gauge`, `grille`, `cushion`, `stitches`, `lettering` |

`cut` and `fuse` need closed bodies that really overlap. Cut before you round (`edge=`). Parts for `seat()` are made standing on z = 0.

## By kind

**Vehicles.** Wheels decide the scale: a car tyre is 0.62-0.70 m high, the wheelbase about 4 of them, the roof about 2.2. Body as `loft` from bumper to bumper with 7-9 sections, or panels with `sheet`; cut wheel arches with `turned` cylinders; windows as separate dark glass 2 mm inside; then shut lines with `groove`, lamps (housing, reflector, lens), mirrors, handles, wipers, plates, an underside.

**Machines and devices.** Housing, base, controls, connections. Show how it is held together and how it is powered. Every knob has a collar, every cable a grommet, every lid a hinge.

**Furniture.** Real heights: seat 0.45, table 0.74, worktop 0.90, door 2.05. Wood is 18-40 mm thick, legs taper, upholstery bulges (`cushion`) and has piping. Show joints.

**Animals.** Work out the skeleton: shoulder height, spine length, where elbow, wrist, knee and hock lie; the hind leg bends in a Z. Rib cage, waist, hips as three balls; limbs taper and widen again at joints; paws have toes. Eyes: a socket cut in, iris, pupil, a clear shell, a dark rim. Then `fur` with length and direction by region. Whiskers, claws, a wet nose.

**Characters.** A head is 1/7.5 of a person, 1/6 of a child, 1/3 of a cartoon. Eyes at half the height of the head, one eye-width apart. Hands from palm block and five `limb`s with two bends each. For realistic people use the finished cast (`people.meet`) or `sculpt`.

**Plants and food.** Nothing is alike twice: build three variants, vary turn, size and colour with `random`. Leaves are curved `sheet`s with a vein; fruit has a stem, a dent, a wax sheen.

**Architecture.** Bricks 215 x 65 mm, steps 170 high and 280 deep, storeys 2.8-3.4 m. Openings have reveals, sills and frames; walls have a plinth and a top edge. See `world.building` for whole streets.

**Jewellery and small things.** `scale=20` or more, strong small lights, bevels of 0.1 mm, `detail` of Clay near 0.2 mm.

## What gives a model away

Everything the same colour and gloss; perfectly sharp edges; parts that float or cut into each other; no undersides, no thickness, no joints; details of one size only; perfect symmetry in living things; letters that lie loose; the wrong size. The inspector finds most of these. The rest you see when you ask: what gives it away?

## Using it

`model.load('models/NAME.blend', loc, turn, height)` puts it into a scene. `--photo NAME.png` also takes one fine picture of the model on a light ground: when a model and a picture of it are asked for, that is all it takes, without a scene of your own. `--glb` writes a file for games, the web and other programs, with the grain, wear and relief of its materials baked into pictures, so it looks the same there: paint no textures of your own for it. Wood runs along the longest side of each part by itself; `o['grain'] = 1` (along x), 2 (y) or 0 (up) changes that. `model.export()` writes FBX, OBJ, STL (for printing: one closed body, use `fuse`) and USD. Moving parts: `group()` them round their hinge, then turn the handle with `cine.key`.
"""

EDIT = """\
# Editing and finishing like a studio

`python KIT/kit.py guide edit` prints this; `kit.py help post` and `kit.py help desk` list every tool. All of it runs in an editing script with `kit.py run film.py`. The person's own files are never changed.

## A finished film first

`python KIT/kit.py reel raw --voice memo.wav --say "What is said." --out reel.mp4` (or `talk` for somebody who speaks to the camera) makes the whole film in about a minute: it splits, repairs and matches the shots, cuts on the speech, cleans the voice, adds music and live captions, checks itself and writes a sheet of pictures. Run it as soon as you know what is said (`read_audio`; correct odd words by sense). It finds the times of the words by itself, so no speech recogniser is needed. **That film is the delivery.** Then change what is clearly wrong or what the person asked for beyond it, one thing at a time, for at most three rounds. `kit.py example reel` prints the edit, to copy when it must become something else. What follows is for that.

## The order professionals work in

1. **Watch and log.** `kit.py brief clip.mp4 study` for each source: look at the sheets, write down the good parts with times. Listen in numbers: `desk.measure(desk.load('clip.mp4'))`.
2. **Line up.** Several cameras or a separate recorder: `desk.sync('camera.mp4', 'recorder.wav')`; a whole talk: `desk.cameras([...])`.
3. **Cut for sense**, with raw pictures: story first. `desk.talking()` finds the speech, `desk.jumpcut(film, 'talk.mp4', zoom=.05)` drops the pauses. Let the sound of the next shot begin 0.3-0.6 s before its picture (a J-cut): add that sound to the Mix earlier.
4. **Repair pictures**: steady, denoise, size. Then **match** all shots of one scene to its best one, then give the whole film one **grade**.
5. **Sound**: repair and level voices (`desk.voice`), then places, effects, music, then the mix.
6. **Words**: names, captions, titles.
7. **Check and deliver** for the place it goes to.

## Pictures: post.Clip

```python
from post import Clip, Words, scopes, follow, wall
from edit import *
import desk

hero = Clip('raw.mp4', start=12, length=4).steady().denoise(.4)
print(scopes('raw.mp4', 'scopes.png'))                        # what is clipped, cast, flat; then open the picture
hero.grade('film print', exposure=.2, shadows=.15, amount=.8).save('01.mkv')
Clip('phone.mp4', 3, 5).match('01.mkv').save('02.mkv')         # now both look like one camera

spot = follow('01.mkv', .52, .40, size=.08)                    # a point with a clear pattern; read spot.lost
Clip('01.mkv').blur(.02, inside=Clip('01.mkv').window(w=.12, h=.2, track=spot)).save('hidden.mkv')

film = Film(1920, 1080, 24)
film.shot('01.mkv', 4); film.shot('02.mkv', 5, into='dissolve')
```

| To do | Tool |
|---|---|
| Colour of everything | `grade(look, exposure, contrast, temperature, tint, saturation, vibrance, blacks, shadows, highlights, whites, lift, gamma, gain, shadow_tint, light_tint, curve)` |
| One colour only: bluer sky, calmer leaves, better skin | `grade(only='sky', saturation=1.3)`, `only='skin'`, `hue=` turns it |
| One place only: brighten a face, darken the edges | `grade(exposure=.5, inside=clip.window(.5, .4, .25, .4))`, `outside=True`, `track=` |
| Two cameras alike | `match('other.mkv')`; any `.cube` file with `lut()` |
| Green or blue screen | `key('background.mp4')`; keeps hair. Then `match` or `grade` the subject to the new light, blur the background a little, and give both the same grain |
| Shake, grain, pumping light | `steady()`, `denoise()`, `deflicker()` |
| Slow motion, speed changes | `slow(.5)`, `ramp((0, 1), (1, 1), (1.3, .3), (2.2, .3), (2.6, 1.5))`, `freeze(1.2, .8)`, `reverse()` |
| Tall from wide | `reframe(1080, 1920)` follows the subject; `size(1080, 1920, 'whole')` keeps everything over a blur |
| Several pictures | `beside('face.mp4')`, `wall([...], 'grid.mkv')`, `pin('label.png', track)` |
| Moods | `effect('glow' | 'halation' | 'split' | 'vhs' | 'old film' | 'tilt shift' | 'trails' | 'zoom blur' | 'leak', amount, at, length)`: seldom, and for a reason |

Rules of thumb: skin sits near hue 55 whatever the person's colour; if `scopes` says it does not, repair that before any look. Blacks near 0.01-0.03, whites below 0.95. A look at `amount=.6` is usually better than at 1. Stills before and after, side by side, at full size: is it better, or only different?

## Words: post.Words

`Words(1080, 1920).live(lines, 'pop').burn('film.mp4', 'done.mp4')`: captions that light up word by word (`pop`, `karaoke`, `clean`, `bold`, `soft`), for `lines` from `create_speech`, `read_audio` or `desk.timed(text, 'voice.wav')`, which finds the time of every word. `strap('Name', 'What they do', at, length)`, `count(0, 1250000, form='${:,.0f}')`, `typed(...)`, `letters('TITLE')`, `credits(['Directed by|Name', ...])`. On phones 85 % watch without sound: caption anything spoken, big, in the lower middle, clear of the buttons at the bottom and right.

## Sound: desk

```python
talk = desk.voice(desk.load('talk.mp4'), 'podcast')            # measures first, repairs only what is wrong, then levels
mix = Mix(film.at)
mix.add(talk, 0, bus='voice'); mix.add(place('street', film.at), 0, .3, bus='place'); mix.add(song, 0, .5, bus='music')
film.save('film.mp4', mix.save('mix.wav'))                     # the music makes room for the voice by itself
desk.deliver(desk.load('mix.wav', mono=False), 'podcast.mp3', 'podcast')
```

| Heard or measured | Tool |
|---|---|
| Hiss, fan, traffic / hum / clicks / distortion | `denoise(x, .85)` / `dehum` / `declick` / `declip` |
| Sharp s / loud and quiet sentences / noisy pauses | `deess` / `ride` / `gate` |
| Muddy, boxy, dull, thin | `eq(x, (300, -3), (3000, 2), (11000, 2), low=80)` |
| Two microphones that differ | `match(x, like)` |
| A master that falls apart | `bands`, then `sound.limit`, then `deliver` |
| Heard through a phone, a wall, water, in a dream | `through(x, 'phone')` |
| Too long, or another pitch | `stretch(x, speed=1.06, pitch=0)` |
| Files for a mixer or a dubbed version | `stems(mix, 'stems')` |

Loudness: YouTube and the web -14 LUFS, podcasts -16, European television -23, American -24, cinema -27; `deliver` measures and hits them. Never boost what is broken: repair, then level, then tone, then loudness.

## Cutting that works

Cut on movement, on a look, on a word, on a beat, never at random; every cut shows something new. Hold a wide shot longer than a close one. Two shots of the same thing differ clearly in size or angle, or they jump. Vary the rhythm: three short ones make the long one that follows strong. Leave a second of silence before the most important moment. Open with the best picture, and end one beat earlier than feels safe.
"""

PAINT = """\
# Pictures and clips at the level of a photograph or a painted film

`python KIT/kit.py guide paint` prints this. `paint` and `animate` run two free models on this computer (`kit.py get painter` once, 18.4 GB: ask first; an NVIDIA card with 2 GB free is enough, up to 4 are used).

**A whole film: `kit.py story film.json`.** Write who, what is seen, what moves, what is heard, and it does every step below, in the right order; `kit.py story` alone prints the form. Run it in the background, look once at the sheet it makes, change what is wrong and run it again. The steps below are for single pictures and special shots.

## Why both, 3D and the painter

The 3D scene decides camera, pose, place, light and who is who, and keeps them the same from shot to shot. The painter gives what geometry never will: living skin, single hairs, cloth, brushwork, designed places. So:

1. Build the shot and render one still: `kit.py still scene.py SHOT 1`. No titles in it: the painter would paint them too.
2. `kit.py paint "..." --from still.png --out shot1.png --seed 7`. Say first what stays ("the same woman, pose, camera and street as image 1"), then what it becomes. Look at it with `read_image`; another `--seed` gives another try in seconds. `--size 3840x2160` gives real 4K in about a minute; `kit.py enlarge` brings any picture or film there.
3. The same people in the next shot: give their first painted picture as a second `--from` and write "the woman of image 2".
4. `kit.py animate shot1.png "what moves" --seconds 3 --out shot1.mp4`: name one or two movements of the person, one of the surroundings, one of the camera. First `--quick`: three seconds take about two minutes, a little soft. The same words, seconds and `--seed` without it give the same movement in full quality (about four minutes; more with `--size 3840x2160`). Five seconds are the most. Movement drifts in long clips: cut more, as films do.
5. Sound decides whether a picture is believed. `kit.py get sounds` once (12.2 GB: ask first), then `kit.py hear "soft shoes on a stone pavement, dry leaves, close" --seconds 6 --out steps.wav` for each thing that is seen to move, `--wide` for the place itself, and `kit.py score "tender ballad, solo bansuri, warm strings, slow, studio recording" --seconds 40 --out music.wav`. In a script: `sound.heard(...)`, `sound.composed(...)`. Always a place, then the near things, then music under both.
6. Cut with `edits.reel`, or `edit.Film` with `post.Clip(...).size(1920, 1080)`; sound and titles come here.

## Words that work

Subject and action, then place, then light, then medium: "85 mm photograph, natural skin with visible pores, fine hair in backlight", or "hand-painted animated film, soft gouache, thin brown contour lines, warm lamplight, paper grain". Describe the medium, never the name of a studio, a living artist or a real person. Name what matters twice in different words; what is not named is made up. Hands, writing and the number of things go wrong most: look at them first, or let `kit.py look picture.png "How many oars are visible?"` count; "what is wrong here?" gets only praise.

Several pictures at once load the models once: `kit.py paint --jobs jobs.json` with `[{"prompt": "...", "refs": ["still.png"], "out": "a.png", "seed": 7}, ...]`; the same for `animate` with `image`, `prompt`, `out`, `seconds`.

A real person's picture is painted or animated only with their consent, never undressed, never to deceive, and never a public figure. Say that a film was made with these models when somebody asks.
"""
