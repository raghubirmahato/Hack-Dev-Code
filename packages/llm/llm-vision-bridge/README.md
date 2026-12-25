---
description: "Describes images for text-only models through a vision model the installation already has."
kind: "package-reference"
---

# @hackdevcode/dsh-llm-vision-bridge

## Summary

This plugin gives text-only models sight. When a request with images goes to a model whose route accepts text only, the LLM runtime asks this plugin to describe each image. It asks a vision-capable model the installation already has, and the text-only model receives that description. The base bundle mounts it, so it needs no setup.

The `view_page` tool shows a web page the model made at desktop and phone width, with its errors. It also adds the `inspect_image` and `compare_images` tools and the `visual-reproduction` skill for rebuilding what an image shows. Colours and match scores are measured from the pixels locally, so they are exact even when no vision route answers.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Nothing to enable: the base bundle mounts `llm-vision-bridge`. Without configuration it looks through the installed providers for models whose catalog says they accept images, trying the text-only call's own provider first and never the text-only model itself. To choose the describing model, use **Settings → Models → Images for text-only models** (Automatic, a specific model, OCR only, or Off, plus the OCR fallback switch); the choice applies to the next image without a restart. The same fields can be set in the profile patch:

```yaml
- id: llm-vision-bridge
  config:
    provider: openrouter
    model: qwen/qwen2.5-vl-72b-instruct
```

| Option | Default | Meaning |
|---|---|---|
| `provider`, `model` | `''` | The vision route tried first; empty for none. Live setting. |
| `autoSelect` | `true` | Also try discovered vision models when none is configured or it fails. Live setting. |
| `maxTokens` | `1200` | Most tokens one description may use. |
| `ocr` | `true` | Read an image's text on this computer: beside the model's view of a screen or page, and alone when no vision model can describe the image. Live setting. |
| `descriptionDir` | `''` | Directory that keeps vision model descriptions and the handles of shown images across restarts; empty uses `vision-descriptions` in the Hack Dev Code home, `off` keeps them in memory only. |

A screen or page with at least four lines of text is seen in two parts. Its text and the centre of every line are read on this computer, which takes about 0.05 seconds and is exact for printed text, and a vision model adds in at most 120 words what the list cannot show: what it is, which texts are buttons or fields, what is selected, and icons. Before any model is asked, the pixels themselves are read: buttons, fields and highlighted items with their colours, tables with the centre of every row and column, areas of one colour, and icons without text. Small print is read a second time at twice the size. When that explains the screen, no vision model is asked at all. A route that has not begun to answer after 4 seconds gets company from the next one, the first answer wins, and after 15 seconds the texts are given alone or with what the model has written so far. A screen of which at most 6% differs from one of the last six needs no model: its meaning is reused with the area and the texts that changed.

Every other image is described in full. Each description asks for what an agent acting on or recreating the image needs, with positions in that image's pixels:
- what the image is;
- all readable text, verbatim;
- the layout;
- the interactive elements, with their labels, state and approximate centre;
- for a photo or render, the subjects, materials, lighting and camera;
- errors and highlights.

The image's main colours, measured from its pixels, are added on one line. A route that has not begun to answer after 4 seconds gets company from the next one, at most three per image; the first answer is used at once, and routes that were fast are asked first from then on. Speed costs no accuracy: the route of first choice always finishes in the background, and its description takes the place of a quicker one. After 20 seconds the text-only model gets what has been written so far, or a note that the description follows; the full description is finished in the background for at most 3 minutes and then takes its place. A route that fails is reported in the log and the next one is asked at once; when none works the plugin reads the image's text locally with OCR: the OCR engine built into Windows 10 and 11, or `tesseract` on Linux and macOS when it is installed (`sudo apt install tesseract-ocr`, `brew install tesseract`). Without OCR either, the image keeps its placeholder and the conversation continues.

### Look closer: `inspect_image` and `compare_images`

Both tools are registered while an attachment store and a filesystem are mounted, and both work on text-only routes. An image is named by a file path, or by the `sha256:` handle shown in a description header for any of the last 512 images this host has described or inspected, including before a restart when `descriptionDir` is not `off`: a pasted picture, a screenshot, a `read_video` frame or a zoomed region. Files in formats the attachment store does not take, such as TIFF, BMP, AVIF and SVG, are converted to PNG first.

