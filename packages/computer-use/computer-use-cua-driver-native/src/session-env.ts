/**
 * Where a Linux Host finds the desktop when it was not started from it. A `systemd --user` service and an SSH login see
 * no display variables, and a service that starts with the login runs before the desktop published them.
 * @module @hackdevcode/dsh-computer-use-cua-driver-native/session-env
 */

import type { CommandRunner } from './displays.ts'

/** The variables a desktop session publishes to its user manager and that desktop control reads. */
const SESSION_VARIABLES = [
  'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'XDG_CURRENT_DESKTOP', 'XDG_SESSION_TYPE', 'DBUS_SESSION_BUS_ADDRESS',
] as const

/** First and longest pause between two looks for a desktop that is not there yet. */
const FIRST_LOOK_MS = 1_000
const LONGEST_LOOK_MS = 15_000

/** A process environment that can be completed. */
type MutableEnv = Record<string, string | undefined>

/**
 * Whether the environment already names a display.
 * @param env - process environment.
 * @returns true when an X11 or a Wayland display is set.
 */
export function hasDisplay(env: Readonly<MutableEnv>): boolean {
  return (env['DISPLAY'] ?? '') !== '' || (env['WAYLAND_DISPLAY'] ?? '') !== ''
}

/**
 * The desktop variables in `systemctl --user show-environment` output.
 * @param text - `NAME=value` lines; a value with special characters is printed as `$'...'` and skipped.
 * @returns the desktop variables found.
 */
export function parseSessionEnvironment(text: string): Partial<Record<typeof SESSION_VARIABLES[number], string>> {
  const found: Partial<Record<typeof SESSION_VARIABLES[number], string>> = {}
  for (const line of text.split('\n')) {
    const at = line.indexOf('=')
    const name = SESSION_VARIABLES.find(known => known === line.slice(0, at))
    const value = line.slice(at + 1).trim()
    if (name !== undefined && value !== '' && !value.startsWith("$'")) found[name] = value
  }
  return found
}

/**
 * Complete an environment without a display from the user's running desktop session, when there is one.
 * @param env - environment to complete; programs started later inherit it.
 * @param run - command runner.
 * @returns whether the environment names a display now.
 */
export async function adoptDesktopSession(env: MutableEnv, run: CommandRunner): Promise<boolean> {
  if (hasDisplay(env)) return true
  if ((env['XDG_RUNTIME_DIR'] ?? '') === '' && process.getuid !== undefined) env['XDG_RUNTIME_DIR'] = `/run/user/${String(process.getuid())}`
  let text: string
  try {
    text = await run('systemctl', ['--user', 'show-environment'], 5_000)
  } catch (_noUserManager) {
    // No systemd user manager here, so there is no session to take the display from.
    return false
  }
  const session = parseSessionEnvironment(text)
  if (!hasDisplay(session)) return false
  Object.assign(env, session)
  return true
}

/**
 * Wait until the user's desktop session is there, looking less often the longer it takes.
 * @param env - environment to complete.
 * @param run - command runner.
 * @param signal - ends the wait.
 * @returns true once the environment names a display, false when the wait was ended.
 */
export async function waitForDesktopSession(env: MutableEnv, run: CommandRunner, signal: AbortSignal): Promise<boolean> {
  for (let pause = FIRST_LOOK_MS; !signal.aborted; pause = Math.min(pause * 2, LONGEST_LOOK_MS)) {
    if (await adoptDesktopSession(env, run)) return !signal.aborted
    await new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(timer)
        signal.removeEventListener('abort', done)
        resolve()
      }
      const timer = setTimeout(done, pause)
      timer.unref()
      signal.addEventListener('abort', done, { once: true })
    })
  }
  return false
}
