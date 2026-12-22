/**
 * Client of the Hack Dev Code GNOME Shell extension (see gnome-extension.ts), called with gdbus.
 * @module @hackdevcode/dsh-computer-use-cua-driver-native/gnome-shell
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { CuaDriverError } from './error.ts'
import { GNOME_EXTENSION_INTERFACE, GNOME_EXTENSION_PATH } from './gnome-extension.ts'
import { gvariantString } from './wayland.ts'

/** One window as the extension lists it, bottom of the stack first. */
export interface ShellWindow {
  readonly id: number
  readonly pid: number
  readonly wm_class: string
  readonly title: string
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  /** Top-left corner of the window's buffer, which includes its shadow. */
  readonly bufferX: number
  readonly bufferY: number
  readonly focus: boolean
  readonly minimized: boolean
  /** Whether it is a native Wayland window rather than an XWayland one. */
  readonly wayland: boolean
}

/** One monitor as the extension lists it, in logical pixels. */
export interface ShellMonitor {
  readonly name: string
  readonly primary: boolean
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** How long an unanswered check is trusted before the extension is looked for again. */
const ABSENT_MS = 5000

/** Longest text sent in one call: a single program argument is limited to 128 KiB on Linux. */
const TEXT_CHUNK = 20_000

/** Runs a helper program; the same shape as the display backend's runner. */
export type ShellRunner = (file: string, args: readonly string[], timeoutMs?: number) => Promise<string>

/**
 * Where the extension writes its token.
 * @param env - process environment.
 * @returns the path in the person's private runtime directory.
 */
export function shellTokenPath(env: Readonly<Record<string, string | undefined>>): string {
  const runtime = env['XDG_RUNTIME_DIR'] ?? ''
  return join(runtime.length > 0 ? runtime : `/run/user/${String(process.getuid?.() ?? 1000)}`, 'hackdev-desktop-token')
}

/** The desktop operations of GNOME Shell, once the extension runs. */
export class GnomeShellDesktop {
  readonly #run: ShellRunner
  readonly #readToken: () => Promise<string>
  #token: string | undefined
  #seen = false
  #absentUntil = 0

  /**
   * @param run - helper runner.
   * @param env - environment naming the runtime directory.
   * @param readToken - reads the extension's token; replaceable in tests.
   */
  constructor(run: ShellRunner, env: Readonly<Record<string, string | undefined>>, readToken?: () => Promise<string>) {
    this.#run = run
    this.#readToken = readToken ?? (() => readFile(shellTokenPath(env), 'utf8'))
  }

  /**
   * Whether the extension answers now.
   * @returns true when desktop operations can go through it.
   * @throws when it answered earlier and is gone: GNOME switches extensions off while the screen is locked, and
   *   input sent another way would land in the lock screen's password field.
   */
  async available(): Promise<boolean> {
    if (this.#token !== undefined) return true
    if (Date.now() >= this.#absentUntil) {
      try {
        this.#token = (await this.#readToken()).trim()
        await this.#send('ping', {}, 5000)
        this.#seen = true
        return true
      } catch (error) {
        // No token file, or nobody answering it: the extension is not installed, not loaded yet or switched off.
        void error
        this.#token = undefined
        this.#absentUntil = Date.now() + ABSENT_MS
      }
    }
    if (this.#seen) throw locked()
    return false
  }

  /**
   * Call one operation.
   * @param method - operation name.
   * @param args - its arguments.
   * @param timeoutMs - how long to wait.
   * @returns the operation's result.
   */
  async call(method: string, args: object = {}, timeoutMs = 20_000): Promise<unknown> {
    if (!await this.available()) throw locked()
    try {
      return await this.#send(method, args, timeoutMs)
    } catch (error) {
      if (error instanceof CuaDriverError) throw error
      // The extension restarted with a new token (after a screen lock) or went away. Neither ran the operation, so
      // it is safe to send once more when it answers again.
      this.#token = undefined
      this.#absentUntil = 0
      const message = error instanceof Error ? error.message : String(error)
      if (!/wrong token|UnknownMethod|Object does not exist|ServiceUnknown/u.test(message)) throw error
      if (!await this.available()) throw locked()
      return await this.#send(method, args, timeoutMs)
    }
  }

  /** @returns every window, bottom of the stack first. */
  async windows(): Promise<ShellWindow[]> {
    return await this.call('list') as ShellWindow[]
  }

  /** @returns every monitor. */
  async monitors(): Promise<ShellMonitor[]> {
    return await this.call('monitors') as ShellMonitor[]
  }

  /**
   * Type text into the focused window.
   * @param text - the text.
   * @param paste - put it in through the clipboard.
   * @param signal - stops between parts of a long text.
   */
  async type(text: string, paste: boolean, signal?: AbortSignal): Promise<void> {
    const characters = Array.from(text)
    for (let at = 0; at < characters.length; at += TEXT_CHUNK) {
      signal?.throwIfAborted()
      const part = characters.slice(at, at + TEXT_CHUNK).join('')
      await this.call('type', { text: part, paste }, 30_000 + part.length * 15)
    }
  }

  async #send(method: string, args: object, timeoutMs: number): Promise<unknown> {
    const out = await this.#run('gdbus', [
      'call', '--session', '--timeout', String(Math.ceil(timeoutMs / 1000)), '--dest', 'org.gnome.Shell',
      '--object-path', GNOME_EXTENSION_PATH, '--method', `${GNOME_EXTENSION_INTERFACE}.Call`,
      ...[this.#token ?? '', method, JSON.stringify(args)].map(gvariantQuoted),
    ], timeoutMs + 2000)
    const reply = JSON.parse(gvariantString(out)) as { ok?: unknown; error?: string }
    if (reply.error === 'wrong token') throw new Error(reply.error)
    if (reply.error !== undefined) throw new CuaDriverError(reply.error, 'CUA_DRIVER_FAILED')
    return reply.ok
  }
}

/**
 * A string as GVariant text. gdbus reads its arguments as GVariant text first and only sometimes takes them as they are,
 * so typed text with quotes and symbols has to be quoted.
 */
function gvariantQuoted(text: string): string {
  return `"${text.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
}

/** The refusal while the extension is off after it worked before. */
function locked(): CuaDriverError {
  return new CuaDriverError(
    'GNOME\'s desktop control stopped answering, which happens while the screen is locked; nothing was pressed or typed. '
    + 'Ask the person to unlock the screen, or to switch on "Hack Dev Code desktop control" in the Extensions app, then continue',
    'CUA_DRIVER_REJECTED',
  )
}
