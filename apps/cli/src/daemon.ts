/**
 * `hackdev daemon install|uninstall|start|stop|status`: run the Web Host in the background for this user, so closing
 * the window keeps agents, goals and schedules going and the Web UI reattaches at the same address. Windows registers a
 * login entry in the user's own Run key (no administrator rights) whose script restarts the Host after a crash; macOS a
 * LaunchAgent with `KeepAlive`; Linux a `systemd --user` unit with `Restart=on-failure`. Nothing is installed
 * system-wide.
 * @module
 */

import { execFile } from 'node:child_process'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, win32 } from 'node:path'
import { promisify } from 'node:util'
import type { DaemonInvocation } from './args.ts'

/** Name of the scheduled task and the systemd unit. */
export const DAEMON_NAME = 'HackDevCode'
const UNIT = 'hackdevcode.service'
/** launchd label of the macOS LaunchAgent. */
const LAUNCH_AGENT = 'com.hackdevcode.webhost'
/** Permission preset the daemon applies to the runs it starts when none is chosen. */
export const DEFAULT_DAEMON_PRESET = 'unattended-safe'
/** Seconds the Windows logon script waits before restarting a Host that exited with an error. */
const RESTART_DELAY_SECONDS = 10
/** Longest wait between restarts once the delay has doubled after repeated crashes. */
const MAX_RESTART_DELAY_SECONDS = 300
/** Crashes in a row after which the Host is no longer restarted until the next login or `hackdev daemon start`. */
const MAX_RESTARTS = 10
/** A Host that ran this long before exiting counts as having started fine: the backoff starts over. */
const HEALTHY_RUN_SECONDS = 600
/** macOS restarts at a fixed pace; a longer one than the first delay keeps a crash loop from churning. */
const LAUNCHD_THROTTLE_SECONDS = 60

/** One command the daemon action runs. */
export interface DaemonCommand {
  readonly command: string
  readonly args: readonly string[]
  /** The step may fail harmlessly, such as unloading a LaunchAgent that is not loaded before loading it again. */
  readonly mayFail?: true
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
  /** The runtime: `node`, or the Desktop executable that the installed command runs as Node. */
  readonly node: string
  /** Runtime flags the command itself was started with, such as `--expose-internals`. */
  readonly nodeArgs?: readonly string[]
  /** Environment the runtime needs, such as `ELECTRON_RUN_AS_NODE=1` for the Desktop executable. */
  readonly env?: Readonly<Record<string, string>>
  readonly bin: string
  /** Where the Host writes its sign-in URL lines once ready. */
  readonly urlFile: string
  /** Permission preset for the runs the daemon starts (schedules, boot-resumed goals); defaults to `unattended-safe`. */
  readonly preset?: string
}

/**
 * The Web Host's own arguments: no browser at login, the sign-in URL written where `daemon url` reads it, and the
 * chosen preset (`unattended-safe` unless another was installed) applied to runs started by the daemon.
 */
function hostArgs(launch: HostLaunch): string[] {
  return [
    launch.node, ...launch.nodeArgs ?? [], launch.bin, 'web',
    '--no-open', '--url-file', launch.urlFile, '--unattended-preset', launch.preset ?? DEFAULT_DAEMON_PRESET,
  ]
}

/** Port the Web Host listens on when, as here, none is named. */
const WEB_PORT = 3080

/** Waits while any program listens on the Host's port; .NET answers this in milliseconds, Get-NetTCPConnection in a second. */
const WINDOWS_STANDBY = 'while ([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port '
  + `-contains ${String(WEB_PORT)}) { Start-Sleep -Seconds 15 }; `

/** Quote one PowerShell single-quoted string. */
function psQuote(value: string): string {
  return `'${value.replaceAll("'", "''")}'`
}

/**
 * The PowerShell script the logon entry runs, hidden: it sets the runtime's environment and runs the Host in the
 * foreground, restarting it after a crash with a delay that doubles up to five minutes, and giving up after ten crashes
 * in a row. A run longer than ten minutes resets both. While another Host holds the port, started by the app or by
 * hand, it stands by and takes over once that one ends: starting anyway failed ten times and left nobody to restart
 * anything. A clean exit (code 0, such as a shutdown the Host chose) ends the
 * loop.
 */
