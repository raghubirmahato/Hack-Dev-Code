/**
 * Attach the Desktop window to a running `hackdev daemon` instead of starting a second Host on the same home. Two Hosts
 * on one home would both run schedules and deliver every reminder twice, and the daemon is the one that keeps running
 * when the window closes. The daemon's Web Host writes its sign-in address to `$DSH_HOME/daemon-url.txt`; when that
 * address answers, Desktop shows the daemon's Web UI in a sandboxed window confined to its origin.
 * @module
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

/** File the daemon's Web Host writes its sign-in URL lines to, as `hackdev daemon` names it. */
export const DAEMON_URL_FILE = 'daemon-url.txt'

/** A running daemon: where its UI lives and the one-time address that signs a browser in. */
export interface DaemonHost {
  /** The Web UI origin, such as `http://127.0.0.1:3080`. */
  readonly origin: string
  /** The address carrying the launch token; loading it signs the window in and redirects to the UI. */
  readonly signInUrl: string
}

/**
 * The sign-in URL in the daemon's URL file.
 * @param text - the file's contents: lines of `label: url`.
 * @returns the first loopback URL that carries a token, or undefined.
 */
export function signInUrlOf(text: string): string | undefined {
  for (const match of text.matchAll(/https?:\/\/[^\s]+/gu)) {
    let url: URL
    try {
      url = new URL(match[0])
    } catch {
      // A malformed line names no address.
      continue
    }
    const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]'
    if (loopback && url.searchParams.has('token')) return url.href
  }
  return undefined
}

/**
 * Find a running daemon for this home. The sign-in request must answer with the token exchange's redirect, so a file
 * left by a stopped daemon, or another program on the port, is not taken for it.
 * @param dshHome - the Hack Dev Code home.
 * @param fetchImpl - the HTTP client.
 * @param timeoutMs - how long the probe may take.
 * @returns the daemon, or undefined when none answers.
 */
export async function findDaemonHost(
  dshHome: string, fetchImpl: typeof fetch = fetch, timeoutMs = 2_000,
): Promise<DaemonHost | undefined> {
  let text: string
  try {
    text = await readFile(join(dshHome, DAEMON_URL_FILE), 'utf8')
  } catch {
    // No daemon was installed or started on this home.
    return undefined
  }
  const signInUrl = signInUrlOf(text)
  if (signInUrl === undefined) return undefined
  try {
    const response = await fetchImpl(signInUrl, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) })
    await response.body?.cancel()
    return response.status === 303 ? { origin: new URL(signInUrl).origin, signInUrl } : undefined
  } catch {
    // Nothing listens there: the daemon is stopped.
    return undefined
  }
}

/**
 * Whether a navigation stays on the daemon's UI.
 * @param daemon - the daemon.
 * @param target - the URL the window is about to load.
 * @returns true for the daemon's own origin.
 */
export function staysOnDaemon(daemon: DaemonHost, target: string): boolean {
  try {
    return new URL(target).origin === daemon.origin
  } catch {
    // An unparseable target is not the daemon.
    return false
  }
}
