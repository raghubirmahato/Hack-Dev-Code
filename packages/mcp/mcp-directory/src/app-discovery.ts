/**
 * App Control discovery: the apps installed on this machine, read from where the desktop itself lists them. On
 * Windows that is the Start menu (shortcuts and Store apps) completed by the uninstall registry; on Linux it is the
 * XDG `.desktop` entries, including Flatpak and Snap exports. Parsing is kept pure so it is tested on every platform.
 * @module @hackdevcode/dsh-mcp-directory/app-discovery
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, posix } from 'node:path'

/** One installed app as discovery reports it. */
export interface InstalledApp {
  /** Stable identity across listings: a lowercased executable path, a Store app id or a desktop entry id. */
  key: string
  /** The name the desktop shows. */
  name: string
  /** How the app is packaged. */
  kind: 'desktop' | 'store' | 'flatpak' | 'snap'
  /** Absolute path of the main executable, when known. */
  executable?: string | undefined
  /** The command that starts the app, without file arguments. */
  launch: string[]
  /** Version from the installer, the package manager or the Store. */
  version?: string | undefined
  /** Publisher from the installer or the Store. */
  publisher?: string | undefined
  /** Install folder, when known. */
  location?: string | undefined
  /** Short description from the desktop entry. */
  description?: string | undefined
  /** Desktop categories (Linux). */
  categories?: string[] | undefined
  /** MIME types the app opens (Linux). */
  mimeTypes?: string[] | undefined
  /** Store app id (`Package!App`), Flatpak app id, or desktop entry id. */
  packageId?: string | undefined
  /** Where it was found: a shortcut or desktop file path, or `store` / `registry`. */
  source: string
}

/** Names of shortcuts that are not the app itself. */
const NOT_AN_APP = new RegExp(String.raw`\b(?:uninstall|uninstaller|remove|readme|read me|help|manual|documentation|docs|release notes|license|website|`
  + String.raw`web site|support|changelog|what's new)\b`, 'iu')

/** Executables that only remove or update an app. */
const NOT_AN_EXE = new RegExp(String.raw`^(?:unins\d*|uninstall\w*|uninst|setup|update|updater|helper|crashpad_handler|crashreporter|`
  + String.raw`vc_?redist[\w.]*|\w*installer\w*)\.exe$`, 'iu')

/** Uninstall entries that are libraries or runtimes rather than programs a person opens. */
const NOT_A_PROGRAM = /\b(?:redistributable|runtime|sdk|driver|update for|hotfix|language pack)\b/iu

/** Folders that keep only cached installers. */
const INSTALLER_CACHE = /\\package cache\\/iu

// ---------------------------------------------------------------- Windows

/**
 * PowerShell that reads the Start menu shortcuts, the Store apps and the uninstall registry, and prints one JSON
 * document. It reads only; nothing is started.
 */
