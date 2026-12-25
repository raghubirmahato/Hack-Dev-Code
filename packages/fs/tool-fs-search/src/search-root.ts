/**
 * Decides which directory a local `glob` or `grep` runs ripgrep in. Ripgrep matches a `--glob` that contains a `/`
 * against its working directory, never against the path argument, so such a glob finds nothing in another directory
 * and ripgrep still reports a complete search.
 * @see [How a search runs](../README.md#how-a-search-runs)
 * @module @hackdevcode/dsh-tool-fs-search/search-root
 */

import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { RipgrepRun } from './search-core.ts'

/** The glob and path of one ripgrep run. */
export interface SearchScope {
  /** Glob for `--glob`; absent when the call filters no files. */
  readonly glob?: string
  /** Path argument after `--`; absent when ripgrep searches its working directory. */
  readonly path?: string
}

/** One ripgrep run of a local call. */
export interface SearchAttempt extends SearchScope {
  /** Absolute directory to run in instead of the session directory; ripgrep prints paths relative to it. */
  readonly cwd?: string
}

/** Characters that make a glob segment more than a literal name. */
const GLOB_SYNTAX = /[*?[\]{}\\]/u

/**
 * Drop a leading `./`, which ripgrep never matches. A glob left without a `/` is anchored with one, because it would
 * otherwise match basenames at any depth. Negated globs are kept as they are.
 * @param glob - the glob a model supplied, with `/` separators.
 * @returns the glob to pass to ripgrep.
 */
export function withoutDotPrefix(glob: string): string {
  const rest = glob.replace(/^(?:\.\/+)+/u, '')
  return rest === glob || rest.length === 0 ? glob : anchored(rest)
}

/** Anchor a glob without a `/` to the directory ripgrep runs in, and one whose leading `!` is part of a name. */
function anchored(glob: string): string {
  return glob.includes('/') && !glob.startsWith('!') ? glob : `/${glob}`
}

/** Whether `path` starts at the home directory: `~` or `~/` anywhere, and `~\` on Windows, as the file tools accept. */
function startsAtHome(path: string): boolean {
  return path === '~' || path.startsWith('~/') || (process.platform === 'win32' && path.startsWith('~\\'))
}

/** Whether `path` is a directory; one that cannot be inspected is left for ripgrep to report. */
async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    // ENOENT, ENOTDIR or a denied stat: the caller keeps the arguments the model gave.
    return false
  }
}

/** The start of an absolute or home-relative glob, and its remaining segments; undefined for a relative glob. */
function absoluteStart(glob: string): { readonly base: string; readonly rest: string } | undefined {
  if (glob.startsWith('~/')) return { base: homedir(), rest: glob.slice(2) }
  const start = process.platform === 'win32' ? /^(?:[A-Za-z]:\/|\/\/[^/]+\/[^/]+\/)/u.exec(glob)?.[0] : /^\//u.exec(glob)?.[0]
  return start === undefined ? undefined : { base: start, rest: glob.slice(start.length) }
}

/**
 * Split an absolute or home-relative glob into the directory its literal leading segments name and the glob below it.
 * Undefined for a relative glob, for a directory that does not exist, and for a POSIX glob such as `/*.ts`, which
 * names no directory: ripgrep reads a leading `/` as the directory it runs in.
 */
async function splitAbsoluteGlob(glob: string): Promise<{ readonly root: string; readonly glob: string } | undefined> {
  const start = absoluteStart(glob)
  if (start === undefined) return undefined
  const segments = start.rest.split('/').filter(segment => segment.length > 0)
  const magic = segments.findIndex(segment => GLOB_SYNTAX.test(segment))
  // The last segment names files, so it stays in the glob even when it is literal.
  const literal = magic === -1 ? segments.length - 1 : magic
  if (segments.length === 0 || (start.base === '/' && literal === 0)) return undefined
  const root = resolve(start.base, ...segments.slice(0, literal))
  return await isDirectory(root) ? { root, glob: anchored(segments.slice(literal).join('/')) } : undefined
}

