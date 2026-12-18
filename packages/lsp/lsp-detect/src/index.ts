/**
 * Pure library that auto-detects installed local language servers (TypeScript, Python, Go, Rust, and C/C++)
 * and returns server configurations in the exact shape `packages/lsp/lsp-stdio` accepts under `servers`.
 * @module @hackdevcode/dsh-lsp-detect
 */

import { accessSync, constants, statSync } from 'node:fs'
import { posix, win32, type PlatformPath } from 'node:path'
import type {
  DetectedLanguageServers,
  DetectLanguageServersOptions,
} from './types.ts'

export type * from './types.ts'

/** Default Windows PATHEXT when the environment variable is absent or blank. */
const DEFAULT_WIN32_PATHEXT = '.COM;.EXE;.BAT;.CMD'

const TYPESCRIPT_EXTENSIONS: Readonly<Record<string, string>> = {
  '.ts': 'typescript',
  '.tsx': 'typescriptreact',
  '.mts': 'typescript',
  '.cts': 'typescript',
  '.js': 'javascript',
  '.jsx': 'javascriptreact',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
}

const PYTHON_EXTENSIONS: Readonly<Record<string, string>> = {
  '.py': 'python',
  '.pyi': 'python',
}

const GO_EXTENSIONS: Readonly<Record<string, string>> = {
  '.go': 'go',
}

const RUST_EXTENSIONS: Readonly<Record<string, string>> = {
  '.rs': 'rust',
}

const CPP_EXTENSIONS: Readonly<Record<string, string>> = {
  '.c': 'c',
  '.h': 'c',
  '.cpp': 'cpp',
  '.hpp': 'cpp',
  '.cc': 'cpp',
}

/** Platform-parameterized path helpers and file predicates for one detection pass. */
interface DetectionEnv {
  readonly isWindows: boolean
  readonly pathApi: PlatformPath
  readonly pathExts: readonly string[]
  readonly fileExists: (filePath: string) => boolean
  readonly isExecutable: (filePath: string) => boolean
}

function defaultFileExists(filePath: string): boolean {
  try {
    return statSync(filePath).isFile()
  } catch (_absentOrUnreadable) {
    // Missing, broken symlink, or unreadable path is treated as absent so auto-detection never throws.
    return false
  }
}

function defaultIsExecutable(filePath: string): boolean {
  try {
    accessSync(filePath, constants.X_OK)
    return true
  } catch (_notExecutable) {
    // Non-executable or unreadable path on POSIX is skipped rather than failing detection.
    return false
  }
}

/** Parse Windows PATHEXT into ordered candidate suffixes (checking lowercase and original case per entry). */
function parsePathExt(raw: string | undefined): string[] {
  const source = raw !== undefined && raw.trim() !== '' ? raw : DEFAULT_WIN32_PATHEXT
  const seen = new Set<string>()
  const result: string[] = []
  for (const part of source.split(';')) {
    const trimmed = part.trim()
    if (trimmed === '') continue
    const ext = trimmed.startsWith('.') ? trimmed : `.${trimmed}`
    for (const variant of [ext.toLowerCase(), ext]) {
      if (!seen.has(variant)) {
        seen.add(variant)
        result.push(variant)
      }
    }
  }
  return result
}

/** Walk from `startDir` up to its filesystem root, inclusive. */
function ancestorDirectories(startDir: string, pathApi: PlatformPath): string[] {
  const dirs: string[] = []
  let current = startDir
  for (;;) {
    dirs.push(current)
    const parent = pathApi.dirname(current)
    if (parent === current) break
    current = parent
  }
  return dirs
}

