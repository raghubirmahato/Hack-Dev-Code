/** Shared task boards owned by subagent tree roots. */

import { Context, FiberState, Service, type Volatile } from '@hackdevcode/cordis'
import type { Fiber } from '@hackdevcode/cordis'
import z from '@hackdevcode/schemastery'
import { Remote, TypertRemoteService } from '@hackdevcode/dsh-typert-protocol'
import type { ProjectionHandle } from '@hackdevcode/dsh-session-projection'
import type { Agent } from '@hackdevcode/dsh-agent'
import type { SessionId } from '@hackdevcode/dsh-session'
import type {} from '@hackdevcode/dsh-session-persistence'
import type { SubagentStopReason } from '@hackdevcode/dsh-subagent'
import { TeamError } from './error.ts'
import { TeamJournal } from './journal.ts'
import { teamProjectionDefinition, type TeamProjectionState } from './projection.ts'
import { TeamTaskBoard } from './task-board.ts'
import type {
  Config,
  CreateTeamTaskRequest,
  TeamTaskId,
  TeamTaskReleaseReason,
  TeamTaskView,
  UpdateTeamTaskRequest,
} from './types.ts'

export type * from './types.ts'
export { TeamId, TeamMessageId, TeamTaskId } from './types.ts'
export { TeamError } from './error.ts'

declare module '@hackdevcode/cordis' {
  interface Context {
    agentTeams: TeamService
  }
}

/** Plain options for direct construction or live settings supplied by Cordis. */
export type TeamServiceConfig = Config | ReturnType<typeof TeamService.Config>

const DEFAULT_MAX_TASKS = 256

/** Configuration keys removed when Team reused subagent creation and messaging. */
const REMOVED_CONFIG_KEYS = ['maxMembers', 'maxMessageBytes', 'disposalTimeoutMs'] as const

/** Valid durable ownership-release reasons accepted by the service. */
const RELEASE_REASONS: ReadonlySet<string> = new Set<TeamTaskReleaseReason>([
  'member-ended',
  'member-failed',
  'member-released',
])

/** Map a subagent activation's terminal stop reason onto the durable task-release vocabulary. */
function releaseReasonForSubagentStop(stopReason: SubagentStopReason): TeamTaskReleaseReason {
  if (stopReason === 'error') return 'member-failed'
  if (stopReason === 'aborted') return 'member-released'
  return 'member-ended'
}

/** Validate one positive safe-integer deployment limit. */
function positiveLimit(name: string, value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new TeamError(`${name} must be a positive safe integer`, 'TEAM_INVALID_CONFIG')
  }
  return value
}

/** Agent Teams service backed by the exact live Lead Session log. */
export class TeamService extends TypertRemoteService {
  static inject = ['agents', 'sessions', 'sessionPersistence', 'sessionProjections', 'subagents']

  static Config = z.object({
    maxTasks: z.number().step(1).min(1).default(DEFAULT_MAX_TASKS),
    defaultEnabled: z.boolean().default(false).volatile(),
  })

  private projection!: ProjectionHandle<TeamProjectionState>
  private readonly maxTasks: number
  private readonly defaultEnabled: Volatile<boolean>
  private journal!: TeamJournal
  private tasks!: TeamTaskBoard
  private readonly memberRoots = new Map<SessionId, Agent>()
  private readonly activeSubagents = new Set<SessionId>()
  private readonly pendingReleases = new Set<Promise<void>>()
  private disposing = false

  constructor(ctx: Context, config: TeamServiceConfig = {}) {
    super(ctx, 'agentTeams')
    for (const key of REMOVED_CONFIG_KEYS) {
      if (Object.hasOwn(config, key)) {
        throw new TeamError(
          `agent-team: ${key} is no longer supported; teammates are subagents, so subagent limits and inbox delivery apply`,
          'TEAM_INVALID_CONFIG',
        )
      }
    }
    this.maxTasks = positiveLimit('maxTasks', config.maxTasks ?? DEFAULT_MAX_TASKS)
    const { defaultEnabled = false } = config
    this.defaultEnabled = typeof defaultEnabled === 'boolean' ? TeamService.Config({ defaultEnabled }).defaultEnabled : defaultEnabled
  }

