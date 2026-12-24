---
description: "Bundled video studio skill: 3D scenes in Blender, original music and sound, and film editing with FFmpeg."
kind: "package-reference"
---

# @hackdevcode/dsh-skill-cinematic

## Summary

The catalog lists one `video-studio` skill. Its instructions load on demand and teach an agent to make any video: study a reference, write a shot list, build scenes, look at stills, render, score, cut and test. Loading it also unpacks a kit of Python scripts that does the technical part.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

Ask an agent for a video, an animation, a render or a soundtrack, or type `/video-studio`. 3D needs [Blender](https://www.blender.org) 4.5 LTS or later, sound and editing need FFmpeg; the skill checks and asks before anything is installed. The base of the Web and desktop apps mounts it.

| Option | Default | Meaning |
|---|---|---|
| `kitRoot` | `<home>/skill-kits/video-studio` | Absolute folder that receives the scripts. |

A desktop app packaged with the library brings ten finished people and 82 scans, 1.14 GB in `resources/video-library`: skies, grounds, walls, floors, trees, plants, rocks, house fronts, furniture and small things. They work offline and are only read. More comes from [Poly Haven](https://polyhaven.com), CC0: the skill tells an agent to name the assets with their size and to ask before `get ... --yes` fetches them. A stopped download goes on where it broke off, and every file is checked against its published checksum. What is fetched stays in `<home>/skill-kits/library` and wins over a scan of the same name from the app.

| Command | What it does |
|---|---|
| `python kit.py have` | Lists what scenes can use at once, by kind |
| `python kit.py find model fern` | Searches Poly Haven's list; marks what is `here`, else gives the size |
| `python kit.py get NAME ... [4k] [--yes]` | Says the total size; with `--yes`, fetches |

| Variable | Meaning |
|---|---|
| `STUDIO_LIBRARY` | Another folder for what is fetched |
| `STUDIO_BUNDLE` | Another folder for what came with the app; it is only read |

Films are rendered in Full HD on the graphics card (NVIDIA, AMD, Intel or Apple) and encoded on it when it can; a computer without one works, 10 to 30 times slower. Draft frames are only for judging stills, and the editor and the final test reject films made from them.

### Drawn and painted films

Ask for a hand-drawn, anime or storybook film, or for a collage of painted cut-outs. The kit draws these itself, with nothing to download beyond the people and scans it already uses; no image or video service takes part. `python kit.py help drawn` and `python kit.py help collage` explain each style, and `evening`, `glance`, `umbrella` and `cutouts` are examples to start from. The characters, places and stories are its own: the skill tells an agent to follow the craft of a named studio or film, never its figures, pictures or lyrics.

The kit also works by hand: `python kit.py doctor`, `python kit.py help`, `python kit.py still scene.py SHOT`.

<a id="understand-the-implementation"></a>
## Understand the implementation

A packaged app keeps its resources inside one archive that Python and Blender cannot open, so loading the skill writes the scripts to a real folder. A script that already matches is left alone, and each new one appears complete, also when several sessions or apps load the skill at once. `bundle.json` beside the scripts names the app's library. A development checkout or npm install that shares the folder keeps that note, and it is dropped once the installation is gone. A script that cannot be written fails the load with a `SkillError` that names the file.

| File | Role |
|---|---|
| [assets/video-studio/SKILL.md](assets/video-studio/SKILL.md) | The instructions |
| [kit.py](assets/video-studio/kit.py), [run.py](assets/video-studio/run.py) | One command: finds Blender and a Python with numpy, renders shots by name, resumes stopped renders, lists the building blocks |
| [cine.py](assets/video-studio/cine.py) | Shapes, scattering, materials, architecture, faces, moving effects, light, lens, exposure |
| [world.py](assets/video-studio/world.py) | Sky, weather, land, plants, sea, towns, rooms, furniture, planets, people, letters and charts |
| [places.py](assets/video-studio/places.py) | Whole places from scans: streets, shops, rooms, a kitchen, a coast, with wear and clutter |
| [people.py](assets/video-studio/people.py), [hair.py](assets/video-studio/hair.py) | The cast: skin, eyes, clothes as simulated cloth, faces that act and speak, hair that is grown and swings |
| [motion.py](assets/video-studio/motion.py), `moves.npz` | Recorded human motion fitted to the cast, with feet that stand still on the ground, and gestures that follow a voice |
| [drawn.py](assets/video-studio/drawn.py) | Hand-drawn films: the cast with inked lines, flat shades, drawn faces and hair in locks, before places that become paintings |
| [collage.py](assets/video-studio/collage.py) | Films of painted cut-outs: a table with layers, shadows, a camera that looks through them, props and flashes |
| [paint.py](assets/video-studio/paint.py), [letters.py](assets/video-studio/letters.py), `kalam.ttf` | Brushes, paper, glow and pen lines on arrays; lettering in any script, by hand with the Kalam font |
| [examples.py](assets/video-studio/examples.py) | Tested scenes to start from |
| [library.py](assets/video-studio/library.py) | Scanned plants, furniture, materials and skies: those that came with the app, and those fetched from Poly Haven on request |
| [sound.py](assets/video-studio/sound.py) | Instruments, music in 19 styles, places, effects, voices and the mix |
| [edit.py](assets/video-studio/edit.py) | Shot-by-shot analysis, beats, cuts, transitions, titles, captions, grades and a final test |

## Rebuild the people and moves

The people are made once, by a developer, and shipped as plain Blender files, so nobody needs an add-on and every Blender from 4.5 LTS on can open them.

```sh
blender --background --python tools/cast.py -- .hackdev/assets/cast        # needs the MPFB add-on and MakeHuman's CC0 asset packs; use the oldest supported Blender
python tools/moves.py <folder of BVH files> assets/video-studio/moves.npz  # recordings from the CMU Motion Capture Database
python tools/bundle.py .hackdev/assets [release folder]                    # what the installer takes along
```

`tools/bundle.py` holds the list of scans, needs all of them in `.hackdev/assets/polyhaven`, and refuses a result over 1.5 GB. [Desktop packaging](../../../apps/desktop/packaging/README.md) copies `.hackdev/assets/bundle` when it exists. With a release folder it also writes `video-studio-cast.zip` and prints the size and checksum that `CAST` in `library.py` needs. The motion data was obtained from [mocap.cs.cmu.edu](http://mocap.cs.cmu.edu), created with funding from NSF EIA-0196217. People and clothes come from [MakeHuman](https://static.makehumancommunity.org)'s CC0 packs. The handwriting is [Kalam](https://github.com/google/fonts/tree/main/ofl/kalam) by the Indian Type Foundry, under the SIL Open Font License beside it. `crisp.npz`, which enlarges films, is realesr-general-x4v3 from [Real-ESRGAN](https://github.com/xinntao/Real-ESRGAN) by Xintao Wang, its two published forms averaged, under the BSD 3-Clause licence beside it.

<a id="model-experience"></a>
## Model Experience

### Video studio skill

#### What the model sees

One line in the skill catalog, and the instructions with the kit's folder once the skill is loaded:

##### Kit folder

```markdown
`KIT` is `<home>/skill-kits/video-studio`. Quote it if it holds spaces.
```

#### Token effect

About 65 tokens in the catalog; about 3,000 when loaded. `kit.py help <word>` prints only matching blocks, so the whole list (about 8,000 tokens) is rarely read.

#### KV Cache effect

The catalog line is fixed, and the instructions arrive as a tool result behind the conversation.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- People do not touch each other, and a person's outfit is fixed; only in drawn films do they hold things. Fur, animals and fights need animated models or a video-generation service.
- `get cast` has no download yet and says so: until `CAST` in `library.py` names a published file, the ten people come only with a desktop app packaged with the library.
- An AppImage mounts its library at a new place on every start, so the kit finds it again only after the skill is loaded once more.
- Drawn people share one way of drawing a face, with five kinds of features; clothes keep the cut of the photographed outfit. Drawn animals and crowds are not there.
- Splashing water and thick smoke need a Blender simulation the kit does not set up.
- Nobody listens to the sound: the kit measures loudness, peaks and timing.
