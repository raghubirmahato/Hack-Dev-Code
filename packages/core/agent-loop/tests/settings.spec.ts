/** The `agent-loop` settings section layered over the composition entry. */

import * as NativeToolRegistry from '@hackdevcode/dsh-tool-registry-native'
import { expect, it, onTestFinished } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import LlmRuntime from '@hackdevcode/dsh-llm'
import SessionStore from '@hackdevcode/dsh-session-store'
import PersistedSessionDataService from '@hackdevcode/dsh-session-data-persisted'
import SystemPrompt from '@hackdevcode/dsh-system-prompt'
import ToolRuntime from '@hackdevcode/dsh-tools'
import AgentRegistry from '@hackdevcode/dsh-agent'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import { liveConfig } from '../../../settings/settings/tests/live-config.ts'
import AgentLoop from '@hackdevcode/dsh-agent-loop'

async function boot(maxParallelToolCalls?: number) {
  const ctx = new Context()
  await ctx.use(LlmRuntime)
  await ctx.use(SessionStore)
  await ctx.use(PersistedSessionDataService)
  await ctx.use(SessionProjectionRegistry)
  await ctx.use(SystemPrompt)
  await ctx.use(ToolRuntime)
  await ctx.use(AgentRegistry)
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.use(NativeToolRegistry)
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
