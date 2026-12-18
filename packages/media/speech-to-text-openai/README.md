---
description: "Opt-in cloud speech recognition through any OpenAI-compatible /audio/transcriptions provider."
kind: "package-reference"
---

# @hackdevcode/dsh-speech-to-text-openai

## Summary

This opt-in provider registers `openai-compatible-speech` (`location: 'cloud'`) on `ctx.speechToText` and sends voice recordings to `/audio/transcriptions` on any OpenAI-compatible provider already configured in **Settings -> Models** (such as Groq `whisper-large-v3-turbo`, OpenAI `gpt-4o-transcribe` or `whisper-1`, or a custom gateway). Credentials are resolved per call through `ctx.credentials` without copying keys, and audio leaves this machine only when the user opts in.

## Table of Contents

- [Use this package](#use-this-package)
- [Failure classification and fallback](#failure-classification-and-fallback)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

`openai-compatible-speech` is intentionally excluded from `voice-input-bundle`'s default `autoOrder` so local offline recognition (`whisper-local`) stays the default. To use cloud recognition, configure your provider key in **Settings -> Models**, set `llmProvider` (for example `groq` or `openai`) and `model` (for example `whisper-large-v3-turbo` or `gpt-4o-transcribe`), and select `openai-compatible-speech` in Voice Settings. When selected, recorded audio is sent over HTTPS to that provider's `/audio/transcriptions` endpoint.

Detected `verbose_json` language metadata is normalized to the provider's supported Whisper language code: all full Whisper language names, locale/region tags such as `en-US`, `ne-NP`, and `zh_CN`, and common aliases such as `Farsi`, `Haitian Creole`, or legacy `iw`/`in` map to their base code (for example `ne`, `hi`, `en`, `sw`, `yue`). Unrecognized language labels are omitted instead of being surfaced as arbitrary text.

-----

<a id="failure-classification-and-fallback"></a>
## Failure classification and fallback

Every failure maps to a typed `SpeechTranscriptionError` carrying a `SpeechFailureCode`:

- Missing credentials -> `sign-in-required` (readiness reports `unavailable`, so automatic selection skips it and falls back to `whisper-local`)
- HTTP 401 / 403 or invalid key format -> `api-key-invalid`
- HTTP 402 or HTTP 429 `insufficient_quota` -> `quota-exceeded`
- HTTP 429 -> `rate-limited`
- HTTP 400 / 413 / 415 / 422 or malformed WAV -> `invalid-audio`
- HTTP 408 / 504 or request deadline -> `timeout`
- HTTP 404 / 502 / 503 or transport errors -> `service-unavailable`
- Other 5xx or malformed response payloads -> `service-error`

-----

<a id="model-experience"></a>
## Model Experience

None, as cloud speech recognition returns transient transcript text without adding model prompts, tools, or Session events.

#### KV Cache effect

No direct effect; ordinary submission owns the message content.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Audio leaves the user's machine whenever `openai-compatible-speech` is selected; users who require strict offline privacy should stay on `whisper-local` or `sensevoice-local`.
- Only OpenAI-compatible multipart `/audio/transcriptions` endpoints returning JSON (`text` with optional `language` and `duration`) are supported; WebSocket realtime transcription protocols are outside this provider.
