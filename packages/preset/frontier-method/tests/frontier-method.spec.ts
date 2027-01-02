import { MemorySessionDataService } from '@hackdevcode/dsh-agent-loop-testkit'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import { Context } from '@hackdevcode/cordis'
import SystemPrompt, { renderPrompt } from '@hackdevcode/dsh-system-prompt'
import { createScope, type ScopeKey } from '@hackdevcode/dsh-scope'
import { afterEach, describe, expect, it } from 'vitest'
import * as FrontierMethod from '../src/index.ts'
import { FRONTIER_METHOD_SECTION, FRONTIER_METHOD_TEXT } from '../src/index.ts'

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

async function harness(): Promise<Context> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.use(MemorySessionDataService)
  await ctx.use(SessionProjectionRegistry)
  await ctx.use(SystemPrompt, { personaPrefix: 'Persona.' })
  ctx.systemPrompt.section({ name: 'guidance', order: 1000, text: 'Use tools.' })
  return ctx
}

describe('the frontier method row', () => {
  it('reaches every agent scope right after the persona, and leaves with its fiber', async () => {
    const ctx = await harness()
    const fiber = ctx.use(FrontierMethod, {})
    await fiber
    const key: ScopeKey = { agent: 'child' }
    createScope(ctx, key)
    const rendered = renderPrompt(await ctx.systemPrompt.assemble({ scope: key }))
    expect(rendered.indexOf('Persona.')).toBeLessThan(rendered.indexOf('# Unprecedented tasks'))
    expect(rendered.indexOf('# Unprecedented tasks')).toBeLessThan(rendered.indexOf('Use tools.'))
    expect(rendered).toContain('Never reply that something "is not possible"')
    await fiber.dispose()
    expect(renderPrompt(await ctx.systemPrompt.assemble({ scope: key }))).not.toContain('Unprecedented tasks')
  })

  it('renders the same fixed text on every request, so the prompt cache stays valid', async () => {
    const ctx = await harness()
    await ctx.use(FrontierMethod, {})
    const first = await ctx.systemPrompt.assemble()
    const second = await ctx.systemPrompt.assemble()
    const text = (assembly: typeof first): string | undefined =>
      assembly.sections.find(section => section.name === FRONTIER_METHOD_SECTION)?.text
    expect(text(first)).toBe(FRONTIER_METHOD_TEXT)
    expect(text(second)).toBe(text(first))
  })

  it('takes replacement text, and keeps the built-in text for an empty value', async () => {
    const ctx = await harness()
    const replaced = ctx.use(FrontierMethod, { text: 'Own method.' })
    await replaced
    expect(renderPrompt(await ctx.systemPrompt.assemble())).toContain('Own method.')
    await replaced.dispose()
    await ctx.use(FrontierMethod, { text: '   ' })
    expect(renderPrompt(await ctx.systemPrompt.assemble())).toContain('# Unprecedented tasks')
  })
})
