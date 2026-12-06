/**
 * `hackdev daemon install|uninstall|start|stop|status`: run the Web Host in the background for this user, so closing
 * the window keeps agents, goals and schedules going and the Web UI reattaches at the same address. Windows registers a
 * Task Scheduler task that starts at logon; Linux a `systemd --user` unit. Nothing is installed system-wide.
 * @module
 */

import { execFile } from 'node:child_process'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import type { DaemonInvocation } from './args.ts'

/** Name of the scheduled task and the systemd unit. */
export const DAEMON_NAME = 'HackDevCode'
const UNIT = 'hackdevcode.service'

/** One command the daemon action runs. */
export interface DaemonCommand {
  readonly command: string
  readonly args: readonly string[]
}

/** What one action does on one platform: files to write or remove, then commands, then advice for the person. */
export interface DaemonPlan {
  readonly write?: { readonly path: string; readonly content: string }
  readonly remove?: string
  readonly commands: readonly DaemonCommand[]
  readonly advice?: string
}

/** The program and arguments that start the Web Host. */
export interface HostLaunch {
  readonly node: string
  readonly bin: string
}

/** Quote one Windows command-line argument. */
function winQuote(value: string): string {
  return /[\s"]/u.test(value) ? `"${value.replaceAll('"', '\\"')}"` : value
}

/** Quote one systemd `ExecStart` argument. */
function unitQuote(value: string): string {
  return /[\s"\\]/u.test(value) ? `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"` : value
}

/**
 * The plan for one daemon action.
 * @param action - the action.
 * @param platform - the operating system.
 * @param launch - how to start the Web Host.
 * @param home - the user's home directory.
 * @returns what to write and run, or undefined on a platform without a supported service manager.
 */
export function daemonPlan(
  action: DaemonInvocation['action'], platform: NodeJS.Platform, launch: HostLaunch, home: string,
): DaemonPlan | undefined {
  if (platform === 'win32') {
    const run = [launch.node, launch.bin, 'web'].map(winQuote).join(' ')
    switch (action) {
      case 'install': return {
        commands: [
          { command: 'schtasks', args: ['/Create', '/F', '/SC', 'ONLOGON', '/RL', 'LIMITED', '/TN', DAEMON_NAME, '/TR', run] },
          { command: 'schtasks', args: ['/Run', '/TN', DAEMON_NAME] },
        ],
      }
      case 'uninstall': return {
        commands: [
          { command: 'schtasks', args: ['/End', '/TN', DAEMON_NAME] },
          { command: 'schtasks', args: ['/Delete', '/F', '/TN', DAEMON_NAME] },
        ],
      }
      case 'start': return { commands: [{ command: 'schtasks', args: ['/Run', '/TN', DAEMON_NAME] }] }
      case 'stop': return { commands: [{ command: 'schtasks', args: ['/End', '/TN', DAEMON_NAME] }] }
      case 'status': return { commands: [{ command: 'schtasks', args: ['/Query', '/TN', DAEMON_NAME, '/FO', 'LIST'] }] }
    }
  }
  if (platform === 'linux') {
    const unitPath = join(home, '.config', 'systemd', 'user', UNIT)
    const systemctl = (...args: string[]): DaemonCommand => ({ command: 'systemctl', args: ['--user', ...args] })
    switch (action) {
      case 'install': return {
        write: {
          path: unitPath,
          content: [
            '[Unit]',
            'Description=Hack Dev Code Web Host',
            'After=network-online.target',
            '',
            '[Service]',
            `ExecStart=${[launch.node, launch.bin, 'web'].map(unitQuote).join(' ')}`,
            'Restart=on-failure',
            'RestartSec=10',
            '',
            '[Install]',
            'WantedBy=default.target',
            '',
          ].join('\n'),
        },
        commands: [systemctl('daemon-reload'), systemctl('enable', '--now', UNIT)],
        advice: 'To keep it running after you log out, run once: sudo loginctl enable-linger $USER',
      }
      case 'uninstall': return {
        commands: [systemctl('disable', '--now', UNIT)],
        remove: unitPath,
      }
      case 'start': return { commands: [systemctl('start', UNIT)] }
      case 'stop': return { commands: [systemctl('stop', UNIT)] }
      case 'status': return { commands: [systemctl('status', '--no-pager', UNIT)] }
    }
  }
  return undefined
}

const run = promisify(execFile)

/**
 * Run one daemon action.
 * @param invocation - the parsed action.
 * @returns the process exit code.
 */
export async function runDaemon(invocation: DaemonInvocation): Promise<number> {
  const launch: HostLaunch = { node: process.execPath, bin: process.argv[1] ?? '' }
  const plan = daemonPlan(invocation.action, process.platform, launch, homedir())
  if (plan === undefined) {
    process.stderr.write(`hackdev daemon: ${process.platform} is not supported yet; run "hackdev web" in a terminal instead.\n`)
    return 1
  }
  if (plan.write !== undefined) {
    await mkdir(dirname(plan.write.path), { recursive: true })
    await writeFile(plan.write.path, plan.write.content, 'utf8')
  }
  let failed = false
  for (const step of plan.commands) {
    try {
      const { stdout } = await run(step.command, [...step.args])
      if (stdout.trim() !== '') process.stdout.write(`${stdout.trim()}\n`)
    } catch (error: unknown) {
      // Ending a task that is not running, or disabling a unit that is gone, is not a failure of uninstall or stop.
      const benign = invocation.action === 'uninstall' && step !== plan.commands.at(-1)
      const message = error instanceof Error ? error.message : String(error)
      if (!benign) {
        process.stderr.write(`hackdev daemon: ${step.command} ${step.args.join(' ')} failed: ${message}\n`)
        failed = true
      }
    }
  }
  if (plan.remove !== undefined) await rm(plan.remove, { force: true })
  if (!failed && invocation.action === 'install') {
    process.stdout.write('The Web Host now starts when you log in; open http://127.0.0.1:3080 to reattach.\n')
  }
  if (plan.advice !== undefined) process.stdout.write(`${plan.advice}\n`)
  return failed ? 1 : 0
}
