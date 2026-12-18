/**
 * Read-only importer mapping Cursor (`.cursor/rules/**\/*.mdc`) and Claude
 * (`.claude/rules/**\/*.md`) project rules into `ctx.skills` candidates and definitions.
 *
 * @module @hackdevcode/dsh-skill-filesystem/rules
 */

import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import type { Context } from '@hackdevcode/cordis'
import { parse as parseYaml } from 'yaml'
import type { FileSystem, FsDirEntry, FsTarget } from '@hackdevcode/dsh-fs'
import {
  isSkillName,
  SkillError,
  type SkillActivation,
  type SkillCandidate,
  type SkillDefinition,
  type SkillSource,
} from '@hackdevcode/dsh-skill'

/** Precedence rank for Cursor `.cursor/rules/**\/*.mdc` rule skills. */
export const PROJECT_CURSOR_RULES_RANK = 230
/** Precedence rank for Claude `.claude/rules/**\/*.md` rule skills. */
export const PROJECT_CLAUDE_RULES_RANK = 240

/** Supported external project rule formats. */
export type RuleKind = 'cursor' | 'claude'

/** Locator stored on rule skill candidates so `get()` re-reads the rule file on demand. */
export interface RuleLocator {
  readonly kind: 'rule'
  readonly ruleKind: RuleKind
  readonly path: string
  readonly directory: string
  readonly projectRelativePath: string
  readonly ruleRelativePath: string
}

interface RuleFileEntry {
  readonly path: string
  readonly ruleRelativePath: string
  readonly projectRelativePath: string
}

interface ParsedRule {
  readonly name: string
  readonly description: string
  readonly modelInvocable: boolean
  readonly activation?: SkillActivation
  readonly path: string
  readonly content: string
}

/**
 * Type guard distinguishing a rule candidate locator from a standard skill locator.
 * @param locator - opaque provider locator.
 * @returns whether `locator` describes an imported Cursor or Claude rule.
 */
export function isRuleLocator(locator: unknown): locator is RuleLocator {
  return typeof locator === 'object' && locator !== null
    && (locator as { kind?: unknown }).kind === 'rule'
}

/**
 * Split a comma-separated glob string without splitting commas inside `{...}` brace groups.
 * @param value - raw glob string from rule frontmatter.
 * @returns trimmed non-empty glob patterns.
 */
export function splitGlobsOutsideBraces(value: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]
    if (ch === '\\') {
      i += 1
      continue
    }
    if (ch === '{') {
      depth += 1
    } else if (ch === '}' && depth > 0) {
      depth -= 1
    } else if (ch === ',' && depth === 0) {
      const piece = value.slice(start, i).trim()
      if (piece.length > 0) parts.push(piece)
      start = i + 1
    }
  }
  const tail = value.slice(start).trim()
  if (tail.length > 0) parts.push(tail)
  return parts
}

/**
 * Derive the kebab-case skill name for a rule file relative to its rules directory.
 * @param ruleKind - `cursor` or `claude`.
 * @param ruleRelativePath - POSIX- or platform-separated path below the rules directory.
 * @returns candidate skill name prefixed with `cursor-rule-` or `claude-rule-`.
 */
export function ruleSkillName(ruleKind: RuleKind, ruleRelativePath: string): string {
  const ext = ruleExtension(ruleKind)
  const prefix = ruleKind === 'cursor' ? 'cursor-rule-' : 'claude-rule-'
  const withoutExt = ruleRelativePath.endsWith(ext)
    ? ruleRelativePath.slice(0, -ext.length)
    : ruleRelativePath
  const slug = withoutExt
    .replaceAll('\\', '/')
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return `${prefix}${slug}`
}

/**
 * File extension recognized for a rule kind.
 * @param ruleKind - `cursor` or `claude`.
 * @returns `.mdc` for Cursor rules or `.md` for Claude rules.
 */
export function ruleExtension(ruleKind: RuleKind): '.mdc' | '.md' {
  return ruleKind === 'cursor' ? '.mdc' : '.md'
}

/**
 * Skill source label for a rule kind.
 * @param ruleKind - `cursor` or `claude`.
 * @returns `project-cursor-rules` or `project-claude-rules`.
 */
export function ruleSource(ruleKind: RuleKind): SkillSource {
  return ruleKind === 'cursor' ? 'project-cursor-rules' : 'project-claude-rules'
}

/**
 * Precedence rank for a rule kind.
 * @param ruleKind - `cursor` or `claude`.
 * @returns numeric discovery rank after project skill roots.
 */
export function ruleRank(ruleKind: RuleKind): number {
  return ruleKind === 'cursor' ? PROJECT_CURSOR_RULES_RANK : PROJECT_CLAUDE_RULES_RANK
}

