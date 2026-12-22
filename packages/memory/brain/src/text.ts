/**
 * Text handling of the brain: splitting a source into passages a reader can hold in mind at once, and finding the
 * concepts a passage is about. Both work without a model, so studying a book costs nothing and takes seconds.
 * @module @hackdevcode/dsh-brain/text
 */

/** One stretch of a source with where it stands. */
export interface Section {
  /** Chapter or section title, empty when unknown. */
  readonly heading: string
  /** Where to find it again: a page, a chapter file or a time. */
  readonly locator: string
  readonly text: string
}

/** A passage: a few sentences that are stored and recalled together. */
export interface Passage extends Section {
  /** Position in the source, from 0. */
  readonly seq: number
}

/** A concept found in a passage. */
export interface Mention {
  /** Normal form that joins spellings and word forms, such as `list comprehens`. */
  readonly key: string
  /** The form a person reads. */
  readonly label: string
  /** How much the passage is about it. */
  readonly weight: number
}

/** Longest and shortest passage in characters. */
const PASSAGE_CHARS = 1_100
const PASSAGE_MIN_CHARS = 220

/** Most concepts kept per passage. */
const MAX_MENTIONS = 14

const STOP_WORDS: ReadonlySet<string> = new Set((
  'a about above according across actually after again against all almost along already also although always am among an and another any '
  + 'anyone anything are aren around as at away back be became because become been before began being below between both but by called '
  + 'came can cannot case come could did different do does doing don done down during each either else end enough etc even ever every '
  + 'everything example few find first following follows for found from full further gave general get gets give given gives go goes going good '
  + 'got great had has have having he hello help her here high him his how however i if in instead into is isn it its itself just keep kind know '
  + 'large last later least less let like likely little long look made make makes making many may maybe me mean means might more most '
  + 'much must my need needed needs neither never new next no nor not note nothing now number of off often old on once one ones only or other '
  + 'others our out over own part particular per perhaps place please point possible put rather really right said same say says second see seem '
  + 'seen several shall she should show shown shows simply since so some something sometimes still such sure take taken tell than that the '
  + 'their them then there therefore these they thing things this those though three through thus to today together too two type under unless until '
  + 'up upon us use used useful uses using usually value various very via want was way ways we well were what whatever when where whether '
  + 'which while who whole whom whose why will with within without won word work works would yes yet you your yours'
).split(' '))

/**
 * Reduce an English word to a stem shared by its forms. Lighter than Porter's: only endings that are safe to drop.
 * @param word - lower-case word.
 * @returns the stem.
 */
export function stem(word: string): string {
  if (word.length < 4 || !/^[a-z]+$/u.test(word)) return word
  if (word.length === 4) return /[^s]s$/u.test(word) ? word.slice(0, -1) : word
  let out = word
  if (out.endsWith('ies')) out = `${out.slice(0, -3)}y`
  else if (/(?:ss|sh|ch|x|z)es$/u.test(out)) out = out.slice(0, -2)
  else if (/[^su]s$/u.test(out)) out = out.slice(0, -1)
  for (const ending of ['ization', 'ational', 'fulness', 'iveness', 'ation', 'ments', 'ment', 'ness', 'ing', 'ion', 'ed', 'er', 'ly', 'e']) {
    if (out.endsWith(ending) && out.length - ending.length >= 4) {
      out = out.slice(0, -ending.length)
      break
    }
  }
  return /([^aeiouls])\1$/u.test(out) ? out.slice(0, -1) : out
}

/**
 * The words of a text that carry meaning, as stems, in order.
 * @param text - any text.
 * @returns stems without filler words.
 */
export function contentStems(text: string): string[] {
  const out: string[] = []
  for (const [raw] of text.normalize('NFC').toLowerCase().matchAll(/[\p{L}\p{M}\p{N}_]+/gu)) {
    if (STOP_WORDS.has(raw) || (raw.length < 2 && /^[\p{ASCII}]+$/u.test(raw))) continue
    out.push(stem(raw))
  }
  return out
}

/**
 * The words of a question that carry meaning, as written, for a search index that stems by itself.
 * @param text - the question.
 * @returns distinct lower-case words without filler words.
 */
export function contentWords(text: string): string[] {
  return [...new Set([...text.normalize('NFC').toLowerCase().matchAll(/[\p{L}\p{M}\p{N}_]+/gu)].map(([word]) => word))]
    .filter(word => !STOP_WORDS.has(word) && (word.length > 1 || !/^[\p{ASCII}]+$/u.test(word)))
}

