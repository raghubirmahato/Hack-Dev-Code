import { Context } from '@hackdevcode/cordis'
import { onTestFinished } from 'vitest'
import SessionStore from '@hackdevcode/dsh-session-store'
import FileSystem from '@hackdevcode/dsh-fs-local'
import Subprocess from '@hackdevcode/dsh-subprocess-local'
import Sandbox from '@hackdevcode/dsh-sandbox-local'
import SandboxPolicy from '@hackdevcode/dsh-sandbox-policy'
import PersistedSessionDataService from '@hackdevcode/dsh-session-data-persisted'
import SessionProjections from '@hackdevcode/dsh-session-projection'
import type { SandboxMode } from '@hackdevcode/dsh-sandbox'
import NodeRuntime from '../src/index.ts'
import type { Config } from '../src/index.ts'

type Policy = { mode?: SandboxMode; workspaceRoot?: string }

/** Mount the provider with its exact configuration. */
export async function mountConfiguredRuntime(ctx: Context, config: Config, policy: Policy = {}) {
  onTestFinished(async () => { await ctx.fiber.dispose() })
  if (!ctx.get('sessions')) await ctx.use(SessionStore)
  if (!ctx.get('fs')) await ctx.use(FileSystem)
  if (!ctx.get('subprocess')) await ctx.use(Subprocess)
  if (!ctx.get('sandbox')) await ctx.use(Sandbox, {})
  if (!ctx.get('sessionData')) await ctx.use(PersistedSessionDataService)
  if (!ctx.get('sessionProjections')) await ctx.use(SessionProjections)
  if (!ctx.get('sandboxPolicy')) await ctx.use(SandboxPolicy, { mode: 'danger-full-access', ...policy })
  const fiber = ctx.use(NodeRuntime, config)
  await fiber
  return { runtime: ctx.ptcRuntime as NodeRuntime, fiber }
}

/** Mount the provider with the given configuration. */
export async function mountRuntime(ctx: Context, config: Config = {}, policy: Policy = {}) {
  return mountConfiguredRuntime(ctx, config, policy)
}
