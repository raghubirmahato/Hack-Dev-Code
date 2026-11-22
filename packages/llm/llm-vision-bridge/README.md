---
description: "Describes images for text-only models through a vision model the installation already has."
kind: "package-reference"
---

# @hackdevcode/dsh-llm-vision-bridge

## Summary

This plugin gives text-only models sight. When a request with images (a pasted picture, a desktop or browser screenshot) goes to a model whose route accepts text only, the LLM runtime asks this plugin to describe each image. The plugin asks a vision-capable model the installation already has and the text-only model receives that description instead of a bare "image omitted" placeholder. The base bundle mounts it, so it works without setup whenever any configured provider offers a model that accepts images.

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
| `maxTokens` | `900` | Most tokens one description may use. |
| `ocr` | `true` | Read the image's text on this computer when no vision model can describe it. Live setting. |
| `descriptionDir` | `''` | Directory that keeps vision model descriptions across restarts; empty uses `vision-descriptions` in the Hack Dev Code home, `off` keeps them in memory only. |

Each description asks for what an agent acting on a screen needs: what the image is, all readable text verbatim, the layout, interactive elements with their labels and state, and errors or highlights. A route that fails is reported in the log and the next one is tried, at most three per image; when none works the plugin reads the image's text locally with OCR: the OCR engine built into Windows 10 and 11, or `tesseract` on Linux and macOS when it is installed (`sudo apt install tesseract-ocr`, `brew install tesseract`). Without OCR either, the image keeps its placeholder and the conversation continues.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The LLM runtime owns the decision: at adapter dispatch, when the exact model's `inputModalities` lacks `image` (or, while a describer is registered, does not declare its input at all), it projects every image to text (`projectImagesForTextModel`) and, when a describer is registered through `ctx.llm.registerImageDescriber()`, uses that describer's text for each distinct attachment. This package registers the describer for the lifetime of its fiber. While it is registered, `ctx.llm.describesImages()` is true and every image admission point accepts images for a text-only route: pasted prompt images, subagent messages, `read_image`, `read_video`, `office_render`, computer-use screenshots, MCP tool images and ACP prompts. A description is one ordinary `ctx.llm.stream()` call to the vision route with the purpose `image-description`, so retries, keys and attribution follow the route's own settings. Descriptions are kept per attachment id (up to 256 in memory), so the same image produces the same text on every later request; a miss or failure is not kept, so the next request tries again. A vision model description is also written to `descriptionDir`, one small JSON file per image named by a hash of its content-addressed attachment id and of the description prompt, written to a temporary file and renamed into place; a restarted host reads it before asking a vision model, and a changed prompt starts a fresh set. Text read with OCR is never written there, so a vision route that becomes available later can replace it. A store that cannot be read or written is reported and only costs a fresh description. An `AsyncLocalStorage` marks the images being described, so a route that turns out to be text-only cannot make a description wait on itself. Discovered routes are forgotten when adapters or models change. The OCR fallback reads the image file the attachment store keeps (`imageHostPath`); on Windows one PowerShell process, started with the first image and stopped after two idle minutes or with the plugin, loads `Windows.Media.Ocr` once and then takes image paths on its standard input as base64 data, never as script text (about 15 ms per image after the first instead of about 380 ms for a new process); a request that takes over 30 seconds replaces that process, and elsewhere it runs `tesseract <file> -`. A missing `tesseract` means no OCR; any other OCR failure is logged and the placeholder stays. Recognized text is bounded to 8000 characters.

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
[image sha256:1a2b3c4d, 1280x800, described for this text-only model]
A screenshot of VS Code with a terminal panel showing three failing tests.
[end of image description]
```

#### Token effect

One call to the vision model per distinct image, kept across restarts in `descriptionDir`, counted on that route and bounded by `maxTokens` (900 by default). The text-only request carries the description (usually a few hundred tokens) instead of the image.

#### KV Cache effect

Descriptions are kept per attachment, so later requests of a conversation repeat identical text and the text-only provider's prompt cache keeps hitting. A restarted host reads the kept description, so the prefix stays identical across restarts too; only text read with OCR, and descriptions written before a prompt change, are produced again.

### Image read with local OCR

#### What the model sees

When no vision route works, the block holds the image's text read on this computer, labelled so the model knows only the words and roughly where they are are known: the image size, then each line with the part of the image it is in (a three-by-three grid: `top-left`, `top`, `top-right`, `left`, `centre`, `right`, `bottom-left`, `bottom`, `bottom-right`). The positions come from the reused Windows OCR process and from tesseract's TSV output. When OCR finds no text the model is told so; with no OCR either it sees the existing placeholder, `[image omitted because this model accepts text only; attachment sha256:1a2b3c4d]`.

##### OCR text

```markdown
[image sha256:1a2b3c4d, 1280x800, described for this text-only model]
No vision model could describe this image, so its text was read on this computer with OCR. Only the text and roughly where it is are known, not the pictures or colours:
1280x800 px; each line with the part of the image it is in:
[top-left] Save changes to report.docx?
[centre] Your changes will be lost if you do not save them.
[bottom-right] Save
[bottom-right] Cancel
[end of image description]
```

#### Token effect

No model call: OCR runs locally. The text, with the size line and a region label of a few tokens per line, is bounded to 8000 characters per image.

#### KV Cache effect

OCR of the same file gives the same text, and the result is kept per attachment like a description, so the prefix stays stable across the conversation.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **OCR gives words and rough positions only** — without a vision model the model learns an image's words and which ninth of the image each line is in, not its pictures, colours, or the state of controls.
- **tesseract is optional on Linux and macOS** — without it and without a vision model, images stay placeholders.
- **Admission does not know whether a description will succeed** — while this plugin is mounted every image is admitted for a text-only route; when no vision route answers and OCR is off or reads nothing useful, the model receives the placeholder or the OCR note instead.
- **Kept descriptions are never pruned** — each kept description is one small file (usually under 2 KB) in `descriptionDir`; deleting the directory only costs fresh descriptions.
- **Images only** — video reaches it as keyframes from `read_video`, each described on its own; there is no description of motion between frames.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
