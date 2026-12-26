/**
 * Pure scored matching for `desktop_element` name queries: exact (case-insensitive, accelerator-stripped)
 * beats close (punctuation-stripped exact) beats prefix beats whole-word contains beats substring contains
 * beats fuzzy (small Damerau-Levenshtein edit distance), with a role match bonus that breaks ties within a tier
 * without inverting tiers.
 * @module @hackdevcode/dsh-computer-use-cua-driver-native/match
 */

/** One parsed numbered control line from `findElements` or `readText`. */
export interface ControlCandidate {
  /** One-based element number `[n]` from the window read or find. */
  readonly index: number
  /** Control type name (e.g. `Button`, `Edit`, `MenuItem`). */
  readonly role: string
  /** Visible control name from the quoted label, or empty when unnamed. */
  readonly name: string
  /** Optional control value (`= "..."`). */
  readonly value?: string
  /** Display line without leading `=` / `~` match markers. */
  readonly rawLine: string
}

/** Match quality tier in strict descending order. */
export type MatchKind = 'exact' | 'close' | 'prefix' | 'word' | 'contains' | 'fuzzy'

/** One scored control candidate. */
export interface ScoredControlMatch {
  readonly candidate: ControlCandidate
  readonly score: number
  readonly kind: MatchKind
  /** Human-readable match quality label (e.g. `close match`, `prefix match`). */
  readonly label: string
}

/** Selection outcome: a unique winner, a tie that must refuse, or no match. */
export type ControlSelection =
  | { readonly status: 'none' }
  | { readonly status: 'tied'; readonly score: number; readonly tied: readonly ScoredControlMatch[] }
  | { readonly status: 'matched'; readonly match: ScoredControlMatch; readonly runnerUp?: ScoredControlMatch }

/** Role bonus chosen below the minimum gap (10) between tiers so role breaks ties without inverting tiers. */
const ROLE_BONUS = 5

/** Roles that only show something. Their name loses a tie against a control's, which is what a person would press. */
const PASSIVE_ROLES: ReadonlySet<string> = new Set(['text', 'image', 'label', 'icon', 'pane', 'panel', 'group', 'grouping', 'statusbar'])

/** What a control loses that is not on screen, such as the item of a closed menu beside the toolbar button that is. */
const HIDDEN_PENALTY = 2

/** What a passive role loses; below the role bonus and the gap between tiers. */
const PASSIVE_PENALTY = 1

/** A control's line gives its centre while it is on screen. */
const ON_SCREEN = /@\(-?\d+,-?\d+\)/u

const TIER_LABELS: Readonly<Record<MatchKind, string>> = {
  exact: 'exact match',
  close: 'close match',
  prefix: 'prefix match',
  word: 'word match',
  contains: 'partial match',
  fuzzy: 'fuzzy match',
}

/**
 * Strip Windows/GTK/Qt accelerator ampersands (`&Save` -> `Save`, `S&ave` -> `Save`) while preserving
 * escaped `&&` and literal `&` followed by whitespace (`Save & Close`).
 * @param text - raw control label or query.
 * @returns text with single accelerator ampersands removed.
 */
export function stripAccelerators(text: string): string {
  return text.replace(/&&/gu, '\u0000').replace(/&(?=[^\s&])/gu, '').replace(/\u0000/gu, '&')
}

/** What a window read shows in a text for a line break; a run of three or more is one of it with `x` and their number. */
export const LINE_BREAK = '\u21B5'

/**
 * Text with every run of white space, and of the {@link LINE_BREAK} signs that a read puts for line breaks, as one
 * space, so that a text as shown compares equal to the text itself.
 * @param text - a text, or what a read shows of one.
 * @returns the text on one line; nothing but the sign, as an Enter key is labelled, stays as it is.
 */
export function oneLine(text: string): string {
  return text.replace(/(?:\s|\u21B5(?:x\d*)?)+/gu, ' ').trim() || text.trim()
}

/** Normalize accelerator ampersands, whitespace runs, and case while preserving punctuation. */
function cleanLabel(text: string): string {
  return oneLine(stripAccelerators(text)).toLowerCase()
}

/** Normalize text for punctuation-insensitive matching (`Save As…` -> `save as`, `Sign-in` -> `sign in`). */
function plainLabel(text: string): string {
  return cleanLabel(text).replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim()
}

/** The numbers of a label, in order: a different number is a different thing, however alike the names look. */
function numbersOf(text: string): string {
  return (text.match(/\p{Nd}+/gu) ?? []).join(' ')
}

/**
 * Whether a label holds the query without cutting through a number: "Part 40" is not in "Part 400".
 * @param label - the text to look in.
 * @param query - the text to look for, in the same case.
 * @returns whether it is there; an empty query never is.
 */