/** Cut a text into sentences, keeping line structure such as code and lists intact. */
function sentences(text: string): string[] {
  return text.split(/(?<=[.!?\u0964\u3002]["')\]]?)\s+(?=[\p{Lu}\p{Lo}"'(\[])|\n+/u).map(part => part.trimEnd()).filter(part => part.trim() !== '')
}

/**
 * Split sections into passages of a few sentences. A passage never crosses a heading, and a short rest joins the
 * passage before it, so no passage is a lone line.
 * @param sections - the source in reading order.
 * @returns numbered passages.
 */
export function passagesOf(sections: readonly Section[]): Passage[] {
  const out: Passage[] = []
  let open: { heading: string; locator: string; text: string } | undefined
  const close = (): void => {
    if (open === undefined) return
    const text = open.text.trim()
    const last = out.at(-1)
    if (text !== '') {
      const short = text.length < PASSAGE_MIN_CHARS
      if (short && last?.heading === open.heading && last.text.length + text.length < PASSAGE_CHARS * 1.5) {
        out[out.length - 1] = { ...last, text: `${last.text}\n${text}` }
      } else out.push({ heading: open.heading, locator: open.locator, text, seq: out.length })
    }
    open = undefined
  }
  for (const section of sections) {
    if (open !== undefined && open.heading !== section.heading) close()
    for (const sentence of sentences(section.text)) {
      for (let at = 0; at < sentence.length; at += PASSAGE_CHARS * 2) {
        const piece = sentence.slice(at, at + PASSAGE_CHARS * 2)
        if (open !== undefined && open.text.length + piece.length > PASSAGE_CHARS) close()
        if (open === undefined) open = { heading: section.heading, locator: section.locator, text: piece }
        else open.text += `\n${piece}`
      }
    }
  }
  close()
  return out
}

/** Names of code and products, which matter however rare they are. */
const NAME = /\b[A-Za-z_][\w]*(?:\.[A-Za-z_]\w*)+(?:\(\))?|\b[a-z]+(?:_[a-z0-9]+)+\b|\b[A-Za-z]+[a-z][A-Z]\w*\b|\b[A-Z]{2,}[A-Z0-9]*\b/gu

/**
 * Find what a passage is about: names, single words and two-word phrases, the most telling first.
 * @param passage - the passage's heading and text.
 * @param rarity - how rare a key is in the source, from 0 (everywhere) up; undefined counts every key as equal.
 * @returns at most fourteen concepts.
 */
export function mentionsOf(passage: Pick<Passage, 'heading' | 'text'>, rarity?: (key: string) => number): Mention[] {
  const found = new Map<string, { label: string; count: number; name: boolean }>()
  const add = (key: string, label: string, count: number, name = false): void => {
    const seen = found.get(key)
    if (seen === undefined) found.set(key, { label, count, name })
    else seen.count += count
  }
  for (const [part, weight] of [[passage.heading, 2], [passage.text, 1]] as const) {
    for (const [name] of part.matchAll(NAME)) add(name.toLowerCase().replace(/\(\)$/u, ''), name, weight * 1.5, true)
    let previous: { stem: string; word: string; end: number } | undefined
    for (const match of part.normalize('NFC').matchAll(/[\p{L}\p{M}\p{N}_]+/gu)) {
      const word = match[0], lower = word.toLowerCase()
      if (STOP_WORDS.has(lower) || word.length < 3 || /^\d+$/u.test(word)) {
        previous = undefined
        continue
      }
      const root = stem(lower)
      add(root, lower, weight)
      if (previous !== undefined && match.index - previous.end === 1 && part[previous.end] === ' ') {
        add(`${previous.stem} ${root}`, `${previous.word} ${lower}`, weight * 1.2)
      }
      previous = { stem: root, word: lower, end: match.index + word.length }
    }
  }
  return [...found].map(([key, { label, count, name }]) => ({
    key, label, weight: (1 + Math.log(count)) * (rarity?.(key) ?? 1) * (name ? 1.3 : 1),
  })).filter(mention => mention.weight > 0).sort((a, b) => b.weight - a.weight || a.key.localeCompare(b.key)).slice(0, MAX_MENTIONS)
}

/**
 * The part of a passage that matters, as a person recalls the point before the wording: its most telling sentences in
 * their order, up to a length.
 * @param text - the passage.
 * @param max - most characters.
 * @param weight - how much a word stem matters, such as for the question asked; 0 for one that does not.
 * @returns the sentences, with ` ... ` where something was left out.
 */
export function gistOf(text: string, max: number, weight: (stem: string) => number): string {
  if (text.length <= max * 1.2) return text
  const lines = text.split('\n').filter(line => line.trim() !== '')
  const scored = lines.map((line, at) => ({
    line, at, score: [...new Set(contentStems(line))].reduce((sum, word) => sum + weight(word), 0),
  }))
  // A line gains from what stands beside it: a heading or the sentence before often names what the next one explains.
  const value = scored.map(({ score }, at) => score + 0.35 * ((scored[at - 1]?.score ?? 0) + (scored[at + 1]?.score ?? 0)))
  const kept = new Set<number>()
  let used = 0
  for (const { at, line } of scored.toSorted((a, b) => (value[b.at] ?? 0) - (value[a.at] ?? 0) || a.at - b.at)) {
    if (used >= max) break
    kept.add(at)
    used += Math.min(line.length, max)
  }
  let out = '', last = -1
  for (const at of [...kept].sort((a, b) => a - b)) {
    out += (at === last + 1 ? (out === '' ? '' : '\n') : ' ... ') + (lines[at] ?? '').slice(0, max)
    last = at
  }
  return (last < lines.length - 1 ? `${out} ...` : out).trim()
}
