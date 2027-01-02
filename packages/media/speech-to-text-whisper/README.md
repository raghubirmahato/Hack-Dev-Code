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

The [voice input bundle](../../experimental/voice-input-bundle/README.md) supplies an absolute `dataRoot` under the Hack Dev Code home and lists `whisper-local` as the automatic recognizer. Choose `model` from `small` (default), `turbo`, `medium`, or `large-v3`. `small` is the default because it recognizes English, Hindi, and Nepali quickly on CPU; local INT8 tests on this repository's machine showed `turbo` repeating Devanagari speech, while `medium` and `large-v3` were several times slower. Activation inspects the local cache without downloading or loading weights; explicit preparation downloads revision-pinned INT8 encoder, decoder, tokens, and `silero_vad_v5.onnx`, verifies exact byte lengths and SHA-256 hashes, then starts the private worker.

With `fastEnglish` (default `true`), the worker first transcribes with Whisper `tiny` and keeps that text when the language is English and the transcript is plausible (non-empty, not a decoding loop, a human speaking rate); every other language, and doubtful English, is transcribed by `model` with automatic detection. On the eval clips this took English from 1.2–1.5 s to 0.15–0.17 s with identical text, while Hindi and Nepali keep `model`'s accuracy. It downloads `tiny` (about 104 MB) into `models/whisper-tiny`; a custom `modelDirectory` turns it off.

