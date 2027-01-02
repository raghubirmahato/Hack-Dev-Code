import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import * as NativeToolRegistry from '@hackdevcode/dsh-tool-registry-native'
import { Context } from '@hackdevcode/cordis'
import { MemorySessionDataService } from '@hackdevcode/dsh-agent-loop-testkit'
import { afterEach, describe, expect, it } from 'vitest'
import ToolRuntime from '@hackdevcode/dsh-tools'
import SystemPrompt from '@hackdevcode/dsh-system-prompt'
import UserQuestionService from '@hackdevcode/dsh-user-questions'
import { apply } from '../src/index.ts'

let ctx: Context | undefined

afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
})

describe('ui-user-questions node plugin', () => {
  it('mounts no model-facing tool', async () => {
    ctx = new Context()
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(SystemPrompt)
    await ctx.use(ToolRuntime)
    await ctx.use(NativeToolRegistry)
    await ctx.use(UserQuestionService)

    await ctx.use({ apply })

    // Host UI registration must leave each preset's model-facing tool list intact.
    expect(ctx.tools.get('ask_user_question')).toBeUndefined()
  })
})