  protected async [Service.init](): Promise<void> {
    const ctx = this.ctx
    this.projection = await ctx.sessionProjections.register(teamProjectionDefinition)
    this.journal = new TeamJournal(ctx, this.projection)
    this.tasks = new TeamTaskBoard(ctx, this.journal, this.maxTasks)
    ctx.on('internal/status', (fiber) => {
      if (fiber.state === FiberState.UNLOADING && this.hasLifecycleAncestor(fiber)) {
        this.disposing = true
      }
    })
    ctx.effect(() => () => {
      this.disposing = true
      return this.drainPendingReleases()
    }, 'agentTeams.autoRelease')
    ctx.on('agent/created', ({ agent }) => {
      const root = this.resolveLiveRoot(agent)
      if (root !== undefined && root !== agent) this.memberRoots.set(agent.id, root)
      return undefined
    })
    ctx.on('subagent/start', (info) => {
      this.activeSubagents.add(info.id)
      const subject = ctx.agents.get(info.id) ?? ctx.agents.get(info.parentSessionId)
      const root = subject === undefined ? undefined : this.resolveLiveRoot(subject)
      if (root !== undefined && root.id !== info.id) this.memberRoots.set(info.id, root)
    })
    ctx.on('agent/error', ({ agent }) => {
      const root = this.resolveLiveRoot(agent)
      if (root === agent) return
      if (root !== undefined) this.memberRoots.set(agent.id, root)
      this.scheduleRelease(agent.id, 'member-failed')
    })
    ctx.on('subagent/end', (info) => {
      this.activeSubagents.delete(info.id)
      this.scheduleRelease(info.id, releaseReasonForSubagentStop(info.stopReason))
      this.memberRoots.delete(info.id)
    })
    ctx.on('agent/disposed', ({ agent }) => {
      this.forgetRoot(agent)
      if (this.activeSubagents.has(agent.id)) return
      this.scheduleRelease(agent.id, 'member-ended')
      this.memberRoots.delete(agent.id)
    })
    ctx.on('session/disposed', (session) => {
      if (this.activeSubagents.has(session.id)) return
      this.scheduleRelease(session.id, 'member-ended')
      this.memberRoots.delete(session.id)
    })
    ctx.on('agent/created', async ({ agent, source, signal }) => {
      // Child activation ownership is registered after agent/created settles.
      if (source !== 'startup' || agent.session.header.origin === 'subagent') return
      if (!this.defaultEnabled.get() || this.projection.stateOf(agent.session).enabled !== undefined) return
      await this.setEnabled(agent, true, signal)
    })
  }

  /**
   * Read the Team selection shared by the caller's subagent tree.
   * @param caller - exact live root or descendant.
   * @returns whether Team tools and guidance are enabled.
   */
  isEnabled(caller: Agent): boolean {
    const root = this.ctx.subagents.rootOf(caller)
    return this.projection.stateOf(root.session).enabled === true
  }

  /**
   * Save a root Session's Team selection without stopping children or deleting tasks.
   * The selection takes effect before awaiting persistence. The Team tool provider updates the
   * tree's tools from the logged selection; prompt providers read the selection when evaluated. Task mutations
   * check the current mode when their queued operation starts; admitted operations finish.
   * @param agent - exact live root whose tree receives the selection.
   * @param enabled - selected Team mode.
   * @param signal - cancellation checked before changing the selection.
   * @returns fulfillment after the selection flushes.
   * @throws when called by a descendant or persistence fails. An appended selection remains active;
   * retrying the same selection flushes without a duplicate event.
   */
  @Remote
  async setEnabled(agent: Agent, enabled: boolean, signal?: AbortSignal): Promise<void> {
    const root = this.ctx.subagents.rootOf(agent)
    if (root !== agent) throw new TeamError('change Team mode from the root Session', 'TEAM_LEAD_REQUIRED')
    signal?.throwIfAborted()
    if (this.isEnabled(root) !== enabled) root.session.append('team/mode', { enabled })
    await this.ctx.sessions.flush(root.session)
  }

  /**
   * Create one unowned pending task in the Team Lead log.
   * @param caller - exact live Team member creating the task.
   * @param request - task text, blockers, and advisory write scopes.
   * @param signal - cancellation before the task event is appended; omitted means no cancellation.
   * @returns the revision-one task view.
   * @throws TEAM_TASK_PERSISTENCE_UNCONFIRMED when the task is visible but durability is unknown; read it before retrying.
   */
  async createTask(caller: Agent, request: CreateTeamTaskRequest, signal?: AbortSignal): Promise<TeamTaskView> {
    return await this.tasks.create(caller, this.ctx.subagents.rootOf(caller), request, signal)
  }

  /**
   * Return one task, including a deleted tombstone.
   * @param caller - exact live Team member reading the task.
   * @param id - Team-local task identity.
   * @returns the latest task value and derived readiness diagnostics.
   */
  getTask(caller: Agent, id: TeamTaskId): TeamTaskView {
    return this.tasks.get(this.ctx.subagents.rootOf(caller), id)
  }

  /**
   * List current non-deleted tasks in numeric creation order.
   * @param caller - exact live Team member reading the board.
   * @returns detached current task views.
   */
  listTasks(caller: Agent): TeamTaskView[] {
    return this.tasks.list(this.ctx.subagents.rootOf(caller))
  }

  /**
   * Compare-and-set one authorized task transition.
   * @param caller - exact live Team member authorizing the mutation.
   * @param request - task identity, expected revision, action, and action fields.
   * @param signal - cancellation before the task event is appended; omitted means no cancellation.
   * @returns the committed next task revision.
   * @throws TEAM_TASK_PERSISTENCE_UNCONFIRMED when the task is visible but durability is unknown; read it before retrying.
   */
  async updateTask(caller: Agent, request: UpdateTeamTaskRequest, signal?: AbortSignal): Promise<TeamTaskView> {
    const root = this.ctx.subagents.rootOf(caller)
    const updated = await this.tasks.update(caller, root, request, signal)
    if (updated.ownerId !== undefined && updated.ownerId !== root.id) {
      this.memberRoots.set(updated.ownerId, root)
    }
    return updated
  }

