---
description: "Two-way hands-free Live talk voice control with barge-in, auto-spoken summaries, and cache-stable voice guidance."
kind: "package-reference"
---

# @hackdevcode/dsh-live-talk

## Summary

`@hackdevcode/dsh-live-talk` provides the Host `liveTalk` Remote service, fixed live-talk system-prompt guidance, and client state machine for hands-free two-way voice control. While Live talk is active, client-side VAD sends utterances into the active turn via the existing inbox path (`steer`/`queue`), assistant replies are spoken automatically with concise summaries, speech onset barges in immediately, and stop phrases end the session.

## Speaking replies

The Client follows the conversation's running state from the Session list. When a turn ends, it asks the Host for `liveTalk.latestReply({ sessionId })` and speaks the answer once; a reply already spoken is skipped. The Host notes the newest assistant message with text, and its log position, as it is appended while Live talk is on, and forgets it when Live talk stops. A new utterance while a turn runs is sent as `steer`, otherwise as `queue`.

## Model Experience

### Live talk voice-mode guidance

#### What the model sees

While Live talk is active for a Session (`liveTalk.setActive({ sessionId, active: true })`), the Host appends one fixed, non-interpolated system-prompt section (`voice:live-talk-guidance`) during `system-prompt/assemble`. Sessions where Live talk is inactive receive nothing.

##### Live talk guidance section

```markdown
# Live talk mode

The person is speaking to you by voice and may not be looking at the screen.
- Carry out spoken requests directly using the available desktop (`desktop_*`) and browser / Chrome tools. For example, for "open YouTube and play X", open the default browser or Chrome tools, search, and start playback.
- Confirm briefly in one short sentence before anything destructive, and before sending messages, buying, or posting publicly.
- When finished, say in one short sentence what was done (for example: "Done, YouTube is playing the song.").
- When unsure, ask one short spoken question instead of listing many options.
- Reply in the same language the person spoke.
- Accept mid-turn spoken redirections immediately (such as "stop", "make it louder", or "after that open Notepad") and adapt without repeating earlier explanations.
```

#### Token effect

About 145 tokens per prompt while Live talk is active on that Session; 0 tokens on ordinary text chats.

#### KV Cache effect

Byte-for-byte identical across every turn while Live talk stays active (`interpolate: false`, no timestamps or per-turn counters), preserving the warm system-prompt KV prefix cache across the entire Live talk session.

## Known Limitations and Deferred Work

- **Client-side acoustic echo cancellation** — barge-in relies on browser microphone echo cancellation (`echoCancellation: true`) to separate speaker playback from user speech; in noisy rooms headphones give the cleanest barge-in.
- **Desktop and browser tools** — hands-free desktop actions require the Desktop/CUA bundle (`@hackdevcode/dsh-cua-bundle`), which is enabled by default in Web profiles.
- **One reply per turn** — only the turn's final assistant message is spoken; progress messages in between are shown, not read out.
- **Learning is offered, not automatic** — a failed turn becomes a known pitfall, and a completed task with two or more successful tool calls leads the memory store to suggest saving a playbook on the next turn; the agent decides whether the procedure is worth storing.
