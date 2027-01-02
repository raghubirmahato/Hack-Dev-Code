/**
 * The model-facing `glob` tool: discover files whose paths match a glob
 * pattern, newest first. Execution spawns the packaged
 * ripgrep binary (`@vscode/ripgrep`) directly through the subprocess seam
 * with a plain argv vector — this module owns the model-facing schema,
 * argument validation, argv construction, result parsing, inline sampling,
 * and formatting; process concerns (spawn execution, tree termination,
 * environment scrubbing, output capture) stay behind `ctx.subprocess`.
 * @module @hackdevcode/dsh-tool-fs-search/glob
 */

import type { Context } from '@hackdevcode/cordis'
import { readFile } from 'node:fs/promises'
import { isAbsolute, join, sep } from 'node:path'
import { ToolArgsError, defineTool } from '@hackdevcode/dsh-tools'
import type { GenericCallView, SearchResultView, ToolResult } from '@hackdevcode/dsh-tools'
import type { SpillRef } from '@hackdevcode/dsh-spill'
import { classifySearchRun, runRipgrep, searchWorkdir, toWorkdirRelative, trySaveFormattedResult, withPartialDiagnostics } from './search-core.ts'
import { attemptPath, planLocalSearch, runAttempts, withoutDotPrefix, type SearchAttempt } from './search-root.ts'
import { globSearchMeta, searchViewFromMeta } from './presentation.ts'
import { acceptedDirectCallValue } from './direct-call.ts'
import { createExecHostSearch } from './exec-host.ts'

/**
 * Default cap on paths retained inline by one `glob` call (the `globMaxResults`
 * config), matching Claude Code's default `GlobTool` result limit.
 */
export const GLOB_MAX_RESULTS = 100

/**
 * Directory names ripgrep must never descend into for a discovery listing: VCS
 * metadata stores. Each name is excluded with TWO negated `--glob`s (see
 * {@link buildGlobCommand}): an any-depth directory glob that matches — and
 * prunes — the directory during traversal, and a contents glob that still
 * excludes the internals when the search root itself is at or inside the
 * directory (an explicit `path` of `.git` or `sub/.git`), where the prune glob
 * alone never matches.
 */
export const GLOB_VCS_EXCLUDES: readonly string[] = ['.git', '.svn', '.hg', '.bzr', '.jj', '.sl']

/**
 * Dependency and build output directories skipped by default alongside
 * `.gitignore` rules; searched when `include_ignored: true` is passed.
 */
export const GLOB_DEFAULT_EXCLUDES: readonly string[] = ['node_modules', 'dist', 'build', 'out', '.next', 'target', 'coverage']

/**
 * Extensions of personal files, which cameras, scanners and other programs often write in capitals. Source-file
 * extensions stay out: `.c` and `.C` are different languages on Linux.
 */
const CAPITALIZED_EXTENSIONS: ReadonlySet<string> = new Set([
  'jpg', 'jpeg', 'png', 'gif', 'heic', 'tif', 'tiff', 'bmp', 'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx',
  'csv', 'txt', 'mp3', 'mp4', 'mov', 'wav', 'zip',
])

/** Resolved glob-tool caps — plugin config after defaulting (see `Config` in index.ts). */
export interface GlobToolCaps {
  /** Whether over-cap pages are sampled across top-level entries instead of taking the modification-time head. */
  sampleOverCapGlobResults: boolean
  /** Max paths retained inline; later paths go to the formatted spill file. */
  maxResults: number
  /** Max bytes of serialized `presentationMeta`; trailing paths drop past it. */
  maxMetaBytes: number
  /** Cap on the complete raw `rg` stdout the tool will parse. */
  rawOutputMaxBytes: number
  /** Terminate-escalation grace period (ms) for the search process. */
  graceMs: number
  /** Cap on the retained stderr diagnostic tail. */
  stderrMaxBytes: number
  /** Cooperative tool-call budget (ms) attached as `ToolDefinition.timeoutMs`. */
  timeoutMs: number
}

/** Validated `glob` arguments. */
export interface GlobInput {
  pattern: string
  path?: string
  /** Include `.gitignore`-d files and default dependency/build directories (`GLOB_DEFAULT_EXCLUDES`). */
  includeIgnored?: boolean
}

