import * as NativeToolRegistry from '@hackdevcode/dsh-tool-registry-native'
import { Context } from '@hackdevcode/cordis'
import Loader from '@hackdevcode/cordis-plugin-loader'
import Group from '@hackdevcode/cordis-plugin-group'
import LlmRuntime from '@hackdevcode/dsh-llm'
import { type SessionId } from '@hackdevcode/dsh-session'
import SessionStore from '@hackdevcode/dsh-session-store'
import PersistedSessionDataService from '@hackdevcode/dsh-session-data-persisted'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import SystemPrompt from '@hackdevcode/dsh-system-prompt'
import ToolRuntime from '@hackdevcode/dsh-tools'
import AgentRegistry from '@hackdevcode/dsh-agent'
import AgentLoop from '@hackdevcode/dsh-agent-loop'
import AgentPresets, { type PresetDefinition } from '../src/index.ts'
import { liveConfig } from '../../../settings/settings/tests/live-config.ts'
import { brandString } from '@hackdevcode/dsh-brand'

/** Loader-backed registry entries by harness context, for tests that edit live fields. */
export const liveRegistries = new WeakMap<Context, Awaited<ReturnType<typeof liveConfig>>>()

export const plugin = (name: string): string => new URL(`./fixtures/plugins/${name}.js`, import.meta.url).href
export const contribution = (tool: string): PresetDefinition => ({ id: tool, plugins: [{ name: plugin('contribute'), config: { tool } }] })
export async function harness(options: { live?: boolean } = {}): Promise<Context> {
  const ctx = new Context()
  ctx.baseUrl = new URL('./fixtures/', import.meta.url).href
  await ctx.plugin(Loader)
  ctx.loader.builtins.group = Group
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, { personaPrefix: '' })
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, {})
  if (options.live) liveRegistries.set(ctx, await liveConfig(ctx, AgentPresets, { default: 'standard' }))
  else await ctx.plugin(AgentPresets, { default: 'standard' })
  return ctx
}
export async function declare(ctx: Context, config: PresetDefinition) {
  return await ctx.plugin({
    inject: ['agentPresets'],
    async* apply(child: Context) { yield await child.agentPresets.register(config) },
  })
}
export async function agentOn(ctx: Context, id: string, presetId?: string) {
  const handle = await ctx.agents.create({
    sessionId: brandString<SessionId>(id),
    setup: async (agentCtx: Context) => { await ctx.agentPresets.mount(agentCtx, presetId) },
  })
  return handle.agent
}

export async function currentKey(ctx: Context, id?: string) {
  await using lease = await ctx.agentPresets.acquireScope(id)
  return lease.key
}
