/** The `agent-loop` settings section layered over the composition entry. */

import * as NativeToolRegistry from '@hackdevcode/dsh-tool-registry-native'
import { expect, it, onTestFinished } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import LlmRuntime from '@hackdevcode/dsh-llm'
import SessionStore from '@hackdevcode/dsh-session-store'
import PersistedSessionDataService from '@hackdevcode/dsh-session-data-persisted'
import SystemPrompt, { PERSONA_PREFIX_SECTION, renderPrompt } from '@hackdevcode/dsh-system-prompt'
import type { AssembleContext } from '@hackdevcode/dsh-system-prompt'
import ToolRuntime from '@hackdevcode/dsh-tools'
import AgentRegistry from '@hackdevcode/dsh-agent'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import { liveConfig } from '../../../settings/settings/tests/live-config.ts'
import AgentLoop from '@hackdevcode/dsh-agent-loop'

async function boot(maxParallelToolCalls?: number) {
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(AgentRegistry)
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(NativeToolRegistry)
  const live = await liveConfig(ctx, AgentLoop, { ...maxParallelToolCalls === undefined ? {} : { maxParallelToolCalls } })
  return { ctx, live }

}

it('updates future scheduler budgets while preserving the running loop', async () => {
  const { ctx, live } = await boot(4)
  const before = live.fiber
  await live.update({ maxParallelToolCalls: 1 })
  expect(live.entry.fiber === before).toBe(true)
  expect(ctx.agentLoop.config.maxParallelToolCalls.get()).toBe(1)
  await expect(live.update({ maxParallelToolCalls: 0 })).rejects.toThrow()
  expect(ctx.agentLoop.config.maxParallelToolCalls.get()).toBe(1)
})

it('defaults to ten and restores that default without remounting the loop', async () => {
  const { ctx, live } = await boot()
  const loop = ctx.agentLoop
  expect(loop.config.maxParallelToolCalls.get()).toBe(10)
  await live.update({ maxParallelToolCalls: 2 })
  expect(loop.config.maxParallelToolCalls.get()).toBe(2)
  await expect(live.update({ maxParallelToolCalls: 0 })).rejects.toThrow()
  await expect(live.update({ maxParallelToolCalls: 1.5 })).rejects.toThrow()
  expect(loop.config.maxParallelToolCalls.get()).toBe(2)
  await live.replace({})
  expect(loop.config.maxParallelToolCalls.get()).toBe(10)
  expect(ctx.agentLoop.config.maxParallelToolCalls.get()).toBe(10)
  expect(live.entry.fiber === live.fiber).toBe(true)
})

/** A deployment persona that introduces the agent, then gives its work method. */
function persona(ctx: Context, text: string): void {
  ctx.systemPrompt.section({
    name: PERSONA_PREFIX_SECTION,
    order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'),
    text,
  })
}

const BUILT_IN = ['You are an AI agent powered by Hack Dev Code.', 'You are a coding agent. Work method: plan first, then verify.'].join('\n\n')

it('opens the prompt with live custom instructions as the identity and restores the built-in one when cleared', async () => {
  const { ctx, live } = await boot()
  persona(ctx, 'You are a coding agent. Work method: plan first, then verify.')
  const prompt = async (): Promise<string> => renderPrompt(await ctx.systemPrompt.assemble())
  expect(await prompt()).toBe(BUILT_IN)

  await live.update({ customInstructions: '  You are Jarvis, a terse butler.\r\nNever use {{variables}}.  ' })
  // The person's words come first, verbatim; the built-in introductions step aside and the work method stays.
  expect(await prompt()).toBe(['You are Jarvis, a terse butler.\nNever use {{variables}}.', 'Work method: plan first, then verify.'].join('\n\n'))
  expect(live.entry.fiber === live.fiber).toBe(true)

  await live.update({ customInstructions: '' })
  expect(await prompt()).toBe(BUILT_IN)
})

it('keeps a subagent\'s own identity and gives it the custom instructions under a heading', async () => {
  const { ctx, live } = await boot()
  persona(ctx, 'You are a code search specialist.')
  await live.update({ customInstructions: 'Answer in British English.' })
  // A child session records its delegation depth; only the agent the person talks to takes on the persona.
  const child: AssembleContext = { agent: { session: { header: { delegationDepth: 1 } }, options: {} } } as never
  expect(renderPrompt(await ctx.systemPrompt.assemble(child))).toBe([
    'You are an AI agent powered by Hack Dev Code.',
    'You are a code search specialist.',
    '# Custom instructions\n\nAnswer in British English.',
  ].join('\n\n'))
})