/** The canonical `glob` value a direct call produced, read back for over-cap staging. */
interface GlobValue {
  root: string
  paths: string[]
  /** Diagnostics of a partial search; absent when every path was searched. */
  incomplete?: string
}

/**
 * Validate value constraints the schema DSL can't express: a non-blank
 * `pattern`, and a non-blank `path` when given. Normalizes Windows backslash
 * separators in `pattern` to `/`. Throws `ToolArgsError` (`INVALID_ARGS`)
 * otherwise.
 *
 * @param args - the schema-validated `glob` arguments.
 * @returns the accepted input with normalized pattern separators.
 */
export function parseGlobArgs(args: { pattern: string; path?: string; include_ignored?: boolean }): GlobInput {
  if (args.pattern.trim().length === 0) throw new ToolArgsError(['pattern must be a non-empty string'])
  if (args.path !== undefined && args.path.trim().length === 0) throw new ToolArgsError(['path must be a non-empty string when given'])
  return {
    pattern: args.pattern.replaceAll('\\', '/'),
    ...args.path !== undefined ? { path: args.path } : {},
    ...args.include_ignored === true ? { includeIgnored: true } : {},
  }
}

/**
 * The same pattern with its personal-file extensions in capitals, such as `*.JPG` for `*.jpg`; undefined for a
 * negated pattern and one that ends in no such extension.
 */
function capitalizedExtensionGlob(pattern: string): string | undefined {
  const match = /^(.*\.)(?:(\w+)|\{([^{}/]+)\})$/su.exec(pattern)
  if (match === null || pattern.startsWith('!')) return undefined
  const [, stem = '', single, group = ''] = match
  const extensions = (single === undefined ? group.split(',') : [single]).filter(extension => CAPITALIZED_EXTENSIONS.has(extension))
  if (extensions.length === 0) return undefined
  const capitals = extensions.join(',').toUpperCase()
  return `${stem}${extensions.length === 1 ? capitals : `{${capitals}}`}`
}

/** The non-empty lines of a ripgrep listing. */
function splitLines(stdout: string): string[] {
  return stdout.split('\n').filter(line => line.length > 0)
}

/**
 * Build the fixed `rg --files` argv for one `glob` call. Every
 * model-controlled value ({@link GlobInput.pattern}, {@link GlobInput.path})
 * is a plain argv element — no shell layer exists, so no quoting applies; the
 * search root rides behind `--` so a leading-dash path can never be parsed as
 * a flag. Backslashes in `pattern` normalize to `/`. `--sortr=modified`
 * lists the newest file first and `--hidden` keeps non-ignored hidden files
 * visible. A pattern that ends in a personal-file extension such as `.jpg` or
 * `.pdf` gets a second glob with the extension in capitals; ripgrep's
 * case-insensitive globs would also change the excluded directory names.
 * By default `.gitignore` is respected and both {@link GLOB_VCS_EXCLUDES} and
 * {@link GLOB_DEFAULT_EXCLUDES} are excluded; setting `includeIgnored: true`
 * passes `--no-ignore` and excludes only {@link GLOB_VCS_EXCLUDES}. Simple
 * directory prefixes prune unrelated subtrees through directory-name globs
 * without changing the search root, path separators, or symlink handling. The
 * last matching glob wins. A fixed 8 KiB budget bounds added argv bytes; larger
 * additions retain the original traversal, since even linear growth can exceed
 * command-line limits.
 *
 * @param input - the validated arguments.
 * @returns the complete ripgrep argument vector (excluding the binary itself).
 */