/** Split `PATH` into deduplicated absolute directory paths for the target platform. */
function parsePathDirs(
  rawPath: string,
  workspaceRoot: string | undefined,
  env: DetectionEnv,
  useProcessCwd: boolean,
): string[] {
  const delimiter = env.isWindows ? ';' : ':'
  const seen = new Set<string>()
  const dirs: string[] = []
  for (const rawEntry of rawPath.split(delimiter)) {
    let entry = rawEntry.trim()
    if (env.isWindows && entry.length >= 2 && entry.startsWith('"') && entry.endsWith('"')) {
      entry = entry.slice(1, -1).trim()
    }
    if (entry === '') continue
    let absolute: string
    if (env.pathApi.isAbsolute(entry)) {
      absolute = env.pathApi.normalize(entry)
    } else if (workspaceRoot !== undefined) {
      absolute = env.pathApi.resolve(workspaceRoot, entry)
    } else if (useProcessCwd) {
      absolute = env.pathApi.resolve(entry)
    } else {
      continue
    }
    const key = env.isWindows ? absolute.toLowerCase() : absolute
    if (!seen.has(key)) {
      seen.add(key)
      dirs.push(absolute)
    }
  }
  return dirs
}

/** Deduplicate directories while preserving first-seen order. */
function mergeUniqueDirs(groups: readonly (readonly string[])[], isWindows: boolean): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const group of groups) {
    for (const dir of group) {
      const key = isWindows ? dir.toLowerCase() : dir
      if (!seen.has(key)) {
        seen.add(key)
        result.push(dir)
      }
    }
  }
  return result
}

/** Resolve one executable name inside a single directory, honoring `PATHEXT` on Windows and `X_OK` on POSIX. */
function findInDirectory(dir: string, name: string, env: DetectionEnv): string | undefined {
  if (!env.isWindows) {
    const candidate = env.pathApi.join(dir, name)
    return env.fileExists(candidate) && env.isExecutable(candidate) ? candidate : undefined
  }
  const lower = name.toLowerCase()
  const hasKnownExt = env.pathExts.some(ext => lower.endsWith(ext.toLowerCase()))
  if (hasKnownExt) {
    const direct = env.pathApi.join(dir, name)
    if (env.fileExists(direct)) return direct
  }
  for (const ext of env.pathExts) {
    const candidate = env.pathApi.join(dir, `${name}${ext}`)
    if (env.fileExists(candidate)) return candidate
  }
  return undefined
}

/** Resolve the first matching executable across ordered candidate names and directories. */
function findExecutable(names: readonly string[], dirs: readonly string[], env: DetectionEnv): string | undefined {
  for (const name of names) {
    for (const dir of dirs) {
      const found = findInDirectory(dir, name, env)
      if (found !== undefined) return found
    }
  }
  return undefined
}

/**
 * Resolve `typescript/lib/tsserver.js` so `typescript-language-server` can start cleanly.
 * Checks workspace `node_modules/typescript` (and ancestor `node_modules`) before directories adjacent to the server binary.
 */
function findTsServerPath(
  workspaceRoot: string | undefined,
  commandPath: string,
  env: DetectionEnv,
): string | undefined {
  const candidates: string[] = []
  if (workspaceRoot !== undefined) {
    for (const dir of ancestorDirectories(workspaceRoot, env.pathApi)) {
      candidates.push(env.pathApi.join(dir, 'node_modules', 'typescript', 'lib', 'tsserver.js'))
    }
  }
  const binDir = env.pathApi.dirname(commandPath)
  const binBase = env.pathApi.basename(binDir).toLowerCase()
  if (binBase === '.bin') {
    candidates.push(env.pathApi.join(env.pathApi.dirname(binDir), 'typescript', 'lib', 'tsserver.js'))
  }
  candidates.push(env.pathApi.join(binDir, 'node_modules', 'typescript', 'lib', 'tsserver.js'))
  candidates.push(env.pathApi.join(env.pathApi.dirname(binDir), 'lib', 'node_modules', 'typescript', 'lib', 'tsserver.js'))

  const seen = new Set<string>()
  for (const candidate of candidates) {
    const key = env.isWindows ? candidate.toLowerCase() : candidate
    if (seen.has(key)) continue
    seen.add(key)
    if (env.fileExists(candidate)) return candidate
  }
  return undefined
}

