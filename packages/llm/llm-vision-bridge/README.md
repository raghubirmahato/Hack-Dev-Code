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

Nothing to enable: the base bundle mounts `llm-vision-bridge`. Without configuration it looks through the installed providers for models whose catalog says they accept images, trying the text-only call's own provider first and never the text-only model itself. To choose the describing model, set it in the profile patch:

```yaml
- id: llm-vision-bridge
  config:
    provider: openrouter
    model: qwen/qwen2.5-vl-72b-instruct
```

| Option | Default | Meaning |
|---|---|---|
| `provider`, `model` | unset | The vision route tried first. |
| `autoSelect` | `true` | Also try discovered vision models when none is configured or it fails. |
| `maxTokens` | `900` | Most tokens one description may use. |

Each description asks for what an agent acting on a screen needs: what the image is, all readable text verbatim, the layout, interactive elements with their labels and state, and errors or highlights. A route that fails is reported in the log and the next one is tried, at most three per image; when none works the image keeps its placeholder and the conversation continues.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The LLM runtime owns the decision: at adapter dispatch, when the exact model's `inputModalities` lacks `image`, it projects every image to text (`projectImagesForTextModel`) and, when a describer is registered through `ctx.llm.registerImageDescriber()`, uses that describer's text for each distinct attachment. This package registers the describer for the lifetime of its fiber. A description is one ordinary `ctx.llm.stream()` call to the vision route with the purpose `image-description`, so retries, keys and attribution follow the route's own settings. Descriptions are kept per attachment id (up to 256), so the same image produces the same text on every later request; a miss or failure is not kept, so the next request tries again. An `AsyncLocalStorage` marks the images being described, so a route that turns out to be text-only cannot make a description wait on itself. Discovered routes are forgotten when adapters or models change.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [dsh-llm](../llm/README.md) — the runtime, `projectImagesForTextModel`, and the `registerImageDescriber` contract.
- [Platform plan](../../../docs/platform-plan.md) — the vision track this package starts: local OCR fallback and video understanding come next.

-----

<a id="model-experience"></a>
## Model Experience

A text-only model sees each image as text in place of the image:

```text
[image sha256:1a2b3c4d, 1280x800, described for this text-only model]
A screenshot of VS Code. … (the vision model's description)
[end of image description]
```

Without a working vision route it sees the existing placeholder, `[image omitted because this model accepts text only; attachment sha256:1a2b3c4d]`. Each description costs one call to the vision model per distinct image per process, counted on that route.

#### KV Cache effect

Descriptions are kept per attachment, so later requests of a conversation repeat identical text and the text-only provider's prompt cache keeps hitting. A restart of the host can produce a different description of the same image, which changes that part of the prefix once.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Needs a vision model somewhere** — with no route that accepts images, images stay placeholders; local OCR is the planned fallback.
- **Descriptions are per process** — they are not stored across restarts.
- **Images only** — video is planned as keyframes described one by one.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