export function buildGlobCommand(input: GlobInput): string[] {
  const pattern = input.pattern.replaceAll('\\', '/')
  const includeIgnored = input.includeIgnored === true
  const excludes = includeIgnored ? GLOB_VCS_EXCLUDES : [...GLOB_VCS_EXCLUDES, ...GLOB_DEFAULT_EXCLUDES]
  const capitals = capitalizedExtensionGlob(pattern)
  const directories = pattern.split('/').slice(0, -1)
  const pruning: string[] = []
  if (input.path === undefined && directories.length > 0
    && directories.every(part => /^[\w .-]+$/.test(part) && part !== '.' && part !== '..' && !excludes.includes(part))) {
    // Trailing slashes admit directories only, never files with the same names.
    const directoryGlob = `--glob={${[...new Set(directories)].join(',')}}/`
    if (directoryGlob.length + '--glob=!**'.length + 2 <= 8 * 1024) {
      pruning.push('--glob=!**', directoryGlob)
    }
  }
  const parts = [
    '--files',
    ...pruning,
    // `/*.pdf` names files directly in the working directory, so the folders below it need no visit.
    ...input.path === undefined && /^\/[^/]+$/u.test(pattern) && !pattern.includes('**') ? ['--max-depth=1'] : [],
    `--glob=${pattern}`,
    // Before the exclusions, so that they still win.
    ...capitals === undefined ? [] : [`--glob=${capitals}`],
    '--sortr=modified',
    ...includeIgnored ? ['--no-ignore'] : [],
    '--hidden',
    // Two negated globs per excluded directory name: the bare form prunes the
    // directory during traversal; the /** form still excludes the contents when
    // the search root is AT or INSIDE the directory (where the bare form,
    // matched against root-prefixed paths, never fires).
    ...excludes.flatMap(name => [
      `--glob=!**/${name}`,
      `--glob=!**/${name}/**`,
    ]),
  ]
  if (input.path !== undefined) parts.push('--', input.path)
  return parts
}

/**
 * Build the argv that lists every file the ignore rules keep below the same search root. A positive glob makes ripgrep
 * list files that an ignore rule names, and the local filter cannot read an execution host's ignore files, so a search
 * there is compared with this listing.
 * @param input - the validated arguments.
 * @returns the complete ripgrep argument vector (excluding the binary itself).
 */
export function buildKeptFilesCommand(input: GlobInput): string[] {
  return [
    '--files', '--hidden',
    ...[...GLOB_VCS_EXCLUDES, ...GLOB_DEFAULT_EXCLUDES].flatMap(name => [`--glob=!**/${name}`, `--glob=!**/${name}/**`]),
    ...input.path !== undefined ? ['--', input.path] : [],
  ]
}

/**
 * The inline page of a capped `glob` result, plus how much of the complete
 * result's top level it reaches.
 */
export interface GlobSample {
  /** Paths to show inline: grouped by top-level entry, modification-time ordered within each group. */
  items: string[]
  /** Distinct top-level entries the shown paths reach. */
  shown: number
  /** Distinct top-level entries across the complete result. */
  total: number
}

/** Remove the displayed search-root prefix before choosing a top-level group. */
function relativeToSearchRoot(path: string, root: string): string {
  if (root === '.') return path.startsWith(`.${sep}`) ? path.slice(2) : path
  let rootEnd = root.length
  while (rootEnd > 0 && root[rootEnd - 1] === sep) rootEnd -= 1
  const trimmedRoot = root.slice(0, rootEnd)
  if (trimmedRoot.length === 0) return stripLeadingSeparators(path)
  if (path === trimmedRoot) return ''
  if (path.startsWith(`${trimmedRoot}${sep}`)) {
    return path.slice(trimmedRoot.length + 1)
  }
  return path
}

/** Strip only separators recognized by the execution platform. */
function stripLeadingSeparators(path: string): string {
  let start = 0
  while (path[start] === sep) start += 1
  return path.slice(start)
}

/**
 * The leading path segment of one display path — the top-level entry, relative
 * to the search root, that the path sits under. A path with no separator is its
 * own top-level entry. Leading separators are stripped first so an absolute path
 * (one outside the workdir, which {@link toWorkdirRelative} leaves untouched)
 * groups by its first real name instead of collapsing every such path into one
 * empty group.
 */
function topLevelSegment(path: string): string {
  const trimmed = stripLeadingSeparators(path)
  const cut = trimmed.indexOf(sep)
  return cut === -1 ? trimmed : trimmed.slice(0, cut)
}

