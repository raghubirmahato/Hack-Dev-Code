/**
 * Risk guard for unattended runs. While a Session uses one of the configured permission presets (`unattended-safe` by
 * default), every tool call is scored: `deny` calls are refused, `review` calls wait for the person's approval up to a
 * time limit and are refused when it passes, and a destructive call is preceded by a git checkpoint of the workspace.
 * @module @hackdevcode/dsh-risk-guard
 */

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { Context } from '@hackdevcode/cordis'
import z from '@hackdevcode/schemastery'
import type { Agent } from '@hackdevcode/dsh-agent'
import type { PreToolDecision, ToolExecution } from '@hackdevcode/dsh-tools'
import type {} from '@hackdevcode/dsh-user-approval'
import type {} from '@hackdevcode/dsh-permission-presets'
import type {} from '@hackdevcode/dsh-working-directory'
import { assessCall, type RiskAssessment } from './risk.ts'

export { assessCall, assessCommand } from './risk.ts'
export type { RiskAssessment, RiskLevel } from './risk.ts'

/** Outcome returned by an automated reviewer consulted for a risky or asking call. */
export type RiskAutoReviewDecision =
  | { readonly decision: 'allow' }
  | { readonly decision: 'deny'; readonly reason?: string }

/** Optional automated reviewer consulted by `dsh-risk-guard` before falling back to user approval. */
export interface RiskAutoReviewer {
  /** Review one tool call; any non-allow decision or thrown error fails closed. */
  review(agent: Agent, exec: ToolExecution, signal: AbortSignal): Promise<RiskAutoReviewDecision>
}

declare module '@hackdevcode/cordis' {
  interface Context {
    /** Optional automated reviewer (provided by `@hackdevcode/dsh-experimental-auto-review` when mounted). */
    riskAutoReviewer?: RiskAutoReviewer
  }
}

export const name = 'risk-guard'
export const inject = ['tools']

/** Risk guard options. */
export interface Config {
  /** Permission presets under which the guard acts. Defaults to `['unattended-safe']`. */
  presets?: string[]
  /** Seconds a risky call waits for approval before it is refused. Defaults to 600. */
  approvalTimeoutSeconds?: number
  /** Take a git checkpoint of the workspace before a destructive call. Defaults to true. */
  checkpoint?: boolean
}

export const Config: z<Config> = z.object({
  presets: z.array(z.string()).default(['unattended-safe']),
  approvalTimeoutSeconds: z.number().min(1).max(86_400).default(600),
  checkpoint: z.boolean().default(true),
})

const run = promisify(execFile)

/** Normalize an unknown throw or abort reason into an `Error` instance. */
function toError(value: unknown, fallback: string): Error {
  if (value instanceof Error) return value
  return /* plain-error: Normalizes unknown abort/rejection reason inside internal signal race. */ new Error(
    typeof value === 'string' && value !== '' ? value : fallback,
  )
}

/** Read live abort state across awaits without relying on stale narrowing. */
function isSignalAborted(signal: AbortSignal): boolean {
  return signal.aborted
}

/** Race an async review against an abort/timeout signal so a stalled reviewer still fails closed. */
function awaitWithSignal<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (isSignalAborted(signal)) return Promise.reject(toError(signal.reason, 'aborted'))
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => { reject(toError(signal.reason, 'aborted')) }
    signal.addEventListener('abort', onAbort, { once: true })
    work.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(toError(error, 'auto-review failed'))
      },
    )
  })
}

/**
 * Record the workspace's current state, uncommitted changes included, under `refs/hackdev/checkpoints/<time>` without
 * touching the working tree or the index.
 * @param cwd - the workspace.
 * @returns the checkpoint ref, or undefined outside a git repository.
 */
export async function gitCheckpoint(cwd: string): Promise<string | undefined> {
  try {
    await run('git', ['-C', cwd, 'rev-parse', '--git-dir'])
  } catch {
    // Not a git repository: there is nothing to checkpoint with.
    return undefined
  }
  const stash = (await run('git', ['-C', cwd, 'stash', 'create', 'hackdev checkpoint'])).stdout.trim()
  const commit = stash !== '' ? stash : (await run('git', ['-C', cwd, 'rev-parse', 'HEAD'])).stdout.trim()
  const ref = `refs/hackdev/checkpoints/${new Date().toISOString().replaceAll(':', '-')}`
  await run('git', ['-C', cwd, 'update-ref', ref, commit])
  return ref
}

