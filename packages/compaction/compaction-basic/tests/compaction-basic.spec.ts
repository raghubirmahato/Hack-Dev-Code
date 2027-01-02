import { afterEach, beforeEach, describe, expect, expectTypeOf, it, onTestFinished, vi } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import type { AttachmentId } from '@hackdevcode/dsh-attachment/types'
import BasicCompactionEngine from '@hackdevcode/dsh-compaction-basic'
import type { BasicCompactionConfig } from '@hackdevcode/dsh-compaction-basic'
import { selectCompactableRange } from '@hackdevcode/dsh-compaction-basic/src/region.ts'
import { answeredRouteProjectionDefinition } from '@hackdevcode/dsh-compaction-basic/src/answered-route.ts'
import { frameSummary, summarizeWithLlm } from '@hackdevcode/dsh-compaction-basic/src/summarizer.ts'
import type { SummarizationInput, SummaryResult } from '@hackdevcode/dsh-compaction-basic/src/summarizer.ts'
import { brandString } from '@hackdevcode/dsh-brand'
import type { CompactionId } from '@hackdevcode/dsh-compaction/types'
import { toolPairingBalancedAfter, toolPairingBalancedBefore } from '@hackdevcode/dsh-compaction'
import {
  resolveCompactSpec,
  resolveConfig,
  resolveTargetPolicy,
} from '@hackdevcode/dsh-compaction-basic/src/config.ts'
import type { CompactionResult } from '@hackdevcode/dsh-compaction'
import LlmRuntime, { createUserMessage, type ToolCallId, CONTEXT_WINDOW_EXCEEDED_CODE, createSystemMessage, createToolResultMessage, LlmAdapter , createMessage } from '@hackdevcode/dsh-llm'
import type { ContextFormed, ReasoningEffortId } from '@hackdevcode/dsh-llm'
import type {
  ContentBlock,
  GenerateOptions,
  LlmFailure,
  LlmCallConfig,
  LlmResolvedModelInfo,
  Message,
  StreamChunk,
  TokenUsage,
} from '@hackdevcode/dsh-llm'
import { type SessionId, SessionLogOffset, SessionSeq } from '@hackdevcode/dsh-session'
import type { Session as SessionInterface } from '@hackdevcode/dsh-session'
import SessionStore, { Session } from '@hackdevcode/dsh-session-store'
import PersistedSessionDataService from '@hackdevcode/dsh-session-data-persisted'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import TokenMeter from '@hackdevcode/dsh-token-meter'
import { agentEvents, type Agent, type RequestFinishAction } from '@hackdevcode/dsh-agent'
import ToolResultPruner from '@hackdevcode/dsh-compaction-tool-result-pruner'
import { checkpointRowsOf, createDetachedSession, createUnpublishedSession, MemorySessionDataService } from '@hackdevcode/dsh-agent-loop-testkit'
import type { CheckpointRows } from '@hackdevcode/dsh-agent-loop-testkit'

declare module '@hackdevcode/dsh-llm/types' {
  interface MessageSourceMap {
    'test': { kind: 'test' } & ContextFormed
  }
}

const SIGNAL = new AbortController().signal
const MODEL = 'test-model'

class ContextAdapter extends LlmAdapter {
  constructor(private readonly contextWindow: number) {
    super()
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({
      provider,
      id: model,
      name: model,
      context: { contextWindow: this.contextWindow },
    })
  }

  override async * stream(): AsyncIterable<StreamChunk> {
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

class RoutedContextAdapter extends LlmAdapter {
  constructor(private readonly windows: Readonly<Record<string, number>>) {
    super()
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    const contextWindow = this.windows[provider]
    return Promise.resolve({
      provider,
      id: model,
      name: model,
      ...contextWindow === undefined ? {} : { context: { contextWindow } },
    })
  }

  override async * stream(): AsyncIterable<StreamChunk> {
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

function createContext(contextWindow = 1_000): Context {
  const ctx = new Context()
  void new LlmRuntime(ctx)
  // The registry is a required injection of TokenMeter (its three
  // projection units register in the constructor); mount it synchronously.
  new PersistedSessionDataService(ctx)
  new SessionStore(ctx)
  new SessionProjectionRegistry(ctx)
  void new TokenMeter(ctx)
  ctx.llm.registerAdapter([MODEL, 'actual', 'unlisted-provider'], new ContextAdapter(contextWindow))
  return ctx
}

function agent(session: SessionInterface, model?: string): Agent {
  return {
    session,
    options: model === undefined ? {} : { provider: model, model },
  } as Agent
}

/** Flatten every text fragment the summarizer received across all messages. */
function summarizedText(input: SummarizationInput): string {
  return input.messages.flatMap(message => message.content)
    .map(block => block.type === 'text' ? block.text : '')
    .join('\n')
}

/** A minimal replayed prefix carrying one user message of the given text. */
function promptInput(text: string): SummarizationInput {
  return { messages: [createUserMessage({
    content: [{ type: 'text', text }],
    source: { kind: 'test' },
  })] }
}

/** The model's next message, after which it has seen every result before it. */
function answered(session: Session, turn: number): void {
  session.append('step/start', { turn, step: 2 })
  session.append('assistant/message', {
    stream: [], turn, step: 2,
    message: createMessage({ role: 'assistant', content: [{ type: 'text', text: 'ok' }], source: { kind: 'model', provider: MODEL, model: MODEL } }),
  }, { surfaceOp: 'append' })
  session.append('step/end', { turn, step: 2 })
}

/**
 * Closed two-message turns followed by one open turn for durable compaction events.
 * A `system` text puts a `system/message` at surface node 0 before turn 1's user message.
 */
async function conversation(ctx: Context, turns = 4, text = 'fixture '.repeat(40).trim(), system?: string): Promise<Session> {
  const session = await createDetachedSession(ctx, { id: brandString<SessionId>(`conversation-${turns}`) })
  for (let turn = 1; turn <= turns; turn += 1) {
    session.append('turn/start', { turn })
    if (turn === 1 && system !== undefined) {
      session.append('system/message', {
        turn,
        step: 1,
        message: createSystemMessage(system),
      }, { surfaceOp: 'append' })
    }
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: `${text} user ${turn}` }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('step/start', { turn, step: 1 })
    if (turn === 1) {
      session.append('request/header', {
        header: { config: { provider: MODEL, model: MODEL } },
        reason: 'initial',
      })
    }
    session.append('assistant/message', {
      stream: [],
      turn,
      step: 1,
      message: createMessage({
        role: 'assistant',
        content: [{ type: 'text', text: `${text} assistant ${turn}` }],
        source: {
          kind: 'model',
          ...{ provider: MODEL, model: MODEL },
        },
      }),
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn, step: 1 })
    session.append('turn/end', { turn, reason: { kind: 'completed' } })
  }
  session.append('turn/start', {
    turn: turns + 1,
  })
  return session
}

async function toolConversation(ctx: Context, seen = true): Promise<Session> {
  const session = await createDetachedSession(ctx, { id: brandString<SessionId>('tools') })
  for (let turn = 1; turn <= 3; turn += 1) {
    const callId = brandString<ToolCallId>(`call-${turn}`)
    session.append('turn/start', { turn })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: `request ${turn} `.repeat(300) }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('step/start', { turn, step: 1 })
    if (turn === 1) {
      session.append('request/header', {
        header: { config: { provider: MODEL, model: MODEL } },
        reason: 'initial',
      })
    }
    session.append('assistant/message', {
      stream: [],
      turn,
      step: 1,
      message: createMessage({
        role: 'assistant',
        content: [
          { type: 'text', text: `calling ${turn} `.repeat(300) },
          { type: 'tool-call', id: callId, name: 'read', arguments: '{}' },
        ],
        source: {
          kind: 'model',
          ...{ provider: MODEL, model: MODEL },
        },
      }),
    }, { surfaceOp: 'append' })
    session.append('tool/call', { turn, step: 1, callId, name: 'read', arguments: '{}' })
    session.append('tool/result', {
      turn,
      step: 1,
      message: createToolResultMessage({
        callId,
        content: [{ type: 'text', text: `result ${turn} `.repeat(300) }],
        isError: false,
      }),
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn, step: 1 })
    if (turn === 3 && seen) answered(session, turn)
    session.append('turn/end', { turn, reason: { kind: 'completed' } })
  }
  session.append('turn/start', { turn: 4 })
  return session
}

/** One closed routed tool step followed by an open turn for rewrite events. */
async function oversizedToolResult(ctx: Context, chars = 3_000, withCompactablePrompt = false, seen = false): Promise<Session> {
  const session = await createDetachedSession(ctx, { id: brandString<SessionId>(`oversized-tool-${chars}`) })
  const callId = brandString<ToolCallId>('oversized')
  session.append('turn/start', { turn: 1 })
  if (withCompactablePrompt) {
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'older history '.repeat(200) }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
  }
  session.append('step/start', { turn: 1, step: 1 })
  session.append('request/header', {
    header: { config: { provider: MODEL, model: MODEL } },
    reason: 'initial',
  })
  session.append('assistant/message', {
    stream: [],
    turn: 1,
    step: 1,
    message: createMessage({
      role: 'assistant',
      content: [{ type: 'tool-call', id: callId, name: 'bash', arguments: '{}' }],
      source: {
        kind: 'model',
        ...{ provider: MODEL, model: MODEL },
      },
    }),
  }, { surfaceOp: 'append' })
  session.append('tool/call', { turn: 1, step: 1, callId, name: 'bash', arguments: '{}' })
  session.append('tool/result', {
    turn: 1,
    step: 1,
    message: createToolResultMessage({
      callId,
      content: [{ type: 'text', text: 'X'.repeat(chars) }],
      isError: false,
    }),
    meta: { presentation: 'preserved' },
  }, { surfaceOp: 'append' })
  session.append('step/end', { turn: 1, step: 1 })
  if (seen) answered(session, 1)
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  session.append('turn/start', { turn: 2 })
  return session
}

class TestCompactionEngine extends BasicCompactionEngine {
  summary: ContentBlock[] = [{ type: 'text', text: 'small checkpoint' }]
  rawOutput: ContentBlock[] | undefined
  usage: TokenUsage | undefined
  summaryProvider = 'summary-provider'
  summaryModel = 'summary-model'
  error: unknown
  mutateDuringSummary: (() => void) | undefined
  calls: Array<{ input: SummarizationInput; signal: AbortSignal | undefined }> = []