/**
 * Plan the ripgrep runs of one local call. A later run is made only when the runs before it found nothing.
 *
 * A glob without a `/` keeps the model's path. An absolute glob, and a glob with a `/` whose path is another
 * directory, run in that directory. A glob that repeats the path, such as `packages/x/src/*.ts` in `packages/x`, was
 * written against the session directory, so a second run matches it there.
 * @param scope - the glob, with `/` separators, and the path of the call.
 * @param workdir - the session directory.
 * @param keepIn - directory names whose contents the call's own exclusions must keep hiding: a search below one stays
 *   in the session directory, because those exclusions match only paths that contain the name.
 * @returns the runs in order; at least one.
 */
export async function planLocalSearch(
  scope: SearchScope, workdir: string, keepIn: readonly string[] = [],
): Promise<readonly [SearchAttempt, ...SearchAttempt[]]> {
  // `join` gives the native separators; ripgrep prints the path as it gets it.
  const path = scope.path !== undefined && startsAtHome(scope.path) ? join(homedir(), scope.path.slice(1)) : scope.path
  const glob = scope.glob === undefined ? undefined : withoutDotPrefix(scope.glob)
  const unchanged: SearchAttempt = { ...glob === undefined ? {} : { glob }, ...path === undefined ? {} : { path } }
  if (glob === undefined || !glob.includes('/') || glob.startsWith('!')) return [unchanged]
  const hidden = (root: string): boolean => root.split(sep).some(segment => keepIn.includes(segment.toLowerCase()))

  const split = await splitAbsoluteGlob(glob)
  if (split !== undefined) return hidden(split.root) ? [unchanged] : [{ glob: split.glob, cwd: split.root }]
  if (path === undefined) return [unchanged]
  const root = resolve(workdir, path)
  const below = relative(workdir, root)
  if ((below === '' && !isAbsolute(path)) || hidden(root) || !await isDirectory(root)) return [unchanged]
  const attempt: SearchAttempt = { glob, cwd: root }
  return below !== '' && glob.startsWith(`${below.split(sep).join('/')}/`) ? [attempt, unchanged] : [attempt]
}

/** A finished run and what the caller parsed from it. */
export interface SearchAttemptResult<T> {
  /** The attempt that produced the result. */
  readonly attempt: SearchAttempt
  readonly run: RipgrepRun
  readonly found: readonly T[]
}

/**
 * Make the planned runs until one finds something or fails.
 * @param attempts - the planned runs.
 * @param start - runs ripgrep for one attempt.
 * @param parse - parses one run's complete stdout.
 * @returns the first run that found something or did not complete cleanly, else the last run.
 */
export async function runAttempts<T>(
  attempts: readonly [SearchAttempt, ...SearchAttempt[]],
  start: (attempt: SearchAttempt) => Promise<RipgrepRun>,
  parse: (stdout: string) => readonly T[],
): Promise<SearchAttemptResult<T>> {
  const [attempt, ...later] = attempts
  const run = await start(attempt)
  const found = parse(run.stdout)
  const [next, ...rest] = later
  // A content search whose pattern leaves no file to look at ends with exit 2 and this warning alone.
  const nothingSearched = run.exitCode === 2 && run.stderr.startsWith('rg: No files were searched')
  if (next === undefined || found.length > 0 || (run.exitCode > 1 && !nothingSearched)) return { attempt, run, found }
  return runAttempts([next, ...rest], start, parse)
}

/**
 * The absolute form of a path ripgrep printed for an attempt that ran outside the session directory.
 * @param attempt - the attempt that printed the path.
 * @param printed - the path as ripgrep printed it.
 * @returns the path joined to the attempt's directory, or `printed` for a run in the session directory.
 */
export function attemptPath(attempt: SearchAttempt, printed: string): string {
  return attempt.cwd === undefined ? printed : join(attempt.cwd, printed)
}
