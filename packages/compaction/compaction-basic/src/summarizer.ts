/**
 * Default one-shot summarization and durable checkpoint framing.
 *
 * @module @hackdevcode/dsh-compaction-basic/summarizer
 */

import type { Context } from '@hackdevcode/cordis'
import { contentHasImage, BlockAssembler, LlmError } from '@hackdevcode/dsh-llm'
import { deepFreeze } from '@hackdevcode/dsh-util-values'
import type {
  ContentBlock, FinishReason, GenerateOptions, LlmModelReasoningInfo, Message, ReasoningEffortId, RequestMessage, TokenUsage, ToolSchema,
} from '@hackdevcode/dsh-llm'
import type { Agent } from '@hackdevcode/dsh-agent'

interface SummaryConfig {
  readonly summarizationProvider: string
  readonly summarizationModel: string
  readonly maxTokens: number
}

/** Exact provider/model pair that receives one summarization request. */
export type SummaryRoute = Pick<GenerateOptions, 'provider' | 'model'>

/** Tags wrapping the structured summary inside the landed checkpoint node. */
const SUMMARY_OPEN_TAG = '<compacted-summary>'
const SUMMARY_CLOSE_TAG = '</compacted-summary>'

/**
 * The summarization directive, delivered as the FINAL user message after the
 * replayed conversation rather than as a distinct summarizer system prompt.
 * Keeping the conversation's own system prompt, tools, and message prefix in
 * front of it makes the auxiliary call a genuine prefix of the last routed
 * request, so the provider's KV cache is reused instead of invalidated.
 */
const COMPACTION_INSTRUCTION = [
  'You are performing a CONTEXT CHECKPOINT COMPACTION. The conversation above is about to be replaced by what you write now, and the work goes on from it alone. Whatever you leave out is lost.',
  '',
  'Start writing at once. Do not plan, count or draft the checkpoint in your thinking: the time and the space for it are shared with the checkpoint itself. Go through the conversation from its beginning to its end and write each thing under its section as you come to it.',
  '',
  'Be complete rather than short. Keep every fact that could matter later, in its exact spelling: names, paths, commands, addresses, identifiers, numbers, dates, limits, error texts, versions. Something mentioned once in passing counts as much as something discussed at length. Leave out only repetition, contents that can be read again from a file or page, and steps that led nowhere and teach nothing.',
  '',
  'Use these sections, and leave one out only when it would be empty:',
  '',
  '## Goal',
  'What the person wants, and for whom or what. When it changed: the goal now, and what it replaced.',
  '## What the person said',
  'Every instruction, wish, correction, limit, preference and answer, one line each. Mark what was withdrawn or replaced later.',
  '## Facts',
  'Everything learned about the project, its systems, the people and the dates.',
  '## Done',
  'Each finished piece of work: what changed, where, why it was done this way, and how it was checked.',
  '## Decisions and failed attempts',
  'What was chosen over what and why; what was tried and did not work, and why.',
  '## Errors',
  'Each error with its exact text, its cause, and its fix or that it is still open.',
  '## Files and places',
  'Each file, folder, page, branch, account or service that matters, with its role and state.',
  '## State now',
  'Exactly what was in progress at the end: the file, the place in it, the half-finished step, what is still running.',
  '## Next',
  'What remains, in order, with everything promised to the person or found on the way.',
  '',
  'Output only the checkpoint: no greeting, no comment, and do not call any tool.',
  `If the conversation contains an earlier ${SUMMARY_OPEN_TAG} block, carry over everything in it that is still true, in the same detail, and add the newer information.`,
  '',
].join('\n')

/** Opens the person's own words behind the summary; a later checkpoint finds them by it and carries them on. */
export const SAID_OPEN_TAG = '<person-said>'
const SAID_CLOSE_TAG = '</person-said>'

/** How long a summary may think before its first word, when the route can also answer with less reasoning. */
const FIRST_TEXT_MS = 45_000

/** Framing that makes the replacement user message established context. */
const CHECKPOINT_PREAMBLE =
  'This is an automatically generated checkpoint condensing an earlier span of the conversation to free up context. Treat the captured context as established background and build on it without restating it. Continue the task directly from the messages that follow, without acknowledging this checkpoint. Look up what it does not hold with earlier_conversation, if you have that tool.'

