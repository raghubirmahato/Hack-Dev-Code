/**
 * App Control discovery: the apps installed on this machine, read from where the desktop itself lists them. On
 * Windows that is the Start menu (shortcuts and Store apps) completed by the uninstall registry; on Linux it is the
 * XDG `.desktop` entries, including Flatpak and Snap exports. Parsing is kept pure so it is tested on every platform.
 * @module @hackdevcode/dsh-mcp-directory/app-discovery
 */

import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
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
  /** The window class its menu entry names (Linux). */
  windowClass?: string | undefined
  /** Other words people look for it by: what kind of app it is, its keywords, and its names in their language (Linux). */
  searchTerms?: string[] | undefined
  /** Desktop categories (Linux). */
  categories?: string[] | undefined
  /** MIME types the app opens (Linux). */
  mimeTypes?: string[] | undefined
  /** Store app id (`Package!App`), Flatpak app id, or desktop entry id. */
  packageId?: string | undefined
  /** Where it was found: a shortcut or desktop file path, or `store` / `registry`. */
  source: string
  /** True for a program that runs in a terminal (a desktop entry with `Terminal=true` or one started through a terminal). */
  terminal?: boolean | undefined
}

/** Names of shortcuts that are not the app itself. */
const NOT_AN_APP = new RegExp(
  String.raw`\b(?:uninstall|uninstaller|remove|readme|read me|help|manual|documentation|docs|release notes|license|website|`
  + String.raw`web site|support|changelog|what's new|error reporter|app recovery)\b`,
  'iu',
)

/** Executables that only remove, update, service, or install an app. */
const NOT_AN_EXE = new RegExp(
  String.raw`^(?:unins\d*|uninst\w*|uninstall\w*|setup|update|helper|crashpad_handler|crashreporter|`
  + String.raw`vc_?redist[\w.]*|msiexec|hh|officeclicktorun|asus_framework)\.exe$`
  + String.raw`|(?:^|[_.-])(?:uninst\w*|uninstall\w*|setup|maintenancetool|service)\.exe$`
  + String.raw`|(?:installer|updater|error[_-]?reporter)[\w.-]*\.exe$`,
  'iu',
)

/** Uninstall entries that are libraries, runtimes, or background services rather than programs a person opens. */
const NOT_A_PROGRAM = /\b(?:redistributable|runtime|sdk|driver|update for|hotfix|language pack|service)\b/iu

/** Folders that keep only cached installers. */
const INSTALLER_CACHE = /\\package cache\\/iu

/** Shared Windows roots that must not match every app installed beneath them. */
const GENERIC_WINDOWS_ROOTS: ReadonlySet<string> = new Set([
  'windows', 'windows\\system32', 'windows\\syswow64', 'program files', 'program files (x86)', 'programdata', 'users',
])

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
    [pscustomobject]@{
      name = $link.BaseName; target = $s.TargetPath; args = $s.Arguments
      lnk = $link.FullName; exists = [IO.File]::Exists($s.TargetPath)
    }
  }
}
$uninstallKeys = @(
  'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*'
  'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'
  'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*'
)
$uninstall = foreach ($key in $uninstallKeys) {
  foreach ($item in Get-ItemProperty -Path $key) {
    if (-not $item.DisplayName -or $item.SystemComponent -eq 1 -or $item.ParentKeyName) { continue }
    [pscustomobject]@{
      name = [string]$item.DisplayName; version = [string]$item.DisplayVersion
      publisher = [string]$item.Publisher; location = [string]$item.InstallLocation; icon = [string]$item.DisplayIcon
    }
  }
}
$packages = @{}
foreach ($pkg in Get-AppxPackage) { $packages[$pkg.PackageFamilyName] = $pkg }
$manifests = @{}
$store = foreach ($app in Get-StartApps) {
  if ($app.AppID -notlike '*!*') { continue }
  $family = $app.AppID.Split('!')[0]
  $pkg = $packages[$family]
  $exe = ''
  $pubName = ''
  if ($pkg) {
    $fullName = $pkg.PackageFullName
    if (-not $manifests.ContainsKey($fullName)) { $manifests[$fullName] = Get-AppxPackageManifest -Package $fullName }
    $manifest = $manifests[$fullName]
    if ($manifest) {
      $pubName = [string]$manifest.Package.Properties.PublisherDisplayName
      $appPart = $app.AppID.Split('!')[1]
      $entry = @($manifest.Package.Applications.Application) | Where-Object { $_.Id -eq $appPart } | Select-Object -First 1
      if ($entry -and $entry.Executable -and $entry.Executable -notlike '*$*' -and $pkg.InstallLocation) {
        $exe = Join-Path $pkg.InstallLocation $entry.Executable
      }
    }
  }
  [pscustomobject]@{
    name = $app.Name; appId = $app.AppID; version = [string]$pkg.Version
    publisher = [string]$pkg.Publisher; publisherDisplayName = $pubName
    location = [string]$pkg.InstallLocation; executable = $exe
    exists = [bool]($exe -and [IO.File]::Exists($exe))
  }
}
[pscustomobject]@{ shortcuts = @($shortcuts); uninstall = @($uninstall); store = @($store) } | ConvertTo-Json -Compress -Depth 4
`

/** What {@link WINDOWS_DISCOVERY} prints. */
export interface WindowsDiscovery {
  shortcuts: { name: string; target: string; args: string; lnk: string; exists: boolean }[]
  uninstall: { name: string; version: string; publisher: string; location: string; icon: string }[]
  store: {
    name: string
    appId: string
    version: string
    publisher: string
    publisherDisplayName?: string | undefined
    location: string
    executable: string
    exists?: boolean | undefined
  }[]
}

/** The publisher display name from the manifest, falling back to `O=` then `CN=` of the Store certificate subject. */
function storePublisher(subject: string, displayName?: string): string | undefined {
  const cleanDisplay = displayName?.trim()
  if (cleanDisplay !== undefined && cleanDisplay !== '' && !/^ms-resource:/iu.test(cleanDisplay)) return cleanDisplay
  for (const field of ['O', 'CN']) {
    const match = new RegExp(String.raw`(?:^|,\s*)${field}=(?:"([^"]+)"|([^,]+))`, 'u').exec(subject)
    const value = (match?.[1] ?? match?.[2])?.trim()
    if (value !== undefined && value !== '') return value
  }
  return undefined
}