/**
 * Auto-detect installed local language servers and return a `servers` record ready for `packages/lsp/lsp-stdio`.
 *
 * Checks for:
 * - `typescript`: `typescript-language-server --stdio` (workspace `node_modules/.bin` and `node_modules/typescript`
 *   before `PATH`; omitted if `typescript/lib/tsserver.js` cannot be resolved)
 * - `python`: `pyright-langserver --stdio` or `basedpyright-langserver --stdio`
 * - `go`: `gopls`
 * - `rust`: `rust-analyzer`
 * - `cpp`: `clangd`
 *
 * Every returned `command` is an absolute path. Missing servers are omitted and never throw.
 * @param options - optional workspace root and injectable environment/filesystem seams.
 * @returns a record mapping server id to `lsp-stdio` server configuration.
 */
export function detectLanguageServers(options: DetectLanguageServersOptions = {}): DetectedLanguageServers {
  const platform = options.platform ?? process.platform
  const isWindows = platform === 'win32'
  const pathApi = isWindows ? win32 : posix
  const useProcessCwd = options.platform === undefined || options.platform === process.platform
  const fileExists = options.fileExists ?? defaultFileExists
  const isExecutable = options.isExecutable
    ?? (options.fileExists !== undefined ? () => true : defaultIsExecutable)

  const defaultPathExt = process.platform === 'win32' ? process.env['PATHEXT'] : undefined
  const env: DetectionEnv = {
    isWindows,
    pathApi,
    pathExts: isWindows ? parsePathExt(options.pathExt ?? defaultPathExt) : [],
    fileExists,
    isExecutable,
  }

  let workspaceRoot: string | undefined
  if (options.workspaceRoot !== undefined && options.workspaceRoot.trim() !== '') {
    const trimmed = options.workspaceRoot.trim()
    if (pathApi.isAbsolute(trimmed)) workspaceRoot = pathApi.normalize(trimmed)
    else if (useProcessCwd) workspaceRoot = pathApi.resolve(trimmed)
  }

  const rawPath = options.pathEnv
    ?? (isWindows ? process.env['PATH'] ?? process.env['Path'] ?? '' : process.env['PATH'] ?? '')
  const pathDirs = parsePathDirs(rawPath, workspaceRoot, env, useProcessCwd)
  const workspaceBinDirs = workspaceRoot === undefined
    ? []
    : ancestorDirectories(workspaceRoot, pathApi).map(dir => pathApi.join(dir, 'node_modules', '.bin'))

  const detected: DetectedLanguageServers = {}

  const tsCommand = findExecutable(
    ['typescript-language-server'],
    mergeUniqueDirs([workspaceBinDirs, pathDirs], isWindows),
    env,
  )
  if (tsCommand !== undefined) {
    const tsserverPath = findTsServerPath(workspaceRoot, tsCommand, env)
    if (tsserverPath !== undefined) {
      detected['typescript'] = {
        command: tsCommand,
        args: ['--stdio'],
        extensionToLanguage: { ...TYPESCRIPT_EXTENSIONS },
        initializationOptions: { tsserver: { fallbackPath: tsserverPath } },
      }
    }
  }

  const pythonCommand = findExecutable(['pyright-langserver', 'basedpyright-langserver'], pathDirs, env)
  if (pythonCommand !== undefined) {
    detected['python'] = {
      command: pythonCommand,
      args: ['--stdio'],
      extensionToLanguage: { ...PYTHON_EXTENSIONS },
    }
  }

  const goCommand = findExecutable(['gopls'], pathDirs, env)
  if (goCommand !== undefined) {
    detected['go'] = {
      command: goCommand,
      args: [],
      extensionToLanguage: { ...GO_EXTENSIONS },
    }
  }

  const rustCommand = findExecutable(['rust-analyzer'], pathDirs, env)
  if (rustCommand !== undefined) {
    detected['rust'] = {
      command: rustCommand,
      args: [],
      extensionToLanguage: { ...RUST_EXTENSIONS },
    }
  }

  const cppCommand = findExecutable(['clangd'], pathDirs, env)
  if (cppCommand !== undefined) {
    detected['cpp'] = {
      command: cppCommand,
      args: [],
      extensionToLanguage: { ...CPP_EXTENSIONS },
    }
  }

  return detected
}