/**
 * The replayed conversation surface the summarizer condenses. Reproducing the
 * last routed request's system prompt, tools, and leading messages verbatim
 * lets the auxiliary call reuse the provider's warm prefix cache; the trailing
 * compaction instruction is then the only novel input.
 */
export interface SummarizationInput {
  /** The conversation's tool schemas, reused for prefix-cache alignment; absent when the request carried none. */
  readonly tools?: readonly ToolSchema[]
  /** The derived system head, when present, followed by the shadowed region in surface order. */
  readonly messages: readonly Message[]
}

/** Safe summary content plus the exact auxiliary call envelope recorded with it. */
export type SummaryResult = {
  summary: ContentBlock[]
  provider: string
  model: string
  maxTokens?: number
  /** Provider-reported usage for this summarization request. */
  usage?: TokenUsage
} & (
  | {
    /** Complete provider output before the text-only summary projection. */
    rawOutput: ContentBlock[]
    /** Identifies exactly one call through this context's `ctx.llm.stream()`. */
    llmStreamCall: true
  }
  | {
    /** Optional complete output from an unmarked template, remote, or other summarizer. */
    rawOutput?: ContentBlock[]
    /** An unmarked result does not identify a call through this context's LLM seam. */
    llmStreamCall?: never
  }
)

/**
 * Run the default cache-reusing `ctx.llm.stream()` summarization call: replay
 * the conversation prefix, then append the compaction instruction as the final
 * user message so the provider's warm prefix cache is reused.
 * @param ctx - context providing the LLM service.
 * @param config - resolved backend configuration.
 * @param input - replayed conversation prefix (system, tools, and leading messages) to condense.
 * @param agent - supplies tool history and session id.
 * @param conversation - route used when `config` names no summary target; `undefined` when the conversation has none.
 * @param signal - optional cancellation forwarded to the adapter.
 * @param firstTextMs - how long the first request may think before its first word until a quicker one replaces it.
 * @returns safe text-only summary blocks and the exact call envelope and output.
 */
export async function summarizeWithLlm(
  ctx: Context,
  config: SummaryConfig,
  input: SummarizationInput,
  agent: Agent,
  conversation: SummaryRoute | undefined,
  signal?: AbortSignal,
  firstTextMs: number = FIRST_TEXT_MS,
): Promise<SummaryResult> {
  const configured = config.summarizationProvider.length === 0
    ? undefined
    : { provider: config.summarizationProvider, model: config.summarizationModel }
  const target = configured ?? conversation
  if (target === undefined) {
    throw new Error(
      'no provider/model available for summarization: set both BasicCompactionConfig summarization fields, route one request, or set both AgentOptions fields',
    )
  }

  const messages: RequestMessage[] = [
    ...input.messages,
    deepFreeze({
      role: 'user',
      content: [{ type: 'text', text: COMPACTION_INSTRUCTION }],
    }),
  ]
  // The conversation's own effort keeps the request identical to its steps up to the instruction, so the provider can
  // reuse the cached conversation instead of reading all of it again.
  const routed = agent.session.requestHeader()?.config
  const sessionEffort = routed !== undefined && routed.provider === target.provider && routed.model === target.model
    ? routed.reasoningEffort
    : undefined
  const base: GenerateOptions = {
    provider: target.provider,
    model: target.model,
    ...sessionEffort === undefined ? {} : { reasoningEffort: sessionEffort },
    messages,
    toolHistory: agent.session.toolHistory(),
    ...input.tools === undefined ? {} : { tools: [...input.tools] },
    maxTokens: config.maxTokens,
    sessionId: agent.session.id,
    purpose: 'compaction',
    ...signal === undefined ? {} : { signal },
  }
  const run = async (options: GenerateOptions, onText?: () => void, onFirst?: () => void): Promise<BlockAssembler> => {
    const assembler = new BlockAssembler()
    let first = true
    for await (const chunk of ctx.llm.stream(options)) {
      if (first) onFirst?.()
      first = false
      if (chunk.type === 'text-delta' || (chunk.type === 'block-start' && chunk.blockType === 'text')) onText?.()
      assembler.push(chunk)
    }
    return assembler
  }
  // Hidden reasoning shares the summary's time and output cap. A summary that is still thinking after a while, or was
  // cut off at the cap, is tried once more at the model's least reasoning effort, when that is less than the first used.
  const least = await leastReasoningEffort(ctx, target, sessionEffort, signal)
  const slow = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  let options = base
  let assembler: BlockAssembler | undefined
  try {
    assembler = await run(
      least === undefined ? base : { ...base, signal: signal === undefined ? slow.signal : AbortSignal.any([signal, slow.signal]) },
      () => { clearTimeout(timer) },
      // From the first sign of an answer on: reading a long conversation or waiting in a queue is not thinking.
      () => { if (least !== undefined) timer = setTimeout(() => { slow.abort() }, firstTextMs) },
    )
  } catch (error) {
    if (!slow.signal.aborted || signal?.aborted === true) throw error
  } finally {
    clearTimeout(timer)
  }
  if (least !== undefined && signal?.aborted !== true
    && (assembler === undefined || slow.signal.aborted || assembler.finish.kind === 'max-tokens')) {
    options = { ...base, reasoningEffort: least }
    assembler = await run(options)
  }
  /* v8 ignore next -- a run without a result either threw or was replaced above */
  if (assembler === undefined) throw new Error('summarization produced no result')
  const error = finishError(assembler.finish)
  if (error !== undefined) throw error

  const rawOutput = assembler.blocks()
  const summary = summaryText(rawOutput)
  if (!summary.some(block => block.text.trim().length > 0)) {
    throw new Error('summarization produced no text summary content')
  }
  return {
    summary,
    rawOutput,
    llmStreamCall: true,
    provider: options.provider,
    model: options.model,
    maxTokens: config.maxTokens,
    ...(assembler.usage === undefined ? {} : { usage: assembler.usage }),
  }
}

