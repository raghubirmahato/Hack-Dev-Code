/**
 * App Control probe: everything Hack Dev Code can learn about one installed app without opening its window. It reads
 * the executable's type, asks its command line for help and version (on Linux with no display, so no window opens),
 * looks for companion command-line tools in its folder, and reads the file types, link protocols and automation
 * interfaces (COM on Windows, D-Bus on Linux) the system registers for it. The result is the app's profile, which
 * the generated MCP server reads.
 * @module @hackdevcode/dsh-mcp-directory/app-probe
 */

import { spawn } from 'node:child_process'
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, extname, join, posix, resolve } from 'node:path'
import type { InstalledApp } from './app-discovery.ts'
import { McpDirectoryError } from './errors.ts'

/** One subcommand a help text lists. */
export interface AppCommand {
  name: string
  description: string
}

/** One option a help text lists. */
export interface AppOption {
  /** The flags as written, such as `-o, --output <file>`. */
  flags: string
  description: string
}

/** A command line that answered for help. */
export interface AppCli {
  /** The arguments that start it, before the app's own arguments. */
  command: string[]
  /** A short name for it, such as `git` or `code.cmd`. */
  label: string
  /** The flag that produced {@link help}. */
  helpFlag: string
  /** The help text, trimmed and capped. */
  help: string
  /** First version line, when it printed one. */
  version?: string | undefined
  commands: AppCommand[]
  options: AppOption[]
}

/** What the executable file is. */
export interface AppBinary {
  path: string
  bytes: number
  /** `pe` (Windows program), `elf` (Linux program), `script` (starts with `#!`) or `other`. */
  format: 'pe' | 'elf' | 'script' | 'other'
  /** Windows programs only: a window program or a console program. */
  subsystem?: 'gui' | 'console' | undefined
  /** Windows version resource. */
  fileVersion?: string | undefined
  company?: string | undefined
  product?: string | undefined
  fileDescription?: string | undefined
}

/** How a GUI tool check went when the profile was made. */
export interface AppCheck {
  /** What was checked, such as `cli --version` or `ui_tree`. */
  name: string
  ok: boolean
  detail: string
}

/** Everything the probe and the first run of the app's MCP server found out. */
export interface AppProfile {
  format: 1
  id: string
  name: string
  platform: string
  probedAt: string
  app: InstalledApp
  binary?: AppBinary | undefined
  clis: AppCli[]
  /** File extensions (`.txt`) or MIME types the app opens. */
  fileTypes: string[]
  /** Link protocols the app handles, such as `mailto`. */
  protocols: string[]
  /** COM ProgIDs the app serves (Windows). */
  com: string[]
  /** D-Bus names the app owns or is activated by (Linux). */
  dbus: string[]
  /** The start of its manual page (Linux). */
  manual?: string | undefined
  /** Settings and data folders that exist for it. */
  dataDirs: string[]
  /** How its windows can be read and operated. */
  accessibility: { api: 'uia' | 'atspi' | 'none'; ready: boolean; note: string }
  /** Instances running when it was probed. */
  running: { pid: number; title: string }[]
  /** Its windows' controls, when the app was opened once to map them. */
  gui?: { window: string; controls: string[] } | undefined
  /** Checks the first run of the server made. */
  checks: AppCheck[]
  /** What could not be checked and why. */
  notes: string[]
  /** How the app is controlled: only its command line, its command line or automation plus its windows, or only its windows. */
  mode?: AppMode | undefined
  /** The App Control server version that made the checks; a newer server checks the app again. */
  serverVersion?: number | undefined
}

/** How an app is controlled. */
export type AppMode = 'cli' | 'hybrid' | 'gui'

/**
 * Decide how an app is controlled from what the probe found. A program that runs in a terminal (a Windows console
 * program, or a Linux desktop entry started in a terminal) has no window of its own: its command line is everything.
 * A window program is driven through its windows, and also through its command line or automation interfaces when
 * it has them.
 * @param profile - the probed profile.
 * @returns `cli`, `hybrid` or `gui`.
 */
export function controlMode(profile: Pick<AppProfile, 'app' | 'binary' | 'clis' | 'com' | 'dbus'>): AppMode {
  const terminal = profile.app.terminal === true || profile.binary?.subsystem === 'console'
  if (terminal) return 'cli'
  return profile.clis.length > 0 || profile.com.length > 0 || profile.dbus.length > 0 ? 'hybrid' : 'gui'
}

/** The result of one probe command. */
export interface ProbeRun {
  /** What it printed on standard output, capped. */
  stdout: string
  /** What it printed on standard error, capped. */
  stderr: string
  /** Its exit code; null when it was stopped or could not start. */
  code: number | null
  /** Whether it was stopped at its deadline. */
  timedOut: boolean
}

/** How one probe command runs. */
export interface ProbeRunOptions {
  /** Deadline in milliseconds; the whole process tree is stopped at it. */
  timeoutMs: number
  /** Its environment; this process's when unset. An undefined value removes the variable. */
  env?: Record<string, string | undefined> | undefined
  /** Text sent to its standard input, which is then closed. */
  input?: string | undefined
}

/** Runs one command for the probe; replaceable in tests. */
export type ProbeRunner = (argv: readonly string[], options: ProbeRunOptions) => Promise<ProbeRun>

/** Longest output kept from one probe command. */
const MAX_OUTPUT = 200_000

/** Longest help text kept in a profile. */
const MAX_HELP = 16_000

/** Credential-shaped environment names stripped from probed child processes. */
const SENSITIVE_ENV_PATTERN = /KEY|PASSWORD|SECRET|TOKEN/iu

/**
 * Scrub secrets, `DSH_*` variables, and `ELECTRON_RUN_AS_NODE` from an environment before passing it to a child app.
 * @param environment - the ambient environment.
 * @returns a scrubbed copy.
 */
function scrubEnvironment(environment: Readonly<Record<string, string | undefined>>): Record<string, string | undefined> {
  const clean: Record<string, string | undefined> = {}
  for (const [key, value] of Object.entries(environment)) {
    if (value === undefined) continue
    const upper = key.toUpperCase()
    if (SENSITIVE_ENV_PATTERN.test(key) || upper.startsWith('DSH_') || upper === 'ELECTRON_RUN_AS_NODE') continue
    clean[key] = value
  }
  return clean
}

/**
 * Quote one argument safely for `cmd.exe /d /s /c "…"`: keeps `=` quoted (cmd splits unquoted `=` in batch args),
 * rejects CR/LF/NUL injection characters, preserves MSVCRT quotes without breaking cmd quote parity, and neutralizes
 * `%VAR%` environment expansion.
 * @param arg - one argument.
 * @returns the quoted argument.
 */
