---
description: "Record speech and insert reviewable transcripts into the conversation draft."
kind: "package-reference"
---

# @hackdevcode/dsh-experimental-client-ui-voice-input

## Summary

This optional browser plugin adds a microphone beside Send. Clicking it records with audio levels and Cancel/Stop actions; completed phrases stream into the draft, and Automatic records the whole utterance so short phrases cannot mis-detect language. Stopping transcribes the trailing phrase, falling back to the full recording on phrase errors. Dictation requests unprocessed audio; Live talk requests echo cancellation. Preferences, languages, devices, and model sources live in plugin and voice-bundle details. With the `liveTalk` Remote, the toolbar toggles hands-free Live talk; its button shows the phase and stops it, with no overlay.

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

Enable the [voice input bundle](../voice-input-bundle/README.md) from Plugins. After cache inspection, missing models trigger a setup prompt with Go to setup and Later actions. Go to setup opens bundle details; Download and prepare starts installation there. Intact cached models need no prompt or repeated installation. Before recognition is ready, guidance appears only on click, with no microphone tooltip. Clicking the microphone opens the same guidance dialog; its action opens the voice bundle details without recording or downloading. Cache inspection, preparation in progress, failures and disconnected services instead offer navigation to status, progress or error details. The dialog moves focus to its navigation action and keeps Tab traversal inside it; Later or Escape restores the previous focus without changing or submitting the draft. Before preparation, local providers can show their estimated disk, memory and setup-time requirements. The preparation summary starts collapsed; expand it to inspect completed, current and pending steps. Once ready, click the microphone, allow access and click Stop to transcribe. Cancel or Escape discards capture. Recognition feedback stays inside the toolbar. Provider and language preferences are saved from bundle details through the Settings service. Browser microphone access requires HTTPS or loopback and operating-system permission.

With a signed-in DeepSeek account or a configured DeepSeek API key, automatic selection uses cloud recognition without a prompt; the microphone tooltip and the transcription status of that recording name cloud recognition. When automatic selection falls back to an unprepared local model and a credential would enable cloud recognition, the prompt makes Sign in to DeepSeek the primary action beside Download local model and Later. A user without either credential who chose cloud recognition explicitly is asked to sign in, configure an API key, or use local recognition. Sign-in actions call the optional `accountSignIn` service and appear only while it is present. Classified failures show localized messages in the toolbar, with Sign in to DeepSeek after an expired account and Use local recognition after a cloud outage or an insufficient balance; a rejected API key names model settings. After Use local recognition, the microphone records again only once the catalog shows the local selection. Bundle details offer Automatic and name the provider in use; with Automatic or cloud recognition selected they state that cloud recognition is billed to the DeepSeek account or API key and link the speech recognition guide in the UI language. An explicit choice shows only that provider's card; Automatic lists cloud providers before local ones. The language menu lists every language some provider recognizes, labeled by its localized name for all 100 OpenAI Whisper codes instead of raw codes; when the provider in use does not list the saved language, a note says it detects the language automatically.

Live talk is opt-in per Session. While it is active, the live phrase segmenter calibrates the room noise floor during the first 100 ms of capture, adapts its RMS start threshold between 0.003 (0.008 for dictation) and 0.12 from the tracked floor, also learns a steady noise that begins later such as a fan, uses a lower continuation threshold so weak word tails stay part of the phrase, and confirms 40 ms of speech before firing the speech-start callback that drives barge-in and the Host's read-only prefetch. Speech that begins during calibration stays buffered and counts toward minimum speech duration and onset confirmation. Voice-activity fragments shorter than the minimum speech duration never trigger barge-in or speculation. Loudness is judged in windows of 20 ms without the rumble below 160 Hz, so a fan and typing together do not hide speech, and a burst under 60 ms such as a key click does not end a pause. Live talk takes words from 140 ms, keeps 350 ms before the first one, raises quiet phrases to a normal level, and cuts a phrase after 28 seconds at the quietest moment of the last three. It starts recognizing a phrase at a 300 ms pause and keeps that result when the pause reaches the 650 ms that ends the phrase, so a request reaches the agent about a third of a second sooner; speech that resumes discards the early result. It also loads the recognizer when Live talk starts and refreshes it every four minutes, so speech after a pause does not wait for the model to load. Live talk and dictation drop recognizer output for non-speech audio (tags such as `[Music]`, lyrics between music notes, filler sounds, subtitle credits). The Client shows interim transcripts and speculation status on the Live button; it opens no Desktop overlay window and registers no `shell.overlay` bar. Client-derived overlay status text is capped at 240 UTF-16 code units to mirror the Host overlay bound, backing off one unit when an astral character straddles the cap so the status stays well-formed. The Host overlay contract (control state and annotations) still syncs through `controlOverlay`, so Host-side pause, takeover, and stop apply to capture and speech. Plugin disposal stops active Live talk capture and polling. When the Host has no speech voice configured, browser speech synthesis uses regional tags for English, Hindi, and Nepali, passes other valid ISO/BCP-47 hints such as `es`, `fr-CA`, or `zh_cn` through (rejecting `auto` and `unknown`), canonicalizes installed voice tags across case, hyphen/underscore, and script/region order, and chooses deterministically within the requested primary language: exact canonical tag, script affinity (inferred Hans/Hant for Chinese region pairs), exact region, documented regional fallback/default, then a region-neutral voice.

