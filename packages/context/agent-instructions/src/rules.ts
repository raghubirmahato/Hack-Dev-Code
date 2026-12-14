/**
 * Read-only discovery and frontmatter filtering for always-apply project rules
 * in `.cursor/rules/**\/*.mdc` (`alwaysApply: true`) and `.claude/rules/**\/*.md`
 * (no `paths` field).
 *
 * @module @hackdevcode/dsh-agent-instructions/rules
 */

import { readdir, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { FileSystem, FsDirEntry, FsTarget, FsVersion } from '@hackdevcode/dsh-fs'

/** External project rule format recognized by always-apply instruction loading. */
export type ProjectRuleKind = 'cursor' | 'claude'

/** Discovered rule candidate file prior to bounded content read and frontmatter filtering. */
export interface DiscoveredRuleFile {
  readonly absolutePath: string
  readonly displayPath: string
  readonly kind: ProjectRuleKind
  readonly target?: FsTarget
  readonly size?: number
  readonly version?: FsVersion
}

/**
 * Determine whether a project display path refers to a Cursor or Claude rule file.
 * @param displayPath - project-relative display path (platform or POSIX separators).
 * @returns `'cursor'` for `.cursor/rules/**\/*.mdc`, `'claude'` for `.claude/rules/**\/*.md`, or `undefined`.
 */
export function ruleKindForDisplayPath(displayPath: string): ProjectRuleKind | undefined {
  let normalized = displayPath.replaceAll('\\', '/')
  while (normalized.startsWith('./')) normalized = normalized.slice(2)
  if (normalized.startsWith('.cursor/rules/') && normalized.endsWith('.mdc')) return 'cursor'
  if (normalized.startsWith('.claude/rules/') && normalized.endsWith('.md')) return 'claude'
  return undefined
}

/**
 * Extract the instruction body of a Cursor or Claude rule file if it is always-apply.
 *
 * - Cursor `.mdc`: applies only when top-level YAML frontmatter sets `alwaysApply: true`.
 * - Claude `.md`: applies only when top-level YAML frontmatter has no `paths` field
 *   (including files without frontmatter).
 *
 * @param raw - raw UTF-8 text read from the rule file.
 * @param kind - rule format (`'cursor'` or `'claude'`).
 * @returns trimmed rule body when the rule is always-apply and non-empty, otherwise `undefined`.
 */
export function extractAlwaysApplyRuleBody(raw: string, kind: ProjectRuleKind): string | undefined {
  const split = splitOptionalFrontmatter(raw)
  if (kind === 'cursor') {
    if (split.frontmatterLines === undefined) return undefined
    if (!hasCursorAlwaysApplyTrue(split.frontmatterLines)) return undefined
  } else if (split.frontmatterLines !== undefined && hasClaudePathsField(split.frontmatterLines)) {
    return undefined
  }
  const body = split.body.trim()
  return body.length > 0 ? body : undefined
}

/** Minimal filesystem operations needed for rule discovery; falls back to Node I/O when `listDir`/`processPath` are absent. */
export type RuleDiscoveryFileSystem = Pick<FileSystem, 'resolve' | 'stat'> & Partial<Pick<FileSystem, 'listDir' | 'processPath'>>

function hasRuleFsMethods(
  fileSystem: RuleDiscoveryFileSystem,
): fileSystem is Pick<FileSystem, 'resolve' | 'stat' | 'listDir' | 'processPath'> {
  return typeof fileSystem.listDir === 'function' && typeof fileSystem.processPath === 'function'
}

/**
 * Recursively enumerate `.claude/rules/**\/*.md` and `.cursor/rules/**\/*.mdc`
 * under `projectRoot`, sorted deterministically by POSIX project-relative path.
 * @param projectRoot - absolute project root directory.
 * @param toDisplayPath - maps an absolute path to its project display path.
 * @param fileSystem - optional filesystem provider; falls back to Node I/O when omitted.
 * @param signal - optional cancellation signal.
 * @returns discovered rule files in stable sorted path order.
 */
export async function discoverProjectRuleFiles(
  projectRoot: string,
  toDisplayPath: (absolutePath: string) => string,
  fileSystem?: RuleDiscoveryFileSystem,
  signal?: AbortSignal,
): Promise<DiscoveredRuleFile[]> {
  const roots: ReadonlyArray<{ readonly dir: string; readonly kind: ProjectRuleKind; readonly ext: string }> = [
    { dir: join(projectRoot, '.claude', 'rules'), kind: 'claude', ext: '.md' },
    { dir: join(projectRoot, '.cursor', 'rules'), kind: 'cursor', ext: '.mdc' },
  ]
  const found: DiscoveredRuleFile[] = []
  for (const root of roots) {
    signal?.throwIfAborted()
    const visitedDirs = new Set<string>()
    await walkRuleDirectory(root.dir, root.kind, root.ext, toDisplayPath, found, visitedDirs, fileSystem, signal)
  }
  found.sort((a, b) => compareCodePoints(
    a.displayPath.replaceAll('\\', '/'),
    b.displayPath.replaceAll('\\', '/'),
  ))
  return found
}

async function walkRuleDirectory(
  dir: string,
  kind: ProjectRuleKind,
  ext: string,
  toDisplayPath: (absolutePath: string) => string,
  found: DiscoveredRuleFile[],
  visitedDirs: Set<string>,
  fileSystem?: RuleDiscoveryFileSystem,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted()
  if (fileSystem !== undefined && hasRuleFsMethods(fileSystem)) {
    await walkRuleDirectoryFromFs(dir, kind, ext, toDisplayPath, found, fileSystem, signal)
    return
  }
  await walkRuleDirectoryFromNode(dir, kind, ext, toDisplayPath, found, visitedDirs, signal)
}

async function walkRuleDirectoryFromFs(
  dir: string,
  kind: ProjectRuleKind,
  ext: string,
  toDisplayPath: (absolutePath: string) => string,
  found: DiscoveredRuleFile[],
  fileSystem: Pick<FileSystem, 'resolve' | 'stat' | 'listDir' | 'processPath'>,
  signal?: AbortSignal,
): Promise<void> {
  let entries: FsDirEntry[]
  try {
    const target = await fileSystem.resolve(dir, signal === undefined ? undefined : { signal })
    signal?.throwIfAborted()
    entries = await fileSystem.listDir(target, signal)
  } catch {
    signal?.throwIfAborted()
    // Missing or unreadable rules directories must never block standard AGENTS.md loading.
    return
  }
  entries.sort((a, b) => compareCodePoints(a.name, b.name))
  for (const entry of entries) {
    signal?.throwIfAborted()
    if (entry.type === 'directory') {
      await walkRuleDirectoryFromFs(entry.target.displayPath, kind, ext, toDisplayPath, found, fileSystem, signal)
      continue
    }
    if (entry.type !== 'file' || !entry.name.endsWith(ext)) continue
    try {
      const info = await fileSystem.stat(entry.target, signal)
      signal?.throwIfAborted()
      if (info?.type !== 'file') continue
      const absolutePath = fileSystem.processPath(entry.target)
      found.push({
        absolutePath,
        displayPath: toDisplayPath(absolutePath),
        kind,
        target: entry.target,
        version: info.version,
        ...info.size === undefined ? {} : { size: info.size },
      })
    } catch {
      signal?.throwIfAborted()
      // Skip unreadable rule files without disrupting other instructions.
    }
  }
}

async function walkRuleDirectoryFromNode(
  dir: string,
  kind: ProjectRuleKind,
  ext: string,
  toDisplayPath: (absolutePath: string) => string,
  found: DiscoveredRuleFile[],
  visitedDirs: Set<string>,
  signal?: AbortSignal,
): Promise<void> {
  let canonicalDir: string
  try {
    canonicalDir = await realpath(dir)
  } catch {
    signal?.throwIfAborted()
    // Missing or unreadable rules directories are skipped silently.
    return
  }
  if (visitedDirs.has(canonicalDir)) return
  visitedDirs.add(canonicalDir)
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true, encoding: 'utf8' })
  } catch {
    signal?.throwIfAborted()
    // Directory disappeared or cannot be enumerated.
    return
  }
  entries.sort((a, b) => compareCodePoints(a.name, b.name))
  for (const entry of entries) {
    signal?.throwIfAborted()
    const entryPath = join(dir, entry.name)
    let isDir = entry.isDirectory()
    let isFile = entry.isFile()
    let size: number | undefined
    if (entry.isSymbolicLink() || (isFile && entry.name.endsWith(ext))) {
      try {
        const info = await stat(entryPath)
        isDir = info.isDirectory()
        isFile = info.isFile()
        size = info.size
      } catch {
        signal?.throwIfAborted()
        // Broken symlink or unreadable file: skip silently.
        continue
      }
    }
    if (isDir) {
      await walkRuleDirectoryFromNode(entryPath, kind, ext, toDisplayPath, found, visitedDirs, signal)
      continue
    }
    if (!isFile || !entry.name.endsWith(ext)) continue
    found.push({
      absolutePath: entryPath,
      displayPath: toDisplayPath(entryPath),
      kind,
      ...size === undefined ? {} : { size },
    })
  }
}

