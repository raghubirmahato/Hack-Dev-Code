---
description: "Two-way hands-free Live talk voice control with barge-in, auto-spoken summaries, and cache-stable voice guidance."
kind: "package-reference"
---

# @hackdevcode/dsh-live-talk

## Summary

`@hackdevcode/dsh-live-talk` provides the Host `liveTalk` Remote service, fixed live-talk system-prompt guidance, and client state machine for hands-free two-way voice control. While Live talk is active, client-side VAD sends utterances into the active turn via the existing inbox path (`steer`/`queue`), assistant replies are spoken automatically with concise summaries, speech onset barges in immediately, and stop phrases end the session. Starting a new utterance or resuming capture clears the previous error so a successful retry does not leave a stale failure on the Live control.

## Speaking replies

The Host lists what the person has to hear while Live talk is on: every final reply (a message without tool calls), also when the turn goes on with the next request, a turn that failed, and a tool call that waits for permission. The Client sees the newest entry's id in its status poll, fetches later ones with `liveTalk.announcementsAfter({ sessionId, after })` and speaks each once; failures and permission requests have a short sentence in English, Hindi or Nepali. When nothing was said for seven seconds after a request and the turn still runs, Live talk says once that it is working on it. A progress line beside a tool call is spoken only when the turn completes without a final reply. `ask_user_question` does not show its card during Live talk: the agent is told to ask aloud, and the answer is the next message. When the Host restarted, the poll shows it and the Client switches Live talk on there again. A new utterance while a turn runs is sent as `steer`, otherwise as `queue`. When the Host voice is still being downloaded, fails, or gives no audio within six seconds, the reply is spoken with the system voice instead (the browser's speech synthesis), shortened to plain text of about 400 characters, keeping sentence boundaries and not duplicating terminal punctuation at the cap.

## Listening while it speaks

Live talk keeps listening while it works and while it speaks. Long jobs go to background subagents, so the turn ends and the next request can start; each finished job wakes a new turn whose reply is spoken. A reply that arrives while another is playing waits and plays next, up to eight; a pause or a stop drops the waiting replies, while speech from the person stops only the one being spoken. Speech heard during its own reply ducks the voice to 15% instead of stopping it, and the utterance is transcribed. When most of its words occur close together and in the same order in what Live talk was saying while that speech was heard, or up to 2.5 seconds after (measured from when the speech was heard, so a transcript that arrives seconds later is still recognized), it is Live talk's own voice coming back through the microphone (browser echo cancellation misses this on many laptops), so it is dropped and the volume comes back. Up to three words have to be one run of the reply and begin within half a second of it, so "Chrome" answers "Chrome or Firefox?". Anything else stops the voice and is handled as the person's next request. The volume also comes back when the sound was no phrase, or after 15 seconds. The system voice cannot duck, so it keeps speaking until an utterance that is not its own words stops it.

"Stop", "cancel that", "ruko" or "band karo" silences the voice and cancels the running turn, and Live talk goes on listening; with nothing running it is an ordinary request. "Stop listening", "goodbye" and the like end Live talk, which then says so. A request said in parts is sent as one: a piece cut after 28 seconds waits for the rest, and words that were just recognized wait up to 3.5 seconds when the person is already talking again. A microphone that disappears is opened again for up to two minutes, first the chosen one and then the system default; Live talk ends only when it is refused or stays away.

Each utterance is transcribed with local Whisper when it is installed, with language detection, whatever voice input is set to: Whisper Small stays accurate in English and keeps Hindi and Nepali in Devanagari, where SenseVoice returns other-language text. Without Whisper the dictation selection is used.

## Music, video and speed

On Windows the Host samples the computer's speaker output every 100 ms through Core Audio while Live talk is on (`outputMeter`, default on). Speech heard while the computer plays music or video (at least 0.02 for about a third of the utterance, outside Live talk's own replies, so a notification sound does not matter) counts only when it starts with the wake phrase, "Hack Dev" (also "hey Hack Dev", "Hack Dev Code", and in Devanagari), or follows a wake phrase said on its own within eight seconds; the request after it is sent and lyrics or a video's speech are ignored, with a note on the Live button. "Stop listening" and "stop live talk" work without it. Elsewhere, or where the level cannot be read, every utterance counts as before.

