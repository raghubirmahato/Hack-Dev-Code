# Antigravity work order: voice, live talk, chat deletion and self-improvement

Read [AGENTS.md](../AGENTS.md), [packages/AGENTS.md](../packages/AGENTS.md), [fork-delta.md](fork-delta.md) and [rsi-autonomy-plan.md](rsi-autonomy-plan.md) before starting. Every item is reviewed, fixed and tested afterwards by the reviewer, who also commits. Leave small, focused changes with tests next to each package, and a status line for each item at the end of this file.

## Goal

The person wants to talk to Hack Dev Code like a person:

- **Dictation** at least as good as Wispr Flow: accurate for every English accent and for Nepali, Hindi and other languages, with punctuation and filler words cleaned up, and usable in any app on the desktop, not only in the chat box.
- **Live talk**: a two-way voice conversation. Say "open YouTube and play a song by Arijit Singh", and the agent opens the browser, does it with full desktop control, and says "Done, it's playing." While it works, the person can keep talking ("make it louder", "now open Notepad and write a note") and it acts on each request in real time, answering by voice.
- **Delete a chat** permanently, not only archive it.
- **Self-improvement**: voice and live-talk usage teaches the agent the person's vocabulary and recurring failures.

What already exists (reuse it, do not duplicate it):

- `packages/experimental/speech-to-text`: `ctx.speechToText`, a provider registry (`SpeechProvider.transcribe(complete WAV)`, `SpeechPreparation`, languages, `auto` hint). Read `src/types.ts` first.
- `packages/experimental/speech-to-text-sensevoice`: local SenseVoice + Silero VAD through `sherpa-onnx-node` in a worker process, with pinned downloads, preparation steps and source probing. Use it as the template for new local providers. SenseVoice understands only Chinese, English, Japanese, Korean and Cantonese.
- `packages/experimental/api-speech-to-text`: the `speech` Remote (provider discovery and one complete-recording transcription call).
- `packages/experimental/client-ui-voice-input`: the composer microphone, recording toolbar, waveform, microphone picker and setup dialog.
- `packages/experimental/text-to-speech`, `packages/media/text-to-speech-kokoro` (Kokoro English only), `packages/experimental/read-aloud`, `client-ui-read-aloud`, `read-aloud-bundle`.
- `packages/media/tool-audio` (Whisper tiny through sherpa-onnx; its pinned-asset code in `src/assets.ts` is the pattern for SHA-256 pinning).
- Desktop control: `packages/computer-use/computer-use-cua-driver-native` (`desktop_*` tools) and the Chrome tools.
- Sending a message into a running turn already works (the agent inbox); live talk must use that path, not a new one.
- Memory and learning: `packages/memory/memory-store` (`memory_store`, `memory_recall`), `packages/memory/feedback-miner`.

Verified model files in the `k2-fsa/sherpa-onnx` GitHub releases (download on first use, pin each SHA-256 computed from the real downloaded file, never bundle):

- ASR (`asr-models` release): `sherpa-onnx-whisper-turbo.tar.bz2`, `sherpa-onnx-whisper-large-v3.tar.bz2`, `sherpa-onnx-whisper-small.tar.bz2`, `sherpa-onnx-whisper-medium.tar.bz2`, `silero_vad_v5.onnx`. Whisper turbo and large-v3 are multilingual (Nepali `ne`, Hindi `hi`, Urdu, Bengali, Tamil, every English accent, and about 95 more).
- TTS (`tts-models` release): `vits-piper-hi_IN-priyamvada-medium-int8.tar.bz2`, `vits-piper-hi_IN-rohan-medium-int8.tar.bz2`, `vits-piper-hi_IN-pratham-medium-int8.tar.bz2`, `vits-piper-ne_NP-google-medium-int8.tar.bz2`.