/**
 * Discover Cursor or Claude project rules under a rules directory and map each valid rule to a skill candidate.
 * @param options - project root, rules directory, rule kind, provider name, Cordis context, and optional abort signal.
 * @returns sorted skill candidates for all valid rule files in the subtree.
 */
export async function discoverRuleCandidates(options: {
  projectRoot: string
  rulesRoot: string
  ruleKind: RuleKind
  provider: string
  ctx: Context
  signal?: AbortSignal | undefined
}): Promise<SkillCandidate[]> {
  const { projectRoot, rulesRoot, ruleKind, provider, ctx, signal } = options
  const files = await collectRuleFiles(projectRoot, rulesRoot, ruleKind, ctx, signal)
  const candidates: SkillCandidate[] = []
  const source = ruleSource(ruleKind)
  const rank = ruleRank(ruleKind)
  for (const file of files) {
    signal?.throwIfAborted()
    const parsed = await parseRuleFile(file, ruleKind, ctx, signal)
    if (parsed === undefined) continue
    const locator: RuleLocator = {
      kind: 'rule',
      ruleKind,
      path: file.path,
      directory: dirname(file.path),
      projectRelativePath: file.projectRelativePath,
      ruleRelativePath: file.ruleRelativePath,
    }
    candidates.push({
      name: parsed.name,
      description: parsed.description,
      invocation: { modelInvocable: parsed.modelInvocable, userInvocable: true },
      ...parsed.activation !== undefined ? { activation: parsed.activation } : {},
      provider,
      source,
      rank,
      locator,
      resourceBase: { kind: 'directory', path: locator.directory },
      path: parsed.path,
    })
  }
  return candidates
}

/**
 * Re-read and parse a rule candidate into its full skill definition on demand.
 * @param locator - rule locator produced during discovery.
 * @param candidate - winning candidate metadata.
 * @param ctx - Cordis context for optional `ctx.fs` reads and logging.
 * @param signal - cancellation signal.
 * @returns full skill definition, or `undefined` if the file disappeared or became invalid.
 */
export async function loadRuleDefinition(
  locator: RuleLocator,
  candidate: SkillCandidate,
  ctx: Context,
  signal?: AbortSignal,
): Promise<SkillDefinition | undefined> {
  const parsed = await parseRuleFile(
    {
      path: locator.path,
      projectRelativePath: locator.projectRelativePath,
      ruleRelativePath: locator.ruleRelativePath,
    },
    locator.ruleKind,
    ctx,
    signal,
  )
  if (parsed === undefined) return undefined
  return {
    name: parsed.name,
    description: parsed.description,
    invocation: { modelInvocable: parsed.modelInvocable, userInvocable: true },
    ...parsed.activation !== undefined ? { activation: parsed.activation } : {},
    source: candidate.source,
    provider: candidate.provider,
    resourceBase: { kind: 'directory', path: locator.directory },
    path: parsed.path,
    content: parsed.content,
  }
}

async function collectRuleFiles(
  projectRoot: string,
  rulesRoot: string,
  ruleKind: RuleKind,
  ctx: Context,
  signal?: AbortSignal,
): Promise<RuleFileEntry[]> {
  const ext = ruleExtension(ruleKind)
  const fs = ctx.get('fs')
  const entries: RuleFileEntry[] = []
  const visitedDirs = new Set<string>()

  const walk = async (dir: string): Promise<void> => {
    signal?.throwIfAborted()
    const list = fs !== undefined
      ? await listDirFromFs(dir, fs)
      : await listDirFromNode(dir, visitedDirs, ctx)
    if (list === undefined) return
    list.sort((a, b) => compareCodePoints(a.name, b.name))
    for (const entry of list) {
      signal?.throwIfAborted()
      if (entry.type === 'directory') {
        await walk(entry.path)
        continue
      }
      if (entry.type !== 'file' || !entry.name.endsWith(ext)) continue
      const ruleRelativePath = toPosixRelative(rulesRoot, entry.path)
      const projectRelativePath = toPosixRelative(projectRoot, entry.path)
      entries.push({ path: entry.path, ruleRelativePath, projectRelativePath })
    }
  }

  await walk(rulesRoot)
  entries.sort((a, b) => compareCodePoints(a.ruleRelativePath, b.ruleRelativePath))
  return entries
}

async function listDirFromFs(
  dir: string,
  fs: FileSystem,
): Promise<Array<{ name: string; type: FsDirEntry['type']; path: string }> | undefined> {
  try {
    const target = await fs.resolve(dir)
    const entries = await fs.listDir(target)
    return entries.map(entry => ({ name: entry.name, type: entry.type, path: entry.target.displayPath }))
  } catch (error) {
    if (isAbsentError(error)) return undefined
    throw error
  }
}