export function quoteForCmd(arg: string): string {
  if (/[\r\n\0]/u.test(arg)) {
    throw new McpDirectoryError('Windows batch arguments cannot contain CR, LF, or NUL characters', 'MCP_DIRECTORY_INVALID_ARGUMENT')
  }
  if (/^[\w.:\\/-]+$/u.test(arg)) return arg
  const escaped = arg
    .replace(/(\\*)"/gu, '$1$1""')
    .replace(/(\\*)(?=%)/gu, '$1$1')
    .replace(/(\\+)$/u, '$1$1')
    .replaceAll('%', '"^%"')
  return `"${escaped}"`
}

/**
 * Default runner: no shell, no window, output capped, and the whole process tree stopped at the deadline.
 * @param argv - the command and its arguments.
 * @param options - deadline, environment and standard input.
 * @returns what it printed and how it ended.
 */
export const runProbe: ProbeRunner = (argv, options) => new Promise((resolveRun) => {
  const [command = '', ...args] = argv
  const windowsScript = process.platform === 'win32' && /\.(?:cmd|bat)$/iu.test(command)
  let commandLine = ''
  if (windowsScript) {
    try {
      commandLine = `"${[command, ...args].map(quoteForCmd).join(' ')}"`
    } catch (error) {
      resolveRun({ stdout: '', stderr: error instanceof Error ? error.message : String(error), code: null, timedOut: false })
      return
    }
  }
  const child = windowsScript
    ? spawn(process.env['ComSpec'] ?? 'cmd.exe', ['/d', '/s', '/c', commandLine], {
      windowsHide: true, windowsVerbatimArguments: true, env: options.env ?? process.env, stdio: ['pipe', 'pipe', 'pipe'],
    })
    : spawn(command, args, {
      windowsHide: true, env: options.env ?? process.env, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32',
    })
  let stdout = ''
  let stderr = ''
  let timedOut = false
  let settled = false
  let killTimer: ReturnType<typeof setTimeout> | undefined
  const finish = (code: number | null) => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    if (killTimer !== undefined) clearTimeout(killTimer)
    resolveRun({ stdout, stderr, code, timedOut })
  }
  const timer = setTimeout(() => {
    timedOut = true
    stopTree(child.pid)
    // Some programs ignore the stop; report what they printed instead of waiting for them.
    killTimer = setTimeout(() => { finish(null) }, 1_000)
    killTimer.unref()
  }, options.timeoutMs)
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => { if (stdout.length < MAX_OUTPUT) stdout += chunk })
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { if (stderr.length < MAX_OUTPUT) stderr += chunk })
  child.on('error', (error) => {
    stderr += error.message
    finish(null)
  })
  child.on('close', (code) => { finish(code) })
  child.stdin.on('error', () => {})
  child.stdin.end(options.input ?? '')
})

/** Stop a process and everything it started. */
function stopTree(pid: number | undefined): void {
  if (pid === undefined) return
  if (process.platform === 'win32') {
    spawn('taskkill', ['/T', '/F', '/PID', String(pid)], { windowsHide: true, stdio: 'ignore' }).on('error', () => {})
    return
  }
  try {
    process.kill(-pid, 'SIGKILL')
  } catch (error) {
    // The group already ended; the process itself may still need the signal.
    void error
    try {
      process.kill(pid, 'SIGKILL')
    } catch (inner) {
      // Already gone.
      void inner
    }
  }
}

// ---------------------------------------------------------------- the executable

/**
 * Read what kind of program a file is from its first bytes: a Windows PE program with its subsystem (window or
 * console), a Linux ELF program, or a script.
 * @param head - the first 4 KiB of the file.
 * @returns the format and, for a Windows program, its subsystem.
 */
export function programKind(head: Uint8Array): Pick<AppBinary, 'format' | 'subsystem'> {
  if (head.length >= 4 && head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46) return { format: 'elf' }
  if (head.length >= 2 && head[0] === 0x23 && head[1] === 0x21) return { format: 'script' }
  if (head.length >= 0x40 && head[0] === 0x4d && head[1] === 0x5a) {
    const view = new DataView(head.buffer, head.byteOffset, head.byteLength)
    const pe = view.getUint32(0x3c, true)
    // The optional header starts 24 bytes after "PE\0\0"; its Subsystem field is at offset 68 in both PE32 and PE32+.
    if (pe + 24 + 70 <= head.length && view.getUint32(pe, true) === 0x00004550) {
      const subsystemCode = view.getUint16(pe + 24 + 68, true)
      let subsystem: AppBinary['subsystem']
      if (subsystemCode === 2) subsystem = 'gui'
      else if (subsystemCode === 3) subsystem = 'console'
      return { format: 'pe', subsystem }
    }
    return { format: 'pe' }
  }
  return { format: 'other' }
}

/**
 * Read the executable's size and kind.
 * @param path - the executable.
 * @returns what it is, or undefined when it cannot be read.
 */
export function readBinary(path: string): AppBinary | undefined {
  try {
    const bytes = statSync(path).size
    const fd = openSync(path, 'r')
    const head = Buffer.alloc(4096)
    let read = 0
    try {
      read = readSync(fd, head, 0, head.length, 0)
    } finally {
      closeSync(fd)
    }
    return { path, bytes, ...programKind(head.subarray(0, read)) }
  } catch (error) {
    // Store app folders refuse reads to ordinary processes; the profile records the path without a kind.
    void error
    return undefined
  }
}