export function holdsWhole(label: string, query: string): boolean {
  const digit = /\p{Nd}/u
  for (let at = label.indexOf(query); query !== '' && at >= 0; at = label.indexOf(query, at + 1)) {
    const cutsStart = digit.test(query[0] ?? '') && digit.test(label[at - 1] ?? '')
    const cutsEnd = digit.test(query.at(-1) ?? '') && digit.test(label[at + query.length] ?? '')
    if (!cutsStart && !cutsEnd) return true
  }
  return false
}

/**
 * Optimal String Alignment (restricted Damerau-Levenshtein) edit distance: counts insertions, deletions,
 * substitutions, and adjacent transpositions (`Svae` <-> `Save` = 1).
 * @param a - first normalized string.
 * @param b - second normalized string.
 * @returns minimum edit distance.
 */
export function editDistance(a: string, b: string): number {
  const m = a.length
  const n = b.length
  if (m === 0) return n
  if (n === 0) return m
  const stride = n + 1
  const dp = new Int32Array((m + 1) * stride)
  for (let i = 0; i <= m; i++) dp[i * stride] = i
  for (let j = 0; j <= n; j++) dp[j] = j
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      let best = Math.min(
        (dp[(i - 1) * stride + j] ?? 0) + 1,
        (dp[i * stride + (j - 1)] ?? 0) + 1,
        (dp[(i - 1) * stride + (j - 1)] ?? 0) + cost,
      )
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, (dp[(i - 2) * stride + (j - 2)] ?? 0) + 1)
      }
      dp[i * stride + j] = best
    }
  }
  return dp[m * stride + n] ?? Math.max(m, n)
}

/** Maximum edit distance accepted for fuzzy matching so short labels never match unrelated words. */
function maxFuzzyDistance(queryLength: number, targetLength: number): number {
  const shortest = Math.min(queryLength, targetLength)
  if (shortest < 3) return 0
  const longest = Math.max(queryLength, targetLength)
  if (longest <= 4) return 1
  if (longest <= 8) return Math.min(2, shortest - 1)
  return Math.min(3, Math.floor(longest / 3), shortest - 1)
}

/**
 * Parse numbered control lines produced by `findElements` or `readText` (`=[3] Button "Save" @(700,560)`).
 * Lines without a `[n]` control entry (such as truncation notices) are skipped.
 * @param lines - raw lines from `findElements` or `readText`.
 * @returns parsed candidates in original order.
 */
export function parseControlLines(lines: readonly string[]): ControlCandidate[] {
  const candidates: ControlCandidate[] = []
  for (const line of lines) {
    const trimmed = line.trim()
    const match = /^[=~]?\[(\d+)\]\s+(\S+)(?:\s+"([^"]*)")?(?:\s+id=\S+)?(?:\s+=\s+"([^"]*)")?/u.exec(trimmed)
    if (match?.[1] === undefined || match[2] === undefined) continue
    const index = Number(match[1])
    if (!Number.isFinite(index) || index < 1) continue
    candidates.push({
      index,
      role: match[2],
      name: match[3] ?? '',
      ...(match[4] === undefined ? {} : { value: match[4] }),
      rawLine: trimmed.replace(/^[=~]/u, ''),
    })
  }
  return candidates
}

/** Score one candidate against a name query and optional role, or return `undefined` when it does not match. */
function scoreCandidate(
  candidate: ControlCandidate,
  cleanQuery: string,
  plainQuery: string,
  wantedRole: string,
  positioned: boolean,
): ScoredControlMatch | undefined {
  const cleanName = cleanLabel(candidate.name)
  const plainName = plainLabel(candidate.name)
  let base: number | undefined
  let kind: MatchKind | undefined

  if (cleanName.length > 0 && cleanName === cleanQuery) {
    base = 100
    kind = 'exact'
  } else if (plainQuery.length > 0 && plainName.length > 0 && plainName === plainQuery) {
    base = 90
    kind = 'close'
  } else if (
    (cleanName.startsWith(cleanQuery) && (cleanQuery === '' || holdsWhole(cleanName, cleanQuery)))
    || (plainName.startsWith(plainQuery) && holdsWhole(plainName, plainQuery))
  ) {
    base = 80
    kind = 'prefix'
  } else if (plainQuery.length > 0 && ` ${plainName} `.includes(` ${plainQuery} `)) {
    base = 65
    kind = 'word'
  } else if (
    holdsWhole(cleanName, cleanQuery) || holdsWhole(plainName, plainQuery)
  ) {
    base = 50
    kind = 'contains'
  } else if (candidate.value !== undefined) {
    const cleanValue = cleanLabel(candidate.value)
    const plainValue = plainLabel(candidate.value)
    if (holdsWhole(cleanValue, cleanQuery) || holdsWhole(plainValue, plainQuery)) {
      // The cell that says exactly this, not the row around it that also holds the words.
      base = cleanValue === cleanQuery ? 46 : 42
      kind = 'contains'
    }
  }

  if (base === undefined && plainQuery.length >= 3 && plainName.length >= 3 && numbersOf(plainQuery) === numbersOf(plainName)) {
    const distance = editDistance(plainQuery, plainName)
    const limit = maxFuzzyDistance(plainQuery.length, plainName.length)
    if (distance > 0 && distance <= limit) {
      base = Math.max(20, 36 - (distance - 1) * 8)
      kind = 'fuzzy'
    }
  }

  if (base === undefined || kind === undefined) return undefined
  const role = candidate.role.toLowerCase()
  let roleBonus = PASSIVE_ROLES.has(role) ? -PASSIVE_PENALTY : 0
  if (wantedRole.length > 0 && role === wantedRole) roleBonus = ROLE_BONUS
  if (positioned && !ON_SCREEN.test(candidate.rawLine)) roleBonus -= HIDDEN_PENALTY
  return {
    candidate,
    score: base + roleBonus,
    kind,
    label: TIER_LABELS[kind],
  }
}