function windowsHostScript(launch: HostLaunch): string {
  const [program = '', ...args] = hostArgs(launch)
  const env = Object.entries(launch.env ?? {}).map(([name, value]) => `$env:${name}=${psQuote(value)}; `).join('')
  return `${env}$delay = ${String(RESTART_DELAY_SECONDS)}; $failures = 0; `
    + `while ($true) { ${WINDOWS_STANDBY}$started = Get-Date; & ${[program, ...args].map(psQuote).join(' ')}; `
    + 'if ($LASTEXITCODE -eq 0) { break }; '
    + `if (((Get-Date) - $started).TotalSeconds -gt ${String(HEALTHY_RUN_SECONDS)}) { $delay = ${String(RESTART_DELAY_SECONDS)}; $failures = 0 }; `
    + `$failures++; if ($failures -ge ${String(MAX_RESTARTS)}) { break }; `
    + `Start-Sleep -Seconds $delay; $delay = [Math]::Min($delay * 2, ${String(MAX_RESTART_DELAY_SECONDS)}) }`
}

/** Escape text for an XML property list. */
function xmlText(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

/**
 * The macOS LaunchAgent: launchd starts the Host at login and restarts it whenever it exits with an error.
 * @param launch - how to start the Web Host.
 * @param logDir - where launchd writes the Host's output.
 * @returns the property list.
 */
function launchAgentPlist(launch: HostLaunch, logDir: string): string {
  const strings = (values: readonly string[]): string => values.map(value => `    <string>${xmlText(value)}</string>`).join('\n')
  const env = Object.entries(launch.env ?? {})
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    `  <key>Label</key><string>${LAUNCH_AGENT}</string>`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    strings(hostArgs(launch)),
    '  </array>',
    ...env.length === 0 ? [] : [
      '  <key>EnvironmentVariables</key>',
      '  <dict>',
      ...env.map(([name, value]) => `    <key>${xmlText(name)}</key><string>${xmlText(value)}</string>`),
      '  </dict>',
    ],
    '  <key>RunAtLoad</key><true/>',
    // Restart after a crash or a non-zero exit, not after a clean shutdown the Host chose.
    '  <key>KeepAlive</key>',
    '  <dict><key>SuccessfulExit</key><false/></dict>',
    `  <key>ThrottleInterval</key><integer>${String(LAUNCHD_THROTTLE_SECONDS)}</integer>`,
    `  <key>StandardOutPath</key><string>${xmlText(join(logDir, 'daemon.out.log'))}</string>`,
    `  <key>StandardErrorPath</key><string>${xmlText(join(logDir, 'daemon.err.log'))}</string>`,
    '</dict>',
    '</plist>',
    '',
  ].join('\n')
}

/**
 * Environment the daemon's Host needs beyond what its service manager gives it: Electron's Node mode when the installed
 * command runs as the Desktop executable, and on macOS and Linux the installing shell's PATH, since launchd and systemd
 * start services with a minimal one that misses Homebrew and `~/.local/bin` tools (git, ollama, python).
 * @param platform - the platform the daemon is installed on.
 * @param env - the installing process's environment.
 * @returns the variables to set, or undefined when none are needed.
 */
export function daemonEnv(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): Record<string, string> | undefined {
  const vars: Record<string, string> = {}
  if (env.ELECTRON_RUN_AS_NODE === '1') vars.ELECTRON_RUN_AS_NODE = '1'
  // A Host for a home other than the usual one must find it again without this terminal's environment.
  for (const name of ['HACKDEVCODE_HOME', 'DSH_HOME'] as const) {
    const home = env[name]
    if (home !== undefined && home.trim() !== '') vars[name] = home
  }
  if (platform !== 'win32' && env.PATH !== undefined && env.PATH !== '') vars.PATH = env.PATH
  return Object.keys(vars).length === 0 ? undefined : vars
}

/**
 * A PowerShell command that ends the daemon: first the logon script's restart loop, so it cannot start the Host again,
 * then the Host itself.
 */
function windowsStopHost(launch: HostLaunch, scriptPath: string): DaemonCommand {
  const stop = (flag: string, path: string): string => 'Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and '
    + `$_.CommandLine -like ${likeLiteral(flag, path)} } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`
  return {
    command: 'powershell.exe',
    args: ['-NoProfile', '-NonInteractive', '-Command',
      `${stop('-File', scriptPath)}; ${stop('--url-file', launch.urlFile)}`],
  }
}

