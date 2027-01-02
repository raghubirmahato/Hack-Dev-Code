/** A finished external child that reported a resume token takes another message as the same child. @module */

import { describe, expect, it, vi } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import type { SessionId } from '@hackdevcode/dsh-session'
import PersistedSessionDataService from '@hackdevcode/dsh-session-data-persisted'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import { brandString } from '@hackdevcode/dsh-brand'
import SubagentRuntime from '../src/index.ts'
import type { ResolvedSubagentStartRequest, SubagentResult, SubagentRun } from '../src/types.ts'
import { externalTestParent } from './external-activation-helpers.ts'
import { mountWorkingDirectoryFixture } from './working-directory-fixture.ts'

const CHILD = brandString<SessionId>('claude-worker')
const text = (value: string) => [{ type: 'text' as const, text: value }]
const signal = new AbortController().signal

/** A provider whose runs end at once with the next scripted result, recording every request it was asked to start. */
async function setup(results: SubagentResult[]) {
  const ctx = new Context()
  await ctx.use(PersistedSessionDataService)
  await ctx.use(SessionProjectionRegistry)
  await mountWorkingDirectoryFixture(ctx)
  await ctx.use(SubagentRuntime)
  const parent = await externalTestParent(ctx)
  const requests: ResolvedSubagentStartRequest[] = []
  const remaining = [...results]
  ctx.subagents.registerProvider({
    name: 'external', inheritsParentContext: false,
    capabilities: { agentOptions: false, agentPreset: false, outputSchema: false, depthLimit: false },
    start(request): Promise<SubagentRun> {
      requests.push(request)
      const result = remaining.shift()
      if (result === undefined) return Promise.reject(new Error('no scripted result left'))
      return Promise.resolve({ id: request.continuation?.id ?? CHILD, result: Promise.resolve(result), dispose: () => Promise.resolve() })
    },
  })
  const start = (name = 'worker') => ctx.subagents.startActivation({
    provider: 'external', label: 'External work', name, signal, delivery: 'parent', parent, prompt: text('first task'),
  })
  const settled = async (activation: Awaited<ReturnType<typeof start>>) => {
    await activation.result
    // The activation leaves the registry when its teardown completes, just after its result.
    await vi.waitFor(() => { expect(ctx.subagents.capacityOf(parent).running).toBe(0) })
  }
  return { ctx, parent, requests, start, settled }
}

const done = (output: string, resume?: string): SubagentResult => ({
  output: text(output), stopReason: 'completed', ...resume === undefined ? {} : { resume },
})

describe('continuing an external child', () => {
  it('starts the provider again with the remembered token, as the same child, for each later message', async () => {
    const { ctx, parent, requests, start, settled } = await setup([done('one', 'token-1'), done('two', 'token-2'), done('three', 'token-3')])
    const first = await start()
    await settled(first)
    expect(requests).toHaveLength(1)
    expect(requests[0]!.continuation).toBeUndefined()

    const accepted = await ctx.subagents.sendMessage(parent, CHILD, text('second message'), { signal })
    expect(typeof accepted).toBe('string')
    await vi.waitFor(() => { expect(requests).toHaveLength(2) })
    expect(requests[1]).toMatchObject({
      prompt: expect.arrayContaining(text('second message')) as ResolvedSubagentStartRequest['prompt'], continuation: { id: CHILD, token: 'token-1' }, cwd: requests[0]!.cwd,
    })
    // The sender is named, as it is for a local child.
    expect(requests[1]!.prompt[0]).toMatchObject({ text: expect.stringContaining('sent a message') as string })
    expect(requests[1]!.parent).toBe(parent)
    // The next message continues from what the second run reported, not from the first token.
    await vi.waitFor(() => { expect(ctx.subagents.capacityOf(parent).running).toBe(0) })
    await ctx.subagents.sendMessage(parent, CHILD, text('third message'), { signal })
    await vi.waitFor(() => { expect(requests).toHaveLength(3) })
    expect(requests[2]!.continuation).toEqual({ id: CHILD, token: 'token-2' })
  })

  it('does not take a message while the child is still running, or when its provider reported no token', async () => {
    const slow = Promise.withResolvers<SubagentResult>()
    const { ctx, parent } = await setup([])
    ctx.subagents.registerProvider({
      name: 'slow', inheritsParentContext: false,
      capabilities: { agentOptions: false, agentPreset: false, outputSchema: false, depthLimit: false },
      start: () => Promise.resolve({
        id: brandString<SessionId>('slow-child'),
        result: slow.promise,
        dispose: () => {
          slow.resolve({ output: [], stopReason: 'aborted' })
          return Promise.resolve()
        },
      }),
    })
    const running = await ctx.subagents.startActivation({
      provider: 'slow', label: 'Slow', name: 'slow', signal, delivery: 'parent', parent, prompt: text('work'),
    })
    await expect(ctx.subagents.sendMessage(parent, running.childId, text('hello'), { signal }))
      .rejects.toMatchObject({ code: 'NOT_CONTINUABLE' })
    slow.resolve(done('late'))
    await running.result

    // A finished child whose provider offered no token cannot be continued.
    const { ctx: other, parent: otherParent, start: otherStart, settled: otherSettled } = await setup([done('no token')])
    const finished = await otherStart()
    await otherSettled(finished)
    await expect(other.subagents.sendMessage(otherParent, CHILD, text('again'), { signal })).rejects.toBeInstanceOf(Error)
  })

  it('refuses another tree, and an image, and keeps the child continuable afterwards', async () => {
    const { ctx, parent, requests, start, settled } = await setup([done('one', 'token-1'), done('two', 'token-2')])
    await settled(await start())
    const stranger = await externalTestParent(ctx)
    await expect(ctx.subagents.sendMessage(stranger, CHILD, text('mine now'), { signal })).rejects.toBeInstanceOf(Error)
    await expect(ctx.subagents.sendMessage(parent, CHILD, [{ type: 'image', source: { kind: 'url', url: 'https://example.invalid/a.png' } } as never], { signal }))
      .rejects.toMatchObject({ code: 'UNSUPPORTED_CAPABILITY' })
    expect(requests).toHaveLength(1)
    await ctx.subagents.sendMessage(parent, CHILD, text('still works'), { signal })
    await vi.waitFor(() => { expect(requests).toHaveLength(2) })
    expect(requests[1]!.continuation).toEqual({ id: CHILD, token: 'token-1' })
  })

  it('keeps the token when a continuation fails to start, since the product session is still there to retry', async () => {
    const { ctx, parent, requests, start, settled } = await setup([done('one', 'token-1')])
    await settled(await start())
    // The provider has no result left, so each continuation start rejects.
    for (const attempt of [2, 3]) {
      await expect(ctx.subagents.sendMessage(parent, CHILD, text('again'), { signal })).rejects.toThrow('no scripted result left')
      expect(requests).toHaveLength(attempt)
      expect(requests[attempt - 1]!.continuation).toEqual({ id: CHILD, token: 'token-1' })
    }
  })
})
