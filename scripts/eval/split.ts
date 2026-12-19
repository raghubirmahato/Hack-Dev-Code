/**
 * Held-out eval split: a fixed share of tasks the improver never sees, so a change that only fits the tasks it was
 * tuned on cannot be promoted. Membership is a hash of the task id, so it never moves between runs.
 */

import { createHash } from 'node:crypto'
import type { EvalTask } from './types.ts'

/** Share of tasks held out, out of 256. 77/256 is about 30%. */
const HELD_OUT_OF_256 = 77

/**
 * Whether a task is held out from the improver.
 * @param id - the task id.
 * @returns true for held-out tasks.
 */
export function isHeldOut(id: string): boolean {
  return (createHash('sha256').update(`hackdev-eval-split\0${id}`).digest()[0] ?? 0) < HELD_OUT_OF_256
}

/**
 * Split tasks into the ones the improver may see and the held-out ones.
 * @param tasks - the task set.
 * @returns both halves, each in the set's order.
 */
export function splitTasks(tasks: readonly EvalTask[]): { readonly visible: EvalTask[]; readonly heldOut: EvalTask[] } {
  return {
    visible: tasks.filter(task => !isHeldOut(task.id)),
    heldOut: tasks.filter(task => isHeldOut(task.id)),
  }
}