/**
 * A PowerShell `-like` pattern matching a command line that has `flag` and then `path` taken literally: `[`, `]`, `*`
 * and `?` in the path are escaped instead of read as wildcards.
 */
function likeLiteral(flag: string, path: string): string {
  return `('*${flag}*' + [System.Management.Automation.WildcardPattern]::Escape(${psQuote(path)}) + '*')`
}

/**
 * The file the daemon's Web Host writes its sign-in URL to.
 * @param env - the environment, for `HACKDEVCODE_HOME` and `DSH_HOME`.
 * @param home - the user's home directory.
 * @returns the path under the Hack Dev Code home.
 */
export function daemonUrlFile(env: NodeJS.ProcessEnv, home: string): string {
  const chosen = [env.HACKDEVCODE_HOME, env.DSH_HOME].find(value => value !== undefined && value.trim() !== '')
  return join(chosen ?? join(home, '.hackdevcode'), 'daemon-url.txt')
}

/** The user's own login start list, in PowerShell and `reg` spelling. */
const RUN_KEY = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
const RUN_KEY_REG = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'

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
  action: Exclude<DaemonInvocation['action'], 'url'>, platform: NodeJS.Platform, launch: HostLaunch, home: string,
): DaemonPlan | undefined {
  if (platform === 'win32') {
    // A logon-triggered scheduled task needs administrator rights, so the login start is the user's own Run key, and
    // the script lives in a file beside the sign-in file to keep that entry short.
    // Windows path rules even when the plan is made elsewhere, so the script lands beside the sign-in file.
    const scriptPath = win32.join(win32.dirname(launch.urlFile), 'daemon-host.ps1')
    const runArgs = ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', scriptPath]
    // Windows Terminal shows a window for a login entry in spite of `-WindowStyle Hidden`; a headless console host has none.
    const run = ['conhost.exe', '--headless', 'powershell.exe', ...runArgs].map(winQuote).join(' ')
    const startNow: DaemonCommand = {
      command: 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-Command',
        // One pre-quoted string: Windows PowerShell joins an array without quoting, which breaks a path with a space.
        `Start-Process -FilePath powershell.exe -WindowStyle Hidden -ArgumentList ${psQuote(runArgs.map(winQuote).join(' '))}`],
    }
    const status: DaemonCommand = {
      command: 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-Command',
        `$p = @(Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like ${likeLiteral('--url-file', launch.urlFile)} }); `
        + `$login = $null -ne (Get-ItemProperty -Path ${psQuote(RUN_KEY)} -Name ${psQuote(DAEMON_NAME)} -ErrorAction SilentlyContinue); `
        + "'Web Host: ' + $(if ($p.Count -gt 0) { 'running (process ' + ($p.ProcessId -join ', ') + ')' } else { 'not running' }); "
        + "'Starts at login: ' + $(if ($login) { 'yes' } else { 'no' })"],
    }
    switch (action) {
      case 'install': return {
        write: { path: scriptPath, content: `${windowsHostScript(launch)}\r\n` },
        commands: [
          { command: 'reg', args: ['add', RUN_KEY_REG, '/v', DAEMON_NAME, '/t', 'REG_SZ', '/d', run, '/f'] },
          startNow,
        ],
      }
      case 'uninstall': return {
        commands: [
          windowsStopHost(launch, scriptPath),
          { command: 'reg', args: ['delete', RUN_KEY_REG, '/v', DAEMON_NAME, '/f'] },
        ],
        remove: scriptPath,
      }
      case 'start': return { commands: [startNow] }
      case 'stop': return { commands: [windowsStopHost(launch, scriptPath)] }
      case 'status': return { commands: [status] }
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
            // Ten crashes within an hour stop the restarts instead of looping forever.
            'StartLimitIntervalSec=3600',
            `StartLimitBurst=${String(MAX_RESTARTS)}`,
            '',
            '[Service]',
            ...Object.entries(launch.env ?? {}).map(([name, value]) => `Environment=${unitQuote(`${name}=${value}`)}`),
            `ExecStart=${hostArgs(launch).map(unitQuote).join(' ')}`,
            'Restart=on-failure',
            `RestartSec=${String(RESTART_DELAY_SECONDS)}`,
            // systemd 254 and later double the delay up to five minutes; older versions ignore these two lines.
            'RestartSteps=5',
            `RestartMaxDelaySec=${String(MAX_RESTART_DELAY_SECONDS)}`,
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
  if (platform === 'darwin') {
    const plistPath = join(home, 'Library', 'LaunchAgents', `${LAUNCH_AGENT}.plist`)
    const launchctl = (...args: string[]): DaemonCommand => ({ command: 'launchctl', args })
    switch (action) {
      case 'install': return {
        write: { path: plistPath, content: launchAgentPlist(launch, dirname(launch.urlFile)) },
        // Unloading first lets a reinstall pick up a changed property list; a missing agent fails harmlessly.
        commands: [{ ...launchctl('unload', plistPath), mayFail: true }, launchctl('load', '-w', plistPath)],
      }
      case 'uninstall': return { commands: [launchctl('unload', '-w', plistPath)], remove: plistPath }
      case 'start': return { commands: [launchctl('load', '-w', plistPath)] }
      // With KeepAlive, stopping the job would restart it; unloading stops it until the next start or login.
      case 'stop': return { commands: [launchctl('unload', plistPath)] }
      case 'status': return { commands: [launchctl('list', LAUNCH_AGENT)] }
    }
  }
  return undefined
}