/**
 * The least reasoning effort a route offers, when it is less than the effort a request without one gets.
 * @param ctx - context providing the LLM service.
 * @param target - the summary route.
 * @param used - the effort the first request names; undefined for the model's default.
 * @param signal - cancellation forwarded to the model lookup.
 * @returns the effort id, or undefined when the route has no lower effort or its metadata cannot be read.
 */
async function leastReasoningEffort(
  ctx: Context, target: SummaryRoute, used: ReasoningEffortId | undefined, signal?: AbortSignal,
): Promise<ReasoningEffortId | undefined> {
  let reasoning: LlmModelReasoningInfo | undefined
  try {
    reasoning = (await ctx.llm.resolveModelInfo(target.provider, target.model, signal)).reasoning
  } catch (error) {
    // Without metadata there is no known lower effort; the truncated summary fails as before.
    void error
    return undefined
  }
  const least = reasoning?.efforts[0]?.id
  return least === undefined || least === (used ?? reasoning?.defaultEffort) ? undefined : least
}

/**
 * Wrap raw summary blocks in the durable checkpoint framing.
 * @param summary - safe text-only model output.
 * @param said - the person's own messages from the condensed span, already formatted; empty for none.
 * @returns content for the synthesized replacement user message.
 */
export function frameSummary(summary: readonly ContentBlock[], said = ''): ContentBlock[] {
  return [
    { type: 'text', text: `${CHECKPOINT_PREAMBLE}\n\n${SUMMARY_OPEN_TAG}` },
    ...summary,
    { type: 'text', text: SUMMARY_CLOSE_TAG },
    ...said === '' ? [] : [{
      type: 'text' as const,
      text: `${SAID_OPEN_TAG}\nThe person's own messages from that span, word for word, oldest first. They were answered or are covered above; `
        + `they are here for their exact wording.\n${said}\n${SAID_CLOSE_TAG}`,
    }],
  ]
}

/** Map a terminal summarization finish to its fail-closed error. */
function finishError(finish: FinishReason): Error | undefined {
  switch (finish.kind) {
    case 'error':
    case 'aborted': {
      return LlmError.fromFailure(finish.failure)
    }
    case 'max-tokens': {
      const error = new Error('summarization truncated at the token cap (incomplete checkpoint)') as Error & { code?: string }
      error.code = 'MAX_TOKENS'
      return error
    }
    default:
      return undefined
  }
}

/** Reject visual output and keep only text before synthesizing a user message. */
function summaryText(
  blocks: readonly ContentBlock[],
): Array<Extract<ContentBlock, { type: 'text' }>> {
  if (contentHasImage(blocks)) {
    throw new LlmError('compaction summary cannot contain image output', 'UNSUPPORTED_CONTENT')
  }
  return blocks.filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
}