async function listDirFromNode(
  dir: string,
  visitedDirs: Set<string>,
  ctx: Context,
): Promise<Array<{ name: string; type: 'directory' | 'file' | 'other'; path: string }> | undefined> {
  let canonicalDir: string
  try {
    canonicalDir = await realpath(dir)
  } catch (error) {
    if (isAbsentError(error)) return undefined
    throw error
  }
  if (visitedDirs.has(canonicalDir)) return undefined
  visitedDirs.add(canonicalDir)
  let rawEntries
  try {
    rawEntries = await readdir(dir, { withFileTypes: true, encoding: 'utf8' })
  } catch (error) {
    if (isAbsentError(error)) return undefined
    throw error
  }
  const result: Array<{ name: string; type: 'directory' | 'file' | 'other'; path: string }> = []
  for (const entry of rawEntries) {
    const entryPath = join(dir, entry.name)
    let type: 'directory' | 'file' | 'other' = 'other'
    if (entry.isDirectory()) {
      type = 'directory'
    } else if (entry.isFile()) {
      type = 'file'
    } else if (entry.isSymbolicLink()) {
      try {
        const info = await stat(entryPath)
        if (info.isDirectory()) type = 'directory'
        else if (info.isFile()) type = 'file'
        else type = 'other'
      } catch (error) {
        ctx.logger.warn(`rule entry ${entryPath} ignored: failed to follow symbolic link: ${String(error)}`)
        continue
      }
    }
    result.push({ name: entry.name, type, path: entryPath })
  }
  return result
}

async function parseRuleFile(
  file: RuleFileEntry,
  ruleKind: RuleKind,
  ctx: Context,
  signal?: AbortSignal,
): Promise<ParsedRule | undefined> {
  const name = ruleSkillName(ruleKind, file.ruleRelativePath)
  if (!isSkillName(name)) {
    ctx.logger.warn(`rule file ${file.path} ignored: derived skill name "${name}" is invalid`)
    return undefined
  }
  const raw = await readRuleText(ctx, file.path, signal)
  signal?.throwIfAborted()
  if (raw === undefined) return undefined

  let data: Record<string, unknown> = {}
  let body = raw.content
  try {
    const frontmatter = parseOptionalFrontmatter(raw.content)
    if (frontmatter !== undefined) {
      data = frontmatter.data
      body = frontmatter.body
    }
  } catch (error) {
    ctx.logger.warn(`rule file ${file.path} ignored: invalid YAML frontmatter: ${String(error)}`)
    return undefined
  }

  let parsedDescription: string | undefined
  try {
    parsedDescription = parseOptionalDescription(data)
  } catch (error) {
    ctx.logger.warn(`rule file ${file.path} ignored: invalid description frontmatter: ${String(error)}`)
    return undefined
  }

  let globs: string[] | undefined
  try {
    globs = ruleKind === 'cursor'
      ? parseCursorFrontmatterGlobs(data)
      : parseClaudeFrontmatterPaths(data)
  } catch (error) {
    ctx.logger.warn(`rule file ${file.path} ignored: invalid rule frontmatter: ${String(error)}`)
    return undefined
  }

  const hasDescription = parsedDescription !== undefined
  const activation = globs !== undefined && globs.length > 0 ? { globs } : undefined
  return {
    name,
    description: parsedDescription ?? `Project rule from ${file.projectRelativePath}`,
    modelInvocable: hasDescription || activation !== undefined,
    ...activation !== undefined ? { activation } : {},
    path: raw.path,
    content: body.trim(),
  }
}

function parseOptionalFrontmatter(raw: string): { data: Record<string, unknown>; body: string } | undefined {
  const firstLineEnd = raw.indexOf('\n')
  if (firstLineEnd < 0) return undefined
  const firstLine = raw.slice(0, firstLineEnd).replace(/\r$/, '')
  if (firstLine !== '---') return undefined
  const start = firstLineEnd + 1
  const closing = findClosingFrontmatter(raw, start)
  if (closing === undefined) return undefined
  const yaml = raw.slice(start, closing.start)
  const parsed: unknown = parseYaml(yaml)
  if (parsed === null || parsed === undefined) {
    return { data: {}, body: raw.slice(closing.bodyStart) }
  }
  if (typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new SkillError('YAML frontmatter must be a mapping', 'SKILL_INVALID_DEFINITION')
  }
  return { data: parsed as Record<string, unknown>, body: raw.slice(closing.bodyStart) }
}