- **`inspect_image`** sends one to eight images and an optional `question` to a vision route. The calling model's own route is tried first when it accepts images, then the configured and discovered routes. `focus` chooses the instructions:

  | Focus | What it asks for |
  |---|---|
  | `ui` | Every interactive element, with its state and its centre and size in pixels. |
  | `text` | A verbatim transcription; tables as Markdown. Printed text without a question is read on this computer in a moment; code and other text with many signs goes to the model. |
  | `3d` | A reproduction brief: objects as simple forms with sizes in metres, PBR materials, lights (azimuth, elevation, kelvin), camera (focal length, height, tilt) and finish. |
  | `design` | A page spec: grid, sections in pixels, typography, `#rrggbb` colours, component styles and spacing. |
  | `chart` | The values as a table. |
  | `motion` | What changes across several frames in order. This is the default for several images without a question. |

  `region: [x, y, width, height]` cuts that part of one image and enlarges its long side to 1280 px before sending it. The result says how to map positions back to the original. Every result ends with the measured size, main colours, brightness, saturation, edge density and the average colour of each ninth of the image. When no route answers, it gives the measurements and, for one image, its OCR text.
- **`compare_images`** compares a `candidate` (a render or a rebuilt page) with a `reference`. Both are scaled to the same square, 96 pixels a side unless `resolution` (32 to 1024) asks for more, then three things are measured:
  - a structure score: brightness SSIM over 8-pixel windows;
  - a colour score: 100 minus the mean channel difference;
  - their weighted overall score, out of 100.

  It names each ninth of the image that differs: brighter or darker, more or less saturated, a hue shift (named), or a warmer or cooler tint on near-grey surfaces. It also notes a different aspect ratio. A vision route then lists the differences, the most important first, each with a concrete fix in numbers, for the `3d`, `design`, `ui` or `general` focus. The measured `score` is also returned as a structured field, so a loop can stop when it no longer improves. A difference image, the reference in light grey with the differing pixels in red (stronger where they differ more), is stored as an image attachment in the reference's shape, at least 256 pixels on its longest side; the result names its handle and the share of pixels that differ, so a model can open it with `inspect_image`. The vision route is not sent it.

- **`view_page`** opens an HTML file or a localhost address in an installed Chrome, Edge or Chromium, invisibly and with a throwaway profile, and returns pictures at 1280 and 390 pixels (or up to three `widths`), with the page cut every 1,600 pixels into columns that stand side by side, so that text stays readable. After a `script` only the visible part is shown unless `pictures` asks for the whole `page`. It names script and console errors, files that did not load, elements wider than the screen and a missing phone setting. An optional `script` runs in the page first, to try a filter or a form, and its last value is returned. Pages on other computers are refused; the browser tools open those.

The `visual-reproduction` skill is registered while a skill registry is mounted. It tells a model how to analyse a website or screen visually, read a video's motion, and rebuild a photo as a photoreal 3D render (Blender's Cycles renderer, real-world sizes, Principled BSDF materials, sRGB-to-linear colour conversion) or a design as a web page. In each case it runs a loop of inspect, build, render, `compare_images` and fix until the score stops improving.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The LLM runtime owns the decision: at adapter dispatch, when the exact model's `inputModalities` lacks `image` (or, while a describer is registered, does not declare its input at all), it projects every image to text (`projectImagesForTextModel`) and, when a describer is registered through `ctx.llm.registerImageDescriber()`, uses that describer's text for each distinct attachment. This package registers the describer for the lifetime of its fiber. While it is registered, `ctx.llm.describesImages()` is true and every image admission point accepts images for a text-only route: pasted prompt images, subagent messages, `read_image`, `read_video`, `office_render`, computer-use screenshots, MCP tool images and ACP prompts. A description is one ordinary `ctx.llm.stream()` call to the vision route with the purpose `image-description`, so retries, keys and attribution follow the route's own settings. Descriptions are kept per attachment id (up to 256 in memory), so the same image produces the same text on every later request; a miss or failure is not kept, so the next request tries again. A vision model description is also written to `descriptionDir`, one small JSON file per image named by a hash of its content-addressed attachment id and of the description prompt, written to a temporary file and renamed into place; a restarted host reads it before asking a vision model, and a changed prompt starts a fresh set. Text read with OCR is never written there, so a vision route that becomes available later can replace it. A store that cannot be read or written is reported and only costs a fresh description. An `AsyncLocalStorage` marks the images being described, so a route that turns out to be text-only cannot make a description wait on itself. Discovered routes are forgotten when adapters or models change. The OCR fallback reads the image file the attachment store keeps (`imageHostPath`); on Windows one PowerShell process, started with the first image and stopped after two idle minutes or with the plugin, loads `Windows.Media.Ocr` once and then takes image paths on its standard input as base64 data, never as script text (about 15 ms per image after the first instead of about 380 ms for a new process); a request that takes over 30 seconds replaces that process, and elsewhere it runs `tesseract <file> -`. A missing `tesseract` means no OCR; any other OCR failure is logged and the placeholder stays. Recognized text is bounded to 8000 characters.

