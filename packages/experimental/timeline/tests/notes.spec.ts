import { executeTool } from './execute-tool.ts'
import { describe, expect, it } from 'vitest'
import { ToolCallId } from '@hackdevcode/dsh-llm'
import { setup } from './fixture.ts'

describe('timeline_tasks notes', () => {
  it('keeps an over-long note instead of refusing the call, moving the full text to details', async () => {
    // The installed app logged 24 refusals of notes over the 400-character limit; each forced a whole retry.
    const f = await setup({ intervalMs: 86400000 })
    let count = 0
    const call = (name: string, args: object) => executeTool(f.ctx, {
      name, arguments: args, agent: f.agent, callId: ToolCallId(`notes-${count++}`), signal: new AbortController().signal,
    })
    await call('timeline_tree', { action: 'start', title: 'Ship the release' })
    await call('timeline_tasks', { tasks: [{ id: 'build', title: 'Build the installer', status: 'active', done: [0, 2] }] })
    const long = `${'Built the installer and ran the smoke checks. '.repeat(12)}Everything passed.`
    const result = await call('timeline_tasks', { tasks: [{ id: 'build', status: 'done', note: long }] })
    expect(result.isError).not.toBe(true)
    const task = f.ctx.timeline.stateOf(f.agent.session).view.trees[0]?.tasks.find(item => item.id === 'build')
    expect(task?.note.length).toBeLessThanOrEqual(400)
    expect(task?.note.endsWith('.')).toBe(true)
    expect(task?.details).toBe(long)
  })
})