function splitOptionalFrontmatter(raw: string): { frontmatterLines?: string[]; body: string } {
  const firstLineEnd = raw.indexOf('\n')
  if (firstLineEnd < 0) return { body: raw }
  const firstLine = raw.slice(0, firstLineEnd).replace(/\r$/, '')
  if (firstLine !== '---') return { body: raw }
  const lines: string[] = []
  let lineStart = firstLineEnd + 1
  while (lineStart <= raw.length) {
    const nextNewline = raw.indexOf('\n', lineStart)
    const lineEnd = nextNewline < 0 ? raw.length : nextNewline
    const line = raw.slice(lineStart, lineEnd).replace(/\r$/, '')
    if (line === '---') {
      const bodyStart = nextNewline < 0 ? raw.length : nextNewline + 1
      return { frontmatterLines: lines, body: raw.slice(bodyStart) }
    }
    lines.push(line)
    if (nextNewline < 0) break
    lineStart = nextNewline + 1
  }
  return { body: raw }
}

function hasCursorAlwaysApplyTrue(lines: readonly string[]): boolean {
  for (const line of lines) {
    if (line.length === 0 || line[0] === ' ' || line[0] === '\t' || line.trimStart().startsWith('#')) continue
    const match = /^alwaysApply\s*:\s*(.*)$/.exec(line)
    if (match === null) continue
    const value = stripScalarValue(match[1] ?? '').toLowerCase()
    return value === 'true'
  }
  return false
}

