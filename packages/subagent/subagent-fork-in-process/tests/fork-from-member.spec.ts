/** A fork child may start from the history of another live member of its parent's tree. @module */
import { Context } from '@hackdevcode/cordis'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import AgentLoop from '@hackdevcode/dsh-agent-loop'
import { createUserMessage } from '@hackdevcode/dsh-llm'
import { SessionId } from '@hackdevcode/dsh-session'
import { mountAgentLoopTestDependencies } from '@hackdevcode/dsh-agent-loop-testkit'
import SubagentRuntime from '@hackdevcode/dsh-subagent'
import * as persistence from '@hackdevcode/dsh-session-persistence-jsonl'
import * as fork from '../src/index.ts'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { startTestActivation } from '../../subagent/tests/local-activation.ts'
import { mountWorkingDirectoryFixture } from '../../subagent/tests/working-directory-fixture.ts'

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-fork-member-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  await ctx.use(persistence, { root, compression: 'none' })
  await ctx.use(AgentLoop, { agents: [] })
  await mountWorkingDirectoryFixture(ctx)
  await ctx.use(SubagentRuntime, { maxActiveSubagents: 3 })
  await ctx.use(fork, { providerName: 'fork' })
  ctx.llm.registerAdapter(['mock'], new MockAdapter([
    // The first sibling stays mid-turn, a live member; the second finishes.
    textResponse('lead reply'), 'hang', textResponse('second sibling reply'),
  ]))
  const lead = (await ctx.agents.create({ sessionId: SessionId('lead'), agentOptions: { provider: 'mock', model: 'mock' } })).agent
  lead.followup(createUserMessage({ content: [{ type: 'text', text: 'lead history' }], source: { kind: 'user' } }))
  await lead.whenIdle()
  await ctx.sessions.flush(lead.session)
  return { ctx, lead }
}

it('seeds a child from the history of another live member and stores it against that member', async () => {
  const { ctx, lead } = await fixture()
  const first = await startTestActivation(ctx, 'fork', { parent: lead, prompt: [{ type: 'text', text: 'first task' }] })
  const member = first.localAgent
  expect(ctx.agents.get(member.id)).toBe(member)
  const created = vi.spyOn(ctx.agents, 'createFromData')
  onTestFinished(() => { created.mockRestore() })

  const second = await startTestActivation(ctx, 'fork', {
    parent: lead, forkSource: member, prompt: [{ type: 'text', text: 'second task' }],
  })
  expect(created).toHaveBeenCalledOnce()
  const data = created.mock.calls[0]![0]
  // The child is the lead's, stored against the member it was forked from.
  expect(second.localAgent.session.header.parentSession).toBe(lead.id)
  expect(data.header.id).toBe(second.localAgent.id)
  const inherited = second.localAgent.session.snapshotEvents()
  expect(JSON.stringify(inherited)).toContain('first task')
  await second.result
  await second.dispose()
  await first.dispose()
})

it('refuses a source outside the parent\'s tree, and a provider that cannot seed from one', async () => {
  const { ctx, lead } = await fixture()
  const outsider = (await ctx.agents.create({ sessionId: SessionId('outsider'), agentOptions: { provider: 'mock', model: 'mock' } })).agent
  await expect(startTestActivation(ctx, 'fork', {
    parent: lead, forkSource: outsider, prompt: [{ type: 'text', text: 'task' }],
  })).rejects.toMatchObject({ code: 'UNAUTHORIZED' })

  const unregister = ctx.subagents.registerProvider({
    name: 'plain',
    capabilities: { agentOptions: true, agentPreset: true, outputSchema: true, depthLimit: true },
    inheritsParentContext: false,
    continuable: true,
  })
  onTestFinished(() => { unregister() })
  await expect(startTestActivation(ctx, 'plain', {
    parent: lead, forkSource: lead, prompt: [{ type: 'text', text: 'task' }],
  })).rejects.toMatchObject({ code: 'UNSUPPORTED_CAPABILITY' })
})
