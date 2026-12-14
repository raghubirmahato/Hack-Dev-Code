/** Browser entry for the optional speech Remote contribution and composer control. */
import type { Context } from '@hackdevcode/cordis'
import speechRemote from '@hackdevcode/dsh-experimental-api-speech-to-text/remote'
import liveTalkRemote from '@hackdevcode/dsh-live-talk/remote'
import { mountVoiceInput } from './mount.ts'

export { inject } from './mount.ts'

/**
 * Activate the experimental microphone and Live talk contributions.
 * @param ctx - Client runtime.
 * @returns complete UI and Remote disposer.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  return await mountVoiceInput(ctx, speechRemote, liveTalkRemote)
}