/** Programs that ask for administrator rights before they run anything. */
const ELEVATORS: ReadonlySet<string> = new Set(['pkexec', 'sudo', 'doas', 'su', 'gksu', 'gksudo', 'kdesu', 'kdesudo'])
/** A script that calls one of them as a command (not one that only mentions it in a message). */
const ELEVATING_CALL = /(?:^|[;&|(`]|\$\(|\bthen|\bdo|\belse|\bexec)\s*(?:pkexec|sudo|doas|gksu|gksudo|kdesu|kdesudo)\s/mu

/**
 * Whether starting a program asks for administrator rights: an elevator itself, a `-pkexec` or `-sudo` wrapper, or a
 * script that calls one. Such a program is never started for its help, which would raise a password prompt.
 * @param path - the program file.
 * @returns true when it elevates.
 */
export function elevatesPrivileges(path: string): boolean {
  const name = basename(path).toLowerCase()
  if (ELEVATORS.has(name) || /-(?:pkexec|sudo)$/u.test(name)) return true
  if (readBinary(path)?.format !== 'script') return false
  try {
    const fd = openSync(path, 'r')
    const head = Buffer.alloc(65_536)
    let read = 0
    try {
      read = readSync(fd, head, 0, head.length, 0)
    } finally {
      closeSync(fd)
    }
    return ELEVATING_CALL.test(head.subarray(0, read).toString('utf8'))
  } catch (error) {
    // readBinary just opened it, so a failure now is a race with its removal; there is nothing left to start.
    void error
    return false
  }
}

// ---------------------------------------------------------------- help text

/** Value placeholder attached to a flag: `=mode`, `{Parameters}`, `[opts]{arg}`, `<file>`, or ` file`. */
const FLAG_VALUE = String.raw`(?:=[^\s,:]+|(?:\[[^\s:]+\]|\{[^}]+\})+|\s(?:<[^>]+>|\[[^\]]+\]|(?!or\b)[A-Za-z][\w.-]*))`

/** POSIX/GNU/nmap/7z flag token starting with `-` or `--` (including `/`-grouped flags like `-oN/-oX`). */
const DASH_FLAG = String.raw`--?[A-Za-z0-9?][\w.?-]*(?:\/-?[A-Za-z0-9?][\w.?-]*)*(?:${FLAG_VALUE})?`

/** Windows `/switch` token (never matches POSIX paths with a second `/`). */
const WIN_SWITCH = String.raw`\/[A-Za-z0-9?][\w.?-]*(?:${FLAG_VALUE})?`

/** Separator between multiple aliases of one option: `, ` or ` or `. */
const FLAG_SEP = String.raw`(?:,\s*|\s+or\s+)`

function buildOptionRegexes(allowWindowsSwitch: boolean): { line: RegExp; bare: RegExp } {
  const flag = allowWindowsSwitch ? `(?:${DASH_FLAG}|${WIN_SWITCH})` : DASH_FLAG
  const group = `(${flag}(?:${FLAG_SEP}${flag})*)`
  return {
    line: new RegExp(String.raw`^[ \t]{0,12}${group}(?:\s{2,}|\t+|\s*:\s+)(\S.*)$`, 'u'),
    bare: new RegExp(String.raw`^([ \t]{0,12})${group}\s*$`, 'u'),
  }
}

const OPTION_WITH_WIN = buildOptionRegexes(true)
const OPTION_POSIX = buildOptionRegexes(false)

/** Headings after which indented lines are subcommands (tightened to avoid matching prose sentences). */
const COMMAND_HEADING = new RegExp(
  String.raw`^(?:<(?:sub)?commands?>|`
  + String.raw`(?:(?:available|common|core|main|management|basic|other|additional)\s+)?(?:sub)?commands?|`
  + String.raw`(?:[\w\s,-]{0,80}\b(?:(?:sub)?commands?|actions?|verbs?)\b[^:\n]{0,40}):)\s*$`,
  'iu',
)

/** Headings that end a list of subcommands. */
const OTHER_HEADING = new RegExp(
  String.raw`^\s*(?:<(?:switches?|options?|flags?)>|`
  + String.raw`(?:(?:global |common |general |additional |other )?`
  + String.raw`(?:options?|switches?|flags?|arguments?|environment|examples?|see also|description|notes?|files?|exit status|usage)\b))`,
  'iu',
)

/** Measure visual indentation of a line, expanding tabs to four spaces. */
function indentWidth(line: string): number {
  let width = 0
  for (const char of line) {
    if (char === ' ') width += 1
    else if (char === '\t') width += 4
    else break
  }
  return width
}

/**
 * Read the subcommands and options a help text lists. It understands GNU `--help`, `git`-style grouped commands,
 * `Commands:` sections of Node/Python/Go tools, `nmap` colon-separated flags, Blender/Chromium `or`-joined and
 * next-line descriptions, `7z` `<Commands>`/`a : desc`, and Windows `/switch` lists.
 * @param text - the help text.
 * @param platform - optional platform (`'win32'` enables `/switch`; non-`'win32'` disables it; default allows single-segment switches).
 * @returns the subcommands and options, at most 200 of each.
 */
export function parseHelp(text: string, platform?: string): { commands: AppCommand[]; options: AppOption[] } {
  const commands: AppCommand[] = []
  const options: AppOption[] = []
  const optionRegex = platform !== undefined && platform !== 'win32' ? OPTION_POSIX : OPTION_WITH_WIN
  const lines = text.replace(/\r/gu, '').replace(/.\x08/gu, '').split('\n')
  let inCommands = false
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? ''
    const indented = /^\s+\S/u.test(line)
    if (!indented && line.trim() !== '') {
      if (OTHER_HEADING.test(line)) inCommands = false
      else if (COMMAND_HEADING.test(line)) inCommands = true
      // A non-indented line that is neither heading (git's "start a working area …") keeps the current state.
    }
    const option = optionRegex.line.exec(line)
    if (option !== null) {
      const flags = (option[1] ?? '').trim()
      if (options.length < 200 && !options.some(seen => seen.flags === flags)) {
        options.push({ flags, description: (option[2] ?? '').trim() })
      }
      continue
    }
    const bareOption = optionRegex.bare.exec(line)
    if (bareOption !== null) {
      const next = lines[index + 1] ?? ''
      if (next.trim() !== '' && indentWidth(next) > indentWidth(line) && !optionRegex.line.test(next) && !optionRegex.bare.test(next)) {
        const flags = (bareOption[2] ?? '').trim()
        if (options.length < 200 && !options.some(seen => seen.flags === flags)) {
          options.push({ flags, description: next.trim() })
        }
        index++
        continue
      }
    }
    if (inCommands && indented) {
      const command = /^\s{1,12}([a-z][\w.:-]*(?:,\s*[a-z][\w.:-]*)*)(?:\s+(?:<[^>]+>|\[[^\]]+\]))*(?:\s{2,}|\t+|\s*:\s+)(\S.*)$/u
        .exec(line)
      if (command !== null) {
        const name = (command[1] ?? '').split(',')[0]?.trim() ?? ''
        if (name !== '' && commands.length < 200 && !commands.some(seen => seen.name === name)) {
          commands.push({ name, description: (command[2] ?? '').trim() })
        }
        continue
      }
      // A command with its description on the next, deeper-indented line.
      const bare = /^(\s{1,12})([a-z][\w.:-]*)\s*$/u.exec(line)
      const next = lines[index + 1] ?? ''
      if (bare !== null && /^\s+\S/u.test(next) && indentWidth(next) > indentWidth(line)) {
        const name = bare[2] ?? ''
        if (commands.length < 200 && !commands.some(seen => seen.name === name)) {
          commands.push({ name, description: next.trim() })
        }
      }
    }
  }
  return { commands, options }
}

/** Error banners produced when a tool rejects `--help` instead of printing usage. */
const HELP_ERROR_BANNER = new RegExp(
  String.raw`\b(?:command line error|unsupported (?:command|option|switch)|unknown (?:option|flag|command|argument)|`
  + String.raw`unrecognized (?:option|argument)|invalid (?:option|flag|switch))\b`,
  'iu',
)

/**
 * Whether a command's output reads as help rather than an error or a started program.
 * @param output - what it printed.
 * @returns true for help text.
 */
export function looksLikeHelp(output: string): boolean {
  const lines = output.split('\n').filter(line => line.trim() !== '')
  if (lines.length < 3) return false
  const flagLines = lines.filter(line => /^\s*(?:--?[A-Za-z0-9?]|\/[A-Za-z0-9?])/u.test(line)).length
  if (flagLines >= 2) return true
  if (HELP_ERROR_BANNER.test(output)) return false
  return /^\s*(?:usage|options|commands|syntax)\b|\b(?:usage:|options:|commands:|syntax:|<commands>|<switches>)/imu.test(output)
    || (/\busage\b|\boptions?\b|\bcommands?\b|\bsyntax\b/iu.test(output) && flagLines >= 1)
}

/**
 * Find the first line that carries a version number.
 * @param output - what a version command printed.
 * @returns the line, or undefined when none has a version.
 */
export function versionLine(output: string): string | undefined {
  return output.split('\n').map(line => line.trim()).find(line => /\d+\.\d+/u.test(line) && line.length <= 200)
}

// ---------------------------------------------------------------- companions

/** Folders every Linux program installs into. */
const SHARED_DIRS: ReadonlySet<string> = new Set(['/usr/bin', '/bin', '/usr/local/bin', '/usr/sbin', '/sbin', '/snap/bin', '/usr/games'])

/** Executables that should never be picked up as companion CLIs. */
const NOT_A_COMPANION = new RegExp(
  String.raw`^(?:old[_-]|unins\d*|uninst\w*|uninstall\w*|setup|update|updater|helper|crashpad_handler|crashreporter|`
  + String.raw`vc_?redist|msiexec|hh|maintenancetool)`
  + String.raw`|(?:[_.-])(?:uninst\w*|uninstall\w*|setup|installer|updater|error[_-]?reporter|service)\.exe$`,
  'iu',
)

/** Whether a directory is a shared OS folder whose neighbours belong to unrelated programs. */
function isSharedDir(dir: string): boolean {
  const normalized = dir.replaceAll('\\', '/').replace(/\/+$/u, '').toLowerCase()
  if (SHARED_DIRS.has(normalized)) return true
  if (/^[a-z]:$/u.test(normalized)) return true
  if (/^[a-z]:\/(?:windows(?:\/(?:system32|syswow64))?|program files(?: \(x86\))?)$/u.test(normalized)) return true
  return /\/microsoft\/windowsapps$/u.test(normalized)
}

/** Collapse spaces, hyphens and underscores so `Antigravity IDE` matches `antigravity-ide`. */
function normalizeStem(value: string): string {
  return value.toLowerCase().replace(/[\s_-]+/gu, '')
}

/**
 * Command-line tools that ship beside a window program: `bin\code.cmd` beside VS Code, `bin\antigravity-ide.cmd`
 * beside `Antigravity IDE.exe`, `7z.exe` beside `7zFM.exe`, `blender.exe` beside `blender-launcher.exe`,
 * `devenv.com` beside `devenv.exe`, `*-cli.exe` and the like.
 * @param executable - the app's main program.
 * @param list - lists files in a folder; replaceable in tests.
 * @returns candidate paths, at most eight.
 */
export function companionCandidates(executable: string, list: (dir: string) => string[] = safeListFiles): string[] {
  const dir = dirname(executable)
  const stem = basename(executable, extname(executable)).toLowerCase()
  const normStem = normalizeStem(stem)
  const isWinPath = process.platform === 'win32' || /^[A-Za-z]:[\\/]/u.test(executable)
  const normalizePath = (value: string): string => isWinPath ? value.toLowerCase() : value
  const found: string[] = []
  const seen = new Set<string>()
  // A program already in a bin folder finds its own folder again through ../bin; it is never its own companion.
  const selfKey = normalizePath(resolve(executable))
  const take = (path: string) => {
    const full = resolve(path)
    const key = normalizePath(full)
    if (key !== selfKey && !seen.has(key) && found.length < 8) {
      seen.add(key)
      found.push(full)
    }
  }
  // A program in a folder every program shares has no companions there: its neighbours are other programs.
  if (isSharedDir(dir)) return found
  const launcherBase = stem.endsWith('-launcher') ? stem.slice(0, -'-launcher'.length) : undefined
  for (const name of list(dir)) {
    const lower = name.toLowerCase()
    if (NOT_A_COMPANION.test(lower)) continue
    if (lower === `${stem}.com` || /(?:^|[-_.])cli\.(?:exe|cmd|com)$/u.test(lower) || /-cmd\.exe$/u.test(lower)) {
      take(join(dir, name))
      continue
    }
    if (lower.endsWith('.exe')) {
      const other = basename(name, extname(name)).toLowerCase()
      if ((launcherBase !== undefined && other === launcherBase)
        || (other.length >= 2 && other.length < stem.length && stem.startsWith(other))) {
        take(join(dir, name))
      }
    }
  }
  for (const sub of ['bin', join('..', 'bin')]) {
    const binDir = join(dir, sub)
    for (const name of list(binDir)) {
      const lower = name.toLowerCase()
      if (NOT_A_COMPANION.test(lower)) continue
      // A bin folder beside the app holds its command line, named like it (code.cmd beside Code.exe,
      // antigravity-ide.cmd beside Antigravity IDE.exe, git.exe beside git-cmd.exe).
      const other = basename(name, extname(name)).toLowerCase()
      const normOther = normalizeStem(other)
      const related = normOther.length >= 2 && (
        normOther === normStem
        || (normOther.length >= 3 && (normOther.includes(normStem) || normStem.includes(normOther)))
        || (normStem.length >= 2 && normOther.startsWith(normStem))
        || normStem.startsWith(normOther)
      )
      if (related && (/\.(?:cmd|bat|com|exe)$/iu.test(name) || extname(name) === '')) take(join(binDir, name))
    }
  }
  return found
}

/** List regular files (including symlinks to files) in a folder so subdirectories do not consume companion slots. */
function safeListFiles(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => {
        if (entry.isFile()) return true
        if (!entry.isSymbolicLink()) return false
        try {
          return statSync(join(dir, entry.name)).isFile()
        } catch (error) {
          // Dangling symlink in the app folder.
          void error
          return false
        }
      })
      .map(entry => entry.name)
  } catch (error) {
    // No such folder beside this app.
    void error
    return []
  }
}

function safeList(dir: string): string[] {
  try {
    return readdirSync(dir)
  } catch (error) {
    // No such folder on this system.
    void error
    return []
  }
}

// ---------------------------------------------------------------- system registrations

/**
 * PowerShell that reads what Windows registers for one program (environment `HDC_APP_EXE`): its version resource,
 * the file types and link protocols it opens (including direct `HKCR\<scheme>` URL protocols), the automation COM
 * classes it serves (64-bit and 32-bit `WOW6432Node`), and its running instances.
 */
export const WINDOWS_REGISTRATIONS = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$exe = $env:HDC_APP_EXE
$file = [IO.Path]::GetFileName($exe)
$out = [ordered]@{
  fileTypes = @(); protocols = @(); com = @(); running = @()
  fileVersion = ''; company = ''; product = ''; fileDescription = ''
}
if (Test-Path -LiteralPath $exe) {
  $info = [Diagnostics.FileVersionInfo]::GetVersionInfo($exe)
  $out.fileVersion = [string]$info.FileVersion; $out.company = [string]$info.CompanyName
  $out.product = [string]$info.ProductName; $out.fileDescription = [string]$info.FileDescription
}
# The registry holds thousands of classes; it is read by compiled code, which takes a second where the PowerShell
# registry provider takes minutes.
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.IO; using Microsoft.Win32;
public static class HdcReg {
  static string CommandExe(string command) {
    if (string.IsNullOrEmpty(command)) return null;
    var s = command.Trim();
    if (s.Length == 0) return null;
    if (s[0] == '"') {
      var end = s.IndexOf('"', 1);
      return end > 1 ? s.Substring(1, end - 1).Trim() : s.Trim('"');
    }
    var exeIdx = s.IndexOf(".exe", StringComparison.OrdinalIgnoreCase);
    if (exeIdx > 0) {
      var after = exeIdx + 4;
      if (after == s.Length || char.IsWhiteSpace(s[after])) return s.Substring(0, after).Trim();
    }
    var sp = s.IndexOf(' ');
    return sp > 0 ? s.Substring(0, sp) : s;
  }
  static bool Uses(string command, string fullExe, string file) {
    var target = CommandExe(command);
    if (string.IsNullOrEmpty(target)) return false;
    target = Environment.ExpandEnvironmentVariables(target);
    if (!string.IsNullOrEmpty(fullExe) && string.Equals(target, fullExe, StringComparison.OrdinalIgnoreCase)) return true;
    try {
      return string.Equals(Path.GetFileName(target), file, StringComparison.OrdinalIgnoreCase);
    } catch (Exception) {
      return false;
    }
  }
  static string Read(RegistryKey root, string path) {
    try {
      using (var key = root.OpenSubKey(path)) { return key == null ? null : key.GetValue("") as string; }
    } catch (Exception) { return null; }
  }
  static bool HasSubKey(RegistryKey root, string path) {
    try { using (var key = root.OpenSubKey(path)) { return key != null; } } catch (Exception) { return false; }
  }
  public static string[] SupportedTypes(string file) {
    var found = new List<string>();
    foreach (var hive in new[] { Registry.CurrentUser, Registry.LocalMachine }) {
      try {
        using (var key = hive.OpenSubKey("Software\\Classes\\Applications\\" + file + "\\SupportedTypes")) {
          if (key != null) found.AddRange(key.GetValueNames());
        }
      } catch (Exception) { }
    }
    return found.ToArray();
  }
  public static string[][] Registered(string fullExe, string file) {
    var types = new List<string>(); var links = new List<string>();
    foreach (var hive in new[] { Registry.LocalMachine, Registry.CurrentUser }) {
      try {
        using (var registered = hive.OpenSubKey("SOFTWARE\\RegisteredApplications")) {
          if (registered == null) continue;
          foreach (var name in registered.GetValueNames()) {
            var path = registered.GetValue(name) as string;
            if (string.IsNullOrEmpty(path)) continue;
            using (var capabilities = hive.OpenSubKey(path)) {
              if (capabilities == null) continue;
              var files = capabilities.OpenSubKey("FileAssociations"); var urls = capabilities.OpenSubKey("URLAssociations");
              var progIds = new List<string>();
              foreach (var key in new[] { files, urls }) {
                if (key == null) continue;
                foreach (var v in key.GetValueNames()) {
                  var id = key.GetValue(v) as string;
                  if (!string.IsNullOrEmpty(id) && !progIds.Contains(id)) progIds.Add(id);
                }
              }
              var mine = false;
              for (var i = 0; i < progIds.Count && i < 5 && !mine; i++) {
                mine = Uses(Read(Registry.ClassesRoot, progIds[i] + "\\shell\\open\\command"), fullExe, file);
              }
              if (mine) {
                if (files != null) types.AddRange(files.GetValueNames());
                if (urls != null) links.AddRange(urls.GetValueNames());
              }
              if (files != null) files.Dispose();
              if (urls != null) urls.Dispose();
            }
          }
        }
      } catch (Exception) { }
    }
    return new[] { types.ToArray(), links.ToArray() };
  }
  public static string[] DirectProtocols(string fullExe, string file) {
    var found = new List<string>();
    var skip = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
      "CLSID", "Interface", "TypeLib", "AppID", "Applications", "WOW6432Node"
    };
    foreach (var name in Registry.ClassesRoot.GetSubKeyNames()) {
      if (name.Length == 0 || name[0] == '.' || skip.Contains(name)) continue;
      try {
        using (var key = Registry.ClassesRoot.OpenSubKey(name)) {
          if (key == null || key.GetValue("URL Protocol") == null) continue;
          if (Uses(Read(key, "shell\\open\\command"), fullExe, file) && !found.Contains(name)) found.Add(name);
        }
      } catch (Exception) { }
    }
    return found.ToArray();
  }
  public static string[] Com(string fullExe, string file) {
    var found = new List<string>();
    foreach (var clsidRoot in new[] { "CLSID", "WOW6432Node\\CLSID" }) {
      using (var classes = Registry.ClassesRoot.OpenSubKey(clsidRoot)) {
        if (classes == null) continue;
        foreach (var id in classes.GetSubKeyNames()) {
          if (!Uses(Read(classes, id + "\\LocalServer32"), fullExe, file)) continue;
          var progIds = new List<string>();
          foreach (var name in new[] { "VersionIndependentProgID", "ProgID" }) {
            var value = Read(classes, id + "\\" + name);
            if (!string.IsNullOrEmpty(value) && !progIds.Contains(value)) progIds.Add(value);
          }
          if (progIds.Count == 0) continue;
          var isApp = false;
          foreach (var p in progIds) { if (p.EndsWith(".Application", StringComparison.OrdinalIgnoreCase)) isApp = true; }
          var insertable = HasSubKey(classes, id + "\\Insertable");
          var scriptable = isApp || HasSubKey(classes, id + "\\Programmable") || HasSubKey(classes, id + "\\TypeLib");
          // Skip non-automation OLE embeddable document classes (such as Paint.Picture).
          if (insertable && !scriptable) continue;
          foreach (var p in progIds) { if (!found.Contains(p)) found.Add(p); }
        }
      }
    }
    return found.ToArray();
  }
}
'@
$out.fileTypes += @([HdcReg]::SupportedTypes($file))
$registered = [HdcReg]::Registered($exe, $file)
$out.fileTypes += @($registered[0])
$out.protocols += @($registered[1])
$out.protocols += @([HdcReg]::DirectProtocols($exe, $file))
# Application objects first: they are what scripts create.
$com = @([HdcReg]::Com($exe, $file))
$out.com = @($com | Where-Object { $_ -like '*.Application' }) + @($com | Where-Object { $_ -notlike '*.Application' })
foreach ($proc in Get-Process) {
  if ($proc.Path -and $proc.Path -eq $exe) {
    $out.running += [ordered]@{ pid = $proc.Id; title = [string]$proc.MainWindowTitle }
  }
}
$out.fileTypes = @($out.fileTypes | Where-Object { $_ } | Select-Object -Unique)
$out.protocols = @($out.protocols | Where-Object { $_ } | Select-Object -Unique)
$out.com = @($out.com | Where-Object { $_ } | Select-Object -Unique)
$out | ConvertTo-Json -Compress -Depth 4
`

/** What {@link WINDOWS_REGISTRATIONS} prints. */
interface WindowsRegistrations {
  fileTypes?: string[]
  protocols?: string[]
  com?: string[]
  running?: { pid: number; title: string }[]
  fileVersion?: string
  company?: string
  product?: string
  fileDescription?: string
}

/** Split an `Exec=` line from a D-Bus `.service` file, stripping surrounding single or double quotes. */
function splitDbusExec(exec: string): string[] {
  const words: string[] = []
  let current = ''
  let quote: '"' | "'" | '' = ''
  for (let i = 0; i < exec.length; i++) {
    const ch = exec[i] ?? ''
    if (quote !== '') {
      if (ch === quote) quote = ''
      else current += ch
      continue
    }
    if (ch === '"' || ch === "'") { quote = ch; continue }
    if (/\s/u.test(ch)) {
      if (current !== '') { words.push(current); current = '' }
      continue
    }
    current += ch
  }
  if (current !== '') words.push(current)
  return words
}

/**
 * The D-Bus names that start a program, from service files such as `/usr/share/dbus-1/services/*.service`.
 * @param files - each service file's text.
 * @param program - the program's file name (or Flatpak app id).
 * @returns the bus names whose `Exec` runs it.
 */
export function dbusNamesFor(files: readonly string[], program: string): string[] {
  const names: string[] = []
  for (const text of files) {
    const name = /^Name=(.+)$/mu.exec(text)?.[1]?.trim()
    const exec = /^Exec=(.+)$/mu.exec(text)?.[1]?.trim() ?? ''
    if (name === undefined || exec === '') continue
    const words = splitDbusExec(exec)
    let cmdIndex = 0
    if (posix.basename(words[0] ?? '') === 'env') {
      cmdIndex = 1
      while (cmdIndex < words.length) {
        const token = words[cmdIndex] ?? ''
        if (!/^[A-Za-z_][A-Za-z0-9_]*=/u.test(token) && !token.startsWith('-')) break
        cmdIndex++
      }
    }
    const execProgram = words[cmdIndex] ?? ''
    const execBase = posix.basename(execProgram)
    const matched = execBase === program
      || (execBase === 'flatpak' && words[cmdIndex + 1] === 'run' && words.slice(cmdIndex + 2).includes(program))
    if (matched && !names.includes(name)) names.push(name)
  }
  return names
}

/**
 * Keep the name, synopsis and description sections of a manual page, without backspace overstrikes.
 * @param text - the page as `man` printed it.
 * @param limit - longest summary kept.
 * @returns the summary.
 */
export function manualSummary(text: string, limit = 4_000): string {
  const clean = text.replace(/.\x08/gu, '').replace(/\r/gu, '')
  const end = clean.search(/\n(?:OPTIONS|COMMANDS|EXAMPLES|SEE ALSO)\n/u)
  return (end > 0 ? clean.slice(0, end) : clean).trim().slice(0, limit)
}

/**
 * Folders where an app is likely to keep its settings and data.
 * @param app - the app.
 * @param platform - `process.platform`.
 * @param environment - the process environment, for the Windows profile folders.
 * @param home - the home folder.
 * @returns candidate folders; the probe keeps the ones that exist.
 */
export function dataDirCandidates(
  app: InstalledApp, platform: string, environment: Readonly<Record<string, string | undefined>>, home: string,
): string[] {
  const names = new Set<string>()
  const add = (value: string | undefined) => { if (value !== undefined && value.trim() !== '') names.add(value.trim()) }
  // Only the app's own names: a publisher's folder (AppData\Roaming\Microsoft) holds every product it makes.
  add(app.name)
  if (app.executable !== undefined) add(basename(app.executable, extname(app.executable)))
  const dirs: string[] = []
  if (platform === 'win32') {
    for (const root of [environment['APPDATA'], environment['LOCALAPPDATA'], environment['ProgramData']]) {
      if (root === undefined || root === '') continue
      for (const name of names) dirs.push(join(root, name))
    }
    if (app.kind === 'store' && app.packageId !== undefined && environment['LOCALAPPDATA'] !== undefined) {
      dirs.push(join(environment['LOCALAPPDATA'], 'Packages', app.packageId.split('!')[0] ?? ''))
    }
  } else {
    const lower = [...names].map(name => name.toLowerCase().replace(/\s+/gu, '-'))
    for (const name of [...names, ...lower]) {
      dirs.push(join(home, '.config', name), join(home, '.local', 'share', name), join(home, `.${name}`))
    }
    if (app.kind === 'flatpak' && app.packageId !== undefined) dirs.push(join(home, '.var', 'app', app.packageId))
    if (app.kind === 'snap' && app.executable !== undefined) dirs.push(join(home, 'snap', basename(app.executable)))
  }
  return [...new Set(dirs)]
}

// ---------------------------------------------------------------- the probe

/** Shells and interpreters that ship beside apps without being their command line. */
const GENERIC_TOOLS: ReadonlySet<string> = new Set([
  'bash', 'sh', 'zsh', 'dash', 'cmd', 'powershell', 'pwsh', 'conhost',
  'python', 'python3', 'pythonw', 'perl', 'node', 'env', 'start', 'mintty',
])

/**
 * Order command lines so the app's own comes first: the one named like the app or its program, then the ones with
 * the most commands and options.
 * @param clis - the command lines that answered.
 * @param app - the app.
 * @returns them, best first, at most four.
 */
export function rankClis(clis: readonly AppCli[], app: InstalledApp): AppCli[] {
  const words = new Set(app.name.toLowerCase().split(/[^a-z0-9]+/u).filter(word => word.length > 1))
  const own = app.executable === undefined
    ? undefined
    : basename(app.executable.replaceAll('\\', '/'), extname(app.executable)).toLowerCase()
  if (own !== undefined) words.add(own)
  const normOwn = own === undefined ? undefined : normalizeStem(own)
  const normName = normalizeStem(app.name)
  const score = (cli: AppCli): number => {
    const stem = basename(cli.label.replaceAll('\\', '/'), extname(cli.label)).toLowerCase()
    const normStem = normalizeStem(stem)
    let named = 0
    if ((own !== undefined && (stem === own || normStem === normOwn)) || normStem === normName) named = 3_000
    else if (words.has(stem)) named = 2_000
    else if ([...words].some(word => stem.startsWith(word) || word.startsWith(stem))) named = 1_000
    return named + cli.commands.length * 2 + cli.options.length
  }
  return [...clis].sort((a, b) => score(b) - score(a)).slice(0, 4)
}

/** Options of {@link probeApp}. */
export interface ProbeOptions {
  /** The id the app is connected under. */
  id: string
  /** Runs commands; {@link runProbe} when unset. */
  run?: ProbeRunner | undefined
  platform?: string | undefined
  environment?: Readonly<Record<string, string | undefined>> | undefined
  home?: string | undefined
  /** Per-command deadline. */
  timeoutMs?: number | undefined
}

/**
 * Probe one app. Nothing here opens the app's window: Windows window programs are never started for help, and Linux
 * programs are asked for help without a display or session D-Bus.
 * @param app - the app from discovery.
 * @param options - id, runner and platform.
 * @returns the app's profile, without the checks of its first server run.
 */
export async function probeApp(app: InstalledApp, options: ProbeOptions): Promise<AppProfile> {
  const platform = options.platform ?? process.platform
  const environment = options.environment ?? process.env
  const home = options.home ?? homedir()
  const run = options.run ?? runProbe
  const timeoutMs = options.timeoutMs ?? 6_000
  const probedApp: InstalledApp = { ...app }
  const notes: string[] = []
  const fileTypes: string[] = []
  const protocols: string[] = []
  for (const mime of probedApp.mimeTypes ?? []) {
    if (mime.toLowerCase().startsWith('x-scheme-handler/')) {
      const scheme = mime.slice('x-scheme-handler/'.length).trim()
      if (scheme !== '' && !protocols.includes(scheme)) protocols.push(scheme)
    } else if (!fileTypes.includes(mime)) {
      fileTypes.push(mime)
    }
  }
  let accessibility: AppProfile['accessibility']
  if (platform === 'win32') {
    accessibility = { api: 'uia', ready: true, note: 'Windows UI Automation reads and operates the app\'s windows.' }
  } else if (platform === 'linux') {
    accessibility = { api: 'atspi', ready: false, note: '' }
  } else {
    accessibility = { api: 'none', ready: false, note: 'Window automation is not available on this platform.' }
  }
  const profile: AppProfile = {
    format: 1, id: options.id, name: probedApp.name, platform, probedAt: new Date().toISOString(), app: probedApp,
    clis: [], fileTypes, protocols, com: [], dbus: [], dataDirs: [],
    accessibility,
    running: [], checks: [], notes,
  }
  const binary = probedApp.executable === undefined ? undefined : readBinary(probedApp.executable)
  if (binary !== undefined) profile.binary = binary
  else if (probedApp.executable !== undefined) {
    notes.push(`The program file ${probedApp.executable} could not be read, so its type is unknown.`)
  }

  // The command line: scrub secrets and ELECTRON_RUN_AS_NODE; on Linux also suppress display and session D-Bus.
  const scrubbedEnv = scrubEnvironment(environment)
  const helpEnvironment: Record<string, string | undefined> = platform === 'win32'
    ? { ...scrubbedEnv }
    : {
      ...scrubbedEnv,
      DISPLAY: undefined,
      WAYLAND_DISPLAY: undefined,
      DBUS_SESSION_BUS_ADDRESS: undefined,
      XDG_SESSION_TYPE: undefined,
      QT_QPA_PLATFORM: undefined,
      GDK_BACKEND: 'x11',
      NO_AT_BRIDGE: '1',
    }

  const ask = async (command: string[], label: string): Promise<AppCli | undefined> => {
    const flags = platform === 'win32' ? ['--help', '-h', '/?'] : ['--help', '-h']
    let best: {
      flag: string
      help: string
      parsed: { commands: AppCommand[]; options: AppOption[] }
      code: number | null
      score: number
    } | undefined
    for (const flag of flags) {
      const result = await run([...command, flag], { timeoutMs, env: helpEnvironment })
      const output = `${result.stdout}\n${result.stderr}`.trim()
      // A program that waits instead of answering (an interactive shell or a window) will not answer another flag either.
      if (result.timedOut && !looksLikeHelp(output)) return undefined
      if (!looksLikeHelp(output)) continue
      const help = output.slice(0, MAX_HELP)
      const parsed = parseHelp(help, platform)
      const score = (result.code === 0 ? 10_000 : 0) + parsed.commands.length * 2 + parsed.options.length
      if (best === undefined || score > best.score) best = { flag, help, parsed, code: result.code, score }
      if (result.code === 0) break
    }
    if (best === undefined) return undefined
    const versionRun = await run([...command, '--version'], { timeoutMs, env: helpEnvironment })
    const versionOutput = `${versionRun.stdout}\n${versionRun.stderr}`
    const versionFromFlag = versionRun.timedOut || (versionRun.code !== 0 && HELP_ERROR_BANNER.test(versionOutput))
      ? undefined
      : versionLine(versionOutput)
    const version = versionFromFlag ?? versionLine(best.help)
    return { command, label, helpFlag: best.flag, help: best.help, version, ...best.parsed }
  }

  const askableCompanion = (path: string): boolean => {
    if (platform !== 'win32') return !elevatesPrivileges(path)
    if (/\.(?:cmd|bat|com)$/iu.test(path)) return true
    return readBinary(path)?.subsystem === 'console'
  }
  const askableMain = (path: string): boolean => {
    if (platform !== 'win32') return !elevatesPrivileges(path)
    if (/\.(?:cmd|bat|com)$/iu.test(path)) return true
    return binary?.subsystem === 'console'
  }

  // The registry read runs while the command lines are asked.
  const registrations = platform === 'win32' && probedApp.executable !== undefined
    ? run(
      ['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand',
        Buffer.from(WINDOWS_REGISTRATIONS, 'utf16le').toString('base64')],
      { timeoutMs: 60_000, env: { ...scrubbedEnv, HDC_APP_EXE: probedApp.executable } },
    )
    : undefined

  if (probedApp.kind === 'flatpak' && probedApp.packageId !== undefined) {
    const cli = await ask(['flatpak', 'run', probedApp.packageId], probedApp.packageId)
    if (cli !== undefined) profile.clis.push(cli)
  } else if (probedApp.executable !== undefined) {
    const own = basename(probedApp.executable, extname(probedApp.executable)).toLowerCase()
    const candidates: string[] = []
    if (askableMain(probedApp.executable)) {
      candidates.push(probedApp.executable)
    } else if (binary?.subsystem === 'gui') {
      notes.push(
        `${basename(probedApp.executable)} is a window program, so it was not started for --help;`
        + ' its launch arguments still work through the launch tool.',
      )
    } else if (platform !== 'win32') {
      notes.push(
        `${basename(probedApp.executable)} asks for administrator rights, so it was not started for --help;`
        + ' run it yourself or through launch when the person agrees to enter their password.',
      )
    }
    for (const companion of companionCandidates(probedApp.executable)) {
      const stem = basename(companion, extname(companion)).toLowerCase()
      // Shells and interpreters shipped beside an app (Git's bash.exe) are not the app's own command line.
      if (GENERIC_TOOLS.has(stem) && stem !== own) continue
      if (existsSync(companion) && askableCompanion(companion)) candidates.push(companion)
    }
    const capped = candidates.slice(0, 6)
    if (platform === 'win32') {
      // Probe native executables first so a sibling `.bat`/`.cmd` wrapper (like pycharm.bat beside pycharm.exe)
      // is skipped when the native console executable already answered.
      const nativeCandidates = capped.filter(path => !/\.(?:bat|cmd)$/iu.test(path))
      const batchCandidates = capped.filter(path => /\.(?:bat|cmd)$/iu.test(path))
      const nativeAnswers = (await Promise.all(nativeCandidates.map(path => ask([path], basename(path)))))
        .filter((cli): cli is AppCli => cli !== undefined)
      const answeredStems = new Set(nativeAnswers.map((cli) => {
        const cmdPath = cli.command[0] ?? ''
        return `${dirname(cmdPath).toLowerCase()}|${basename(cmdPath, extname(cmdPath)).toLowerCase()}`
      }))
      const remainingBatch = batchCandidates.filter((path) => {
        const key = `${dirname(path).toLowerCase()}|${basename(path, extname(path)).toLowerCase()}`
        return !answeredStems.has(key)
      })
      const batchAnswers = (await Promise.all(remainingBatch.map(path => ask([path], basename(path)))))
        .filter((cli): cli is AppCli => cli !== undefined)
      profile.clis = rankClis([...nativeAnswers, ...batchAnswers], probedApp)
    } else {
      const answers = await Promise.all(capped.map(path => ask([path], basename(path))))
      profile.clis = rankClis(answers.filter((cli): cli is AppCli => cli !== undefined), probedApp)
    }
  }
  if (profile.clis.length === 0) {
    notes.push('No command-line interface answered --help; the app is operated through its windows and its registered interfaces.')
  }

  if (registrations !== undefined) {
    const result = await registrations
    if (result.timedOut) {
      notes.push('Windows registrations could not be read: timed out.')
    } else if (result.code !== 0) {
      const detail = result.stderr.trim().slice(0, 300) || `exit code ${String(result.code)}`
      notes.push(`Windows registrations could not be read: ${detail}`)
    } else {
      try {
        const jsonLine = result.stdout.trim().split('\n').filter(line => line.trim().startsWith('{')).pop() ?? result.stdout
        const found = JSON.parse(jsonLine) as WindowsRegistrations
        profile.fileTypes = [...new Set([...profile.fileTypes, ...found.fileTypes ?? []])]
        profile.protocols = [...new Set([...profile.protocols, ...found.protocols ?? []])]
        profile.com = [...found.com ?? []]
        profile.running = [...found.running ?? []]
        if (profile.binary !== undefined) {
          Object.assign(profile.binary, {
            fileVersion: found.fileVersion || undefined, company: found.company || undefined,
            product: found.product || undefined, fileDescription: found.fileDescription || undefined,
          })
        }
      } catch (error) {
        notes.push(`Windows registrations could not be read: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  if (platform === 'linux') {
    const program = probedApp.executable === undefined ? undefined : basename(probedApp.executable)
    const dpkgTimeoutMs = options.timeoutMs ?? 15_000
    const dpkgTask = async (): Promise<void> => {
      if (probedApp.version !== undefined || probedApp.executable === undefined) return
      const owner = await run(['dpkg-query', '-S', probedApp.executable], { timeoutMs: dpkgTimeoutMs })
      const pkg = /^([^:\s]+)(?::\S+)?:\s/u.exec(owner.stdout)?.[1]
      if (pkg !== undefined) {
        const version = await run(['dpkg-query', '-W', '-f=${Version}', pkg], { timeoutMs: dpkgTimeoutMs })
        if (version.code === 0 && version.stdout.trim() !== '') probedApp.version = version.stdout.trim()
      }
    }
    const manTask = async (): Promise<void> => {
      if (program === undefined) return
      const manual = await run(
        ['man', '-P', 'cat', program],
        { timeoutMs, env: { ...scrubbedEnv, MANWIDTH: '100', MAN_KEEP_FORMATTING: undefined } },
      )
      if (manual.code === 0 && manual.stdout.trim() !== '') profile.manual = manualSummary(manual.stdout)
    }
    const atspiTask = async (): Promise<void> => {
      const checkScript = 'import gi; gi.require_version("Atspi", "2.0"); '
        + 'from gi.repository import Atspi; print(Atspi.get_desktop(0).get_child_count())'
      const atspi = await run(['python3', '-c', checkScript], { timeoutMs })
      const count = Number(atspi.stdout.trim())
      const ready = atspi.code === 0 && Number.isFinite(count) && count > 0
      if (ready) {
        profile.accessibility = { api: 'atspi', ready: true, note: 'AT-SPI reads and operates the app\'s windows.' }
      } else {
        const note = atspi.code === 0
          ? 'AT-SPI is installed, but no desktop apps appear on the accessibility bus'
            + ' (turn on assistive technologies); only the command line and launch tools work.'
          : 'AT-SPI is not available (install python3-gi and gir1.2-atspi-2.0 and turn on'
            + ' assistive technologies); only the command line and launch tools work.'
        profile.accessibility = { api: 'atspi', ready: false, note }
      }
    }
    // D-Bus activation (including Flatpak service exports).
    const dataDirs = (environment['XDG_DATA_DIRS'] || '/usr/local/share:/usr/share').split(':').filter(dir => dir !== '')
    const serviceDirs = [...new Set([
      '/usr/share/dbus-1/services',
      join(home, '.local', 'share', 'dbus-1', 'services'),
      '/var/lib/flatpak/exports/share/dbus-1/services',
      join(home, '.local', 'share', 'flatpak', 'exports', 'share', 'dbus-1', 'services'),
      ...dataDirs.map(dir => join(dir, 'dbus-1', 'services')),
    ])]
    const serviceFiles = serviceDirs.flatMap(dir => safeList(dir).filter(name => name.endsWith('.service')).map((name) => {
      try {
        return readFileSync(join(dir, name), 'utf8')
      } catch (error) {
        // Unreadable service file is skipped.
        void error
        return ''
      }
    }))
    const dbusTarget = program ?? (probedApp.kind === 'flatpak' ? probedApp.packageId : undefined)
    profile.dbus = dbusTarget === undefined ? [] : dbusNamesFor(serviceFiles, dbusTarget)
    if (probedApp.packageId !== undefined && /^\s*DBusActivatable\s*=\s*true\s*$/mu.test(safeRead(probedApp.source))) {
      const busName = probedApp.packageId.endsWith('.desktop')
        ? probedApp.packageId.slice(0, -'.desktop'.length)
        : probedApp.packageId
      if (busName !== '' && !profile.dbus.includes(busName)) profile.dbus.push(busName)
    }
    // Running instances.
    if (probedApp.executable !== undefined) profile.running = runningOnLinux(probedApp.executable)
    await Promise.all([dpkgTask(), manTask(), atspiTask()])
  }

  profile.dataDirs = dataDirCandidates(probedApp, platform, environment, home).filter((dir) => {
    try {
      return statSync(dir).isDirectory()
    } catch (error) {
      // Candidate data directory does not exist.
      void error
      return false
    }
  })
  profile.mode = controlMode(profile)
  return profile
}

function safeRead(path: string): string {
  try {
    return readFileSync(path, 'utf8')
  } catch (error) {
    // The desktop file moved since discovery.
    void error
    return ''
  }
}

/** Running processes whose program is this executable, read from `/proc` (matching resolved `/proc/<pid>/exe` realpaths). */
function runningOnLinux(executable: string): { pid: number; title: string }[] {
  const found: { pid: number; title: string }[] = []
  let targetReal: string | undefined
  try {
    targetReal = realpathSync(executable)
  } catch (error) {
    // Executable could not be resolved; fall back to cmdline matching.
    void error
  }
  for (const name of safeList('/proc')) {
    if (!/^\d+$/u.test(name)) continue
    let matched = false
    if (targetReal !== undefined) {
      try {
        matched = realpathSync(join('/proc', name, 'exe')) === targetReal
      } catch (error) {
        // Kernel thread, another user's process, or exited process.
        void error
      }
    }
    if (!matched) {
      try {
        const cmdline = readFileSync(join('/proc', name, 'cmdline'), 'utf8').split('\0')
        matched = cmdline[0] === executable || cmdline[1] === executable
      } catch (error) {
        // The process ended while the list was read.
        void error
      }
    }
    if (matched) found.push({ pid: Number(name), title: '' })
  }
  return found.slice(0, 20)
}