/** Expand `%VAR%` environment placeholders case-insensitively. */
function expandWindowsEnv(text: string, env: Readonly<Record<string, string | undefined>>): string {
  return text.replace(/%([^%]+)%/gu, (whole, name: string) => {
    const direct = env[name]
    if (direct !== undefined) return direct
    const upper = name.toUpperCase()
    const found = Object.entries(env).find(([key]) => key.toUpperCase() === upper)?.[1]
    return found ?? whole
  })
}

/** The executable path a `DisplayIcon` value points at, expanded, without quotes or an icon index. */
function iconPath(icon: string, env: Readonly<Record<string, string | undefined>> = process.env): string {
  const cleaned = icon.trim().replace(/^"|"$/gu, '').replace(/,\s*-?\d*$/u, '').replace(/^"|"$/gu, '').trim()
  return expandWindowsEnv(cleaned, env)
}

/** Lowercased path with one kind of separator, for comparing Windows paths. */
function windowsKey(path: string): string {
  return path.replaceAll('/', '\\').replace(/\\+$/u, '').toLowerCase()
}

/** Parent folder of a Windows path, independent of the host platform. */
function windowsDirname(path: string): string {
  const normalized = path.replaceAll('/', '\\').replace(/\\+$/u, '')
  const at = normalized.lastIndexOf('\\')
  return at <= 0 ? '' : normalized.slice(0, at)
}

/** File name of a Windows path, independent of the host platform. */
function windowsBasename(path: string): string {
  return basename(path.replaceAll('\\', '/'))
}

/** Whether a lowercased Windows folder is a shared OS root rather than an app's own install folder. */
function isGenericWindowsRoot(folderKey: string): boolean {
  if (folderKey === '' || /^[a-z]:$/u.test(folderKey)) return true
  const withoutDrive = folderKey.replace(/^[a-z]:\\/u, '')
  return withoutDrive === '' || GENERIC_WINDOWS_ROOTS.has(withoutDrive)
}

/** Whether a path points to a system alias or WindowsApps stub that a canonical Store entry supersedes. */
function isWindowsStubPath(path: string | undefined): boolean {
  if (path === undefined) return false
  const lower = windowsKey(path)
  return /^[a-z]:\\windows\\(?:system32|syswow64)\\/iu.test(lower) || lower.includes('\\windowsapps\\')
}

function safeListDir(dir: string): string[] {
  try {
    return readdirSync(dir)
  } catch (error) {
    // Missing or unreadable folder has no entries.
    void error
    return []
  }
}

/** Compare Squirrel `app-X.Y.Z` directory names numerically so the newest version comes first. */
function compareSquirrelDirs(a: string, b: string): number {
  const partsA = a.slice(4).split('.').map(part => Number.parseInt(part, 10))
  const partsB = b.slice(4).split('.').map(part => Number.parseInt(part, 10))
  const count = Math.max(partsA.length, partsB.length)
  for (let i = 0; i < count; i++) {
    const left = Number.isNaN(partsA[i] ?? Number.NaN) ? 0 : (partsA[i] ?? 0)
    const right = Number.isNaN(partsB[i] ?? Number.NaN) ? 0 : (partsB[i] ?? 0)
    if (left !== right) return right - left
  }
  return b.localeCompare(a, 'en', { sensitivity: 'base' })
}

/** Extract the target executable from Squirrel.Windows `Update.exe --processStart <exe>` arguments. */
function squirrelProcessStart(args: readonly string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? ''
    const lower = arg.toLowerCase()
    if (lower === '--processstart') {
      const next = (args[i + 1] ?? '').trim().replace(/^"|"$/gu, '')
      return next === '' ? undefined : next
    }
    if (lower.startsWith('--processstart=')) {
      const value = arg.slice('--processstart='.length).trim().replace(/^"|"$/gu, '')
      return value === '' ? undefined : value
    }
  }
  return undefined
}

