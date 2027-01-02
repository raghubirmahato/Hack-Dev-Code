/** Quit-time inspection of interruptible work and armed scheduled reminders for the Electron shell. */

import type { Context } from '@hackdevcode/cordis'
import type {} from '@hackdevcode/dsh-workspace'
import type {} from '@hackdevcode/dsh-schedule'
import { desktopActiveWork } from './update-tasks.ts'

/** What quitting the Host now would affect. */
export interface DesktopQuitInspection {
  /** Work the shared update-restart check also counts: running agents, queued messages, live jobs. */
  readonly activeTasks: boolean
  /** An active scheduled task exists on this Host; none of them runs while the app is closed. */
  readonly scheduledTasks: boolean
}

/**
 * Register the quit inspector on the owning Host context.
 * @param ctx - Booted Desktop profile context; disposal makes the inspector reject.
 * @returns Inspector reporting active tasks together with scheduled tasks. With the `schedule` service mounted it
 *   counts every active task on the Host, including those that would resume an unloaded session or start a new
 *   one; without it, it falls back to the `schedule` family of `workspace/session-activity` for loaded sessions.
 */
export function installDesktopQuitInspection(ctx: Context): () => Promise<DesktopQuitInspection> {
  let stopped = false
  ctx.effect(() => () => { stopped = true })
  return async () => {
    if (stopped) throw new Error('desktop quit: Host is stopping')
    const agents = ctx.get('agents')
    const jobs = ctx.get('jobs')
    if (agents === undefined || jobs === undefined) throw new Error('desktop quit: task services are unavailable')
    const liveAgents = agents.list()
    const activeTasks = desktopActiveWork(liveAgents, jobs) !== null
    const schedule = ctx.get('schedule')
    if (schedule !== undefined) {
      // Delivery resumes a stored session or creates a new one, so a task outside the loaded sessions also stops.
      const { total } = await schedule.list({ active: true, limit: 1 })
      return { activeTasks, scheduledTasks: total > 0 }
    }
    let scheduledTasks = false
    for (const agent of liveAgents) {
      const activity = await ctx.waterfall('workspace/session-activity', { sessionId: agent.id }, () => Promise.resolve([]))
      if (activity.some(entry => entry.kind === 'schedule')) { scheduledTasks = true; break }
    }
    return { activeTasks, scheduledTasks }
  }
}