When Live talk starts on a Session it loads the `desktop` and `chrome` tool groups (`preloadToolGroups`), so the first spoken request does not spend a model step loading them, and switches the Session to `low` reasoning effort (`reasoningEffort`; `off` or `keep` also work) when its model offers it. The previous effort comes back when Live talk stops, unless another model was chosen meanwhile. In a recorded Live session, model thinking took 4 to 27 seconds per step while the tools themselves took under 3 seconds.

## Overlay collaboration and control gate

The Host `liveTalk` Remote also owns the bounded visual overlay contract and the Computer Use gate:

- **Overlay annotations** — `setOverlayAnnotations({ sessionId, statusText?, phase?, highlights?, ripples?, pointers?, callouts?, pills?, guides? })`, `clearOverlayAnnotations({ sessionId, kinds? })`, and `overlayState({ sessionId })` return a `LiveTalkOverlaySnapshot`. Lists are bounded to 32 entries, identifiers to 64 characters, labels to 160, status lines to 240, coordinates to ±1,000,000, and sizes to 100,000; omitted annotation lists keep their previous entries.
- **Control gate** — `controlOverlay({ sessionId, action, source? })` applies `pause`, `resume`, `takeover`, `stop`, or `emergency-stop` and emits `live-talk/overlay-control`; `overlayControl({ sessionId })` polls the observable `LiveTalkOverlayControlState`. Stop and emergency-stop remain observable after `setActive({ active: false })` until `resume` or the next `setActive({ active: true })`, so Computer Use cannot silently resume after the overlay is dismissed. Starting Live talk resets a blocked gate and emits a host-sourced `resume` event.
- **Computer Use integration** — finish events on `cua/action` for the active Session draw a bounded target highlight and an 800 ms ripple, or update status only when no target bounds exist. `cua/before-action` throws `Computer Use is stopped: <reason>. Resume or dismiss the overlay before continuing.` while the Session gate is paused, taken over, or stopped; allowed actions continue through `next()`. Events without a Session identifier apply only when exactly one Live talk Session is active.
- **Read-only prefetch** — `prefetch({ sessionId })` returns a bounded summary of cached Live talk state and the latest assistant reply. The Client starts it synchronously on speech onset, marks stale results cancelled, and ignores failures without interrupting voice flow.
- **Client behaviour** — the Client forwards pause, resume, takeover, and stop from the Desktop overlay bar, double-Escape guard, or DOM fallback to `controlOverlay`, mirrors Host gate changes while polling `overlayState` roughly every 250 ms, stops capture and speech while paused or taken over, and includes `deliveryMode`, `interruptedTurn`, and `signals` (`mid-task-steer`, `voice-correction`, `repeated-request`) in outcome reports. Stop phrases accept English, Devanagari, and Romanized Hindi/Nepali variants plus polite edge words such as "please", "now", or "ruko na" without matching longer ordinary requests, and whole-utterance stop commands in Spanish, French, German, Portuguese, Bengali, Tamil, Telugu, Chinese, Japanese, Korean, Arabic, Russian, Indonesian, Turkish, Italian, and Dutch. Spoken matching normalizes curly apostrophes, hyphens/dashes, ellipses, curly quotes, zero-width joiners, single/double danda, and CJK/Arabic punctuation so recognition punctuation does not hide a stop phrase or correction. Spoken corrections in those languages, such as "that is wrong", "ye galat hai", or "\u092f\u094b \u0917\u0932\u0924 \u091b", are reported as `voice-correction` without flagging ordinary questions about what is wrong. Fallback speech previews stop at a whole code point when the 400-character preview limit would split a surrogate pair (for example an emoji).

## Model Experience

### Live talk voice-mode guidance

#### What the model sees

While Live talk is active for a Session (`liveTalk.setActive({ sessionId, active: true })`), the Host appends one fixed, non-interpolated system-prompt section (`voice:live-talk-guidance`) during `system-prompt/assemble`. Sessions where Live talk is inactive receive nothing. When the optional `websitePlaybooks` service has learned Live voice preferences, a second non-interpolated section (`voice:live-talk-preferences`) carries the guidance snapshot taken the first time that active Session assembles its prompt; the snapshot stays fixed until Live talk stops and restarts, preserving KV cache stability. Spoken preference instructions such as "be brief" or "speak in Nepali" are reported as user corrections so RSI can learn them.

