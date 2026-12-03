/** Conditional registrations share step admission with direct and nested execution. */
import { executeModelToolFixture, executeToolFixture } from '@hackdevcode/dsh-tool-testkit'
import * as NativeToolExecutor from '@hackdevcode/dsh-tool-executor-native'
import { afterEach, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import type { Agent } from '@hackdevcode/dsh-agent'
import { brandString } from '@hackdevcode/dsh-brand'
import type { ToolCallId } from '@hackdevcode/dsh-llm'
import { createScope, type Scope } from '@hackdevcode/dsh-scope'
import { SessionId } from '@hackdevcode/dsh-session'
import SystemPrompt from '@hackdevcode/dsh-system-prompt'
import ToolRuntime, { defineTool, TOOL_ABORTED_BEFORE_DISPATCH, ToolActivationError } from '@hackdevcode/dsh-tools'
import type { ToolExecutionInput, ToolExecutionResult } from '@hackdevcode/dsh-tools'

const TEST_MODEL_SELECTION = { provider: 'test', model: 'test' }
const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

async function setup() {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolExecutor)
  const agent = { id: brandString<SessionId>('activation') } as Agent
  let scope!: Scope
  await ctx.plugin(Object.assign((inner: Context) => { scope = createScope(inner, agent) }, { inject: ['tools'] }))
  const controller = new AbortController()
  let calls = 0
  const tool = defineTool({
    name: 'conditional', description: 'A conditional operation.', parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute() { calls++; return 'done' },
  })
  const input = { agent, name: tool.name, arguments: {}, callId: brandString<ToolCallId>('call'), signal: controller.signal }
  const execute = (overrides: Partial<ToolExecutionInput> = {}): Promise<ToolExecutionResult> =>
    executeToolFixture(ctx, { ...input, ...overrides })
  const resolve = () => ctx.tools.resolve({ agent, modelSelection: TEST_MODEL_SELECTION, signal: controller.signal })
  return { ctx, agent, scope, controller, tool, input, execute, resolve, calls: () => calls }
}

it('activates and deactivates a registered tool without allowing historical calls', async () => {
  const h = await setup()
  let enabled = false
  h.ctx.tools.register(h.tool, { when: () => enabled })
  const unavailable = await h.resolve()
  expect(h.ctx.tools.schemas(h.agent, unavailable)).toEqual([])
  enabled = true
  expect((await h.execute({ toolSet: unavailable })).error?.info?.code).toBe('UNKNOWN_TOOL')
  expect((await h.execute()).error?.info?.code).toBe('UNKNOWN_TOOL')
  const available = await h.resolve()
  expect(h.ctx.tools.schemas(h.agent, available).map(tool => tool.name)).toEqual(['conditional'])
  expect((await h.execute({ toolSet: available })).isError).toBe(false)
  enabled = false
  const disabled = await h.resolve()
  expect((await h.execute({ toolSet: disabled })).error?.info?.code).toBe('UNKNOWN_TOOL')
  expect(h.calls()).toBe(1)
})

it('applies a batch admission to the calls its executor runs', async () => {
  const h = await setup()
  h.ctx.tools.register(h.tool, { when: () => true })
  const toolSet = await h.resolve()
  expect((await executeModelToolFixture(h.ctx, { ...h.input, toolSet })).isError).toBe(false)
  expect((await executeModelToolFixture(h.ctx, h.input)).error?.info?.code).toBe('UNKNOWN_TOOL')
  expect(h.calls()).toBe(1)
})

it('keeps admissions specific to the requesting agent', async () => {
  const h = await setup()
  h.ctx.tools.register(h.tool, { when: () => true })
  const toolSet = await h.resolve()
  const other = { id: brandString<SessionId>('other') } as Agent
  expect((await h.execute({ agent: other, toolSet })).error?.info?.code).toBe('UNKNOWN_TOOL')
  expect(h.calls()).toBe(0)
})

