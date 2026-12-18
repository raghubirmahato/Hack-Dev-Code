---
description: "Enable experimental read-aloud of assistant replies with local offline Kokoro speech synthesis."
kind: "package-bundle"
---

# @hackdevcode/dsh-read-aloud-bundle

## Summary

This optional bundle adds a Read aloud control under assistant replies. It composes the [synthesis registry](../text-to-speech/README.md), the [local Kokoro synthesizer](../../media/text-to-speech-kokoro/README.md), the [local Piper synthesizer](../../media/text-to-speech-piper/README.md), the [read-aloud Remote](../read-aloud/README.md), and the [browser control](../client-ui-read-aloud/README.md). Reading uses local offline Kokoro-82M English and Piper Hindi/Nepali speech synthesis via `sherpa-onnx-node` with no account or cloud API key required. The Web profile installs it by default; other profiles enable it in Plugins.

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

The Web profile installs the bundle already; in another profile turn it on in **Plugins**. No account or cloud API key is required: a speaker control appears under each finished assistant reply and synthesizes speech locally with Kokoro-82M English (`kokoro-local`) or Piper Hindi/Nepali (`piper-local`). The details open with a feature preview: a reply, its action row with the read-aloud control highlighted, and the speech it becomes.

A reply is submitted for synthesis one segment at a time as playback advances so stopping early avoids unnecessary local inference. The `read-aloud` row sets the segment length (`segmentSeconds`, 30) and when the next segment is requested (`dispatchBelowSeconds`, 15); the voice is chosen in the bundle's details and saved in the `text-to-speech` row (`voice`, for example `af`, `af_bella`, or `am_adam`). The details state that the bundled voices run locally without an account or cloud API key, and that English, Hindi, and Nepali replies are routed automatically between the Kokoro and Piper voices.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Maintainer details — click to expand</summary>

`cordis.patch.yml` inserts five rows: `text-to-speech` with `defaultProvider: kokoro-local`, `text-to-speech-kokoro`, `text-to-speech-piper`, `read-aloud`, and `ui-read-aloud`. The package entry exports nothing at runtime.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

[Read-aloud subsystem](../../../docs/subsystems/read-aloud.md) · [Segment pacing decision](../../../.agents/notes/implemented/feature/2026-11-23-read-aloud-segment-pacing.md)

-----

<a id="model-experience"></a>
## Model Experience

None, as the composed plugins read stored replies and play transient audio outside model requests.

#### KV Cache effect

No effect; no model request, message, or Session event changes.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- First-use synthesis downloads the pinned Apache-2.0 Kokoro-82M archive once (verified by SHA-256) before speaking offline. Code blocks, tables, and formulas are not read; the Plugins page does not say so.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer details — click to expand</summary>

`apps/web/tests/read-aloud.e2e.ts` enables the bundle on the shipped Web composition and reads a seeded reply against a loopback synthesis double.

</details>