  override async summarize(
    input: SummarizationInput,
    _agent: Agent,
    signal?: AbortSignal,
  ): Promise<{
    summary: ContentBlock[]
    rawOutput?: ContentBlock[]
    provider: string
    model: string
    maxTokens?: number
    usage?: TokenUsage
  }> {
    this.calls.push({ input, signal })
    this.mutateDuringSummary?.()
    if (this.error !== undefined) throw this.error
    return {
      summary: this.summary,
      ...this.rawOutput === undefined ? {} : { rawOutput: this.rawOutput },
      provider: this.summaryProvider,
      model: this.summaryModel,
      maxTokens: 123,
      ...this.usage === undefined ? {} : { usage: this.usage },
    }
  }
}

/** The context of the test under way: the engine composition, whose provider creates every Session the test reads. */
let fixtureCtx!: Context
beforeEach(() => {
  fixtureCtx = createContext()
})
afterEach(async () => {
  await fixtureCtx.fiber.dispose()
})

function service(
  config: BasicCompactionConfig = { auto: false },
  ctx = fixtureCtx,
): TestCompactionEngine {
  return new TestCompactionEngine(ctx, { headroomTokens: 0, maxTokens: 8192, ...config })
}

async function compactIfNeeded(
  compact: BasicCompactionEngine,
  session: Session,
  trigger: 'pressure' | 'context-overflow' = 'pressure',
  model: string | undefined = MODEL,
): Promise<CompactionResult | null> {
  return compact.compactIfNeeded(agent(session, model), trigger, SIGNAL)
}

describe('compact configuration and defaults', () => {
  it('uses low-friction service-wide defaults', () => {
    const resolved = resolveConfig({})

    expect(resolved).toEqual({
      thresholdRatio: 0.8,
      maxThresholdTokens: 400_000,
      headroomTokens: 32_768,
      retainRatio: 0.16,
      summarizationProvider: '',
      summarizationModel: '',
      maxTokens: 32_768,
      compactionRetries: 1,
      maxOverflowRetries: 1,
      modelPolicies: [],
      auto: true,
    })
    expect(Object.isFrozen(resolved)).toBe(true)
  })

  it('defaults summary generation to headroom and preserves explicit caps', () => {
    const target = { provider: MODEL, model: MODEL }
    expect(resolveConfig({ headroomTokens: 16_384 }).maxTokens).toBe(16_384)
    expect(resolveConfig({ headroomTokens: 0, maxTokens: 32 }).maxTokens).toBe(32)
    expect(resolveTargetPolicy(resolveConfig({
      modelPolicies: [{ ...target, headroomTokens: 16_384 }],
    }), target).maxTokens).toBe(16_384)
    expect(resolveTargetPolicy(resolveConfig({
      maxTokens: 512,
      modelPolicies: [{ ...target, headroomTokens: 0 }],
    }), target).maxTokens).toBe(512)
    expect(resolveTargetPolicy(resolveConfig({
      maxTokens: 512,
      modelPolicies: [{ ...target, headroomTokens: 0, maxTokens: 32 }],
    }), target).maxTokens).toBe(32)
  })

  it('rejects a zero summary cap inherited from headroom', () => {
    expect(() => resolveConfig({ headroomTokens: 0 })).toThrow(/maxTokens.*positive integer/)
    expect(() => resolveConfig({
      modelPolicies: [{ provider: MODEL, model: MODEL, headroomTokens: 0 }],
    })).toThrow(/modelPolicies\[0\].maxTokens.*positive integer/)
  })

  it('resolves threshold and retention overrides independently', () => {
    const thresholdOnly = resolveConfig({
      thresholdRatio: 0.5,
    })
    expect(thresholdOnly).toMatchObject({
      thresholdRatio: 0.5,
      retainRatio: 0.16,
    })

    const retentionOnly = resolveConfig({
      retainTokens: 70,
    })
    expect(retentionOnly).toMatchObject({
      thresholdRatio: 0.8,
      retainTokens: 70,
    })
    expect(retentionOnly).not.toHaveProperty('retainRatio')
  })

  it('merges exact provider/model policy overrides and scales ratios per model', () => {
    const config = resolveConfig({
      headroomTokens: 0,
      maxTokens: 8192,
      thresholdRatio: 0.8,
      retainRatio: 0.1,
      modelPolicies: [{
        provider: 'small-provider',
        model: 'shared-id',
        thresholdRatio: 0.5,
        headroomTokens: 600,
        retainTokens: 120,
      }],
    })
    const small = resolveTargetPolicy(config, {
      provider: 'small-provider',
      model: 'shared-id',
    })
    const otherProvider = resolveTargetPolicy(config, {
      provider: 'large-provider',
      model: 'shared-id',
    })

    expect(resolveCompactSpec(small, 1_000, 0)).toMatchObject({
      thresholdTokens: 400,
      retainTokens: 120,
    })
    expect(resolveCompactSpec(otherProvider, 2_000, 0)).toMatchObject({
      thresholdTokens: 1_600,
      retainTokens: 200,
    })

    const ratioOverride = resolveTargetPolicy(resolveConfig({
      headroomTokens: 0,
      maxTokens: 8192,
      retainTokens: 200,
      modelPolicies: [{
        provider: 'ratio-provider',
        model: 'ratio-model',
        thresholdRatio: 0.6,
        retainRatio: 0.2,
        summarizationProvider: 'summary-provider',
        summarizationModel: 'summary-model',
        maxTokens: 512,
        compactionRetries: 2,
        maxOverflowRetries: 3,
      }],
    }), { provider: 'ratio-provider', model: 'ratio-model' })
    expect(resolveCompactSpec(ratioOverride, 2_000, 0)).toMatchObject({
      thresholdTokens: 1_200,
      retainTokens: 400,
      summarizationProvider: 'summary-provider',
      summarizationModel: 'summary-model',
      maxTokens: 512,
      compactionRetries: 2,
      maxOverflowRetries: 3,
    })
  })

  it.each([
    [1_048_576, 256_000, 759_808, 126_812],
    [1_000_000, 0, 800_000, 160_000],
    [1_000_000, 100_000, 800_000, 144_000],
    [1_000_000, 134_464, 800_000, 138_485],
    [1_000_000, 256_000, 711_232, 119_040],
  ])('reserves 32K headroom in window %i with output cap %i', (window, output, threshold, retained) => {
    // Without the threshold ceiling, so the window fraction and the headroom decide alone.
    const policy = resolveTargetPolicy(resolveConfig({ maxThresholdTokens: window }), { provider: MODEL, model: MODEL })

    expect(resolveCompactSpec(policy, window, output)).toMatchObject({
      contextWindow: window,
      thresholdTokens: threshold,
      retainTokens: retained,
    })
  })

  it('caps the threshold of a very large window and shrinks the retained tail with it', () => {
    const policy = resolveTargetPolicy(resolveConfig({}), { provider: MODEL, model: MODEL })
    const spec = resolveCompactSpec(policy, 1_000_000, 0)
    expect(spec.thresholdTokens).toBe(400_000)
    // The tail keeps its 0.16 / 0.8 share of the threshold.
    expect(spec.retainTokens).toBe(80_000)
    // A small window is limited by its headroom, not the ceiling.
    expect(resolveCompactSpec(policy, 128_000, 0).thresholdTokens).toBe(96_000)
    expect(resolveCompactSpec(policy, 65_536, 0).thresholdTokens).toBe(49_152)
    // A 200K model with a 64K answer keeps more than half of its window for the conversation.
    expect(resolveCompactSpec(policy, 200_000, 64_000).thresholdTokens).toBe(103_232)
    const perModel = resolveTargetPolicy(resolveConfig({
      modelPolicies: [{ provider: MODEL, model: MODEL, maxThresholdTokens: 500_000 }],
    }), { provider: MODEL, model: MODEL })
    expect(resolveCompactSpec(perModel, 1_000_000, 0).thresholdTokens).toBe(500_000)
    expect(() => resolveConfig({ maxThresholdTokens: 0 })).toThrow(/maxThresholdTokens/)
  })
  it.each([500, 501])('rejects headroom %i that exhausts the remaining capacity', (headroomTokens) => {
    const policy = resolveTargetPolicy(resolveConfig({ headroomTokens }), { provider: MODEL, model: MODEL })
    expect(() => resolveCompactSpec(policy, 1_000, 500))
      .toThrow(/headroom tokens.*leaving no pressure budget/)
  })

  it('rejects ratio retention that reaches the headroom-limited threshold', () => {
    const policy = resolveTargetPolicy(resolveConfig({ headroomTokens: 420 }), { provider: MODEL, model: MODEL })
    expect(() => resolveCompactSpec(policy, 1_000, 500))
      .toThrow(/retainTokens \(80\) must be less than threshold tokens 80/)
  })

  it('rejects a reserve that leaves no message budget or is not a count', () => {
    const policy = resolveTargetPolicy(resolveConfig({}), { provider: MODEL, model: MODEL })

    expect(() => resolveCompactSpec(policy, 1_000, 1_000))
      .toThrow(/reserves 1000 completion tokens.*leaving no message budget/)
    expect(() => resolveCompactSpec(policy, 1_000, 1_500))
      .toThrow(/leaving no message budget/)
    expect(() => resolveCompactSpec(policy, 1_000, -1))
      .toThrow(/reservedCompletionTokens \(-1\) must be a non-negative integer/)
    expect(() => resolveCompactSpec(policy, 1_000, 1.5))
      .toThrow(/reservedCompletionTokens \(1.5\) must be a non-negative integer/)
  })

  it('inherits, clears, and replaces the summarization target as a pair', () => {
    const config = resolveConfig({
      summarizationProvider: 'default-provider',
      summarizationModel: 'default-model',
      modelPolicies: [
        { provider: 'inherit-provider', model: MODEL },
        {
          provider: 'clear-provider',
          model: MODEL,
          summarizationProvider: '',
          summarizationModel: '',
        },
        {
          provider: 'replace-provider',
          model: MODEL,
          summarizationProvider: 'replacement-provider',
          summarizationModel: 'replacement-model',
        },
      ],
    })

    expect(resolveTargetPolicy(config, { provider: 'inherit-provider', model: MODEL }))
      .toMatchObject({
        summarizationProvider: 'default-provider',
        summarizationModel: 'default-model',
      })
    expect(resolveTargetPolicy(config, { provider: 'clear-provider', model: MODEL }))
      .toMatchObject({ summarizationProvider: '', summarizationModel: '' })
    expect(resolveTargetPolicy(config, { provider: 'replace-provider', model: MODEL }))
      .toMatchObject({
        summarizationProvider: 'replacement-provider',
        summarizationModel: 'replacement-model',
      })
  })

  it('validates common values and pressure-policy invariants', () => {
    const bad = [
      [{ maxTokens: 0 }, /maxTokens/],
      [{ headroomTokens: -1 }, /headroomTokens.*non-negative integer/],
      [{ headroomTokens: 0.5 }, /headroomTokens.*non-negative integer/],
      [{ headroomTokens: '65536' }, /headroomTokens.*non-negative integer/],
      [{ modelPolicies: [{ provider: MODEL, model: MODEL, headroomTokens: -1 }] }, /headroomTokens.*non-negative integer/],
      [{ compactionRetries: -1 }, /compactionRetries/],
      [{ maxOverflowRetries: -1 }, /maxOverflowRetries/],
      [{ auto: 'yes' }, /auto must be a boolean/],
      [{ summarizationProvider: 1 }, /summarizationProvider must be a string/],
      [{ summarizationModel: 1 }, /summarizationModel must be a string/],
      [{ summarizationProvider: MODEL }, /must be set together/],
      [{ summarizationModel: MODEL }, /must be set together/],
      [{ summarizationProvider: '' }, /must be set together/],
      [{ summarizationModel: '' }, /must be set together/],
      [{ thresholdRatio: 0 }, /number in \(0, 1\]/],
      [{ thresholdRatio: 1.1 }, /number in \(0, 1\]/],
      [{ retainRatio: 0.9 }, /retainRatio \(0.9\) must be less than the resolved thresholdRatio \(0.8\)/],
      [{ thresholdRatio: 0.1 }, /retainRatio \(0.16\) must be less than the resolved thresholdRatio \(0.1\)/],
      [{ retainTokens: -1 }, /non-negative integer/],
      [{ retainRatio: 0.2, retainTokens: 100 }, /mutually exclusive/],
      [{ modelPolicies: {} }, /modelPolicies must be an array/],
      [{ modelPolicies: [1] }, /modelPolicies\[0\] must be an object/],
      [{ modelPolicies: [null] }, /modelPolicies\[0\] must be an object/],
      [{ modelPolicies: [[]] }, /modelPolicies\[0\] must be an object/],
      [{ modelPolicies: [{ provider: 1, model: MODEL }] }, /provider must be a non-empty string/],
      [{ modelPolicies: [{ provider: '', model: MODEL }] }, /provider must be a non-empty string/],
      [{ modelPolicies: [{ provider: MODEL, model: 1 }] }, /model must be a non-empty string/],
      [{ modelPolicies: [{ provider: MODEL, model: '' }] }, /model must be a non-empty string/],
      [{ modelPolicies: [{ provider: MODEL, model: MODEL, summarizationProvider: 1 }] }, /summarizationProvider must be a string/],
      [{
        summarizationProvider: 'default-provider',
        summarizationModel: 'default-model',
        modelPolicies: [{ provider: MODEL, model: MODEL, summarizationModel: '' }],
      }, /modelPolicies\[0\].*must be set together/],
      [{
        summarizationProvider: 'default-provider',
        summarizationModel: 'default-model',
        modelPolicies: [{ provider: MODEL, model: MODEL, summarizationProvider: '' }],
      }, /modelPolicies\[0\].*must be set together/],
      [{ modelPolicies: [{ provider: MODEL, model: MODEL, retainRatio: 0.2, retainTokens: 100 }] }, /mutually exclusive/],
      [
        { modelPolicies: [{ provider: MODEL, model: MODEL, thresholdRatio: 0.1 }] },
        /modelPolicies\[0\]: retainRatio \(0.16\).*thresholdRatio \(0.1\)/,
      ],
      [
        { modelPolicies: [{ provider: MODEL, model: MODEL, retainRatio: 0.9 }] },
        /modelPolicies\[0\]: retainRatio \(0.9\).*thresholdRatio \(0.8\)/,
      ],
      [{ modelPolicies: [{ provider: MODEL, model: MODEL }, { provider: MODEL, model: MODEL }] }, /duplicate model policy/],
      [{ models: { [MODEL]: { retainTokens: 10 } } }, /BasicCompactionConfig: unknown key "models"/],
      [{ thresholdRato: 0.5 }, /BasicCompactionConfig: unknown key "thresholdRato"/],
    ] as Array<[unknown, RegExp]>

    for (const [config, pattern] of bad) {
      expect(() => resolveConfig(config as BasicCompactionConfig)).toThrow(pattern)
    }

    const invalidPressure = resolveTargetPolicy(resolveConfig({
      headroomTokens: 0,
      maxTokens: 8192,
      thresholdRatio: 0.5,
      retainTokens: 500,
    }), { provider: MODEL, model: MODEL })
    expect(() => resolveCompactSpec(invalidPressure, 1_000, 0)).toThrow(/less than threshold/)
    expect(() => resolveCompactSpec(invalidPressure, 1.5, 0)).toThrow(/positive integer/)
    expect(() => resolveCompactSpec(invalidPressure, 0, 0)).toThrow(/positive integer/)
  })

})

describe('pressure measurement and retention', () => {

  const compactConfig: BasicCompactionConfig = {
    auto: false,
    thresholdRatio: 0.5,
    retainTokens: 180,
  }

  it('skips when no durable routed model exists instead of using AgentOptions fallback', async () => {
    const compact = service(compactConfig)
    const session = await createDetachedSession(fixtureCtx, { id: brandString<SessionId>('headerless') })
    session.append('turn/start', { turn: 1 })
    await expect(compact.compactIfNeeded(agent(session, MODEL), 'pressure', SIGNAL))
      .resolves.toBeNull()
    expect(compact.calls).toHaveLength(0)
  })

  it('meters an unlisted model when its provider adapter supplies context metadata', async () => {
    const compact = service(compactConfig)
    const session = await conversation(fixtureCtx)
    session.append('request/header', {
      header: { config: { provider: 'unlisted-provider', model: 'unlisted-model' } },
      reason: 'resume',
    })
    await expect(compactIfNeeded(compact, session))
      .resolves.not.toBeNull()
  })

  it('forwards turn cancellation to proactive model metadata resolution', async () => {
    const ctx = createContext()
    const resolveModelInfo = vi.spyOn(ctx.llm, 'resolveModelInfo')
    const compact = service(compactConfig, ctx)
    const session = await conversation(ctx)
    const signal = new AbortController().signal

    await expect(compact.compactIfNeeded(agent(session, MODEL), 'pressure', signal))
      .resolves.not.toBeNull()
    expect(resolveModelInfo).toHaveBeenCalledWith(MODEL, MODEL, signal)
  })

  it('re-resolves capacity after a same-model-id provider switch in one session', async () => {
    const ctx = new Context()
    void new LlmRuntime(ctx)
    new PersistedSessionDataService(ctx)
    new SessionStore(ctx)
    new SessionProjectionRegistry(ctx)
    void new TokenMeter(ctx)
    ctx.llm.registerAdapter(['large', 'small'], new RoutedContextAdapter({
      large: 10_000,
      small: 1_000,
    }))
    const compact = service({
      auto: false,
      thresholdRatio: 0.5,
      retainRatio: 0.1,
    }, ctx)
    const session = await conversation(ctx, 4)
    session.append('request/header', {
      header: { config: { provider: 'large', model: 'shared-id' } },
      reason: 'resume',
    })
    await expect(compactIfNeeded(compact, session)).resolves.toBeNull()

    session.append('request/header', {
      header: { config: { provider: 'small', model: 'shared-id' } },
      reason: 'change',
    })
    await expect(compactIfNeeded(compact, session)).resolves.not.toBeNull()
  })

  it('gates pressure on the reserve the routed envelope records', async () => {
    const ctx = createContext(1_000)
    const compact = service({ auto: false, thresholdRatio: 0.8, retainRatio: 0.1 }, ctx)
    const session = await conversation(ctx, 4)
    const measured = ctx.tokenMeter.measure(session).totalTokens

    // Premise: the measured pressure stays below 80% of the whole window, so the
    // gate the reserve-free deployment uses stays closed.
    expect(measured).toBeLessThan(800)
    await expect(compactIfNeeded(compact, session)).resolves.toBeNull()

    // The output reservation lowers the threshold below the measured history.
    const maxTokens = 1_000 - measured + 1
    session.append('request/header', {
      header: { config: { provider: MODEL, model: MODEL, maxTokens } },
      reason: 'change',
    })
    await expect(compactIfNeeded(compact, session)).resolves.not.toBeNull()
  })

  it('falls back to the adapter request cap when the envelope records no reserve', async () => {
    const ctx = createContext(1_000)
    const compact = service({ auto: false, thresholdRatio: 0.8, retainRatio: 0.1 }, ctx)
    const session = await conversation(ctx, 4)
    const measured = ctx.tokenMeter.measure(session).totalTokens
    expect(measured).toBeLessThan(800)

    vi.spyOn(ctx.llm, 'resolveModelInfo').mockImplementation((provider, model) => Promise.resolve({
      provider,
      id: model,
      name: model,
      context: { contextWindow: 1_000 },
      defaultMaxTokens: 1_000 - measured + 1,
    }))

    await expect(compactIfNeeded(compact, session)).resolves.not.toBeNull()
  })

  it('requires capacity only for proactive pressure, not provider-confirmed overflow', async () => {
    const ctx = new Context()
    void new LlmRuntime(ctx)
    new PersistedSessionDataService(ctx)
    new SessionStore(ctx)
    new SessionProjectionRegistry(ctx)
    void new TokenMeter(ctx)
    ctx.llm.registerAdapter(['unknown-context'], new ContextAdapter(1_000))
    vi.spyOn(ctx.llm, 'resolveModelInfo').mockImplementation((provider, model) => Promise.resolve({
      provider,
      id: model,
      name: model,
    }))
    const compact = service(compactConfig, ctx)
    const session = await conversation(ctx, 4)
    session.append('request/header', {
      header: { config: { provider: 'unknown-context', model: 'model' } },
      reason: 'resume',
    })

    await expect(compactIfNeeded(compact, session, 'pressure'))
      .rejects.toThrow(/no context capacity for unknown-context\/model/)
    await expect(compactIfNeeded(compact, session, 'context-overflow'))
      .resolves.not.toBeNull()
  })

  it('declines forced overflow when the whole surface is one indivisible tool pair', async () => {
    const compact = service(compactConfig)
    const session = await createDetachedSession(fixtureCtx, { id: brandString<SessionId>('single-tool-pair') })
    const callId = brandString<ToolCallId>('single-call')
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })
    session.append('request/header', {
      header: { config: { provider: MODEL, model: MODEL } },
      reason: 'initial',
    })
    session.append('assistant/message', {
      stream: [],
      turn: 1,
      step: 1,
      message: createMessage({
        role: 'assistant',
        content: [{ type: 'tool-call', id: callId, name: 'read', arguments: '{}' }],
        source: {
          kind: 'model',
          ...{ provider: MODEL, model: MODEL },
        },
      }),
    }, { surfaceOp: 'append' })
    session.append('tool/call', { turn: 1, step: 1, callId, name: 'read', arguments: '{}' })
    session.append('tool/result', {
      turn: 1,
      step: 1,
      message: createToolResultMessage({
        callId,
        content: [{ type: 'text', text: 'result' }],
        isError: false,
      }),
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn: 1, step: 1 })
    const generation = session.surface.replaceGeneration

    await expect(compactIfNeeded(compact, session, 'context-overflow')).resolves.toBeNull()
    expect(session.surface.replaceGeneration).toBe(generation)
    expect(session.snapshotEvents().some(event => event.type === 'compaction/start')).toBe(false)
  })

  it('does nothing below threshold and compacts a priced head above threshold', async () => {
    const compact = service(compactConfig)
    expect(await compactIfNeeded(compact, await conversation(fixtureCtx, 2))).toBeNull()

    const session = await conversation(fixtureCtx, 4)
    const head = session.surface.nodes[0]!
    const result = await compactIfNeeded(compact, session)
    expect(result).not.toBeNull()
    expect(result?.shadowedSeqs[0]).toBe(head)
    expect(result?.shadowedSeqs.length).toBeGreaterThan(2)
    expect(session.surface.nodes.length).toBeLessThan(8)
  })

  it('starts the range after a system head and keeps that node at surface position 0', async () => {
    const ctx = createContext()
    const compact = service(compactConfig, ctx)
    const session = await conversation(ctx, 4, undefined, 'SYSTEM HEAD')
    const [head, firstUser] = session.surface.nodes
    expect(session.eventAt(head!)?.type).toBe('system/message')

    const range = selectCompactableRange(session, ctx.tokenMeter.measure(session), compactConfig.retainTokens!)
    expect(range?.start).toBe(firstUser)

    const result = await compactIfNeeded(compact, session)
    expect(result).not.toBeNull()
    expect(result?.shadowedSeqs).not.toContain(head)
    expect(result?.shadowedSeqs[0]).toBe(firstUser)
    expect(session.surface.nodes[0]).toBe(head)
    expect(session.deriveMessages()[0]).toMatchObject({
      role: 'system',
      content: [{ type: 'text', text: 'SYSTEM HEAD' }],
    })
    expect(compact.calls[0]!.input.messages[0]).toEqual(session.deriveMessages()[0])
    expect(compact.calls[0]!.input.messages.filter(message => message.role === 'system')).toHaveLength(1)
  })

  it('declines when only the system head precedes the retained tail', async () => {
    const ctx = createContext()
    const session = await conversation(ctx, 1, undefined, 'SYSTEM HEAD')
    const priced = ctx.tokenMeter.measure(session)
    const [, user, assistant] = priced.nodes
    expect(priced.nodes).toHaveLength(3)
    expect(selectCompactableRange(session, priced, user!.tokens + assistant!.tokens)).toBeNull()
  })

  it('counts the durable routed request envelope without putting it on the surface', async () => {
    const compact = service({
      auto: false,
      thresholdRatio: 0.9,
      retainTokens: 50,
    })
    const session = await conversation(fixtureCtx, 2, 'x'.repeat(600))
    expect(await compactIfNeeded(compact, session)).toBeNull()

    session.append('request/header', {
      header: {
        config: { provider: MODEL, model: MODEL },
        tools: [{ name: 'bulk', description: 's'.repeat(2_000), parameters: { type: 'object' } }],
      },
      reason: 'resume',
    })
    const result = await compactIfNeeded(compact, session)
    expect(result).not.toBeNull()
  })

