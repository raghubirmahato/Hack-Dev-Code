/**
 * Workspace-relative glob matching for skill activation patterns, on `picomatch`: `*`, `?`, `**`, classes and
 * braces, dotfiles included. A pattern without a slash (such as `*.ts`) matches the file's basename anywhere, as
 * Cursor rules do, and a `!`-prefixed pattern excludes a path the others admit.
 *
 * @module @hackdevcode/dsh-tool-skill/glob
 */

import picomatch from 'picomatch'

/**
 * Test whether a workspace-relative POSIX path matches a skill's glob list.
 * Positive patterns admit the path; `!`-prefixed patterns exclude it.
 * @param relativePath - POSIX-normalized path relative to the workspace root.
 * @param globs - glob patterns from `skill.activation.globs`.
 * @returns whether the path activates the skill.
 */
export function matchesSkillGlobs(relativePath: string, globs: readonly string[]): boolean {
  const positive: string[] = []
  const negative: string[] = []
  for (const raw of globs) {
    const pattern = raw.trim().replace(/^(?:\.\/|\/)+/u, '')
    if (pattern.startsWith('!') && pattern.length > 1) negative.push(pattern.slice(1).replace(/^(?:\.\/|\/)+/u, ''))
    else if (pattern !== '' && pattern !== '!') positive.push(pattern)
  }
  if (positive.length === 0 || !matcher(positive)(relativePath)) return false
  return negative.length === 0 || !matcher(negative)(relativePath)
}

/** A matcher in which slash-free patterns match the basename and every pattern matches dotfiles. */
function matcher(patterns: readonly string[]): (path: string) => boolean {
  const withSlash = patterns.filter(pattern => pattern.includes('/'))
  const basenameOnly = patterns.filter(pattern => !pattern.includes('/'))
  const full = withSlash.length === 0 ? undefined : picomatch([...withSlash], { dot: true })
  const base = basenameOnly.length === 0 ? undefined : picomatch([...basenameOnly], { dot: true, basename: true })
  return path => full?.(path) === true || base?.(path) === true
}
