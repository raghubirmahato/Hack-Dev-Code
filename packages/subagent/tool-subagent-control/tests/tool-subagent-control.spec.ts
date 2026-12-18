import { executeToolFixture } from '@hackdevcode/dsh-tool-testkit'
import { agentEvents } from '@hackdevcode/dsh-agent'
import { mountWorkingDirectoryFixture } from '../../subagent/tests/working-directory-fixture.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@hackdevcode/cordis'
import { defineTool, projectToolSchema } from '@hackdevcode/dsh-tools'
import { ToolStep } from '@hackdevcode/dsh-tools/pipeline'
import { renderContextSnapshot } from '@hackdevcode/dsh-system-prompt'
import type { Agent } from '@hackdevcode/dsh-agent'
import { brandString } from '@hackdevcode/dsh-brand'
import type { ToolCallId } from '@hackdevcode/dsh-llm/types'
import { createUserMessage } from '@hackdevcode/dsh-llm'
import AgentLoop from '@hackdevcode/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@hackdevcode/dsh-agent-loop-testkit'
import { SESSION_FORMAT_VERSION } from '@hackdevcode/dsh-session'
import type { SessionId } from '@hackdevcode/dsh-session'
import * as JsonlSessionPersistence from '@hackdevcode/dsh-session-persistence-jsonl'
import SubagentRuntime, { SubagentError } from '@hackdevcode/dsh-subagent'
import TeamService from '@hackdevcode/dsh-agent-team'
import * as SubagentFork from '@hackdevcode/dsh-subagent-fork-in-process'
import * as SubagentSpawn from '@hackdevcode/dsh-subagent-spawn-in-process'
import type { GenerateOptions, StreamChunk } from '@hackdevcode/dsh-llm'
import { LlmAdapter } from '@hackdevcode/dsh-llm'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import * as tool from '../src/index.ts'
import { parkParent } from './park-parent.ts'
import { TestSessionQuery } from './test-session-query.ts'
import { loadStoredSession, seedStoredSession } from '../../subagent/tests/persistence-helpers.ts'
import { bindSubagentActivation } from '../../subagent/tests/manager-internals.ts'

/** One scripted response that may wait on a caller-released gate before streaming. */
interface GatedEntry {
  chunks: StreamChunk[]
  gate?: Promise<undefined>
}

/** Adapter whose entries can hold a model call open until the test releases it. */
class GatedAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []

  constructor(private script: GatedEntry[]) {
    super()
  }

  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    const entry = this.script.shift()
    if (!entry) throw new Error('GatedAdapter: script exhausted')
    if (entry.gate) await entry.gate
    for (const chunk of entry.chunks) {
      if (options.signal?.aborted) throw new Error('aborted')
      yield chunk
    }
  }
}

const testToolSignal = new AbortController().signal

const roots: string[] = []
const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

async function setupWith(adapter: MockAdapter | GatedAdapter, park = true, maxDepth = 1) {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  const root = mkdtempSync(join(tmpdir(), 'dsh-tool-subagent-control-'))
  roots.push(root)
  await ctx.plugin(JsonlSessionPersistence, { root })
  await ctx.plugin(TestSessionQuery)
  await ctx.plugin(AgentLoop, {})
  await mountWorkingDirectoryFixture(ctx)
  await ctx.plugin(SubagentRuntime, { maxDepth })
  await ctx.plugin(SubagentSpawn, { providerName: 'spawn' })
  await ctx.plugin(SubagentFork, { providerName: 'fork' })
  // Boards go to the test's own folder, never the user's home.
  const boardDir = join(root, 'boards')
  const controlFiber = await ctx.plugin(tool, { boardDir })
  ctx.llm.registerAdapter(['mock'], adapter)
  const parent = await ctx.agentLoop.create(brandString<SessionId>('parent'), { provider: 'mock', model: 'mock' })
  if (park) parkParent(ctx, parent)
  return { ctx, parent, adapter, boardDir, control: controlFiber, controlFiber }
}

async function setup(script: ConstructorParameters<typeof MockAdapter>[0]) {
  return setupWith(new MockAdapter(script))
}