function hasClaudePathsField(lines: readonly string[]): boolean {
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? ''
    if (line.length === 0 || line[0] === ' ' || line[0] === '\t' || line.trimStart().startsWith('#')) continue
    const match = /^paths\s*:\s*(.*)$/.exec(line)
    if (match === null) continue
    const rawValue = stripInlineComment(match[1] ?? '').trim()
    if (rawValue.length > 0) {
      const normalized = stripScalarValue(rawValue).toLowerCase()
      return normalized !== '' && normalized !== 'null' && normalized !== '~' && normalized !== '[]'
    }
    // Check for an indented YAML sequence (`- pattern`) following `paths:`.
    for (let j = i + 1; j < lines.length; j += 1) {
      const next = lines[j] ?? ''
      const trimmed = next.trim()
      if (trimmed.length === 0 || trimmed.startsWith('#')) continue
      if (next[0] !== ' ' && next[0] !== '\t') break
      if (trimmed.startsWith('-')) return true
    }
    return false
  }
  return false
}

function stripInlineComment(value: string): string {
  let quote: '"' | '\'' | undefined
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]
    if (quote !== undefined) {
      if (ch === '\\' && quote === '"') {
        i += 1
        continue
      }
      if (ch === quote) quote = undefined
      continue
    }
    if (ch === '"' || ch === '\'') {
      quote = ch
      continue
    }
    if (ch === '#' && (i === 0 || value[i - 1] === ' ' || value[i - 1] === '\t')) {
      return value.slice(0, i)
    }
  }
  return value
}

function stripScalarValue(value: string): string {
  const withoutComment = stripInlineComment(value).trim()
  if (withoutComment.length >= 2) {
    const first = withoutComment[0]
    const last = withoutComment[withoutComment.length - 1]
    if ((first === '"' && last === '"') || (first === '\'' && last === '\'')) {
      return withoutComment.slice(1, -1).trim()
    }
  }
  return withoutComment
}

function compareCodePoints(left: string, right: string): number {
  if (left < right) return -1
  if (left > right) return 1
  return 0
}
