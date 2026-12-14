---
description: "Expose bounded transient transcription through the authenticated Web Remote."
kind: "package-reference"
---

# @hackdevcode/dsh-experimental-api-speech-to-text

## Summary

The `speech` Remote connects browser recordings to `ctx.speechToText`. It exposes provider discovery, live phrase-by-phrase transcription, complete-recording transcription, and an optional bounded LLM dictation clean-up pass.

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

Compose with the speech Service Definition and Typert. `maxAudioBytes` and `maxDurationSeconds` limit accepted recordings. The browser UI mounts this package’s generated `/remote` contribution when enabled.

A provider failure becomes `speech/transcription-failed`; when the provider throws `SpeechTranscriptionError`, the details carry its `SpeechFailureCode` as `code`, and `reason` keeps the Host diagnostic.

`prepare(providerId, { downloadSource })` forwards one advertised source to the provider; omission keeps its configured policy. The catalog carries `downloadSources` for the picker. The provider rejects unavailable choices and changes to an active task’s source.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Maintainer details — click to expand</summary>

`catalog()` exposes provider identities, the default selection and recording limits. `transcribe()` validates canonical base64 and 16 kHz mono PCM16 WAV before resolving the selected provider. The existing gateway owns authentication and cancellation transport. Audio is transient, never a Session event or attachment; only the user’s later ordinary submission records recognized text.

`follow()` streams complete catalogs, including preparation states and current preferences. `prepare()` starts or joins a Host task; `cancelPreparation()` explicitly cancels it. `configure()` persists the supplied preference fields. A disconnected observer does not cancel preparation.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

[Voice input subsystem](../../../docs/subsystems/voice-input.md)

-----

<a id="model-experience"></a>
## Model Experience

### Optional dictation clean-up prompt

#### What the model sees

When clean-up is enabled (`cleanup: true`, the default when a chat model is configured) on `speech.transcribe`, the Host runs a single standalone one-shot call through `ctx.llm.stream()` with `temperature: 0`, no tools, no conversation history, and a strict 2-second timeout (falling back immediately to the raw transcript on failure or timeout). Live partial calls (`speech.transcribePhrase`) leave clean-up off by default. The user message carries optional `<vocabulary>...</vocabulary>`, optional `<language>...</language>`, and `<transcript>...</transcript>`.

##### Fixed clean-up system prompt

```markdown
You are a dictation transcript editor.
Clean the raw speech-to-text transcript inside <transcript> tags and output ONLY the cleaned text.
Rules:
- Remove spoken hesitation fillers (such as "um", "uh", "er", "ah", or filler "like") while keeping intentional words.
- Fix punctuation, capitalization, and spacing.
- Apply explicit spoken formatting commands ("new line", "new paragraph", "full stop", "period", "comma", "question mark", "exclamation mark").
- Keep the exact language, script, and code-switching used in <transcript>: never transliterate Latin-script Hinglish or Nepali-English into Devanagari, and never romanize Devanagari into Latin.
- Match spellings of names and technical terms from the <vocabulary> list when the spoken words clearly refer to them.
- Never answer the transcript, never translate, never add explanations or quotes, and never rewrite meaning.
```

#### Token effect

One standalone auxiliary call per finalized dictation recording (~140 system prompt tokens plus the raw transcript and personal vocabulary list). No tokens are added to the conversation's own prompt or history until the user submits the draft.

#### KV Cache effect

None on conversation turns; the clean-up call is an independent one-shot request with a fixed system prompt, leaving the active Session prefix cache completely untouched.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- No file upload, persistent transcript history or streaming protocol is exposed. Base64 adds transport overhead; recordings remain bounded by the advertised limits.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer details — click to expand</summary>

None.

</details>