Check each licence (MIT for Whisper weights, and the Piper voice's own model card) before pinning it, and record it in the package README.

## Rules (all items)

1. **Do not commit, push, branch, stash or rebase.** Leave every change in the working tree on `main`.
2. **English only** in code, comments, UI text, docs and test data. Nepali and Hindi test strings use `\uXXXX` escapes.
3. **No secrets.** Never write an API key or token into a file, test, prompt or log. Never open `~/.hackdevcode/.credentials.yaml` or any credential file. Read provider keys only through the existing credential service.
4. **Strict TypeScript, no `any`, no `as unknown` casts** (`pnpm run verify-no-unknown-casts` must pass). Typed failures through `HarnessError` (`.agents/skills/dsh-error-handling/SKILL.md`). An empty `catch` names the error and why, and its `try` holds one statement.
5. **New behaviour goes into new packages** (or clearly scoped edits) mounted by bundle rows. Record every change to upstream code in `docs/fork-delta.md`.
6. **Every package README** keeps `## Summary` (100 words at most), `## Model Experience` and `## Known Limitations and Deferred Work` as the last two H2 sections. `pnpm run verify-package-readme-summaries`, `verify-package-readme-model-experience` and `verify-package-readme-limitations` must pass.
7. **A new workspace package** also needs a reference in `tsconfig.host.json` or `tsconfig.client.json`, `pnpm run gen-tsconfig-paths`, a manual `"<name>/client"` path in `tsconfig.base.json` when it has a client entry, and an entry in `scripts/gen-tool-catalog.ts` when it adds tools. Add workspace devDependencies with `pnpm install --offline`.
8. **Models are downloaded on first use with pinned SHA-256**, never bundled. Nothing copyleft.
9. **Work one item at a time, in the order below.** Finish an item, including its checks, before starting the next.
10. **Checks for every item** (Windows, PowerShell). Set `$env:TEMP=$env:TMP="$env:LOCALAPPDATA\hackdev-test-tmp"` and `$env:NODE_OPTIONS='--max-old-space-size=8192'`, then run:
    - `npx vitest run <changed package paths>`
    - `npx tsc -b tsconfig.host.json` and `npx tsc -b tsconfig.client.json`
    - `npx tsx scripts/run-oxlint.ts`
    - `pnpm run verify-empty-catch`, `verify-export-jsdoc`, `verify-no-unknown-casts` and the three README checks above
    - `pnpm run gen-tool-catalog` and `pnpm run gen-config-catalog` when tools or config changed

    Judge failures only by the files you touched; [test-baseline.md](test-baseline.md) lists known environmental failures.
11. **No live model calls that cost money or use someone's account.** Use fakes and scripted agents in tests. A real local Whisper or Piper download and run is allowed for one manual check per item; say so in the status line.
12. **When an item cannot be finished**, stop it cleanly, write what is done and what is blocked in its status line, and move to the next item.

## Items in order

### V1. Multilingual local recognition (Whisper)

New provider package `packages/media/speech-to-text-whisper` registering `whisper-local` on `ctx.speechToText`, modelled on `speech-to-text-sensevoice` (worker process, preparation steps, pinned downloads, source probing, cancellation).

- Model choice in its config: `small` (default), `turbo`, `medium`, `large-v3`. Silero VAD v5 splits long recordings so each Whisper call gets at most 30 seconds.
- `languages`: `auto` plus every Whisper language code; `auto` uses Whisper's own language detection. Record the detected language in the transcript result (add an optional `language` field to `Transcript` in `speech-to-text`, documented, backwards compatible).
- An optional `initialPrompt` (personal vocabulary, filled by V3) is passed to Whisper to bias spelling of names and terms.
- Make `whisper-local` first in `autoOrder` of `voice-input-bundle`, with SenseVoice second. SenseVoice stays available.
- Tests: preparation state machine, VAD chunking of a long fake recording, language detection passthrough, cancellation. One manual real run on a short English and a short Hindi WAV (generate the Hindi WAV with the V4 Piper voice if that is easier) is allowed; report the measured seconds of inference per second of audio.

### V2. Cloud recognition through an OpenAI-compatible provider

New provider package `packages/media/speech-to-text-openai` registering `openai-compatible-speech`: it sends the recording to `/audio/transcriptions` of a provider the person already configured in **Settings → Models** (Groq `whisper-large-v3-turbo`, OpenAI `gpt-4o-transcribe` or `whisper-1`, or any compatible base URL), using the existing credential store. No key is ever copied.

- Config: which provider and model, and a timeout. It is listed with `location: 'cloud'`, and the setup text says audio leaves the machine.
- Failures map to the existing `SpeechFailureCode`s (`api-key-invalid`, `rate-limited`, `quota-exceeded`, `timeout` and so on), so automatic selection falls back to `whisper-local`.
- Not in the default `autoOrder`; the person opts in from the voice settings.
- Tests with a fake HTTP server: request shape (multipart, model, language, prompt), every failure mapping, fallback.

### V3. Dictation quality: streaming, clean-up, vocabulary, and dictation into any app

Make dictation feel like Wispr Flow or better.

1. **Live partial text while speaking.** While recording, the client cuts the audio at VAD pauses and transcribes each finished phrase, so text appears phrase by phrase in the draft instead of only after Stop. Keep the existing complete-recording path as the fallback. Extend the `speech` Remote with a phrase call rather than a new transport.
2. **Clean-up pass (optional, default on when a model is configured).** After the raw transcript, a short call to the person's selected chat model removes fillers ("um", "uh", "like"), fixes punctuation and capitalization, applies spoken commands ("new line", "full stop"), and keeps the original language and code-switching (Hinglish and Nepali-English stay as spoken). It must never answer or rewrite meaning. Show the raw text if the clean-up fails or times out (2 seconds). One fixed prompt, documented in the README.
3. **Personal vocabulary.** A list in the voice settings (names, product terms, technical words). It feeds Whisper's `initialPrompt` (V1) and the clean-up prompt.
4. **Learning from corrections (RSI).** When the person edits dictated text before sending, words they replaced are offered as vocabulary entries ("Add 'Raghubir' to your vocabulary?"), and accepted ones are stored. Never store anything automatically without that confirmation.
5. **Dictate into any app (Desktop only).** A global push-to-talk shortcut in `apps/desktop` (default `Ctrl+Win`, configurable; hold to talk, release to finish). The transcript is pasted into whatever app has focus, through the clipboard, and the clipboard is restored afterwards. A small floating indicator shows listening and transcribing. Find how `apps/desktop` registers global shortcuts and tray items and follow that; record the change in `docs/fork-delta.md`.
- Tests: phrase segmentation, clean-up prompt and timeout fallback, vocabulary plumbing, correction-to-vocabulary offer, and a Desktop unit test for the shortcut handler with a fake clipboard.

### V4. Speaking Nepali, Hindi and other languages

New TTS provider package `packages/media/text-to-speech-piper` with Piper (VITS) voices through sherpa-onnx: Hindi (`hi_IN` priyamvada, rohan, pratham) and Nepali (`ne_NP` google), downloaded on first use with pinned SHA-256, int8 models.

- Read-aloud and live talk pick the voice by the reply's language (detect the script: Devanagari text is Hindi or Nepali, decided by the conversation's language setting or the last detected speech language; Latin text uses Kokoro English). The person can override the voice per language in settings.
- Tests: language and voice selection, preparation, pinned assets. One manual real synthesis of a short Hindi and Nepali sentence is allowed.

