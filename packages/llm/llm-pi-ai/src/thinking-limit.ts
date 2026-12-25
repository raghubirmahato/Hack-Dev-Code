/**
 * Keep a model from writing its whole answer twice. Some models draft complete pages and slides inside their thinking,
 * down to every colour and coordinate, and then write them again as a tool call, which can take minutes. Past a limit
 * such a request is stopped and sent again with the thinking so far as notes and thinking turned off, so the model acts
 * on what it has already worked out. Thinking about anything else, such as an algorithm, is never interrupted: hard
 * problems need it, and interrupting them made them fail.
 * @module dsh-llm-pi-ai/thinking-limit
 */

import type { Api, Context, Model, ModelThinkingLevel } from '@earendil-works/pi-ai'
import type { StreamChunk } from '@hackdevcode/dsh-llm'

/** Usual characters per token, to count thinking whose request ended before the provider reported its usage. */
const CHARS_PER_TOKEN = 4

/**
 * What page, style and slide drafts are made of: tags, colours, sizes, style rules and coordinates. Names that programs
 * use for other things, such as type annotations, are left out.
 */
const DRAFT_MARK = new RegExp([
  String.raw`</?(?:div|span|section|header|footer|main|nav|article|aside|button|input|label|form|select|option|img|svg|path|circle|rect|h[1-6]|ul|ol|li|p|a|table|tr|td|style|script)\b[^<>\n]*>`,
  String.raw`#[0-9a-fA-F]{6}\b`,
  String.raw`\b\d+(?:\.\d+)?(?:px|rem|vh|vw|fr|pt)\b`,
  String.raw`\b(?:margin|padding|display|border|background|color|font|grid|flex|gap|width|height|position|top|left|line-height|letter-spacing|box-shadow|transition|align|justify)[a-z-]*:\s?[^;{}\n]{1,60};`,
  String.raw`\b(?:Inches|Pt|Cm|Emu)\(`,
  String.raw`\b[xywhr]\s?=?\s?-?\d*\.\d+`,
  String.raw`\b[xywh]\s?=\s?\d`,
  String.raw`\(-?\d*\.\d+,\s?-?\d*\.?\d`,
  // A spreadsheet laid out cell by cell. In 162 recorded long thoughts these marks were dense in spreadsheets only.
  String.raw`\$?\b[A-Z]{1,2}\$?\d{1,4}:\$?[A-Z]{1,2}\$?\d{1,4}\b`,
  String.raw`\$[A-Z]{1,2}\$\d+`,
  String.raw`\b(?:SUMIFS?|COUNTIFS?|AVERAGEIFS?|IFERROR|SUMPRODUCT|VLOOKUP|XLOOKUP|HLOOKUP|INDEX|MATCH|TODAY|EOMONTH)\(`,
  String.raw`\b[Rr]ows? \d+(?:[-\u2013]\d+)?\s?[:(]`,
  String.raw`\b[Cc]olumns? [A-Z]{1,2}\b`,
  String.raw`\b(?:conditional formatting|data validation|merged? cells?|freeze panes?|number format)\b`,
].join('|'), 'gu')

/** Marks per 1,000 characters from which thinking counts as a draft; recorded program logic stays below 1. */
const DRAFT_DENSITY = 2

/** Characters of new thinking between two looks at it. */
const LOOK_EVERY = 2_000

/** Replies looked back on for a draft that was stopped. */
const RECENT_REPLIES = 6

/** After a stopped draft, the share of the limit that the next one gets: the plan exists, so it only has to be written. */
const NEXT_SHARE = 4

/** Levels a person picks to have the model think for as long as it wants. */
const UNLIMITED_LEVELS: ReadonlySet<ModelThinkingLevel> = new Set(['xhigh', 'max'])

/**
 * Decide whether a request's thinking is limited.
 * @param model - the model that answers.
 * @param level - the thinking level of the request; without one, a model that can think decides for itself.
 * @param limit - the configured limit in characters; 0 turns it off.
 * @param hasTools - whether the model can act; a plain question keeps all of its thinking.
 * @returns the limit in characters, or undefined when the model thinks freely.
 */
export function thinkingLimitOf(
  model: Model<Api>, level: ModelThinkingLevel | undefined, limit: number, hasTools: boolean,
): number | undefined {
  if (limit === 0 || !hasTools || !model.reasoning || model.api !== 'openai-completions') return undefined
  if (level === 'off' || (level !== undefined && UNLIMITED_LEVELS.has(level))) return undefined
  // Only this family has been measured to draft whole files in its thinking, and it takes the switch in mid-task.
  const format = (model as Model<'openai-completions'>).compat?.thinkingFormat
  return format === 'deepseek' || (format === undefined && /deepseek/iu.test(`${model.provider} ${model.baseUrl}`)) ? limit : undefined
}