function text(result: { content: readonly { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text).join('')
}

let calls = 0
function callTool(
  ctx: Context,
  name: string,
  args: unknown,
  agent?: unknown,
  signal: AbortSignal = testToolSignal,
) {
  return executeToolFixture(ctx, {
    signal,
    callId: brandString<ToolCallId>(`call-${++calls}`),
    name,
    arguments: args,
    ...agent !== undefined ? { agent: agent as never } : {},
  })
}

/** Wait until a child's Activation released its handle. */
async function waitNoActivation(ctx: Context, childId: SessionId): Promise<void> {
  await vi.waitFor(() => {
    expect(ctx.agents.get(childId)).toBeUndefined()
  }, { timeout: 5_000 })
}

describe('dsh-tool-subagent-control', () => {
  it('registers send_message once, globally, with the two required parameters', async () => {
    const { ctx } = await setup([])
    const schemas = ctx.tools.getAll().filter(schema => schema.name === 'send_message')
    expect(schemas).toHaveLength(1)
    expect(ctx.tools.get('send_message')?.host).toBe('independent')
    const props = (schemas[0]!.parameters as { properties?: Record<string, unknown> }).properties ?? {}
    expect(Object.keys(props).sort()).toEqual(['agent', 'message'])
    // The continuable path has no Task, so the schema must not promise one.
    expect(schemas[0]!.description).not.toContain('job_output')
    expect(schemas[0]!.description).not.toContain('job id')
    expect(schemas[0]!.description).toContain('receives it at its next step')
    expect(props.agent).toMatchObject({
      description: 'The name of another agent in your subagent tree, as shown by list_agents.',
    })
  })

  it('keeps the send_message definition and ordering byte-identical in a fork child', async () => {
    const release = Promise.withResolvers<undefined>()
    const { ctx, parent, adapter } = await setupWith(new GatedAdapter([
      { chunks: textResponse('parent done') },
      { chunks: textResponse('child done'), gate: release.promise },
    ]), false)
    parent.followup(createUserMessage({
      content: [{ type: 'text', text: 'parent work' }],
      source: { kind: 'user' },
    }))
    await parent.whenIdle()
    parkParent(ctx, parent)
    const started = await ctx.subagents.startActivation({
      delivery: 'parent',
      provider: 'fork',
      label: 'fork child',
      prompt: [{ type: 'text', text: 'fork task' }], parent,
      signal: testToolSignal,
    })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(2) })
    const child = ctx.agents.get(started.childId)
    if (child === undefined) throw new Error('expected a live fork child')

    const parentSchemas = ctx.tools.getAll(parent).map(tool => projectToolSchema(tool, true))
    const childSchemas = ctx.tools.getAll(child).map(tool => projectToolSchema(tool, true))
    expect(JSON.stringify(childSchemas)).toBe(JSON.stringify(parentSchemas))
    expect(childSchemas.map(schema => schema.name)).not.toContain('report')

    release.resolve(undefined)
    await waitNoActivation(ctx, started.childId)
    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    const promptIndex = loaded.events.findIndex(event => event.type === 'user/message'
      && event.data.content.some(block => block.type === 'text' && block.text === 'fork task'))
    expect(loaded.meta.isSeeded).toBe(true)
    expect(promptIndex).toBeGreaterThanOrEqual(loaded.inheritedEventCount)
    const prompt = loaded.events[promptIndex]
    if (prompt?.type !== 'user/message') throw new Error('expected the initial fork task')
    const texts = prompt.data.content.flatMap(block => block.type === 'text' ? [block.text] : [])
    expect(texts.slice(0, 2)).toEqual(['Agent lead sent a message: ', 'fork task'])
    expect(texts[2]).toContain('Your final answer is delivered automatically')
    expect(texts[2]).not.toContain('send_message')
    expect(JSON.stringify(adapter.requests[1]!.messages)).toContain('You are a subagent delegated by agent')
    expect(loaded.events.some(event => event.type === 'user/message' && event.data.source.kind === 'runtime-context'
      && JSON.stringify(event.data.content).includes('You are a subagent delegated by agent'))).toBe(true)
    expect(adapter.requests[1]!.messages[0]).toEqual(adapter.requests[0]!.messages[0])
  })

  it('JSON-encodes identity ids in logged runtime context', async () => {
    const { ctx } = await setup([textResponse('child done')])
    const parent = await ctx.agentLoop.create(brandString<SessionId>('parent"\nagent'), { provider: 'mock', model: 'mock' })
    parkParent(ctx, parent)
    const started = await ctx.subagents.startActivation({
      delivery: 'parent',
      provider: 'spawn',
      label: 'encoded parent',
      prompt: [{ type: 'text', text: 'encoded task' }], parent,
      signal: testToolSignal,
    })
    await waitNoActivation(ctx, started.childId)
    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    const prompt = loaded.events.find(event => event.type === 'user/message' && event.data.source.kind === 'runtime-context'
      && event.data.content.some(block => block.type === 'text' && block.text.includes('You are a subagent delegated by agent')))
    if (prompt?.type !== 'user/message') throw new Error('expected logged communication context')
    const guidance = text(prompt.data)

    expect(started.name).toBe('agent-1')
    expect(guidance).toContain('You are a subagent delegated by agent "lead".\nYour name is "agent-1".\n'
      + 'The root agent of your collaboration tree is "lead".')
    expect(guidance).not.toContain(parent.id)
    expect(guidance).not.toContain(started.childId)
  })

  it.each([
    { name: 'send_message', instruction: 'use send_message to send a self-contained result to the agent that delegated you', other: 'Use list_agents' },
    { name: 'send_message', instruction: 'To message other agents', other: 'Use list_agents' },
    { name: 'list_agents', instruction: 'Use list_agents', other: 'To message other agents' },
  ])('keeps $name guidance "$instruction" when an agent scope shadows or restricts the tool', async ({ name, instruction, other }) => {
    const { ctx, parent } = await setup([])
    const { agent: child } = await ctx.agents.create({
      sessionId: brandString<SessionId>('communication-child'),
      meta: { origin: 'subagent', parentSession: parent.id },
      setup: (_ctx, agent) => { bindSubagentActivation(ctx, agent, parent) },
    })
    const communication = async () => renderContextSnapshot(await ctx.systemPrompt.assemble({ agent: child, scope: child }))
    expect(await communication()).toContain(instruction)
    expect(await communication()).toContain(other)
    const off = child.ctx.tools.register(defineTool({
      name, description: 'A different tool.', parameters: {},
      output: { schema: { type: 'object', additionalProperties: false, properties: {} }, render: () => [] },
      execute: () => Promise.resolve({}),
    }))
    expect(await communication()).toContain(instruction)
    expect(await communication()).toContain(other)
    expect(await communication()).toContain('You are a subagent delegated by agent "lead".\nYour name is "communication-child".')
    off()
    child.ctx.tools.restrict({ deny: [name] })
    expect(ctx.tools.getAll(child).map(tool => tool.name)).not.toContain(name)
    const toolStep = ToolStep.capture(ctx.tools, child)
    const filtered = renderContextSnapshot(await ctx.systemPrompt.assemble({ agent: child, scope: child, toolStep }))
    expect(filtered).toContain(instruction)
    expect(filtered).toContain(other)
  })

  it('asks a delegated agent to report with send_message only while Team mode is off', async () => {
    const { ctx, parent } = await setup([])
    await ctx.plugin(TeamService)
    const { agent: child } = await ctx.agents.create({
      sessionId: brandString<SessionId>('team-child'),
      meta: { origin: 'subagent', parentSession: parent.id },
      setup: (_ctx, agent) => { bindSubagentActivation(ctx, agent, parent) },
    })
    const report = 'When you finish, use send_message to send a self-contained result to the agent that delegated you.'
    const communication = async () => renderContextSnapshot(await ctx.systemPrompt.assemble({ agent: child, scope: child }))
    await ctx.agentTeams.setEnabled(parent, false)
    expect(await communication()).toContain(report)
    await ctx.agentTeams.setEnabled(parent, true)
    const team = await communication()
    expect(team).not.toContain(report)
    expect(team).toContain('To message other agents')
    await ctx.agentTeams.setEnabled(parent, false)
    expect(await communication()).toContain(report)
  })

  it('keeps collaboration instructions when controls are mounted in an agent scope', async () => {
    const { ctx, parent, controlFiber } = await setup([])
    await controlFiber.dispose()
    await parent.ctx.plugin(tool)
    const context = renderContextSnapshot(await ctx.systemPrompt.assemble({ agent: parent, scope: parent }))
    expect(context).toContain('To message other agents')
    expect(context).toContain('Use list_agents')
  })

  it('identifies independent roots and forks before their collaboration instructions', async () => {
    const { ctx, parent } = await setup([])
    const { agent: fork } = await ctx.agents.create({
      sessionId: brandString<SessionId>('ordinary-fork'), meta: { parentSession: parent.id },
    })
    for (const agent of [parent, fork]) {
      const built = await ctx.systemPrompt.assemble({ agent, scope: agent })
      expect(built.contexts.find(context => context.name === 'subagent:identity')?.text).toBe(
        'You are the root agent. Your name is "lead".\n\n'
        + 'To message other agents, use send_message({ agent: "<agent-name>", message: "..." }).\n'
        + 'Use list_agents({}) to find your collaborator agents and their names.',
      )
    }
    expect(renderContextSnapshot(await ctx.systemPrompt.assemble({}))).not.toContain('To message other agents')
  })

  it.each([
    new Error('root lookup failed'),
    new SubagentError('root data is unreadable', 'PERSISTENCE_UNAVAILABLE'),
  ])('propagates identity lookup errors other than an unavailable root: $message', async (error) => {
    const { ctx, parent } = await setup([])
    const lookup = vi.spyOn(ctx.subagents, 'namesOf').mockImplementation(() => { throw error })
    try {
      await expect(ctx.systemPrompt.assemble({ agent: parent, scope: parent })).rejects.toBe(error)
    } finally {
      lookup.mockRestore()
    }
  })

  it('retains the caller id when its subagent tree root is unavailable', async () => {
    const { ctx, parent } = await setup([])
    const lookup = vi.spyOn(ctx.subagents, 'namesOf').mockImplementation(() => {
      throw new SubagentError('root is unavailable', 'UNAUTHORIZED')
    })
    try {
      const context = renderContextSnapshot(await ctx.systemPrompt.assemble({ agent: parent, scope: parent }))
      expect(context).toContain(`Your agent id is ${JSON.stringify(parent.id)}.`)
      expect(context).toContain('Your subagent tree root is unavailable. Continue independent work;')
      expect(context).not.toContain('To message other agents')
      expect(context).not.toContain('Use list_agents')
    } finally {
      lookup.mockRestore()
    }
  })

  it('keeps identity and messaging guidance while both discovery and messaging are filtered', async () => {
    const { ctx, parent } = await setup([])
    ctx.systemPrompt.suppressRuntimeContext()
    const available = await ctx.systemPrompt.assemble({ agent: parent, scope: parent })
    expect(available.tools.find(tool => tool.name === 'list_agents')?.description)
      .toContain('List your entire subagent tree')
    expect(renderContextSnapshot(available)).toContain('Use list_agents')
    expect(renderContextSnapshot(available)).toContain('To message other agents')
    parent.ctx.tools.restrict({ deny: ['send_message', 'list_agents'] })
    expect(ctx.tools.getAll(parent).map(tool => tool.name)).not.toContain('list_agents')
    const filtered = await ctx.systemPrompt.assemble({ agent: parent, scope: parent, toolStep: ToolStep.capture(ctx.tools, parent) })
    expect(filtered.tools.some(tool => tool.name === 'list_agents')).toBe(false)
    const context = renderContextSnapshot(filtered)
    expect(context).toContain('You are the root agent. Your name is "lead".')
    expect(context).toContain('Use list_agents')
    expect(context).toContain('To message other agents')
  })

  it.each(['parent', 'caller'] as const)('keeps %s result delivery independent of messaging tools', async (delivery) => {
    const { ctx, parent, adapter, controlFiber } = await setup([textResponse('child result')])
    await controlFiber.dispose()
    const followup = vi.spyOn(parent, 'followup')
    const started = await ctx.subagents.startActivation({
      delivery, provider: 'spawn', label: 'child task',
      prompt: [{ type: 'text', text: 'child task' }], parent, signal: testToolSignal,
    })
    expect(await started.result).toMatchObject({ output: [{ type: 'text', text: 'child result' }] })
    const childRequest = JSON.stringify(adapter.requests[0]!.messages)
    expect(childRequest.includes('Your final answer is delivered automatically')).toBe(delivery === 'parent')
    expect(childRequest).not.toContain('send_message')
    expect(childRequest).not.toContain('You are a subagent delegated by agent')
    expect(followup.mock.calls.some(([message]) => message.source.kind === 'subagent-settled')).toBe(delivery === 'parent')
  })

  it('lets a continuable child steer its direct parent with send_message', async () => {
    const release = Promise.withResolvers<undefined>()
    const { ctx, parent, adapter } = await setupWith(new GatedAdapter([
      { chunks: textResponse('child done'), gate: release.promise },
    ]))
    const started = await ctx.subagents.startActivation({
      delivery: 'parent',
      provider: 'spawn',
      label: 'child task',
      prompt: [{ type: 'text', text: 'child task' }], parent,
      signal: testToolSignal,
    })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    const child = ctx.agents.get(started.childId)
    if (child === undefined) throw new Error('expected a live child')
    const delivered: Array<{ agent: Agent; message: ReturnType<typeof createUserMessage> }> = []
    ctx.on('agent/inbox/inserted', ({ agent, message }) => {
      if (agent === parent && message.source.kind === 'agent-message') delivered.push({ agent, message })
    })

    const result = await callTool(ctx, 'send_message', {
      agent: 'lead',
      message: 'CHILD_FINDING',
    }, child)

    expect(result.isError).toBe(false)
    expect(text(result)).toBe('message delivered to agent lead')
    expect(delivered).toHaveLength(1)
    expect(delivered[0]?.message.source).toEqual({
      kind: 'agent-message',
      form: 'relay',
      senderSessionId: started.childId,
    })
    expect(delivered[0]?.message.content).toEqual([
      { type: 'text', text: `Agent ${started.name} sent a message: ` },
      { type: 'text', text: 'CHILD_FINDING' },
    ])

    release.resolve(undefined)
    await waitNoActivation(ctx, started.childId)
  })

  it('cold-resumes a settled child and reports delivery', async () => {
    const { ctx, parent } = await setup([textResponse('first answer'), textResponse('second answer')])
    const started = await ctx.subagents.startActivation({
      delivery: 'parent',
      provider: 'spawn',
      label: 'child task',
      prompt: [{ type: 'text', text: 'child task' }], parent,
      signal: testToolSignal,
    })
    await waitNoActivation(ctx, started.childId)

    const result = await callTool(ctx, 'send_message', {
      agent: started.name,
      message: 'and then?',
    }, parent)

    expect(result.isError).toBe(false)
    expect(text(result)).toBe('message delivered to agent agent-1')
    await waitNoActivation(ctx, started.childId)

    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    const followUp = loaded.events.findLast(event => event.type === 'user/message')
    // The durable message source records the calling agent without granting authority.
    expect(followUp?.type === 'user/message' && followUp.data.source).toEqual({
      kind: 'agent-message',
      form: 'relay',
      senderSessionId: parent.id,
    })
    expect(followUp?.type === 'user/message' && followUp.data.content).toEqual([
      { type: 'text', text: 'Agent lead sent a message: ' },
      { type: 'text', text: 'and then?' },
    ])
  })

  it('steers the nearest step of an open turn', async () => {
    const { ctx, parent, adapter } = await setup([textResponse('first'), textResponse('second')])
    const started = await ctx.subagents.startActivation({
      delivery: 'parent',
      provider: 'spawn',
      label: 'long work',
      prompt: [{ type: 'text', text: 'long work' }], parent,
      signal: testToolSignal,
    })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })

    const result = await callTool(ctx, 'send_message', {
      agent: started.childId,
      message: 'also consider Y',
    }, parent)
    expect(result.isError).toBe(false)

    await waitNoActivation(ctx, started.childId)
    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    const prompts = loaded.events.flatMap(event => event.type === 'user/message' && event.data.source.kind !== 'runtime-context'
      ? event.data.content.flatMap(block => block.type === 'text'
        && !block.text.startsWith('Your final answer is delivered automatically ')
        ? [block.text]
        : [])
      : [])
    expect(prompts).toEqual([
      'Agent lead sent a message: ',
      'long work',
      'Agent lead sent a message: ',
      'also consider Y',
    ])
  })

  it('reports a delivery failure as an errored, not-delivered result', async () => {
    const { ctx, parent } = await setup([])
    const result = await callTool(ctx, 'send_message', {
      agent: 'no-such-child',
      message: 'hello?',
    }, parent)
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('unavailable')
  })

  it('rejects a caller outside the child\'s subagent tree', async () => {
    const { ctx, parent } = await setup([textResponse('first')])
    const started = await ctx.subagents.startActivation({
      delivery: 'parent',
      provider: 'spawn',
      label: 'child task',
      prompt: [{ type: 'text', text: 'child task' }], parent,
      signal: testToolSignal,
    })
    await waitNoActivation(ctx, started.childId)
    const stranger = await ctx.agentLoop.create(brandString<SessionId>('stranger'), { provider: 'mock', model: 'mock' })

    const result = await callTool(ctx, 'send_message', {
      agent: started.childId,
      message: 'mine now',
    }, stranger)
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('not a member of this subagent tree')
  })

  it('compares claimed paths without regard to slashes, case or a leading ./', () => {
    expect(tool.claimKey('.\\src\\API\\')).toBe('src/api')
    expect(tool.claimKey('./src/api/routes.ts')).toBe('src/api/routes.ts')
    expect(tool.claimsOverlap('src/api', 'src/api/routes.ts')).toBe(true)
    expect(tool.claimsOverlap('src/api/routes.ts', 'src/api')).toBe(true)
    expect(tool.claimsOverlap('src/api', 'src/api')).toBe(true)
    // A shared prefix is not containment.
    expect(tool.claimsOverlap('src/api', 'src/api-tests')).toBe(false)
  })

  it('refuses absolute and parent-directory claim and release paths', async () => {
    const { ctx, parent } = await setup([])
    const bad = [
      '/etc/passwd',
      '\\server\\share\\x',
      'C:\\src\\a.ts',
      'c:/src',
      '//server/share/x',
      '../outside',
      'src/../../outside',
      'src\\..\\outside',
      './..',
      '  ../spaced  ',
    ]
    for (const path of bad) {
      for (const action of ['claim', 'release']) {
        const result = await callTool(ctx, 'team_board', { action, as: 'lead', paths: [path] }, parent)
        expect(result.isError).toBe(true)
        expect(result.error?.info?.name).toBe('ToolArgsError')
        expect(text(result)).toContain(JSON.stringify(path))
      }
    }
    // One invalid path rejects the whole call, even beside a valid path; nothing is claimed.
    const mixed = await callTool(ctx, 'team_board', { action: 'claim', as: 'lead', paths: ['src/ok.ts', '../escape'] }, parent)
    expect(mixed.isError).toBe(true)
    expect(text(await callTool(ctx, 'team_board', { action: 'read' }, parent))).toBe('The board is empty.')
    // Dots inside a file or folder name are not parent-directory traversal.
    const valid = ['src/v1..2/a.ts', './src/ok.ts', 'src\\nested\\b.ts']
    expect(text(await callTool(ctx, 'team_board', { action: 'claim', as: 'lead', paths: valid }, parent))).toBe('Claimed: src/v1..2/a.ts, ./src/ok.ts, src\\nested\\b.ts.')
    expect(text(await callTool(ctx, 'team_board', { action: 'release', paths: ['src/v1..2/a.ts'] }, parent))).toBe('Released 1 of 1 path(s).')
  })

  it('delivers a board post to a running subagent at its next step and lets it answer its parent', async () => {
    const release = Promise.withResolvers<undefined>()
    const { ctx, parent, adapter } = await setupWith(new GatedAdapter([
      { chunks: textResponse('child done'), gate: release.promise },
    ]))
    expect(text(await callTool(ctx, 'team_board', { action: 'read' }, parent))).toBe('The board is empty.')
    const posted = await callTool(ctx, 'team_board', { action: 'post', as: 'lead', kind: 'warning', text: 'The API returns ISO dates, not timestamps.' }, parent)
    expect(text(posted)).toContain('Posted #1 to everyone on the board')
    const started = await ctx.subagents.startActivation({
      delivery: 'parent',
      provider: 'spawn',
      label: 'worker',
      prompt: [{ type: 'text', text: 'build the client' }], parent,
      signal: testToolSignal,
    })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    // The child never polled: the post was waiting for it before its first step.
    const seen = JSON.stringify(adapter.requests[0]!.messages)
    expect(seen).toContain('New on the team board')
    expect(seen).toContain('#1 @lead -> @all (warning): The API returns ISO dates, not timestamps.')
    const child = ctx.agents.get(started.childId)
    if (child === undefined) throw new Error('expected a live child')

    // The child asks the agent that started it; the question waits for the parent's next step.
    const asked = await callTool(ctx, 'team_board', { action: 'post', as: 'client', to: 'parent', kind: 'question', text: 'Which time zone?' }, child)
    expect(text(asked)).toContain('Posted #2 to @parent')
    const board = text(await callTool(ctx, 'team_board', { action: 'read' }, parent))
    expect(board).toContain('#2 @client -> @parent (question): Which time zone?')
    // A name works as an address once its owner has used it.
    expect(text(await callTool(ctx, 'team_board', { action: 'post', to: 'client', kind: 'answer', text: 'UTC.' }, parent))).toContain(`Posted #3 to @${String(started.childId)}`)

    release.resolve(undefined)
    await waitNoActivation(ctx, started.childId)
  })

  it('delivers a post addressed by display name once the member registers that name', async () => {
    const release = Promise.withResolvers<undefined>()
    const { ctx, parent, adapter } = await setupWith(new GatedAdapter([
      { chunks: textResponse('child done'), gate: release.promise },
    ]))
    const started = await ctx.subagents.startActivation({
      delivery: 'parent',
      provider: 'spawn',
      label: 'worker',
      prompt: [{ type: 'text', text: 'build the client' }], parent,
      signal: testToolSignal,
    })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    const child = ctx.agents.get(started.childId)
    if (child === undefined) throw new Error('expected a live child')
    try {
      // No member has registered "client" yet, so the post keeps the name as its address.
      const posted = await callTool(ctx, 'team_board', { action: 'post', as: 'lead', to: 'client', kind: 'question', text: 'Which time zone?' }, parent)
      expect(text(posted)).toContain('Posted #1 to @client')
      expect(text(await callTool(ctx, 'team_board', { action: 'claim', as: 'client', paths: ['src/client'] }, child))).toContain('Claimed: src/client.')
      // The next pre-step resolves the post's address against the name the child has now registered.
      const decision = await agentEvents(ctx, child).waterfall('agent/pre-step', {
        modelSelection: { provider: 'mock', model: 'mock' },
        messages: [], turn: 2, step: 1, signal: new AbortController().signal,
      }, () => Promise.resolve({ kind: 'enter' as const, messages: [] }))
      const rendered = JSON.stringify(decision)
      expect(rendered).toContain('New on the team board')
      expect(rendered).toContain('#1 @lead -> @client (question): Which time zone?')
    } finally {
      release.resolve(undefined)
      await waitNoActivation(ctx, started.childId)
    }
  })

  it('does not push the posts of an agent that has finished, but keeps them on the board', async () => {
    const release = Promise.withResolvers<undefined>()
    const { ctx, parent, adapter } = await setupWith(new GatedAdapter([
      { chunks: textResponse('child done'), gate: release.promise },
    ]))
    const started = await ctx.subagents.startActivation({
      delivery: 'parent',
      provider: 'spawn',
      label: 'worker',
      prompt: [{ type: 'text', text: 'build the client' }], parent,
      signal: testToolSignal,
    })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    const child = ctx.agents.get(started.childId)
    if (child === undefined) throw new Error('expected a live child')
    await callTool(ctx, 'team_board', { action: 'post', as: 'client', kind: 'note', text: 'Client finished; start the server work now.' }, child)
    release.resolve(undefined)
    await waitNoActivation(ctx, started.childId)
    expect(ctx.agents.get(started.childId)).toBeUndefined()
    // The parent's next step gets the child's result, not its stale post as a fresh instruction.
    const decision = await agentEvents(ctx, parent).waterfall('agent/pre-step', {
      modelSelection: { provider: 'mock', model: 'mock' },
      messages: [], turn: 2, step: 1, signal: new AbortController().signal,
    }, () => Promise.resolve({ kind: 'enter' as const, messages: [] }))
    expect(JSON.stringify(decision)).not.toContain('start the server work now')
    expect(text(await callTool(ctx, 'team_board', { action: 'read' }, parent))).toContain('start the server work now')
  })

  it('lets one agent claim files and tells another that an overlapping path is held', async () => {
    const release = Promise.withResolvers<undefined>()
    const { ctx, parent, adapter } = await setupWith(new GatedAdapter([
      { chunks: textResponse('child done'), gate: release.promise },
    ]))
    const started = await ctx.subagents.startActivation({
      delivery: 'parent',
      provider: 'spawn',
      label: 'worker',
      prompt: [{ type: 'text', text: 'build' }], parent,
      signal: testToolSignal,
    })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    const child = ctx.agents.get(started.childId)
    if (child === undefined) throw new Error('expected a live child')

    expect(text(await callTool(ctx, 'team_board', { action: 'claim', as: 'lead', paths: ['src/api/', 'README.md'] }, parent))).toBe('Claimed: src/api/, README.md.')
    const second = text(await callTool(ctx, 'team_board', { action: 'claim', as: 'ui', paths: ['./src/API/routes.ts', 'src/ui'] }, child))
    expect(second).toContain('Claimed: src/ui.')
    expect(second).toContain('NOT claimed: ./src/API/routes.ts overlaps src/api/, held by @lead')
    expect(text(await callTool(ctx, 'team_board', { action: 'read' }, child))).toContain('Claimed files:\n- src/api/ — @lead\n- README.md — @lead\n- src/ui — @ui')
    // Only the holder can release a path; once released, the other agent can take it.
    expect(text(await callTool(ctx, 'team_board', { action: 'release', paths: ['src/api'] }, child))).toBe('Released 0 of 1 path(s).')
    expect(text(await callTool(ctx, 'team_board', { action: 'release', paths: ['src/api'] }, parent))).toBe('Released 1 of 1 path(s).')
    expect(text(await callTool(ctx, 'team_board', { action: 'claim', paths: ['src/api/routes.ts'] }, child))).toBe('Claimed: src/api/routes.ts.')

    release.resolve(undefined)
    await waitNoActivation(ctx, started.childId)
  })

  it('prunes claims held by finished agents so they no longer block live agents, while keeping live claims', async () => {
    const releaseDone = Promise.withResolvers<undefined>()
    const releaseLive = Promise.withResolvers<undefined>()
    const { ctx, parent, adapter } = await setupWith(new GatedAdapter([
      { chunks: textResponse('worker-1 done'), gate: releaseDone.promise },
      { chunks: textResponse('worker-2 done'), gate: releaseLive.promise },
    ]))
    const first = await ctx.subagents.startActivation({
      delivery: 'parent',
      provider: 'spawn',
      label: 'worker-1',
      prompt: [{ type: 'text', text: 'edit api' }],
      parent,
      signal: testToolSignal,
    })
    const second = await ctx.subagents.startActivation({
      delivery: 'parent',
      provider: 'spawn',
      label: 'worker-2',
      prompt: [{ type: 'text', text: 'edit ui' }],
      parent,
      signal: testToolSignal,
    })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(2) })
    const finishing = ctx.agents.get(first.childId)
    const staying = ctx.agents.get(second.childId)
    if (finishing === undefined || staying === undefined) throw new Error('expected two live children')

    expect(text(await callTool(ctx, 'team_board', { action: 'claim', as: 'api', paths: ['src/api/', 'src/stale.ts'] }, finishing)))
      .toBe('Claimed: src/api/, src/stale.ts.')
    expect(text(await callTool(ctx, 'team_board', { action: 'claim', as: 'ui', paths: ['src/ui/'] }, staying)))
      .toBe('Claimed: src/ui/.')

    // While worker-1 is live, its claim blocks overlapping claims.
    expect(text(await callTool(ctx, 'team_board', { action: 'claim', paths: ['src/api/routes.ts'] }, parent)))
      .toContain('NOT claimed: src/api/routes.ts overlaps src/api/, held by @api')

    // Finish worker-1 without releasing its claims; worker-2 stays live.
    releaseDone.resolve(undefined)
    await waitNoActivation(ctx, first.childId)
    expect(ctx.agents.get(first.childId)).toBeUndefined()
    expect(ctx.agents.get(second.childId)).toBeDefined()

    // Claiming overlapping paths now succeeds for worker-1's stale claims, while worker-2's live claim still blocks.
    const claimResult = text(await callTool(
      ctx,
      'team_board',
      { action: 'claim', as: 'lead', paths: ['src/api/routes.ts', 'src/ui/App.tsx'] },
      parent,
    ))
    expect(claimResult).toContain('Claimed: src/api/routes.ts.')
    expect(claimResult).toContain('NOT claimed: src/ui/App.tsx overlaps src/ui/, held by @ui')

    // Stale claims from worker-1 (including src/stale.ts) are removed from the board listing; live claims stay.
    const listed = text(await callTool(ctx, 'team_board', { action: 'read' }, parent))
    expect(listed).not.toContain('src/stale.ts')
    expect(listed).not.toContain('@api')
    expect(listed).toContain('- src/ui/ — @ui')
    expect(listed).toContain('- src/api/routes.ts — @lead')

    // Also verify read alone prunes stale claims when worker-2 finishes.
    releaseLive.resolve(undefined)
    await waitNoActivation(ctx, second.childId)
    const afterAllDone = text(await callTool(ctx, 'team_board', { action: 'read' }, parent))
    expect(afterAllDone).not.toContain('src/ui/')
    expect(afterAllDone).toContain('- src/api/routes.ts — @lead')
  })

  it('keeps a board, its claims and who has read what across a restart', async () => {
    const { ctx, parent, boardDir, control } = await setup([])
    await callTool(ctx, 'team_board', { action: 'post', as: 'lead', text: 'Use UTC everywhere.' }, parent)
    await callTool(ctx, 'team_board', { action: 'claim', paths: ['src/api'] }, parent)
    const files = readdirSync(boardDir)
    expect(files).toEqual(['parent.json'])
    // The plugin goes away, as when the app quits, and a fresh one starts on the same folder.
    await control.dispose()
    await ctx.plugin(tool, { boardDir })
    const board = text(await callTool(ctx, 'team_board', { action: 'read' }, parent))
    expect(board).toContain('#1 @lead -> @all (note): Use UTC everywhere.')
    expect(board).toContain('- src/api — @lead')
    expect(text(await callTool(ctx, 'team_board', { action: 'post', text: 'Second.' }, parent))).toContain('Posted #2')
  })

  it('finds the root board of a resumed agent through stored ancestor headers', async () => {
    const { ctx, parent, boardDir } = await setup([])
    const middleId = brandString<SessionId>('cold-middle')
    await seedStoredSession(ctx.sessionPersistence, {
      version: SESSION_FORMAT_VERSION, id: middleId, createdAt: 1, isSeeded: false,
      origin: 'subagent', parentSession: parent.id,
    }, [])
    const leafId = brandString<SessionId>('resumed-leaf')
    await ctx.agents.create({
      sessionId: leafId,
      meta: { origin: 'subagent', parentSession: middleId },
    })
    const leaf = ctx.agents.get(leafId)
    if (leaf === undefined) throw new Error('expected a live resumed leaf')
    expect(text(await callTool(ctx, 'team_board', { action: 'post', as: 'worker', text: 'from resumed leaf' }, leaf)))
      .toContain('Posted #1 to everyone on the board')
    expect(text(await callTool(ctx, 'team_board', { action: 'post', as: 'lead', text: 'from the root' }, parent)))
      .toContain('Posted #2 to everyone on the board')
    expect(readdirSync(boardDir)).toEqual([`${String(parent.id)}.json`])
    const board = text(await callTool(ctx, 'team_board', { action: 'read' }, leaf))
    expect(board).toContain('#1 @worker -> @all (note): from resumed leaf')
    expect(board).toContain('#2 @lead -> @all (note): from the root')

    // A chain with two unloaded ancestors resolves to the stored root, not to the nearest loaded parent.
    const coldRootId = brandString<SessionId>('cold-root')
    const coldMidId = brandString<SessionId>('cold-mid')
    await seedStoredSession(ctx.sessionPersistence, {
      version: SESSION_FORMAT_VERSION, id: coldRootId, createdAt: 2, isSeeded: false,
    }, [])
    await seedStoredSession(ctx.sessionPersistence, {
      version: SESSION_FORMAT_VERSION, id: coldMidId, createdAt: 3, isSeeded: false,
      origin: 'subagent', parentSession: coldRootId,
    }, [])
    const deepLeafId = brandString<SessionId>('deep-resumed-leaf')
    await ctx.agents.create({
      sessionId: deepLeafId,
      meta: { origin: 'subagent', parentSession: coldMidId },
    })
    const deepLeaf = ctx.agents.get(deepLeafId)
    if (deepLeaf === undefined) throw new Error('expected a live deep leaf')
    expect(text(await callTool(ctx, 'team_board', { action: 'post', as: 'deep', text: 'deep note' }, deepLeaf)))
      .toContain('Posted #1 to everyone on the board')
    expect(readdirSync(boardDir).sort()).toEqual([`${String(coldRootId)}.json`, `${String(parent.id)}.json`].sort())
  })

  it('ignores a damaged board file and keeps only well-formed entries', () => {
    expect(tool.parseStoredBoard('not json')).toBeUndefined()
    expect(tool.parseStoredBoard('null')).toBeUndefined()
    const board = tool.parseStoredBoard(JSON.stringify({
      posts: [
        { n: 1, from: 'a', name: 'a', to: 'all', kind: 'note', text: 'kept' },
        { n: 2, from: 'a', name: 'a', to: 'all', kind: 'shout', text: 'unknown kind' },
        'garbage',
      ],
      count: 'nine',
      claims: [
        ['src', { by: 'a', name: 'a', path: 'src' }],
        ['bad', { path: 3 }],
        ['../escape', { by: 'a', name: 'a', path: '../escape' }],
        ['c:/outside', { by: 'a', name: 'a', path: 'c:/outside' }],
        ['/absolute', { by: 'a', name: 'a', path: '/absolute' }],
        ['../key', { by: 'a', name: 'a', path: 'valid-path' }],
        ['empty-path', { by: 'a', name: 'a', path: '' }],
        ['./', { by: 'a', name: 'a', path: './' }],
        ['spaced-path', { by: 'a', name: 'a', path: '   ' }],
      ],
      names: [['a', 'api'], ['b', 4]],
      read: [['a', 1], ['b', -1]],
    }))
    expect(board?.posts.map(post => post.text)).toEqual(['kept'])
    expect(board?.count).toBe(1)
    expect([...board?.claims.keys() ?? []]).toEqual(['src'])
    expect([...board?.names ?? []]).toEqual([['a', 'api']])
    expect([...board?.read ?? []]).toEqual([['a', 1]])
  })

  it('refuses a board post without text, to oneself, or to a parent that does not exist', async () => {
    const { ctx, parent } = await setup([])
    expect(text(await callTool(ctx, 'team_board', { action: 'post', text: '  ' }, parent))).toContain('post needs text')
    expect(text(await callTool(ctx, 'team_board', { action: 'post', text: 'x', to: 'parent' }, parent))).toContain('you have no parent agent')
    expect(text(await callTool(ctx, 'team_board', { action: 'post', text: 'x', to: 'parent-id-of-mine', as: 'parent-id-of-mine' }, parent))).toContain('cannot be addressed to yourself')
    expect(text(await callTool(ctx, 'team_board', { action: 'claim', paths: [] }, parent))).toContain('claim needs paths')
    expect((await callTool(ctx, 'team_board', { action: 'read' })).isError).toBe(true)
  })

  it('fails loud when invoked without a calling agent', async () => {
    const { ctx } = await setup([])
    const result = await callTool(ctx, 'send_message', { agent: 'x', message: 'y' })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('requires a calling agent')
    expect(result.error?.info).toEqual({ name: 'ToolContextUnavailableError', code: 'TOOL_CONTEXT_UNAVAILABLE' })
  })

  it.each([{}, { interrupt: true }, { interrupt: false }])('unregisters and reloads with config %j (HMR safety)', async (config) => {
    const ctx = new Context()
    contexts.push(ctx)
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(AgentLoop, {})
    await mountWorkingDirectoryFixture(ctx)
    await ctx.plugin(SubagentRuntime)
    const fiber = await ctx.plugin(tool, config)
    const parent = await ctx.agentLoop.create(brandString<SessionId>('hmr-parent'), { provider: 'mock', model: 'mock' })
    const { agent: child } = await ctx.agents.create({
      sessionId: brandString<SessionId>('hmr-child'),
      meta: { origin: 'subagent', parentSession: parent.id },
      setup: (_ctx, agent) => { bindSubagentActivation(ctx, agent, parent) },
    })
    const communication = async () => renderContextSnapshot(await ctx.systemPrompt.assemble({ agent: child, scope: child }))
    expect(await communication()).toContain('You are a subagent delegated by agent')
    const names = ['send_message', 'list_agents', 'wait_agent']
    if (config.interrupt !== false) names.push('interrupt_agent')
    for (const name of names) expect(ctx.tools.getAll().filter(schema => schema.name === name)).toHaveLength(1)
    expect(ctx.tools.get('list_agents')?.description).not.toContain('interrupt')
    if (config.interrupt === false) {
      expect(ctx.tools.get('interrupt_agent')).toBeUndefined()
      expect(typeof ctx.subagents.interrupt).toBe('function')
    }
    expect(ctx.tools.get('list_subagent_models')).toBeUndefined()
    await fiber.dispose()
    for (const name of names) expect(ctx.tools.get(name)).toBeUndefined()
    expect(await communication()).not.toContain('You are a subagent delegated by agent')
    const reloaded = await ctx.plugin(tool)
    expect(await communication()).toContain('You are a subagent delegated by agent')
    for (const name of ['send_message', 'interrupt_agent', 'list_agents', 'wait_agent']) {
      expect(ctx.tools.getAll().filter(schema => schema.name === name)).toHaveLength(1)
    }
    await reloaded.dispose()
  })

  it('defaults interruption on and rejects non-boolean configuration', () => {
    expect(tool.Config({})).toEqual({ interrupt: true, forkProvider: 'fork' })
    expect(tool.Config({ interrupt: false })).toEqual({ interrupt: false, forkProvider: 'fork' })
    expect(() => tool.Config({ interrupt: 'false' } as never)).toThrow()
  })

  it('has the namespace-plugin export shape (no stray default)', () => {
    expect('default' in tool).toBe(false)
    expect(tool.name).toBe('tool-subagent-control')
    expect(tool.inject).toEqual(['tools', 'subagents', 'agents', 'systemPrompt'])
    expect(typeof tool.apply).toBe('function')
  })
})

