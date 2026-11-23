/**
 * App Control probe: everything Hack Dev Code can learn about one installed app without opening its window. It reads
 * the executable's type, asks its command line for help and version (on Linux with no display, so no window opens),
 * looks for companion command-line tools in its folder, and reads the file types, link protocols and automation
 * interfaces (COM on Windows, D-Bus on Linux) the system registers for it. The result is the app's profile, which
 * the generated MCP server reads.
 * @module @hackdevcode/dsh-mcp-directory/app-probe
 */

import { spawn } from 'node:child_process'
import { existsSync, openSync, readdirSync, readFileSync, readSync, closeSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, extname, join, resolve } from 'node:path'
import type { InstalledApp } from './app-discovery.ts'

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

/**
 * Default runner: no shell, no window, output capped, and the whole process tree stopped at the deadline.
 * @param argv - the command and its arguments.
 * @param options - deadline, environment and standard input.
 * @returns what it printed and how it ended.
 */
export const runProbe: ProbeRunner = (argv, options) => new Promise((resolve) => {
  const [command = '', ...args] = argv
  const windowsScript = process.platform === 'win32' && /\.(?:cmd|bat)$/iu.test(command)
  const child = windowsScript
    ? spawn(process.env['ComSpec'] ?? 'cmd.exe', ['/d', '/s', '/c', `"${[command, ...args].map(quoteForCmd).join(' ')}"`], {
      windowsHide: true, windowsVerbatimArguments: true, env: options.env ?? process.env, stdio: ['pipe', 'pipe', 'pipe'],
    })
    : spawn(command, args, { windowsHide: true, env: options.env ?? process.env, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' })
  let stdout = ''
  let stderr = ''
  let timedOut = false
  let settled = false
  const finish = (code: number | null) => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    resolve({ stdout, stderr, code, timedOut })
  }
  const timer = setTimeout(() => {
    timedOut = true
    stopTree(child.pid)
    // Some programs ignore the stop; report what they printed instead of waiting for them.
    setTimeout(() => { finish(null) }, 1_000)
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

/** Quote one argument for `cmd.exe /s /c "…"`. */
function quoteForCmd(arg: string): string {
  return /^[\w.:\\/=-]+$/u.test(arg) ? arg : `"${arg.replaceAll('"', '""')}"`
}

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
      const subsystem = view.getUint16(pe + 24 + 68, true)
      return { format: 'pe', subsystem: subsystem === 2 ? 'gui' : subsystem === 3 ? 'console' : undefined }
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

// ---------------------------------------------------------------- help text

/** One flag with an optional value: `-o FILE`, `--out=<file>`, `/x`. */
const FLAG = String.raw`(?:--?|\/)[A-Za-z0-9?][\w.?-]*(?:[ =]?(?:<[^>]+>|\[[^\]]+\]|[A-Z][A-Z_]+))?`

/** An option line: one or more flags, two spaces or a tab, then the description. */
const OPTION_LINE = new RegExp(String.raw`^\s{0,8}(${FLAG}(?:,\s*${FLAG})*)(?:\s{2,}|\t+)(\S.*)$`, 'u')

/** Headings after which indented lines are subcommands. */
const COMMAND_HEADING = /\b(?:sub)?commands?\b|\bactions?:\s*$|\bverbs?\b/iu

/** Headings that end a list of subcommands. */
const OTHER_HEADING = new RegExp(String.raw`^\s*(?:(?:global |common |general )?options?|flags?|arguments?|environment|examples?|`
  + String.raw`see also|description|notes?|files?|exit status|usage)\b`, 'iu')

/**
 * Read the subcommands and options a help text lists. It understands the usual layouts: GNU `--help`, `git`-style
 * grouped commands, `Commands:` sections of Node, Python and Go tools, and Windows `/switch` lists.
 * @param text - the help text.
 * @returns the subcommands and options, at most 200 of each.
 */
export function parseHelp(text: string): { commands: AppCommand[]; options: AppOption[] } {
  const commands: AppCommand[] = []
  const options: AppOption[] = []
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
    const option = OPTION_LINE.exec(line)
    if (option !== null) {
      if (options.length < 200 && !options.some(seen => seen.flags === option[1])) options.push({ flags: option[1] ?? '', description: (option[2] ?? '').trim() })
      continue
    }
    if (inCommands && indented) {
      const command = /^\s{1,12}([a-z][\w.:-]*(?:,\s*[a-z][\w.:-]*)*)(?:\s{2,}|\t+)(\S.*)$/u.exec(line)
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
      if (bare !== null && /^\s+\S/u.test(next) && (/^\s*/u.exec(next)?.[0].length ?? 0) > (bare[1]?.length ?? 0)) {
        const name = bare[2] ?? ''
        if (commands.length < 200 && !commands.some(seen => seen.name === name)) commands.push({ name, description: next.trim() })
      }
    }
  }
  return { commands, options }
}

/**
 * Whether a command's output reads as help rather than an error or a started program.
 * @param output - what it printed.
 * @returns true for help text.
 */
export function looksLikeHelp(output: string): boolean {
  const lines = output.split('\n').filter(line => line.trim() !== '')
  if (lines.length < 3) return false
  if (/\busage\b|\boptions?\b|\bcommands?\b|\bsyntax\b/iu.test(output)) return true
  return lines.filter(line => /^\s*(?:--?|\/)\w/u.test(line)).length >= 2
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

/**
 * Command-line tools that ship beside a window program: `bin\code.cmd` beside VS Code, `devenv.com` beside
 * `devenv.exe`, `*-cli.exe` and the like.
 * @param executable - the app's main program.
 * @param list - lists a folder; replaceable in tests.
 * @returns candidate paths, at most eight.
 */
export function companionCandidates(executable: string, list: (dir: string) => string[] = safeList): string[] {
  const dir = dirname(executable)
  const stem = basename(executable, extname(executable)).toLowerCase()
  const found: string[] = []
  // A program already in a bin folder finds its own folder again through ../bin; it is never its own companion.
  const self = resolve(executable)
  const take = (path: string) => {
    const full = resolve(path)
    if (full !== self && !found.includes(full) && found.length < 8) found.push(full)
  }
  // A program in a folder every program shares has no companions there: its neighbours are other programs.
  if (SHARED_DIRS.has(dir.replaceAll('\\', '/').replace(/\/+$/u, ''))) return found
  for (const name of list(dir)) {
    const lower = name.toLowerCase()
    if (lower === `${stem}.com` || /(?:^|[-_.])cli\.(?:exe|cmd|com)$/u.test(lower) || /-cmd\.exe$/u.test(lower)) take(join(dir, name))
  }
  for (const sub of ['bin', join('..', 'bin')]) {
    const binDir = join(dir, sub)
    for (const name of list(binDir)) {
      // A bin folder beside the app holds its command line, named like it (code.cmd beside Code.exe, git.exe beside git-cmd.exe).
      const other = basename(name, extname(name)).toLowerCase()
      const related = other.includes(stem) || stem.includes(other)
      if (related && (/\.(?:cmd|bat|com|exe)$/iu.test(name) || extname(name) === '')) take(join(binDir, name))
    }
  }
  return found
}

/** Folders every program installs into. */
const SHARED_DIRS: ReadonlySet<string> = new Set(['/usr/bin', '/bin', '/usr/local/bin', '/usr/sbin', '/sbin', '/snap/bin', '/usr/games'])

function safeList(dir: string): string[] {
  try {
    return readdirSync(dir)
  } catch (error) {
    // No such folder beside this app.
    void error
    return []
  }
}

// ---------------------------------------------------------------- system registrations

/**
 * PowerShell that reads what Windows registers for one program (environment `HDC_APP_EXE`): its version resource,
 * the file types and link protocols it opens, the COM classes it serves, and its running instances.
 */
export const WINDOWS_REGISTRATIONS = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$exe = $env:HDC_APP_EXE
$file = [IO.Path]::GetFileName($exe)
$out = [ordered]@{ fileTypes = @(); protocols = @(); com = @(); running = @(); fileVersion = ''; company = ''; product = ''; fileDescription = '' }
if (Test-Path -LiteralPath $exe) {
  $info = [Diagnostics.FileVersionInfo]::GetVersionInfo($exe)
  $out.fileVersion = [string]$info.FileVersion; $out.company = [string]$info.CompanyName; $out.product = [string]$info.ProductName; $out.fileDescription = [string]$info.FileDescription
}
# The registry holds thousands of classes; it is read by compiled code, which takes a second where the PowerShell
# registry provider takes minutes.
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using Microsoft.Win32;
public static class HdcReg {
  static bool Uses(string command, string file) {
    if (string.IsNullOrEmpty(command)) return false;
    var text = command.Trim().Trim('"');
    return command.IndexOf("\\" + file, StringComparison.OrdinalIgnoreCase) >= 0 || text.StartsWith(file, StringComparison.OrdinalIgnoreCase);
  }
  static string Read(RegistryKey root, string path) {
    try { using (var key = root.OpenSubKey(path)) { return key == null ? null : key.GetValue("") as string; } } catch (Exception) { return null; }
  }
  public static string[] SupportedTypes(string file) {
    var found = new List<string>();
    foreach (var hive in new[] { Registry.CurrentUser, Registry.LocalMachine }) {
      try { using (var key = hive.OpenSubKey("Software\\Classes\\Applications\\" + file + "\\SupportedTypes")) { if (key != null) found.AddRange(key.GetValueNames()); } } catch (Exception) { }
    }
    return found.ToArray();
  }
  public static string[][] Registered(string file) {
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
              foreach (var key in new[] { files, urls }) { if (key == null) continue; foreach (var v in key.GetValueNames()) { var id = key.GetValue(v) as string; if (!string.IsNullOrEmpty(id) && !progIds.Contains(id)) progIds.Add(id); } }
              var mine = false;
              for (var i = 0; i < progIds.Count && i < 5 && !mine; i++) mine = Uses(Read(Registry.ClassesRoot, progIds[i] + "\\shell\\open\\command"), file);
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
  public static string[] Com(string file) {
    var found = new List<string>();
    using (var classes = Registry.ClassesRoot.OpenSubKey("CLSID")) {
      if (classes == null) return found.ToArray();
      foreach (var id in classes.GetSubKeyNames()) {
        if (!Uses(Read(classes, id + "\\LocalServer32"), file)) continue;
        foreach (var name in new[] { "VersionIndependentProgID", "ProgID" }) {
          var value = Read(classes, id + "\\" + name);
          if (!string.IsNullOrEmpty(value) && !found.Contains(value)) found.Add(value);
        }
      }
    }
    return found.ToArray();
  }
}
'@
$out.fileTypes += @([HdcReg]::SupportedTypes($file))
$registered = [HdcReg]::Registered($file)
$out.fileTypes += @($registered[0])
$out.protocols += @($registered[1])
# Application objects first: they are what scripts create.
$com = @([HdcReg]::Com($file))
$out.com = @($com | Where-Object { $_ -like '*.Application' }) + @($com | Where-Object { $_ -notlike '*.Application' })
foreach ($proc in Get-Process) { if ($proc.Path -and $proc.Path -eq $exe) { $out.running += [ordered]@{ pid = $proc.Id; title = [string]$proc.MainWindowTitle } } }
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

/**
 * The D-Bus names that start a program, from service files such as `/usr/share/dbus-1/services/*.service`.
 * @param files - each service file's text.
 * @param program - the program's file name.
 * @returns the bus names whose `Exec` runs it.
 */
export function dbusNamesFor(files: readonly string[], program: string): string[] {
  const names: string[] = []
  for (const text of files) {
    const name = /^Name=(.+)$/mu.exec(text)?.[1]?.trim()
    const exec = /^Exec=(.+)$/mu.exec(text)?.[1]?.trim() ?? ''
    const words = exec.split(/\s+/u).map(word => basename(word))
    if (name !== undefined && words.includes(program) && !names.includes(name)) names.push(name)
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
  'bash', 'sh', 'zsh', 'dash', 'cmd', 'powershell', 'pwsh', 'conhost', 'python', 'python3', 'pythonw', 'perl', 'node', 'env', 'start', 'mintty',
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
  if (app.executable !== undefined) words.add(basename(app.executable, extname(app.executable)).toLowerCase())
  const score = (cli: AppCli): number => {
    const stem = basename(cli.label, extname(cli.label)).toLowerCase()
    const named = words.has(stem) || [...words].some(word => stem.startsWith(word) || word.startsWith(stem)) ? 1_000 : 0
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
 * programs are asked for help without a display.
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
  const notes: string[] = []
  const profile: AppProfile = {
    format: 1, id: options.id, name: app.name, platform, probedAt: new Date().toISOString(), app,
    clis: [], fileTypes: [...app.mimeTypes ?? []], protocols: [], com: [], dbus: [], dataDirs: [],
    accessibility: platform === 'win32'
      ? { api: 'uia', ready: true, note: 'Windows UI Automation reads and operates the app\'s windows.' }
      : { api: 'atspi', ready: false, note: '' },
    running: [], checks: [], notes,
  }
  const binary = app.executable === undefined ? undefined : readBinary(app.executable)
  if (binary !== undefined) profile.binary = binary
  else if (app.executable !== undefined) notes.push(`The program file ${app.executable} could not be read, so its type is unknown.`)

  // The command line: the program itself when it is a console or Linux program, then companion tools.
  const helpEnvironment: Record<string, string | undefined> = platform === 'win32'
    ? { ...environment }
    : { ...environment, DISPLAY: undefined, WAYLAND_DISPLAY: undefined, QT_QPA_PLATFORM: 'offscreen', GDK_BACKEND: 'x11', NO_AT_BRIDGE: '1' }
  const ask = async (command: string[], label: string): Promise<AppCli | undefined> => {
    const flags = platform === 'win32' ? ['--help', '-h', '/?'] : ['--help', '-h']
    for (const flag of flags) {
      const result = await run([...command, flag], { timeoutMs, env: helpEnvironment })
      const output = `${result.stdout}\n${result.stderr}`.trim()
      // A program that waits instead of answering (an interactive shell or a window) will not answer another flag either.
      if (result.timedOut && !looksLikeHelp(output)) return undefined
      if (!looksLikeHelp(output)) continue
      const help = output.slice(0, MAX_HELP)
      const versionRun = await run([...command, '--version'], { timeoutMs, env: helpEnvironment })
      const version = versionRun.timedOut ? undefined : versionLine(`${versionRun.stdout}\n${versionRun.stderr}`)
      return { command, label, helpFlag: flag, help, version, ...parseHelp(help) }
    }
    return undefined
  }
  const askable = (path: string): boolean => {
    if (platform !== 'win32') return true
    if (/\.(?:cmd|bat|com)$/iu.test(path)) return true
    return readBinary(path)?.subsystem === 'console'
  }
  // The registry read runs while the command lines are asked.
  const registrations = platform === 'win32' && app.executable !== undefined
    ? run(['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(WINDOWS_REGISTRATIONS, 'utf16le').toString('base64')], {
      timeoutMs: 60_000, env: { ...environment, HDC_APP_EXE: app.executable },
    })
    : undefined
  if (app.kind === 'flatpak' && app.packageId !== undefined) {
    const cli = await ask(['flatpak', 'run', app.packageId], app.packageId)
    if (cli !== undefined) profile.clis.push(cli)
  } else if (app.executable !== undefined) {
    const own = basename(app.executable, extname(app.executable)).toLowerCase()
    const candidates: string[] = []
    if (askable(app.executable)) candidates.push(app.executable)
    else notes.push(`${basename(app.executable)} is a window program, so it was not started for --help; its launch arguments still work through the launch tool.`)
    for (const companion of companionCandidates(app.executable)) {
      const stem = basename(companion, extname(companion)).toLowerCase()
      // Shells and interpreters shipped beside an app (Git's bash.exe) are not the app's own command line.
      if (GENERIC_TOOLS.has(stem) && stem !== own) continue
      if (existsSync(companion) && askable(companion)) candidates.push(companion)
    }
    const answers = await Promise.all(candidates.slice(0, 6).map(path => ask([path], basename(path))))
    profile.clis = rankClis(answers.filter((cli): cli is AppCli => cli !== undefined), app)
  }
  if (profile.clis.length === 0) notes.push('No command-line interface answered --help; the app is operated through its windows and its registered interfaces.')

  if (registrations !== undefined) {
    const result = await registrations
    try {
      const found = JSON.parse(result.stdout) as WindowsRegistrations
      profile.fileTypes = [...new Set([...profile.fileTypes, ...found.fileTypes ?? []])]
      profile.protocols = [...found.protocols ?? []]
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

  if (platform !== 'win32') {
    const program = app.executable === undefined ? undefined : basename(app.executable)
    // Package version.
    if (app.version === undefined && app.executable !== undefined) {
      const owner = await run(['dpkg-query', '-S', app.executable], { timeoutMs })
      const pkg = /^([^:\s]+)(?::\S+)?:\s/u.exec(owner.stdout)?.[1]
      if (pkg !== undefined) {
        const version = await run(['dpkg-query', '-W', '-f=${Version}', pkg], { timeoutMs })
        if (version.code === 0 && version.stdout.trim() !== '') app.version = version.stdout.trim()
      }
    }
    // D-Bus activation.
    const serviceDirs = ['/usr/share/dbus-1/services', join(home, '.local', 'share', 'dbus-1', 'services')]
    const serviceFiles = serviceDirs.flatMap(dir => safeList(dir).filter(name => name.endsWith('.service')).map((name) => {
      try {
        return readFileSync(join(dir, name), 'utf8')
      } catch (error) {
        void error
        return ''
      }
    }))
    profile.dbus = program === undefined ? [] : dbusNamesFor(serviceFiles, program)
    if (app.packageId !== undefined && app.packageId.endsWith('.desktop') && /DBusActivatable=true/u.test(safeRead(app.source))) {
      const name = app.packageId.slice(0, -'.desktop'.length)
      if (!profile.dbus.includes(name)) profile.dbus.push(name)
    }
    // Manual page.
    if (program !== undefined) {
      const manual = await run(['man', '-P', 'cat', program], { timeoutMs, env: { ...environment, MANWIDTH: '100', MAN_KEEP_FORMATTING: undefined } })
      if (manual.code === 0 && manual.stdout.trim() !== '') profile.manual = manualSummary(manual.stdout)
    }
    // Running instances.
    if (app.executable !== undefined) profile.running = runningOnLinux(app.executable)
    // Accessibility.
    const atspi = await run(['python3', '-c', 'import gi; gi.require_version("Atspi", "2.0"); from gi.repository import Atspi; print(Atspi.get_desktop(0).get_child_count())'], { timeoutMs })
    profile.accessibility = atspi.code === 0
      ? { api: 'atspi', ready: true, note: 'AT-SPI reads and operates the app\'s windows.' }
      : { api: 'atspi', ready: false, note: 'AT-SPI is not available (install python3-gi and gir1.2-atspi-2.0 and turn on assistive technologies); only the command line and launch tools work.' }
  }

  profile.dataDirs = dataDirCandidates(app, platform, environment, home).filter((dir) => {
    try {
      return statSync(dir).isDirectory()
    } catch (error) {
      void error
      return false
    }
  })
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

/** Running processes whose program is this executable, read from `/proc`. */
function runningOnLinux(executable: string): { pid: number; title: string }[] {
  const found: { pid: number; title: string }[] = []
  for (const name of safeList('/proc')) {
    if (!/^\d+$/u.test(name)) continue
    try {
      const cmdline = readFileSync(join('/proc', name, 'cmdline'), 'utf8').split('\0')
      if (cmdline[0] === executable || cmdline[1] === executable) found.push({ pid: Number(name), title: '' })
    } catch (error) {
      // The process ended while the list was read.
      void error
    }
  }
  return found.slice(0, 20)
}