##### Live talk guidance section

```markdown
# Live talk mode

The person is speaking to you by voice and may not be looking at the screen.
- Carry out spoken requests directly using the available desktop (`desktop_*`) and browser / Chrome tools. For example, for "open YouTube and play X", open the default browser or Chrome tools, search, and start playback.
- Act on what you already know about the person (their preferred browser, music service, apps and folders, from memory) instead of asking. When a stored playbook covers the request, follow it rather than exploring.
- Take the most direct route: open a known URL, app or command straight away (for example a YouTube search URL) rather than clicking through menus, and use as few steps as the task needs.
- On the desktop, open apps, files and links with `desktop_open` by name or address, chain several predictable steps in one `desktop_sequence`, fill in forms with one `desktop_fill`, and pass `then_read` to see the result of an action in the same call instead of taking a separate screenshot.
- After a new desktop task of three or more steps works, save its steps with `desktop_playbook` so the same request runs directly next time. Opening one app or page needs no playbook and no memory note: the person is waiting for your answer.
- Confirm briefly in one short sentence before anything destructive, and before sending messages, buying, or posting publicly.
- Your reply is read aloud automatically when the turn ends; the person never has to ask to be told. A task is finished once its effect is in place: a video or song is playing, an app or page is open, a file is saved. End the turn then; never wait for media to finish playing or keep checking it unless asked to.
- When finished, say in one short sentence what was done (for example: "Done, YouTube is playing the song."). If something failed, say so in one short sentence and what you will try next. Leave out what only you need to know, such as file paths, saved playbooks, memory notes and which tools you used.
- For work that will take more than about a minute, such as a build, a test run, research or a long multi-step job, start it as a background subagent with the delegation tool when one is available, say in one short sentence that it has started, and end the turn so you keep listening and can take the next request. When its completion notice arrives, tell the person the result in one short sentence.
- When unsure, ask one short spoken question instead of listing many options. Ask by ending your turn with the question; never use a question tool, because its card on the screen is not heard.
- Reply in the same language and script the person spoke, including Hindi, Nepali, or mixed English-Hindi/Nepali (Hinglish); do not translate or romanize unless asked.
- Accept mid-turn spoken redirections immediately (such as "stop", "make it louder", or "after that open Notepad") and adapt without repeating earlier explanations.
```

#### Token effect

About 215 tokens per prompt while Live talk is active on that Session; 0 tokens on ordinary text chats. The preloaded `desktop` and `chrome` tool groups add their tool definitions to every request while Live talk is on, which a spoken desktop or browser task would otherwise load in its first step anyway.

#### KV Cache effect

Byte-for-byte identical across every turn while Live talk stays active (`interpolate: false`, no timestamps or per-turn counters), preserving the warm system-prompt KV prefix cache across the entire Live talk session.

## Known Limitations and Deferred Work

- **Client-side acoustic echo cancellation** — barge-in relies on browser microphone echo cancellation (`echoCancellation: true`), which the voice input plugin requests for Live talk while keeping click-to-record dictation raw, to separate speaker playback from user speech; in noisy rooms headphones give the cleanest barge-in.
- **Desktop and browser tools** — hands-free desktop actions require the Desktop/CUA bundle (`@hackdevcode/dsh-cua-bundle`), which is enabled by default in Web profiles.
- **One reply per turn** — only the turn's final assistant message is spoken; progress messages in between are shown, not read out.
- **Learning is offered, not automatic** — a failed turn becomes a known pitfall, and a completed task with two or more successful tool calls leads the memory store to suggest saving a playbook on the next turn; the agent decides whether the procedure is worth storing.
- **Physical OS mouse takeover detection** — takeover is driven by overlay controls, double-Escape, or an explicit `controlOverlay` call; detecting a real operating-system mouse movement for takeover is not implemented here.
- **Mixed-DPI multi-monitor overlay** — the Desktop renderer uses one virtual-screen DIP window/canvas; monitors with different scale factors can offset highlights until per-display windows are used.
