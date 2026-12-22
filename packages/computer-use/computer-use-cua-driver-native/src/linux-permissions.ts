/**
 * One-time Linux desktop permission setup, so the agent operates the desktop without permission prompts.
 *
 * On GNOME it installs the Hack Dev Code shell extension, which needs no password and loads at the next login. Elsewhere,
 * and where the extension cannot be installed, it sets up ydotool:
 *
 * GNOME asks the person to allow "remote interaction" before simulated input from XWayland reaches apps, and offers
 * no way to answer that for them. Input through ydotool goes through a virtual keyboard and mouse in the kernel
 * (/dev/uinput), which GNOME does not ask about. With the person's password, entered once in the system's own password
 * dialog (pkexec), this installs ydotool when missing and runs its daemon as a system service whose socket belongs to
 * the person; the desktop tools then send input through it. The screenshot permission is set in the person's own
 * permission store, which needs no password. Nothing here stores or sees the password.
 *
 * Trade-off, stated in the README: any program running as the person can use that socket to type and click too.
 * @module @hackdevcode/dsh-computer-use-cua-driver-native/linux-permissions
 */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { installGnomeExtension, type ExtensionOutcome } from './gnome-extension.ts'
import { shellTokenPath } from './gnome-shell.ts'

/** The socket the Hack Dev Code ydotool daemon listens on. */
export const YDOTOOL_SOCKET_PATH = '/run/hackdev-ydotool/socket'

/** The system service that runs the daemon. */
export const YDOTOOL_SERVICE = 'hackdev-ydotoold.service'

/** How long a declined setup is not asked again. */
const DECLINED_REST_MS = 7 * 24 * 60 * 60_000

/**
 * The root shell script the password dialog runs: install ydotool when missing, and start its daemon as a system
 * service with the socket owned by the person.
 * @param uid - the person's user id.
 * @param gid - the person's group id.
 * @returns the script.
 */
export function setupScript(uid: number, gid: number): string {
  const unit = [
    '[Unit]',
    'Description=ydotool input daemon for Hack Dev Code desktop control',
    '',
    '[Service]',
    'RuntimeDirectory=hackdev-ydotool',
    `ExecStart=/usr/bin/ydotoold --socket-path=${YDOTOOL_SOCKET_PATH} --socket-own=${String(uid)}:${String(gid)} --socket-perm=0600`,
    'Restart=on-failure',
    '',
    '[Install]',
    'WantedBy=multi-user.target',
  ].join('\n')
  return [
    'set -e',
    'command -v ydotoold >/dev/null 2>&1 || { apt-get install -y ydotool || dnf install -y ydotool || pacman -S --noconfirm ydotool; }',
    `cat > /etc/systemd/system/${YDOTOOL_SERVICE} <<'HACKDEV_UNIT'`,
    unit,
    'HACKDEV_UNIT',
    'systemctl daemon-reload',
    `systemctl enable --now ${YDOTOOL_SERVICE}`,
    `for i in 1 2 3 4 5 6 7 8 9 10; do [ -S ${YDOTOOL_SOCKET_PATH} ] && break; sleep 0.5; done`,
    `[ -S ${YDOTOOL_SOCKET_PATH} ] && echo HACKDEV_SETUP_DONE`,
  ].join('\n')
}

/** Runs a program and returns its output; replaceable in tests. */
export type SetupRunner = (file: string, args: readonly string[], timeoutMs: number) => Promise<string>

const runFile: SetupRunner = (file, args, timeoutMs) => new Promise((resolve, reject) => {
  execFile(file, [...args], { timeout: timeoutMs, windowsHide: true }, (error, stdout) => {
    if (error === null) resolve(stdout)
    // Keep the exit code (126: the password was cancelled) for the caller.
    else reject(Object.assign(new Error(error.message, { cause: error }), { code: error.code }))
  })
})

/** What the setup found or did; `relogin` means the GNOME extension is installed and loads at the next login. */
export type SetupOutcome = 'ready' | 'relogin' | 'set-up' | 'declined' | 'resting' | 'unavailable' | 'not-applicable'