export const WINDOWS_DISCOVERY = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$shell = New-Object -ComObject WScript.Shell
$roots = @([Environment]::GetFolderPath('CommonPrograms'), [Environment]::GetFolderPath('Programs'))
$shortcuts = foreach ($root in $roots) {
  if (-not $root -or -not (Test-Path -LiteralPath $root)) { continue }
  foreach ($link in Get-ChildItem -LiteralPath $root -Recurse -Filter *.lnk -File) {
    $s = $shell.CreateShortcut($link.FullName)
    [pscustomobject]@{ name = $link.BaseName; target = $s.TargetPath; args = $s.Arguments; lnk = $link.FullName; exists = [IO.File]::Exists($s.TargetPath) }
  }
}
$uninstall = foreach ($key in 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*') {
  foreach ($item in Get-ItemProperty -Path $key) {
    if (-not $item.DisplayName -or $item.SystemComponent -eq 1 -or $item.ParentKeyName) { continue }
    [pscustomobject]@{ name = [string]$item.DisplayName; version = [string]$item.DisplayVersion; publisher = [string]$item.Publisher; location = [string]$item.InstallLocation; icon = [string]$item.DisplayIcon }
  }
}
$packages = @{}
foreach ($pkg in Get-AppxPackage) { $packages[$pkg.PackageFamilyName] = $pkg }
$store = foreach ($app in Get-StartApps) {
  if ($app.AppID -notlike '*!*') { continue }
  $family = $app.AppID.Split('!')[0]
  $pkg = $packages[$family]
  $exe = ''
  if ($pkg) {
    $manifest = Get-AppxPackageManifest -Package $pkg.PackageFullName
    $entry = @($manifest.Package.Applications.Application) | Where-Object { $_.Id -eq $app.AppID.Split('!')[1] } | Select-Object -First 1
    if ($entry -and $entry.Executable) { $exe = Join-Path $pkg.InstallLocation $entry.Executable }
  }
  [pscustomobject]@{ name = $app.Name; appId = $app.AppID; version = [string]$pkg.Version; publisher = [string]$pkg.Publisher; location = [string]$pkg.InstallLocation; executable = $exe }
}
[pscustomobject]@{ shortcuts = @($shortcuts); uninstall = @($uninstall); store = @($store) } | ConvertTo-Json -Compress -Depth 4
`

/** What {@link WINDOWS_DISCOVERY} prints. */
export interface WindowsDiscovery {
  shortcuts: { name: string; target: string; args: string; lnk: string; exists: boolean }[]
  uninstall: { name: string; version: string; publisher: string; location: string; icon: string }[]
  store: { name: string; appId: string; version: string; publisher: string; location: string; executable: string }[]
}

/** The publisher's common name out of a Store certificate subject such as `CN=Microsoft Corporation, O=…`. */
function storePublisher(subject: string): string | undefined {
  const match = /(?:^|,\s*)(?:O|CN)=("?)([^",]+)\1/u.exec(subject)
  return match?.[2]?.trim() || undefined
}

/** The executable path a `DisplayIcon` value points at, without quotes or an icon index. */
function iconPath(icon: string): string {
  return icon.trim().replace(/^"|"$/gu, '').replace(/,\s*-?\d+$/u, '').replace(/^"|"$/gu, '').trim()
}

/** Lowercased path with one kind of separator, for comparing Windows paths. */
function windowsKey(path: string): string {
  return path.replaceAll('/', '\\').replace(/\\+$/u, '').toLowerCase()
}

/**
 * Split a shortcut's argument string the way Windows would hand it to the program.
 * @param text - the shortcut's arguments.
 * @returns the arguments, quotes removed.
 */
export function splitWindowsArgs(text: string): string[] {
  const args: string[] = []
  let current = ''
  let quoted = false
  let any = false
  for (const char of text) {
    if (char === '"') { quoted = !quoted; any = true; continue }
    if (!quoted && /\s/u.test(char)) {
      if (any || current !== '') args.push(current)
      current = ''
      any = false
      continue
    }
    current += char
  }
  if (any || current !== '') args.push(current)
  return args
}

/**
 * Merge what {@link WINDOWS_DISCOVERY} printed into one list: each Start menu app once, enriched with the version,
 * publisher and folder of its uninstall entry, plus installed programs that have no shortcut but name their
 * executable, and Store apps.
 * @param found - the parsed discovery output.
 * @param exists - whether a file exists; replaceable in tests.
 * @returns the apps, sorted by name.
 */
export function mergeWindowsDiscovery(found: WindowsDiscovery, exists: (path: string) => boolean = existsSync): InstalledApp[] {
  const apps = new Map<string, InstalledApp>()
  const installs = found.uninstall.map(entry => ({ ...entry, exe: iconPath(entry.icon), folder: windowsKey(entry.location) }))
  const installOf = (exe: string) => {
    const key = windowsKey(exe)
    return installs.find(entry => entry.exe !== '' && windowsKey(entry.exe) === key)
      ?? installs.find(entry => entry.folder !== '' && key.startsWith(`${entry.folder}\\`))
  }
  for (const shortcut of found.shortcuts) {
    const target = shortcut.target.trim()
    if (!shortcut.exists || !/\.exe$/iu.test(target) || NOT_AN_APP.test(shortcut.name) || NOT_AN_EXE.test(basename(target.replaceAll('\\', '/')))) continue
    const args = splitWindowsArgs(shortcut.args)
    // A shortcut that hands arguments to a shared program (a log file opened in Notepad) is its own entry.
    const key = args.length === 0 ? windowsKey(target) : `${windowsKey(target)} ${shortcut.args.trim().toLowerCase()}`
    if (apps.has(key)) continue
    const install = installOf(target)
    apps.set(key, {
      key, name: shortcut.name, kind: 'desktop', executable: target,
      launch: [target, ...args],
      version: install?.version || undefined, publisher: install?.publisher || undefined,
      location: install?.location || undefined, source: shortcut.lnk,
    })
  }
  const names = new Set([...apps.values()].map(app => app.name.toLowerCase()))
  for (const install of installs) {
    if (install.exe === '' || !/\.exe$/iu.test(install.exe) || NOT_AN_EXE.test(basename(install.exe.replaceAll('\\', '/')))) continue
    if (INSTALLER_CACHE.test(install.exe) || NOT_A_PROGRAM.test(install.name) || names.has(install.name.toLowerCase())) continue
    const key = windowsKey(install.exe)
    if (apps.has(key) || NOT_AN_APP.test(install.name) || !exists(install.exe)) continue
    apps.set(key, {
      key, name: install.name, kind: 'desktop', executable: install.exe, launch: [install.exe],
      version: install.version || undefined, publisher: install.publisher || undefined, location: install.location || undefined, source: 'registry',
    })
  }
  for (const store of found.store) {
    const key = store.appId.toLowerCase()
    if (apps.has(key) || NOT_AN_APP.test(store.name)) continue
    apps.set(key, {
      key, name: store.name, kind: 'store', executable: store.executable || undefined,
      launch: ['explorer.exe', `shell:AppsFolder\\${store.appId}`],
      version: store.version || undefined, publisher: storePublisher(store.publisher), location: store.location || undefined,
      packageId: store.appId, source: 'store',
    })
  }
  return [...apps.values()].sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }))
}

// ---------------------------------------------------------------- Linux

/**
 * Read the `[Desktop Entry]` group of a desktop file, untranslated keys only.
 * @param text - the file's text.
 * @returns its keys and values.
 */
export function parseDesktopEntry(text: string): Record<string, string> {
  const entry: Record<string, string> = {}
  let inEntry = false
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim()
    if (line === '' || line.startsWith('#')) continue
    if (line.startsWith('[')) {
      inEntry = line === '[Desktop Entry]'
      continue
    }
    if (!inEntry) continue
    const at = line.indexOf('=')
    if (at <= 0) continue
    const key = line.slice(0, at).trim()
    // Localized keys (Name[de]) are skipped: the untranslated value is the one tools and people search by.
    if (key.includes('[')) continue
    if (!Object.hasOwn(entry, key)) entry[key] = line.slice(at + 1).trim()
  }
  return entry
}

/**
 * Split an `Exec` value into arguments as the desktop entry specification describes: double-quoted arguments with
 * backslash escapes, field codes such as `%f` and `%U` removed, and `%%` read as a percent sign.
 * @param exec - the Exec value.
 * @returns the command and its fixed arguments.
 */
export function parseExec(exec: string): string[] {
  const args: string[] = []
  let current = ''
  let quoted = false
  let any = false
  for (let index = 0; index < exec.length; index++) {
    const char = exec[index] ?? ''
    if (quoted && char === '\\' && index + 1 < exec.length) {
      current += exec[++index] ?? ''
      continue
    }
    if (char === '"') { quoted = !quoted; any = true; continue }
    if (!quoted && /\s/u.test(char)) {
      if (any || current !== '') args.push(current)
      current = ''
      any = false
      continue
    }
    current += char
  }
  if (any || current !== '') args.push(current)
  return args
    .filter(arg => !/^%[fFuUdDnNickvm]$/u.test(arg))
    .map(arg => arg.replace(/%[fFuUdDnNickvm]/gu, '').replaceAll('%%', '%'))
    .filter(arg => arg !== '')
}

// Desktop entries and the folders that hold them are POSIX paths, whatever platform parses them.
const delimiter = posix.delimiter
const isAbsolute = (path: string): boolean => posix.isAbsolute(path)
const join = (...parts: string[]): string => posix.join(...parts)

/**
 * Find a command on the search path.
 * @param command - a command name or path.
 * @param path - the PATH value.
 * @param exists - whether a file exists.
 * @returns the absolute path, or undefined.
 */
export function onPath(command: string, path: string, exists: (file: string) => boolean = existsSync): string | undefined {
  if (command === '') return undefined
  if (isAbsolute(command)) return exists(command) ? command : undefined
  if (command.includes('/')) return undefined
  for (const dir of path.split(delimiter)) {
    if (dir === '') continue
    const candidate = join(dir, command)
    if (exists(candidate)) return candidate
  }
  return undefined
}

/** Terminals and shells that run a command given after one of their flags, or as their first argument. */
const WRAPPERS: Readonly<Record<string, readonly string[]>> = {
  'exec-in-shell': [], 'x-terminal-emulator': ['-e', '-x', '--'], 'gnome-terminal': ['--', '-e', '-x'], 'xfce4-terminal': ['-x', '-e', '--command'],
  'konsole': ['-e'], 'xterm': ['-e'], 'qterminal': ['-e'], 'sh': ['-c'], 'bash': ['-c'],
}

/** Commands that run the next command as another user. */
const ELEVATORS: ReadonlySet<string> = new Set(['sudo', 'pkexec', 'doas'])

/**
 * The program a wrapper runs: the first word of the command after its flag (or of its first argument).
 * @param wrapper - the wrapper's file name.
 * @param args - the arguments after it.
 * @returns the program name, or undefined when this is not a wrapper or names no command.
 */
export function innerCommand(wrapper: string, args: readonly string[]): string | undefined {
  const flags = WRAPPERS[wrapper]
  if (flags === undefined) return undefined
  const at = flags.length === 0 ? 0 : args.findIndex(arg => flags.includes(arg)) + 1
  if (at < 0 || (flags.length > 0 && at === 0)) return undefined
  // A command run as another user (sudo arpspoof) is that command.
  const words = (args[at] ?? '').trim().split(/\s+/u)
  let index = 0
  while (ELEVATORS.has(words[index] ?? '')) {
    index++
    while ((words[index] ?? '').startsWith('-')) index++
  }
  const word = words[index] ?? ''
  return word === '' || word.startsWith('-') ? undefined : word
}

/**
 * Turn one desktop file into an app, or nothing when it is hidden, not an application, or its program is missing.
 * @param id - the desktop entry id, such as `org.gnome.Calculator.desktop`.
 * @param file - where the file is.
 * @param text - the file's text.
 * @param path - the PATH value used to find the program.
 * @param exists - whether a file exists.
 * @returns the app, or undefined.
 */
export function desktopApp(
  id: string, file: string, text: string, path: string, exists: (file: string) => boolean = existsSync,
): InstalledApp | undefined {
  const entry = parseDesktopEntry(text)
  if (entry['Type'] !== 'Application' || entry['NoDisplay'] === 'true' || entry['Hidden'] === 'true') return undefined
  const name = entry['Name']
  const exec = entry['Exec']
  if (name === undefined || name === '' || exec === undefined) return undefined
  if (entry['TryExec'] !== undefined && entry['TryExec'] !== '' && onPath(entry['TryExec'], path, exists) === undefined) return undefined
  const argv = parseExec(exec)
  let program = argv[0] ?? ''
  let rest = argv.slice(1)
  if (posix.basename(program) === 'env') {
    // env VAR=value program …: the program is the first word that is not an assignment.
    const at = rest.findIndex(arg => !/^[A-Za-z_][A-Za-z0-9_]*=/u.test(arg))
    program = rest[at] ?? ''
    rest = rest.slice(at + 1)
  }
  const flatpak = entry['X-Flatpak'] ?? (posix.basename(program) === 'flatpak' && rest[0] === 'run' ? rest.slice(1).find(arg => !arg.startsWith('-')) : undefined)
  // A terminal or shell that runs another command (Kali's menu runs "exec-in-shell 'aircrack-ng --help'") stands
  // for that command: it is the program to probe, while the entry still launches through the wrapper.
  const inner = innerCommand(posix.basename(program), rest)
  const launcher = onPath(program, path, exists)
  const resolved = (inner === undefined ? undefined : onPath(inner, path, exists)) ?? launcher
  if (launcher === undefined && flatpak === undefined) return undefined
  const kind: InstalledApp['kind'] = flatpak !== undefined ? 'flatpak' : (resolved ?? '').startsWith('/snap/') ? 'snap' : 'desktop'
  const list = (value: string | undefined) => value === undefined ? undefined : value.split(';').map(item => item.trim()).filter(item => item !== '')
  return {
    key: id.toLowerCase(), name, kind,
    executable: flatpak !== undefined ? undefined : resolved,
    launch: flatpak !== undefined ? ['flatpak', 'run', flatpak] : [launcher ?? program, ...rest],
    description: entry['Comment'] || entry['GenericName'] || undefined,
    categories: list(entry['Categories']), mimeTypes: list(entry['MimeType']),
    packageId: flatpak ?? id, source: file,
  }
}

/**
 * The folders desktop entries are read from, most specific first, as the XDG base directory specification orders them.
 * @param environment - the process environment.
 * @param home - the home folder.
 * @returns the application folders.
 */
export function desktopDirs(environment: Readonly<Record<string, string | undefined>>, home: string): string[] {
  const dataHome = environment['XDG_DATA_HOME'] || join(home, '.local', 'share')
  const dataDirs = (environment['XDG_DATA_DIRS'] || '/usr/local/share:/usr/share').split(':').filter(dir => dir !== '')
  return [
    join(dataHome, 'applications'),
    join(dataHome, 'flatpak', 'exports', 'share', 'applications'),
    '/var/lib/flatpak/exports/share/applications',
    '/var/lib/snapd/desktop/applications',
    ...dataDirs.map(dir => join(dir, 'applications')),
  ].filter((dir, index, all) => all.indexOf(dir) === index)
}

/**
 * Read every desktop entry; an id found in an earlier folder hides the same id in later ones.
 * @param dirs - the application folders, most specific first.
 * @param path - the PATH value.
 * @returns the apps, sorted by name.
 */
export function linuxApps(dirs: readonly string[], path: string): InstalledApp[] {
  const seen = new Set<string>()
  const apps: InstalledApp[] = []
  const visit = (dir: string, prefix: string): void => {
    let names: string[]
    try {
      names = readdirSync(dir)
    } catch (error) {
      // A folder that does not exist on this distribution simply has no entries.
      void error
      return
    }
    for (const name of names) {
      const file = join(dir, name)
      if (name.endsWith('.desktop')) {
        const id = `${prefix}${name}`
        if (seen.has(id)) continue
        seen.add(id)
        let text: string
        try {
          text = readFileSync(file, 'utf8')
        } catch (error) {
          // An unreadable entry (a dangling symlink in an exports folder) is not an app.
          void error
          continue
        }
        const app = desktopApp(id, file, text, path)
        if (app !== undefined) apps.push(app)
      } else {
        // Subfolders give ids with dashes (kde4/okular.desktop is kde4-okular.desktop), per the specification.
        let directory = false
        try {
          directory = statSync(file).isDirectory()
        } catch (error) {
          void error
        }
        if (directory) visit(file, `${prefix}${name}-`)
      }
    }
  }
  for (const dir of dirs) visit(dir, '')
  // Two entries for one program (a launcher and its "new window" variant) list once.
  const byLaunch = new Map<string, InstalledApp>()
  for (const app of apps) {
    const key = app.launch.join(' ')
    if (!byLaunch.has(key)) byLaunch.set(key, app)
  }
  return [...byLaunch.values()].sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }))
}

/**
 * The default Linux listing: every desktop entry on this machine.
 * @returns the apps.
 */
export function listLinuxApps(): InstalledApp[] {
  return linuxApps(desktopDirs(process.env, homedir()), process.env['PATH'] ?? '/usr/bin:/bin')
}

// ---------------------------------------------------------------- ids

/** Server ids: also tool namespaces and folder names. */
export const APP_ID_PATTERN = /^[a-z][a-z0-9-]{0,31}$/u

/**
 * The id an app is connected under, made from its name: `Visual Studio Code` gives `visual-studio-code`,
 * `7-Zip File Manager` gives `app-7-zip-file-manager`.
 * @param name - the app's name.
 * @returns the id, or undefined when the name has no letters or digits.
 */
export function appId(name: string): string | undefined {
  const words = name.normalize('NFKD').replace(/[̀-ͯ]/gu, '').toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '')
  if (words === '') return undefined
  const id = (/^[a-z]/u.test(words) ? words : `app-${words}`).slice(0, 32).replace(/-+$/u, '')
  return APP_ID_PATTERN.test(id) ? id : undefined
}
