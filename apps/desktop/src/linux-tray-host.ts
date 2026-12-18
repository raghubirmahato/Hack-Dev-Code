/** Whether a Linux desktop shows tray icons: a StatusNotifierItem watcher owns its name on the session bus. */

import { execFile } from 'node:child_process'

/** Bus name of the StatusNotifierItem watcher that KDE, XFCE and GNOME's AppIndicator extension provide. */
export const STATUS_NOTIFIER_WATCHER = 'org.kde.StatusNotifierWatcher'

/** Runs one program and returns its standard output; replaceable in tests. */
export type RunProgram = (file: string, args: readonly string[]) => Promise<string>

const runProgram: RunProgram = (file, args) => new Promise((resolve, reject) => {
  execFile(file, [...args], { timeout: 2_000, windowsHide: true }, (error, stdout) => {
    if (error === null) resolve(stdout)
    else {
      reject(
        /* plain-error: Electron Linux session-bus probe failure caught locally in linuxTrayHost. */ new Error(
          `${file} failed: ${error.message}`,
        ),
      )
    }
  })
})

/**
 * Ask the session bus whether a tray icon would be shown. GNOME without the AppIndicator extension has no watcher,
 * and Electron's tray icon is then invisible, so a window hidden behind it could not be brought back from the tray.
 * @param run - runs `gdbus` and then `dbus-send`, whichever the system has.
 * @returns true only when a watcher owns its name; any failure counts as no tray.
 */
export async function linuxTrayHost(run: RunProgram = runProgram): Promise<boolean> {
  const attempts: readonly (readonly [string, readonly string[]])[] = [
    ['gdbus', ['call', '--session', '--dest', 'org.freedesktop.DBus', '--object-path', '/org/freedesktop/DBus',
      '--method', 'org.freedesktop.DBus.NameHasOwner', STATUS_NOTIFIER_WATCHER]],
    ['dbus-send', ['--session', '--print-reply', '--dest=org.freedesktop.DBus', '/org/freedesktop/DBus',
      'org.freedesktop.DBus.NameHasOwner', `string:${STATUS_NOTIFIER_WATCHER}`]],
  ]
  for (const [file, args] of attempts) {
    let output: string
    try {
      output = await run(file, args)
    } catch (_unavailable) {
      // This program is missing or the bus did not answer; the next one may.
      continue
    }
    // gdbus prints `(true,)`; dbus-send prints `boolean true`.
    return /\btrue\b/u.test(output)
  }
  return false
}
