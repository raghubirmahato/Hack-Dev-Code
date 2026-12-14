---
description: "Prepare and operate a local multilingual CPU Whisper worker with Silero VAD v5."
kind: "package-reference"
---

# @hackdevcode/dsh-speech-to-text-whisper

## Summary

This provider registers `whisper-local` on `ctx.speechToText` using multilingual Whisper ONNX (INT8) and Silero VAD v5 on the Host CPU through `sherpa-onnx-node`. It supports automatic language detection across all 99 Whisper languages (including every English accent, Nepali `ne`, and Hindi `hi`), returns the detected language on `Transcript`, accepts an optional vocabulary `initialPrompt`, and downloads pinned SHA-256 assets on first use.

## Table of Contents

- [Use this package](#use-this-package)
- [Model licenses](#model-licenses)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

The [voice input bundle](../../experimental/voice-input-bundle/README.md) supplies an absolute `dataRoot` under the Hack Dev Code home and lists `whisper-local` first in `autoOrder`, ahead of `sensevoice-local`. Choose `model` from `turbo` (default), `large-v3`, `medium`, or `small`. Activation inspects the local cache without downloading or loading weights; explicit preparation downloads revision-pinned INT8 encoder, decoder, tokens, and `silero_vad_v5.onnx`, verifies exact byte lengths and SHA-256 hashes, then starts the private worker.

Before each missing file is downloaded, the Host compares `modelOrigins` (default `https://huggingface.co` and `https://hf-mirror.com`) via concurrent HEAD probes; an explicit `modelOrigin` disables probing and fallback. `modelDirectory` and `vadModelPath` allow offline deployments with pre-installed files.

-----

<a id="model-licenses"></a>
## Model licenses

| Asset | Upstream source | License |
|---|---|---|
| Whisper `turbo`, `large-v3`, `medium`, `small` weights | OpenAI Whisper / `k2-fsa/sherpa-onnx` ONNX exports | MIT (weights) / Apache-2.0 (export tooling) |
| `silero_vad_v5.onnx` | Silero VAD v5 via `k2-fsa/sherpa-onnx` | MIT |

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Maintainer details — click to expand</summary>

One managed Node subprocess serializes inference behind an authenticated loopback endpoint (`POST /transcribe?language=...` with optional base64 UTF-8 `x-speech-initial-prompt`). Silero VAD v5 splits long recordings, and `splitSpeechForWhisper` caps every segment passed to `OfflineRecognizer` at 30 seconds (`WHISPER_MAX_WINDOW_SECONDS`). Setting `language: 'auto'` passes an empty language hint to Whisper so it detects the spoken language and records the dominant detected code on `Transcript.language`. Idle workers reclaim after `idleTimeoutMs` while keeping verified caches on disk.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

[Voice input subsystem](../../../docs/subsystems/voice-input.md)

-----

<a id="model-experience"></a>
## Model Experience

None, as local recordings and model preparation stay outside LLM requests; ordinary user submission or downstream voice features own any later prompt text.

#### KV Cache effect

No direct effect; ordinary submission owns the message content.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The worker uses `sherpa-onnx-node` 2.0.4 while the in-process voice packages stay on 1.13.8: 1.13.8 decodes each Whisper token to text on its own, dropping every character whose bytes span two tokens, which empties Hindi, Nepali and other non-Latin transcripts, and 2.0 removes the text frontend Kokoro and Piper need. The worker runs in its own process, so the two native builds never load together. It also raises the decode budget to 40 tokens per second, since Devanagari takes several byte tokens per letter.
- CPU-only inference via `sherpa-onnx-node` targeting macOS arm64/x64, Linux glibc arm64/x64, and Windows x64; Windows ARM64 and Linux musl are not verified deployment targets.
- First-use downloads for INT8 weights range from ~378 MB (`small`) and ~1.04 GB (`turbo`) up to ~1.78 GB (`large-v3`) plus 2.3 MB for `silero_vad_v5.onnx`; memory usage exceeds on-disk weight size during CPU inference.
- `initialPrompt` is forwarded through `OfflineStream.setOption('initial_prompt', ...)` when supported by the installed `sherpa-onnx-node` native build; builds without Whisper stream-prompt support gracefully ignore the option while downstream clean-up (V3) still applies the vocabulary list.
