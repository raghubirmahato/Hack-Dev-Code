/**
 * Cooperative tool-call timeout enforcer. A tool declares `timeoutMs` and
 * promises to honor `exec.signal`; this wrapper arms that deadline and maps its
 * own expiry to `TOOL_TIMEOUT`. A configured default arms the same deadline for
 * tools that declare none. A tool that is still running `stopGraceMs` after its
 * deadline fired is left behind: the call returns `TOOL_TIMEOUT` without it, so
 * one tool that ignores its signal cannot hold the turn forever.
 *
 * FIXME: settle the intended `@hackdevcode/dsh-timeout-guard` rename before the
 * first tagged release — suggestion only, aligning the name with its `guard/`
 * home; decide at resolution time
 * ([regrouping Agent Note](../../../../.agents/notes/archived/architecture/2026-07-29-package-regrouping.md)).
 *
 * @module @hackdevcode/dsh-tool-call-timeout-policy
 */

import type { Context } from '@hackdevcode/cordis'
import z from '@hackdevcode/schemastery'
import { deadline, timeoutOf } from '@hackdevcode/dsh-timeout'
import type { ToolExecutionResult } from '@hackdevcode/dsh-tools'

/**
 * The code owned by this plugin, used BOTH as the internal {@link deadline}
 * classification code AND as the structured error `code` on the replacement
 * tool result. Scoping {@link timeoutOf} to it keeps a nested outer deadline
 * (another `tools/execute` wrapper's timer that fired first) from being misread
 * as this plugin's own timeout — it reads as an ordinary upstream cancel.
 */
export const TOOL_TIMEOUT = 'TOOL_TIMEOUT'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'timeout-policy'

/** The tool registry service this plugin wraps (`tools/execute`) and reads (`get`). */
export const inject = ['tools']

/** Deadline defaults for tools and how long a timed-out tool may take to stop. */
export interface Config {
  /** Deadline in milliseconds for a tool that declares no `timeoutMs`; 0 leaves such tools without one. */
  defaultTimeoutMs: number
  /**
   * Milliseconds a timed-out tool has to stop after its signal aborts. When it is still running then, the call
   * returns `TOOL_TIMEOUT` without waiting for it; 0 waits for the tool however long it takes.
   */
  stopGraceMs: number
}

/** Schema of {@link Config}. */
export const Config: z<Partial<Config>, Config> = z.object({
  defaultTimeoutMs: z.natural().max(2_147_483_647).default(0)
    .description('Deadline in milliseconds for a tool that declares no timeout; 0 leaves such tools without one.'),
  stopGraceMs: z.natural().max(2_147_483_647).default(30_000)
    .description('Milliseconds a timed-out tool has to stop before the call returns without it; 0 waits for the tool.'),
})

/** What the race against a tool that does not stop resolves to. */
const LEFT_BEHIND = Symbol('left behind')

/**
 * The structured result substituted when this plugin's deadline wins. `content`
 * is the model-facing message; `error.code` is the same {@link TOOL_TIMEOUT}
 * this plugin owns, so a retry/sandbox plugin (and replay) can route on it.
 *
 * @param timeoutMs - the elapsed budget, rendered into the model-facing message.
 * @param leftBehind - the tool had not stopped when the grace period ended.
 * @returns the `isError` {@link ToolExecutionResult} with a `TOOL_TIMEOUT` error.
 */
function toolTimeoutResult(timeoutMs: number, leftBehind = false): ToolExecutionResult {
  const message = leftBehind
    ? `tool call timed out after ${timeoutMs}ms and did not stop when cancelled; its work may still be running`
    : `tool call timed out after ${timeoutMs}ms`
  return {
    content: [{ type: 'text', text: `Error: ${message}` }],
    isError: true,
    error: { message, info: { name: 'ToolTimeoutError', code: TOOL_TIMEOUT } },
  }
}

/**
 * Resolves {@link LEFT_BEHIND} `graceMs` after `signal` aborts with this plugin's own timeout.
 * @returns the promise and a disposer that cancels the wait.
 */
function graceAfterTimeout(signal: AbortSignal, graceMs: number): { promise: Promise<typeof LEFT_BEHIND>; [Symbol.dispose](): void } {
  const { promise, resolve } = Promise.withResolvers<typeof LEFT_BEHIND>()
  let timer: NodeJS.Timeout | undefined
  const start = (): void => {
    if (timeoutOf(signal, TOOL_TIMEOUT) === undefined) return
    timer = setTimeout(() => { resolve(LEFT_BEHIND) }, graceMs)
    timer.unref()
  }
  if (signal.aborted) start()
  else signal.addEventListener('abort', start, { once: true })
  return {
    promise,
    [Symbol.dispose]() {
      signal.removeEventListener('abort', start)
      clearTimeout(timer)
    },
  }
}

/**
 * Register the timeout wrapper. It reads the budget of the definition the call
 * resolved (or the configured default), temporarily replaces `exec.signal`,
 * delegates, restores the upstream signal, and replaces the result only when
 * this wrapper's own timer fired.
 * @param ctx - registration scope.
 * @param config - the default deadline and the stop grace period.
 */
export function apply(ctx: Context, config: Config): void {
  const { defaultTimeoutMs, stopGraceMs } = config
  ctx.on('tools/execute', async (exec, next): Promise<ToolExecutionResult> => {
    const declared = exec.definition?.timeoutMs
    const timeoutMs = declared ?? (exec.definition !== undefined && defaultTimeoutMs > 0 ? defaultTimeoutMs : undefined)
    // A tool with no budget, declared or default: no deadline, delegate unchanged.
    if (timeoutMs === undefined) return next()

    using d = deadline(exec.signal, timeoutMs, TOOL_TIMEOUT)
    // Swap the derived deadline onto exec for dispatch, then restore the
    // caller's own signal so post-execute listeners never see this plugin's
    // (possibly already-aborted) timeout signal.
    const upstream = exec.signal
    exec.signal = d.signal
    try {
      const running = next()
      let result: ToolExecutionResult | typeof LEFT_BEHIND
      if (stopGraceMs === 0) {
        result = await running
      } else {
        using grace = graceAfterTimeout(d.signal, stopGraceMs)
        result = await Promise.race([running, grace.promise])
      }
      if (result === LEFT_BEHIND) {
        ctx.logger.warn(`timeout-policy: ${exec.name} did not stop within ${stopGraceMs}ms of its ${timeoutMs}ms timeout; the call returns without it`)
        // The tool still owns its promise; a late failure is reported, never left unhandled.
        running.catch((error: unknown) => { ctx.logger.warn(`timeout-policy: ${exec.name} failed after it was left behind:`, error) })
        return toolTimeoutResult(timeoutMs, true)
      }
      // If OUR timer fired (scoped by code — a nested outer deadline reads as
      // undefined here), the tool/capability saw the abort and reached
      // quiescence; replace whatever it returned (its own abort result) with the
      // structured TOOL_TIMEOUT the model sees.
      if (timeoutOf(d.signal, TOOL_TIMEOUT) !== undefined) {
        return toolTimeoutResult(timeoutMs)
      }
      return result
    } finally {
      exec.signal = upstream
    }
  })
}