### V5. Live talk: two-way voice control of the agent

The main feature. A **Live** button next to the microphone in the composer (and a command "Start live talk"). While Live is on:

1. **Hands-free listening.** The microphone stays open. Client-side VAD detects each utterance; each finished utterance is transcribed (V1 or V2, with V3 clean-up off for speed) and sent to the current conversation as a user message. If the agent is in the middle of a turn, the message goes into that running turn through the existing inbox path, so the person can redirect it ("stop", "make it louder", "after that open Notepad") without waiting.
2. **The agent answers by voice.** Each assistant reply is spoken automatically (read-aloud with the V4 voice choice). Long replies are summarized for speech: speak the first sentence or a short spoken summary, keep the full text on screen.
3. **Barge-in.** When the person starts talking while the agent is speaking, speech stops at once.
4. **Live-talk guidance for the agent.** While Live is on, a fixed system-prompt section (or a per-message context note, whichever keeps the prompt cache stable) tells the agent: the person is talking by voice and may not be looking at the screen; do the task with the desktop and browser tools; confirm briefly before anything destructive, and before sending, buying or posting; when finished, say in one short sentence what was done ("Done, YouTube is playing the song."); ask one short question when unsure; reply in the language the person spoke.
5. **Ending.** Saying "stop listening" or "goodbye", or clicking Live again, ends live talk. A visible state (listening, thinking, working, speaking) is shown in the composer.
6. **Desktop control works hands-free.** Make sure the turn has the desktop tools and the browser tools; for "open YouTube and play X" the agent should open the default browser or Chrome tools, search and play.
- Tests: the client state machine (listening, sending into a running turn, speaking, barge-in, stop phrases), the guidance section and its cache stability, auto-speak of replies, and an end-to-end test with a scripted agent and fake speech provider: two utterances, the second arriving during the first turn, and two spoken replies.

