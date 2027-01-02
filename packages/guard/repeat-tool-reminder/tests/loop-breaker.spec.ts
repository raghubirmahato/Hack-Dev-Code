/**
 * Loop breaker: edit-revert cycles and repeated errors are reported, and a configured stop ends the turn at the next
 * step after the reminder that says so; a user message starts over.
 */
import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import { brandString } from '@hackdevcode/dsh-brand'
import { createUserMessage } from '@hackdevcode/dsh-llm'
import type { SessionEvent, SessionId } from '@hackdevcode/dsh-session'
import { defineContentToolFixture } from '@hackdevcode/dsh-tool-testkit'
import type { Agent } from '@hackdevcode/dsh-agent'
import AgentLoop from '@hackdevcode/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@hackdevcode/dsh-agent-loop-testkit'
import * as RepeatToolGuard from '@hackdevcode/dsh-repeat-tool-reminder'
import type { Config } from '@hackdevcode/dsh-repeat-tool-reminder'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'

async function run(config: Config, responses: ReturnType<typeof toolCallResponse>[], preset?: string) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await mountAgentLoopTestDependencies(ctx)
  if (preset !== undefined) ctx.provide('permissionPresets' as never, { current: () => preset } as never)
  await ctx.use(AgentLoop, { agents: [] })
  await ctx.use(RepeatToolGuard, config)
  const calls: string[] = []
  for (const name of ['edit', 'write']) {
    ctx.tools.register(defineContentToolFixture({
      name, description: name,
      parameters: { file_path: { type: 'string' }, old_string: { type: 'string' }, new_string: { type: 'string' }, content: { type: 'string' } },
      execute() {
        calls.push(name)
        return Promise.resolve([{ type: 'text', text: 'ok' }])
      },
    }))
  }
  ctx.tools.register(defineContentToolFixture({
    name: 'build', description: 'b', parameters: { target: { type: 'string' } },
    execute() {
      calls.push('build')
      return Promise.reject(new Error('compile failed: missing semicolon'))
    },
  }))
  const adapter = new MockAdapter([...responses, textResponse('done')])
  ctx.llm.registerAdapter(['mock'], adapter)
  const agent = (await ctx.agents.create({ sessionId: brandString<SessionId>('loop'), agentOptions: { provider: 'mock', model: 'mock' } })).agent
  const idle = new Promise<void>((resolve) => {
    const off = ctx.on('agent/status', ({ agent: which, status }) => {
      if (which === agent && status === 'idle') { off(); resolve() }
    })
  })
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
  await idle
  return { agent, calls, adapter }
}

function notices(agent: Agent): string[] {
  return agent.session.snapshotEvents()
    .filter((e): e is SessionEvent<'user/message'> => e.type === 'user/message' && e.data.source.kind === 'repeat-tool-reminder')
    .map(e => e.data.content.map(block => block.type === 'text' ? block.text : '').join(''))
}

/** The text of the last tool result, where a stop note rides. */
function lastResult(agent: Agent): string {
  const result = agent.session.snapshotEvents().filter((e): e is SessionEvent<'tool/result'> => e.type === 'tool/result').at(-1)
  return JSON.stringify(result?.data.message.content ?? [])
}

function turnEnd(agent: Agent): unknown {
  return agent.session.snapshotEvents().filter(e => e.type === 'turn/end').at(-1)?.data
}

const edit = (id: string, from: string, to: string) => toolCallResponse(id, 'edit', { file_path: 'a.ts', old_string: from, new_string: to })

describe('edit-revert cycles', () => {
  it('reminds at the configured cycle count when an edit undoes an earlier one', async () => {
    const { agent } = await run({ editRevert: { remind: 2, stop: 0 } }, [
      edit('1', 'x', 'y'), edit('2', 'y', 'x'), edit('3', 'x', 'y'), edit('4', 'y', 'x'),
    ])
    const found = notices(agent)
    expect(found).toHaveLength(1)
    expect(found[0]).toContain('a.ts has been changed back to an earlier state 2 times (an edit-revert cycle)')
  })

  it('counts a write that brings back earlier content, and not a repeated identical write', async () => {
    const write = (id: string, content: string) => toolCallResponse(id, 'write', { file_path: 'a.ts', content })
    const { agent } = await run({ editRevert: { remind: 1, stop: 0 } }, [write('1', 'A'), write('2', 'A'), write('3', 'B'), write('4', 'A')])
    expect(notices(agent)).toEqual([expect.stringContaining('changed back to an earlier state 1 times')])
  })

  it('stops the turn at the stop count, after the reminder, and runs no further call', async () => {
    const { agent, calls } = await run({ editRevert: { remind: 1, stop: 2 } }, [
      edit('1', 'x', 'y'), edit('2', 'y', 'x'), edit('3', 'x', 'y'), edit('4', 'y', 'x'), edit('5', 'x', 'y'), edit('6', 'y', 'x'),
    ])
    expect(calls).toHaveLength(4)
    expect(lastResult(agent)).toContain('Stopped: a.ts has been changed back to an earlier state 2 times')
    expect(turnEnd(agent)).toMatchObject({ reason: { kind: 'blocked' } })
  })
})

describe('repeated errors', () => {
  const build = (id: string, target: string) => toolCallResponse(id, 'build', { target })

  it('reminds when the same tool fails with the same error, whatever its arguments', async () => {
    const { agent } = await run({}, [build('1', 'a'), build('2', 'b'), build('3', 'c')])
    const found = notices(agent)
    expect(found).toHaveLength(1)
    expect(found[0]).toContain('build failed 3 times in a row with the same error: compile failed: missing semicolon')
  })

  it('stops a seeded error loop at the configured threshold', async () => {
    const { agent, calls } = await run({ repeatedErrors: { remind: 2, stop: 4 } },
      Array.from({ length: 8 }, (_, index) => build(String(index), String(index))))
    expect(calls).toHaveLength(4)
    expect(lastResult(agent)).toContain('Stopped: build failed 4 times in a row')
    expect(turnEnd(agent)).toMatchObject({ reason: { kind: 'blocked' } })
  })
})

describe('identical calls', () => {
  it('stops at stopAt', async () => {
    const { calls, agent } = await run({ stopAt: 4 }, Array.from({ length: 8 }, (_, index) => edit(String(index), 'same', 'same')))
    expect(calls).toHaveLength(4)
    expect(lastResult(agent)).toContain('Stopped: edit was called 4 times in a row with identical arguments')
  })

  it('stops only in the listed presets, and only reminds elsewhere', async () => {
    const calls8 = Array.from({ length: 8 }, (_, index) => edit(String(index), 'same', 'same'))
    const unattended = await run({ stopAt: 4, stopPresets: ['unattended-safe'] }, calls8, 'unattended-safe')
    expect(unattended.calls).toHaveLength(4)
    const interactive = await run({ stopAt: 4, stopPresets: ['unattended-safe'] }, calls8, 'danger-full-access')
    expect(interactive.calls).toHaveLength(8)
    expect(lastResult(interactive.agent)).not.toContain('Stopped:')
  })

  it('refuses a stopAt at or below the first threshold', async () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    await mountAgentLoopTestDependencies(ctx)
    await expect(ctx.use(RepeatToolGuard, { stopAt: 3 })).rejects.toThrow('invalid stopAt 3')
    await expect(ctx.use(RepeatToolGuard, { editRevert: { remind: 3, stop: 2 } })).rejects.toThrow('invalid editRevert.stop 2')
  })
})