  it('uses the latest logged request envelope without an AgentOptions override', async () => {
    const ctx = createContext()
    const compact = service({
      auto: false,
      thresholdRatio: 0.5,
      retainTokens: 180,
    }, ctx)
    const session = await conversation(ctx, 4)
    session.append('request/header', {
      header: { config: { provider: 'actual', model: 'actual' } },
      reason: 'initial',
    })
    const measure = vi.spyOn(ctx.tokenMeter, 'measure')

    const result = await compactIfNeeded(compact, session, 'pressure', 'fallback')
    expect(result).not.toBeNull()
    expect(session.requestHeader()?.config.model).toBe('actual')
    expect(measure.mock.calls[0]).toEqual([session, session.requestHeader()])
  })

  it('declines when envelope pressure is high but the surface has no compactable range', async () => {
    const compact = service(compactConfig)
    const bulkTools = [{ name: 'bulk', description: 'x'.repeat(100_000), parameters: { type: 'object' } }]
    const empty = await createDetachedSession(fixtureCtx, { id: brandString<SessionId>('empty') })
    empty.append('turn/start', { turn: 1 })
    empty.append('request/header', {
      header: { config: { provider: MODEL, model: MODEL }, tools: bulkTools },
      reason: 'initial',
    })
    expect(await compactIfNeeded(compact, empty)).toBeNull()

    const retained = await conversation(fixtureCtx, 1)
    retained.append('request/header', {
      header: { config: { provider: MODEL, model: MODEL }, tools: bulkTools },
      reason: 'resume',
    })
    expect(await compactIfNeeded(compact, retained)).toBeNull()
  })

  it('uses one unified measurement for each pressure-and-retention decision', async () => {
    const ctx = createContext()
    const compact = service(compactConfig, ctx)
    const measure = vi.spyOn(ctx.tokenMeter, 'measure')
    const stop = new Error('stop after first decision')
    vi.spyOn(compact, 'compactRegion').mockRejectedValueOnce(stop)

    await expect(compactIfNeeded(compact, await conversation(ctx, 4))).rejects.toBe(stop)
    expect(measure).toHaveBeenCalledTimes(1)
  })

  it('bounds retries when a shrinking checkpoint remains above threshold', async () => {
    const compact = service({
      auto: false,
      compactionRetries: 0,
      thresholdRatio: 0.3,
      retainTokens: 180,
    })
    compact.summary = Array.from({ length: 7 }, (_, index) => ({
      type: 'text',
      text: `summary ${index}`,
    }))

    await expect(compactIfNeeded(compact, await conversation(fixtureCtx, 4)))
      .rejects.toThrow(/still above threshold after 1 compaction attempts/)
  })

  it('rounds a retention cut head-ward to preserve tool-call/result pairing', async () => {
    const compact = service({
      auto: false,
      thresholdRatio: 0.8,
      retainTokens: 80,
    }, createContext(4_000))
    const session = await toolConversation(fixtureCtx)
    const result = await compactIfNeeded(compact, session)
    expect(result).not.toBeNull()

    const messages = session.deriveMessages()
    const calls = new Set<string>()
    for (const message of messages) {
      for (const block of message.content) {
        if (block.type === 'tool-call') calls.add(block.id)
      }
      if (message.role === 'tool') expect(calls.has(message.toolCallId)).toBe(true)
    }
  })

  it('rejects a priced surface that is not the current positional surface', async () => {
    const ctx = createContext()
    const session = await conversation(ctx, 2)
    const priced = ctx.tokenMeter.measure(session)
    expect(() => selectCompactableRange(session, {
      ...priced,
      nodes: priced.nodes.slice(1),
    }, 1)).toThrow(/does not match/)
  })

  it('declines when rounding a cut would consume the only tool pair', async () => {
    const ctx = createContext()
    const session = await createDetachedSession(ctx, { id: brandString<SessionId>('one-tool-pair') })
    const callId = brandString<ToolCallId>('only')
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })
    session.append('assistant/message', {
      stream: [],
      turn: 1,
      step: 1,
      message: createMessage({
        role: 'assistant',
        content: [{ type: 'tool-call', id: callId, name: 'read', arguments: '{}' }],
        source: {
          kind: 'model',
          ...{ provider: MODEL, model: MODEL },
        },
      }),
    }, { surfaceOp: 'append' })
    session.append('tool/call', { turn: 1, step: 1, callId, name: 'read', arguments: '{}' })
    session.append('tool/result', {
      turn: 1,
      step: 1,
      message: createToolResultMessage({
        callId,
        content: [{ type: 'text', text: 'result' }],
        isError: false,
      }),
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn: 1, step: 1 })

    const priced = ctx.tokenMeter.measure(session)
    expect(selectCompactableRange(session, priced, 1)).toBeNull()
  })
})

describe('optional model-free tool-result pruning', () => {

  const pruneConfig = { thresholdChars: 100, headChars: 20, tailChars: 10 }

  it('does not prune a below-pressure session opportunistically', async () => {
    const ctx = createContext(10_000)
    const prune = new ToolResultPruner(ctx, pruneConfig)
    const compact = new TestCompactionEngine(ctx, {
      headroomTokens: 0,
      maxTokens: 8192,
      auto: false,
      thresholdRatio: 0.8,
      retainTokens: 100,
    })
    const session = await oversizedToolResult(ctx)
    const pruneSession = vi.spyOn(prune, 'pruneSession')

    expect(await compactIfNeeded(compact, session)).toBeNull()
    expect(pruneSession).not.toHaveBeenCalled()
    expect(compact.calls).toHaveLength(0)
    expect(session.surface.replaceGeneration).toBe(0)
  })

  it('skips LLM summarization when pruning alone clears pressure', async () => {
    const ctx = createContext(1_000)
    void new ToolResultPruner(ctx, pruneConfig)
    const compact = new TestCompactionEngine(ctx, {
      headroomTokens: 0,
      maxTokens: 8192,
      auto: false,
      thresholdRatio: 0.5,
      retainTokens: 50,
    })
    const session = await oversizedToolResult(ctx, 3_000, false, true)

    expect(ctx.tokenMeter.measure(session).totalTokens).toBeGreaterThanOrEqual(500)
    expect(await compactIfNeeded(compact, session)).toBeNull()
    expect(ctx.tokenMeter.measure(session).totalTokens).toBeLessThan(500)
    expect(compact.calls).toHaveLength(0)
    expect(session.surface.replaceGeneration).toBe(1)
  })

  /** An engine whose threshold is exactly `thresholdTokens`, with the pruner mounted. */
  function pressured(thresholdTokens: number, config: BasicCompactionConfig = {}) {
    const ctx = createContext(100_000)
    onTestFinished(() => ctx.fiber.dispose())
    const warnings: string[] = []
    ctx.logger.warn = ((message: string) => void warnings.push(message)) as typeof ctx.logger.warn
    void new ToolResultPruner(ctx, pruneConfig)
    const compact = new TestCompactionEngine(ctx, {
      headroomTokens: 0,
      maxTokens: 8192,
      auto: false,
      thresholdRatio: 0.8,
      maxThresholdTokens: thresholdTokens,
      retainTokens: 50,
      ...config,
    })
    return { ctx, compact, warnings }
  }

  /** Tokens of a fixture session and what pruning would free from it. */
  async function priced(create: (ctx: Context) => Promise<Session>, keepTokens = 0): Promise<{ total: number; savings: number }> {
    const ctx = createContext(100_000)
    onTestFinished(() => ctx.fiber.dispose())
    const session = await create(ctx)
    return {
      total: ctx.tokenMeter.measure(session).totalTokens,
      savings: new ToolResultPruner(ctx, pruneConfig).estimateSavings(session, keepTokens),
    }
  }

  const prunes = (session: Session): number =>
    session.snapshotEvents().filter(event => event.type === 'compaction/prune').length

  it('summarizes the unpruned surface when pruning is insufficient', async () => {
    const { ctx, compact } = pressured(2_050)
    const session = await toolConversation(ctx)

    expect(await compactIfNeeded(compact, session)).not.toBeNull()
    expect(compact.calls).toHaveLength(1)
    expect(summarizedText(compact.calls[0]!.input)).toContain('result 1 '.repeat(300))
    expect(summarizedText(compact.calls[0]!.input)).not.toContain('tool result middle pruned')
    expect(prunes(session)).toBe(0)
  })

  it('prunes first only when that brings the request to 90% of the threshold', async () => {
    const { total, savings } = await priced(ctx => toolConversation(ctx), 50)
    const after = total - savings
    const enough = pressured(Math.ceil(after / 0.9))
    const pruned = await toolConversation(enough.ctx)
    expect(await compactIfNeeded(enough.compact, pruned)).toBeNull()
    expect(enough.compact.calls).toHaveLength(0)
    // The newest result is what the model is working with, so it stays whole.
    expect(prunes(pruned)).toBe(2)

    // Below the threshold, but not by enough to pay for the lost prefix cache.
    const small = pressured(Math.ceil(after / 0.9) - 2)
    const summarized = await toolConversation(small.ctx)
    expect(await compactIfNeeded(small.compact, summarized)).not.toBeNull()
    expect(small.compact.calls).toHaveLength(1)
    expect(prunes(summarized)).toBe(0)
  })

  it('writes the checkpoint ahead near the threshold and only puts it in place when it is reached', async () => {
    const { total } = await priced(ctx => toolConversation(ctx))
    const at = (threshold: number) => {
      const ctx = createContext(100_000)
      onTestFinished(() => ctx.fiber.dispose())
      return { ctx, compact: new TestCompactionEngine(ctx, {
        headroomTokens: 0, maxTokens: 8192, auto: false, thresholdRatio: 0.8, maxThresholdTokens: threshold, retainTokens: 50,
      }) }
    }
    const early = at(total * 2)
    expect(await compactIfNeeded(early.compact, await toolConversation(early.ctx))).toBeNull()
    expect(early.compact.calls).toHaveLength(0)

    const { ctx, compact } = at(total + 20)
    const session = await toolConversation(ctx)
    expect(await compactIfNeeded(compact, session)).toBeNull()
    expect(compact.calls).toHaveLength(1)
    const generation = session.surface.replaceGeneration
    // Asked again before anything changed, it does not begin a second one.
    expect(await compactIfNeeded(compact, session)).toBeNull()
    expect(compact.calls).toHaveLength(1)
    expect(session.surface.replaceGeneration).toBe(generation)

    const newest = session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'one more thing '.repeat(40) }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const result = await compactIfNeeded(compact, session)
    expect(result?.summary).toEqual([{ type: 'text', text: 'small checkpoint' }])
    expect(compact.calls).toHaveLength(1)
    // What was said meanwhile is not in the checkpoint, so it stays.
    expect(session.surface.nodes).toContain(newest.seq)
  })

  it('begins the checkpoint earlier when the next step like the last one would reach the threshold', async () => {
    const { total } = await priced(ctx => toolConversation(ctx))
    const ctx = createContext(100_000)
    onTestFinished(() => ctx.fiber.dispose())
    const compact = new TestCompactionEngine(ctx, {
      headroomTokens: 0, maxTokens: 8192, auto: false, thresholdRatio: 0.8, maxThresholdTokens: Math.ceil(total * 1.6), retainTokens: 50,
    })
    const session = await toolConversation(ctx)
    expect(await compactIfNeeded(compact, session)).toBeNull()
    expect(compact.calls).toHaveLength(0)
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'x'.repeat(Math.ceil(total * 0.33) * 4) }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    expect(await compactIfNeeded(compact, session)).toBeNull()
    expect(compact.calls).toHaveLength(1)
  })

  it('relies on pruning ahead of the threshold only when that covers the next step too', async () => {
    const { total, savings } = await priced(ctx => toolConversation(ctx), 50)
    const threshold = Math.ceil(total * 1.05)
    expect(savings).toBeGreaterThan(threshold * 0.15)
    const steady = pressured(threshold)
    expect(await compactIfNeeded(steady.compact, await toolConversation(steady.ctx))).toBeNull()
    expect(steady.compact.calls).toHaveLength(0)

    const growing = pressured(Math.ceil(total * 1.6))
    const session = await toolConversation(growing.ctx)
    expect(await compactIfNeeded(growing.compact, session)).toBeNull()
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'x'.repeat(Math.ceil(total * 0.55) * 4) }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    expect(await compactIfNeeded(growing.compact, session)).toBeNull()
    expect(growing.compact.calls).toHaveLength(1)
  })

  it('writes a new checkpoint when the one written ahead failed or its span is gone', async () => {
    const { total } = await priced(ctx => toolConversation(ctx))
    const ctx = createContext(100_000)
    onTestFinished(() => ctx.fiber.dispose())
    ctx.logger.warn = (() => {}) as typeof ctx.logger.warn
    const compact = new TestCompactionEngine(ctx, {
      headroomTokens: 0, maxTokens: 8192, auto: false, thresholdRatio: 0.8, maxThresholdTokens: total + 20, retainTokens: 50,
    })
    const more = (session: Session, times = 40) => session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'one more thing '.repeat(times) }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const failed = await toolConversation(ctx)
    compact.error = new Error('provider is away')
    expect(await compactIfNeeded(compact, failed)).toBeNull()
    compact.error = undefined
    await Promise.resolve()
    // Not at once again, but the step that reaches the threshold still gets its checkpoint.
    expect(await compactIfNeeded(compact, failed)).toBeNull()
    expect(compact.calls).toHaveLength(1)
    more(failed)
    expect(await compactIfNeeded(compact, failed)).not.toBeNull()
    expect(compact.calls).toHaveLength(2)

    // Shortened meanwhile, the span is another one.
    const changed = await toolConversation(ctx)
    expect(await compactIfNeeded(compact, changed)).toBeNull()
    expect(compact.calls).toHaveLength(3)
    new ToolResultPruner(ctx, pruneConfig).pruneSession(changed)
    more(changed, 700)
    expect(await compactIfNeeded(compact, changed)).not.toBeNull()
    expect(compact.calls).toHaveLength(4)
  })

  it('keeps a checkpoint that is being written when the turn is stopped, and ends it with its session', async () => {
    const { total } = await priced(ctx => toolConversation(ctx))
    const ctx = createContext(100_000)
    onTestFinished(() => ctx.fiber.dispose())
    let finish: (() => void) | undefined
    class SlowEngine extends TestCompactionEngine {
      override async summarize(...args: Parameters<TestCompactionEngine['summarize']>) {
        const output = await super.summarize(...args)
        await new Promise<void>((resolve) => { finish = resolve })
        return output
      }
    }
    const compact = new SlowEngine(ctx, {
      headroomTokens: 0, maxTokens: 8192, auto: false, thresholdRatio: 0.8, maxThresholdTokens: total + 20, retainTokens: 50,
    })
    const session = await toolConversation(ctx)
    expect(await compactIfNeeded(compact, session)).toBeNull()
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'one more thing '.repeat(40) }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const stop = new AbortController()
    const waiting = compact.compactIfNeeded(agent(session), 'pressure', stop.signal)
    setTimeout(() => { stop.abort() }, 10)
    await expect(waiting).rejects.toThrow()
    expect(compact.calls[0]?.signal?.aborted).toBe(false)
    const again = compact.compactIfNeeded(agent(session), 'pressure', SIGNAL)
    setTimeout(() => { finish?.() }, 10)
    expect(await again).not.toBeNull()
    expect(compact.calls).toHaveLength(1)
  })

  it('leaves a model served on this machine alone until the threshold is reached', async () => {
    const { total } = await priced(ctx => toolConversation(ctx))
    const ctx = createContext(100_000)
    onTestFinished(() => ctx.fiber.dispose())
    const resolve = ctx.llm.resolveModelInfo.bind(ctx.llm)
    vi.spyOn(ctx.llm, 'resolveModelInfo').mockImplementation(async (...args) => ({ ...await resolve(...args), local: true }))
    const compact = new TestCompactionEngine(ctx, {
      headroomTokens: 0, maxTokens: 8192, auto: false, thresholdRatio: 0.8, maxThresholdTokens: total + 20, retainTokens: 50,
    })
    expect(await compactIfNeeded(compact, await toolConversation(ctx))).toBeNull()
    expect(compact.calls).toHaveLength(0)
  })

  it('never shortens a result that the model has not seen yet', async () => {
    const { ctx, compact } = pressured(1_000)
    const session = await toolConversation(ctx, false)
    compact.error = new Error('summary failed')
    await expect(compactIfNeeded(compact, session)).rejects.toThrow('summary failed')
    expect(prunes(session)).toBe(2)
    expect(JSON.stringify(session.deriveMessages())).toContain('result 3 '.repeat(300))
    // Only the unseen result keeps it above the threshold, so one checkpoint is enough for now.
    compact.error = undefined
    compact.calls = []
    expect(await compactIfNeeded(compact, session)).not.toBeNull()
    expect(compact.calls).toHaveLength(1)
    expect(JSON.stringify(session.deriveMessages())).toContain('result 3 '.repeat(300))
  })

  it('falls back to a small prune when the summary fails', async () => {
    const { total, savings } = await priced(ctx => toolConversation(ctx))
    const { ctx, compact, warnings } = pressured(total - savings + 1)
    const session = await toolConversation(ctx)
    compact.error = new Error('summary unavailable')

    expect(await compactIfNeeded(compact, session)).toBeNull()
    expect(compact.calls).toHaveLength(1)
    expect(prunes(session)).toBe(3)
    expect(ctx.tokenMeter.measure(session).totalTokens).toBe(total - savings)
    expect(warnings).toContainEqual(expect.stringContaining('summary unavailable'))
  })

  it('reports the summary failure when the fallback prune leaves the request above the threshold', async () => {
    const { ctx, compact } = pressured(1_000)
    const session = await toolConversation(ctx)
    compact.error = new Error('summary unavailable')

    await expect(compactIfNeeded(compact, session)).rejects.toBe(compact.error)
    expect(compact.calls).toHaveLength(1)
    expect(prunes(session)).toBe(3)
  })

  it.each([
    ['SERVER', 0],
    ['TRANSPORT', 0],
    ['QUOTA', 0],
    ['CONTEXT_WINDOW_EXCEEDED', 3],
    ['MAX_TOKENS', 3],
  ])('after a summary failure with %s, an insufficient prune rewrites %i results', async (code, rewritten) => {
    const { ctx, compact } = pressured(1_000)
    const session = await toolConversation(ctx)
    compact.error = Object.assign(new Error('summary failed'), { code })

    await expect(compactIfNeeded(compact, session)).rejects.toBe(compact.error)
    expect(prunes(session)).toBe(rewritten)

    // The next summary reads the original results unless the failed one may have been too long.
    compact.error = undefined
    compact.calls = []
    compact.summary = [{ type: 'text', text: 'small checkpoint' }]
    await compactIfNeeded(compact, session)
    expect(summarizedText(compact.calls[0]!.input).includes('result 1 '.repeat(300))).toBe(rewritten === 0)
  })

  it('prunes after an outage when that alone clears the threshold', async () => {
    const { total, savings } = await priced(ctx => toolConversation(ctx))
    const { ctx, compact } = pressured(total - savings + 1)
    const session = await toolConversation(ctx)
    compact.error = Object.assign(new Error('provider unavailable'), { code: 'SERVER' })

    expect(await compactIfNeeded(compact, session)).toBeNull()
    expect(prunes(session)).toBe(3)
  })

  it('does not prune when the summary is aborted', async () => {
    const { total, savings } = await priced(ctx => toolConversation(ctx))
    const { ctx, compact } = pressured(total - savings + 1)
    const session = await toolConversation(ctx)
    const controller = new AbortController()
    compact.mutateDuringSummary = () => { controller.abort('cancelled during summary') }
    compact.error = new Error('summary cancelled')

    await expect(compact.compactIfNeeded(agent(session, MODEL), 'pressure', controller.signal)).rejects.toBe(compact.error)
    expect(prunes(session)).toBe(0)
    expect(session.surface.replaceGeneration).toBe(0)
  })

  it('prunes a small gain when no range can be summarized', async () => {
    const { total, savings } = await priced(ctx => oversizedToolResult(ctx, 3_000, false, true))
    const { ctx, compact } = pressured(total - savings + 1, { retainTokens: total - savings })
    const session = await oversizedToolResult(ctx, 3_000, false, true)

    expect(await compactIfNeeded(compact, session)).toBeNull()
    expect(compact.calls).toHaveLength(0)
    expect(prunes(session)).toBe(1)
  })

  it('prunes the retained tail when the summary leaves the request above the threshold', async () => {
    const { total, savings } = await priced(ctx => oversizedToolResult(ctx, 3_000, true, true))
    // The summary replaces only the prompt; the retained tool result alone exceeds the threshold.
    const { ctx, compact } = pressured(total - savings - 300)
    const session = await oversizedToolResult(ctx, 3_000, true, true)

    expect(await compactIfNeeded(compact, session)).not.toBeNull()
    expect(compact.calls).toHaveLength(1)
    expect(prunes(session)).toBe(1)
    const types = session.snapshotEvents().map(event => event.type)
    expect(types.indexOf('compaction/summary')).toBeLessThan(types.indexOf('compaction/prune'))
  })

  it('retains the original compaction-basic behavior without the optional plugin', async () => {
    const ctx = createContext(2_000)
    const compact = new TestCompactionEngine(ctx, {
      headroomTokens: 0,
      maxTokens: 8192,
      auto: false,
      thresholdRatio: 0.5,
      retainTokens: 50,
    })
    const session = await oversizedToolResult(ctx, 3_000, true)

    expect(await compactIfNeeded(compact, session)).not.toBeNull()
    expect(compact.calls).toHaveLength(1)
    const original = session.snapshotEvents().find(event => event.type === 'tool/result')
    expect(original?.type === 'tool/result' && original.data.message.content[0])
      .toEqual({ type: 'text', text: 'X'.repeat(3_000) })
    expect(session.snapshotEvents().filter(event =>
      event.type === 'tool/result' && event.surfaceOp !== 'append')).toHaveLength(0)
  })
})

