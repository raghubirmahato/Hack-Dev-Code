/**
 * Resume `autoResume: 'on-boot'` goals after the Host restarts. A small stored registry names each Session whose current
 * goal is active and opted in; it follows every committed `goal/change`. Once the Session controller and storage are
 * present, each named Session is loaded, its goal re-armed through the ordinary `resume`, and a recovery note is queued
 * for its next step, so the round driver continues the goal and the model knows the earlier run was cut off.
 * A Session that cannot be opened at that moment is tried again a few times and stays recorded for the next start.
 * @module @hackdevcode/dsh-goal-round-driver/boot-resume
 */

import type { Context } from '@hackdevcode/cordis'
import z from '@hackdevcode/schemastery'
import { createUserMessage } from '@hackdevcode/dsh-llm'
import type { ContextFormed } from '@hackdevcode/dsh-llm'
import type { SessionId } from '@hackdevcode/dsh-session'
import { defineDomain } from '@hackdevcode/dsh-storage-domain'
import { z as zod } from 'zod'
import type {} from '@hackdevcode/dsh-api-session-controller'
import type {} from '@hackdevcode/dsh-goal'
import type {} from '@hackdevcode/dsh-permission-presets'

declare module '@hackdevcode/dsh-llm/types' {
  interface MessageSourceMap {
    /** The note that a goal resumed after the Host restarted. */
    'goal-boot-resume': { kind: 'goal-boot-resume' } & ContextFormed
  }
}

/** Sessions whose current goal resumes on boot, keyed by Session id. */
export const goalBootDomain = defineDomain({
  name: 'goal_boot_resume',
  version: 1,
  layout: 'per-record',
  invalidRecords: 'backup-and-skip',
  tables: { sessions: { valueSchema: zod.object({ goalId: zod.string().min(1) }).strict() } },
})

/** The recovery note the resumed Session reads at its next step. */
export const RECOVERY_NOTE = 'The Host restarted while this goal was running, and it has been resumed automatically. '
  + 'The previous round may have stopped part-way: before continuing, check the state of the work (files, commands, '
  + 'pending changes) against the last steps in this conversation, finish or undo anything left half done, then carry on.'

/** Waits before a Session that could not be opened is tried again, such as one another process still writes. */
const RETRY_WAITS_MS = [5_000, 30_000, 120_000]

/** The shape of a committed goal change this module reads. */
interface GoalChangeData {
  readonly operation?: unknown
  readonly goal?: { readonly id?: unknown; readonly phase?: unknown; readonly autoResume?: unknown }
}

/** The stored registry of Sessions to resume, as this module opened it. */
export type GoalBootRegistry = Promise<{ table(name: 'sessions'): { entries(): IterableIterator<[string, { goalId: string }]> } }>

/**
 * Track opted-in goals and resume them once at boot.
 * @param ctx - the round driver's context.
 * @param unattendedPreset - optional permission preset applied to boot-resumed Sessions (e.g. `unattended-safe`).
 * @returns the opened registry, for reading which Sessions are recorded; undefined without a storage domain.
 */