/**
 * Choose the inline page of an over-cap result by round-robin across the
 * complete result's top-level entries, instead of taking its head.
 *
 * Every top-level entry receives a slot before any receives a second; exhausted
 * groups drop out. Group order and order within each group follow `paths`, so a
 * flat result reproduces the modification-time head.
 *
 * @param paths - the complete result, in ripgrep's modification-time order.
 * @param maxItems - how many paths the page may hold; the caller has already established it is smaller than `paths`.
 * @param root - the search root in the same display-path space as `paths`.
 * @returns the page grouped by top-level entry, with the shown/total top-level spread.
 */
export function sampleAcrossTopLevel(paths: readonly string[], maxItems: number, root = '.'): GlobSample {
  type ActiveGroup = { key: string; items: string[]; index: number; current: string }
  const groups = new Map<string, string[]>()
  let active: ActiveGroup[] = []
  for (const path of paths) {
    const key = topLevelSegment(relativeToSearchRoot(path, root))
    const group = groups.get(key)
    if (group === undefined) {
      const items = [path]
      groups.set(key, items)
      active.push({ key, items, index: 0, current: path })
    } else {
      group.push(path)
    }
  }
  const taken = new Map<string, string[]>()
  let count = 0
  while (active.length > 0 && count < maxItems) {
    const nextActive: ActiveGroup[] = []
    for (const { key, items, index, current } of active) {
      if (count >= maxItems) break
      count += 1
      const bucket = taken.get(key)
      if (bucket === undefined) taken.set(key, [current])
      else bucket.push(current)
      const nextIndex = index + 1
      const nextPath = items[nextIndex]
      if (nextPath !== undefined) nextActive.push({ key, items, index: nextIndex, current: nextPath })
    }
    active = nextActive
  }
  return { items: [...taken.values()].flat(), shown: taken.size, total: groups.size }
}

/**
 * Format a capped sampled page and its complete-result recovery path. A flat
 * result keeps the plain footer because its sample is the modification-time head.
 *
 * @param sample - the inline page and its top-level spread.
 * @param seen - how many paths the complete result holds; always more than the page.
 * @param spillRef - the saved complete-result reference, or `undefined` when unsaved.
 * @returns the model-facing text.
 */
export function formatGlobOutput(sample: GlobSample, seen: number, spillRef: SpillRef | undefined): string {
  const basis = sample.total === seen
    ? '.'
    : `, sampled across ${sample.shown} of the ${sample.total} top-level entries this pattern matched instead of taken in modification-time order.`
      + (sample.shown < sample.total ? ' Narrow path to inspect a specific subtree.' : '')
  return formatGlobPage(sample.items, seen, spillRef, basis)
}

/** Format one bounded page and the recovery path for its complete sorted result. */
function formatGlobPage(items: readonly string[], seen: number, spillRef: SpillRef | undefined, basis: string): string {
  const body = items.join('\n')
  const recovery = spillRef !== undefined
    ? `Full sorted result stored at: ${spillRef.locator}. ${spillRef.retrievalHint}`
    : 'The complete result could not be saved; narrow pattern or path to see more.'
  // A page that is not sampled is the head of a newest-first list.
  const which = basis === '.' ? 'the newest ' : ''
  return `${body}\n\n(Showing ${which}${items.length} of ${seen} paths${basis} ${recovery})`
}

/** Bound and format one canonical path list for the Native surface relative to its search root. */
function renderGlobPaths(paths: string[], caps: GlobToolCaps, root: string, spillRef?: SpillRef): string {
  if (paths.length === 0) return 'No files found'
  // A result that fits is shown whole, untouched: modification-time order is the
  // tool's contract, and over a complete result it is what answers age questions.
  if (paths.length <= caps.maxResults) return paths.join('\n')
  if (!caps.sampleOverCapGlobResults) {
    return formatGlobPage(paths.slice(0, caps.maxResults), paths.length, spillRef, '.')
  }
  return formatGlobOutput(sampleAcrossTopLevel(paths, caps.maxResults, root), paths.length, spillRef)
}

/**
 * The inline page of paths a completed `glob` card shows, computed the SAME way
 * {@link renderGlobPaths} computes its model-facing page so the card and the text
 * agree on which paths survived the cap. A result within the cap is shown whole;
 * an over-cap result is either the modification-time head or the top-level sample,
 * matching the deployment's `sampleOverCapGlobResults`.
 *
 * @param paths - the complete discovered path list, in modification-time order.
 * @param caps - the resolved glob caps (the inline cap and the sampling switch).
 * @param root - the search root in the same display-path space as `paths`.
 * @returns the inline page and whether the complete result was capped.
 */