describe('compaction region transaction', () => {

  it('lands a framed, replayable checkpoint with exact source seqs and token price', async () => {
    const compact = service()
    compact.rawOutput = [
      { type: 'reasoning', text: 'private compact thought' },
      ...compact.summary,
    ]
    compact.usage = { inputTokens: 40, outputTokens: 5 }
    const session = await conversation(fixtureCtx, 3)
    const before = [...session.surface.nodes]
    const result = await compact.compactRegion(
      before[0]!,
      before[3]!,
      agent(session, MODEL),
      SIGNAL,
    )

    expect(result.shadowedSeqs).toEqual(before.slice(0, 4))
    expect(result.shadowedTokenCount).toBeGreaterThan(0)
    expect(compact.calls[0]).toMatchObject({ signal: SIGNAL })
    expect(summarizedText(compact.calls[0]!.input)).toContain('fixture user 1')
    const summary = session.snapshotEvents().findLast(event => event.type === 'compaction/summary')
    expect(summary?.data).toMatchObject({
      shadowedSeqs: result.shadowedSeqs,
      shadowedTokenCount: result.shadowedTokenCount,
      provider: 'summary-provider',
      model: 'summary-model',
      maxTokens: 123,
      rawOutput: compact.rawOutput,
      usage: compact.usage,
    })
    expect(summary?.data).not.toHaveProperty('llmStreamCall')
    const head = session.deriveMessages()[0]!
    expect(head.content[0]?.type).toBe('text')
    expect(head.content[0]?.type === 'text' ? head.content[0].text : '').toContain('<compacted-summary>')
    expect(head.content.at(-1)).toEqual({ type: 'text', text: '</compacted-summary>' })

    const replay = await createDetachedSession(fixtureCtx, { id: brandString<SessionId>('replay'), seed: session.snapshotEvents() })
    expect(replay.deriveMessages()).toEqual(session.deriveMessages())
  })

  it('replays the system head and latest routed tools so the summarizer reuses the cache', async () => {
    const compact = service()
    const session = await conversation(fixtureCtx, 3, undefined, 'CONVERSATION SYSTEM')
    const tools = [{ name: 'do_thing', description: 'd', parameters: { type: 'object' } }]
    session.append('request/header', {
      header: { config: { provider: MODEL, model: MODEL }, tools },
      reason: 'resume',
    })
    const nodes = session.surface.nodes
    const prefix = session.deriveMessages().slice(0, 3)
    await compact.compactRegion(nodes[1]!, nodes[2]!, agent(session, MODEL), SIGNAL)

    const { input } = compact.calls[0]!
    expect(input).toEqual({ messages: prefix, tools })
  })

  it('omits the summarizer system prompt for an empty system head or a system-less surface', async () => {
    const compact = service()
    const emptyHead = await conversation(fixtureCtx, 3, undefined, '')
    const emptyNodes = emptyHead.surface.nodes
    expect(emptyHead.eventAt(emptyNodes[0]!)?.type).toBe('system/message')
    await compact.compactRegion(emptyNodes[1]!, emptyNodes[2]!, agent(emptyHead, MODEL), SIGNAL)
    expect(compact.calls[0]!.input.messages[0]).toMatchObject({ role: 'user' })
    expect(compact.calls[0]!.input.messages.some(message => message.role === 'system')).toBe(false)
    expect(emptyHead.surface.nodes[0]).toBe(emptyNodes[0])

    const headless = await conversation(fixtureCtx, 3)
    const nodes = headless.surface.nodes
    await compact.compactRegion(nodes[0]!, nodes[1]!, agent(headless, MODEL), SIGNAL)
    expect(compact.calls[1]!.input.messages.some(message => message.role === 'system')).toBe(false)
    expect(compact.calls[1]!.input.messages[0]).toMatchObject({ role: 'user' })
  })

  it('rejects a range covering the initial system node before recording compaction', async () => {
    const compact = service()
    const session = await conversation(fixtureCtx, 3, undefined, 'PROTECTED SYSTEM')
    const nodes = session.surface.nodes
    const before = session.snapshotEvents()
    await expect(compact.compactRegion(nodes[0]!, nodes[3]!, agent(session, MODEL), SIGNAL))
      .rejects.toThrow('protected initial system message')
    expect(session.snapshotEvents()).toEqual(before)
    expect(compact.calls).toEqual([])
  })

  it('compacts a balanced middle range without changing retained system messages', async () => {
    const compact = service()
    const session = await conversation(fixtureCtx, 3, undefined, 'INITIAL SYSTEM')
    const update = session.append('system/message', {
      turn: 4, step: 1, message: createSystemMessage('LATER SYSTEM'),
    }, { surfaceOp: 'append' })
    const nodes = [...session.surface.nodes]
    const systems = session.deriveMessages().filter(message => message.role === 'system')
    const result = await compact.compactRegion(nodes[3]!, nodes[4]!, agent(session, MODEL), SIGNAL)
    expect(session.surface.nodes).toEqual([...nodes.slice(0, 3), result.summarySeq + 1, ...nodes.slice(5)])
    expect(session.deriveMessages().filter(message => message.role === 'system')).toEqual(systems)
    expect(session.surface.nodes.at(-1)).toBe(update.seq)
    expect(session.snapshotEvents().filter(event => event.type === 'system/message')).toHaveLength(2)
  })

  it('omits empty system records from the summary input without rebuilding the head', async () => {
    const compact = service()
    const session = await conversation(fixtureCtx, 2, undefined, 'INITIAL SYSTEM')
    const head = session.surface.nodes[0]!
    const empty = session.append('system/message', {
      turn: 3, step: 1, message: createSystemMessage(''),
    }, { surfaceOp: 'append' })
    const visible = session.deriveMessages()
    await compact.compactRegion(session.surface.nodes[1]!, empty.seq, agent(session, MODEL), SIGNAL)
    expect(compact.calls[0]?.input.messages).toEqual(visible)
    expect(session.surface.nodes[0]).toBe(head)
    expect(session.deriveMessages()[0]).toEqual(visible[0])
  })

  it.each([
    ['start missing', 9_001, undefined, /start seq 9001 not found/],
    ['end missing', undefined, 9_002, /end seq 9002 not found/],
  ])('rejects %s', async (_label, startOverride, endOverride, pattern) => {
    const compact = service()
    const session = await conversation(fixtureCtx, 2)
    const nodes = session.surface.nodes
    await expect(compact.compactRegion(
      startOverride === undefined ? nodes[0]! : SessionSeq(startOverride),
      endOverride === undefined ? nodes[1]! : SessionSeq(endOverride),
      agent(session, MODEL),
    )).rejects.toThrow(pattern)
  })

  it('rejects reversed and tool-unbalanced positional boundaries', async () => {
    const compact = service()
    const plain = await conversation(fixtureCtx, 2)
    const nodes = plain.surface.nodes
    await expect(compact.compactRegion(
      nodes[2]!,
      nodes[1]!,
      agent(plain, MODEL),
    )).rejects.toThrow(/is after end/)

    const tools = await toolConversation(fixtureCtx)
    const toolNodes = tools.surface.nodes
    await expect(compact.compactRegion(
      toolNodes[2]!,
      toolNodes[4]!,
      agent(tools, MODEL),
    )).rejects.toThrow(/start seq .* not a balanced boundary/)
    await expect(compact.compactRegion(
      toolNodes[0]!,
      toolNodes[1]!,
      agent(tools, MODEL),
    )).rejects.toThrow(/end seq .* not a balanced boundary/)
  })

  it('requires an open turn and an idle compaction bracket', async () => {
    const compact = service()
    const closed = await conversation(fixtureCtx, 1)
    closed.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    const nodes = closed.surface.nodes
    await expect(compact.compactRegion(
      nodes[0]!,
      nodes[1]!,
      agent(closed, MODEL),
    )).rejects.toThrow(/no open turn/)

    const locked = await conversation(fixtureCtx, 1)
    locked.append('compaction/start', {
      compactionId: brandString<CompactionId>('locked-compaction'),
      turn: 2,
    })
    const lockedNodes = locked.surface.nodes
    await expect(compact.compactRegion(
      lockedNodes[0]!,
      lockedNodes[1]!,
      agent(locked, MODEL),
    )).rejects.toThrow(/already in progress/)
  })

  it('rejects a session with no turn boundary at all', async () => {
    const compact = service()
    const session = await createDetachedSession(fixtureCtx, { id: brandString<SessionId>('turnless') })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'orphan' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const node = session.surface.nodes[0]!

    await expect(compact.compactRegion(
      node,
      node,
      agent(session, MODEL),
    )).rejects.toThrow(/no open turn/)
  })

  it('rejects a meter snapshot that changed before summarization began', async () => {
    const ctx = createContext()
    const meter = ctx.tokenMeter
    const original = meter.measure.bind(meter)
    vi.spyOn(meter, 'measure').mockImplementationOnce((session) => {
      const measurement = original(session)
      return { ...measurement, nodes: measurement.nodes.slice(1) }
    })
    const compact = service({ auto: false }, ctx)
    const session = await conversation(ctx, 2)
    const nodes = session.surface.nodes

    await expect(compact.compactRegion(
      nodes[0]!,
      nodes[2]!,
      agent(session, MODEL),
    )).rejects.toThrow(/selected surface changed/)
  })

  it('records summarizer failures without mutating the surface', async () => {
    const compact = service()
    compact.error = new Error('summary unavailable')
    const session = await conversation(fixtureCtx, 2)
    const before = session.surface.nodes

    await expect(compact.compactRegion(
      before[0]!,
      before[2]!,
      agent(session, MODEL),
    )).rejects.toThrow('summary unavailable')
    expect(session.surface.nodes).toEqual(before)
    expect(session.snapshotEvents().findLast(event => event.type === 'compaction/end')?.data)
      .toMatchObject({ error: 'summary unavailable' })
  })

  it('stringifies non-Error failures in the durable end bracket', async () => {
    const compact = service()
    compact.error = 'plain failure'
    const session = await conversation(fixtureCtx, 2)
    const nodes = session.surface.nodes
    await expect(compact.compactRegion(
      nodes[0]!,
      nodes[2]!,
      agent(session, MODEL),
    )).rejects.toBe('plain failure')
    expect(session.snapshotEvents().findLast(event => event.type === 'compaction/end')?.data)
      .toMatchObject({ error: 'plain failure' })
  })

  it('tolerates concurrent log-only appends while the selected surface is stable', async () => {
    const compact = service()
    const session = await conversation(fixtureCtx, 2)
    compact.mutateDuringSummary = () => {
      session.append('request/header', {
        header: { config: { provider: MODEL, model: MODEL } },
        reason: 'change',
      })
    }
    const nodes = session.surface.nodes

    await expect(compact.compactRegion(
      nodes[0]!,
      nodes[2]!,
      agent(session, MODEL),
    )).resolves.toMatchObject({ shadowedSeqs: nodes.slice(0, 3) })
    expect(session.snapshotEvents().some(event => event.type === 'compaction/summary')).toBe(true)
  })

  it('rejects concurrent surface appends before committing the replacement', async () => {
    const compact = service()
    const session = await conversation(fixtureCtx, 2)
    compact.mutateDuringSummary = () => {
      session.append('user/message', createUserMessage({
        content: [{ type: 'text', text: 'concurrent surface mutation' }],
        source: { kind: 'test' },
      }), { surfaceOp: 'append' })
    }
    const nodes = session.surface.nodes

    await expect(compact.compactRegion(
      nodes[0]!,
      nodes[2]!,
      agent(session, MODEL),
    )).rejects.toThrow(/session surface changed/)
    expect(session.snapshotEvents().some(event => event.type === 'compaction/summary')).toBe(false)
  })

  it('rejects a non-shrinking framed summary under the conversation meter', async () => {
    const compact = service()
    compact.summary = Array.from({ length: 100 }, (_, index) => ({
      type: 'text',
      text: `verbose ${index}`,
    }))
    const session = await conversation(fixtureCtx, 2)
    const nodes = session.surface.nodes

    await expect(compact.compactRegion(
      nodes[0]!,
      nodes[2]!,
      agent(session, MODEL),
    )).rejects.toThrow(/summary is not smaller/)
    expect(session.snapshotEvents().some(event => event.type === 'compaction/summary')).toBe(false)
  })

  it('lets a model-independent custom summarizer compact without a conversation model', async () => {
    const compact = service()
    const session = await createDetachedSession(fixtureCtx, { id: brandString<SessionId>('model-less-region') })
    session.append('turn/start', { turn: 1 })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'history '.repeat(100) }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('step/start', { turn: 1, step: 1 })
    session.append('assistant/message', {
      stream: [],
      turn: 1,
      step: 1,
      message: createMessage({
        role: 'assistant',
        content: [{ type: 'text', text: 'answer '.repeat(100) }],
        source: {
          kind: 'model',
          ...{ provider: 'historical', model: 'historical' },
        },
      }),
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn: 1, step: 1 })
    const nodes = session.surface.nodes
    await expect(compact.compactRegion(
      nodes[0]!,
      nodes[1]!,
      agent(session),
    )).resolves.toMatchObject({ shadowedSeqs: [nodes[0]!, nodes[1]!] })
  })
})

class ScriptedAdapter extends LlmAdapter {
  lastOptions: GenerateOptions | undefined
  usage: TokenUsage | undefined

