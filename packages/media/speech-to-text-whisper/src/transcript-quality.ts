/**
 * Guards against Whisper's known low-SNR failure mode: decoding a single word or short phrase
 * many times (for example a repeated Devanagari token at 0 dB SNR) instead of returning speech.
 */

/** Minimum tokens or characters before repetition may be classified as degenerate. */
const MIN_REPEATED_TOKENS = 8
const MIN_REPEATED_CODE_POINTS = 24

function normalizeToken(token: string): string {
  return token.replace(/^[\p{P}\p{S}]+|[\p{P}\p{S}]+$/gu, '').toLocaleLowerCase()
}

function repeatedPhraseCoverage(tokens: readonly string[]): number {
  let best = 0
  for (let n = 2; n <= Math.min(5, Math.floor(tokens.length / MIN_REPEATED_TOKENS)); n += 1) {
    for (let start = 0; start + n * MIN_REPEATED_TOKENS <= tokens.length; start += 1) {
      let repeats = 1
      while (start + (repeats + 1) * n <= tokens.length) {
        let same = true
        for (let offset = 0; offset < n; offset += 1) {
          if (tokens[start + offset] !== tokens[start + repeats * n + offset]) {
            same = false
            break
          }
        }
        if (!same) break
        repeats += 1
      }
      if (repeats >= MIN_REPEATED_TOKENS) best = Math.max(best, (repeats * n) / tokens.length)
    }
  }
  return best
}

/**
 * Detect a transcript segment dominated by a repeated token or phrase.
 * Returns false for ordinary speech, including short emphasis repetitions such as "no no".
 * @param text - one decoded Whisper segment, trimmed or raw.
 * @returns true when the segment looks like a low-SNR decoding loop and should be dropped.
 */
export function isDegenerateTranscript(text: string): boolean {
  const trimmed = text.trim()
  if (trimmed.length === 0) return false
  const rawTokens = trimmed.split(/\s+/u)
  const tokens = rawTokens.map(normalizeToken).filter(token => token.length > 0)
  if (tokens.length >= MIN_REPEATED_TOKENS) {
    const counts = new Map<string, number>()
    let top = 0
    for (const token of tokens) {
      const count = (counts.get(token) ?? 0) + 1
      counts.set(token, count)
      if (count > top) top = count
    }
    if (top / tokens.length >= 0.5) return true
    if (repeatedPhraseCoverage(tokens) >= 0.7) return true
  }
  // Scripts without spaces (CJK and similar) arrive as one token; inspect repeated code-point runs.
  const compact = trimmed.replace(/[\s\p{P}\p{S}]+/gu, '')
  const codePoints = Array.from(compact)
  if (codePoints.length >= MIN_REPEATED_CODE_POINTS) {
    const maxUnit = Math.min(12, Math.floor(codePoints.length / MIN_REPEATED_TOKENS))
    for (let start = 0; start + MIN_REPEATED_CODE_POINTS <= codePoints.length; start += 1) {
      for (let unit = 1; unit <= maxUnit; unit += 1) {
        let repeats = 1
        for (let next = start + unit; next + unit <= codePoints.length; next += unit) {
          let same = true
          for (let offset = 0; offset < unit; offset += 1) {
            if (codePoints[start + offset] !== codePoints[next + offset]) {
              same = false
              break
            }
          }
          if (!same) break
          repeats += 1
        }
        if (repeats >= MIN_REPEATED_TOKENS
          && repeats * unit >= MIN_REPEATED_CODE_POINTS
          && (repeats * unit) / codePoints.length >= 0.7) {
          return true
        }
      }
    }
  }
  return false
}

/** Shortest text kept in front of a decoding loop; less than this is noise, not speech. */
const MIN_KEPT_PREFIX = 4

/**
 * Keep the words a decoder produced before it fell into a loop. Whisper often decodes a real phrase and then repeats a
 * syllable until the token limit ("... मेरी आवावावा..."); dropping the whole segment loses the phrase. Finds the
 * earliest unit of 1 to 12 code points that repeats, back to back, to the end of the text at least
 * {@link MIN_REPEATED_TOKENS} times, and returns the text before it.
 * @param text - one decoded segment that {@link isDegenerateTranscript} flagged.
 * @returns the text before the loop, trimmed, or an empty string when no real phrase precedes it.
 */
export function textBeforeLoop(text: string): string {
  const points = Array.from(text.trim())
  for (let start = 0; start < points.length; start += 1) {
    for (let unit = 1; unit <= 12 && start + unit * MIN_REPEATED_TOKENS <= points.length; unit += 1) {
      let end = start + unit
      while (end + unit <= points.length && points.slice(end, end + unit).join('') === points.slice(start, start + unit).join('')) end += unit
      const repeats = (end - start) / unit
      // The loop must run to the end of the segment (a partial last unit is allowed).
      if (repeats >= MIN_REPEATED_TOKENS && points.length - end < unit) {
        const kept = points.slice(0, start).join('').replace(/[\s\p{P}]+$/u, '').trim()
        return Array.from(kept).length >= MIN_KEPT_PREFIX ? kept : ''
      }
    }
  }
  return ''
}