/**
 * Score tool calls of Sessions under the configured presets.
 * @param ctx - plugin context.
 * @param config - guard options.
 */
export function apply(ctx: Context, config: Config): void {
  const presets = new Set(config.presets ?? ['unattended-safe'])
  const timeoutMs = (config.approvalTimeoutSeconds ?? 600) * 1_000

  const guarded = (agent: Agent | undefined): agent is Agent => {
    if (agent === undefined) return false
    const current = ctx.get('permissionPresets')?.current(agent.session)
    return current !== undefined && presets.has(current)
  }

  const deny = (exec: ToolExecution, reason: string): PreToolDecision => ({
    kind: 'deny',
    reason: `${exec.name} was refused in an unattended run: ${reason}. Choose a safer way, or leave this step for the user.`,
    info: { name: 'RiskGuardError', code: 'RISK_DENIED' },
  })

  ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
    const decision = await next()
    if ((decision.kind !== 'allow' && decision.kind !== 'ask') || !guarded(exec.agent)) return decision
    const agent = exec.agent
    const cwd = ctx.get('workingDirectory')?.get(agent.session) ?? process.cwd()
    const effectiveArgs = decision.updatedArguments ?? exec.arguments
    const risk: RiskAssessment = assessCall(exec.name, effectiveArgs, cwd)
    if (risk.level === 'deny') return deny(exec, risk.reason)

    let nextDecision: PreToolDecision = decision
    const needsReview = risk.level === 'review' || decision.kind === 'ask'
    if (needsReview) {
      let reviewReason = 'requires review'
      if (risk.level === 'review') reviewReason = risk.reason
      else if (decision.kind === 'ask' && decision.reason !== undefined) reviewReason = decision.reason
      const reviewer = ctx.get('riskAutoReviewer')
      if (reviewer !== undefined) {
        if (exec.signal.aborted) return { kind: 'cancel' }
        const reviewExec = decision.updatedArguments === undefined
          ? exec
          : { ...exec, arguments: decision.updatedArguments }
        const timeoutSignal = AbortSignal.timeout(timeoutMs)
        const reviewSignal = AbortSignal.any([exec.signal, timeoutSignal])
        let outcome: RiskAutoReviewDecision
        try {
          outcome = await awaitWithSignal(reviewer.review(agent, reviewExec, reviewSignal), reviewSignal)
        } catch (error: unknown) {
          if (isSignalAborted(exec.signal)) return { kind: 'cancel' }
          if (isSignalAborted(timeoutSignal)) return deny(exec, 'auto-review timed out')
          const message = error instanceof Error ? error.message : String(error)
          return deny(exec, `auto-review failed (${message})`)
        }
        if (isSignalAborted(exec.signal)) return { kind: 'cancel' }
        if (isSignalAborted(timeoutSignal)) return deny(exec, 'auto-review timed out')
        if (outcome.decision !== 'allow') {
          return deny(exec, `auto-review rejected: ${outcome.reason ?? reviewReason}`)
        }
        nextDecision = decision.updatedArguments === undefined
          ? { kind: 'allow' }
          : { kind: 'allow', updatedArguments: decision.updatedArguments }
      } else {
        const approval = ctx.get('approval')
        if (approval === undefined) return deny(exec, `${reviewReason}, and no one can approve it`)
        const outcome = await approval.request({
          agent, toolName: exec.name, callId: exec.callId,
          reason: `Unattended run: ${reviewReason}. Allow this call? It is refused in `
            + `${String(Math.round(timeoutMs / 60_000))} minutes without an answer.`,
          signal: AbortSignal.any([exec.signal, AbortSignal.timeout(timeoutMs)]),
        })
        if (outcome !== 'allowed-once') return deny(exec, `${reviewReason}, and it was not approved (${outcome})`)
        nextDecision = decision.updatedArguments === undefined
          ? { kind: 'allow' }
          : { kind: 'allow', updatedArguments: decision.updatedArguments }
      }
    }
    if (risk.destructive && config.checkpoint !== false) {
      try {
        const ref = await gitCheckpoint(cwd)
        if (ref !== undefined) ctx.logger.info(`risk-guard: checkpoint ${ref} before ${exec.name} (${exec.callId})`)
      } catch (error: unknown) {
        return deny(exec, `a checkpoint could not be taken first (${error instanceof Error ? error.message : String(error)})`)
      }
    }
    return nextDecision
  })
}