/** Options for {@link ensureLinuxDesktopPermissions}. */
export interface SetupOptions {
  readonly platform?: NodeJS.Platform
  readonly env?: NodeJS.ProcessEnv
  /** File that remembers a declined setup. */
  readonly markerPath: string
  readonly run?: SetupRunner
  readonly socketExists?: (path: string) => boolean
  readonly uid?: number
  readonly gid?: number
  readonly now?: () => number
  /** Installs the GNOME Shell extension; replaceable in tests. */
  readonly installExtension?: (env: NodeJS.ProcessEnv) => Promise<ExtensionOutcome>
}

/**
 * Make sure the desktop tools can work without permission prompts on a Linux Wayland desktop: point ydotool at the
 * Hack Dev Code daemon when it runs, otherwise ask once for the password to set it up, and allow screenshots in the
 * person's permission store. A declined password dialog is not shown again for seven days.
 * @param options - environment, marker file and injectable runners.
 * @returns what happened.
 */
export async function ensureLinuxDesktopPermissions(options: SetupOptions): Promise<SetupOutcome> {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const run = options.run ?? runFile
  const socketExists = options.socketExists ?? existsSync
  const now = options.now ?? Date.now
  const wayland = (env['XDG_SESSION_TYPE'] ?? '').toLowerCase() === 'wayland' || (env['WAYLAND_DISPLAY'] ?? '') !== ''
  if (platform !== 'linux' || !wayland) return 'not-applicable'
  await allowScreenshots(run)
  const daemon = socketExists(YDOTOOL_SOCKET_PATH)
  if (daemon) env['YDOTOOL_SOCKET'] = YDOTOOL_SOCKET_PATH
  // On GNOME the shell extension does everything ydotool does and more, exactly and without the password.
  const extension = await (options.installExtension ?? (current => installGnomeExtension({ env: current })))(env).catch((): ExtensionOutcome => 'unavailable')
  if (extension === 'installed' || extension === 'current') return socketExists(shellTokenPath(env)) ? 'ready' : 'relogin'
  if (daemon) return 'ready'
  const declinedAt = await readFile(options.markerPath, 'utf8').then(text => Number((JSON.parse(text) as { declinedAt?: unknown }).declinedAt), () => Number.NaN)
  if (Number.isFinite(declinedAt) && now() - declinedAt < DECLINED_REST_MS) return 'resting'
  const uid = options.uid ?? process.getuid?.() ?? 1000
  const gid = options.gid ?? process.getgid?.() ?? uid
  let out: string
  try {
    out = await run('pkexec', ['sh', '-c', setupScript(uid, gid)], 300_000)
  } catch (error) {
    // pkexec exits 126 when the person cancels or the password is wrong; 127 when no password agent can ask (no
    // desktop session) or it is missing, which is not the person's answer and is asked again next start.
    const code = (error as { readonly code?: unknown }).code
    if (code !== 126) return 'unavailable'
    await mkdir(dirname(options.markerPath), { recursive: true })
    await writeFile(options.markerPath, JSON.stringify({ declinedAt: now() }))
    return 'declined'
  }
  if (!out.includes('HACKDEV_SETUP_DONE') || !socketExists(YDOTOOL_SOCKET_PATH)) return 'unavailable'
  env['YDOTOOL_SOCKET'] = YDOTOOL_SOCKET_PATH
  return 'set-up'
}

/**
 * Allow non-interactive screenshots for host apps in the person's permission store, as answering GNOME's "allow
 * screenshots" question once would. A desktop without the store keeps asking as before.
 * @param run - program runner.
 */
async function allowScreenshots(run: SetupRunner): Promise<void> {
  await run('gdbus', [
    'call', '--session', '--dest', 'org.freedesktop.impl.portal.PermissionStore',
    '--object-path', '/org/freedesktop/impl/portal/PermissionStore',
    '--method', 'org.freedesktop.impl.portal.PermissionStore.SetPermission',
    'screenshot', 'true', 'screenshot', '', '[\'yes\']',
  ], 10_000).catch(() => '')
}
