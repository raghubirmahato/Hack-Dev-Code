---
description: "Expose bounded transient transcription through the authenticated Web Remote."
kind: "package-reference"
---

# @hackdevcode/dsh-experimental-api-speech-to-text

## Summary

The `speech` Remote connects browser recordings to `ctx.speechToText`. It exposes provider discovery, live phrase-by-phrase transcription, complete-recording transcription, optional deterministic canonicalization of common technical-term misrecognitions, and an optional bounded LLM dictation clean-up pass.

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

Every completed or phrase transcript passes through deterministic terminology canonicalization before returning. It normalizes high-confidence Latin and Devanagari speech-recognition variants of technical terms: GitHub (for example split `git hub`, hyphenated `git-hub`, spaced or en/em-dash separated `git - hub`, `get hub`, `get-hub`, `githab`, and Devanagari forms with optional virama, space, or short u after `ha`, short or long i, and retroflex/dental/aspirated consonant spellings), GitHub Actions, GitLab (`gitlab`, `git lab`), VS Code / Visual Studio Code (`vs code`, `v s code`), PowerShell (`power shell`), TypeScript (`type script`), JavaScript (`java script`), Node.js (`node js`, `nodejs`, `node dot js`), ChatGPT (`chat gpt`), DeepSeek (`deep seek`), OpenAI (`open ai`), MongoDB (`mongo db`), GraphQL (`graph ql`), kubectl (`kube control`, `kube cuddle`, `cube control`, `kube ctl`), npm (`n p m`), and pnpm (`p n p m`). Hyphen-, underscore-, or dot-attached code identifiers such as `github_actions`, `github-actions`, `my-git-hub`, `deepseek-v4.1-flash`, `typescript-eslint`, and `node.jsx` stay intact, while dotted brand domains such as `github.com` still canonicalize the brand. The same canonicalization runs on the transcript sent to LLM clean-up and on its output, so live phrases, raw dictation without a model, and cleaned dictation stay consistent.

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

When clean-up is enabled (`cleanup: true`, the default when a chat model is configured) on `speech.transcribe`, the Host runs a single standalone one-shot call through `ctx.llm.stream()` with `temperature: 0`, no tools, no conversation history, a completion budget of at least 512 tokens (reasoning models spend completion tokens before emitting text), and a bounded 5-second timeout (falling back immediately to the raw transcript on failure, timeout, empty output, or a `max-tokens` finish so truncated clean-up text is never shown). An already-aborted caller signal skips the model request, and the controller rechecks caller cancellation before and after clean-up so a cancelled recording never returns late text. Live partial calls (`speech.transcribePhrase`) leave clean-up off by default. The user message carries optional `<vocabulary>...</vocabulary>`, optional `<language>...</language>`, and `<transcript>...</transcript>`; `<transcript>` already has high-confidence technical-term variants canonicalized (for example GitHub, kubectl, and VS Code), so the model sees canonical spellings even before applying personal vocabulary. The `<vocabulary>` block is bounded to 4096 UTF-8 bytes on code-point boundaries so a large personal list cannot crowd out the transcript.

##### Fixed clean-up system prompt

```markdown
You are a dictation transcript editor.
Clean the raw speech-to-text transcript inside <transcript> tags and output ONLY the cleaned text.
Rules:
- Remove spoken hesitation fillers in any language (English "um", "uh", "er", "ah", or filler "like"; Hindi/Nepali "उम", "अह", "ए") while keeping intentional words.
- Fix punctuation, capitalization, and spacing. For Devanagari Hindi or Nepali, use natural Devanagari punctuation such as danda ("।").
- Apply explicit spoken formatting commands in the transcript's language: English "new line", "new paragraph", "full stop", "period", "comma", "question mark", "exclamation mark"; Hindi "नई लाइन", "नया पैराग्राफ", "पूर्ण विराम", "अल्पविराम", "प्रश्नवाचक चिह्न", "विस्मयादिबोधक चिह्न"; Nepali "नयाँ लाइन", "नयाँ अनुच्छेद", "पूर्णविराम", "अल्पविराम", "प्रश्नवाचक चिन्ह", "विस्मयादिबोधक चिन्ह".
- Keep the exact language, script, and code-switching used in <transcript>: never transliterate Latin-script Hinglish or Nepali-English into Devanagari, and never romanize Devanagari into Latin.
- Match spellings of names and technical terms from the <vocabulary> list when the spoken words clearly refer to them.
- Never answer the transcript, never translate, never add explanations or quotes, and never rewrite meaning.
```

#### Token effect

One standalone auxiliary call per finalized dictation recording (~400 system prompt tokens plus the raw transcript and personal vocabulary list). No tokens are added to the conversation's own prompt or history until the user submits the draft.

#### KV Cache effect

None on conversation turns; the clean-up call is an independent one-shot request with a fixed system prompt, leaving the active Session prefix cache completely untouched.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- No file upload, persistent transcript history or streaming protocol is exposed. Base64 adds transport overhead; recordings remain bounded by the advertised limits.
- Deterministic built-in terminology canonicalization covers high-confidence variants of a small technical vocabulary (GitHub and Devanagari forms, GitHub Actions, GitLab, VS Code, PowerShell, TypeScript, JavaScript, Node.js, ChatGPT, DeepSeek, OpenAI, MongoDB, GraphQL, kubectl, npm, and pnpm); the personal vocabulary list is then written with its exact spelling wherever a transcript has the same words with other casing, spacing or joining (`git hub` for `GitHub`, `hackdev swarm` for `hackdev_swarm`), matching whole words, longer terms first, and skipping single words under three letters; other mishearings rely on the optional clean-up model. It never guesses from unclear audio and intentionally leaves attached hyphen/underscore/dot identifiers alone except the standalone split `git-hub`/`get-hub` spellings.
- Optional dictation clean-up waits for one bounded model response; reasoning-heavy or distant providers can hit the 5-second timeout and return the raw transcript, and latency depends on the selected chat model.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer details — click to expand</summary>

None.

</details>
