import { describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import { PwshLocalExecutor } from '@hackdevcode/dsh-pwsh-local'
import { LocalShellExecutor } from '@hackdevcode/dsh-shell-local'
import LocalSubprocessRuntime from '@hackdevcode/dsh-subprocess-local'

it('declares every service required by the shared executor', () => {
  expect(PwshLocalExecutor.inject).toEqual(expect.arrayContaining(LocalShellExecutor.inject))
})

describe('PwshLocalExecutor.program', () => {
  it('identifies the configured PowerShell executable', async () => {
    const ctx = new Context()
    await ctx.use(LocalSubprocessRuntime)
    await ctx.use(PwshLocalExecutor, { pwshPath: '/custom/pwsh' })
    try {
      expect(ctx.shell.program).toEqual({ dialect: 'pwsh', executable: '/custom/pwsh' })
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
