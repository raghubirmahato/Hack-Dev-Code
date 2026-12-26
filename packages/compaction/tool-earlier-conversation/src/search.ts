/** Word search over the items of one session log. @module */

import { isCompactCheckpointSource } from '@hackdevcode/dsh-compaction'
import type { ContentBlock } from '@hackdevcode/dsh-llm'
import type { SessionEvent } from '@hackdevcode/dsh-session'

/** Name of the tool; its own calls and results are never found. */
export const TOOL_NAME = 'earlier_conversation'

/** The most items one search returns, and how much of each it shows. */
const MAX_HITS = 8
const EXCERPT_CHARS = 500
/** How much of one item a call reads. */
const READ_CHARS = 12_000

/** One message, tool call or tool result of the conversation, as it was. */
export interface EarlierItem {
  /** Its number in the session log. */
  readonly seq: number
  readonly who: string
  readonly text: string
}

/** The text blocks of a message. */
function textOf(content: readonly ContentBlock[]): string {
  return content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
}

/**
 * Everything that was said and done, in its first form: a shortened copy of a tool result is left out, and so are
 * checkpoints, which are in view, and the lookups themselves.
 * @param events - the session's log.
 * @returns the items in order.
 */
export function earlierItems(events: readonly SessionEvent[]): EarlierItem[] {
  const items: EarlierItem[] = []
  const lookups = new Set<string>()
  for (const event of events) {
    const { seq } = event
    if (event.type === 'user/message') {
      const { source, content } = event.data
      if (isCompactCheckpointSource(source)) continue
      const text = textOf(content)
      if (text.trim() !== '') items.push({ seq, who: source.kind === 'user' ? 'person' : 'note', text })
    } else if (event.type === 'assistant/message') {
      const parts: string[] = []
      for (const block of event.data.message.content) {
        if (block.type === 'text' && block.text.trim() !== '') parts.push(block.text)
        if (block.type !== 'tool-call') continue
        // A program may call this tool too; its printed lookups would be found again and again.
        if (block.name === TOOL_NAME || block.name === 'run_code' && block.arguments.includes(TOOL_NAME)) lookups.add(block.id)
        else parts.push(`${block.name} ${argumentsText(block.arguments)}`)
      }
      if (parts.length > 0) items.push({ seq, who: 'you', text: parts.join('\n') })
    } else if (event.type === 'tool/result') {
      const { message } = event.data
      if (lookups.has(message.source.callId) || event.surfaceOp !== 'append') continue
      const text = textOf(message.content)
      if (text.trim() !== '') items.push({ seq, who: 'tool result', text })
    }
  }
  return items
}

/** The values in the arguments of a tool call, one per line, so that paths and quoted code read as they are. */
function argumentsText(raw: string): string {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch (_notJson) {
    // The model wrote broken arguments; they are searched as written.
    return raw
  }
  const lines: string[] = []
  const walk = (name: string, part: unknown): void => {
    if (Array.isArray(part)) part.forEach((one) => { walk(name, one) })
    else if (typeof part === 'object' && part !== null) Object.entries(part).forEach(([key, one]) => { walk(key, one) })
    else lines.push(`${name}${name === '' ? '' : ': '}${typeof part === 'string' ? part : JSON.stringify(part)}`)
  }
  walk('', value)
  return lines.join('\n')
}

/** The distinct words of a query, in small letters; quotes hold a phrase together. */
function wordsOf(query: string): string[] {
  const words = [...query.toLowerCase().matchAll(/"([^"]+)"|\S+/gu)].map(([whole, phrase]) => (phrase ?? whole).trim())
  return [...new Set(words.filter(word => word !== ''))]
}

/** The part of a text with most of the words, cut at the given size. */
function excerpt(text: string, small: string, words: readonly string[]): string {
  if (text.length <= EXCERPT_CHARS) return text
  let best = 0, most = 0
  for (const word of words) {
    const at = small.indexOf(word)
    if (at === -1) continue
    const start = Math.max(0, at - Math.floor(EXCERPT_CHARS / 3)), part = small.slice(start, start + EXCERPT_CHARS)
    const found = words.filter(other => part.includes(other)).length
    if (found > most) [best, most] = [start, found]
  }
  return `${best > 0 ? '...' : ''}${text.slice(best, best + EXCERPT_CHARS)}${best + EXCERPT_CHARS < text.length ? '...' : ''}`
}

/**
 * Find the items that hold the words of a query.
 * @param items - the conversation.
 * @param query - words, or phrases in quotes; an item need not hold all of them.
 * @param skip - how many of the best items to pass over.
 * @returns the best items with an excerpt each, as text for the model.
 */
export function searchItems(items: readonly EarlierItem[], query: string, skip = 0): string {
  const words = wordsOf(query)
  // A rare word tells more than one that is everywhere.
  const texts = items.map(({ text }) => text.toLowerCase())
  const weights = words.map((word) => {
    const holding = texts.filter(text => text.includes(word)).length
    return holding === 0 ? 0 : 1 + Math.log(items.length / holding)
  })
  const hits = items.map((item, index) => ({
    item, small: texts[index] ?? '',
    score: words.reduce((sum, word, at) => sum + (texts[index]?.includes(word) === true ? weights[at] ?? 0 : 0), 0),
  })).filter(({ score }) => score > 0).sort((a, b) => b.score - a.score || b.item.seq - a.item.seq)
  const quoted = (list: readonly string[], between: string): string => list.map(word => `"${word}"`).join(between)
  if (hits.length === 0) return `Nothing that is out of your view holds ${quoted(words, ' or ')}. Try other words, or fewer.`
  const missing = words.filter((_word, at) => weights[at] === 0)
  const from = Math.max(0, skip), next = from + MAX_HITS
  const shown = hits.slice(from, next).sort((a, b) => a.item.seq - b.item.seq)
  if (shown.length === 0) return `There are only ${String(hits.length)} items.`
  return [
    `${String(shown.length)} of ${String(hits.length)} items, oldest first. Read one in full with "item"`
    + `${next < hits.length ? `, see the next ones with "skip": ${String(next)}` : ''}.`
    + (missing.length === 0 ? '' : ` Found nowhere: ${quoted(missing, ', ')}.`),
    ...shown.map(({ item, small }) =>
      `[item ${String(item.seq)}, ${item.who}, ${String(item.text.length)} characters]\n${excerpt(item.text, small, words)}`),
  ].join('\n\n')
}

/**
 * Read one item.
 * @param items - the conversation.
 * @param seq - the item's number.
 * @param from - the character to begin at.
 * @returns its text, or what to do instead.
 */
export function readItem(items: readonly EarlierItem[], seq: number, from: number): string {
  const item = items.find(one => one.seq === seq)
  if (item === undefined) return `There is no item ${String(seq)}. Search with "query" first and use a number from its result.`
  const start = Math.max(0, from)
  // Not through the middle of an emoji, whose halves would both be lost.
  const cut = start + READ_CHARS, last = item.text.charCodeAt(cut - 1)
  const end = cut < item.text.length && last >= 0xd800 && last < 0xdc00 ? cut - 1 : cut
  if (start >= item.text.length && start > 0) return `Item ${String(seq)} ends at character ${String(item.text.length)}.`
  const length = String(item.text.length)
  return `[item ${String(seq)}, ${item.who}, characters ${String(start)} to ${String(Math.min(end, item.text.length))} of ${length}]\n`
    + `${item.text.slice(start, end)}${end < item.text.length ? `\n[go on with "from": ${String(end)}]` : ''}`
}