  /**
   * Release every non-completed, non-deleted task owned by one Team member back to an unowned pending state.
   * Completed tasks keep their owner; returns an empty array without writing when no releasable tasks match.
   * @param caller - exact live Team Lead authorizing the release.
   * @param memberId - Session identity of the member whose uncompleted tasks are released.
   * @param reason - durable release reason recorded in the Lead journal; defaults to `member-released`.
   * @param signal - cancellation before the release events are appended; omitted means no cancellation.
   * @returns released task views in board order.
   * @throws TEAM_LEAD_REQUIRED when called by a descendant rather than the root Lead.
   * @throws TEAM_INVALID_ARGUMENT when `memberId` names the Team Lead or `reason` is unsupported.
   * @throws TEAM_TASK_PERSISTENCE_UNCONFIRMED when the release is visible but durability is unknown; read the board before retrying.
   */
  async releaseMemberTasks(
    caller: Agent,
    memberId: SessionId,
    reason: TeamTaskReleaseReason = 'member-released',
    signal?: AbortSignal,
  ): Promise<TeamTaskView[]> {
    const root = this.ctx.subagents.rootOf(caller)
    if (root !== caller) throw new TeamError('only the Team Lead can release member task ownership', 'TEAM_LEAD_REQUIRED')
    if (memberId === root.id) {
      throw new TeamError('cannot release Team Lead ownership as an ended member', 'TEAM_INVALID_ARGUMENT')
    }
    if (!RELEASE_REASONS.has(reason)) {
      throw new TeamError(`unsupported ownership release reason ${reason}`, 'TEAM_INVALID_ARGUMENT')
    }
    return await this.tasks.releaseOwnedBy(root, memberId, reason, { requireEnabled: true, signal })
  }

  /** Schedule durable ownership release across every live Team root holding tasks for `memberId`. */
  private scheduleRelease(memberId: SessionId, reason: TeamTaskReleaseReason): void {
    if (this.disposing || this.ctx.fiber.state !== FiberState.ACTIVE) return
    const roots = this.resolveMemberRoots(memberId)
    for (const root of roots) {
      const work = this.tasks.releaseOwnedBy(root, memberId, reason).then(
        () => undefined,
        (error: unknown) => {
          const detail = error instanceof Error ? error.message : String(error)
          this.ctx.logger.warn(
            `agent-team: automatic ownership release (${reason}) for member "${memberId}" on root "${root.id}" failed: ${detail}`,
          )
        },
      )
      this.pendingReleases.add(work)
      void work.finally(() => { this.pendingReleases.delete(work) })
    }
  }

  /** Await already-started automatic releases during service teardown so pending flushes complete. */
  private async drainPendingReleases(): Promise<void> {
    while (this.pendingReleases.size > 0) {
      await Promise.allSettled([...this.pendingReleases])
    }
  }

  /** Locate every live Team root that may still hold uncompleted tasks owned by `memberId`. */
  private resolveMemberRoots(memberId: SessionId): Agent[] {
    const roots: Agent[] = []
    const seen = new Set<SessionId>()
    const addIfLiveRoot = (candidate: Agent | undefined): void => {
      if (candidate === undefined || candidate.id === memberId || seen.has(candidate.id)) return
      if (this.ctx.agents.get(candidate.id) !== candidate) return
      if (this.ctx.sessions.get(candidate.id) !== candidate.session) return
      if (candidate.ctx.fiber.state !== FiberState.ACTIVE) return
      if (this.resolveLiveRoot(candidate) !== candidate) return
      seen.add(candidate.id)
      roots.push(candidate)
    }
    addIfLiveRoot(this.memberRoots.get(memberId))
    for (const agent of this.ctx.agents.list()) {
      if (agent.id === memberId || seen.has(agent.id)) continue
      const state = this.projection.stateOf(agent.session)
      if (state.failure !== undefined || state.enabled !== true) continue
      if (state.tasks.some(task => task.ownerId === memberId && task.status !== 'completed' && task.status !== 'deleted')) {
        addIfLiveRoot(agent)
      }
    }
    return roots
  }

  /** Resolve one live Agent's subagent tree root, or undefined when unbound or no longer live. */
  private resolveLiveRoot(agent: Agent): Agent | undefined {
    try {
      return this.ctx.subagents.rootOf(agent)
    } catch (_error: unknown) {
      // Unbound or newly created subagents register activation ownership outside this boundary.
      return undefined
    }
  }

  /** Drop cached member bindings pointing at a disposed root Agent. */
  private forgetRoot(root: Agent): void {
    for (const [memberId, candidate] of this.memberRoots) {
      if (candidate === root) this.memberRoots.delete(memberId)
    }
  }

  /** Whether one unloading fiber owns this service's lifecycle. */
  private hasLifecycleAncestor(candidate: Fiber): boolean {
    let fiber = this.ctx.fiber
    while (true) {
      if (fiber === candidate) return true
      const parent = fiber.parent.fiber
      if (parent === fiber) return false
      fiber = parent
    }
  }
}

export default TeamService