it('applies live restrictions and closes step admission permanently', async () => {
  const h = await setup()
  h.ctx.tools.register(h.tool, { when: () => true })
  const toolSet = await h.resolve()
  const lift = h.scope.ctx.tools.restrict({ deny: ['conditional'] })
  expect((await h.execute({ toolSet })).error?.info?.code).toBe('UNKNOWN_TOOL')
  lift()
  expect((await h.execute({ toolSet })).isError).toBe(false)
  toolSet.dispose()
  expect(h.ctx.tools.schemas(h.agent, toolSet)).toEqual([])
  expect((await h.execute({ toolSet })).error?.info?.code).toBe('UNKNOWN_TOOL')
  expect(h.calls()).toBe(1)
})

it('settles calls of a cancelled step through cancellation with their finalizers', async () => {
  const h = await setup()
  h.ctx.tools.register({ ...h.tool, finalizeContent: () => [{ type: 'text', text: 'finalized' }] }, { when: () => true })
  const toolSet = await h.resolve()
  h.controller.abort()
  const result = await h.execute({ toolSet })
  expect(result.error?.info?.code).toBe(TOOL_ABORTED_BEFORE_DISPATCH)
  expect(result.content).toEqual([{ type: 'text', text: 'finalized' }])
  expect(h.calls()).toBe(0)
})

it('reports a wrapper result completed at cancellation as cancelled rather than unknown', async () => {
  const h = await setup()
  h.ctx.tools.register(h.tool, { when: () => true })
  const toolSet = await h.resolve()
  h.ctx.on('tools/execute', async () => {
    h.controller.abort()
    return { isError: false, value: 'wrapped', content: [{ type: 'text', text: 'wrapped' }] }
  })
  expect((await h.execute({ toolSet })).error?.info?.code).toBe(TOOL_ABORTED_BEFORE_DISPATCH)
})

it('does not substitute a same-name registration after admission', async () => {
  const h = await setup()
  const unregister = h.ctx.tools.register(h.tool, { when: () => true })
  const old = await h.resolve()
  unregister()
  h.ctx.tools.register(h.tool, { when: () => true })
  expect((await h.execute({ toolSet: old })).error?.info?.code).toBe('UNKNOWN_TOOL')
  expect((await h.execute({ toolSet: await h.resolve() })).isError).toBe(false)
  expect(h.calls()).toBe(1)
})

it('does not restore a registration removed during its asynchronous condition', async () => {
  const h = await setup()
  const condition = Promise.withResolvers<boolean>()
  const entered = Promise.withResolvers<undefined>()
  const unregister = h.ctx.tools.register(h.tool, { when: () => { entered.resolve(undefined); return condition.promise } })
  const pending = h.resolve()
  await entered.promise
  unregister()
  condition.resolve(true)
  const toolSet = await pending
  expect(h.ctx.tools.schemas(h.agent, toolSet)).toEqual([])
  expect((await h.execute({ toolSet })).error?.info?.code).toBe('UNKNOWN_TOOL')
  expect(h.calls()).toBe(0)
})

it('propagates cancellation after an asynchronous condition settles', async () => {
  const h = await setup()
  const condition = Promise.withResolvers<boolean>()
  h.ctx.tools.register(h.tool, { when: ({ agent, modelSelection, signal }) => {
    expect(agent).toBe(h.agent)
    expect(modelSelection).toBe(TEST_MODEL_SELECTION)
    expect(signal).toBe(h.controller.signal)
    return condition.promise
  } })
  const pending = h.resolve()
  const rejection = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  h.controller.abort()
  condition.resolve(true)
  await rejection
  expect(h.calls()).toBe(0)
})

it('reports condition failures without treating them as disabled tools', async () => {
  const h = await setup()
  const cause = new Error('credential storage unavailable')
  h.ctx.tools.register(h.tool, { when: () => { throw cause } })
  await expect(h.resolve()).rejects.toMatchObject({
    name: ToolActivationError.name, code: 'TOOL_ACTIVATION_FAILED', cause,
  })
  expect(h.calls()).toBe(0)
})

