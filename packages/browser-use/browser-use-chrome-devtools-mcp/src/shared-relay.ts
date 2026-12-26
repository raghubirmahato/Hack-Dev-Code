/**
 * The relays to the person's running Chrome, one for each user data folder, shared by everything in this process.
 * Chrome asks the person to allow every new connection, so an allowed one outlives a provider that is only being
 * loaded again, as after a change of settings.
 * @module @hackdevcode/dsh-browser-use-chrome-devtools-mcp/shared-relay
 */

import type { CdpRelay, ChromeRefusal } from './relay.ts'

/** How long an allowed connection waits for the provider to be loaded again. */
const KEEP_MS = 5_000

/** One shared relay and who uses it. */
interface SharedRelay {
  readonly relay: CdpRelay
  readonly endpoint: Promise<string>
  holders: number
  timer: ReturnType<typeof setTimeout> | undefined
}

/** One provider's hold on a shared relay. */
export interface HeldRelay {
  readonly relay: CdpRelay
  /** Where this process's MCP servers connect. */
  readonly endpoint: Promise<string>
  /** Let go of it; the last holder's leaving closes it, an allowed connection a moment later. */
  release(): void
}

const relays = new Map<string, SharedRelay>()
/** What the person answered for each user data folder, kept when the provider is loaded again. */
const refusals = new Map<string, ChromeRefusal>()

/**
 * Hold the relay of a user data folder, starting it when there is none.
 * @param userDataDir - Chrome's user data folder.
 * @param create - makes the relay, with the place where a refusal is remembered.
 * @param keepMs - how long an allowed connection, or an open question, stays after the last holder left.
 * @returns the hold.
 */
export function holdRelay(userDataDir: string, create: (refusal: ChromeRefusal) => CdpRelay, keepMs: number = KEEP_MS): HeldRelay {
  let shared = relays.get(userDataDir)
  if (shared === undefined) {
    const refusal = refusals.get(userDataDir) ?? { by: undefined }
    refusals.set(userDataDir, refusal)
    const relay = create(refusal)
    const started: SharedRelay = { relay, endpoint: relay.start(), holders: 0, timer: undefined }
    started.endpoint.catch(() => { if (relays.get(userDataDir) === started) relays.delete(userDataDir) })
    relays.set(userDataDir, started)
    shared = started
  }
  const held = shared
  clearTimeout(held.timer)
  held.holders += 1
  let released = false
  return {
    relay: held.relay,
    endpoint: held.endpoint,
    release() {
      if (released) return
      released = true
      held.holders -= 1
      if (held.holders > 0) return
      const close = (): void => {
        if (relays.get(userDataDir) === held) relays.delete(userDataDir)
        void held.relay.close()
      }
      if (held.relay.connected || held.relay.connecting) {
        held.timer = setTimeout(close, keepMs)
        // A process that is ending does not wait for it.
        held.timer.unref()
      } else close()
    },
  }
}
