/** Detect user word replacements on dictated text to propose confirmed personal vocabulary additions. */

const COMMON_STOP_WORDS = new Set([
  'the', 'and', 'for', 'that', 'with', 'this', 'from', 'have', 'been', 'will', 'would', 'could', 'should',
  'what', 'when', 'where', 'which', 'about', 'into', 'your', 'they', 'them', 'then', 'than', 'there', 'their',
  'just', 'also', 'very', 'some', 'more', 'most', 'only', 'over', 'such', 'here', 'make', 'made', 'like',
  'please', 'thanks', 'thank', 'hello', 'okay', 'sure', 'good', 'need', 'want', 'open', 'close',
])

const WORD_PATTERN = /[\p{L}\p{N}][\p{L}\p{M}\p{N}_'-]*/gu
/** Upper bound for one exact LCS matrix; larger regions align through anchors instead. */
const MAX_LCS_CELLS = 1_000_000
/** Total exact LCS cells one comparison may spend across all aligned regions. */
const MAX_TOTAL_LCS_CELLS = 2_000_000
/** Total words one comparison may scan while looking for unique-token anchors. */
const MAX_ANCHOR_SCAN_WORDS = 2_000_000
/** Largest edit distance the bounded Myers fallback searches before giving up. */
const MAX_MYERS_EDIT_DISTANCE = 512
/** Total Myers diagonal probes and snake comparisons one comparison may spend. */
const MAX_MYERS_STEPS = 2_000_000
/** Total alignment regions one comparison may process. */
const MAX_ALIGN_REGIONS = 100_000

interface Anchor {
  readonly bi: number
  readonly aj: number
}

interface AlignmentRegion {
  readonly bStart: number
  readonly bEnd: number
  readonly aStart: number
  readonly aEnd: number
}

interface AlignmentBudget {
  lcsCells: number
  anchorScanWords: number
  myersSteps: number
  regions: number
}

/**
 * Extract normalized word tokens from text while preserving case and Unicode letters.
 * @param text - dictated or user-edited draft text.
 * @returns ordered token array.
 */
export function extractWords(text: string): string[] {
  return [...text.matchAll(WORD_PATTERN)].map(match => match[0])
}

/** Whether a candidate word is worth offering for the personal vocabulary list. */
function isVocabularyCandidate(original: string, replacement: string, isSentenceStart: boolean): boolean {
  if (replacement.length < 3 || replacement.length > 64) return false
  if (original === replacement) return false
  if (/^\d+$/.test(replacement)) return false
  const lowerOrig = original.toLowerCase()
  const lowerRepl = replacement.toLowerCase()
  if (COMMON_STOP_WORDS.has(lowerRepl)) return false
  if (lowerOrig === lowerRepl) {
    // Only suggest pure-case changes when the user added deliberate proper-noun/camelCase casing beyond sentence start.
    const hasInteriorUpper = /[A-Z]/.test(replacement.slice(1))
    const isCapitalizedMidSentence = !isSentenceStart && /^[A-Z]/.test(replacement) && !/^[A-Z]/.test(original)
    return hasInteriorUpper || isCapitalizedMidSentence
  }
  return true
}

/** Exact LCS alignment for a region whose matrix fits the interaction budget. */
function exactLcsAnchors(
  beforeLower: readonly string[],
  afterLower: readonly string[],
  region: AlignmentRegion,
): Anchor[] {
  const rows = region.bEnd - region.bStart
  const cols = region.aEnd - region.aStart
  const dp: number[][] = Array.from({ length: rows + 1 }, () => new Array<number>(cols + 1).fill(0))
  for (let i = rows - 1; i >= 0; i--) {
    const row = dp[i]
    const nextRow = dp[i + 1]
    const bWord = beforeLower[region.bStart + i]
    if (row === undefined || nextRow === undefined || bWord === undefined) continue
    for (let j = cols - 1; j >= 0; j--) {
      const aWord = afterLower[region.aStart + j]
      if (aWord !== undefined && bWord === aWord) {
        row[j] = (nextRow[j + 1] ?? 0) + 1
      } else {
        row[j] = Math.max(nextRow[j] ?? 0, row[j + 1] ?? 0)
      }
    }
  }
  const anchors: Anchor[] = []
  let i = 0
  let j = 0
  while (i < rows && j < cols) {
    const bWord = beforeLower[region.bStart + i]
    const aWord = afterLower[region.aStart + j]
    if (bWord !== undefined && aWord !== undefined && bWord === aWord) {
      anchors.push({ bi: region.bStart + i, aj: region.aStart + j })
      i += 1
      j += 1
    } else if ((dp[i + 1]?.[j] ?? 0) >= (dp[i]?.[j + 1] ?? 0)) {
      i += 1
    } else {
      j += 1
    }
  }
  return anchors
}

/** Longest increasing run of after-indexes, returning the corresponding monotonic anchors. */
function longestIncreasingAnchors(pairBs: readonly number[], pairAs: readonly number[]): Anchor[] {
  const tailPairIndexes: number[] = []
  const tailValues: number[] = []
  const previous = new Array<number>(pairAs.length).fill(-1)
  for (let index = 0; index < pairAs.length; index += 1) {
    const value = pairAs[index]
    if (value === undefined) continue
    let low = 0
    let high = tailValues.length
    while (low < high) {
      const middle = (low + high) >>> 1
      if ((tailValues[middle] ?? 0) < value) low = middle + 1
      else high = middle
    }
    previous[index] = low > 0 ? (tailPairIndexes[low - 1] ?? -1) : -1
    tailValues[low] = value
    tailPairIndexes[low] = index
  }
  const anchors: Anchor[] = []
  let current = tailPairIndexes[tailPairIndexes.length - 1] ?? -1
  while (current >= 0) {
    const bi = pairBs[current]
    const aj = pairAs[current]
    if (bi !== undefined && aj !== undefined) anchors.push({ bi, aj })
    current = previous[current] ?? -1
  }
  anchors.reverse()
  return anchors
}

/**
 * Patience-style anchors: keep only tokens that occur exactly once on both sides, then take their longest
 * order-preserving run. Repeated words cannot pin a wrong location, and wholly unrelated pastes share few or
 * no such tokens, so this avoids inventing replacements from coincidental common-word matches.
 */
function uniqueTokenAnchors(
  beforeLower: readonly string[],
  afterLower: readonly string[],
  region: AlignmentRegion,
): Anchor[] {
  const uniqueAfter = new Map<string, number>()
  for (let index = region.aStart; index < region.aEnd; index += 1) {
    const word = afterLower[index]
    if (word === undefined) continue
    const seen = uniqueAfter.get(word)
    if (seen === undefined) uniqueAfter.set(word, index)
    else if (seen >= 0) uniqueAfter.set(word, -1)
  }
  const uniqueBefore = new Map<string, number>()
  for (let index = region.bStart; index < region.bEnd; index += 1) {
    const word = beforeLower[index]
    if (word === undefined) continue
    const seen = uniqueBefore.get(word)
    if (seen === undefined) uniqueBefore.set(word, index)
    else if (seen >= 0) uniqueBefore.set(word, -1)
  }
  const pairBs: number[] = []
  const pairAs: number[] = []
  for (let index = region.bStart; index < region.bEnd; index += 1) {
    const word = beforeLower[index]
    if (word === undefined || uniqueBefore.get(word) !== index) continue
    const afterIndex = uniqueAfter.get(word)
    if (afterIndex === undefined || afterIndex < 0) continue
    pairBs.push(index)
    pairAs.push(afterIndex)
  }
  return longestIncreasingAnchors(pairBs, pairAs)
}

/** Reconstruct matched token pairs from the trace recorded by bounded Myers. */
function reconstructMyersAnchors(
  trace: readonly Int32Array[],
  distance: number,
  offset: number,
  region: AlignmentRegion,
): Anchor[] {
  const reversed: Anchor[] = []
  let x = region.bEnd - region.bStart
  let y = region.aEnd - region.aStart
  for (let step = distance; step > 0; step -= 1) {
    const previous = trace[step - 1]
    if (previous === undefined) break
    const diagonal = x - y
    let previousDiagonal: number
    if (diagonal === -step
      || (diagonal !== step && (previous[offset + diagonal - 1] ?? 0) < (previous[offset + diagonal + 1] ?? 0))) {
      previousDiagonal = diagonal + 1
    } else {
      previousDiagonal = diagonal - 1
    }
    const previousX = previous[offset + previousDiagonal] ?? 0
    const previousY = previousX - previousDiagonal
    const snakeStartX = previousDiagonal === diagonal + 1 ? previousX : previousX + 1
    const snakeStartY = snakeStartX - diagonal
    while (x > snakeStartX && y > snakeStartY) {
      x -= 1
      y -= 1
      reversed.push({ bi: region.bStart + x, aj: region.aStart + y })
    }
    x = previousX
    y = previousY
  }
  // The distance-0 snake starts at the origin and follows the main diagonal.
  while (x > 0 && y > 0) {
    x -= 1
    y -= 1
    reversed.push({ bi: region.bStart + x, aj: region.aStart + y })
  }
  reversed.reverse()
  return reversed
}

/**
 * Bounded Myers diff fallback for large regions without unique-token anchors (for example repetitive
 * boilerplate). It explores shortest edit scripts up to MAX_MYERS_EDIT_DISTANCE and aborts when the shared
 * step budget runs out, returning undefined instead of guessing an alignment.
 */
function boundedMyersAnchors(
  beforeLower: readonly string[],
  afterLower: readonly string[],
  region: AlignmentRegion,
  budget: AlignmentBudget,
): Anchor[] | undefined {
  const bLength = region.bEnd - region.bStart
  const aLength = region.aEnd - region.aStart
  if (bLength === 0 || aLength === 0) return []
  const maxDistance = Math.min(MAX_MYERS_EDIT_DISTANCE, bLength + aLength)
  const offset = maxDistance
  const v = new Int32Array(2 * maxDistance + 1)
  const trace: Int32Array[] = []
  let steps = 0
  const charge = (): boolean => {
    steps += 1
    return budget.myersSteps + steps > MAX_MYERS_STEPS
  }
  for (let distance = 0; distance <= maxDistance; distance += 1) {
    for (let diagonal = -distance; diagonal <= distance; diagonal += 2) {
      if (charge()) {
        budget.myersSteps += steps
        return undefined
      }
      let x: number
      if (diagonal === -distance
        || (diagonal !== distance && (v[offset + diagonal - 1] ?? 0) < (v[offset + diagonal + 1] ?? 0))) {
        x = v[offset + diagonal + 1] ?? 0
      } else {
        x = (v[offset + diagonal - 1] ?? 0) + 1
      }
      let y = x - diagonal
      while (x < bLength && y < aLength
        && beforeLower[region.bStart + x] === afterLower[region.aStart + y]) {
        x += 1
        y += 1
        if (charge()) {
          budget.myersSteps += steps
          return undefined
        }
      }
      v[offset + diagonal] = x
      if (x >= bLength && y >= aLength) {
        budget.myersSteps += steps
        return reconstructMyersAnchors(trace, distance, offset, region)
      }
    }
    trace.push(v.slice())
  }
  budget.myersSteps += steps
  return undefined
}

/**
 * Align the changed middle without an unbounded O(rows * cols) matrix:
 * 1. Regions that fit the exact LCS budget use the original dynamic program, preserving existing results.
 * 2. Larger regions pin tokens that occur exactly once on both sides (patience-style anchors), keep their
 *    longest order-preserving run, and recurse into the gaps between anchors.
 * 3. A large region with no unique anchors falls back to bounded Myers diff capped by edit distance and total
 *    steps; when a cap is exceeded the region is left unaligned rather than guessing, so wholly unrelated
 *    pastes produce no suggestions.
 * Budgets are deterministic counters rather than wall-clock cutoffs, so results are stable across runs.
 */
function collectMiddleAnchors(
  beforeLower: readonly string[],
  afterLower: readonly string[],
  bStart: number,
  bEnd: number,
  aStart: number,
  aEnd: number,
): Anchor[] {
  const budget: AlignmentBudget = { lcsCells: 0, anchorScanWords: 0, myersSteps: 0, regions: 0 }
  const anchors: Anchor[] = []
  const stack: AlignmentRegion[] = [{ bStart, bEnd, aStart, aEnd }]
  while (stack.length > 0) {
    if (budget.regions >= MAX_ALIGN_REGIONS) break
    const region = stack.pop()
    if (region === undefined) break
    const rows = region.bEnd - region.bStart
    const cols = region.aEnd - region.aStart
    if (rows <= 0 || cols <= 0) continue
    budget.regions += 1
    const cells = rows * cols
    if (cells <= MAX_LCS_CELLS && budget.lcsCells + cells <= MAX_TOTAL_LCS_CELLS) {
      budget.lcsCells += cells
      for (const anchor of exactLcsAnchors(beforeLower, afterLower, region)) anchors.push(anchor)
      continue
    }
    const scanWords = rows + cols
    if (budget.anchorScanWords + scanWords <= MAX_ANCHOR_SCAN_WORDS) {
      budget.anchorScanWords += scanWords
      const pinned = uniqueTokenAnchors(beforeLower, afterLower, region)
      if (pinned.length > 0) {
        for (const anchor of pinned) anchors.push(anchor)
        const bounds: Anchor[] = [
          { bi: region.bStart, aj: region.aStart },
          ...pinned,
          { bi: region.bEnd, aj: region.aEnd },
        ]
        // Push right-to-left so the stack pops gaps in document order; the final sort is the contract.
        for (let index = bounds.length - 2; index >= 0; index -= 1) {
          const left = bounds[index]
          const right = bounds[index + 1]
          if (left === undefined || right === undefined) continue
          if (right.bi - left.bi > 1 && right.aj - left.aj > 1) {
            stack.push({ bStart: left.bi + 1, bEnd: right.bi, aStart: left.aj + 1, aEnd: right.aj })
          }
        }
        continue
      }
    }
    const myers = boundedMyersAnchors(beforeLower, afterLower, region, budget)
    if (myers !== undefined) {
      for (const anchor of myers) anchors.push(anchor)
    }
  }
  anchors.sort((left, right) => left.bi - right.bi || left.aj - right.aj)
  return anchors
}

/**
 * Compare dictated text against the user's edited draft before sending and return replacement words
 * suitable for an explicit `"Add '<word>' to your vocabulary?"` confirmation prompt.
 * Never persists anything; callers must obtain user confirmation before saving.
 * @param dictatedText - text originally inserted by voice dictation.
 * @param editedText - current or submitted draft text after user edits.
 * @param existingVocabulary - terms already present in the user's personal vocabulary.
 * @returns deduplicated replacement words in order of appearance.
 */
export function detectVocabularyCorrections(
  dictatedText: string,
  editedText: string,
  existingVocabulary: readonly string[] = [],
): string[] {
  const before = extractWords(dictatedText)
  const after = extractWords(editedText)
  if (before.length === 0 || after.length === 0) return []

  const beforeLower = before.map(word => word.toLowerCase())
  const afterLower = after.map(word => word.toLowerCase())
  const existing = new Set(existingVocabulary.map(term => term.trim().toLowerCase()).filter(Boolean))

  // Trim identical case-insensitive prefixes and suffixes first: dictation is usually a small part of a
  // large draft, so aligning the surrounding draft would otherwise build an N x M matrix on every edit.
  let prefix = 0
  while (prefix < before.length && prefix < after.length
    && beforeLower[prefix] === afterLower[prefix]) prefix += 1
  let suffix = 0
  while (suffix < before.length - prefix && suffix < after.length - prefix
    && beforeLower[before.length - 1 - suffix] === afterLower[after.length - 1 - suffix]) suffix += 1

  const anchors: Anchor[] = []
  for (let index = 0; index < prefix; index += 1) anchors.push({ bi: index, aj: index })
  anchors.push(...collectMiddleAnchors(
    beforeLower,
    afterLower,
    prefix,
    before.length - suffix,
    prefix,
    after.length - suffix,
  ))
  for (let index = 0; index < suffix; index += 1) {
    anchors.push({ bi: before.length - suffix + index, aj: after.length - suffix + index })
  }

  const seen = new Set<string>()
  const suggestions: string[] = []
  const addCandidate = (orig: string, repl: string, atIndex: number): void => {
    if (!isVocabularyCandidate(orig, repl, atIndex === 0)) return
    const key = repl.toLowerCase()
    if (existing.has(key) || seen.has(key)) return
    seen.add(key)
    suggestions.push(repl)
  }
  const addGapCandidates = (gapStartB: number, gapEndB: number, gapStartA: number, gapEndA: number): void => {
    const gapB = before.slice(gapStartB, gapEndB)
    const gapA = after.slice(gapStartA, gapEndA)
    if (gapB.length === 0 || gapA.length === 0 || gapB.length > 2 || gapA.length > 2) return
    if (gapA.length === 1) {
      const replacement = gapA[0]
      if (replacement !== undefined) addCandidate(gapB.join(' '), replacement, gapStartA)
    } else if (gapB.length === gapA.length) {
      for (let offset = 0; offset < gapA.length; offset += 1) {
        const original = gapB[offset]
        const replacement = gapA[offset]
        if (original !== undefined && replacement !== undefined) addCandidate(original, replacement, gapStartA + offset)
      }
    }
  }

  // Walk anchors in document order so substitutions and matched-anchor casing fixes are reported in appearance order.
  let prevB = -1
  let prevA = -1
  for (const anchor of anchors) {
    addGapCandidates(prevB + 1, anchor.bi, prevA + 1, anchor.aj)
    const original = before[anchor.bi]
    const replacement = after[anchor.aj]
    if (original !== undefined && replacement !== undefined && original !== replacement) {
      addCandidate(original, replacement, anchor.aj)
    }
    prevB = anchor.bi
    prevA = anchor.aj
  }
  addGapCandidates(prevB + 1, before.length, prevA + 1, after.length)

  return suggestions
}