function findClosingFrontmatter(raw: string, start: number): { start: number; bodyStart: number } | undefined {
  let lineStart = start
  while (lineStart <= raw.length) {
    const nextNewline = raw.indexOf('\n', lineStart)
    const lineEnd = nextNewline < 0 ? raw.length : nextNewline
    const line = raw.slice(lineStart, lineEnd).replace(/\r$/, '')
    if (line === '---') {
      return { start: lineStart, bodyStart: nextNewline < 0 ? raw.length : nextNewline + 1 }
    }
    if (nextNewline < 0) return undefined
    lineStart = nextNewline + 1
  }
  return undefined
}

function parseOptionalDescription(data: Record<string, unknown>): string | undefined {
  if (!Object.hasOwn(data, 'description')) return undefined
  const value = data.description
  if (value === null || value === undefined) return undefined
  if (typeof value !== 'string') {
    throw new SkillError('frontmatter field "description" must be a string', 'SKILL_INVALID_DEFINITION')
  }
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function parseCursorFrontmatterGlobs(data: Record<string, unknown>): string[] | undefined {
  if (Object.hasOwn(data, 'alwaysApply')) {
    const rawAlways = data.alwaysApply
    if (rawAlways !== null && rawAlways !== undefined && typeof rawAlways !== 'boolean') {
      throw new SkillError('frontmatter field "alwaysApply" must be a boolean', 'SKILL_INVALID_DEFINITION')
    }
  }
  return parseRuleGlobField(data, 'globs')
}

function parseClaudeFrontmatterPaths(data: Record<string, unknown>): string[] | undefined {
  return parseRuleGlobField(data, 'paths')
}

function parseRuleGlobField(data: Record<string, unknown>, key: 'globs' | 'paths'): string[] | undefined {
  if (!Object.hasOwn(data, key)) return undefined
  const value = data[key]
  if (value === null || value === undefined) return undefined
  if (typeof value === 'string') {
    const split = splitGlobsOutsideBraces(value)
    return split.length > 0 ? split : undefined
  }
  if (Array.isArray(value)) {
    const globs: string[] = []
    for (const item of value) {
      if (typeof item !== 'string') {
        throw new SkillError(`frontmatter field "${key}" must contain only strings`, 'SKILL_INVALID_DEFINITION')
      }
      const trimmed = item.trim()
      if (trimmed.length > 0) globs.push(trimmed)
    }
    return globs.length > 0 ? globs : undefined
  }
  throw new SkillError(`frontmatter field "${key}" must be a string or a list of strings`, 'SKILL_INVALID_DEFINITION')
}

async function readRuleText(
  ctx: Context,
  path: string,
  signal?: AbortSignal,
): Promise<{ path: string; content: string } | undefined> {
  signal?.throwIfAborted()
  const fs = ctx.get('fs')
  if (fs !== undefined) {
    return await readRuleTextFromFs(ctx, fs, path, signal)
  }
  try {
    const resolvedPath = await realpath(path)
    return { path: resolvedPath, content: await readFile(resolvedPath, { encoding: 'utf8', signal }) }
  } catch (error) {
    signal?.throwIfAborted()
    if (isAbsentError(error)) return undefined
    throw new SkillError(`failed to read rule file ${path}: ${String(error)}`, 'SKILL_READ_FAILED', { cause: error })
  }
}

async function readRuleTextFromFs(
  ctx: Context,
  fs: FileSystem,
  path: string,
  signal?: AbortSignal,
): Promise<{ path: string; content: string } | undefined> {
  let target: FsTarget
  try {
    target = await fs.resolve(path)
  } catch (error) {
    if (isAbsentError(error)) return undefined
    throw error
  }
  signal?.throwIfAborted()
  let info
  try {
    info = await fs.stat(target, signal)
  } catch (error) {
    signal?.throwIfAborted()
    if (isAbsentError(error)) return undefined
    throw error
  }
  if (info === undefined || info.type !== 'file') return undefined
  try {
    return { path: fs.processPath(target), content: await fs.readText(target, signal) }
  } catch (error) {
    signal?.throwIfAborted()
    if (isAbsentError(error)) return undefined
    if (!hasErrorCode(error, 'FS_NOT_TEXT')) throw error
    ctx.logger.warn(`rule file ${path} ignored: not a text file`)
    return undefined
  }
}

function toPosixRelative(base: string, target: string): string {
  return relative(base, target).split(sep).join('/')
}

function compareCodePoints(left: string, right: string): number {
  if (left < right) return -1
  if (left > right) return 1
  return 0
}

function isAbsentError(error: unknown): boolean {
  return hasErrorCode(error, 'ENOENT')
    || hasErrorCode(error, 'ENOTDIR')
    || hasErrorCode(error, 'FS_NOT_FOUND')
    || hasErrorCode(error, 'FS_NOT_DIRECTORY')
}

function hasErrorCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code
}