/** Resolve the newest `app-*\\<exe>` for a Squirrel.Windows `Update.exe` shortcut. */
function resolveSquirrelExecutable(
  updateTarget: string,
  processExe: string,
  exists: (path: string) => boolean,
  listDir: (dir: string) => string[],
): string {
  const dir = windowsDirname(updateTarget)
  if (dir === '') return updateTarget
  const versionDirs = listDir(dir).filter(name => /^app-\d/iu.test(name)).sort(compareSquirrelDirs)
  for (const versionDir of versionDirs) {
    const candidate = `${dir}\\${versionDir}\\${processExe}`
    if (exists(candidate)) return candidate
  }
  const direct = `${dir}\\${processExe}`
  return exists(direct) ? direct : updateTarget
}

/** Whether a shortcut is a non-app helper (installer `.bat`, folder opener, or static Notepad file link). */
function isJunkWindowsShortcut(targetBase: string, args: readonly string[]): boolean {
  const lower = targetBase.toLowerCase()
  if (lower === 'cmd.exe') {
    return args.some(arg => /(?:^|[\\/\s"])[\w.-]*(?:install|setup|uninst|remove)[\w.-]*\.(?:bat|cmd)(?:["\s]|$)/iu.test(arg))
  }
  if (lower === 'explorer.exe') {
    return args.length > 0 && !args.some(arg => /^shell:/iu.test(arg))
  }
  if (lower === 'notepad.exe') {
    return args.some(arg => /\.(?:err|ini|log|txt|cfg|conf|md|readme)$/iu.test(arg.trim().replace(/^"|"$/gu, '')))
  }
  return false
}

/** Strip a single pair of outer double quotes when the whole string is one quoted token. */
function unwrapSingleQuoted(text: string): string {
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"') && !text.slice(1, -1).includes('"')) {
    return text.slice(1, -1)
  }
  return text
}

/**
 * Split a shortcut's argument string the way Windows would hand it to the program, handling `\"` escapes,
 * PowerShell `"""` nested quotes, and `cmd.exe /k` / `/c` command tails.
 * @param text - the shortcut's arguments.
 * @returns the arguments, quotes removed.
 */
export function splitWindowsArgs(text: string): string[] {
  const args: string[] = []
  let current = ''
  let quoted = false
  let any = false
  let index = 0
  const flush = (): boolean => {
    if (!any && current === '') return false
    args.push(current)
    current = ''
    any = false
    return true
  }
  while (index < text.length) {
    const char = text[index] ?? ''
    if (char === '\\') {
      let slashes = 0
      while (index + slashes < text.length && text[index + slashes] === '\\') slashes++
      if (index + slashes < text.length && text[index + slashes] === '"') {
        current += '\\'.repeat(Math.floor(slashes / 2))
        if (slashes % 2 === 1) {
          current += '"'
          any = true
        } else {
          quoted = !quoted
          any = true
        }
        index += slashes + 1
        continue
      }
      current += '\\'.repeat(slashes)
      index += slashes
      continue
    }
    if (char === '"') {
      if (quoted && text[index + 1] === '"') {
        // PowerShell shortcuts embed triple quotes `"""path"""` inside a double-quoted argument;
        // MSVCRT also treats doubled `""` inside quotes as a literal quote.
        if (text[index + 2] === '"' && index + 3 < text.length && !/\s/u.test(text[index + 3] ?? '')) {
          current += '"'
          index += 3
        } else {
          current += '"'
          index += 2
        }
        any = true
        continue
      }
      quoted = !quoted
      any = true
      index++
      continue
    }
    if (!quoted && /\s/u.test(char)) {
      if (flush()) {
        const last = (args.at(-1) ?? '').toLowerCase()
        if ((last === '/k' || last === '/c') && args.slice(0, -1).every(flag => /^\/[a-z](?::(?:on|off))?$/iu.test(flag))) {
          const tail = text.slice(index).trim()
          if (tail !== '') args.push(unwrapSingleQuoted(tail))
          return args
        }
      }
      index++
      continue
    }
    current += char
    index++
  }
  flush()
  return args
}

/**
 * Merge what {@link WINDOWS_DISCOVERY} printed into one list: each Start menu app once, enriched with the version,
 * publisher and folder of its uninstall entry, plus installed programs that have no shortcut but name their
 * executable, and Store apps.
 * @param found - the parsed discovery output.
 * @param exists - whether a file exists; replaceable in tests.
 * @param listDir - lists a folder for Squirrel version resolution; replaceable in tests.
 * @param env - environment for expanding `%VAR%` in `DisplayIcon`; defaults to `process.env`.
 * @returns the apps, sorted by name.
 */
