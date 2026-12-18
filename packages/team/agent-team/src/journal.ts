/** Serialized Team transactions over the exact live Lead Session log. */

import type { Agent } from '@hackdevcode/dsh-agent'
import type { ProjectionHandle } from '@hackdevcode/dsh-session-projection'
import type { Context } from '@hackdevcode/cordis'
import type { SessionEventInput, SessionId } from '@hackdevcode/dsh-session'
import type { TeamProjectionState, TeamState } from './projection.ts'

import { brandString } from '@hackdevcode/dsh-brand'
import type { TeamId, TeamTaskOwnershipRelease, TeamTaskSnapshot } from './types.ts'
import { TeamError } from './error.ts'

/** Owns per-Lead transaction order and committed Team event publication. */
export class TeamJournal {
  private readonly tails = new Map<SessionId, Promise<undefined>>()

  /**
   * @param ctx - Team service context with the injected Session service.
   * @param teamProjectionHandle - Team state registration owned by the Team service.
   */
  constructor(
    private readonly ctx: Context,
    private readonly teamProjectionHandle: ProjectionHandle<TeamProjectionState>,
  ) {}

  /**
   * Read authoritative Team state for one exact live Lead.
   * @param root - exact live Team Lead.
   * @returns current projected state selected by the Lead Team id.
   * @throws {TeamError} `TEAM_STATE_CORRUPT` when the durable Team projection has failed.
   */
  state(root: Agent): TeamState {
    const projection = this.teamProjectionHandle.stateOf(root.session)
    if (projection.failure !== undefined) throw new TeamError(projection.failure, 'TEAM_STATE_CORRUPT')
    return projection
  }

  /**
   * Serialize one Lead's asynchronous mutation operation.
   * When the queue is idle, `operation` starts synchronously up to its first await so
   * lifecycle-triggered appends commit immediately while later operations wait behind it.
   * @param rootId - Lead Session identity selecting the transaction queue.
   * @param operation - complete read-check-append operation.
   * @returns the operation result.
   */
  async transact<T>(rootId: SessionId, operation: () => Promise<T>): Promise<T> {
    const prior = this.tails.get(rootId)
    const gate = Promise.withResolvers<undefined>()
    this.tails.set(rootId, gate.promise)
    try {
      if (prior !== undefined) await prior
      return await operation()
    } finally {
      if (this.tails.get(rootId) === gate.promise) this.tails.delete(rootId)
      gate.resolve(undefined)
    }
  }

  /**
   * Append and flush one task revision.
   * @param root - live tree root whose Session stores the task.
   * @param task - complete committed task revision.
   * @throws TEAM_TASK_PERSISTENCE_UNCONFIRMED after append when flush fails or has no listener; read the task before retrying.
   */
  async appendAndFlush(root: Agent, task: TeamTaskSnapshot): Promise<void> {
    root.session.append('team/task', { version: 2, teamId: brandString<TeamId>(root.id), task })
    try {
      const participated = await this.ctx.sessions.flush(root.session)
      if (!participated) {
        throw /* plain-error: Caught immediately below and wrapped as TeamError cause. */ new Error(
          'No session durability listener participated',
        )
      }
    } catch (error: unknown) {
      throw new TeamError(
        `task "${task.id}" revision ${task.revision} is visible, but persistence was not confirmed; read the task before retrying`,
        'TEAM_TASK_PERSISTENCE_UNCONFIRMED',
        { cause: error },
      )
    }
  }

  /**
   * Append and flush automatic ownership-release revisions atomically for one ended member.
   * @param root - live tree root whose Session stores the task board.
   * @param tasks - complete unowned pending task revisions produced by the release.
   * @param release - released member identity and lifecycle reason.
   * @throws TEAM_TASK_PERSISTENCE_UNCONFIRMED after append when flush fails or has no listener; read the board before retrying.
   */
  async appendReleaseAndFlush(
    root: Agent,
    tasks: readonly TeamTaskSnapshot[],
    release: TeamTaskOwnershipRelease,
  ): Promise<void> {
    if (tasks.length === 0) return
    const teamId = brandString<TeamId>(root.id)
    const inputs: readonly SessionEventInput[] = tasks.map(
      task => ['team/task', { version: 2, teamId, task, release }] as const,
    )
    root.session.append(inputs)
    try {
      const participated = await this.ctx.sessions.flush(root.session)
      if (!participated) {
        throw /* plain-error: Caught immediately below and wrapped as TeamError cause. */ new Error(
          'No session durability listener participated',
        )
      }
    } catch (error: unknown) {
      const summary = tasks.map(task => `"${task.id}" revision ${task.revision}`).join(', ')
      throw new TeamError(
        `ownership release (${release.reason}) for ${summary} is visible, but persistence was not confirmed; read the board before retrying`,
        'TEAM_TASK_PERSISTENCE_UNCONFIRMED',
        { cause: error },
      )
    }
  }
}