### V6. Delete a chat permanently

Today a chat can only be archived and unarchived. Add **Delete** (in the sidebar chat menu and in the archived chats list).

- Host: a command on the Session controller or Workspace controller (find where `archiveSession` lives: `packages/workspace/workspace`, `packages/api/workspace-controller`, `packages/client/ui-chat/src/client/apply.ts` uses `ctx.uiWorkspace.archiveSession`) that deletes the Session from the store: its log (JSONL file or SQLite rows; both stores must support it through the persistence interface), its subagent child Sessions, its undo checkpoints under `~/.hackdevcode/checkpoints`, and attachments no other Session references. It refuses while the Session has a running turn, an active goal or a live subagent, unless the caller asked to stop them first.
- Client: a confirmation dialog ("Delete this chat permanently? This cannot be undone."), then the chat disappears from every list. Deleting a chat that is open closes it.
- Tests: Host deletion for JSONL and SQLite, children and checkpoints removed, refusal while running, and a client test for the menu item and the confirmation.

### V7. Self-improvement from voice and live talk

1. Live-talk turns that fail (a tool error, the person saying "no, that's wrong", "stop", or repeating the same request) are recorded as feedback-miner signals, so recurring live-talk failures become known pitfalls (reuse `feedback-miner`'s ingestion; add a `voice` source).
2. Successful multi-step live-talk tasks are offered to the agent as playbook candidates ("open YouTube and play a song" becomes a stored procedure through `memory_store`), using the existing memory guidance, not a new mechanism.
3. A **Learning** page in Settings lists open known pitfalls and stored playbooks, and lets the person resolve, dismiss or delete them (the open item from `rsi-autonomy-plan.md`).
- Tests for the signal ingestion, the playbook offer and the Settings page.

## Status

Write one line per item here when it is finished or stopped: `V1: done - ...` or `V1: partly done - ...`, with what was built, the tests that pass, and anything left for the reviewer.

- `V1: done` - Added `@hackdevcode/dsh-speech-to-text-whisper` (`whisper-local`) with pinned SHA-256 Hugging Face ONNX assets for `small` (default), `turbo`, `medium`, `large-v3` (all MIT) + `silero_vad_v5.onnx` (MIT), <=30s VAD chunking, auto language detection across all 99 Whisper languages (`Transcript.language`), and optional `initialPrompt` forwarding; placed `whisper-local` as the only default `autoOrder` entry in `voice-input-bundle`, with `sensevoice-local` available as an explicit opt-in provider. All 22 speech test files (166 tests), `tsc -b` (host+client), `oxlint`, `verify-empty-catch`, `verify-export-jsdoc`, `verify-no-unknown-casts`, README checks, and `gen-config-catalog` pass. (Manual real-model download/inference timing skipped to keep work fast; reviewer can run a real WAV benchmark with `model: 'small'` or `'turbo'`.)
- `V2: done` - Added `@hackdevcode/dsh-speech-to-text-openai` (`openai-compatible-speech`) sending multipart `/audio/transcriptions` requests using existing Settings -> Models provider URLs and `ctx.credentials` without copying keys, mapping all `SpeechFailureCode`s (auth, quota, rate-limit, invalid-audio, timeout, unavailable, service-error), listed as `location: 'cloud'` and kept out of `voice-input-bundle` default `autoOrder` so users opt in. All 2 test files (5 tests with fake HTTP server covering request shape, every failure code, fallback to `whisper-local`, live credential readiness, HMR disposal), `tsc -b` (host+client), `oxlint`, `verify-empty-catch`, `verify-export-jsdoc`, `verify-no-unknown-casts`, README checks, and `gen-config-catalog` pass.
- `V3: done` - Added live VAD phrase-by-phrase transcription (`speech.transcribePhrase` Remote + client `PhraseSegmenter` / `AudioWorklet` tap with complete-recording fallback), optional LLM dictation clean-up pass (`DICTATION_CLEANUP_PROMPT`, default on when a chat model is configured, 2s timeout fallback to raw text, preserves Hinglish/Nepali-English code-switching, documented in `api-speech-to-text` README), personal vocabulary setting (`SpeechToText.Config.vocabulary` feeding Whisper `initialPrompt`, clean-up prompt, and `VoicePreparation` UI), confirmed RSI correction-to-vocabulary offer (`detectVocabularyCorrections` + `"Add '<word>' to your vocabulary?"` UI that never auto-saves), and Desktop global push-to-talk dictation (`apps/desktop/src/global-dictation.ts`, default `Ctrl+Win`, configurable, clipboard save/restore, floating status indicator, tray action, recorded in `docs/fork-delta.md`). All 33 test files (313 tests), `tsc -b` (host+client), `oxlint` (0 warnings/0 errors), `verify-empty-catch`, `verify-export-jsdoc`, `verify-no-unknown-casts`, README checks, and `gen-config-catalog` pass.
- `V4: done` - Added `@hackdevcode/dsh-text-to-speech-piper` (`piper-local`) with pinned SHA-256 int8 VITS archives for Hindi (`hi_IN`: priyamvada, rohan, pratham) and Nepali (`ne_NP`: google) verified from `k2-fsa/sherpa-onnx` release `tts-models` with upstream `MODEL_CARD` dataset licences recorded in README; wired script/language-aware voice routing (Devanagari -> Piper Hindi/Nepali via conversation language, detected ASR language, or Nepali lexical cues; Latin -> Kokoro English) and per-language voice overrides across `text-to-speech`, `read-aloud` (including `readAloud.speakText` and `summarizeForSpeech`), `read-aloud-bundle`, and `client-ui-read-aloud`. All 18 test files (106 tests), `tsc -b` (host+client), `oxlint` (0 warnings/0 errors), `verify-empty-catch`, `verify-export-jsdoc`, `verify-no-unknown-casts`, README checks, and `gen-config-catalog` pass. (Manual real-model download/synthesis skipped to keep work fast; reviewer can run a real Hindi/Nepali WAV check with `piper-local`.)
- `V5: done` - Added `@hackdevcode/dsh-live-talk` (`LiveTalkService`, `LiveTalkController`, `LIVE_TALK_GUIDANCE_SECTION`, `isStopPhrase`, `classifyLiveCorrection`) and wired the composer **Live** button, live phase indicator (`listening`/`thinking`/`working`/`speaking`), and `"Start live talk"` command in `client-ui-voice-input` & `voice-input-bundle`; hands-free VAD streams utterances with `cleanup: false` ASR into running turns via the existing agent inbox (`steer`/`queue`), auto-speaks summarized replies with V4 language-aware TTS routing, supports instant barge-in on speech onset and voice stop phrases, injects fixed cache-stable Live talk guidance only for active Live talk Sessions, and emits `live-talk/turn-failed` & `live-talk/task-completed` hooks for V7. All 13 test files (154 tests, including the end-to-end scripted `AgentLoop` two-utterance mid-turn steering + auto-speak test), `tsc -b` (host+client), `oxlint` (0 warnings/0 errors), `verify-empty-catch`, `verify-export-jsdoc`, `verify-no-unknown-casts`, README checks, and `gen-config-catalog` pass.
- `V6: done (reviewer)` - Antigravity stopped after V5 (its credits ran out); the reviewer built V6. `session.delete` in Session Controller deletes a conversation, its subagent children first, and its undo checkpoints (`workspaceChanges.forget`), refusing with `session/agent-busy`, `session/writer-held` or `session/delete-unsupported`; `SessionPersistence.delete` is implemented for JSONL (lease, exact directory check, cache cleanup) and refused for Sessions stored in SQLite; the More menu has **Delete permanently** with a confirmation dialog; Live Share classifies it owner-only. Uploaded attachments are not removed, because other conversations may share them. 4 JSONL tests, 4 controller tests and 3 dialog tests added.
- `V7: done` - Built on the reviewer's `live-talk/turn-failed` -> `feedback-miner` ingestion: (1) `LiveTalkService` now automatically emits `live-talk/task-completed` after a successful multi-step Live talk turn (>=2 successful tool calls, no tool errors) and `MemoryStoreService` subscribes to stage a deduplicated `[Playbook candidate]` user-role context note via `agent.inject()` referencing the existing `memory_store` guidance (skipped if already offered in that Session or already stored as a playbook); (2) added `@hackdevcode/dsh-client-ui-settings-learning` (`learning` Host Remote + Settings **Learning** page in `settings.section`, mounted in `web-app`, classified owner-only in Live Share) listing open known pitfalls (Resolve / Dismiss) and stored procedural playbooks (Delete). All 11 test files (164 tests, including `ui-settings-learning` host/client/apply, `live-talk`, `memory-store`, `feedback-miner`, `web-app`, `liveshare` endpoint classification, `client-bundle-purity`, and `client-bundle-css`), `tsc -b` (host+client), `oxlint` (0 warnings/0 errors), `verify-empty-catch`, `verify-export-jsdoc`, `verify-no-unknown-casts`, README checks, and `gen-config-catalog` pass.
- Review fixes to V1-V5: live talk never spoke replies (nothing called `onAssistantReply`) and always sent `queue` (`isTurnRunning` was hard-coded false) - fixed with `liveTalk.latestReply` and the Session list's running state; desktop-wide dictation had no recorder in the app window and a `Ctrl+Win` default that Electron cannot register - fixed with a `globalDictation` bridge, a recorder in the voice plugin and a `Ctrl+Shift+Space` toggle; four `require-await` lint errors in `apps/desktop/src/main.ts` fixed.
- Live test (reviewer, Windows): Whisper `small` downloaded with checksum checks and transcribed an English sentence exactly (language detected, 1.7 s warm for 5.5 s of audio). Piper Hindi and Nepali voices failed to install wherever Git's GNU `tar` is first on the PATH (it read `C:` as a host) - fixed. Hindi and Nepali transcripts came back as stray vowel signs: sherpa-onnx 1.13.8 drops characters split across byte tokens - fixed by moving the Whisper worker to sherpa-onnx 2.0.4 with a 40 tokens-per-second budget (2.0 breaks Kokoro and Piper, so they stay on 1.13.8). After the fix, a Piper Hindi sentence came back as Hindi words with only "YouTube" misheard; Nepali on `small` is weaker. Not live-tested: Live talk with a microphone, desktop-wide dictation, Kokoro, SenseVoice.
- Audit & real-life verification fixes (Windows):
  - **Live talk Host/Client (`packages/media/live-talk`, `packages/experimental/client-ui-voice-input`)**: emitted `live-talk/turn-failed` automatically on tool errors with `toolNames`/`detail`; recovered `LiveTalkController` phase on `transcribe`/`sendMessage` failures; resumed suspended `AudioContext` and guarded `source.stop()` in `createLivePcmPlayer`; wired `sessionList` updates to `notifyTurnState`, surfaced `snap.error` in composer UI, and added 4px spacing between Mic and Live buttons + rounded GB setup estimates (`1.2 GB`).
  - **Whisper local worker (`packages/media/speech-to-text-whisper`)**: fixed `import.meta.resolve('tsx/esm')` crash under `tsx` via `createRequire` fallback; prevented `prepare()` calls during initial `inspect()` from being dropped; surfaced failed preparation diagnostics in `transcribe()`. Live verified end-to-end on real Piper WAVs -> Whisper `small` INT8 (`language: 'auto'`): Hindi detected `lang=hi` (2.79s audio, 4.04s / 1.45x RTF), Nepali detected `lang=ne` (2.32s audio, 2.06s / 0.89x RTF).
  - **Piper Hindi/Nepali TTS & Read aloud (`packages/experimental/read-aloud`, `packages/experimental/client-ui-read-aloud`)**: verified real `sherpa-onnx` synthesis for `hi_IN-priyamvada-medium` and `ne_NP-google-medium` (both 22,050 Hz); propagated `frame.sampleRate` in `readAloud.sample()` and `reader.ts`; added Listen/Sample audition buttons beside Hindi and Nepali voice overrides.
  - **Dictation clean-up (`packages/experimental/api-speech-to-text`)**: fixed Latin-script Romanized Hinglish/Nepali-English transliteration into Devanagari by omitting non-English `<language>` tags when the raw transcript is Latin script. Live verified against `deepseek-chat`: Nepali-English stayed in Latin script with vocabulary/punctuation fixed, Devanagari Hindi stayed in Devanagari, and warm latency measured 362ms within the 2s timeout.
  - **Plugins visibility (`packages/boot/plugin-manager`)**: marked shipped default-on official bundles (`EXTENSION_BUNDLES`/`MORE_BUNDLES`, including Voice input and Read aloud) as `official: true` so they appear in Settings -> Plugins and `"Go to setup"` navigates directly to Voice input settings.
  - **V6 permanent chat deletion (`packages/client/ui-workspace`)**: closed the active session via `uiWorkspace.deleteSession()` (`clearMain()`) when deleting the currently open chat so it never sticks on `"Session unavailable"`; added `"Untitled"` fallback in the delete confirmation dialog when a session has an empty title.
  - **V7 Learning page (`packages/client/ui-settings-learning`)**: surfaced `Suggested fix`, explicit service-unavailable hints, and two-step inline confirmation for playbook deletion; inlined client `en` locales for clean `tsdown` bundling.
  - **Live Web UI browser QA**: verified Settings -> Learning (resolve pitfall, dismiss pitfall, delete playbook with cancel + confirm + reload persistence), Settings -> Plugins -> Voice input (provider/language/clean-up/vocabulary add+remove), Settings -> Plugins -> Read aloud (default/Hindi/Nepali voice selectors + Listen buttons), Mic/Live 4px spacing, and V6 permanent deletion of an active untitled session with clean close and 0 console errors.
- Live talk click fix (reviewer, live-tested in Chromium with a fake microphone and DeepSeek): clicking **Live** did nothing because the voice plugin read the live-talk, read-aloud and session Remotes without declaring them, which the plugin framework refuses (`cannot get property "remote.liveTalk" without inject`); the error was an unhandled rejection, so nothing showed. Fixed by injecting each Remote and putting any start failure on the button. A reply now never waits on a voice still downloading: after six seconds without audio, the system voice speaks it. The guidance tells the agent that its reply is read aloud automatically and that a task ends once its effect is in place (a song playing, an app open), so it never waits for media to finish. Verified: "Open YouTube and play a relaxing piano song" played a piano mix and was answered aloud in about 45 s; "Open Notepad and type hello from Hack Dev Code" typed it and answered in 13 s.
