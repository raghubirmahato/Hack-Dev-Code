/** Detect user word replacements on dictated text to propose confirmed personal vocabulary additions. */

const COMMON_STOP_WORDS = new Set([
  'the', 'and', 'for', 'that', 'with', 'this', 'from', 'have', 'been', 'will', 'would', 'could', 'should',
  'what', 'when', 'where', 'which', 'about', 'into', 'your', 'they', 'them', 'then', 'than', 'there', 'their',
  'just', 'also', 'very', 'some', 'more', 'most', 'only', 'over', 'such', 'here', 'make', 'made', 'like',
  'please', 'thanks', 'thank', 'hello', 'okay', 'sure', 'good', 'need', 'want', 'open', 'close',
])

const WORD_PATTERN = /[\p{L}\p{N}][\p{L}\p{N}_'-]*/gu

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

  const existing = new Set(existingVocabulary.map(term => term.trim().toLowerCase()).filter(Boolean))

  // Compute LCS table on case-insensitive tokens so aligned unchanged anchors isolate word substitutions.
  const rows = before.length
  const cols = after.length
  const dp: number[][] = Array.from({ length: rows + 1 }, () => new Array<number>(cols + 1).fill(0))
  for (let i = rows - 1; i >= 0; i--) {
    const row = dp[i]
    const nextRow = dp[i + 1]
    const bWord = before[i]
    if (row === undefined || nextRow === undefined || bWord === undefined) continue
    const bLower = bWord.toLowerCase()
    for (let j = cols - 1; j >= 0; j--) {
      const aWord = after[j]
      if (aWord !== undefined && bLower === aWord.toLowerCase()) {
        row[j] = (nextRow[j + 1] ?? 0) + 1
      } else {
        row[j] = Math.max(nextRow[j] ?? 0, row[j + 1] ?? 0)
      }
    }
  }

  // Collect matched anchor pairs (i, j) plus start/end sentinels.
  const anchors: Array<{ readonly bi: number; readonly aj: number }> = []
  let i = 0
  let j = 0
  while (i < rows && j < cols) {
    const bWord = before[i]
    const aWord = after[j]
    if (bWord !== undefined && aWord !== undefined && bWord.toLowerCase() === aWord.toLowerCase()) {
      anchors.push({ bi: i, aj: j })
      i++
      j++
    } else if ((dp[i + 1]?.[j] ?? 0) >= (dp[i]?.[j + 1] ?? 0)) {
      i++
    } else {
      j++
    }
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

  // First check matched anchors for intentional casing corrections (e.g., "raghubir" -> "Raghubir").
  for (const anchor of anchors) {
    const orig = before[anchor.bi]
    const repl = after[anchor.aj]
    if (orig !== undefined && repl !== undefined && orig !== repl) addCandidate(orig, repl, anchor.aj)
  }

  // Next inspect mismatched gaps between anchors: 1-to-1 or 2-to-1 word substitutions (e.g., "raghu veer" -> "Raghubir").
  let prevB = -1
  let prevA = -1
  const bounds = [...anchors, { bi: rows, aj: cols }]
  for (const bound of bounds) {
    const gapB = before.slice(prevB + 1, bound.bi)
    const gapA = after.slice(prevA + 1, bound.aj)
    if (gapB.length > 0 && gapA.length > 0 && gapB.length <= 2 && gapA.length <= 2) {
      if (gapA.length === 1 && gapA[0] !== undefined) {
        addCandidate(gapB.join(' '), gapA[0], prevA + 1)
      } else if (gapB.length === gapA.length) {
        for (let k = 0; k < gapA.length; k++) {
          const orig = gapB[k]
          const repl = gapA[k]
          if (orig !== undefined && repl !== undefined) addCandidate(orig, repl, prevA + 1 + k)
        }
      }
    }
    prevB = bound.bi
    prevA = bound.aj
  }

  return suggestions
}
