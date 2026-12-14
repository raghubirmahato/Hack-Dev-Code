/** Fixed, byte-stable system-prompt guidance appended while Live talk is active on a Session. */

/** Prompt section identifier registered during `system-prompt/assemble`. */
export const LIVE_TALK_GUIDANCE_SECTION = 'voice:live-talk-guidance'

/**
 * Fixed Live talk system-prompt section (documented verbatim in `packages/media/live-talk/README.md`).
 * Contains zero dynamic timestamps or counters so the Session's KV prefix cache stays warm across turns.
 */
export const LIVE_TALK_GUIDANCE_TEXT = [
  '# Live talk mode',
  '',
  'The person is speaking to you by voice and may not be looking at the screen.',
  '- Carry out spoken requests directly using the available desktop (`desktop_*`) and browser / Chrome tools. For example, for "open YouTube and play X", open the default browser or Chrome tools, search, and start playback.',
  '- Confirm briefly in one short sentence before anything destructive, and before sending messages, buying, or posting publicly.',
  '- When finished, say in one short sentence what was done (for example: "Done, YouTube is playing the song.").',
  '- When unsure, ask one short spoken question instead of listing many options.',
  '- Reply in the same language the person spoke.',
  '- Accept mid-turn spoken redirections immediately (such as "stop", "make it louder", or "after that open Notepad") and adapt without repeating earlier explanations.',
].join('\n')
