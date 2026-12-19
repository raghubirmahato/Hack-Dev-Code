/**
 * Lineage of self-improvement attempts: every candidate with its parent, branch, commit and scores, so an accepted
 * change can be rolled back and the next attempt can build on an older version instead of only the newest.
 */

import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'

/** Pass count over a task split. */
export interface SplitScore {
  readonly passed: number
  readonly total: number
}

/** One recorded attempt. */
export interface LineageEntry {
  readonly id: string
  /** Id of the accepted entry it was built from; absent for one built from main. */
  readonly parent?: string
  /** Commit it was built from. */
  readonly baseCommit: string
  /** Review branch holding the change. */
  readonly branch: string
  /** Commit of the change, when it was kept. */
  readonly commit?: string
  /** The failure it set out to fix. */
  readonly failure: string
  readonly visible: SplitScore
  readonly heldOut: SplitScore
  readonly status: 'accepted' | 'rejected' | 'rolled-back' | 'needs-review'
  /** Why it was rejected or flagged. */
  readonly reason?: string
  /** Model overlays the candidate was scored with. */
  readonly patches: readonly string[]
  readonly at: string
}

/** Pass rate of a split, 0 when it has no tasks. */
export function rate(score: SplitScore): number {
  return score.total === 0 ? 0 : score.passed / score.total
}

/**
 * Read every recorded attempt; later lines override earlier ones with the same id (a rollback rewrites the status).
 * @param path - the lineage file.
 * @returns entries in first-seen order.
 */
export async function readLineage(path: string): Promise<LineageEntry[]> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const byId = new Map<string, LineageEntry>()
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    const entry = JSON.parse(line) as LineageEntry
    byId.set(entry.id, entry)
  }
  return [...byId.values()]
}

/**
 * Append one entry (or a newer state of an existing one).
 * @param path - the lineage file.
 * @param entry - the entry.
 */
export async function appendLineage(path: string, entry: LineageEntry): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await appendFile(path, `${JSON.stringify(entry)}\n`, 'utf8')
}

/**
 * Choose the version the next attempt builds on: usually the newest accepted one, sometimes an older accepted one, so
 * the search does not only climb from the current best.
 * @param entries - the lineage.
 * @param random - a number in [0, 1).
 * @param exploreShare - how often an older version is chosen.
 * @returns the parent, or undefined to build from main.
 */
export function pickParent(entries: readonly LineageEntry[], random: number, exploreShare = 0.2): LineageEntry | undefined {
  const accepted = entries.filter(entry => entry.status === 'accepted')
  const newest = accepted.at(-1)
  if (newest === undefined || accepted.length === 1 || random >= exploreShare) return newest
  const older = accepted.slice(0, -1)
  return older[Math.floor((random / exploreShare) * older.length)] ?? newest
}

/** The verdict on a scored candidate. */
export interface Verdict {
  readonly status: LineageEntry['status']
  readonly reason: string
}

/**
 * Decide whether a candidate is kept: it must do at least as well as its parent on both the visible and the held-out
 * split, gain on at least one, and its jump must be believable; an implausible jump is kept for a person to review.
 * @param parent - the parent's scores.
 * @param candidate - the candidate's scores.
 * @returns the verdict.
 */
export function judge(
  parent: { readonly visible: SplitScore; readonly heldOut: SplitScore },
  candidate: { readonly visible: SplitScore; readonly heldOut: SplitScore },
): Verdict {
  if (rate(candidate.heldOut) < rate(parent.heldOut)) return { status: 'rejected', reason: 'held-out score dropped' }
  if (rate(candidate.visible) < rate(parent.visible)) return { status: 'rejected', reason: 'visible score dropped' }
  if (rate(candidate.visible) === rate(parent.visible) && rate(candidate.heldOut) === rate(parent.heldOut)) {
    return { status: 'rejected', reason: 'no measurable gain' }
  }
  // A large jump from one small change is more often a gamed scorer than real progress (STOP, METR).
  if (rate(candidate.visible) - rate(parent.visible) > 0.34 || rate(candidate.heldOut) - rate(parent.heldOut) > 0.34) {
    return { status: 'needs-review', reason: 'score jump too large to trust without a person reading the change' }
  }
  return { status: 'accepted', reason: 'held both splits and gained' }
}

/** Paths the improver may not change: the scorer, the guards and the self-improvement machinery itself. */
export const PROTECTED_PATHS: readonly RegExp[] = [
  /^scripts\/eval(?:\/|\.ts$|\.spec\.ts$)/u,
  /^scripts\/improve/u,
  /^packages\/guard\//u,
  /^packages\/memory\/self-improve\//u,
  /^packages\/memory\/feedback-miner\//u,
  /^vitest\.(?:config|shared)/u,
  /^\.github\//u,
]

/**
 * The changed paths that touch protected files.
 * @param paths - POSIX paths changed by the candidate.
 * @returns the offending paths.
 */
export function protectedChanges(paths: readonly string[]): string[] {
  return paths.filter(path => PROTECTED_PATHS.some(pattern => pattern.test(path)))
}
