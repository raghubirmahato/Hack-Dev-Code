/**
 * One-time Linux desktop permission setup, run by `pnpm install` (postinstall) and `pnpm run start:web`.
 *
 * On GNOME it installs the desktop control extension, which needs no password and loads at the next login. On another
 * Linux Wayland desktop it asks once for the password, in the system's own dialog or in the terminal, to run the
 * ydotool input service, so the agent's mouse and keyboard input needs no "Allow Remote Interaction" answer, and it
 * allows screenshots in the person's permission store. Elsewhere, in CI and with HACKDEV_SKIP_LINUX_SETUP=1 it does
 * nothing. It never fails the install or the start: a cancelled password is not asked again for seven days.
 *
 * Usage: `tsx scripts/linux-desktop-setup.ts`.
 */

import { join } from 'node:path'
import { ensureLinuxDesktopPermissions } from '../packages/computer-use/computer-use-cua-driver-native/src/linux-permissions.ts'
import type { SetupOutcome } from '../packages/computer-use/computer-use-cua-driver-native/src/linux-permissions.ts'
import { resolveDshHome } from '../packages/util/home-paths/src/index.ts'

const MESSAGES: Partial<Record<SetupOutcome, string>> = {
  'relogin': 'the "Hack Dev Code desktop control" GNOME extension is installed. Log out and in once so GNOME loads it; from then on the agent '
    + 'sees every window and uses the mouse, keyboard and screen without permission prompts.',
  'set-up': 'desktop input and screenshots are set up; the agent no longer needs GNOME\'s Remote Desktop or screenshot answers.',
  'declined': 'the password was cancelled, so GNOME will keep asking to allow remote interaction. This is asked again in seven days, '
    + 'or delete ~/.hackdevcode/cua/linux-permissions.json and run pnpm run start:web.',
  'unavailable': 'no password dialog could be shown (run this from a terminal in the desktop session), so GNOME will keep asking '
    + 'to allow remote interaction.',
}

/**
 * Run the setup unless it does not apply.
 * @returns the outcome, or undefined when skipped.
 */
export async function runLinuxDesktopSetup(): Promise<SetupOutcome | undefined> {
  if (process.platform !== 'linux' || process.env['CI'] !== undefined || process.env['HACKDEV_SKIP_LINUX_SETUP'] === '1') return undefined
  const outcome = await ensureLinuxDesktopPermissions({ markerPath: join(resolveDshHome(), 'cua', 'linux-permissions.json') })
    .catch((error: unknown) => {
      console.warn(`linux-desktop-setup: skipped (${error instanceof Error ? error.message : String(error)}).`)
      return undefined
    })
  const message = outcome === undefined ? undefined : MESSAGES[outcome]
  if (message !== undefined) console.log(`linux-desktop-setup: ${message}`)
  return outcome
}

if (import.meta.main) await runLinuxDesktopSetup()