  constructor(
    private readonly blocks: readonly ContentBlock[],
    private readonly finish: (StreamChunk & { type: 'finish' })['reason'] = { kind: 'stop' },
  ) {
    super()
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.lastOptions = options
    for (const [index, block] of this.blocks.entries()) {
      yield { type: 'block-start', index, blockType: block.type }
      if (block.type === 'text') {
        yield { type: 'text-delta', index, text: block.text }
      } else if (block.type === 'reasoning') {
        yield { type: 'reasoning-delta', index, text: block.text }
      } else {
        yield { type: 'block-end', index, block }
      }
    }
    if (this.usage !== undefined) yield { type: 'usage', usage: this.usage }
    yield { type: 'finish', reason: this.finish }
  }
}

class ExposedCompactionEngine extends BasicCompactionEngine {
  runSummarize(
    input: SummarizationInput,
    owner: Agent,
    signal?: AbortSignal,
  ): Promise<{
    summary: ContentBlock[]
    rawOutput?: ContentBlock[]
    provider: string
    model: string
    maxTokens?: number
    usage?: TokenUsage
  }> {
    return this.summarize(input, owner, signal)
  }
}

async function summarizerHarness(
  blocks: readonly ContentBlock[],
  finish?: (StreamChunk & { type: 'finish' })['reason'],
  model = MODEL,
  config: BasicCompactionConfig = { auto: false },
): Promise<{ ctx: Context; adapter: ScriptedAdapter; compact: ExposedCompactionEngine }> {
  const ctx = new Context()
  await ctx.use(LlmRuntime)
  await ctx.use(MemorySessionDataService)
  await ctx.use(SessionStore)
  await ctx.use(SessionProjectionRegistry)
  void new TokenMeter(ctx)
  const adapter = new ScriptedAdapter(blocks, finish)
  ctx.llm.registerAdapter([model], adapter)
  const compact = new ExposedCompactionEngine(ctx, config)
  return { ctx, adapter, compact }
}

/** The Memory provider of a {@link summarizerHarness} context, for replays that seed unit cells from stored rows. */
function memoryProvider(ctx: Context): MemorySessionDataService {
  const provider = ctx.get('sessionData')
  if (!(provider instanceof MemorySessionDataService)) throw new Error('summarizerHarness() mounts the Memory provider')
  return provider
}

describe('default one-shot summarizer', () => {

  it.each([undefined, '', 'SYSTEM HEAD\n\u7cbe\u786e\u524d\u7f00\n'])('preserves the routed prefix through region summarization with system %j', async (system) => {
    const { adapter, compact, ctx } = await summarizerHarness([{ type: 'text', text: 'summary' }])
    const session = await conversation(ctx, 3, undefined, system)
    const tools = [{ name: 'do_thing', description: 'd', parameters: { type: 'object' } }]
    session.append('request/header', {
      header: { config: { provider: MODEL, model: MODEL }, tools },
      reason: 'resume',
    })
    const nodes = [...session.surface.nodes]
    const start = system === undefined ? 0 : 1
    const prefix = session.deriveMessages().slice(0, system ? 3 : 2)
    const result = await compact.compactRegion(nodes[start]!, nodes[start + 1]!, agent(session, MODEL), SIGNAL)

    expect(adapter.lastOptions).not.toHaveProperty('system')
    expect(adapter.lastOptions?.tools).toEqual(tools)
    expect(adapter.lastOptions?.messages.slice(0, -1)).toEqual(prefix)
    const instruction = adapter.lastOptions?.messages.at(-1)
    expect(instruction).toMatchObject({ role: 'user' })
    expect(instruction).not.toHaveProperty('id')
    expect(instruction).not.toHaveProperty('source')
    expect(Object.isFrozen(instruction)).toBe(true)
    expect(Object.isFrozen(instruction?.content[0])).toBe(true)
    expect(result.shadowedSeqs).toEqual(nodes.slice(start, start + 2))
    if (system !== undefined) expect(session.surface.nodes[0]).toBe(nodes[0])
  })

  it('replaces a summary that is still thinking after a while by one with less reasoning', async () => {
    const { ctx, compact } = await summarizerHarness([{ type: 'text', text: 'unused' }])
    const efforts: (string | undefined)[] = []
    class ThinkingAdapter extends LlmAdapter {
      override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
        const level = (id: string) => ({ id: brandString<ReasoningEffortId>(id), name: id })
        return Promise.resolve({
          provider, id: model, name: model,
          reasoning: { efforts: [level('off'), level('high')], defaultEffort: brandString<ReasoningEffortId>('high') },
        })
      }

      override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
        efforts.push(options.reasoningEffort)
        if (options.reasoningEffort !== 'off') {
          yield { type: 'block-start', index: 0, blockType: 'reasoning' }
          await new Promise((_resolve, reject) => { options.signal?.addEventListener('abort', () => { reject(new Error('stopped')) }) })
        }
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text: 'written at once' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    }
    ctx.llm.registerAdapter(['thinker'], new ThinkingAdapter())
    const session = await conversation(ctx, 1)
    const route = { provider: 'thinker', model: 'thinker' }
    const output = await summarizeWithLlm(ctx, compact.config, promptInput('transcript'), agent(session), route, SIGNAL, 20)
    expect(efforts).toEqual(['high', 'off'])
    expect(output.summary).toEqual([{ type: 'text', text: 'written at once' }])
    // A person who cancels gets no second request.
    const stop = new AbortController()
    const cancelled = summarizeWithLlm(ctx, compact.config, promptInput('transcript'), agent(session), route, stop.signal, 60_000)
    setTimeout(() => { stop.abort() }, 20)
    await expect(cancelled).rejects.toThrow()
    expect(efforts).toHaveLength(3)
  })

  it('requires complete raw output when a subclass marks one local LLM stream call', () => {
    expectTypeOf<{
      summary: ContentBlock[]
      llmStreamCall: true
      provider: string
      model: string
    }>().not.toExtend<SummaryResult>()
  })

  it('uses configured model/default cap, forwards cancellation, and keeps only safe text', async () => {
    const { adapter, compact, ctx } = await summarizerHarness([
      { type: 'reasoning', text: 'private' },
      { type: 'text', text: 'public summary' },
      { type: 'tool-call', id: brandString<ToolCallId>('unexpected'), name: 'x', arguments: '{}' },
    ], undefined, MODEL, {
      auto: false,
      summarizationProvider: MODEL,
      summarizationModel: MODEL,
      maxTokens: 321,
    })
    const session = await conversation(ctx, 1)
    adapter.usage = { inputTokens: 12, outputTokens: 3 }
    const output = await compact.runSummarize(promptInput('transcript'), agent(session, 'fallback'), SIGNAL)

    expect(output).toEqual({
      summary: [{ type: 'text', text: 'public summary' }],
      rawOutput: [
        { type: 'reasoning', text: 'private' },
        { type: 'text', text: 'public summary' },
        { type: 'tool-call', id: brandString<ToolCallId>('unexpected'), name: 'x', arguments: '{}' },
      ],
      llmStreamCall: true,
      provider: MODEL,
      model: MODEL,
      maxTokens: 321,
      usage: adapter.usage,
    })
    expect(adapter.lastOptions).toMatchObject({
      provider: MODEL,
      model: MODEL,
      maxTokens: 321,
      signal: SIGNAL,
      sessionId: session.id,
      toolHistory: session.toolHistory(),
      purpose: 'compaction',
    })
    const instruction = adapter.lastOptions?.messages.at(-1)?.content[0]
    expect(instruction?.type === 'text' ? instruction.text : '').toContain('CONTEXT CHECKPOINT COMPACTION')
  })

  it('replays the conversation prefix and appends the instruction as the final message', async () => {
    const { adapter, compact, ctx } = await summarizerHarness([{ type: 'text', text: 'summary' }])
    const tools = [{ name: 'do_thing', description: 'd', parameters: { type: 'object' } }]
    const prefix: Message = createUserMessage({
      content: [
        { type: 'text', text: 'earlier turn' },
        {
          type: 'image',
          attachment: {
            attachmentId: brandString<AttachmentId>(`sha256:${'a'.repeat(64)}`),
            mediaType: 'image/png',
            bytes: 1,
            width: 1,
            height: 1,
          },
        },
      ],
      source: { kind: 'test' },
    })
    const system = createSystemMessage('REPLAYED SYSTEM')
    await compact.runSummarize({
      tools,
      messages: [system, prefix],
    }, agent(await conversation(ctx, 1), MODEL))

    expect(adapter.lastOptions).not.toHaveProperty('system')
    expect(adapter.lastOptions?.tools).toEqual(tools)
    const messages = adapter.lastOptions?.messages ?? []
    expect(messages.slice(0, -1)).toEqual([system, prefix])
    const last = messages.at(-1)?.content[0]
    const lastText = last?.type === 'text' ? last.text : ''
    expect(lastText).toMatchInlineSnapshot(`
      "You are performing a CONTEXT CHECKPOINT COMPACTION. The conversation above is about to be replaced by what you write now, and the work goes on from it alone. Whatever you leave out is lost.

      Start writing at once. Do not plan, count or draft the checkpoint in your thinking: the time and the space for it are shared with the checkpoint itself. Go through the conversation from its beginning to its end and write each thing under its section as you come to it.

      Be complete rather than short. Keep every fact that could matter later, in its exact spelling: names, paths, commands, addresses, identifiers, numbers, dates, limits, error texts, versions. Something mentioned once in passing counts as much as something discussed at length. Leave out only repetition, contents that can be read again from a file or page, and steps that led nowhere and teach nothing.

      Use these sections, and leave one out only when it would be empty:

      ## Goal
      What the person wants, and for whom or what. When it changed: the goal now, and what it replaced.
      ## What the person said
      Every instruction, wish, correction, limit, preference and answer, one line each. Mark what was withdrawn or replaced later.
      ## Facts
      Everything learned about the project, its systems, the people and the dates.
      ## Done
      Each finished piece of work: what changed, where, why it was done this way, and how it was checked.
      ## Decisions and failed attempts
      What was chosen over what and why; what was tried and did not work, and why.
      ## Errors
      Each error with its exact text, its cause, and its fix or that it is still open.
      ## Files and places
      Each file, folder, page, branch, account or service that matters, with its role and state.
      ## State now
      Exactly what was in progress at the end: the file, the place in it, the half-finished step, what is still running.
      ## Next
      What remains, in order, with everything promised to the person or found on the way.

      Output only the checkpoint: no greeting, no comment, and do not call any tool.
      If the conversation contains an earlier <compacted-summary> block, carry over everything in it that is still true, in the same detail, and add the newer information.
      "
    `)
  })

  it('applies the routed model policy without changing the replayed prefix', async () => {
    const { ctx, compact } = await summarizerHarness(
      [{ type: 'text', text: 'unused default summary' }],
      undefined,
      MODEL,
      {
        auto: false,
        maxTokens: 111,
        modelPolicies: [{
          provider: MODEL,
          model: MODEL,
          summarizationProvider: 'policy-summary',
          summarizationModel: 'policy-summary',
          maxTokens: 222,
        }],
      },
    )
    const policyAdapter = new ScriptedAdapter([{ type: 'text', text: 'policy summary' }])
    ctx.llm.registerAdapter(['policy-summary'], policyAdapter)
    const prefix: Message = createUserMessage({
      content: [{ type: 'text', text: 'warm prefix' }],
      source: { kind: 'test' },
    })

    const system = createSystemMessage('WARM SYSTEM')
    const output = await compact.runSummarize({
      messages: [system, prefix],
    }, agent(await conversation(ctx, 1), 'fallback'))

    expect(output).toMatchObject({
      provider: 'policy-summary',
      model: 'policy-summary',
      maxTokens: 222,
    })
    expect(policyAdapter.lastOptions).toMatchObject({
      provider: 'policy-summary',
      model: 'policy-summary',
      maxTokens: 222,
    })
    expect(policyAdapter.lastOptions).not.toHaveProperty('system')
    expect(policyAdapter.lastOptions?.messages.slice(0, -1)).toEqual([system, prefix])
  })

  it('resolves the latest routed provider/model before the AgentOptions pair', async () => {
    const { adapter, compact, ctx } = await summarizerHarness([{ type: 'text', text: 'summary' }], undefined, 'routed')
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('unanswered-route') })
    session.append('request/header', {
      header: { config: { provider: 'routed', model: 'routed' } },
      reason: 'initial',
    })
    const output = await compact.runSummarize(promptInput('history'), agent(session, 'fallback'))
    expect(output.provider).toBe('routed')
    expect(output.model).toBe('routed')
    expect(adapter.lastOptions?.provider).toBe('routed')
    expect(adapter.lastOptions?.model).toBe('routed')
  })

  it('summarizes on the route that last answered, with its policy, after a later request got no response', async () => {
    const { ctx, adapter, compact } = await summarizerHarness([{ type: 'text', text: 'summary' }], undefined, MODEL, {
      auto: false,
      maxTokens: 111,
      modelPolicies: [
        { provider: MODEL, model: MODEL, maxTokens: 222 },
        { provider: 'unanswered', model: 'unanswered', maxTokens: 333 },
      ],
    })
    const unanswered = new ScriptedAdapter([{ type: 'text', text: 'wrong route' }])
    ctx.llm.registerAdapter(['unanswered'], unanswered)
    const session = await conversation(ctx, 1)
    session.append('request/header', {
      header: { config: { provider: 'unanswered', model: 'unanswered' } },
      reason: 'change',
    })

    const output = await compact.runSummarize(promptInput('history'), agent(session, 'fallback'))

    expect(session.requestHeader()?.config.model).toBe('unanswered')
    expect(output).toMatchObject({ provider: MODEL, model: MODEL, maxTokens: 222 })
    expect(adapter.lastOptions).toMatchObject({ provider: MODEL, model: MODEL, maxTokens: 222 })
    expect(unanswered.lastOptions).toBeUndefined()
  })

  it.each(['AUTH', 'QUOTA', 'UNKNOWN_MODEL', 'CONTEXT_WINDOW_EXCEEDED'])(
    'summarizes on the current route when the route that last answered fails with %s',
    async (code) => {
      const refusal: (StreamChunk & { type: 'finish' })['reason'] = { kind: 'error', failure: { code, message: `route refused (${code})` } } as never
      const { ctx, adapter, compact } = await summarizerHarness([], refusal)
      const current = new ScriptedAdapter([{ type: 'text', text: 'current summary' }])
      ctx.llm.registerAdapter(['current'], current)
      const session = await conversation(ctx, 1)
      session.append('request/header', { header: { config: { provider: 'current', model: 'current' } }, reason: 'change' })

      const output = await compact.runSummarize(promptInput('history'), agent(session, 'fallback'))

      expect(adapter.lastOptions?.model).toBe(MODEL)
      expect(output).toMatchObject({ provider: 'current', model: 'current' })
      expect(output.summary).toEqual([{ type: 'text', text: 'current summary' }])
    },
  )

  it('retries a summary cut off at its cap once at the least reasoning effort, and fails when that is no lower', async () => {
    /** Reasoning fills the cap at the default effort; the least effort leaves room for the summary. */
    class EffortAdapter extends LlmAdapter {
      readonly efforts: (string | undefined)[] = []
      constructor(private readonly defaultEffort: string, private readonly answersAt: string | undefined) { super() }
      override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
        return Promise.resolve<LlmResolvedModelInfo>({
          provider, id: model, name: model,
          reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: this.defaultEffort },
        } as never)
      }
      override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
        this.efforts.push(options.reasoningEffort)
        if (options.reasoningEffort === this.answersAt) {
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'text-delta', index: 0, text: 'short summary' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        } else {
          yield { type: 'block-start', index: 0, blockType: 'reasoning' }
          yield { type: 'reasoning-delta', index: 0, text: 'thinking '.repeat(50) }
          yield { type: 'finish', reason: { kind: 'max-tokens' } }
        }
      }
    }
    const ctx = new Context()
    await ctx.use(LlmRuntime)
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(SessionStore)
    void new TokenMeter(ctx)
    const thinking = new EffortAdapter('high', 'low')
    ctx.llm.registerAdapter([MODEL], thinking)
    const compact = new ExposedCompactionEngine(ctx, { auto: false })
    const output = await compact.runSummarize(promptInput('history'), agent(await conversation(ctx, 1), 'fallback'))
    // The runtime sends the model's default effort first.
    expect(thinking.efforts).toEqual(['high', 'low'])
    expect(output.summary).toEqual([{ type: 'text', text: 'short summary' }])

    const lowest = new Context()
    await lowest.use(LlmRuntime)
    await lowest.use(MemorySessionDataService)
    await lowest.use(SessionProjectionRegistry)
    await lowest.use(SessionStore)
    void new TokenMeter(lowest)
    // Already at its least effort, a model that still runs out has nothing lower to try.
    const already = new EffortAdapter('low', undefined)
    lowest.llm.registerAdapter([MODEL], already)
    const stuck = new ExposedCompactionEngine(lowest, { auto: false })
    await expect(stuck.runSummarize(promptInput('history'), agent(await conversation(lowest, 1), 'fallback'))).rejects.toMatchObject({ code: 'MAX_TOKENS' })
    expect(already.efforts).toEqual(['low'])
  })

  it('keeps a transient failure, a configured summary model, and an unchanged route failing without a fallback', async () => {
    const failing = (code: string): (StreamChunk & { type: 'finish' })['reason'] => ({ kind: 'error', failure: { code, message: `failed (${code})` } }) as never
    const withCurrent = async (code: string, config?: BasicCompactionConfig) => {
      const harness = await summarizerHarness([], failing(code), MODEL, config)
      const current = new ScriptedAdapter([{ type: 'text', text: 'current summary' }])
      harness.ctx.llm.registerAdapter(['current'], current)
      const session = await conversation(harness.ctx, 1)
      session.append('request/header', { header: { config: { provider: 'current', model: 'current' } }, reason: 'change' })
      return { ...harness, current, session }
    }
    // A server error is about the moment, not the route: retry policy owns it.
    const transient = await withCurrent('SERVER')
    await expect(transient.compact.runSummarize(promptInput('history'), agent(transient.session, 'fallback'))).rejects.toMatchObject({ code: 'SERVER' })
    expect(transient.current.lastOptions).toBeUndefined()
    // A summary model the person configured is used as given.
    const configured = await withCurrent('AUTH', { auto: false, summarizationProvider: MODEL, summarizationModel: MODEL })
    await expect(configured.compact.runSummarize(promptInput('history'), agent(configured.session, 'fallback'))).rejects.toMatchObject({ code: 'AUTH' })
    expect(configured.current.lastOptions).toBeUndefined()
    // When the current route is the one that failed, there is nothing else to try.
    const { ctx, compact } = await summarizerHarness([], failing('AUTH'))
    const same = await conversation(ctx, 1)
    await expect(compact.runSummarize(promptInput('history'), agent(same, 'fallback'))).rejects.toMatchObject({ code: 'AUTH' })
  })

  it.each([false, true])('restores the answered route from a JSON checkpoint and folds only the suffix (answer in suffix: %s)', async (answerInSuffix) => {
    const { ctx, compact } = await summarizerHarness([{ type: 'text', text: 'summary' }])
    ctx.llm.registerAdapter(['later'], new ScriptedAdapter([{ type: 'text', text: 'later summary' }]))
    const session = await conversation(ctx, 1)
    const checkpoint = JSON.parse(JSON.stringify(checkpointRowsOf(ctx, session))) as CheckpointRows
    expect(checkpoint['compactionAnsweredRoute']).toMatchObject({ ver: 1, val: { provider: MODEL, model: MODEL } })
    const cut = session.seq
    session.append('step/start', { turn: 2, step: 1 })
    session.append('request/header', { header: { config: { provider: 'later', model: 'later' } }, reason: 'change' })
    if (answerInSuffix) {
      session.append('assistant/message', {
        stream: [],
        turn: 2,
        step: 1,
        message: createMessage({
          role: 'assistant',
          content: [{ type: 'text', text: 'later answer' }],
          source: { kind: 'model', provider: 'later', model: 'later' },
        }),
      }, { surfaceOp: 'append' })
    }
    const events = session.snapshotEvents()
    const apply = vi.spyOn(answeredRouteProjectionDefinition, 'apply')
    onTestFinished(() => { apply.mockRestore() })
    // The rows seed the replayed data's cells as a read open seeds them from
    // the cache; the engine's first read then folds only the events after the cut.
    const restored = Session.fromData(memoryProvider(ctx).replayDecodedLog({
      header: session.header, events, inheritedEventCount: SessionLogOffset(0), eventState: 'shared-frozen',
    }, { checkpoint }), { mode: 'restore' })

    const expected = answerInSuffix ? 'later' : MODEL
    await expect(compact.runSummarize(promptInput('history'), agent(restored))).resolves
      .toMatchObject({ provider: expected, model: expected })
    expect(apply.mock.calls.map(([, event]) => event.seq)).toEqual(restored.snapshotEvents().slice(cut).map(event => event.seq))
    await expect(compact.runSummarize(promptInput('history'), agent(session))).resolves
      .toMatchObject({ provider: expected, model: expected })
  })

  it('keeps the answered-route state reference for unrelated events and an unchanged route', async () => {
    const { init, apply } = answeredRouteProjectionDefinition
    const events = (await conversation(fixtureCtx, 2)).snapshotEvents()
    const answers = events.filter(event => event.type === 'assistant/message')
    const first = apply(init(), answers[0]!)
    expect(first).toEqual({ provider: MODEL, model: MODEL })
    for (const event of events) expect(apply(first, event)).toBe(first)
    expect(apply(null, events.find(event => event.type === 'request/header')!)).toBeNull()
    expect(answers).toHaveLength(2)
  })

  it('registers the answered-route projection with the plugin and releases it on unload', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.use(LlmRuntime)
    await ctx.use(SessionStore)
    await ctx.use(PersistedSessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(TokenMeter)
    const fiber = ctx.use(BasicCompactionEngine, { auto: false })
    await fiber
    expect(checkpointRowsOf(ctx, await conversation(ctx, 1))).toHaveProperty('compactionAnsweredRoute')

    await fiber.dispose()
    expect(checkpointRowsOf(ctx, await conversation(ctx, 2))).not.toHaveProperty('compactionAnsweredRoute')
  })

  it('fails plugin activation when the answered-route projection cannot register', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.use(LlmRuntime)
    await ctx.use(SessionStore)
    await ctx.use(PersistedSessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(TokenMeter)
    await ctx.sessionProjections.register({ ...answeredRouteProjectionDefinition, stateVersion: 2 })

    await expect(ctx.use(BasicCompactionEngine, { auto: false })).rejects.toThrow('compactionAnsweredRoute')
    expect(ctx.get('compaction')).toBeUndefined()
  })

  it('records the model actually dispatched after one-shot stream routing', async () => {
    const { ctx, compact } = await summarizerHarness([{ type: 'text', text: 'unused' }])
    const routedAdapter = new ScriptedAdapter([{ type: 'text', text: 'routed summary' }])
    ctx.llm.registerAdapter(['routed-summary-provider'], routedAdapter)
    ctx.on('llm/stream', (options, next) => {
      options.provider = 'routed-summary-provider'
      options.model = 'routed-summary-model'
      return next()
    })

    const session = await conversation(ctx, 3, 'large history '.repeat(500))
    const nodes = session.surface.nodes
    await compact.compactRegion(nodes[0]!, nodes[3]!, agent(session, MODEL), SIGNAL)
    expect(session.snapshotEvents().findLast(event => event.type === 'compaction/summary')?.data).toMatchObject({
      summary: [{ type: 'text', text: 'routed summary' }],
      llmStreamCall: true,
      provider: 'routed-summary-provider',
      model: 'routed-summary-model',
    })
    expect(routedAdapter.lastOptions?.provider).toBe('routed-summary-provider')
    expect(routedAdapter.lastOptions?.model).toBe('routed-summary-model')
  })

  it('fails clearly when no complete summarization target can be resolved', async () => {
    const ctx = new Context()
    await ctx.use(LlmRuntime)
    await ctx.use(PersistedSessionDataService)
    await ctx.use(SessionProjectionRegistry)
    void new TokenMeter(ctx)
    const compact = new ExposedCompactionEngine(ctx, { auto: false })
    await expect(compact.runSummarize(promptInput('history'), agent(await createDetachedSession(ctx, { id: brandString<SessionId>('model-less') }))))
      .rejects.toThrow(/no provider\/model available for summarization/)
  })

  it('uses a complete AgentOptions target when no durable route exists', async () => {
    const { adapter, compact, ctx } = await summarizerHarness([{ type: 'text', text: 'summary' }])
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('headerless-summary') })

    await expect(compact.runSummarize(promptInput('history'), agent(session, MODEL))).resolves.toMatchObject({
      provider: MODEL,
      model: MODEL,
    })
    expect(adapter.lastOptions).toMatchObject({ provider: MODEL, model: MODEL })
  })

  it.each([
    { provider: '', model: MODEL },
    { provider: MODEL },
    { provider: MODEL, model: '' },
  ])('rejects incomplete AgentOptions target %#', async (options) => {
    const { compact, ctx } = await summarizerHarness([{ type: 'text', text: 'unused' }])
    const owner = {
      session: await createUnpublishedSession(ctx, { id: brandString<SessionId>(`incomplete-${String(options.model)}`) }) as SessionInterface,
      options,
    } as Agent
    await expect(compact.runSummarize(promptInput('history'), owner))
      .rejects.toThrow(/no provider\/model available for summarization/)
  })

  it.each([
    [{ kind: 'error', failure: { message: 'provider failed', code: 'PROVIDER' } }, 'PROVIDER', /provider failed/],
    [{ kind: 'error', failure: { message: 'opaque', code: 'UNKNOWN' } }, 'UNKNOWN', /opaque/],
    [{ kind: 'aborted', failure: { message: 'summarization aborted', code: 'ABORTED' } }, 'ABORTED', /aborted/],
    [{ kind: 'max-tokens' }, 'MAX_TOKENS', /token cap/],
  ] as Array<[(StreamChunk & { type: 'finish' })['reason'], string | undefined, RegExp]>) (
    'rejects terminal finish %#',
    async (finish, code, pattern) => {
      const { compact, ctx } = await summarizerHarness([], finish)
      let thrown: unknown
      try {
        await compact.runSummarize(promptInput('history'), agent(await conversation(ctx, 1), MODEL))
      } catch (error: unknown) {
        thrown = error
      }
      expect(thrown).toBeInstanceOf(Error)
      expect((thrown as Error).message).toMatch(pattern)
      expect((thrown as Error & { code?: string }).code).toBe(code)
    },
  )

  it('rejects empty or reasoning-only successful output', async () => {
    const { compact, ctx } = await summarizerHarness([{ type: 'reasoning', text: 'private' }])
    await expect(compact.runSummarize(promptInput('history'), agent(await conversation(ctx, 1), MODEL)))
      .rejects.toThrow(/no text summary content/)
  })

  it('rejects image summary output instead of silently dropping it', async () => {
    const { compact, ctx } = await summarizerHarness([
      {
        type: 'image',
        attachment: {
          attachmentId: brandString<AttachmentId>(`sha256:${'b'.repeat(64)}`),
          mediaType: 'image/png',
          bytes: 1,
          width: 1,
          height: 1,
        },
      },
      { type: 'text', text: 'partial summary' },
    ])
    await expect(compact.runSummarize(promptInput('history'), agent(await conversation(ctx, 1), MODEL)))
      .rejects.toMatchObject({ code: 'UNSUPPORTED_CONTENT' })
  })

  it('rejects image summary output', async () => {
    const { compact, ctx } = await summarizerHarness([{
      type: 'image',
      attachment: {
        attachmentId: brandString<AttachmentId>(`sha256:${'c'.repeat(64)}`),
        mediaType: 'image/png',
        bytes: 1,
        width: 1,
        height: 1,
      },
    }])
    await expect(compact.runSummarize(promptInput('history'), agent(await conversation(ctx, 1), MODEL)))
      .rejects.toMatchObject({ code: 'UNSUPPORTED_CONTENT' })
  })
})

