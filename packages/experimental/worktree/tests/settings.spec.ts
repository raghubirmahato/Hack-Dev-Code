/** The service's Plugins page is the Forge panel's row page, not a generated Settings page. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, it } from 'vitest'
import AgentRegistry from '@hackdevcode/dsh-agent'
import LocalFileSystem from '@hackdevcode/dsh-fs-local'
import SandboxPolicyService from '@hackdevcode/dsh-sandbox-policy'
import PersistedSessionDataService from '@hackdevcode/dsh-session-data-persisted'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import LocalSubprocessRuntime from '@hackdevcode/dsh-subprocess-local'
import SystemPrompt from '@hackdevcode/dsh-system-prompt'
import WorkingDirectoryService from '@hackdevcode/dsh-working-directory'
import { omitsGeneratedPage } from '../../../settings/settings/tests/live-config.ts'
import WorktreeService from '../src/index.ts'
import { UnusedSandbox } from './harness.ts'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

it('keeps its own instance off the generated Settings pages', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-worktree-settings-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  await omitsGeneratedPage(async (ctx) => {
    await ctx.use(PersistedSessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(AgentRegistry)
    await ctx.use(SystemPrompt)
    await ctx.use(LocalFileSystem, { cwd: root })
    await ctx.use(LocalSubprocessRuntime)
    await ctx.use(UnusedSandbox)
    await ctx.use(SandboxPolicyService, { mode: 'danger-full-access', workspaceRoot: root })
    await ctx.use(WorkingDirectoryService)
    return { fiber: ctx.use(WorktreeService) }
  })
})