With `tinyModels` (default `true`) and `languageCandidates` that name only `en`, `hi` and `ne`, as in the voice input bundle, [tinyasr](https://github.com/dkaraush/tinyasr) (Apache-2.0) transcribes English and Hindi and identifies the language. On recordings of real speakers (Google FLEURS) it gets 7.1 English words in a hundred wrong where the Whisper tiny route got 18.4, 5.2 instead of 37 in a noisy room (10 dB), and 11.1 instead of 14.1 in Hindi; a spoken command takes about a quarter of a second. Nepali, for which tinyasr has no model, keeps its own one, which also listens when Hindi is uncertain. A word tinyasr stays silent about is offered again more quietly; what it still cannot make out goes to `model`, which is loaded only then. The models (71 MB) are pinned like every other file and come in the background; until they are here the routes below work as before, and afterwards Whisper `tiny` and the Hindi model are neither needed nor downloaded. The WebAssembly module that runs them is part of this package (`runtime/tinyasr`, built by the tinyasr project, commit `82df8aaa`); it can reach nothing but its own memory and a clock.

With `indicModels` (default `true`), Hindi and Nepali go to one small model each (AI4Bharat IndicConformer, exported by OpenVoiceOS). On recordings of 43 people (Google FLEURS) the whole chain gets 6 (Hindi) and 9 (Nepali) letters in a hundred wrong, where Whisper `small` got 34 and 53 on 22 of them, in less than half the time. The two languages share a script and many words, so a table of letter triples tells whether the model that listened first heard its own language, and in doubt the other listens too; for a phrase of a few words the language spoken just before counts too. While somebody goes on in Hindi or Nepali, its model listens before Whisper `tiny` and clear text ends the search: about 0.1 s per second of speech instead of 0.35 s. Neither model wrote clear text for any of 80 English recordings, so English is not caught by this. The models (138 MB each) are downloaded in the background the first time Hindi or Nepali is heard or asked for, never for anybody else; Whisper transcribes meanwhile. A download that was interrupted, also by closing the app, goes on from where it stopped at the next start. They write no punctuation and take no vocabulary prompt.

Cancelling a recording of up to 30 seconds settles the caller at once and lets the worker finish it unseen, so the loaded models stay; cancelling a longer one ends the worker.

Before each missing file is downloaded, the Host compares `modelOrigins` (default `https://huggingface.co` and `https://hf-mirror.com`) via concurrent HEAD probes; an explicit `modelOrigin` disables probing and fallback. `modelDirectory` and `vadModelPath` allow offline deployments with pre-installed files.

-----

<a id="model-licenses"></a>
## Model licenses

| Asset | Upstream source | License |
|---|---|---|
| Whisper `turbo`, `large-v3`, `medium`, `small`, `tiny` weights | OpenAI Whisper / `k2-fsa/sherpa-onnx` ONNX exports | MIT (weights) / Apache-2.0 (export tooling) |
| IndicConformer Hindi and Nepali weights | AI4Bharat, ONNX export by OpenVoiceOS | MIT |
| `src/devanagari-table.ts` | Built by `tools/devanagari_table.py` from the training transcripts of Google FLEURS | CC BY 4.0 |
| `silero_vad_v5.onnx` | Silero VAD v5 via `k2-fsa/sherpa-onnx` | MIT |

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Maintainer details — click to expand</summary>

One managed Node subprocess serializes inference behind an authenticated loopback endpoint (`POST /transcribe?language=...` with optional base64 UTF-8 `x-speech-initial-prompt`). The host bounds an initial prompt to 180 conservative estimated tokens and 4096 UTF-8 bytes; the worker independently rejects any prompt header decoding to more than 4096 bytes. Silero VAD v5 splits long recordings, and `splitSpeechForWhisper` caps every segment passed to `OfflineRecognizer` at 30 seconds (`WHISPER_MAX_WINDOW_SECONDS`). Setting `language: 'auto'` passes an empty language hint to Whisper so it detects the spoken language and records the dominant detected code on `Transcript.language`. Idle workers reclaim after `idleTimeoutMs` while keeping verified caches on disk.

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

- `languageCandidates` passes the configured codes as the per-stream `language_candidates` option only when the language is `auto`, so detection chooses among them; unknown codes are dropped and an explicit language is passed as the language itself. Builds before 2.0 ignore it.
- The worker uses `sherpa-onnx-node` 2.0.4 while the in-process voice packages stay on 1.13.8: 1.13.8 decodes each Whisper token to text on its own, dropping every character whose bytes span two tokens, which empties Hindi, Nepali and other non-Latin transcripts, and 2.0 removes the text frontend Kokoro and Piper need. The worker runs in its own process, so the two native builds never load together. It also raises the decode budget to 40 tokens per second, since Devanagari takes several byte tokens per letter.
- CPU-only inference via `sherpa-onnx-node` targeting macOS arm64/x64, Linux glibc arm64/x64, and Windows x64; Windows ARM64 and Linux musl are not verified deployment targets.
- First-use downloads for INT8 weights range from ~378 MB (`small`) and ~1.04 GB (`turbo`) up to ~1.78 GB (`large-v3`) plus 2.3 MB for `silero_vad_v5.onnx`; memory usage exceeds on-disk weight size during CPU inference.
- `initialPrompt` is forwarded through `OfflineStream.setOption('initial_prompt', ...)`. The bundled `sherpa-onnx-node` 2.0.4 Whisper decoder accepts that option but does not use it (tested with the pinned tiny model: a strongly biased prompt leaves the text unchanged), so the personal vocabulary reaches transcripts through the dictation API's vocabulary spellings and the optional clean-up model instead. A build that rejects the option, or has no stream options, still transcribes; the transcript is marked and the Host logs one warning per worker. The host bounds prompts to 180 estimated tokens and 4096 UTF-8 bytes on code-point boundaries before crossing the worker request boundary, backing off partial words and surrounding whitespace when feasible, and the worker rejects any prompt header decoding to more than 4096 bytes, so long personal vocabularies cannot fail recognition. Because Whisper's exact tokenization depends on the downloaded model vocabulary while sherpa-onnx reports a roughly 224-token decoder context (`max_context_tokens=224`), the host uses the deterministic conservative estimator shared with `@hackdevcode/dsh-experimental-speech-to-text` rather than exact token counts: ASCII word runs cost one token per three characters, ASCII spaces and punctuation cost one token each, and every other Unicode scalar value costs its UTF-8 byte length (three tokens per Devanagari or CJK code point, four per emoji).