function globCardPage(paths: string[], caps: GlobToolCaps, root: string): { items: string[]; truncated: boolean } {
  if (paths.length <= caps.maxResults) return { items: paths, truncated: false }
  if (!caps.sampleOverCapGlobResults) return { items: paths.slice(0, caps.maxResults), truncated: true }
  return { items: sampleAcrossTopLevel(paths, caps.maxResults, root).items, truncated: true }
}

/**
 * Pending-call presentation: a search card titled by the pattern (and root).
 *
 * @param args - the raw tool arguments; `pattern` and `path` feed the title.
 * @returns the generic card view (`kind: 'search'`) shown while the call runs.
 */
export function presentGlobCall(args: { pattern: string; path?: string }): GenericCallView {
  const where = args.path !== undefined ? ` in ${args.path}` : ''
  return { card: 'generic', title: `Glob ${args.pattern}${where}`, kind: 'search', rawInput: args.pattern }
}

/**
 * Completed-call presentation: the search card projected from the result's
 * `presentationMeta` (the discovered path list, with the truncation signal). A UI
 * without a search card falls back to the raw `tool/result` content, so the view
 * carries no result text of its own. Malformed or absent metadata (an obsolete or
 * hand-edited replayed log) falls back to the generic card.
 *
 * @param _args - the raw tool arguments; unused, the view derives from the result.
 * @param result - the final model-facing tool result carrying the projected metadata.
 * @returns the search card view, or `undefined` for the generic fallback.
 */
export function presentGlobResult(_args: { pattern: string; path?: string }, result: ToolResult): SearchResultView | undefined {
  if (result.isError) return undefined
  const view = searchViewFromMeta(result.meta)
  if (view === undefined || view.shape !== 'paths') return undefined
  return view
}

/** One compiled line from a `.gitignore`, `.ignore`, or `.rgignore` file. */
interface IgnoreRule {
  readonly negated: boolean
  readonly pattern: RegExp
}

const IGNORE_FILES: readonly string[] = ['.gitignore', '.ignore', '.rgignore']

/** Convert a single gitignore glob segment into a RegExp body (POSIX `/` paths). */
function ignoreGlobToRegexBody(glob: string): string {
  let out = ''
  for (let i = 0; i < glob.length; i += 1) {
    const ch = glob[i] ?? ''
    if (ch === '\\' && i + 1 < glob.length) {
      out += (glob[i + 1] ?? '').replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
      i += 1
    } else if (ch === '*' && glob[i + 1] === '*') {
      if (glob[i + 2] === '/') {
        out += '(?:.*/)?'
        i += 2
      } else {
        out += '.*'
        i += 1
      }
    } else if (ch === '*') {
      out += '[^/]*'
    } else if (ch === '?') {
      out += '[^/]'
    } else if (ch === '[') {
      const close = glob.indexOf(']', i + 1)
      if (close < 0) {
        out += '\\['
      } else {
        const body = glob.slice(i + 1, close)
        out += `[${body.startsWith('!') ? `^${body.slice(1)}` : body}]`
        i = close
      }
    } else {
      out += ch.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
    }
  }
  return out
}

/** Compile one ignore-file line into a matcher, or `undefined` for blanks and comments. */
function compileIgnoreRule(rawLine: string): IgnoreRule | undefined {
  let line = rawLine.replace(/\r$/u, '').replace(/(?<!\\) +$/u, '')
  if (line.length === 0 || line.startsWith('#')) return undefined
  const negated = line.startsWith('!')
  if (negated) line = line.slice(1)
  if (line.startsWith('\\#') || line.startsWith('\\!')) line = line.slice(1)
  if (line.length === 0) return undefined
  const dirOnly = line.endsWith('/')
  if (dirOnly) line = line.replace(/\/+$/u, '')
  if (line.length === 0) return undefined
  const anchored = line.startsWith('/') || line.includes('/')
  if (line.startsWith('/')) line = line.slice(1)
  const body = ignoreGlobToRegexBody(line)
  const prefix = anchored ? '^' : '(?:^|/)'
  const suffix = dirOnly ? '/' : '(?:/|$)'
  return { negated, pattern: new RegExp(`${prefix}${body}${suffix}`, 'u') }
}

