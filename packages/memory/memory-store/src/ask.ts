/**
 * One short background question to the model a Session uses, outside its conversation and at the lowest effort.
 * @module @hackdevcode/dsh-memory-store/ask
 */

import type { Context } from '@hackdevcode/cordis'
import { BlockAssembler, LlmError, type LlmRequestPurpose, type UserMessage } from '@hackdevcode/dsh-llm'
import { extractTextContent } from '@hackdevcode/dsh-llm/message'
import type { Session } from '@hackdevcode/dsh-session'

/** What a background question needs of a conversation: its id and the model it used last. */
export interface Conversation {
  readonly id: Session['id']
  /** The last request, whose model answers. */
  requestHeader(): { readonly config: { readonly provider: string; readonly model: string } } | undefined
}

/** One background question. */
export interface ModelQuestion {
  readonly system: string
  readonly message: UserMessage
  readonly purpose: LlmRequestPurpose
  readonly maxTokens: number
  readonly signal: AbortSignal
}

/**
 * Ask the model of a conversation.
 * @param ctx - context with the `llm` service.
 * @param session - the conversation whose model answers.
 * @param question - what to ask.
 * @returns the answer, or undefined when the Session has no model yet or the answer was cut short.
 * @throws LlmError when the call failed.
 */
export async function askModel(ctx: Context, session: Conversation, question: ModelQuestion): Promise<string | undefined> {
  const route = session.requestHeader()?.config
  if (route === undefined) return undefined
  const config = { provider: route.provider, model: route.model, maxTokens: question.maxTokens }
  const call = await ctx.llm.prepareCall(config, question.signal, (controls, model) => {
    const effort = model.reasoning?.efforts[0]?.id
    return { ...controls, ...effort === undefined ? {} : { reasoningEffort: effort } }
  })
  const assembler = new BlockAssembler()
  for await (const chunk of call.stream({
    ...call.config, system: question.system, signal: question.signal, sessionId: session.id, purpose: question.purpose,
    messages: [question.message],
  })) assembler.push(chunk)
  const { finish } = assembler
  // A failed call ends its stream with the failure: it is no empty answer, and the caller may try again later.
  if (finish.kind === 'error' || finish.kind === 'aborted') throw new LlmError(finish.failure.message, finish.failure.code)
  return finish.kind === 'stop' ? extractTextContent(assembler.blocks(), { separator: ' ' }) : undefined
}

/**
 * The JSON object in a model's answer.
 * @param text - the answer, with or without words around the object.
 * @returns the object, or undefined when there is none.
 */
export function answeredObject(text: string): Readonly<Record<string, unknown>> | undefined {
  const start = text.indexOf('{'), end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return undefined
  try {
    const value: unknown = JSON.parse(text.slice(start, end + 1))
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
  } catch (_notJson) {
    // An answer that is not the JSON asked for holds nothing usable.
    return undefined
  }
}