export function mergeWindowsDiscovery(
  found: WindowsDiscovery,
  exists: (path: string) => boolean = existsSync,
  listDir: (dir: string) => string[] = safeListDir,
  env: Readonly<Record<string, string | undefined>> = process.env,
): InstalledApp[] {
  const apps = new Map<string, InstalledApp>()
  const exeExistsByKey = new Map<string, boolean>()
  const byName = new Map<string, string>()
  const byExe = new Map<string, string>()
  const installs = found.uninstall.map(entry => ({
    ...entry,
    exe: iconPath(entry.icon, env),
    folder: windowsKey(entry.location),
  }))
  const installOf = (exe: string) => {
    const key = windowsKey(exe)
    const exact = installs.find(entry => entry.exe !== '' && windowsKey(entry.exe) === key)
    if (exact !== undefined) return exact
    let best: (typeof installs)[number] | undefined
    for (const entry of installs) {
      if (isGenericWindowsRoot(entry.folder) || !key.startsWith(`${entry.folder}\\`)) continue
      if (best === undefined || entry.folder.length > best.folder.length) best = entry
    }
    return best
  }
  const record = (app: InstalledApp, hasExe: boolean): void => {
    apps.set(app.key, app)
    exeExistsByKey.set(app.key, hasExe)
    const lowerName = app.name.toLowerCase()
    if (!byName.has(lowerName)) byName.set(lowerName, app.key)
    if (app.executable !== undefined) {
      const exeKey = windowsKey(app.executable)
      if (!byExe.has(exeKey)) byExe.set(exeKey, app.key)
    }
  }
  const replace = (oldKey: string, next: InstalledApp, hasExe: boolean): void => {
    const old = apps.get(oldKey)
    apps.delete(oldKey)
    exeExistsByKey.delete(oldKey)
    if (old !== undefined) {
      if (byName.get(old.name.toLowerCase()) === oldKey) byName.delete(old.name.toLowerCase())
      if (old.executable !== undefined && byExe.get(windowsKey(old.executable)) === oldKey) {
        byExe.delete(windowsKey(old.executable))
      }
    }
    record(next, hasExe)
  }

  for (const shortcut of found.shortcuts) {
    const target = shortcut.target.trim()
    const targetBase = windowsBasename(target)
    if (!shortcut.exists || !/\.exe$/iu.test(target) || NOT_AN_APP.test(shortcut.name)) continue
    const args = splitWindowsArgs(shortcut.args)
    const squirrelExe = targetBase.toLowerCase() === 'update.exe' ? squirrelProcessStart(args) : undefined
    if (squirrelExe === undefined && NOT_AN_EXE.test(targetBase)) continue
    if (isJunkWindowsShortcut(targetBase, args)) continue

    let executable = target
    if (squirrelExe !== undefined) {
      executable = resolveSquirrelExecutable(target, squirrelExe, exists, listDir)
    } else {
      const launcherMatch = /^(.+)-launcher\.exe$/iu.exec(targetBase)
      if (launcherMatch !== null) {
        const dir = windowsDirname(target)
        const sibling = dir === '' ? '' : `${dir}\\${launcherMatch[1] ?? ''}.exe`
        if (sibling !== '' && exists(sibling)) executable = sibling
      }
    }

    // A shortcut that hands arguments to a shared program is its own entry.
    const key = args.length === 0 ? windowsKey(target) : `${windowsKey(target)} ${shortcut.args.trim().toLowerCase()}`
    if (apps.has(key)) continue
    const install = installOf(executable) ?? installOf(target)
    record({
      key, name: shortcut.name, kind: 'desktop', executable,
      launch: [target, ...args],
      version: install?.version || undefined, publisher: install?.publisher || undefined,
      location: install?.location || undefined, source: shortcut.lnk,
    }, true)
  }

  const names = new Set([...apps.values()].map(app => app.name.toLowerCase()))
  for (const install of installs) {
    if (install.exe === '' || !/\.exe$/iu.test(install.exe) || NOT_AN_EXE.test(windowsBasename(install.exe))) continue
    if (INSTALLER_CACHE.test(install.exe) || NOT_A_PROGRAM.test(install.name) || names.has(install.name.toLowerCase())) continue
    const key = windowsKey(install.exe)
    if (apps.has(key) || byExe.has(key) || NOT_AN_APP.test(install.name) || !exists(install.exe)) continue
    names.add(install.name.toLowerCase())
    record({
      key, name: install.name, kind: 'desktop', executable: install.exe, launch: [install.exe],
      version: install.version || undefined, publisher: install.publisher || undefined,
      location: install.location || undefined, source: 'registry',
    }, true)
  }

  for (const store of found.store) {
    const key = store.appId.toLowerCase()
    if (apps.has(key) || NOT_AN_APP.test(store.name)) continue
    const storeExe = store.executable || undefined
    const storeExeExists = store.exists ?? (storeExe !== undefined && exists(storeExe))
    const next: InstalledApp = {
      key, name: store.name, kind: 'store', executable: storeExe,
      launch: ['explorer.exe', `shell:AppsFolder\\${store.appId}`],
      version: store.version || undefined,
      publisher: storePublisher(store.publisher, store.publisherDisplayName),
      location: store.location || undefined,
      packageId: store.appId, source: 'store',
    }
    const existingKey = (storeExe === undefined ? undefined : byExe.get(windowsKey(storeExe))) ?? byName.get(store.name.toLowerCase())
    if (existingKey !== undefined) {
      const prev = apps.get(existingKey)
      const prevExists = exeExistsByKey.get(existingKey) === true
      if (prevExists && !storeExeExists) continue
      if ((!prevExists && storeExeExists) || (storeExeExists && isWindowsStubPath(prev?.executable))) {
        replace(existingKey, next, storeExeExists)
      }
      continue
    }
    record(next, storeExeExists)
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
 * The words a desktop entry can be found by besides its name: its generic name and keywords, untranslated and in the
 * person's language, and its translated name.
 * @param text - the file's text.
 * @param locale - the locale, such as `de_AT.UTF-8`; from the environment when unset.
 * @returns the words, each once.
 */
export function desktopSearchTerms(
  text: string, locale: string = process.env['LC_ALL'] || process.env['LC_MESSAGES'] || process.env['LANG'] || '',
): string[] {
  const [, language = '', country, modifier] = /^([a-z]{2,3})(?:_([A-Z]{2}))?(?:\.[^@]*)?(?:@(.+))?$/u.exec(locale) ?? []
  // Most specific first, as the desktop entry specification orders them.
  const tags: string[] = []
  if (country !== undefined && modifier !== undefined) tags.push(`${language}_${country}@${modifier}`)
  if (country !== undefined) tags.push(`${language}_${country}`)
  if (modifier !== undefined) tags.push(`${language}@${modifier}`)
  if (language !== '') tags.push(language)
  const section = (text.split(/^\[Desktop Entry\][ \t]*$/mu)[1] ?? '').split(/^\[/mu)[0] ?? ''
  const values = new Map<string, string>()
  for (const [, key = '', value = ''] of section.matchAll(/^((?:Name|GenericName|Keywords)(?:\[[^\]]+\])?)[ \t]*=[ \t]*(.*)$/gmu)) {
    if (!values.has(key)) values.set(key, value.trim())
  }
  const translated = (key: string): string => {
    const tag = tags.find(candidate => values.has(`${key}[${candidate}]`))
    return tag === undefined ? '' : values.get(`${key}[${tag}]`) ?? ''
  }
  const words = [translated('Name'), translated('GenericName'), values.get('GenericName') ?? '',
    ...`${translated('Keywords')};${values.get('Keywords') ?? ''}`.split(';')]
  return [...new Set(words.map(word => word.trim()).filter(word => word !== ''))]
}

/**
 * Split an `Exec` value into arguments as the desktop entry specification describes: double-quoted and single-quoted
 * arguments, backslash escapes, field codes such as `%f` and `%U` removed, and `%%` read as a percent sign.
 * @param exec - the Exec value.
 * @returns the command and its fixed arguments.
 */
export function parseExec(exec: string): string[] {
  const args: string[] = []
  let current = ''
  let quote: '"' | "'" | '' = ''
  let any = false
  for (let index = 0; index < exec.length; index++) {
    const char = exec[index] ?? ''
    if (quote === '"') {
      if (char === '\\' && index + 1 < exec.length) {
        current += exec[++index] ?? ''
        continue
      }
      if (char === '"') { quote = ''; continue }
      current += char
      continue
    }
    if (quote === "'") {
      if (char === "'") { quote = ''; continue }
      current += char
      continue
    }
    if (char === '\\' && index + 1 < exec.length) {
      current += exec[++index] ?? ''
      any = true
      continue
    }
    if (char === '"' || char === "'") { quote = char; any = true; continue }
    if (/\s/u.test(char)) {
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
    .map(arg => arg.replace(/%(?:%|([fFuUdDnNickvm]))/gu, (_match, code: string | undefined) => code === undefined ? '%' : ''))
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

/** Find a Linux command on `PATH`, falling back to `/usr/sbin` and `/sbin` for bare names. */
function resolveLinuxCommand(command: string, path: string, exists: (file: string) => boolean): string | undefined {
  const direct = onPath(command, path, exists)
  if (direct !== undefined || command.includes('/')) return direct
  return onPath(command, '/usr/sbin:/sbin', exists)
}

/** Terminals and shells that run a command given after one of their flags, or as their first argument. */
const WRAPPERS: Readonly<Record<string, readonly string[]>> = {
  'exec-in-shell': [],
  'x-terminal-emulator': ['-e', '-x', '--'],
  'gnome-terminal': ['--', '-e', '-x'],
  'xfce4-terminal': ['-x', '-e', '--command'],
  'konsole': ['-e'],
  'xterm': ['-e'],
  'qterminal': ['-e'],
  'kitty': ['--', '-e'],
  'alacritty': ['-e', '--command'],
  'mate-terminal': ['-x', '-e', '--command'],
  'lxterminal': ['-e', '--command'],
  'terminator': ['-x', '-e', '--command'],
  'kgx': ['-e', '--'],
  'sh': ['-c'],
  'bash': ['-c'],
  'dash': ['-c'],
  'zsh': ['-c'],
}

/** The wrappers above that open a terminal window: what they start is a command-line program. */
const TERMINALS: ReadonlySet<string> = new Set(Object.keys(WRAPPERS).filter(name => !['sh', 'bash', 'dash', 'zsh'].includes(name)))

/** Commands that run the next command as another user. */
const ELEVATORS: ReadonlySet<string> = new Set(['sudo', 'pkexec', 'doas'])

/** Elevator options that consume the following argument. */
const ELEVATOR_VALUE_FLAGS: Readonly<Record<string, ReadonlySet<string>>> = {
  sudo: new Set(['-u', '-g', '-C', '-D', '-h', '-p', '-r', '-t', '-T', '-U', '--user', '--group', '--chdir', '--prompt']),
  pkexec: new Set(['--user']),
  doas: new Set(['-u', '-C']),
}

/** `env` options that consume the following argument. */
const ENV_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '-u', '--unset', '-C', '--chdir', '-S', '--split-string', '--block-signal', '--default-signal', '--ignore-signal', '--argv0',
])

/** `flatpak run` options that consume a separate following argument when not using `=`. */
const FLATPAK_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '--branch', '--arch', '--command', '--cwd', '--env', '--filesystem', '--talk-name', '--own-name',
  '--socket', '--device', '--share', '--unshare', '--persist', '--commit', '--runtime', '--runtime-version',
  '--installation', '--app-path', '--usr-path',
])

/** Generic browser/URL openers that indicate a web bookmark rather than an installed app when given an HTTP(S) URL. */
const URL_OPENERS: ReadonlySet<string> = new Set([
  'x-www-browser', 'xdg-open', 'sensible-browser', 'gnome-www-browser', 'exo-open',
])

/** Skip leading `env` flags and `VAR=value` assignments, returning the index of the inner command. */
function skipEnvPrefix(args: readonly string[]): number {
  let index = 0
  while (index < args.length) {
    const arg = args[index] ?? ''
    if (arg === '--') return index + 1
    if (arg.startsWith('-')) {
      index++
      if (ENV_VALUE_FLAGS.has(arg) && index < args.length) index++
      continue
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(arg)) {
      index++
      continue
    }
    return index
  }
  return args.length
}

/** Skip leading `sudo`/`pkexec`/`doas` wrappers (with their options and env assignments). */
function unwrapElevators(tokens: readonly string[]): { command: string | undefined; rest: string[] } {
  let index = 0
  while (index < tokens.length) {
    const token = tokens[index] ?? ''
    const base = posix.basename(token)
    if (base === 'exec') { index++; continue }
    if (base === 'env') {
      const inner = skipEnvPrefix(tokens.slice(index + 1))
      index += 1 + inner
      continue
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(token)) { index++; continue }
    if (!ELEVATORS.has(base)) break
    const valueFlags = ELEVATOR_VALUE_FLAGS[base]
    index++
    while (index < tokens.length) {
      const arg = tokens[index] ?? ''
      if (arg === '--') { index++; break }
      if (arg.startsWith('-')) {
        index++
        if (valueFlags?.has(arg) === true && index < tokens.length) index++
        continue
      }
      if (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(arg)) { index++; continue }
      break
    }
  }
  const raw = tokens[index] ?? ''
  const cleaned = raw.replace(/[;&|]+$/u, '')
  return {
    command: cleaned === '' || cleaned.startsWith('-') ? undefined : cleaned,
    rest: tokens.slice(index + 1),
  }
}

/** Split a single shell command string into words while respecting quotes and `;`/`&&`/`||`/`|` boundaries. */
function splitShellCommand(command: string): string[] {
  const firstSegment = command.split(/\s*(?:&&|\|\||;|\|)\s*/u)[0] ?? ''
  return parseExec(firstSegment)
}

/**
 * The program a wrapper runs: the first word of the command after its flag (or of its first argument).
 * @param wrapper - the wrapper's file name.
 * @param args - the arguments after it.
 * @returns the program name, or undefined when this is not a wrapper or names no command.
 */
export function innerCommand(wrapper: string, args: readonly string[]): string | undefined {
  const flags = WRAPPERS[wrapper]
  if (flags === undefined) return undefined
  let tail: readonly string[]
  if (flags.length === 0) {
    tail = args
  } else {
    let matched: string[] | undefined
    for (let index = 0; index < args.length; index++) {
      const arg = args[index] ?? ''
      if (flags.includes(arg)) {
        matched = args.slice(index + 1)
        break
      }
      const eqFlag = flags.find(flag => flag.startsWith('--') && flag !== '--' && arg.startsWith(`${flag}=`))
      if (eqFlag !== undefined) {
        matched = [arg.slice(eqFlag.length + 1), ...args.slice(index + 1)]
        break
      }
    }
    if (matched === undefined) return undefined
    tail = matched
  }
  if (tail.length === 0) return undefined
  const first = (tail[0] ?? '').trim()
  if (first === '') return undefined
  const tokens = /[\s;|&]/u.test(first) ? splitShellCommand(first) : tail
  return unwrapElevators(tokens).command
}

/** Parse `flatpak run ... <appId> [args...]` preserving `--command` and sub-app arguments while stripping `@@` markers. */
function parseFlatpakRun(rest: readonly string[]): { id: string; commandFlag?: string | undefined; subArgs: string[] } | undefined {
  let commandFlag: string | undefined
  let index = 1
  while (index < rest.length) {
    const arg = rest[index] ?? ''
    if (arg === '@@' || arg === '@@u') { index++; continue }
    if (arg === '--command' && index + 1 < rest.length) {
      commandFlag = `--command=${rest[index + 1] ?? ''}`
      index += 2
      continue
    }
    if (arg.startsWith('--command=')) {
      commandFlag = arg
      index++
      continue
    }
    if (arg.startsWith('-')) {
      index++
      if (FLATPAK_VALUE_FLAGS.has(arg) && index < rest.length) index++
      continue
    }
    const subArgs = rest.slice(index + 1).filter(item => item !== '@@' && item !== '@@u')
    return { id: arg, ...commandFlag === undefined ? {} : { commandFlag }, subArgs }
  }
  return undefined
}

/**
 * Turn one desktop file into an app, or nothing when it is hidden, not an application, or its program is missing.
 * @param id - the desktop entry id, such as `org.gnome.Calculator.desktop`.
 * @param file - where the file is.
 * @param text - the file's text.
 * @param path - the PATH value used to find the program.
 * @param exists - whether a file exists.
 * @param currentDesktop - `XDG_CURRENT_DESKTOP` value used to filter `OnlyShowIn` / `NotShowIn`.
 * @returns the app, or undefined.
 */
export function desktopApp(
  id: string,
  file: string,
  text: string,
  path: string,
  exists: (file: string) => boolean = existsSync,
  currentDesktop?: string,
): InstalledApp | undefined {
  const entry = parseDesktopEntry(text)
  if (entry['Type'] !== 'Application' || entry['NoDisplay'] === 'true' || entry['Hidden'] === 'true') return undefined
  const name = entry['Name']
  const exec = entry['Exec']
  if (name === undefined || name === '' || exec === undefined) return undefined
  const list = (value: string | undefined) =>
    value === undefined ? undefined : value.split(';').map(item => item.trim()).filter(item => item !== '')
  if (currentDesktop !== undefined && currentDesktop.trim() !== '') {
    const desktops = new Set(currentDesktop.split(':').map(item => item.trim().toLowerCase()).filter(item => item !== ''))
    if (desktops.size > 0) {
      const onlyShowIn = list(entry['OnlyShowIn'])
      if (onlyShowIn !== undefined && onlyShowIn.length > 0 && !onlyShowIn.some(item => desktops.has(item.toLowerCase()))) return undefined
      const notShowIn = list(entry['NotShowIn'])
      if (notShowIn !== undefined && notShowIn.some(item => desktops.has(item.toLowerCase()))) return undefined
    }
  }
  if (entry['TryExec'] !== undefined && entry['TryExec'] !== '' && resolveLinuxCommand(entry['TryExec'], path, exists) === undefined) {
    return undefined
  }
  const searchTerms = desktopSearchTerms(text)
  const argv = parseExec(exec)
  let program = argv[0] ?? ''
  let rest = argv.slice(1)
  let envLaunchPrefix: string[] = []
  if (posix.basename(program) === 'env') {
    const at = skipEnvPrefix(rest)
    const envBin = resolveLinuxCommand(program, path, exists) ?? program
    envLaunchPrefix = [envBin, ...rest.slice(0, at)]
    program = rest[at] ?? ''
    rest = rest.slice(at + 1)
  }
  const parsedFlatpak = posix.basename(program) === 'flatpak' && rest[0] === 'run' ? parseFlatpakRun(rest) : undefined
  const flatpak = entry['X-Flatpak'] || parsedFlatpak?.id
  if (flatpak !== undefined) {
    const launch = [
      ...envLaunchPrefix,
      'flatpak', 'run',
      ...parsedFlatpak?.commandFlag === undefined ? [] : [parsedFlatpak.commandFlag],
      flatpak,
      ...parsedFlatpak?.subArgs ?? [],
    ]
    return {
      key: id.toLowerCase(), name, kind: 'flatpak',
      executable: undefined,
      launch,
      description: entry['Comment'] || entry['GenericName'] || undefined,
      ...searchTerms.length === 0 ? {} : { searchTerms },
      ...entry['StartupWMClass'] ? { windowClass: entry['StartupWMClass'] } : {},
      categories: list(entry['Categories']), mimeTypes: list(entry['MimeType']),
      packageId: flatpak, source: file,
    }
  }
  if (URL_OPENERS.has(posix.basename(program)) && rest.some(arg => /^https?:\/\//iu.test(arg))) return undefined
  const launcher = resolveLinuxCommand(program, path, exists)
  if (launcher === undefined) return undefined

  // Unwrap top-level privilege elevators (pkexec/sudo/doas) and terminal/shell wrappers for probing,
  // while keeping the original launcher command intact for launching.
  let probeProgram = program
  let probeRest = rest
  if (ELEVATORS.has(posix.basename(probeProgram))) {
    const unwrapped = unwrapElevators([probeProgram, ...probeRest])
    if (unwrapped.command !== undefined) {
      probeProgram = unwrapped.command
      probeRest = unwrapped.rest
    }
  }
  const inner = innerCommand(posix.basename(probeProgram), probeRest)
  let resolved = (inner === undefined ? undefined : resolveLinuxCommand(inner, path, exists))
    ?? resolveLinuxCommand(probeProgram, path, exists)
    ?? launcher
  const kaliHelper = /\/kali-menu\/helper-scripts\/([^/]+)\.sh$/u.exec(resolved)
  if (kaliHelper !== null) {
    const real = resolveLinuxCommand(kaliHelper[1] ?? '', path, exists)
    if (real !== undefined) resolved = real
  }
  // A `<command>-pkexec` or `<command>-sudo` wrapper (ettercap-pkexec) runs <command> as administrator: the command is
  // the app, and the wrapper stays the launcher.
  const elevating = /^(.+)-(?:pkexec|sudo)$/u.exec(posix.basename(resolved))
  if (elevating !== null) {
    const real = resolveLinuxCommand(elevating[1] ?? '', path, exists)
    if (real !== undefined) resolved = real
  }

  const kind: InstalledApp['kind'] = resolved.startsWith('/snap/') ? 'snap' : 'desktop'
  const terminal = entry['Terminal'] === 'true' || TERMINALS.has(posix.basename(probeProgram))
  return {
    key: id.toLowerCase(), name, kind,
    executable: resolved,
    launch: [...envLaunchPrefix, launcher, ...rest],
    description: entry['Comment'] || entry['GenericName'] || undefined,
    ...searchTerms.length === 0 ? {} : { searchTerms },
    ...entry['StartupWMClass'] ? { windowClass: entry['StartupWMClass'] } : {},
    categories: list(entry['Categories']), mimeTypes: list(entry['MimeType']),
    packageId: id, source: file,
    ...terminal ? { terminal: true } : {},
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
 * @param currentDesktop - `XDG_CURRENT_DESKTOP` value used to filter `OnlyShowIn` / `NotShowIn`.
 * @returns the apps, sorted by name.
 */
export function linuxApps(dirs: readonly string[], path: string, currentDesktop?: string): InstalledApp[] {
  const seen = new Set<string>()
  const visitedDirs = new Set<string>()
  const apps: InstalledApp[] = []
  const visit = (dir: string, prefix: string): void => {
    let canonical: string
    try {
      canonical = realpathSync(dir)
    } catch (error) {
      // A folder that does not exist or is a broken symlink has no entries.
      void error
      return
    }
    if (visitedDirs.has(canonical)) return
    visitedDirs.add(canonical)
    let names: string[]
    try {
      names = readdirSync(dir).sort()
    } catch (error) {
      // A folder that cannot be read simply has no entries.
      void error
      return
    }
    for (const name of names) {
      const file = join(dir, name)
      if (name.endsWith('.desktop')) {
        const id = `${prefix}${name}`
        const lowerId = id.toLowerCase()
        if (seen.has(lowerId)) continue
        seen.add(lowerId)
        let text: string
        try {
          text = readFileSync(file, 'utf8')
        } catch (error) {
          // An unreadable entry (a dangling symlink in an exports folder) is not an app.
          void error
          continue
        }
        const app = desktopApp(id, file, text, path, existsSync, currentDesktop)
        if (app !== undefined) apps.push(app)
      } else {
        // Subfolders give ids with dashes (kde4/okular.desktop is kde4-okular.desktop), per the specification.
        let directory = false
        try {
          directory = statSync(file).isDirectory()
        } catch (error) {
          // A broken symlink or inaccessible entry is not a subfolder.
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
    const key = app.launch.join('\0')
    if (!byLaunch.has(key)) byLaunch.set(key, app)
  }
  return [...byLaunch.values()].sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }))
}

/**
 * The default Linux listing: every desktop entry on this machine.
 * @returns the apps.
 */
export function listLinuxApps(): InstalledApp[] {
  return linuxApps(desktopDirs(process.env, homedir()), process.env['PATH'] ?? '/usr/bin:/bin', process.env['XDG_CURRENT_DESKTOP'])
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
  const words = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
  if (words === '') return undefined
  const id = (/^[a-z]/u.test(words) ? words : `app-${words}`).slice(0, 32).replace(/-+$/u, '')
  return APP_ID_PATTERN.test(id) ? id : undefined
}