/**
 * Filter matched paths against workspace `.gitignore`/`.ignore`/`.rgignore` rules.
 * Ripgrep's positive `--glob` flag overrides file-level ignore patterns (even without
 * `--no-ignore`), so this post-filter enforces file-level gitignore rules while
 * letting ripgrep prune ignored directories during traversal.
 */
async function filterGitignoredPaths(paths: readonly string[], workdir: string): Promise<string[]> {
  const dirCache = new Map<string, readonly IgnoreRule[]>()
  const loadDirRules = async (relDir: string): Promise<readonly IgnoreRule[]> => {
    const cached = dirCache.get(relDir)
    if (cached !== undefined) return cached
    const absDir = relDir === '' ? workdir : join(workdir, relDir)
    const rules: IgnoreRule[] = []
    for (const filename of IGNORE_FILES) {
      let content: string
      try {
        content = await readFile(join(absDir, filename), 'utf8')
      } catch {
        // Ignore files are optional and virtual workdirs may not exist on disk in unit tests.
        continue
      }
      for (const line of content.split('\n')) {
        const compiled = compileIgnoreRule(line)
        if (compiled !== undefined) rules.push(compiled)
      }
    }
    dirCache.set(relDir, rules)
    return rules
  }

  const kept: string[] = []
  for (const displayPath of paths) {
    if (isAbsolute(displayPath)) {
      kept.push(displayPath)
      continue
    }
    const posixPath = displayPath.replaceAll('\\', '/').replace(/^\.\//u, '')
    const segments = posixPath.split('/')
    let ignored = false
    for (let depth = 0; depth < segments.length; depth += 1) {
      const relDir = segments.slice(0, depth).join('/')
      const target = segments.slice(depth).join('/')
      const rules = await loadDirRules(relDir)
      for (const rule of rules) {
        if (rule.pattern.test(target)) ignored = !rule.negated
      }
    }
    if (!ignored) kept.push(displayPath)
  }
  return kept
}

/**
 * Register the `glob` tool and its system-prompt guidance with the same lifetime.
 *
 * @param ctx - the plugin context; registrations are effects scoped to it, and
 *   execution uses its `subprocess` service.
 * @param caps - the deployment's resolved glob caps (plugin config after defaulting).
 */
export function applyGlobTool(ctx: Context, caps: GlobToolCaps): void {
  const searchExecHost = createExecHostSearch(ctx)
  const overCapDescription = caps.sampleOverCapGlobResults ? 'is sampled across top-level entries' : 'keeps the newest paths'
  const tool = defineTool({
    name: 'glob',
    guidance: {
      order: 'TOOL_GLOB',
      text: 'Use the glob tool — not shell find — to discover files by path pattern.',
      retirement: 'The glob tool is no longer available. Its guidance no longer applies.',
    },
    description: 'Find files, not directories, whose paths match a glob pattern. Respects .gitignore and skips VCS '
      + 'metadata, node_modules, and common build output directories (dist, build, out, .next, target, coverage) by '
      + 'default, while still listing non-ignored hidden files; pass include_ignored: true to include ignored and '
      + `skipped directories. Returns up to ${caps.maxResults} paths in modification-time order, newest first; a larger result `
      + `${overCapDescription} and reports where the complete list was saved.`,
    parameters: {
      pattern: {
        type: 'string',
        required: true,
        description: 'Glob pattern to match file paths against (e.g. "**/*.ts", "src/**/*.test.js"); Windows backslashes are normalized to "/". '
          + 'A pattern with no "/" matches the basename at any depth, so "*" and "*.ts" both search the whole tree; include a separator to anchor the depth below path. '
          + 'An absolute pattern or one that starts with "~/" searches that folder.',
      },
      path: { type: 'string', description: 'Directory to search in, "~" for the home folder. Defaults to the session workspace; a relative path resolves against it.' },
      include_ignored: {
        type: 'boolean',
        description: 'Include gitignored files and normally skipped dependency/build directories (node_modules, dist, build, out, .next, target, coverage). VCS metadata directories stay excluded. Defaults to false.',
      },
    },
    timeoutMs: caps.timeoutMs,
    host: 'bound',
    // Path listing records no file observation; over-cap spilling runs in model-ordered post-execute.
    isConcurrencySafe: () => true,
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          root: { type: 'string', required: true },
          paths: { type: 'array', required: true, items: { type: 'string' } },
          incomplete: {
            type: 'string',
            description: "Ripgrep's diagnostics for what it could not search, present only when part of the search "
              + 'failed; the paths are everything ripgrep found in the paths it could search. Empty when ripgrep '
              + 'printed no diagnostics.',
          },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: withPartialDiagnostics(renderGlobPaths(value.paths, caps, value.root), value.incomplete),
      }],
      presentationMeta: (_args, value) => {
        const page = globCardPage(value.paths, caps, value.root)
        return globSearchMeta({ items: page.items, truncated: page.truncated, seen: value.paths.length }, caps.maxMetaBytes)
      },
    },
    async execute(args, exec) {
      const input = parseGlobArgs(args)
      const { host } = exec
      const workdir = host === undefined ? await searchWorkdir(ctx, exec, 'glob') : undefined
      // Home and absolute folders are inspected on this machine, so an exec host gets the model's own path.
      const target = input.path !== undefined ? { path: input.path } : {}
      const attempts = workdir === undefined
        ? [{ ...target, glob: withoutDotPrefix(input.pattern) }] as const
        : await planLocalSearch({ ...target, glob: input.pattern }, workdir, GLOB_VCS_EXCLUDES)
      const start = ({ glob = input.pattern, path, cwd }: SearchAttempt) => {
        const argv = buildGlobCommand({
          pattern: glob, ...path !== undefined ? { path } : {}, ...input.includeIgnored === true ? { includeIgnored: true } : {},
        })
        return host === undefined
          ? runRipgrep(ctx, exec, 'glob', argv, caps.rawOutputMaxBytes, caps.graceMs, caps.stderrMaxBytes,
            workdir === undefined ? undefined : { workdir, ...cwd !== undefined ? { cwd } : {} })
          : searchExecHost(exec, host, 'glob', argv, caps.rawOutputMaxBytes)
      }
      const { attempt, run, found: matched } = await runAttempts(attempts, start, splitLines)
      let found = matched
      if (host !== undefined && input.includeIgnored !== true && matched.length > 0) {
        const kept = await searchExecHost(exec, host, 'glob', buildKeptFilesCommand(input), caps.rawOutputMaxBytes)
        const names = new Set(splitLines(kept.stdout))
        found = matched.filter(line => names.has(line))
      }
      const searched = attempt.cwd ?? attempt.path
      const root = searched === undefined ? '.' : toWorkdirRelative(searched, run.workdir)
      const all = found.map(line => toWorkdirRelative(attemptPath(attempt, line), run.workdir))
      const outcome = classifySearchRun('glob', run, all.length)
      if (outcome.error !== undefined) throw outcome.error
      const paths = exec.host !== undefined || input.includeIgnored === true || all.length === 0
        ? all
        : await filterGitignoredPaths(all, run.workdir)
      return { root, paths, ...outcome.incomplete !== undefined ? { incomplete: outcome.incomplete } : {} }
    },
    presentCall: presentGlobCall,
    presentResult: presentGlobResult,
  })
  ctx.tools.register(tool)

  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    const value = acceptedDirectCallValue(tool, exec, result, decision) as GlobValue | undefined
    if (value === undefined) return decision
    const paths = value.paths
    if (paths.length <= caps.maxResults) return decision
    const spillRef = await trySaveFormattedResult(ctx, exec, 'glob-results.txt', paths.join('\n'))
    return {
      kind: 'accept',
      content: [{
        type: 'text',
        text: withPartialDiagnostics(renderGlobPaths(paths, caps, value.root, spillRef), value.incomplete),
      }],
      ...decision.additionalContexts !== undefined ? { additionalContexts: decision.additionalContexts } : {},
    }
  })
}