The measurements (`src/analysis.ts`) decode with Sharp, flattened on white. The palette works on a copy that fits 160 px: pixels are grouped into 4-bit-per-channel bins, and each bin within a colour distance of 28 of a larger group is merged into it. At most six colours are kept, each over 2% of the image. A comparison scales both images to a `resolution`-sided square, 96 by default. The describer remembers up to 512 images by handle. With a `descriptionDir`, it also keeps their references (attachment id, media type, size and dimensions, never the display name) in `seen-images.json` there; the list is read on the first handle lookup, merged behind the images seen since the start, and rewritten whole after each change, one write at a time. A question sent with `inspect_image` or `compare_images` is an `image-description` call too, and is bounded per focus: 1200 to 2400 tokens, 1600 for a comparison.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [dsh-llm](../llm/README.md) — the runtime, `projectImagesForTextModel`, and the `registerImageDescriber` contract.
- [Platform plan](../../../docs/platform-plan.md) — the vision track this package starts.
- [tool-video](../../media/tool-video/README.md) — `read_video`, whose keyframes this package describes for text-only models.

-----

<a id="model-experience"></a>
## Model Experience

### Image described for a text-only model

#### What the model sees

Each image in a request to a text-only route becomes one text block in place of the image, holding a vision model's description. The description covers what the image is, readable text verbatim, layout, interactive elements and errors.

##### Described image

```markdown
[image sha256:1a2b3c4d5e6f7081, 1280x800, described for this text-only model]
A screenshot of VS Code with a terminal panel showing three failing tests.
[end of image description]
```

#### Token effect

One call to the vision model per distinct image, kept across restarts in `descriptionDir`, counted on that route and bounded by `maxTokens` (900 by default). The text-only request carries the description (usually a few hundred tokens) instead of the image.

#### KV Cache effect

Descriptions are kept per attachment, so later requests of a conversation repeat identical text and the text-only provider's prompt cache keeps hitting. A restarted host reads the kept description, so the prefix stays identical across restarts too; only text read with OCR, and descriptions written before a prompt change, are produced again.

### Image read with local OCR

#### What the model sees

When no vision route works, the block holds what this computer reads from the pixels: the image size, then each line with the part of the image it is in (a three-by-three grid from `top-left` to `bottom-right`) and its centre point in image pixels. A line of two to eight words, such as a menu bar, also lists each word's centre. A text inside a button, field or highlighted strip says so, with the colours; the cells of a table are joined into rows, with the centres of its rows and columns; areas of one colour and icons without text follow. The boxes come from the Windows OCR process, or from tesseract's TSV output. When no text is found the model is told so; with no OCR either it sees the existing placeholder, `[image omitted because this model accepts text only; attachment sha256:1a2b3c4d5e6f7081]`.

##### OCR text

```markdown
Read on this computer from the pixels. Texts, positions, controls, colours and icon counts are measured, so there is no need to check them with a script; a single letter may be misread.
1280x800 px; each line with the part of the image it is in and its centre (x, y) in pixels:
[top-left @(214,96)] Save changes to report.docx? (words: Save@(66,96) changes@(140,96) to@(196,96) report.docx?@(290,96))
[bottom-right @(1046,742)] Save {button, fill #2563eb, text #ffffff}
Table; column centres x 120, 340; row centres y 300, 332:
| Name | Size |
| report.docx | 24 KB |
Icons and pictures without text: 24x24 @(1240,40) mostly #6b7280
```

