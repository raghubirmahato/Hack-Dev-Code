---
description: "Named experimental transcription providers and cancellation ownership."
kind: "package-reference"
---

# @hackdevcode/dsh-experimental-speech-to-text

## Summary

This Service Definition selects named speech recognizers through `ctx.speechToText`. Consumers resolve their request before execution; providers register independently.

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

Load through the [voice input bundle](../voice-input-bundle/README.md), or compose the service with a provider and consumer. `defaultProvider` is required and selects an exact registered id, or `auto`; the bundle supplies `auto` with `autoOrder: [whisper-local]`. Automatic selection considers only registered `autoOrder` providers that list a saved non-automatic language, and among them takes the first one that records without preparation (`ready`, `standby` or `waking`), otherwise the first one that is neither `unavailable` nor `failed`, otherwise the first one so that its state explains the refusal; the choice is made before recording and never replaces a provider after a failure. When the language is `auto`, all registered `autoOrder` providers are considered in order. `language` supplies the omitted language hint, and a provider that does not list it receives `auto`, so one saved hint serves every provider. A requested hint must be listed by at least one registered provider; a saved hint that no registered provider lists, as after its provider is removed, is reported and used as `auto`. Every provider must list `auto`. A missing or duplicate provider, an `auto` preference without `autoOrder`, and a provider registering the reserved id `auto` fail explicitly.

Providers advertise preparation origins through `downloadSources`. `prepare(id, options)` forwards an optional `downloadSource` for one task; the provider validates the choice and refuses source changes during active preparation. Omission retains provider policy. Source choices are not persisted recognition preferences.

Providers publish readiness as `SpeechPreparationState`; `unavailable` with `sign-in-required` marks a provider that refuses recordings until the user signs in to DeepSeek or configures a DeepSeek API key. Expected recognition failures throw `SpeechTranscriptionError`, whose `SpeechFailureCode` Consumers localize; its message stays a Host diagnostic.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Maintainer details — click to expand</summary>

`resolve()` captures the provider instance, recording and language. `transcribe()` rejects a withdrawn or replaced registration. A registration disposer closes admission, aborts accepted requests and joins provider settlement; providers must honor cancellation. No fallback selects a different recognizer or uploads audio.

`defaultProvider` and `language` are volatile Config fields: `configure()` writes the supplied fields into this plugin's profile entry through the `settings` service, and the running instance reads the updated values without remounting; composition defaults apply until an override is saved. Settings addresses the entry by its configured id (`entry.options.id`), without the Loader's Include path. `configure()` fails without `settings` or a profile entry, and rejects, before saving, a language no registered provider lists. Providers advertise accepted language hints through `languages`; `resolve()` validates the selected hint before transcription. Provider-owned preparation is observed through complete `SpeechSnapshot` values; closing an observer never cancels preparation.

`formatVocabularyPrompt()` combines the personal vocabulary with any per-request prompt into at most 180 conservative estimated Whisper decoder tokens and 4096 UTF-8 bytes. The deterministic estimator counts runs of ASCII letters, digits and `_` at one token per three characters, ASCII spaces and punctuation at one token each, and every other Unicode scalar value at its UTF-8 byte length (three tokens per Devanagari or CJK code point and four per emoji). Oversized trailing context is truncated to its suffix on code-point boundaries, backing off partial words and surrounding whitespace when that leaves content. Whole vocabulary terms are added in first-seen order until the remaining token or byte budget is exhausted and are never clipped into partial words, so an oversized vocabulary never pushes out recent request context such as the previous live phrase. The 4096-byte ceiling remains the hard worker protocol limit.

The `./wave` helper validates canonical 16 kHz mono PCM16 WAV for the Remote consumer and the native recognition process. Both reject inconsistent headers and lengths before decoding samples.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

[Voice input subsystem](../../../docs/subsystems/voice-input.md)

-----

<a id="model-experience"></a>
## Model Experience

None, as recordings and preparation remain outside model requests; ordinary user submission owns any later text.

#### KV Cache effect

No direct effect; ordinary submission owns the message content.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Only complete-recording transcription is supported. Streaming recognition and speech synthesis have no service methods.
- Prompt budgeting uses the deterministic conservative estimator described above rather than the loaded model's tokenizer: exact Whisper token counts depend on the downloaded BPE vocabulary and are unavailable in the speech service. The 180-token ceiling sits below Whisper's roughly 224-token decoder context to leave headroom for estimator error and decoder control/output tokens, so a prompt may be shorter than a particular script could otherwise fit.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer details — click to expand</summary>

None.

</details>
