import { externalTestParent } from '../../../subagent/subagent/tests/external-activation-helpers.ts'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@hackdevcode/cordis'
import type { Agent } from '@hackdevcode/dsh-agent'
import AgentRegistry from '@hackdevcode/dsh-agent'
import SessionStore from '@hackdevcode/dsh-session-store'
import PersistedSessionDataService from '@hackdevcode/dsh-session-data-persisted'
import SessionProjections from '@hackdevcode/dsh-session-projection'
import * as JsonlSessionPersistence from '@hackdevcode/dsh-session-persistence-jsonl'
import FileSystem from '@hackdevcode/dsh-fs-local'
import Subprocess from '@hackdevcode/dsh-subprocess-local'
import Sandbox from '@hackdevcode/dsh-sandbox-local'
import SandboxPolicy from '@hackdevcode/dsh-sandbox-policy'
import type { SandboxMode } from '@hackdevcode/dsh-sandbox'
import NodePtcRuntime from '@hackdevcode/dsh-ptc-runtime-node'
import type { Config as NodeRuntimeConfig } from '@hackdevcode/dsh-ptc-runtime-node'
import { onTestFinished } from 'vitest'

/** Mount real Node execution services with a private working directory and awaited cleanup. */
export async function mountPtcRuntime(ctx: Context, mode: SandboxMode = 'danger-full-access') {
  const root = await mkdtemp(join(homedir(), '.dsh-workflow-test-'))
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  const cwd = join(root, 'workspace')
  await mkdir(cwd)
  await mountWorkflowRuntime(ctx, { cwd, mode, runtimeConfig: { graceMs: 50 } })
  await ctx.use(JsonlSessionPersistence, { root: join(root, 'sessions') })
  return { root, cwd }
}

/** Mount the real execution services in a caller-owned context and directory. */
export async function mountWorkflowRuntime(
  ctx: Context,
  options: { cwd?: string; mode?: SandboxMode; runtimeConfig?: NodeRuntimeConfig } = {},
): Promise<NodePtcRuntime> {
  if (!ctx.get('sessions')) await ctx.use(SessionStore)
  if (!ctx.get('sessionData')) await ctx.use(PersistedSessionDataService)
  if (!ctx.get('sessionProjections')) await ctx.use(SessionProjections)
  if (!ctx.get('agents')) await ctx.use(AgentRegistry)
  if (!ctx.get('fs')) await ctx.use(FileSystem)
  if (!ctx.get('subprocess')) await ctx.use(Subprocess)
  if (!ctx.get('sandbox')) await ctx.use(Sandbox)
  if (!ctx.get('sandboxPolicy')) await ctx.use(SandboxPolicy, {
    mode: options.mode ?? 'danger-full-access',
    ...options.cwd === undefined ? {} : { workspaceRoot: options.cwd },
  })
  if (!ctx.get('ptcRuntime')) await ctx.use(NodePtcRuntime, options.runtimeConfig ?? {})
  return ctx.ptcRuntime as NodePtcRuntime
}

/** Give a stub subagent provider a parent with a real Session and immutable cwd. */
export async function fakeParent(ctx: Context): Promise<Agent> {
  return externalTestParent(ctx, ctx.sandboxPolicy.workspaceRoot)
}