#### Token effect

No model call: OCR runs locally. The text, with the size line and a region label of a few tokens per line, is bounded to 8000 characters per image.

#### KV Cache effect

OCR of the same file gives the same text, and the result is kept per attachment like a description, so the prefix stays stable across the conversation.

### Image inspected or compared on request

#### What the model sees

`view_page` returns, for each screen, a few lines of text (the page's height, what the script returned, what is wrong) and one or two pictures. `inspect_image` returns one text result: the images it sent, with their handles; for a region, how its positions map to the original; the vision route's answer, labelled with the route and focus; and the measurements. `compare_images` returns, in order, the measured scores, the regions that differ, the vision route's list of differences and fixes, and both images' measurements.

##### Inspected region

```markdown
Images: 1. sha256:5e6f7a8b9c0d1e2f sha256:5e6f7a8b9c0d1e2f (region of /work/reference.png)
Zoomed into 0,0 400x300 of sha256:1a2b3c4d5e6f7081 /work/reference.png (1600x1200), enlarged to 1280x960; a position (x, y) in the answer is (0 + x*0.313, 0 + y*0.313) in the original.
Answer from openrouter/qwen/qwen2.5-vl-72b-instruct (focus 3d):
1. Scene: a product shot of a ceramic mug on a wooden table, photoreal, 4:3.
...
Measured on this computer from the pixels (exact):
1280x960 px; main colours #f2efe9 48%, #8b5a2b 31%, #2b2b2b 9%.
Brightness 71%, saturation 22%, detail (edge pixels) 6%.
Average colour by region: top-left #f3f0ea, top #f1eee8, ...
```

##### Comparison

```markdown
Reference: sha256:1a2b3c4d5e6f7081 /work/reference.png; candidate: sha256:9c0d1e2f3a4b5c6d /work/render.png.
Measured match: overall 82.4/100 (structure 79.0, colour 87.5).
- bottom: differs 14% (reference #8b5a2b, candidate #a06a3a); candidate is brighter by 7%
- top-right: differs 9% (reference #f3f0ea, candidate #dfe6f0); candidate is cooler tint
Differences from openrouter/qwen/qwen2.5-vl-72b-instruct (focus 3d):
1. The key light is too high: lower it from about 60 to 35 degrees elevation.
...
Score: 80
Reference measured:
...
```

#### Token effect

One vision call per tool call, counted on the answering route: up to 2400 tokens for the `3d`, `design` and `text` briefs, 1200 to 1600 for the other focuses, and 1600 for a comparison. The calling model's result is that answer plus a few hundred tokens of measurements. When no route answers, there is no model call and the result holds the measurements only.

#### KV Cache effect

A tool result is ordinary history: it enters once and repeats unchanged in later requests. Zoomed regions are new attachments; a text-only route sees their description only through the tool result.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Without a vision model, pictures are only boxes.** Words, controls, tables, colours and the place and size of icons are known; what an icon or a photo shows is not. On test screens all 24 buttons, 6 fields and 12 icons and 57 of 60 table cells were found.
- **tesseract is optional on Linux and macOS** — without it and without a vision model, images stay placeholders.
- **Admission does not know whether a description will succeed** — while this plugin is mounted every image is admitted for a text-only route; when no vision route answers and OCR is off or reads nothing useful, the model receives the placeholder or the OCR note instead.
- **Kept descriptions are never pruned** — each kept description is one small file (usually under 2 KB) in `descriptionDir`; deleting the directory only costs fresh descriptions.
- **Motion only on request.** Video reaches this package as keyframes from `read_video`, and each frame is described on its own. A model reads the motion between frames by passing the frames' handles to `inspect_image` (`focus: motion`).
- **Handles need the stored image.** A kept handle names the image only while the attachment store still holds it; once the store has removed the image, a model passes its file path.
- **Measured scores are coarse by default.** At the default 96x96 the comparison follows overall shape, colour and light, not fine texture; raise `resolution`, or use `inspect_image` with `region`, to compare small details.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
