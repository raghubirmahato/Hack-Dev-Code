/** What a text says at the place a refused hunk most likely meant, so that a retry needs no second read. */
import type { HunkApplyFailure } from './types.ts'

/** Most lines shown for one refused hunk. */
const MAX_LINES = 12

/** Longest shown part of a line, in UTF-16 units. */
const MAX_WIDTH = 160

/** Share of words two lines must have in common to be taken for the same line, changed. */
const SAME_LINE = 0.5

/** Text beyond this size is not searched; a refusal must stay cheap. */
const MAX_TEXT = 4_000_000

function words(line: string): Set<string> {
  return new Set(line.match(/[\p{L}\p{N}_]+/gu))
}

/** Dice coefficient of the words of two lines. */
function likeness(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  if (left.size === 0 || right.size === 0) return 0
  let shared = 0
  for (const word of left) if (right.has(word)) shared++
  return 2 * shared / (left.size + right.size)
}

/** Lines such as `}` or an empty one are everywhere and say little about the place. */
function weight(line: string): number {
  return /[\p{L}\p{N}]/u.test(line) ? 1 : 0.1
}

/** Where most of the expected lines stand at their distance from each other, or undefined when no telling line does. */
function byEqualLines(lines: readonly string[], pattern: readonly string[]): number | undefined {
  const offsets = new Map<string, number[]>()
  for (const [offset, line] of pattern.entries()) {
    const known = offsets.get(line)
    if (known === undefined) offsets.set(line, [offset])
    else known.push(offset)
  }
  const scores = new Map<number, number>()
  for (const [index, line] of lines.entries()) {
    for (const offset of offsets.get(line) ?? []) scores.set(index - offset, (scores.get(index - offset) ?? 0) + weight(line))
  }
  let best: number | undefined
  let bestScore = 0.99
  for (const [start, score] of scores) {
    if (score > bestScore) [best, bestScore] = [start, score]
  }
  return best
}

/** Where the expected line with the most words has its closest relative. */
function bySimilarLine(lines: readonly string[], pattern: readonly string[]): number | undefined {
  const [offset, wanted] = pattern.map((line, index) => [index, words(line)] as const)
    .reduce((longest, entry) => entry[1].size > longest[1].size ? entry : longest)
  let best: number | undefined
  let bestScore = SAME_LINE
  for (const [index, line] of lines.entries()) {
    const score = likeness(wanted, words(line))
    if (score > bestScore) [best, bestScore] = [index - offset, score]
  }
  return best
}

/**
 * Show the lines a refused hunk most likely meant, as they really are.
 * @param before - the text the hunk was applied to.
 * @param failure - the refusal from applyHunks.
 * @returns numbered lines under a heading, or undefined when nothing in the text resembles the hunk.
 */
export function nearestLines(before: string, failure: HunkApplyFailure): string | undefined {
  if (before.length > MAX_TEXT || failure.pattern.length === 0) return undefined
  const lines = before.split('\n')
  if (lines.at(-1) === '') lines.pop()
  const trimmed = lines.map(line => line.trim())
  const pattern = failure.pattern.map(line => line.trim())
  const found = byEqualLines(trimmed, pattern) ?? bySimilarLine(trimmed, pattern)
  if (found === undefined) return undefined
  const start = Math.max(0, found)
  const end = Math.min(lines.length, Math.max(start + 1, found + pattern.length))
  const moved = pattern.every((line, offset) => trimmed[found + offset] === line)
  const heading = moved
    ? `These lines are at line ${start + 1}, before the place already reached; put the hunks in file order`
    : `The file has at line ${start + 1}`
  // Start shortly before the first difference, which is what the retry needs to see.
  const differs = moved ? 0 : pattern.findIndex((line, offset) => trimmed[found + offset] !== line)
  const from = end - start <= MAX_LINES ? start : Math.min(end - MAX_LINES, Math.max(start, found + differs - 2))
  const shown = lines.slice(from, Math.min(end, from + MAX_LINES)).map((line, index) => {
    const text = line.length > MAX_WIDTH ? `${line.slice(0, MAX_WIDTH)}\u2026` : line
    return `${from + index + 1}: ${text}`
  })
  return `${heading}:\n${shown.join('\n')}`
}