/**
 * Turn thinking off in a request body. The model catalog lists some of these models as unable to answer without
 * thinking, so the adapter would leave the switch out; their providers do accept it.
 * @param payload - the body about to be sent.
 * @returns the body to send instead.
 */
export function withoutThinking(payload: unknown): unknown {
  if (typeof payload !== 'object' || payload === null) return payload
  const { reasoning_effort: _effort, ...body } = payload as Record<string, unknown>
  return { ...body, thinking: { type: 'disabled' } }
}

/**
 * Add the model's own notes to its request.
 * @param context - the request that was stopped.
 * @param notes - its thinking so far.
 * @returns the request to send instead.
 */
export function withNotes(context: Context, notes: string): Context {
  const text = `These are your own notes on the next step so far:\n<notes>\n${notes}\n</notes>\n`
    + 'That is enough planning. Take the next step now: call the tool or give the answer. Settle what is open as you write.'
  return { ...context, messages: [...context.messages, { role: 'user', content: text, timestamp: Date.now() }] }
}

/**
 * Tell a draft of a page or slide from other thinking.
 * @param text - the latest stretch of thinking.
 * @returns whether it is mostly layout, styles and markup.
 */
export function isDraft(text: string): boolean {
  return (text.match(DRAFT_MARK)?.length ?? 0) * 1_000 >= DRAFT_DENSITY * text.length
}

/**
 * Pass a reply on, and continue it with a second request once its thinking has become a draft longer than the limit.
 * @param chunks - the reply to the first request.
 * @param limit - characters of thinking that are always allowed, and the length of the stretch that is looked at.
 * @param act - stops the first request and sends the second, given the thinking so far.
 * @returns one reply: the thinking, then what the model did.
 */
export async function* limitThinking(
  chunks: AsyncIterable<StreamChunk>, limit: number, act: (notes: string) => AsyncIterable<StreamChunk>,
): AsyncGenerator<StreamChunk> {
  const first = chunks[Symbol.asyncIterator]()
  let ended = false
  let notes = ''
  let look = limit
  try {
    while (true) {
      const next = await first.next()
      if (next.done === true) {
        ended = true
        return
      }
      const chunk = next.value
      yield chunk
      if (chunk.type === 'block-start' && chunk.blockType !== 'reasoning') {
        // The model is acting already, so it finishes undisturbed.
        yield* { [Symbol.asyncIterator]: () => first }
        ended = true
        return
      }
      if (chunk.type !== 'reasoning-delta') continue
      notes += chunk.text
      if (notes.length < look) continue
      look = notes.length + LOOK_EVERY
      if (!isDraft(notes.slice(-limit))) continue
      yield { type: 'block-end', index: chunk.index, block: { type: 'reasoning', text: notes } }
      const thought = Math.ceil(notes.length / CHARS_PER_TOKEN)
      for await (const later of act(notes)) yield continued(later, chunk.index + 1, thought)
      return
    }
  } finally {
    // The stopped request may never settle, so nothing waits for it.
    if (!ended) void first.return?.(undefined).catch((_requestStopped: unknown) => {})
  }
}

/** One chunk of the second reply as part of the first: later block numbers, and usage that includes the thinking. */
function continued(chunk: StreamChunk, offset: number, thought: number): StreamChunk {
  switch (chunk.type) {
    case 'usage': {
      const { outputTokens, reasoningTokens, totalTokens, ...usage } = chunk.usage
      return {
        ...chunk,
        usage: {
          ...usage,
          outputTokens: outputTokens + thought,
          reasoningTokens: (reasoningTokens ?? 0) + thought,
          ...totalTokens === undefined ? {} : { totalTokens: totalTokens + thought },
        },
      }
    }
    case 'finish': {
      // The provider's own message lacks the thinking in front, so it cannot stand for this reply in later requests.
      if (!('replayState' in chunk)) return chunk
      const { replayState: _withoutThinking, ...finish } = chunk
      return finish
    }
    default:
      return 'index' in chunk ? { ...chunk, index: chunk.index + offset } : chunk
  }
}

/**
 * The limit of the next reply. A model that was stopped while it laid something out likes to begin the same plan again.
 * @param context - the request about to be sent.
 * @param limit - the usual limit in characters.
 * @returns a quarter of the limit when one of the last replies was a stopped draft, else the limit.
 */
export function nextLimit(context: Context, limit: number): number {
  const replies = context.messages.filter(message => message.role === 'assistant').slice(-RECENT_REPLIES)
  const stopped = replies.some((reply) => {
    const thought = reply.content.map(block => block.type === 'thinking' ? block.thinking : '').join('')
    return thought.length >= limit && isDraft(thought.slice(-limit))
  })
  return stopped ? Math.ceil(limit / NEXT_SHARE) : limit
}