it('keeps a grouped tool out until the agent loads its group, and removes the group with its last tool', async () => {
  const h = await setup()
  const remove = h.ctx.tools.register(h.tool, { group: { name: 'desktop', description: 'operate the desktop' } })
  const before = await h.resolve()
  const names = h.ctx.tools.schemas(h.agent, before).map(tool => tool.name)
  expect(names).toEqual(['load_tools'])
  expect(h.ctx.tools.groups.describe(h.agent)).toBe('- desktop: operate the desktop')

  const missing = await h.execute({ name: 'load_tools', arguments: { group: 'nope' }, toolSet: before })
  expect(missing.isError).toBe(true)
  const loaded = await h.execute({ name: 'load_tools', arguments: { group: 'desktop' }, toolSet: before })
  expect(loaded.isError).toBe(false)
  expect(h.ctx.tools.groups.describe(h.agent)).toBe('- desktop (loaded): operate the desktop')

  const after = await h.resolve()
  expect(h.ctx.tools.schemas(h.agent, after).map(tool => tool.name).sort()).toEqual(['conditional', 'load_tools'])
  expect((await h.execute({ toolSet: after })).isError).toBe(false)

  const other = { id: SessionId('other') } as Agent
  expect(h.ctx.tools.groups.isLoaded(other, 'desktop')).toBe(false)

  remove()
  expect(h.ctx.tools.groups.size).toBe(0)
  expect(h.ctx.tools.schemas(h.agent, await h.resolve())).toEqual([])
})

it('gives the agent of a resumed session the groups its conversation loaded', async () => {
  const h = await setup()
  h.ctx.tools.register(h.tool, { group: { name: 'desktop', description: 'operate the desktop' } })
  const call = (id: string, args: string) => ({ type: 'tool-call', id, name: 'load_tools', arguments: args })
  const conversation = [
    { role: 'assistant', content: [call('a', '{"group":"browser"}'), call('b', '{"group":" desktop "}'), call('c', 'not json')] },
    // The browser load was refused, so only the desktop group counts.
    { role: 'tool', callId: 'a', isError: true, content: [] },
    { role: 'tool', callId: 'b', isError: false, content: [] },
    { role: 'tool', callId: 'c', isError: false, content: [] },
  ]
  // A resumed or forked session gets a new agent object whose history already holds the earlier load.
  const resumed = { id: SessionId('resumed'), session: { deriveMessages: () => conversation } } as unknown as Agent
  expect(h.ctx.tools.groups.isLoaded(resumed, 'desktop')).toBe(true)
  expect(h.ctx.tools.groups.isLoaded(resumed, 'browser')).toBe(false)
  expect(h.ctx.tools.groups.describe(resumed)).toBe('- desktop (loaded): operate the desktop')
  // A fresh agent with no history has loaded nothing.
  const fresh = { id: SessionId('fresh'), session: { deriveMessages: () => [] } }
  expect(h.ctx.tools.groups.isLoaded(fresh, 'desktop')).toBe(false)
})

it('names the group to load when a grouped tool is called before its group, and loads several groups in one call', async () => {
  const h = await setup()
  h.ctx.tools.register(h.tool, { group: { name: 'desktop', description: 'operate the desktop' } })
  h.ctx.tools.register(defineTool({
    name: 'browse', description: 'Browse.', parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute() { return 'browsed' },
  }), { group: { name: 'browser', description: 'drive a browser' } })
  expect(h.ctx.tools.groupOf('conditional')).toBe('desktop')
  const before = await h.resolve()
  const early = await h.execute({ toolSet: before })
  expect(early.error?.info?.code).toBe('UNKNOWN_TOOL')
  expect(early.error?.message).toContain('belongs to the "desktop" tool group')
  expect(early.error?.message).toContain('call load_tools with group "desktop"')

  const partly = await h.execute({ name: 'load_tools', arguments: { group: 'desktop, nope' }, toolSet: before })
  expect(partly.isError).toBe(true)
  expect(h.ctx.tools.groups.isLoaded(h.agent, 'desktop')).toBe(false)
  const both = await h.execute({ name: 'load_tools', arguments: { group: 'desktop, browser' }, toolSet: before })
  expect(both.isError).toBe(false)
  expect(h.ctx.tools.groups.isLoaded(h.agent, 'desktop')).toBe(true)
  expect(h.ctx.tools.groups.isLoaded(h.agent, 'browser')).toBe(true)
  const after = await h.resolve()
  expect(h.ctx.tools.schemas(h.agent, after).map(tool => tool.name).sort()).toEqual(['browse', 'conditional', 'load_tools'])
})