Use the native **Input device** selector in bundle details to follow the system default or select a browser microphone. System default shows the current device name when available. While bundle details are active, the selected input's live level remains visible at the right of the field; selecting another input restarts the preview for that device. Hiding or leaving the page, or disabling the plugin, releases the preview, including late permission grants. The browser remembers the device for subsequent recordings independently of Host recognition settings. Device insertion and removal refresh the options without interrupting an available selected input. A disconnected selection retains its name and position as a disabled option with an Unavailable label. Reconnecting while the page is active restores its preview; choosing another input removes the unavailable option. Interrupted recordings require an explicit restart. Permission denial keeps other choices accessible; an explicitly selected device never silently falls back to another input.

Before downloading or retrying, **Model download source** offers Automatic and the origins advertised by the Host. SenseVoice normally offers Hugging Face and HF-Mirror; a fixed private deployment exposes only its configured origin. Manual selection uses only that source, while Automatic preserves the provider’s comparison and fallback policy. The choice is retained for retries in the current card, without changing deployment configuration or recognition preferences. Source controls are unavailable during preparation and hidden when resources are ready.

`pluginNavigation` is optional: the plugin starts without it, and the setup dialog offers the details button only while the service is present.

-----

Activation prompts use the shared modal description, so the heading and explanatory text form one group above the actions.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Maintainer details — click to expand</summary>

Native MediaRecorder captures audio and Web Audio converts it to the Host PCM format after flushing the final recorder chunks. Input-level previews use Web Audio without creating a MediaRecorder. Window blur during the microphone permission request does not cancel capture; blur during recording does. Capture failures immediately end the recording UI and offer retry inside the toolbar. Cancellation, failure and plugin disposal share one resource-release promise; the plugin retains ownership until AudioContext closure settles. The original editor selection carries a draft revision: changed drafts retain the transcript for explicit insertion or discard beside the microphone. Session changes, hiding the page during capture and plugin disposal invalidate late results and release tracks. One plugin-owned readiness subscription serves the composer, installation prompt and details. These views use the existing Slot lifecycle and own no preparation tasks.

Vocabulary correction offers trim identical case-insensitive prefix and suffix tokens before comparing the edited middle. Small middles use exact LCS; larger middles use deterministic patience-style unique-token anchors with exact recursion between anchors and a bounded Myers diff fallback for repetitive regions, so a localized edit inside a long draft stays responsive instead of losing every suggestion. Work budgets are fixed operation counters (1,000,000 LCS cells per region, 2,000,000 total exact cells, 2,000,000 anchor-scan words, Myers edit distance 512 and 2,000,000 steps, 100,000 alignment regions); regions that exceed the unique-anchor and Myers limits return no suggestions rather than guessing, while a shortcut still checks casing at the trimmed edges.

Live overlay synchronization deduplicates identical UI views and Desktop overlay updates, so the 250 ms Host poll does not repaint the composer or send redundant native bridge updates while state is unchanged. Failed Desktop updates clear the deduplication marker so a later poll retries. Overlay control replies are revision-guarded and token-ordered, so a late reply from an earlier pause, resume, or takeover action cannot overwrite the latest control snapshot or apply stale local capture state after a newer action.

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

- Click-to-record dictation inserts into the draft without automatic submission. Live talk is opt-in per Session, needs the wake word only while the computer plays sound, and does not detect physical operating-system mouse takeover; control comes from the Live button, a spoken stop phrase, or an explicit Host control call; without the overlay window there is no double-Escape guard. “Local” means the Host machine, which can differ from the browser’s machine.
- Browser voice detection is an adaptive energy segmenter, not a neural or spectral speech classifier: loud noise that starts after calibration can trigger one phrase before it is learned, and very low-level speech below the calibrated floor is treated as silence. Deterministic stationary and rising-noise tests cover common fan and background levels, but a physical noisy-room speaker and hardware acoustic echo cancellation were not measured.
- Local Whisper Small INT8 accuracy degrades for Hindi and Nepali under heavy background noise, and extreme 0 dB Nepali triggered a repeated-token decoding loop that is dropped instead of inserted. English remained exact down to 0 dB in the same synthetic matrix; no physical microphone or human speaker was available for that matrix.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer details — click to expand</summary>

None.

</details>
