/** Persist the nested reviewer's catalog entry before its parent detaches. */
import type { Context } from '@hackdevcode/cordis'
import type {} from '@hackdevcode/dsh-session-projection-cache'
import type {} from '@hackdevcode/dsh-tools'

export const name = 'nested-catalog-checkpoint'
export const inject = ['sessionProjectionCache', 'tools']

/**
 * Let the Lead's cold catalog lookup see the nested reviewer after the branch settles.
 * @param ctx - headless snapshot context.
 */
export function apply(ctx: Context): void {
  ctx.on('tools/execute', async (exec, next) => {
    const result = await next()
    if (exec.name === 'wait_agent' && exec.agent !== undefined) {
      await ctx.sessionProjectionCache.write(exec.agent.session)
    }
    return result
  })
}
