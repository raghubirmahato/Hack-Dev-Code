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

Ask an agent for a video, an animation, a render or a soundtrack, or type `/video-studio`. 3D needs [Blender](https://www.blender.org) 4.2 or later, sound and editing need FFmpeg; the skill checks and asks before anything is installed. The base of the Web and desktop apps mounts it.

| Option | Default | Meaning |
|---|---|---|
| `kitRoot` | `<home>/skill-kits/video-studio` | Absolute folder that receives the scripts. |

Scanned assets come from [Poly Haven](https://polyhaven.com) and Blender's Human Base Meshes, both CC0. The skill tells an agent to name them with their size and to ask before `get ... --yes` fetches them; they stay in `<home>/skill-kits/library` (`STUDIO_LIBRARY` names another folder).

Films are rendered in Full HD on the graphics card (NVIDIA, AMD, Intel or Apple) and encoded on it when it can; a computer without one works, 10 to 30 times slower. Draft frames are only for judging stills, and the editor and the final test reject films made from them.

The kit also works by hand: `python kit.py doctor`, `python kit.py help`, `python kit.py still scene.py SHOT`.

<a id="understand-the-implementation"></a>
## Understand the implementation

A packaged app keeps its resources inside one archive that Python and Blender cannot open, so loading the skill writes the scripts to a real folder. A script that already matches is left alone.

| File | Role |
|---|---|
| [assets/video-studio/SKILL.md](assets/video-studio/SKILL.md) | The instructions |
| [kit.py](assets/video-studio/kit.py), [run.py](assets/video-studio/run.py) | One command: finds Blender and a Python with numpy, renders shots by name, resumes stopped renders, lists the building blocks |
| [cine.py](assets/video-studio/cine.py) | Shapes, scattering, materials, architecture, faces, moving effects, light, lens, exposure |
| [world.py](assets/video-studio/world.py) | Sky, weather, land, plants, sea, towns, rooms, furniture, planets, people, letters and charts |
| [people.py](assets/video-studio/people.py) | People with anatomy, a skeleton, grown hair and simulated clothes |
| [examples.py](assets/video-studio/examples.py) | Tested scenes to start from |
| [library.py](assets/video-studio/library.py) | Scanned plants, furniture, materials and skies from Poly Haven, fetched on request, checked and kept |
| [sound.py](assets/video-studio/sound.py) | Instruments, music in 18 styles, places, effects, voices and the mix |
| [edit.py](assets/video-studio/edit.py) | Shot-by-shot analysis, beats, cuts, transitions, titles, captions, grades and a final test |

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

About 65 tokens in the catalog; about 2,700 when loaded. `kit.py help <word>` prints only matching blocks, so the whole list (about 8,000 tokens) is rarely read.

#### KV Cache effect

The catalog line is fixed, and the instructions arrive as a tool result behind the conversation.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Faces do not speak or act, and shoes and hands do not hold up in close-ups; fur, animals and fighting cloth need animated models or a video-generation service.
- Splashing water and thick smoke need a Blender simulation the kit does not set up.
- Nobody listens to the sound: the kit measures loudness, peaks and timing.