describe('model-switch pressure', () => {

  /** Propose a step on `config`'s route; resolves to that config once pre-step admits the step. */
  async function request(ctx: Context, session: Session, config: LlmCallConfig, signal = SIGNAL) {
    const { provider, model, reasoningEffort } = config
    await agentEvents(ctx, agent(session, MODEL)).waterfall(
      'agent/pre-step',
      {
        turn: 5, step: 1, signal, messages: [],
        modelSelection: { provider, model, ...reasoningEffort === undefined ? {} : { reasoningEffort } },
      },
      () => Promise.resolve({ kind: 'enter' as const, messages: [] }),
    )
    return config
  }

  function harness(
    config: BasicCompactionConfig = {},
    finish?: Extract<StreamChunk, { type: 'finish' }>['reason'],
  ) {
    const ctx = new Context()
    void new LlmRuntime(ctx)
    new PersistedSessionDataService(ctx)
    new SessionProjectionRegistry(ctx)
    void new TokenMeter(ctx)
    onTestFinished(() => ctx.fiber.dispose())
    const adapter = new ScriptedAdapter([{ type: 'text', text: 'checkpoint' }], finish)
    ctx.llm.registerAdapter(['small'], new ContextAdapter(1_000))
    ctx.llm.registerAdapter([MODEL], adapter)
    const compact = new BasicCompactionEngine(ctx, {
      headroomTokens: 0, maxTokens: 32, thresholdRatio: 0.5, retainTokens: 100, ...config,
    })
    return { ctx, adapter, compact }
  }

  it('checks the newly selected window and summarizes with the previous model before the step opens', async () => {
    const { ctx, adapter } = harness()
    const session = await conversation(fixtureCtx, 4, 'fixture '.repeat(80))
    const previous = session.requestHeader()
    const selected = { provider: 'small', model: 'small' }
    const before = ctx.tokenMeter.measure(session).totalTokens
    expect(before).toBeGreaterThan(1_000)

    await expect(request(ctx, session, selected)).resolves.toEqual(selected)

    expect(adapter.lastOptions).toMatchObject({ provider: MODEL, model: MODEL, purpose: 'compaction' })
    expect(ctx.tokenMeter.measure(session, { config: selected }).totalTokens).toBeLessThan(500)
    expect(session.requestHeader()).toEqual(previous)
    expect(session.snapshotEvents().filter(event => event.type === 'compaction/summary'))
      .toHaveLength(1)
  })

  it('prunes before summarizing for the destination even when the gain is small', async () => {
    const { ctx } = harness({ retainTokens: 0 })
    const pruner = new ToolResultPruner(ctx, { thresholdChars: 100, headChars: 20, tailChars: 10 })
    const session = await oversizedToolResult(fixtureCtx, 3_000, true)
    expect(ctx.tokenMeter.measure(session).totalTokens - pruner.estimateSavings(session)).toBeGreaterThan(500)

    await request(ctx, session, { provider: 'small', model: 'small' })

    const types = session.snapshotEvents().map(event => event.type)
    expect(types).toContain('compaction/summary')
    expect(types).toContain('compaction/prune')
    expect(types.indexOf('compaction/prune')).toBeLessThan(types.indexOf('compaction/start'))
    expect(ctx.tokenMeter.measure(session).totalTokens).toBeLessThan(500)
  })

  it('carries a caller-set output reservation into the destination window with its retention policy', async () => {
    const { ctx, adapter } = harness({
      modelPolicies: [{ provider: 'small', model: 'small', retainTokens: 0 }],
    })
    const session = await conversation(fixtureCtx, 2)
    session.append('request/header', { header: { config: { provider: MODEL, model: MODEL, maxTokens: 700 } }, reason: 'change' })
    expect(ctx.tokenMeter.measure(session).totalTokens).toBeLessThan(500)
    await request(ctx, session, { provider: 'small', model: 'small', reasoningEffort: brandString<ReasoningEffortId>('low') })
    expect(adapter.lastOptions).toBeDefined()
    expect(ctx.tokenMeter.measure(session).totalTokens).toBeLessThan(300)
  })

  it('drops an adapter-defaulted output reservation so the destination materializes its own', async () => {
    const { ctx, adapter } = harness({
      modelPolicies: [{ provider: 'small', model: 'small', retainTokens: 0 }],
    })
    const session = await conversation(fixtureCtx, 2)
    session.append('request/header', {
      header: { config: { provider: MODEL, model: MODEL, maxTokens: 700 }, adapterDefaults: { maxTokens: true } },
      reason: 'change',
    })
    await request(ctx, session, { provider: 'small', model: 'small' })
    expect(adapter.lastOptions).toBeUndefined()
  })

  it.each([false, true])('requires a valid small-window policy even for short history (override: %s)', async (override) => {
    const { ctx, adapter } = harness({
      headroomTokens: 32_768, maxTokens: 32_768,
      modelPolicies: override ? [{ provider: '64k', model: '64k', headroomTokens: 4_096, maxTokens: 4_096 }] : [],
    })
    ctx.llm.registerAdapter(['64k'], new ContextAdapter(32_768))
    const session = await conversation(fixtureCtx, 1, 'short')
    const selected = { provider: '64k', model: '64k', maxTokens: 4_096 }
    await expect(request(ctx, session, selected)).resolves.toEqual(selected)
    expect(adapter.lastOptions).toBeUndefined()
  })

  it('requires a valid small-window policy when the headroom is set explicitly', async () => {
    // Used as given, an explicit headroom this large leaves the 64K window no pressure budget.
    const { ctx, adapter } = harness({ headroomTokens: 70_000, maxTokens: 4_096 })
    ctx.llm.registerAdapter(['64k'], new ContextAdapter(65_536))
    const session = await conversation(fixtureCtx, 1, 'short')
    const previous = session.requestHeader()
    await expect(request(ctx, session, { provider: '64k', model: '64k', maxTokens: 4_096 })).rejects.toMatchObject({ code: 'MODEL_SWITCH_COMPACTION_FAILED' })
    expect(session.requestHeader()).toEqual(previous)
    expect(adapter.lastOptions).toBeUndefined()
  })

  it('repeatedly summarizes on the previous route until destination pressure is below threshold', async () => {
    const { ctx, adapter } = harness()
    const first = new ScriptedAdapter([{ type: 'text', text: 'm'.repeat(1_600) }])
    const calls = vi.spyOn(adapter, 'stream').mockImplementationOnce(options => first.stream(options))
    const session = await conversation(fixtureCtx, 4, 'fixture '.repeat(80))
    const previous = session.requestHeader()
    const selected = { provider: 'small', model: 'small' }

    await expect(request(ctx, session, selected)).resolves.toEqual(selected)

    expect(calls).toHaveBeenCalledTimes(2)
    for (const [options] of calls.mock.calls) expect(options).toMatchObject({ provider: MODEL, model: MODEL })
    expect(session.snapshotEvents().filter(event => event.type === 'compaction/summary')).toHaveLength(2)
    expect(ctx.tokenMeter.measure(session, { config: selected }).totalTokens).toBeLessThan(500)
    expect(session.requestHeader()).toEqual(previous)
  })

  it.each(['summary error', 'non-shrinking summary', 'cancellation'] as const)(
    'keeps the first checkpoint and permits retry after a second-attempt %s',
    async (failure) => {
      const { ctx, adapter } = harness()
      const first = new ScriptedAdapter([{ type: 'text', text: 'm'.repeat(1_600) }])
      const second = failure === 'non-shrinking summary' ? first : new ScriptedAdapter([], {
        kind: 'error', failure: { code: 'AUTH', message: 'summary credentials expired' },
      })
      const controller = new AbortController()
      const cancelled = new Error('cancel second summary')
      vi.spyOn(adapter, 'stream')
        .mockImplementationOnce(options => first.stream(options))
        .mockImplementationOnce((options) => {
          if (failure === 'cancellation') controller.abort(cancelled)
          return second.stream(options)
        })
      const session = await conversation(fixtureCtx, 4, 'fixture '.repeat(80))
      const previous = session.requestHeader()
      const selected = { provider: 'small', model: 'small' }

      const switching = request(ctx, session, selected, controller.signal)
      if (failure === 'cancellation') await expect(switching).rejects.toBe(cancelled)
      else await expect(switching).rejects.toMatchObject({ code: 'MODEL_SWITCH_COMPACTION_FAILED' })

      expect(session.requestHeader()).toEqual(previous)
      expect(session.snapshotEvents().filter(event => event.type === 'compaction/summary')).toHaveLength(1)
      expect(session.snapshotEvents().filter(event => event.type === 'compaction/start')).toHaveLength(2)
      expect(session.snapshotEvents().filter(event => event.type === 'compaction/end')).toHaveLength(2)
      expect(session.deriveMessages().some(message => message.source.kind === 'compact-checkpoint')).toBe(true)
      await expect(request(ctx, session, selected)).resolves.toEqual(selected)
      expect(ctx.tokenMeter.measure(session, { config: selected }).totalTokens).toBeLessThan(500)
    },
  )

  it('stops after the destination retry budget while retaining completed checkpoints', async () => {
    const { ctx, adapter } = harness({ compactionRetries: 2 })
    const calls = vi.spyOn(adapter, 'stream')
    for (const length of [1_600, 1_500, 1_400]) {
      const summary = new ScriptedAdapter([{ type: 'text', text: 'm'.repeat(length) }])
      calls.mockImplementationOnce(options => summary.stream(options))
    }
    const session = await conversation(fixtureCtx, 4, 'fixture '.repeat(80))
    const previous = session.requestHeader()
    const switching = request(ctx, session, { provider: 'small', model: 'small' })

    await expect(switching).rejects.toThrow('still above threshold after 3 compaction attempts')

    expect(calls).toHaveBeenCalledTimes(3)
    expect(session.requestHeader()).toEqual(previous)
    expect(session.snapshotEvents().filter(event => event.type === 'compaction/summary')).toHaveLength(3)
    expect(session.snapshotEvents().filter(event => event.type === 'compaction/end')).toHaveLength(3)
  })

  it('retains an explicit summary target when switching models', async () => {
    const { ctx, adapter } = harness({ summarizationProvider: 'summary', summarizationModel: 'summary' })
    ctx.llm.registerAdapter(['summary'], adapter)
    const session = await conversation(fixtureCtx, 4)
    await request(ctx, session, { provider: 'small', model: 'small' })
    expect(adapter.lastOptions).toMatchObject({ provider: 'summary', model: 'summary' })
  })

  it('skips initial, unchanged, below-threshold, disabled and already cancelled steps', async () => {
    const { ctx, adapter } = harness()
    const selected = { provider: 'small', model: 'small' }
    await request(ctx, await createDetachedSession(fixtureCtx, { id: brandString<SessionId>('initial-switch') }), selected)
    await request(ctx, await conversation(fixtureCtx, 4), { provider: MODEL, model: MODEL })
    await request(ctx, await conversation(fixtureCtx, 1), selected)
    await request(ctx, await conversation(fixtureCtx, 4), selected, AbortSignal.abort('cancelled'))
    expect(adapter.lastOptions).toBeUndefined()
    const disabled = harness({ auto: false })
    await request(disabled.ctx, await conversation(fixtureCtx, 4), selected)
    expect(disabled.adapter.lastOptions).toBeUndefined()
  })

  it('rejects a failed summary without committing the destination model', async () => {
    const { ctx } = harness({}, {
      kind: 'error', failure: { code: 'AUTH', message: 'summary credentials expired' },
    })
    const session = await conversation(fixtureCtx, 4)
    const previous = session.requestHeader()
    const nodes = [...session.surface.nodes]
    const switching = request(ctx, session, { provider: 'small', model: 'small' })
    await expect(switching).rejects.toMatchObject({ code: 'MODEL_SWITCH_COMPACTION_FAILED' })
    await expect(switching).rejects.toThrow('summary credentials expired')
    expect(session.requestHeader()).toEqual(previous)
    expect(session.surface.nodes).toEqual(nodes)
    // The destination is tried as the fallback; its failure is reported after the first reason.
    const end = session.snapshotEvents().at(-1)
    expect(end?.type).toBe('compaction/end')
    expect(String((end?.data as { readonly error?: unknown } | undefined)?.error))
      .toMatch(/^summary credentials expired; summarizing on small\/small also failed/u)
  })

  it('summarizes on the destination when the model that last answered can no longer be reached', async () => {
    const { ctx } = harness({}, {
      kind: 'error', failure: { code: 'NO_ADAPTER', message: 'no adapter registered for provider "gone"' },
    })
    class SummarizingContextAdapter extends ContextAdapter {
      calls = 0
      override async * stream(): AsyncIterable<StreamChunk> {
        this.calls++
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text: 'checkpoint' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    }
    const destination = new SummarizingContextAdapter(1_000)
    ctx.llm.registerAdapter(['reachable'], destination)
    const session = await conversation(fixtureCtx, 4, 'fixture '.repeat(80))
    const selected = { provider: 'reachable', model: 'reachable' }
    await expect(request(ctx, session, selected)).resolves.toEqual(selected)
    expect(destination.calls).toBe(1)
    expect(session.snapshotEvents().filter(event => event.type === 'compaction/summary')).toHaveLength(1)
  })

  it('rejects an oversized indivisible tail instead of accepting the switch', async () => {
    const { ctx } = harness()
    const session = await conversation(fixtureCtx, 1, 'large '.repeat(800))
    await expect(request(ctx, session, { provider: 'small', model: 'small' }))
      .rejects.toMatchObject({ code: 'MODEL_SWITCH_COMPACTION_FAILED' })
    expect(session.requestHeader()?.config.provider).toBe(MODEL)
  })

  it('rejects pressure with no compactable span before making a summary call', async () => {
    const { ctx, adapter } = harness()
    const session = await createDetachedSession(fixtureCtx, { id: brandString<SessionId>('indivisible-switch') })
    session.append('request/header', { header: { config: { provider: MODEL, model: MODEL } }, reason: 'initial' })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'large '.repeat(800) }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const switching = request(ctx, session, { provider: 'small', model: 'small' })
    await expect(switching).rejects.toMatchObject({ code: 'MODEL_SWITCH_COMPACTION_FAILED' })
    await expect(switching).rejects.toThrow('no safe compaction range')
    expect(adapter.lastOptions).toBeUndefined()
  })

  it('reports a non-Error capacity failure without changing the route', async () => {
    const { ctx } = harness()
    vi.spyOn(ctx.llm, 'resolveModelInfo').mockRejectedValueOnce('capacity lookup unavailable')
    const session = await conversation(fixtureCtx, 4)
    const switching = request(ctx, session, { provider: 'small', model: 'small' })
    await expect(switching).rejects.toMatchObject({ code: 'MODEL_SWITCH_COMPACTION_FAILED' })
    await expect(switching).rejects.toThrow('capacity lookup unavailable')
    expect(session.requestHeader()?.config.provider).toBe(MODEL)
  })

  it('preserves cancellation while resolving the destination capacity', async () => {
    const { ctx, adapter } = harness()
    const controller = new AbortController()
    const cancelled = new Error('cancel destination check')
    vi.spyOn(ctx.llm, 'resolveModelInfo').mockImplementationOnce(async () => {
      controller.abort(cancelled)
      throw cancelled
    })
    await expect(request(ctx, await conversation(fixtureCtx, 4), { provider: 'small', model: 'small' }, controller.signal))
      .rejects.toBe(cancelled)
    expect(adapter.lastOptions).toBeUndefined()
  })

  it('removes the switch check when the contributing plugin is unloaded', async () => {
    const ctx = createContext()
    onTestFinished(() => ctx.fiber.dispose())
    const fiber = ctx.use(BasicCompactionEngine, { headroomTokens: 0, maxTokens: 32 })
    await fiber
    await fiber.dispose()
    const selected = { provider: 'missing', model: 'missing' }
    await expect(request(ctx, await conversation(ctx, 4), selected)).resolves.toEqual(selected)
  })
})

