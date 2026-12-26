/**
 * Lets the model look up what compaction took out of its view. A checkpoint retells the conversation; the session log
 * still holds every message and the full tool results, so an exact line can be fetched instead of guessed.
 * @module @hackdevcode/dsh-tool-earlier-conversation
 */

import type { Context } from '@hackdevcode/cordis'
import { defineTool, ToolArgsError } from '@hackdevcode/dsh-tools'
import { earlierItems, readItem, searchItems, TOOL_NAME } from './search.ts'

/** Cordis plugin identity. */
export const name = 'tool-earlier-conversation'
/** Services the tool registers with. */
export const inject = ['tools']

/**
 * Register the lookup for every agent that receives tools from this scope.
 * @param ctx - scoped context of the registration.
 */
export function apply(ctx: Context): void {
  ctx.tools.register(defineTool({
    name: TOOL_NAME,
    host: 'independent',
    description: 'Look up exact earlier messages, tool calls and tool results of this conversation that are no longer in view, because they were condensed '
      + 'into a <compacted-summary> or cut at "[... tool result middle pruned ...]". Give "query" to search, or "item" to read one of the found items in full.',
    parameters: {
      query: { type: 'string', description: 'A few telling words, such as a file name, an error code or a phrase in quotes. Items with more of them come first.' },
      skip: { type: 'integer', description: 'With "query": how many of the best items to pass over, to see the next ones.' },
      item: { type: 'integer', description: 'The number of a found item to read.' },
      from: { type: 'integer', description: 'With "item": the character to go on reading from. 0 by default.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string', required: true } } },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    isConcurrencySafe: () => true,
    execute: async (args, exec) => {
      const query = args.query?.trim() ?? ''
      if (args.item === undefined && query === '') throw new ToolArgsError(['give "query" to search or "item" to read'])
      if (exec.agent === undefined) return { text: 'There is no conversation to look into.' }
      const { session } = exec.agent
      const items = earlierItems(await session.readEvents())
      exec.signal.throwIfAborted()
      // What the model can still read would only push the condensed items out of a short list.
      const inView = new Set<number>(session.surface.nodes)
      const text = args.item === undefined
        ? searchItems(items.filter(({ seq }) => !inView.has(seq)), query, args.skip ?? 0)
        : readItem(items, args.item, args.from ?? 0)
      return { text: text.toWellFormed() }
    },
    presentCall: args => ({ card: 'generic', title: 'Look up earlier conversation', kind: 'search', rawInput: args }),
  }))
}