const run = promisify(execFile)

/** Print the sign-in URL lines the daemon's Web Host wrote. */
async function printUrl(urlFile: string): Promise<number> {
  let text: string
  try {
    text = await readFile(urlFile, 'utf8')
  } catch (error: unknown) {
    // No file yet: the Host is not installed, not started, or still starting.
    process.stderr.write(`hackdev daemon: no sign-in address yet (${error instanceof Error ? error.message : String(error)}); `
      + 'install or start the daemon, then try again in a few seconds.\n')
    return 1
  }
  process.stdout.write(text)
  return 0
}

/**
 * Run one daemon action.
 * @param invocation - the parsed action.
 * @returns the process exit code.
 */
export async function runDaemon(invocation: DaemonInvocation): Promise<number> {
  const urlFile = daemonUrlFile(process.env, homedir())
  if (invocation.action === 'url') return await printUrl(urlFile)
  // The command installed with Desktop runs as the Desktop executable in Node mode; the Host must start the same way.
  const env = daemonEnv(process.platform, process.env)
  const launch: HostLaunch = {
    node: process.execPath,
    nodeArgs: process.execArgv,
    ...env === undefined ? {} : { env },
    bin: process.argv[1] ?? '',
    urlFile,
    ...invocation.preset === undefined ? {} : { preset: invocation.preset },
  }
  const plan = daemonPlan(invocation.action, process.platform, launch, homedir())
  if (plan === undefined) {
    process.stderr.write(`hackdev daemon: ${process.platform} is not supported yet; run "hackdev web" in a terminal instead.\n`)
    return 1
  }
  if (plan.write !== undefined) {
    await mkdir(dirname(plan.write.path), { recursive: true })
    // Flushed to the drive: a computer that crashes right after an update must not find this file empty at the next login.
    await writeFile(plan.write.path, plan.write.content, { encoding: 'utf8', flush: true })
  }
  let failed = false
  for (const step of plan.commands) {
    try {
      const { stdout } = await run(step.command, [...step.args])
      if (stdout.trim() !== '') process.stdout.write(`${stdout.trim()}\n`)
    } catch (error: unknown) {
      // Ending a task that is not running, or disabling a unit that is gone, is not a failure of uninstall or stop.
      const benign = step.mayFail === true || (invocation.action === 'uninstall' && step !== plan.commands.at(-1))
      const message = error instanceof Error ? error.message : String(error)
      if (!benign) {
        process.stderr.write(`hackdev daemon: ${step.command} ${step.args.join(' ')} failed: ${message}\n`)
        failed = true
      }
    }
  }
  if (plan.remove !== undefined) await rm(plan.remove, { force: true })
  // The stopped Host's sign-in address is stale, and it carries a token.
  if (invocation.action === 'uninstall') await rm(urlFile, { force: true })
  if (!failed && invocation.action === 'install') {
    process.stdout.write('The Web Host now starts when you log in. Run "hackdev daemon url" for the sign-in address;\n'
      + 'a browser that signed in once stays signed in across restarts.\n')
  }
  if (plan.advice !== undefined) process.stdout.write(`${plan.advice}\n`)
  return failed ? 1 : 0
}