describe('automatic listener and loader composition', () => {

  function preStep(ctx: Context, owner: Agent, signal = SIGNAL) {
    return agentEvents(ctx, owner).waterfall(
      'agent/pre-step', { modelSelection: { provider: MODEL, model: MODEL }, messages: [], turn: 1, step: 1, signal },
      () => Promise.resolve({ kind: 'enter' as const, messages: [] }),
    )
  }

  function recover(
    ctx: Context,
    owner: Agent,
    error: Error & { code?: string },
    signal = SIGNAL,
    next: () => Promise<RequestFinishAction> = () => Promise.resolve(undefined),
  ): Promise<boolean> {
    const failure: LlmFailure = { message: error.message, code: error.code ?? 'UNKNOWN' }
    const turn = owner.session.snapshotEvents().findLast(event => event.type === 'turn/start')?.data.turn ?? 1
    return agentEvents(ctx, owner).waterfall(
      'agent/request-finish',
      {
        turn, step: 1, attemptId: 'attempt-1' as never, config: { provider: 'test', model: 'model' },
        reason: { kind: 'error', failure }, retryPolicy: undefined, signal, startTime: 1, endTime: 2,
      },
      next,
    ).then(action => action?.kind === 'retry')
  }

  function overflow(message = 'provider overflow'): Error & { code: string } {
    return Object.assign(new Error(message), { code: CONTEXT_WINDOW_EXCEEDED_CODE })
  }

  it('compacts before a step above threshold using the durable routed model and remains idle below it', async () => {
    const ctx = createContext()
    const compact = new TestCompactionEngine(ctx, {
      headroomTokens: 0,
      maxTokens: 8192,
      thresholdRatio: 0.5,
      retainTokens: 180,
    })
    const pressured = await conversation(ctx, 4)
    await preStep(ctx, agent(pressured, 'unconfigured-agent-fallback'))
    expect(pressured.snapshotEvents().some(event => event.type === 'compaction/summary')).toBe(true)

    const small = await conversation(ctx, 1)
    await preStep(ctx, agent(small, MODEL))
    expect(small.snapshotEvents().some(event => event.type === 'compaction/start')).toBe(false)
    expect(compact.calls).toHaveLength(1)
  })

  it('skips pre-step pressure when the step signal is already aborted', async () => {
    const ctx = createContext()
    const compact = new TestCompactionEngine(ctx, {
      headroomTokens: 0,
      maxTokens: 8192,
      thresholdRatio: 0.5,
      retainTokens: 180,
    })
    const pressured = await conversation(ctx, 4)
    const compactIfNeeded = vi.spyOn(compact, 'compactIfNeeded')

    await expect(preStep(ctx, agent(pressured, MODEL), AbortSignal.abort('step aborted')))
      .resolves.toEqual({ kind: 'enter', messages: [] })

    expect(compactIfNeeded).not.toHaveBeenCalled()
    expect(pressured.snapshotEvents().some(event => event.type === 'compaction/start')).toBe(false)
  })

  it('warns and continues after operational failures, including non-Errors', async () => {
    const ctx = createContext()
    const warnings: string[] = []
    ctx.logger.warn = ((message: string) => void warnings.push(message)) as typeof ctx.logger.warn
    const compact = new TestCompactionEngine(ctx, {
      headroomTokens: 0,
      maxTokens: 8192,
      thresholdRatio: 0.5,
      retainTokens: 180,
    })
    compact.error = 'temporary failure'
    const session = await conversation(ctx, 4)

    await expect(preStep(ctx, agent(session, MODEL))).resolves.toEqual({ kind: 'enter', messages: [] })
    expect(warnings).toContainEqual(expect.stringContaining('temporary failure'))
    expect(session.snapshotEvents().some(event => event.type === 'compaction/summary')).toBe(false)
  })

  it('warns once per routed target when proactive pressure has no context metadata', async () => {
    const ctx = createContext()
    const warnings: string[] = []
    ctx.logger.warn = ((message: string) => void warnings.push(message)) as typeof ctx.logger.warn
    vi.spyOn(ctx.llm, 'resolveModelInfo').mockImplementation((provider, model) => Promise.resolve({
      provider,
      id: model,
      name: model,
    }))
    void new TestCompactionEngine(ctx, {
      headroomTokens: 0,
      maxTokens: 8192,
      thresholdRatio: 0.5,
      retainTokens: 180,
    })
    const session = await conversation(ctx, 4)

    await preStep(ctx, agent(session, MODEL))
    await preStep(ctx, agent(session, MODEL))

    expect(warnings).toEqual([
      expect.stringContaining(`no context capacity for ${MODEL}/${MODEL}`),
    ])
  })

  it('warns once per routed target when absolute retention exceeds its resolved threshold', async () => {
    const ctx = createContext()
    const warnings: string[] = []
    ctx.logger.warn = ((message: string) => void warnings.push(message)) as typeof ctx.logger.warn
    void new TestCompactionEngine(ctx, {
      headroomTokens: 0,
      maxTokens: 8192,
      thresholdRatio: 0.5,
      retainTokens: 500,
    })
    const session = await conversation(ctx, 4)

    await preStep(ctx, agent(session, MODEL))
    await preStep(ctx, agent(session, MODEL))

    expect(warnings).toEqual([
      expect.stringContaining('retainTokens (500) must be less than threshold tokens 500'),
    ])
  })

  it.each([1_000, 1_500])('warns once and continues when the output reserve is %i for a 1,000-token window', async (maxTokens) => {
    const ctx = createContext(1_000)
    const warnings: string[] = []
    ctx.logger.warn = ((message: string) => void warnings.push(message)) as typeof ctx.logger.warn
    vi.spyOn(ctx.llm, 'resolveModelInfo').mockResolvedValue({
      provider: MODEL,
      id: MODEL,
      name: MODEL,
      context: { contextWindow: 1_000 },
      defaultMaxTokens: maxTokens,
    })
    const compact = new TestCompactionEngine(ctx, {})
    const session = await conversation(ctx, 4)
    const before = session.snapshotEvents()

    await expect(preStep(ctx, agent(session, MODEL))).resolves.toEqual({ kind: 'enter', messages: [] })
    await expect(preStep(ctx, agent(session, MODEL))).resolves.toEqual({ kind: 'enter', messages: [] })

    expect(warnings).toEqual([
      expect.stringContaining(`reserves ${maxTokens} completion tokens`),
    ])
    expect(warnings[0]).toContain('configure the adapter model\'s contextWindow above the effective request maxTokens')
    expect(session.snapshotEvents()).toEqual(before)
    expect(compact.calls).toHaveLength(0)
  })

  it('force-compacts below normal pressure for canonical overflow and retries only after replacement', async () => {
    const ctx = createContext(10_000)
    void new TestCompactionEngine(ctx, {
      headroomTokens: 0,
      maxTokens: 8192,
      thresholdRatio: 1,
      retainTokens: 900,
    })
    const session = await conversation(ctx, 3)
    const beforeGeneration = session.surface.replaceGeneration
    const retainedSeq = session.surface.nodes.at(-1)!
    const threshold = 10_000
    expect(ctx.tokenMeter.measure(session).totalTokens).toBeLessThan(threshold)
    const decision = await recover(ctx, agent(session, 'unconfigured-agent-fallback'), overflow())

    expect(decision).toBe(true)
    expect(session.surface.replaceGeneration).toBe(beforeGeneration + 1)
    expect(session.snapshotEvents().some(event => event.type === 'compaction/summary')).toBe(true)
    expect(session.surface.nodes).toContain(retainedSeq)
  })

  it('authorizes overflow retry when pruning alone advances an indivisible surface', async () => {
    const ctx = createContext(10_000)
    void new ToolResultPruner(ctx, {
      thresholdChars: 100,
      headChars: 20,
      tailChars: 10,
    })
    const compact = new TestCompactionEngine(ctx, {
      headroomTokens: 0,
      maxTokens: 8192,
      thresholdRatio: 1,
      retainTokens: 900,
    })
    const session = await oversizedToolResult(ctx)

    expect(await recover(ctx, agent(session, MODEL), overflow())).toBe(true)
    expect(session.surface.replaceGeneration).toBe(1)
    expect(session.snapshotEvents().some(event => event.type === 'compaction/summary')).toBe(false)
    expect(compact.calls).toHaveLength(0)
  })

  it('continues overflow recovery with summarization on the pruned surface', async () => {
    const ctx = createContext(10_000)
    void new ToolResultPruner(ctx, {
      thresholdChars: 100,
      headChars: 20,
      tailChars: 10,
    })
    const compact = new TestCompactionEngine(ctx, {
      headroomTokens: 0,
      maxTokens: 8192,
      thresholdRatio: 1,
      retainTokens: 900,
    })
    const session = await toolConversation(ctx)

    expect(await recover(ctx, agent(session, MODEL), overflow())).toBe(true)
    expect(session.snapshotEvents().some(event => event.type === 'compaction/summary')).toBe(true)
    expect(compact.calls).toHaveLength(1)
    expect(summarizedText(compact.calls[0]!.input)).toContain('tool result middle pruned')
  })

  it('retries from a durable prune when later overflow summarization throws', async () => {
    const ctx = createContext(10_000)
    const warnings: string[] = []
    ctx.logger.warn = ((message: string) => void warnings.push(message)) as typeof ctx.logger.warn
    void new ToolResultPruner(ctx, {
      thresholdChars: 100,
      headChars: 20,
      tailChars: 10,
    })
    const compact = new TestCompactionEngine(ctx, {
      headroomTokens: 0,
      maxTokens: 8192,
      thresholdRatio: 1,
      retainTokens: 900,
    })
    compact.error = new Error('summary unavailable after prune')
    const session = await oversizedToolResult(ctx, 3_000, true)

    expect(await recover(ctx, agent(session, MODEL), overflow())).toBe(true)
    expect(session.surface.replaceGeneration).toBe(1)
    expect(session.snapshotEvents().filter(event => event.type === 'tool/result')).toHaveLength(2)
    expect(session.snapshotEvents().findLast(event => event.type === 'compaction/end')?.data)
      .toMatchObject({ error: 'summary unavailable after prune' })
    expect(warnings).toContainEqual(expect.stringContaining('retrying from the replacement surface'))
  })

  it('lets cancellation win when summary throws after a durable prune', async () => {
    const ctx = createContext(10_000)
    const controller = new AbortController()
    void new ToolResultPruner(ctx, {
      thresholdChars: 100,
      headChars: 20,
      tailChars: 10,
    })
    const compact = new TestCompactionEngine(ctx, {
      headroomTokens: 0,
      maxTokens: 8192,
      thresholdRatio: 1,
      retainTokens: 900,
    })
    compact.mutateDuringSummary = () => { controller.abort('cancelled during summary') }
    compact.error = new Error('summary cancelled after prune')
    const session = await oversizedToolResult(ctx, 3_000, true)

    expect(await recover(ctx, agent(session, MODEL), overflow(), controller.signal)).toBe(false)
    expect(session.surface.replaceGeneration).toBe(1)
  })

  it('preserves the newest whole tool-call/result pair during forced overflow compaction', async () => {
    const ctx = createContext()
    void new TestCompactionEngine(ctx, {
      headroomTokens: 0,
      maxTokens: 8192,
      thresholdRatio: 1,
      retainTokens: 90,
    })
    const session = await toolConversation(ctx, false)
    const newestAssistant = session.surface.nodes.at(-2)!
    const newestResult = session.surface.nodes.at(-1)!

    expect(await recover(ctx, agent(session, MODEL), overflow())).toBe(true)
    const currentAssistant = session.surface.nodes.find(node => node === newestAssistant)
    const currentResult = session.surface.nodes.find(node => node === newestResult)
    expect(currentAssistant).toBeDefined()
    expect(currentResult).toBeDefined()
    expect(toolPairingBalancedBefore(session, currentAssistant!)).toBe(true)
    expect(toolPairingBalancedAfter(session, currentResult!)).toBe(true)
  })

  it('does not retry when a backend reports success without replacing the surface', async () => {
    const ctx = createContext()
    const compact = new TestCompactionEngine(ctx)
    const session = await conversation(ctx, 2)
    const fakeResult: CompactionResult = {
      compactionId: brandString<CompactionId>('fake-compaction'),
      startSeq: SessionSeq(1),
      summarySeq: SessionSeq(2),
      endSeq: SessionSeq(3),
      summary: [{ type: 'text', text: 'fake' }],
      shadowedRange: { start: SessionSeq(1), end: SessionSeq(2) },
      shadowedSeqs: [SessionSeq(1), SessionSeq(2)],
      shadowedTokenCount: 10,
    }
    vi.spyOn(compact, 'compactIfNeeded').mockResolvedValue(fakeResult)

    expect(await recover(ctx, agent(session, MODEL), overflow())).toBe(false)
    expect(session.surface.replaceGeneration).toBe(0)
  })

  it('delegates downstream exactly once when no replacement is available', async () => {
    const ctx = createContext()
    const compact = new TestCompactionEngine(ctx)
    vi.spyOn(compact, 'compactIfNeeded').mockResolvedValue(null)
    const downstream = new Error('downstream recovery failed')
    let calls = 0

    await expect(recover(
      ctx,
      agent(await conversation(ctx, 2), MODEL),
      overflow(),
      SIGNAL,
      () => {
        calls += 1
        return Promise.reject(downstream)
      },
    )).rejects.toBe(downstream)
    expect(calls).toBe(1)
  })

  it('preserves the original provider error when recovery throws', async () => {
    const ctx = createContext()
    const warnings: string[] = []
    ctx.logger.warn = ((message: string) => void warnings.push(message)) as typeof ctx.logger.warn
    const compact = new TestCompactionEngine(ctx)
    compact.error = new Error('summary unavailable')
    const original = overflow('original provider overflow')

    expect(await recover(ctx, agent(await conversation(ctx, 3), MODEL), original)).toBe(false)
    expect(original).toMatchObject({
      message: 'original provider overflow',
      code: CONTEXT_WINDOW_EXCEEDED_CODE,
    })
    expect(warnings).toContainEqual(expect.stringContaining('preserving the original request error'))
  })

  it('delegates once when overflow recovery throws a non-Error value', async () => {
    const ctx = createContext()
    const warnings: string[] = []
    ctx.logger.warn = ((message: string) => void warnings.push(message)) as typeof ctx.logger.warn
    const compact = new TestCompactionEngine(ctx)
    compact.error = 'non-error recovery failure'
    const session = await conversation(ctx, 3)
    const generation = session.surface.replaceGeneration
    const original = overflow('original provider failure')
    let delegations = 0

    const decision = await recover(ctx, agent(session, MODEL), original, SIGNAL, () => {
      delegations += 1
      return Promise.resolve(undefined)
    })

    expect(decision).toBe(false)
    expect(delegations).toBe(1)
    expect(session.surface.replaceGeneration).toBe(generation)
    expect(original).toMatchObject({
      message: 'original provider failure',
      code: CONTEXT_WINDOW_EXCEEDED_CODE,
    })
    expect(warnings).toContainEqual(expect.stringContaining('non-error recovery failure'))
  })

  it('recovers an overflow for an unlisted routed model', async () => {
    const ctx = createContext()
    void new TestCompactionEngine(ctx)
    const session = await conversation(ctx, 2)
    session.append('request/header', {
      header: { config: { provider: 'unknown-routed-provider', model: 'unknown-routed-model' } },
      reason: 'resume',
    })
    expect(await recover(ctx, agent(session, MODEL), overflow('unlisted-model overflow')))
      .toBe(true)
  })

  it('delegates canonical overflow when no durable routed target exists', async () => {
    const ctx = createContext()
    void new TestCompactionEngine(ctx)
    const session = await createDetachedSession(ctx, { id: brandString<SessionId>('headerless-overflow') })
    session.append('turn/start', {
      turn: 1,
    })

    await expect(recover(ctx, agent(session, MODEL), overflow())).resolves.toBe(false)
  })

  it('honors retry caps and ignores non-context failures', async () => {
    const ctx = createContext()
    const compact = new TestCompactionEngine(ctx, { maxOverflowRetries: 1 })
    const compactSpy = vi.spyOn(compact, 'compactIfNeeded')
    const owner = agent(await conversation(ctx, 3), MODEL)
    expect(await recover(ctx, owner, Object.assign(new Error('rate limit'), { code: 'RATE_LIMIT' })))
      .toBe(false)
    expect(await recover(ctx, owner, overflow())).toBe(true)
    compactSpy.mockClear()
    expect(await recover(ctx, owner, overflow())).toBe(false)
    expect(compactSpy).not.toHaveBeenCalled()
  })

  it('applies the routed model override to the overflow retry cap', async () => {
    const ctx = createContext()
    const compact = new TestCompactionEngine(ctx, {
      headroomTokens: 0,
      maxTokens: 8192,
      maxOverflowRetries: 2,
      modelPolicies: [{
        provider: MODEL,
        model: MODEL,
        maxOverflowRetries: 1,
      }],
    })
    const compactSpy = vi.spyOn(compact, 'compactIfNeeded')
    const owner = agent(await conversation(ctx, 3), MODEL)

    expect(await recover(ctx, owner, overflow())).toBe(true)
    compactSpy.mockClear()
    expect(await recover(ctx, owner, overflow())).toBe(false)
    expect(compactSpy).not.toHaveBeenCalled()
  })

  it('does not retry when cancellation lands during an awaited compaction', async () => {
    const ctx = createContext()
    const compact = new TestCompactionEngine(ctx)
    const controller = new AbortController()
    compact.mutateDuringSummary = () => { controller.abort('cancelled during summary') }
    const session = await conversation(ctx, 3)
    const generation = session.surface.replaceGeneration

    expect(await recover(ctx, agent(session, MODEL), overflow(), controller.signal)).toBe(false)
    expect(session.surface.replaceGeneration).toBe(generation + 1)
  })

  it('maxOverflowRetries:0 disables recovery without disabling post-step pressure', async () => {
    const ctx = createContext()
    void new TestCompactionEngine(ctx, {
      headroomTokens: 0,
      maxTokens: 8192,
      maxOverflowRetries: 0,
      thresholdRatio: 0.5,
      retainTokens: 180,
    })
    const session = await conversation(ctx, 4)
    await preStep(ctx, agent(session, MODEL))
    const summaries = session.snapshotEvents().filter(event => event.type === 'compaction/summary').length
    expect(summaries).toBe(1)
    expect(await recover(ctx, agent(session, MODEL), overflow())).toBe(false)
    expect(session.snapshotEvents().filter(event => event.type === 'compaction/summary')).toHaveLength(summaries)
  })

  it('auto:false installs neither automatic listener', async () => {
    const ctx = createContext()
    void new TestCompactionEngine(ctx, {
      headroomTokens: 0,
      maxTokens: 8192,
      auto: false,
      thresholdRatio: 0.5,
      retainTokens: 180,
    })
    const session = await conversation(ctx, 4)
    await preStep(ctx, agent(session, MODEL))
    expect(session.snapshotEvents().some(event => event.type === 'compaction/start')).toBe(false)
    expect(await recover(ctx, agent(session, MODEL), overflow())).toBe(false)
  })

  it('loads and disposes the real zero-config service stack', async () => {
    const ctx = new Context()
    await ctx.use(LlmRuntime)
    await ctx.use(SessionStore)
    await ctx.use(PersistedSessionDataService)
    await ctx.use(SessionProjectionRegistry)
    const meterFiber = ctx.use(TokenMeter)
    await meterFiber
    const compactFiber = ctx.use(BasicCompactionEngine, { auto: false })
    await compactFiber

    expect(ctx.get('compaction')).toBeInstanceOf(BasicCompactionEngine)
    await compactFiber.dispose()
    expect(ctx.get('compaction')).toBeUndefined()
    await meterFiber.dispose()
    expect(ctx.get('tokenMeter')).toBeUndefined()
  })

  it('removes its automatic listener with the plugin fiber', async () => {
    const ctx = new Context()
    await ctx.use(LlmRuntime)
    await ctx.use(SessionStore)
    await ctx.use(PersistedSessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(TokenMeter)
    const fiber = ctx.use(TestCompactionEngine, {
      thresholdRatio: 0.5,
      retainTokens: 180,
    })
    await fiber
    await fiber.dispose()

    const session = await conversation(ctx, 4)
    await preStep(ctx, agent(session, MODEL))
    expect(session.snapshotEvents().some(event => event.type === 'compaction/start')).toBe(false)
    expect(await recover(ctx, agent(session, MODEL), overflow())).toBe(false)
  })
})

describe('route-priced image pressure', () => {

  const IMAGE_VISUAL_TOKENS = 300
  const IMAGE_HANDLE_TEXT = 'request preview'

  class PricedContextAdapter extends ContextAdapter {
    override imageRequestPricing(): { priceImages: (images: readonly unknown[]) => Array<{ visualTokens: number; text: string }> } {
      return {
        priceImages: images => images.map(() => ({
          visualTokens: IMAGE_VISUAL_TOKENS,
          text: IMAGE_HANDLE_TEXT,
        })),
      }
    }
  }

  function pricedContext(contextWindow = 1_000): Context {
    const ctx = new Context()
    void new LlmRuntime(ctx)
    new PersistedSessionDataService(ctx)
    new SessionStore(ctx)
    new SessionProjectionRegistry(ctx)
    void new TokenMeter(ctx)
    ctx.llm.registerAdapter([MODEL], new PricedContextAdapter(contextWindow))
    return ctx
  }

  /** Closed short-text turns whose user messages each carry one image. */
  async function imageConversation(ctx: Context, turns = 4): Promise<Session> {
    const session = await createDetachedSession(ctx, { id: brandString<SessionId>(`image-dense-${turns}`) })
    for (let turn = 1; turn <= turns; turn += 1) {
      session.append('turn/start', { turn })
      session.append('user/message', createUserMessage({
        content: [
          { type: 'text', text: `image turn ${turn}` },
          {
            type: 'image',
            attachment: {
              attachmentId: brandString<AttachmentId>(`sha256:${String(turn).repeat(8)}`),
              mediaType: 'image/png',
              bytes: 2048,
              width: 800,
              height: 800,
              name: `shot-${turn}`,
            },
          },
        ],
        source: { kind: 'user' },
      }), { surfaceOp: 'append' })
      session.append('step/start', { turn, step: 1 })
      if (turn === 1) {
        session.append('request/header', {
          header: { config: { provider: MODEL, model: MODEL } },
          reason: 'initial',
        })
      }
      session.append('assistant/message', {
        stream: [],
        turn,
        step: 1,
        message: createMessage({
          role: 'assistant',
          content: [{ type: 'text', text: `ok ${turn}` }],
          source: {
            kind: 'model',
            ...{ provider: MODEL, model: MODEL },
          },
        }),
      }, { surfaceOp: 'append' })
      session.append('step/end', { turn, step: 1 })
      session.append('turn/end', { turn, reason: { kind: 'completed' } })
    }
    session.append('turn/start', { turn: turns + 1 })
    return session
  }

  it('selects an image-dense range only when the routed price counts visual tokens', async () => {
    const session = await imageConversation(fixtureCtx)
    const routed = pricedContext().tokenMeter.measure(session)
    const neutral = createContext().tokenMeter.measure(session)

    expect(routed.surfaceTokens).toBeGreaterThan(neutral.surfaceTokens + 4 * IMAGE_VISUAL_TOKENS - 200)
    expect(routed.nodes.map(node => node.seq)).toEqual(neutral.nodes.map(node => node.seq))
    expect(routed.nodes.map(node => node.heuristicTokens)).toEqual(neutral.nodes.map(node => node.tokens))

    // The same verbatim tail budget retains almost everything under the
    // neutral heuristic but forces a cut once visual tokens are counted.
    expect(selectCompactableRange(session, neutral, 350)).toBeNull()
    const range = selectCompactableRange(session, routed, 350)
    expect(range).not.toBeNull()
  })

  it('accepts a summary larger than the span heuristic when the route price shrinks', async () => {
    // A single short image message prices below a framed summary under the
    // fixed heuristic but far above it under the route: the shrink comparison
    // must ask whether the replacement lowers route pressure.
    const ctx = pricedContext(1_000)
    const session = await imageConversation(ctx, 1)
    const before = ctx.tokenMeter.measure(session)
    const imageNode = before.nodes[0]!
    const compact = new TestCompactionEngine(ctx, { auto: false })
    compact.summary = [{
      type: 'text',
      text: 'summary text sized between the heuristic and route prices of the shadowed image message, '
        + 'long enough that the fixed heuristic alone would reject it as not smaller '
        + 'while the route-priced comparison accepts the pressure reduction.',
    }]
    const framed = ctx.tokenMeter.estimateMessage(createUserMessage({
      content: frameSummary(compact.summary),
      source: { kind: 'test' },
    }))
    expect(framed).toBeGreaterThan(imageNode.heuristicTokens)
    expect(framed).toBeLessThan(imageNode.tokens)

    const result = await compact.compactRegion(imageNode.seq, imageNode.seq, agent(session), SIGNAL)
    expect(result.shadowedSeqs).toEqual([imageNode.seq])
    expect(result.shadowedTokenCount).toBe(imageNode.heuristicTokens)
  })

  it('triggers pressure compaction from routed visual tokens and logs heuristic shadow prices', async () => {
    const ctx = pricedContext(1_000)
    const session = await imageConversation(ctx)
    const before = ctx.tokenMeter.measure(session)
    const compact = new TestCompactionEngine(ctx, {
      headroomTokens: 0,
      maxTokens: 8192,
      auto: false,
      thresholdRatio: 0.8,
      retainTokens: 350,
    })

    // The same history stays below the 800-token threshold without pricing.
    const neutralResult = await compactIfNeeded(service({
      auto: false,
      thresholdRatio: 0.8,
      retainTokens: 350,
    }), session)
    expect(neutralResult).toBeNull()

    const result = await compact.compactIfNeeded(agent(session), 'pressure', SIGNAL)
    expect(result).not.toBeNull()
    const summaryEvent = session.snapshotEvents().find(event => event.type === 'compaction/summary')
    expect(summaryEvent).toBeDefined()
    const shadowedHeuristic = before.nodes
      .filter(node => result?.shadowedSeqs.includes(node.seq))
      .reduce((total, node) => total + node.heuristicTokens, 0)
    expect(summaryEvent?.data.shadowedTokenCount).toBe(shadowedHeuristic)
  })
})
