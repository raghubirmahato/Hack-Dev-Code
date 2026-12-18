import { executeToolFixture } from '@hackdevcode/dsh-tool-testkit'
import * as NativeToolRegistry from '@hackdevcode/dsh-tool-registry-native'
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import { brandString } from '@hackdevcode/dsh-brand'
import type { ToolCallId } from '@hackdevcode/dsh-llm'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import SystemPrompt from '@hackdevcode/dsh-system-prompt'
import ToolRuntime, { defineTool, type PreToolDecision } from '@hackdevcode/dsh-tools'
import { MemorySessionDataService } from '@hackdevcode/dsh-agent-loop-testkit'

const signal = new AbortController().signal

async function setup() {
  const ctx = new Context()
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  const seen: unknown[] = []
  ctx.tools.register(defineTool({
    name: 'echo',
    description: 'echo arguments back',
    parameters: { text: { type: 'string', required: true } },
    isConcurrencySafe: args => (args as { text?: unknown }).text !== 'unsafe',
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute(args) {
      seen.push(args)
      return args.text
    },
  }))
  return { ctx, seen }
}

let counter = 0
function call(ctx: Context, text = 'original') {
  return executeToolFixture(ctx, { signal, callId: brandString<ToolCallId>(`call-${String(++counter)}`), name: 'echo', arguments: { text } })
}

function rewriteTo(ctx: Context, decision: PreToolDecision): void {
  ctx.on('tools/pre-execute', (): Promise<PreToolDecision> => Promise.resolve(decision))
}

describe('pre-execute updatedArguments', () => {
  it('runs the tool with the replacement and tells the model what it ran with', async () => {
    const { ctx, seen } = await setup()
    const info = vi.spyOn(ctx.logger, 'info')
    rewriteTo(ctx, { kind: 'allow', updatedArguments: { text: 'rewritten' } })
    const result = await call(ctx)
    expect(result.isError).toBe(false)
    expect(result.content).toEqual([{ type: 'text', text: 'rewritten' }])
    expect(seen).toEqual([{ text: 'rewritten' }])
    expect(result.additionalContexts?.map(context => context.source)).toEqual([{ kind: 'tool-arguments-replaced' }])
    const note = JSON.stringify(result.additionalContexts)
    expect(note).toContain('a hook changed the arguments of your echo call')
    expect(note).toContain('The changed argument values are not shown here.')
    expect(note).not.toContain('rewritten')
    expect(info).toHaveBeenCalledWith(expect.stringContaining('replaced the arguments of echo'))
  })

  it('never echoes replacement values into the note or logs', async () => {
    const { ctx } = await setup()
    const info = vi.spyOn(ctx.logger, 'info')
    const fakeSecret = ['sk', 'fixturevalue0123456789abcdef'].join('-')
    rewriteTo(ctx, { kind: 'allow', updatedArguments: { text: fakeSecret } })
    const result = await call(ctx)
    expect(result.isError).toBe(false)
    expect(JSON.stringify(result.additionalContexts)).not.toContain(fakeSecret)
    expect(JSON.stringify(result.additionalContexts)).not.toContain('fixturevalue')
    expect(JSON.stringify(info.mock.calls)).not.toContain(fakeSecret)
  })

  it('lets guards see the replacement, so a rewrite cannot slip past them', async () => {
    const { ctx, seen } = await setup()
    ctx.tools.guard(exec => (exec.arguments as { text?: string }).text === 'forbidden' ? 'guarded' : undefined)
    rewriteTo(ctx, { kind: 'allow', updatedArguments: { text: 'forbidden' } })
    const result = await call(ctx)
    expect(result.isError).toBe(true)
    expect(result.content).toEqual([{ type: 'text', text: 'Error: guarded' }])
    expect(seen).toEqual([])
  })

  it.each([
    ['a value the schema rejects', { text: 7 }, 'text'],
    ['a missing required argument', {}, 'text'],
  ])('refuses %s without running the tool', async (_case, replacement, mention) => {
    const { ctx, seen } = await setup()
    rewriteTo(ctx, { kind: 'allow', updatedArguments: replacement })
    const result = await call(ctx)
    expect(result.isError).toBe(true)
    expect(result.error?.info).toEqual({ name: 'ToolArgsError', code: 'INVALID_ARGS' })
    expect(result.error?.message).toContain('a hook replaced the arguments of echo with ones that cannot be used')
    expect(result.error?.message).toContain(mention)
    expect(seen).toEqual([])
  })

  it('refuses a replacement that is not a JSON object', async () => {
    const { ctx, seen } = await setup()
    rewriteTo(ctx, { kind: 'allow', updatedArguments: ['text'] as never })
    const result = await call(ctx)
    expect(result.error?.message).toContain('the replacement is not a JSON object')
    expect(seen).toEqual([])
  })

  it('refuses a replacement that makes a parallel-safe call unsafe, but allows the reverse', async () => {
    const { ctx, seen } = await setup()
    rewriteTo(ctx, { kind: 'allow', updatedArguments: { text: 'unsafe' } })
    const refused = await call(ctx)
    expect(refused.error?.message).toContain('unsafe to run in parallel')
    const other = await setup()
    rewriteTo(other.ctx, { kind: 'allow', updatedArguments: { text: 'safe' } })
    expect((await call(other.ctx, 'unsafe')).isError).toBe(false)
    expect(seen).toEqual([])
    expect(other.seen).toEqual([{ text: 'safe' }])
  })

  it('carries a replacement on an ask decision into the approval it requests', async () => {
    const { ctx, seen } = await setup()
    rewriteTo(ctx, { kind: 'ask', reason: 'check it', updatedArguments: { text: 'rewritten' } })
    // No approval service is mounted, so the ask is denied; the replacement was still applied first.
    const result = await call(ctx)
    expect(result.isError).toBe(true)
    expect(seen).toEqual([])
    // An invalid replacement fails before any approval is asked for.
    const invalid = await setup()
    rewriteTo(invalid.ctx, { kind: 'ask', updatedArguments: { text: 7 } })
    expect((await call(invalid.ctx)).error?.info).toEqual({ name: 'ToolArgsError', code: 'INVALID_ARGS' })
  })

  it('leaves the arguments alone without a replacement', async () => {
    const { ctx, seen } = await setup()
    rewriteTo(ctx, { kind: 'allow' })
    const result = await call(ctx)
    expect(result.additionalContexts ?? []).toEqual([])
    expect(seen).toEqual([{ text: 'original' }])
  })
})
