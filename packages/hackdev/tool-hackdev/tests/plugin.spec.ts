import { describe, expect, it, vi } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import type { Agent } from '@hackdevcode/dsh-agent'
import AgentLoop from '@hackdevcode/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@hackdevcode/dsh-agent-loop-testkit'
import { brandString } from '@hackdevcode/dsh-brand'
import type { ToolCallId } from '@hackdevcode/dsh-llm/types'
import type { SessionId } from '@hackdevcode/dsh-session'
import SubagentRuntime, { STRUCTURED_OUTPUT_TOOL } from '@hackdevcode/dsh-subagent'
import * as spawn from '@hackdevcode/dsh-subagent-spawn-in-process'
import { defineContentToolFixture, executeToolFixture } from '@hackdevcode/dsh-tool-testkit'
import type { ToolExecutionResult } from '@hackdevcode/dsh-tools'
import { WorkflowEngine } from '@hackdevcode/dsh-workflow'
import type { WorkflowAgentOutcome, WorkflowResult, WorkflowRun, WorkflowStartRequest } from '@hackdevcode/dsh-workflow'
import type { WorkflowRunId } from '@hackdevcode/dsh-workflow/types'
import PtcWorkflowEngine from '@hackdevcode/dsh-workflow-ptc'
import { MockAdapter, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { mountPtcRuntime } from '../../../workflow/workflow-ptc/tests/setup.ts'
import { describeMembers, MAX_MEMBERS_CHARS, READ_ONLY_REFUSAL } from '../src/index.ts'
import type { RunMember } from '../src/index.ts'
import * as toolHackdev from '../src/index.ts'
import type { RoundtableReport } from '../src/render.ts'

/** An engine whose one run and its agents the test drives. */
class StubEngine extends WorkflowEngine {
  request: WorkflowStartRequest | undefined
  private seq = 0
  private readonly id = brandString<WorkflowRunId>('run-1')
  private readonly result = Promise.withResolvers<WorkflowResult>()

  start(request: WorkflowStartRequest): WorkflowRun {
    this.request = request
    return {
      id: this.id,
      meta: request.meta,
      result: this.result.promise,
      cancel: (reason) => { this.settle({ value: null, stopReason: 'cancelled', ...reason === undefined ? {} : { error: reason } }) },
      dispose: () => Promise.resolve(),
    }
  }

  /** Start an agent and, with an outcome, end it. */
  member(label: string, outcome?: WorkflowAgentOutcome, childId = `child-${this.seq + 1}`): void {
    const agent = { seq: ++this.seq, label, phase: 'Swarm', childId: brandString<SessionId>(childId) }
    const info = { id: this.id, meta: this.request!.meta }
    this.emitWorkflowEvent('workflow/agent-start', info, agent)
    if (outcome !== undefined) this.emitWorkflowEvent('workflow/agent-end', info, { ...agent, outcome })
  }

  settle(result: Omit<WorkflowResult, 'agentsStarted'>): void {
    this.result.resolve({ ...result, agentsStarted: this.seq })
  }
}

async function setup(engine: typeof StubEngine | typeof PtcWorkflowEngine, script: ConstructorParameters<typeof MockAdapter>[0] = []) {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  const { cwd } = await mountPtcRuntime(ctx)
  await ctx.use(AgentLoop, {})
  await ctx.use(SubagentRuntime)
  await ctx.use(spawn, { providerName: 'spawn' })
  if (engine === StubEngine) await ctx.use(StubEngine)
  else await ctx.use(PtcWorkflowEngine, {})
  await ctx.use(toolHackdev, {})
  ctx.llm.registerAdapter(['mock'], new MockAdapter(script))
  const create = async (id: string): Promise<Agent> =>
    (await ctx.agents.create({ sessionId: brandString<SessionId>(id), agentOptions: { provider: 'mock', model: 'mock' }, meta: { cwd } })).agent
  return { ctx, create, parent: await create('parent') }
}

function call(
  ctx: Context, agent: Agent, name: string, args: unknown, signal = new AbortController().signal,
): Promise<ToolExecutionResult> {
  return executeToolFixture(ctx, { signal, callId: brandString<ToolCallId>(`call-${name}`), name, arguments: args, agent })
}

function textOf(result: ToolExecutionResult): string {
  return result.content.map(block => block.type === 'text' ? block.text : '').join('\n')
}

/** Start a swarm on the stub engine and wait until its run exists. */
async function startSwarm(signal?: AbortSignal) {
  const { ctx, parent, create } = await setup(StubEngine)
  const engine = ctx.workflowEngine as StubEngine
  const pending = call(ctx, parent, 'hackdev_swarm', { mission: 'Build a parser' }, signal)
  await vi.waitFor(() => { expect(engine.request).toBeDefined() })
  return { ctx, engine, pending, create }
}

const ROUNDTABLE: RoundtableReport = {
  kind: 'roundtable', question: 'q', answer: 'Key it by tenant.', confidence: 0.8, consensus: true, agreed: [], disputes: [], dissent: [],
  openQuestions: [], rounds: 1, summaries: [], members: [], posts: 0, board: [],
}

describe('read-only roles of a run', () => {
  it('may hand in their result through structured_output but use no unknown tool', async () => {
    const { ctx, engine, pending, create } = await startSwarm()
    for (const name of [STRUCTURED_OUTPUT_TOOL, 'mystery_tool']) {
      ctx.tools.register(defineContentToolFixture({
        name, description: name, parameters: {}, execute: () => Promise.resolve([{ type: 'text', text: `${name} ran` }]),
      }))
    }
    const planner = await create('planner')
    engine.member('Council: planner', undefined, 'planner')
    expect(textOf(await call(ctx, planner, STRUCTURED_OUTPUT_TOOL, {}))).toBe(`${STRUCTURED_OUTPUT_TOOL} ran`)
    const refused = await call(ctx, planner, 'mystery_tool', {})
    expect(refused.isError).toBe(true)
    expect(textOf(refused)).toContain(READ_ONLY_REFUSAL)
    engine.settle({ value: null, stopReason: 'cancelled' })
    await pending
  })

  it('deliver a structured answer in one attempt over the real engine', async () => {
    // Each reply is used once, in order: a refused call would take the next agent's reply and lose the consensus.
    const { ctx, parent } = await setup(PtcWorkflowEngine, [
      toolCallResponse('c1', STRUCTURED_OUTPUT_TOOL, { answer: 'Key it by tenant.', confidence: 0.75, posts: [] }),
      toolCallResponse('c2', STRUCTURED_OUTPUT_TOOL, { consensus: true, summary: 'Settled.', posts: [] }),
      toolCallResponse('c3', STRUCTURED_OUTPUT_TOOL, {
        answer: 'Tenant keys.', confidence: 0.9, agreed: [], disputes: [], dissent: [], openQuestions: [],
      }),
    ])
    const result = await call(ctx, parent, 'hackdev_roundtable', { question: 'Which cache key?', agents: 2, rounds: 1 })
    if (result.isError) throw new Error(textOf(result))
    expect(result.value).toMatchObject({
      result: { consensus: true, summaries: ['Round 1: Settled.'], members: [{ name: 'captain' }, { confidence: 0.75 }] },
    })
  })
})

describe('a run that ends early', () => {
  it.each([
    ['a timeout', { value: null, stopReason: 'error', error: 'workflow run timed out after 1000ms', errorCode: 'TIMEOUT' }, 'TIMEOUT', 'timed out after 1000ms'],
    ['a cancelled run', { value: null, stopReason: 'cancelled', error: 'stopped' }, 'CANCELLED', 'was cancelled (stopped)'],
    ['a failing script', { value: null, stopReason: 'error', error: 'TypeError: x is not a function' }, 'RUN_FAILED', 'TypeError: x is not a function'],
  ] as const)('names the finished and the unfinished agents after %s', async (_name, outcome, code, reason) => {
    const { engine, pending } = await startSwarm()
    engine.member('@parser (round 1)', 'completed')
    engine.member('@cli (round 1)', 'cancelled')
    engine.member('@docs (round 1)', 'failed')
    engine.member('@site (round 1)')
    engine.settle(outcome)
    const result = await pending
    expect(result.isError).toBe(true)
    expect(result.error?.info?.code).toBe(code)
    const text = textOf(result)
    expect(text).toContain(reason)
    expect(text).toContain('- finished: @parser (round 1) [Swarm]')
    expect(text).toContain('- stopped before finishing: @cli (round 1) [Swarm]')
    expect(text).toContain('- failed: @docs (round 1) [Swarm]')
    expect(text).toContain('- stopped before finishing: @site (round 1) [Swarm]')
    expect(text).toContain('continue from there instead of starting again')
  })

  it('adds nothing when no agent started', async () => {
    const { engine, pending } = await startSwarm()
    engine.settle({ value: null, stopReason: 'error', error: 'no runtime' })
    const text = textOf(await pending)
    expect(text).toContain('no runtime')
    expect(text).not.toContain('Agents of this run')
  })

  it('keeps the list in the recorded error when the person stops the turn', async () => {
    const controller = new AbortController()
    const { engine, pending } = await startSwarm(controller.signal)
    engine.member('@parser (round 1)', 'completed')
    controller.abort()
    const result = await pending
    expect(result.isError).toBe(true)
    // The model reads this recorded result in its next turn.
    expect(result.error?.info?.code).toBe('CANCELLED')
    expect(textOf(result)).toContain('was cancelled (parent step aborted)')
    expect(textOf(result)).toContain('- finished: @parser (round 1) [Swarm]')
  })

  it('does not change the result of a completed run', async () => {
    const { ctx, parent } = await setup(StubEngine)
    const engine = ctx.workflowEngine as StubEngine
    const pending = call(ctx, parent, 'hackdev_roundtable', { question: 'q' })
    await vi.waitFor(() => { expect(engine.request).toBeDefined() })
    engine.member('Roundtable: @captain (final answer)', 'completed')
    engine.settle({ value: ROUNDTABLE, stopReason: 'completed' })
    const result = await pending
    expect(result.isError).toBe(false)
    expect(textOf(result)).toContain('Key it by tenant.')
    expect(textOf(result)).not.toContain('Agents of this run')
  })
})

describe('describeMembers', () => {
  it('lists unfinished agents first and stays within its limits', () => {
    const finished = Array.from({ length: 60 }, (_, i): RunMember => ({ label: `Builder ${i}`, outcome: 'completed' }))
    const text = describeMembers([{ label: 'Splitter:\n  a' }, ...finished])
    const listed = text.split('\n').filter(line => line.startsWith('- '))
    expect(listed[0]).toBe('- stopped before finishing: Splitter: a')
    expect(listed[1]).toBe('- finished: Builder 59')
    expect(listed).toHaveLength(41)
    expect(listed.at(-1)).toBe('- and 21 more')
  })

  it('cuts long names and stays under the size limit', () => {
    const text = describeMembers(Array.from({ length: 200 }, () => ({ label: 'x'.repeat(500), phase: 'y'.repeat(500) })))
    expect(text.length).toBeLessThanOrEqual(MAX_MEMBERS_CHARS)
    expect(text).toMatch(/- and \d+ more\n/u)
    expect(text).toContain('instead of starting again')
  })

  it('does not cut a character in half', () => {
    const text = describeMembers([{ label: `${'x'.repeat(99)}\u{1F600}y` }])
    expect(text.isWellFormed()).toBe(true)
  })
})
