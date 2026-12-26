/**
 * What the person wrote in a condensed span, word for word. A summary retells it, and a wish that loses its wording
 * loses its limits too, so the messages themselves stay as far as there is room.
 *
 * @module @hackdevcode/dsh-compaction-basic/said
 */

import { isCompactCheckpointSource } from '@hackdevcode/dsh-compaction'
import type { Message } from '@hackdevcode/dsh-llm'
import { SAID_OPEN_TAG } from './summarizer.ts'

/** The most characters of the person's messages one checkpoint keeps. */
const MAX_CHARS = 24_000

/** A longer message, usually one with something pasted into it, keeps its beginning and its end. */
const LONG_MESSAGE = 1_600
const LONG_HEAD = 1_100
const LONG_TAIL = 400

/** Starts each kept message, at the beginning of a line. */
const ENTRY = '- '

/**
 * Put one message into the list: its first line behind a dash, the others indented so that none looks like an entry.
 * @param text - what the person wrote.
 * @returns the entry.
 */
function entryOf(text: string): string {
  const points = Array.from(text.trim())
  const kept = points.length <= LONG_MESSAGE
    ? points.join('')
    : `${points.slice(0, LONG_HEAD).join('')} [... ${String(points.length - LONG_HEAD - LONG_TAIL)} characters left out ...] ${points.slice(-LONG_TAIL).join('')}`
  return `${ENTRY}${kept.replace(/\r?\n/gu, '\n  ')}`
}

/** The note about messages that are only in the summary. */
const MISSING = /^\((\d+) messages? between these/u

/** The entries an earlier checkpoint kept, and how many it had to leave out. */
function entriesIn(block: string): { entries: string[]; missing: number } {
  // Continued lines of an entry are indented, so only the note itself begins with a bracket.
  const lines = block.split('\n').slice(2, -1)
  const missing = lines.reduce((sum, line) => sum + Number(MISSING.exec(line)?.[1] ?? 0), 0)
  const text = lines.filter(line => !MISSING.test(line)).join('\n')
  return { entries: text.split(/\n(?=- )/u).filter(entry => entry.startsWith(ENTRY)), missing }
}

/**
 * Collect the person's own messages from a span, with those that an earlier checkpoint in it carried.
 * @param messages - the span as the model saw it, in order.
 * @param maxChars - room for messages that are new in the list; what an earlier checkpoint kept has its room already.
 * Never more than {@link MAX_CHARS} is used.
 * @returns the list, empty when the person wrote nothing there or nothing fits. The first message, which usually sets
 * the task, and the newest ones are kept before those between them.
 */
export function wordsOfThePerson(messages: readonly Message[], maxChars: number): string {
  const entries: string[] = []
  let carried = 0, missing = 0
  for (const message of messages) {
    if (message.role !== 'user') continue
    const texts = message.content.flatMap(block => block.type === 'text' ? [block.text] : [])
    if (isCompactCheckpointSource(message.source)) {
      const block = texts.find(text => text.startsWith(SAID_OPEN_TAG))
      if (block === undefined) continue
      const earlier = entriesIn(block)
      entries.push(...earlier.entries)
      missing += earlier.missing
      carried += block.length
    } else if (message.source.kind === 'user') {
      const text = texts.join('\n')
      if (text.trim() !== '') entries.push(entryOf(text))
    }
  }
  const room = Math.min(MAX_CHARS, maxChars + carried)
  const [first, ...rest] = entries
  if (first === undefined || first.length > room) return ''
  let left = room - first.length
  const newest: string[] = []
  for (const entry of rest.reverse()) {
    if (entry.length + 1 > left) break
    left -= entry.length + 1
    newest.unshift(entry)
  }
  missing += rest.length - newest.length
  return [first, ...missing === 0 ? [] : [`(${String(missing)} message${missing === 1 ? '' : 's'} between these are only in the summary)`], ...newest].join('\n')
}