/**
 * Score and rank control candidates against a visible-name query and optional role.
 * @param candidates - controls to score.
 * @param name - visible name query.
 * @param role - optional control type that adds a tie-breaking bonus when matched.
 * @returns matching controls sorted by descending score (preserving original order for ties).
 */
export function rankControlMatches(
  candidates: readonly ControlCandidate[],
  name: string,
  role?: string,
): ScoredControlMatch[] {
  const cleanQuery = cleanLabel(name)
  if (cleanQuery.length === 0) return []
  const plainQuery = plainLabel(name)
  const wantedRole = (role ?? '').trim().toLowerCase()
  const matches: ScoredControlMatch[] = []
  // An app that gives no positions at all says nothing about what is on screen.
  const positioned = candidates.some(candidate => ON_SCREEN.test(candidate.rawLine))
  for (const candidate of candidates) {
    const scored = scoreCandidate(candidate, cleanQuery, plainQuery, wantedRole, positioned)
    if (scored !== undefined) matches.push(scored)
  }
  return matches.toSorted((a, b) => b.score - a.score)
}

/**
 * Choose a single control from ranked matches, or report a tie when the top two share the highest score.
 * @param ranked - matches already sorted by descending score (from {@link rankControlMatches}).
 * @returns selection result.
 */
export function selectControlMatch(ranked: readonly ScoredControlMatch[]): ControlSelection {
  const top = ranked[0]
  if (top === undefined) return { status: 'none' }
  const second = ranked[1]
  if (second !== undefined && second.score === top.score) {
    const tied = ranked.filter(entry => entry.score === top.score)
    const inside = closeInside(tied)
    if (inside !== undefined) return { status: 'matched', match: inside, runnerUp: tied.find(entry => entry !== inside) ?? second }
    return { status: 'tied', score: top.score, tied }
  }
  return { status: 'matched', match: top, ...(second === undefined ? {} : { runnerUp: second }) }
}

/** Of the Close button in a window's title bar and one in the window itself, the latter: it is what a dialog offers. */
function closeInside(tied: readonly ScoredControlMatch[]): ScoredControlMatch | undefined {
  const isClose = ({ candidate }: ScoredControlMatch): boolean => candidate.role === 'Button' && candidate.name.toLowerCase() === 'close'
  if (tied.length !== 2 || !tied.every(isClose)) return undefined
  const place = (line: string): number[] => /@\((-?\d+),(-?\d+)\)/u.exec(line)?.slice(1).map(Number) ?? []
  const [corner, other] = tied.map(entry => ({ entry, at: place(entry.candidate.rawLine) }))
    .toSorted((a, b) => (a.at[1] ?? 0) - (b.at[1] ?? 0))
  const [cornerX, cornerY] = corner?.at ?? [], [x, y] = other?.at ?? []
  // The one in the title bar is above everything and at the right end.
  if (cornerX === undefined || cornerY === undefined || x === undefined || y === undefined) return undefined
  return cornerX > x && y - cornerY >= 40 ? other?.entry : undefined
}

/** Short label for one candidate inside a match note. */
function candidateLabel(candidate: ControlCandidate): string {
  if (candidate.name.length > 0) return candidate.name
  if (candidate.value !== undefined && candidate.value.length > 0) return candidate.value
  return candidate.role
}

/**
 * Format a concise model-facing note for a non-exact match naming its label, `[n]` index, match quality, score,
 * and runner-up when one exists (e.g. `matched 'Save As…' [12] (close match, score 90); next best 'Save' [11]`).
 * @param match - winning non-exact match.
 * @param runnerUp - optional second-best match.
 * @returns formatted explanation string.
 */
export function formatMatchNote(match: ScoredControlMatch, runnerUp?: ScoredControlMatch): string {
  const picked = `matched '${candidateLabel(match.candidate)}' [${String(match.candidate.index)}] `
    + `(${match.label}, score ${String(match.score)})`
  if (runnerUp === undefined) return picked
  return `${picked}; next best '${candidateLabel(runnerUp.candidate)}' [${String(runnerUp.candidate.index)}]`
}