export function applyBootResume(ctx: Context, unattendedPreset?: string): GoalBootRegistry | undefined {
  const storage = ctx.get('storageDomain')
  if (storage === undefined) {
    ctx.logger.info('goal boot resume: no storage domain, so goals are not resumed after a restart')
    return undefined
  }
  const opened = storage.open(goalBootDomain)
  ctx.effect(() => () => { void opened.then(domain => domain.close()) }, 'goal boot resume storage')
  let writes: Promise<unknown> = Promise.resolve()

  // Follow committed goal changes: an active opted-in goal is recorded, anything else removes its Session.
  ctx.on('session/event', (session, event) => {
    if (event.type !== 'goal/change') return
    const data = event.data as GoalChangeData
    const goal = data.goal
    const keep = data.operation !== 'clear' && goal?.phase === 'active' && goal.autoResume === 'on-boot' && typeof goal.id === 'string'
    writes = writes.then(async () => {
      const table = (await opened).table('sessions')
      if (keep) await table.put(session.id, { goalId: goal.id })
      else if (table.get(session.id) !== undefined) await table.delete(session.id)
    }).catch((error: unknown) => {
      ctx.logger.warn(`goal boot resume: could not record Session ${session.id}: ${String(error)}`)
    })
  })

  // The pass runs once, when the Session controller first appears; Sessions already recorded are the ones cut off.
  let resumed = false
  ctx.inject(['sessionController', 'goals'], (inner) => {
    if (resumed) return
    resumed = true
    const retries = new Set<ReturnType<typeof setTimeout>>()
    const unloading = new AbortController()
    const unloaded = (): boolean => unloading.signal.aborted
    inner.effect(() => () => {
      unloading.abort()
      for (const timer of retries) clearTimeout(timer)
    }, 'goal boot resume retries')
    const tryOne = async (sessionId: string, failures: number): Promise<void> => {
      try {
        const table = (await opened).table('sessions')
        // While it waited, a person may have paused or cleared the goal.
        if (unloaded() || table.get(sessionId) === undefined) return
        const outcome = await resumeOne(inner, sessionId as SessionId, failures > 0, unattendedPreset)
        if (typeof outcome === 'string') {
          if (outcome === 'no goal to resume' || outcome === 'Session unavailable') await table.delete(sessionId)
          ctx.logger.info(`goal boot resume: Session ${sessionId}: ${outcome}`)
          return
        }
        if (unloaded()) return
        const waitMs = RETRY_WAITS_MS[failures]
        ctx.logger.warn(`goal boot resume: Session ${sessionId} could not be opened (${outcome.passing}); `
          + (waitMs === undefined ? 'the next start tries again' : `trying again in ${String(waitMs)}ms`))
        if (waitMs === undefined) return
        const timer = setTimeout(() => {
          retries.delete(timer)
          void tryOne(sessionId, failures + 1)
        }, waitMs)
        timer.unref()
        retries.add(timer)
      } catch (error: unknown) {
        ctx.logger.warn(`goal boot resume: could not resume Session ${sessionId}: ${String(error)}`)
      }
    }
    void (async () => {
      const table = (await opened).table('sessions')
      const sessions = [...table.entries()].map(([sessionId]) => sessionId)
      for (const sessionId of sessions) await tryOne(sessionId, 0)
    })()
  })
  return opened
}

/**
 * Load one Session and re-arm its goal when it is still active and opted in. An error that may pass by itself, such as
 * another process holding the Session, is given back as `passing`.
 */
async function resumeOne(
  ctx: Context,
  sessionId: SessionId,
  retry: boolean,
  unattendedPreset?: string,
): Promise<'resumed' | 'already running' | 'no goal to resume' | 'Session unavailable' | { readonly passing: string }> {
  const result = await ctx.sessionController.resolveAgent(sessionId)
  if ('error' in result) {
    const { code, message } = result.error
    // Generic Session routing calls one that a subagent owns busy; that does not pass.
    return code === 'session/not-found' || code === 'session/agent-busy' ? 'Session unavailable' : { passing: `${code}: ${message}` }
  }
  const agent = result.agent
  const goal = ctx.goals.get(agent)
  if (goal?.phase !== 'active' || goal.autoResume !== 'on-boot' || goal.roundsStarted >= goal.maxGoalRounds) {
    return 'no goal to resume'
  }
  // A person opened the Session and resumed the goal before this retry: it needs neither the preset nor the note.
  if (retry && goal.activation === 'armed') return 'already running'
  if (unattendedPreset !== undefined && unattendedPreset.trim() !== '') {
    ctx.get('permissionPresets')?.set(agent.session, unattendedPreset.trim())
  }
  if (goal.activation === 'disarmed') ctx.goals.resume(agent, { id: goal.id, revision: goal.revision })
  agent.inject(createUserMessage({
    content: [{ type: 'text', text: RECOVERY_NOTE }],
    source: { kind: 'goal-boot-resume', form: 'notice', summary: 'Resumed after a restart' },
  }))
  return 'resumed'
}

/** Boot resume options. */
export interface BootResumeConfig {
  /** Resume `autoResume: 'on-boot'` goals after a Host restart. Defaults to true. */
  bootResume?: boolean
  /** Permission preset applied to boot-resumed Sessions (for example `unattended-safe` in a daemon Host). */
  unattendedPreset?: string
}

/** Schema of {@link BootResumeConfig}. */
export const BootResumeConfig: z<BootResumeConfig> = z.object({
  bootResume: z.boolean().default(true),
  unattendedPreset: z.string(),
})