describe('dsh-tool-subagent-control interrupt_agent', () => {
  it('registers interrupt_agent with the single agent parameter and current-turn wording', async () => {
    const { ctx } = await setup([])
    const schemas = ctx.tools.getAll().filter(schema => schema.name === 'interrupt_agent')
    expect(schemas).toHaveLength(1)
    expect(ctx.tools.get('interrupt_agent')?.host).toBe('independent')
    const props = (schemas[0]!.parameters as { properties?: Record<string, unknown> }).properties ?? {}
    expect(Object.keys(props)).toEqual(['agent'])
    expect(schemas[0]!.description).toContain('stop its current work')
    expect(schemas[0]!.description).toContain('send_message')
  })

  it('interrupts a running direct child with the parent cause, parking its queue', async () => {
    const releaseFirst = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('held'), gate: releaseFirst.promise },
      { chunks: textResponse('parked answer') },
      { chunks: textResponse('waking answer') },
    ])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({
      delivery: 'parent',
      provider: 'spawn',
      label: 'long work',
      prompt: [{ type: 'text', text: 'long work' }], parent,
      signal: testToolSignal,
    })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    const child = ctx.agents.get(started.childId)!
    const queued = await callTool(ctx, 'send_message', {
      agent: started.childId,
      message: 'parked follow-up',
    }, parent)
    expect(queued.isError).toBe(false)
    const cancelSpy = vi.spyOn(child, 'cancel')

    const result = await callTool(ctx, 'interrupt_agent', { agent: started.name }, parent)

    expect(result.isError).toBe(false)
    expect(text(result)).toBe('interrupt requested for agent agent-1')
    expect(cancelSpy).toHaveBeenCalledExactlyOnceWith({ kind: 'parent' }, { keepInbox: true })
    releaseFirst.resolve(undefined)
    await child.whenIdle()
    // Parked, not resumed: the steering waits for another waking send.
    expect(adapter.requests).toHaveLength(1)
    expect(child.inbox.nextStep).toHaveLength(1)

    const waking = await callTool(ctx, 'send_message', {
      agent: started.childId,
      message: 'wake up',
    }, parent)
    expect(waking.isError).toBe(false)
    await waitNoActivation(ctx, started.childId)
    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    const prompts = loaded.events.flatMap(event => event.type === 'user/message' && event.data.source.kind !== 'runtime-context'
      ? event.data.content.flatMap(block => block.type === 'text'
        && !block.text.startsWith('Your final answer is delivered automatically ')
        ? [block.text]
        : [])
      : [])
    expect(prompts).toEqual([
      'Agent lead sent a message: ',
      'long work',
      'Agent lead sent a message: ',
      'parked follow-up',
      'Agent lead sent a message: ',
      'wake up',
    ])
  })

  it('lets a deep live ancestor interrupt a descendant it did not directly create', async () => {
    const releaseChild = Promise.withResolvers<undefined>()
    const releaseGrandchild = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('child'), gate: releaseChild.promise },
      { chunks: textResponse('grandchild'), gate: releaseGrandchild.promise },
    ])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({
      delivery: 'parent',
      provider: 'spawn',
      label: 'child',
      prompt: [{ type: 'text', text: 'child work' }], parent,
      signal: testToolSignal,
    })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    const child = ctx.agents.get(started.childId)!
    const grandchild = await ctx.subagents.startActivation({
      delivery: 'parent',
      provider: 'spawn',
      label: 'grandchild',
      prompt: [{ type: 'text', text: 'grandchild work' }], parent: child,
      signal: testToolSignal,
    })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(2) })
    const grandchildAgent = ctx.agents.get(grandchild.childId)!
    const cancelSpy = vi.spyOn(grandchildAgent, 'cancel')

    const result = await callTool(ctx, 'interrupt_agent', { agent: grandchild.childId }, parent)

    expect(result.isError).toBe(false)
    expect(cancelSpy).toHaveBeenCalledExactlyOnceWith({ kind: 'parent' }, { keepInbox: true })
    releaseChild.resolve(undefined)
    releaseGrandchild.resolve(undefined)
    await waitNoActivation(ctx, grandchild.childId)
    await waitNoActivation(ctx, started.childId)
  })

  it('rejects self, sibling, and unrelated callers without touching the target', async () => {
    const releaseA = Promise.withResolvers<undefined>()
    const releaseB = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('a'), gate: releaseA.promise },
      { chunks: textResponse('b'), gate: releaseB.promise },
    ])
    const { ctx, parent } = await setupWith(adapter)
    const target = await ctx.subagents.startActivation({
      delivery: 'parent',
      provider: 'spawn',
      label: 'target',
      prompt: [{ type: 'text', text: 'a' }], parent,
      signal: testToolSignal,
    })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    const sibling = await ctx.subagents.startActivation({
      delivery: 'parent',
      provider: 'spawn',
      label: 'sibling',
      prompt: [{ type: 'text', text: 'b' }], parent,
      signal: testToolSignal,
    })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(2) })
    const targetAgent = ctx.agents.get(target.childId)!
    const siblingAgent = ctx.agents.get(sibling.childId)!
    const stranger = await ctx.agentLoop.create(brandString<SessionId>('stranger'), { provider: 'mock', model: 'mock' })
    const cancelSpy = vi.spyOn(targetAgent, 'cancel')

    const self = await callTool(ctx, 'interrupt_agent', { agent: target.childId }, targetAgent)
    expect(self.isError).toBe(true)
    expect(text(self)).toContain('cannot interrupt itself')
    const fromSibling = await callTool(ctx, 'interrupt_agent', { agent: target.childId }, siblingAgent)
    expect(fromSibling.isError).toBe(true)
    expect(text(fromSibling)).toContain('not a live descendant')
    const fromStranger = await callTool(ctx, 'interrupt_agent', { agent: target.childId }, stranger)
    expect(fromStranger.isError).toBe(true)
    expect(text(fromStranger)).toContain('not a live descendant')
    expect(cancelSpy).not.toHaveBeenCalled()

    releaseA.resolve(undefined)
    releaseB.resolve(undefined)
    await waitNoActivation(ctx, target.childId)
    await waitNoActivation(ctx, sibling.childId)
  })

  it('accepts an absent target as a no-op without cold-resuming it', async () => {
    const { ctx, parent } = await setup([textResponse('done')])
    const started = await ctx.subagents.startActivation({
      delivery: 'parent',
      provider: 'spawn',
      label: 'settled child',
      prompt: [{ type: 'text', text: 'child work' }], parent,
      signal: testToolSignal,
    })
    await waitNoActivation(ctx, started.childId)

    const settled = await callTool(ctx, 'interrupt_agent', { agent: started.childId }, parent)
    expect(settled.isError).toBe(false)
    expect(text(settled)).toBe(`interrupt requested for agent ${started.childId}`)
    const unknown = await callTool(ctx, 'interrupt_agent', { agent: 'no-such-agent' }, parent)
    expect(unknown.isError).toBe(false)
    // No cold resume: the settled target never rematerialized.
    expect(ctx.agents.get(started.childId)).toBeUndefined()
  })

  it('fails loud when invoked without a calling agent', async () => {
    const { ctx } = await setup([])
    const result = await callTool(ctx, 'interrupt_agent', { agent: 'x' })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('requires a calling agent')
    expect(result.error?.info).toEqual({ name: 'ToolContextUnavailableError', code: 'TOOL_CONTEXT_UNAVAILABLE' })
  })

  describe('send_message to a finished external child', () => {
    it('continues the same child by name, with the token its provider reported, and keeps it addressable', async () => {
      const { ctx, parent } = await setup([])
      const started: { prompt: string; token: string | undefined; id: SessionId | undefined }[] = []
      const unregister = ctx.subagents.registerProvider({
        name: 'resumable', inheritsParentContext: false,
        capabilities: { agentOptions: false, agentPreset: false, outputSchema: false, depthLimit: false },
        start: (request) => {
          const prompt = request.prompt.map(block => block.type === 'text' ? block.text : '').join('')
          started.push({ prompt, token: request.continuation?.token, id: request.continuation?.id })
          return Promise.resolve({
            id: request.continuation?.id ?? brandString<SessionId>('external-worker'),
            result: Promise.resolve({ output: [{ type: 'text', text: `done ${started.length}` }], stopReason: 'completed' as const, resume: `token-${started.length}` }),
            dispose: () => Promise.resolve(),
          })
        },
      })
      try {
        const first = await ctx.subagents.startActivation({
          provider: 'resumable', label: 'external work', name: 'ext', delivery: 'parent', parent, signal: testToolSignal,
          prompt: [{ type: 'text', text: 'first task' }],
        })
        await first.result
        await vi.waitFor(() => { expect(ctx.subagents.capacityOf(parent).running).toBe(0) })

        const sent = await callTool(ctx, 'send_message', { agent: 'ext', message: 'second task' }, parent)
        expect(sent.isError).toBe(false)
        await vi.waitFor(() => { expect(started).toHaveLength(2) })
        expect(started[1]).toMatchObject({ token: 'token-1', id: first.childId })
        expect(started[1]!.prompt).toContain('second task')

        await vi.waitFor(() => { expect(ctx.subagents.capacityOf(parent).running).toBe(0) })
        expect((await callTool(ctx, 'send_message', { agent: 'ext', message: 'third task' }, parent)).isError).toBe(false)
        await vi.waitFor(() => { expect(started).toHaveLength(3) })
        expect(started[2]).toMatchObject({ token: 'token-2', id: first.childId })
      } finally {
        unregister()
      }
    })
  })

  describe('fork_agent', () => {
    /** The lead has one finished turn, and a live worker is held mid-step below it. */
    async function withWarmLead() {
      const release = Promise.withResolvers<undefined>()
      const made = await setupWith(new GatedAdapter([
        { chunks: textResponse('worker done'), gate: release.promise },
        { chunks: textResponse('forked reply') },
      ]), true, 2)
      made.parent.session.append('turn/start', { turn: 1 })
      made.parent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
      const started = await made.ctx.subagents.startActivation({
        delivery: 'parent', provider: 'spawn', label: 'worker', name: 'worker', prompt: [{ type: 'text', text: 'build the client' }],
        parent: made.parent, signal: testToolSignal,
      })
      const worker = made.ctx.agents.get(started.childId)
      if (worker === undefined) throw new Error('expected a live worker')
      return { ...made, worker, started, release: () => { release.resolve(undefined) } }
    }

    it('is offered while the fork provider can seed from another member', async () => {
      const { ctx } = await setup([])
      expect(ctx.tools.get('fork_agent')).toBeDefined()
    })

    it('starts a child of the caller from the finished conversation of another live member', async () => {
      const { ctx, parent, worker, started, release } = await withWarmLead()
      const created = vi.spyOn(ctx.agents, 'create')
      const result = await callTool(ctx, 'fork_agent', { agent: 'lead', prompt: 'review what the lead decided', description: 'review' }, worker)
      expect(result.isError).toBe(false)
      expect(text(result)).toMatch(/^Started .+, forked from lead; you are told when it finishes\.$/u)
      const options = created.mock.calls.at(-1)![0]
      // Stored against the lead it was forked from, but the worker's child.
      expect(options.parentSource).toMatchObject({ sessionId: parent.id })
      expect(options.meta?.parentSession).toBe(worker.id)
      expect(options.seed).toEqual(parent.session.snapshotEvents().slice(0, options.parentSource?.endSeq))
      release()
      await waitNoActivation(ctx, started.childId)
    })

    it('refuses a member that has not finished a turn, an agent outside the tree, and a caller-less call', async () => {
      const { ctx, parent, started, release } = await withWarmLead()
      try {
        const early = await callTool(ctx, 'fork_agent', { agent: started.name, prompt: 'x', description: 'x' }, parent)
        expect(early.isError).toBe(true)
        expect(early.error?.info).toEqual({ name: 'SubagentError', code: 'CONTINUATION_UNAVAILABLE' })
        expect(text(early)).toContain('has not finished a turn yet')
        const missing = await callTool(ctx, 'fork_agent', { agent: 'nobody', prompt: 'x', description: 'x' }, parent)
        expect(missing.isError).toBe(true)
        expect((await callTool(ctx, 'fork_agent', { agent: 'lead', prompt: 'x', description: 'x' })).error?.info?.code).toBe('TOOL_CONTEXT_UNAVAILABLE')
      } finally {
        release()
      }
      await waitNoActivation(ctx, started.childId)
    })
  })

  describe('board_wait', () => {
    /** A live worker child held mid-step so it stays a member of the parent's tree. */
    async function liveWorker() {
      const release = Promise.withResolvers<undefined>()
      const made = await setupWith(new GatedAdapter([{ chunks: textResponse('worker done'), gate: release.promise }]))
      const started = await made.ctx.subagents.startActivation({
        delivery: 'parent', provider: 'spawn', label: 'worker', prompt: [{ type: 'text', text: 'build the client' }],
        parent: made.parent, signal: testToolSignal,
      })
      const worker = made.ctx.agents.get(started.childId)
      if (worker === undefined) throw new Error('expected a live worker')
      return { ...made, worker, childId: started.childId, release: () => { release.resolve(undefined) } }
    }
    const pendingFor = async (promise: Promise<unknown>, ms = 100): Promise<boolean> =>
      await Promise.race([promise.then(() => false), new Promise<boolean>(resolve => setTimeout(() => { resolve(true) }, ms))])

    it('parks at no cost and wakes on a post addressed to it, once, without a repeat at the next step', async () => {
      const { ctx, parent, worker, childId, release } = await liveWorker()
      const waiting = callTool(ctx, 'board_wait', {}, worker)
      expect(await pendingFor(waiting)).toBe(true)
      // A post for someone else does not wake it.
      await callTool(ctx, 'team_board', { action: 'post', as: 'lead', to: 'someone-else', text: 'not for the worker' }, parent)
      expect(await pendingFor(waiting)).toBe(true)
      await callTool(ctx, 'team_board', { action: 'post', as: 'lead', to: String(childId), kind: 'question', text: 'Which time zone?' }, parent)
      const woken = await waiting
      expect(woken.isError).toBe(false)
      expect(text(woken)).toContain('New on the team board for you:')
      expect(text(woken)).toContain('(question): Which time zone?')
      expect(text(woken)).not.toContain('not for the worker')
      // It was marked read, so the next step does not deliver it again.
      const decision = await agentEvents(ctx, worker).waterfall('agent/pre-step', {
        modelSelection: { provider: 'mock', model: 'mock' }, messages: [], turn: 2, step: 1, signal: new AbortController().signal,
      }, () => Promise.resolve({ kind: 'enter' as const, messages: [] }))
      expect(JSON.stringify(decision)).not.toContain('Which time zone?')
      release()
      await waitNoActivation(ctx, childId)
    })

    it('returns at once for a post that is already waiting, and wakes for a post to everyone', async () => {
      const { ctx, parent, worker, childId, release } = await liveWorker()
      await callTool(ctx, 'team_board', { action: 'post', as: 'lead', text: 'Use UTC everywhere.' }, parent)
      expect(text(await callTool(ctx, 'board_wait', {}, worker))).toContain('@lead -> @all (note): Use UTC everywhere.')
      const waiting = callTool(ctx, 'board_wait', {}, worker)
      expect(await pendingFor(waiting)).toBe(true)
      await callTool(ctx, 'team_board', { action: 'post', as: 'lead', text: 'And ISO dates.' }, parent)
      expect(text(await waiting)).toContain('And ISO dates.')
      release()
      await waitNoActivation(ctx, childId)
    })

    it('ends when the time is up, when cancelled, and rejects a timeout out of range', async () => {
      const { ctx, worker, childId, release } = await liveWorker()
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const waiting = callTool(ctx, 'board_wait', { timeout_ms: 10_000 }, worker)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(text(await waiting)).toBe('Nothing new on the board before the time was up.')
      vi.useRealTimers()
      const abort = new AbortController()
      const cancelled = callTool(ctx, 'board_wait', {}, worker, abort.signal)
      expect(await pendingFor(cancelled)).toBe(true)
      abort.abort(new Error('stop waiting'))
      expect((await cancelled).isError).toBe(true)
      try {
        for (const timeout_ms of [9_999, 3_600_001]) {
          const bad = await callTool(ctx, 'board_wait', { timeout_ms }, worker)
          expect(bad.isError).toBe(true)
          expect(bad.error?.info).toEqual({ name: 'BoardWaitError', code: 'BOARD_WAIT_INVALID_TIMEOUT' })
        }
        // A fractional value never reaches the tool: its integer schema refuses it.
        expect((await callTool(ctx, 'board_wait', { timeout_ms: 1.5 }, worker)).error?.info?.name).toBe('ToolArgsError')
        expect((await callTool(ctx, 'board_wait', {})).isError).toBe(true)
      } finally {
        release()
      }
      await waitNoActivation(ctx, childId)
    })

    it('ends when other input reaches the agent', async () => {
      const { ctx, worker, childId, release } = await liveWorker()
      const waiting = callTool(ctx, 'board_wait', {}, worker)
      expect(await pendingFor(waiting)).toBe(true)
      worker.steer(createUserMessage({ content: [{ type: 'text', text: 'new direction' }], source: { kind: 'user' } }))
      expect(text(await waiting)).toContain('Other input arrived for you')
      release()
      await waitNoActivation(ctx, childId)
    })

    it('wakes for a ready task it can start, and reports each task revision once', async () => {
      const { ctx, parent, worker, childId, release } = await liveWorker()
      await ctx.plugin(TeamService)
      await ctx.agentTeams.setEnabled(parent, true)
      const waiting = callTool(ctx, 'board_wait', { timeout_ms: 10_000 }, worker)
      expect(await pendingFor(waiting)).toBe(true)
      const blocker = await ctx.agentTeams.createTask(parent, { subject: 'schema', description: 'design the schema' })
      await ctx.agentTeams.createTask(parent, { subject: 'client', description: 'build the client', blockedBy: [blocker.id] })
      const woken = text(await waiting)
      expect(woken).toContain('Ready tasks you can start')
      expect(woken).toContain(`${String(blocker.id)}: schema`)
      // The blocked task is not ready, and the one reported is not reported again until it changes.
      expect(woken).not.toContain('client')
      const again = callTool(ctx, 'board_wait', {}, worker)
      expect(await pendingFor(again)).toBe(true)
      try {
        const claimed = await ctx.agentTeams.updateTask(parent, { taskId: blocker.id, expectedRevision: blocker.revision, action: 'claim' })
        await ctx.agentTeams.updateTask(parent, { taskId: blocker.id, expectedRevision: claimed.revision, action: 'complete' })
        expect(text(await again)).toContain(': client')
      } finally {
        release()
      }
      await waitNoActivation(ctx, childId)
    })
  })
})
