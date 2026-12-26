/** Session commands whose activation policy is explicit at each Remote method. */

import type { ProjectionHandle } from '@hackdevcode/dsh-session-projection'
import { continuationProjectionDefinition, type ContinuationState } from './continuation.ts'

import { modelAvailable, ensureUsableDefault } from './catalog.ts'
import { randomUUID } from 'node:crypto'
import type { Context } from '@hackdevcode/cordis'
import { brandString } from '@hackdevcode/dsh-brand'
import type { Agent, ModelSelection as AgentModelSelection } from '@hackdevcode/dsh-agent'
import { AttachmentError } from '@hackdevcode/dsh-attachment'
import type {
  AttachmentAdmissionPart,
} from '@hackdevcode/dsh-attachment'
import type { FileUploadReceiptId, StagedAttachment } from '@hackdevcode/dsh-client-file-upload/types'
import type {} from '@hackdevcode/dsh-client-file-upload'
import {
  type ReasoningEffortId, createUserMessage, freezeMessage,
} from '@hackdevcode/dsh-llm'
import type { MessageId, MessageSource } from '@hackdevcode/dsh-llm'
import { SessionLogOffset, SessionSeq } from '@hackdevcode/dsh-session'
import type { Session, SessionEvent, SessionHeader, SessionId, UserMessage } from '@hackdevcode/dsh-session'
import type { SessionForkMeta } from '@hackdevcode/dsh-session-data'
import { SessionQueryError, type SessionObservation } from '@hackdevcode/dsh-session-query'
import { SessionAlreadyOwnedError, SessionDeleteUnsupportedError, SessionPersistenceNotFoundError } from '@hackdevcode/dsh-session-persistence'
import { SessionTitleInvalidError } from '@hackdevcode/dsh-session-title'
import { assertNever } from '@hackdevcode/dsh-util-values'
import { RemoteError, remoteErrorOf } from '@hackdevcode/dsh-typert-protocol'
import type { Workspace } from '@hackdevcode/dsh-workspace'
import {
  ApiSessionAgentController,
  ApiSessionCwdConflict,
  ApiSessionPresetConflict,
  ApiSessionSubagentOwnership,
  apiSessionSubagentOwnershipError,
  hasApiSessionSubagentOwner,
  type ApiSessionCreated,
} from './agent.ts'
import { forkUnavailableMessage, resolveForkBoundary, type ForkCut } from './fork-cut.ts'
import type {
  SessionAttachmentRequest,
  SessionAttachmentValue,
  SessionCancelRequest,
  SessionCancelValue,
  SessionCreateRequest,
  SessionCreateValue,
  SessionDeleteRequest,
  SessionDeleteValue,
  SessionForkRequest,
  SessionForkValue,
  SessionPromptRequest,
  SessionPromptValue,
  SessionRenameRequest,
  SessionRenameValue,
  SessionSelectModelRequest,
  SessionSelectModelValue,
  SessionUpdateQueueRequest,
  SessionUpdateQueueValue,
  SessionRequestId,
} from './types.ts'

type PromptContentCandidate =
  | SessionPromptRequest['content'][number]
  | Extract<SessionUpdateQueueRequest['action'], { readonly kind: 'edit' }>['content'][number]

/**
 * Whether prompt content carries non-whitespace text or an attachment.
 * @param content - submitted or edited prompt parts.
 * @returns whether any part supplies ordinary prompt content.
 */
export function hasPromptContent(content: readonly PromptContentCandidate[]): boolean {
  return content.some(part => part.type !== 'text' || part.text.trim().length > 0)
}

/** Work one fork caller runs on the unpublished child Agent during its setup. */
export type ForkSetupHook = (agentCtx: Context, agent: Agent) => void | Promise<void>

/** What one fork caller chooses for the source it inspected. */
export interface ForkPlan {
  /** The cut, resolved over the source's stored events. */
  readonly cut: ForkCut
  /** Child header fields that classify the child and name its source; omitted for an ordinary fork. */
  readonly meta?: Pick<SessionForkMeta, 'origin' | 'parentSession'>
  /** Runs first in the child's setup, before model selection is installed and the Agent preset mounts. */
  readonly beforePresetMount?: ForkSetupHook
  /** Runs last in the child's setup, after the Agent preset mounts. */
  readonly afterPresetMount?: ForkSetupHook
}

/** The part of the workspace-changes service an undo uses; the service is optional on a Host. */
interface WorkspaceRewinder {
  restore(
    sessionId: SessionId, cwd: string, afterTurn: number, signal: AbortSignal,
  ): Promise<{ restored: readonly string[]; removed: readonly string[] }>
  /** Give a new Session the file checkpoints of another one's turns, so an undo there can go back further. */
  inherit?(fromSessionId: SessionId, toSessionId: SessionId, cwd: string, throughTurn: number): Promise<void>
}

/** Whether an optional service restores the files of earlier turns. */
function isWorkspaceRewinder(value: unknown): value is WorkspaceRewinder {
  return typeof value === 'object' && value !== null && 'restore' in value && typeof value.restore === 'function'
}

/** The part of the schedule service an undo uses; the service is optional on a Host, and its package depends on this one. */
interface ReminderMover {
  retargetSession(
    from: SessionId, to: SessionId, undone: readonly { readonly startedAt: number; readonly endedAt?: number }[],
  ): Promise<number>
}

/** Whether an optional service moves the scheduled tasks of one Session to another. */
function isReminderMover(value: unknown): value is ReminderMover {
  return typeof value === 'object' && value !== null && 'retargetSession' in value && typeof value.retargetSession === 'function'
}

/**
 * When the undone turns ran. The time between them is left out: reminders delivered after the prompt open turns of
 * their own, days apart, and a task the person adds between those is not part of what is undone.
 * @param events - the source's stored events, indexed by seq.
 * @param first - seq of the first undone event, which opens or joins a turn.
 * @param running - whether the source still works, so its open turn has no end yet.
 * @returns the periods in order, in epoch milliseconds.
 */
function undonePeriods(events: readonly SessionEvent[], first: number, running: boolean): { startedAt: number; endedAt?: number }[] {
  const periods: { startedAt: number; endedAt?: number }[] = []
  let startedAt = events[first]?.time
  for (const event of events.slice(first)) {
    if (event.type === 'turn/start') startedAt ??= event.time
    if (event.type !== 'turn/end' || startedAt === undefined) continue
    periods.push({ startedAt, endedAt: event.time })
    startedAt = undefined
  }
  const last = events.at(-1)
  if (startedAt !== undefined && last !== undefined) periods.push({ startedAt, ...running ? {} : { endedAt: last.time } })
  return periods
}

/** A Workspace changes service that forgets a deleted Session's file checkpoints. */
interface CheckpointForgetter {
  forget(sessionId: SessionId): Promise<number>
}

/** Whether an optional service forgets a deleted Session's file checkpoints. */
function forgetsCheckpoints(value: unknown): value is CheckpointForgetter {
  return typeof value === 'object' && value !== null && 'forget' in value && typeof value.forget === 'function'
}

/**
 * The Sessions one deletion removes: the requested Session and every subagent Session below it, deepest first, so no
 * child outlives the parent whose catalog names it.
 * @param root - the Session the person deletes.
 * @param headers - every stored Session header.
 * @returns Session identities in deletion order, `root` last.
 */
export function deletionOrder(root: SessionId, headers: readonly SessionHeader[]): SessionId[] {
  const children = new Map<SessionId, SessionId[]>()
  for (const header of headers) {
    if (header.origin !== 'subagent' || header.parentSession === undefined) continue
    children.set(header.parentSession, [...children.get(header.parentSession) ?? [], header.id])
  }
  const order: SessionId[] = []
  const seen = new Set<SessionId>()
  const visit = (id: SessionId): void => {
    if (seen.has(id)) return
    seen.add(id)
    for (const child of children.get(id) ?? []) visit(child)
    order.push(id)
  }
  visit(root)
  return order
}

/** The Remote failure for a Session the store would not delete. */
function deletionError(sessionId: SessionId, error: unknown): RemoteError {
  if (error instanceof SessionDeleteUnsupportedError) {
    return new RemoteError('session/delete-unsupported', error.message, { sessionId })
  }
  if (error instanceof SessionAlreadyOwnedError) {
    return new RemoteError('session/writer-held', `Session "${sessionId}" is open for writing elsewhere; close it and try again`, { sessionId })
  }
  return new RemoteError('gateway/internal', `failed to delete session "${sessionId}": ${String(error)}`, {})
}

/** Milliseconds putting files back may take before the undo is abandoned. */
const REWIND_TIMEOUT_MS = 120_000

/**
 * Cancel the input still queued at the end of a fork seed. The undone prompt was queued before its turn started, so
 * the kept history ends with it (and any later queued prompt) pending; without this it would wait to run again.
 * @param seed - the fork seed, extended in place.
 * @returns the same seed.
 */
export function cancelPendingInput(seed: SessionEvent[]): SessionEvent[] {
  const pending = { 'next-turn': 0, 'next-step': 0 }
  for (const event of seed) {
    if (event.type === 'agent/inbox/spliced') pending[event.data.target] += event.data.inserted.length - (event.data.removedCount ?? 0)
  }
  const last = seed.at(-1)
  if (last === undefined) return seed
  let seq: number = last.seq
  for (const target of ['next-turn', 'next-step'] as const) {
    if (pending[target] <= 0) continue
    seq += 1
    seed.push({
      type: 'agent/inbox/spliced', seq: SessionSeq(seq), time: last.time,
      data: { target, start: 0, removedCount: pending[target], inserted: [], outcome: 'canceled' },
    })
  }
  return seed
}

/** Where an undo cuts a Session: the last kept event, the last turn whose file changes stay, and the undone text. */
export interface UndoCut {
  /** Last kept event seq; -1 when nothing comes before the prompt. */
  readonly boundary: number
  readonly afterTurn: number
  readonly prompt: string
}

/**
 * Find where undoing the person's newest prompt cuts the Session. A prompt that opened a turn is cut together with the
 * turn's opening events and the files go back to before that turn; a prompt sent into a running turn is cut on its
 * own and that turn's file changes stay, since files are checkpointed per turn.
 * @param events - the Session's events, indexed by seq.
 * @returns the cut, or undefined when the person has sent no prompt.
 */
export function undoCut(events: readonly SessionEvent[]): UndoCut | undefined {
  const index = events.findLastIndex(event =>
    event.type === 'user/message' && event.surfaceOp === 'append' && event.data.source.kind === 'user')
  const prompt = events[index]
  if (prompt?.type !== 'user/message') return undefined
  let opened: number | undefined
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const event = events[cursor]
    if (event === undefined || event.type === 'turn/end' || event.type === 'assistant/message' || event.type.startsWith('tool/')) break
    if (event.type === 'turn/start') {
      opened = cursor
      break
    }
  }
  const start = opened === undefined ? undefined : events[opened]
  const text = prompt.data.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n')
  return {
    boundary: (opened ?? index) - 1,
    afterTurn: start?.type === 'turn/start' ? start.data.turn - 1 : turnAt(events, index),
    prompt: text,
  }
}

/**
 * The turn an event belongs to, counting a point between turns as the turn that ended before it.
 * @param events - the Session's events.
 * @param seq - the point.
 * @returns the turn number, or 0 before the first turn.
 */
function turnAt(events: readonly SessionEvent[], seq: number): number {
  for (let index = Math.min(seq, events.length - 1); index >= 0; index -= 1) {
    const event = events[index]
    if (event?.type === 'turn/end' || event?.type === 'turn/start') return event.data.turn
  }
  return 0
}

/**
 * Inspect the observed source and choose its fork. A refusal is thrown as the
 * `RemoteError` the caller reports; nothing is stored before the plan returns.
 */
export type ForkPlanner = (source: SessionObservation) => ForkPlan | Promise<ForkPlan>

/** Implements Session business commands delegated by the Session Controller Remote service. */
export class SessionCommandController {
  /** First-insertion facts cached per exact Session; the log remains the recovery source. */
  private readonly promptReceipts = new WeakMap<Session, {
    offset: SessionLogOffset
    messages: Set<MessageId>
    requests: Set<SessionRequestId>
  }>()

  private continuation!: ProjectionHandle<ContinuationState>

  /** Register complete-history empty-prompt eligibility. @returns when command admission is ready. */
  async initialize(): Promise<void> {
    this.continuation = await this.ctx.sessionProjections.register(continuationProjectionDefinition)
  }

  /**
   * @param ctx - Host context carrying Agent, model, attachment, title, and Workspace services.
   * @param agents - sole owner of create, resume, and Agent composition.
   * @param defaultCwd - project directory used when create names neither a Workspace nor a cwd.
   */
  constructor(
    private readonly ctx: Context,
    private readonly agents: ApiSessionAgentController,
    private readonly defaultCwd: string,
  ) {}

  /**
   * Start new Sessions on a model that works: when no default was chosen yet, or its provider is not registered,
   * save the first available model. A default that is set is never re-listed here, and a slow provider cannot hold
   * Session creation for more than ten seconds; a failed check keeps the current default.
   */
  private async settleDefaultModel(): Promise<void> {
    const llm = this.ctx.get('llm')
    const defaults = this.ctx.get('agentDefaultModel')
    if (llm === undefined || defaults === undefined) return
    const { provider } = defaults.currentSelection()
    if (provider !== '' && llm.listProviders().some(entry => entry.id === provider)) return
    await Promise.race([
      ensureUsableDefault(this.ctx).catch(() => undefined),
      new Promise<void>((resolve) => { setTimeout(resolve, 10_000).unref() }),
    ])
  }

  /**
   * Create one ordinary Session for a new conversation, reusing the named
   * blank Session while it is an unarchived member of the requested Workspace.
   * @param request - optional blank Session to reuse, location, and Agent preset.
   * @returns the created or reused Session identity and its preset when configured.
   */
  async create(request: SessionCreateRequest): Promise<SessionCreateValue> {
    await this.settleDefaultModel()
    if (request.workspaceId !== undefined && request.cwd !== undefined) {
      throw new RemoteError('gateway/bad-request', 'session.create accepts workspaceId or cwd, not both', {})
    }
    let workspace: Workspace | undefined
    if (request.workspaceId !== undefined) {
      workspace = this.ctx.workspaceRegistry.get(request.workspaceId)
      if (workspace === undefined) {
        throw new RemoteError('workspace/not-found', `workspace "${request.workspaceId}" not found`, {
          workspaceId: request.workspaceId,
        })
      }
    }
    const cwd = workspace?.path ?? request.cwd ?? this.defaultCwd
    let created: ApiSessionCreated
    try {
      created = await this.agents.createSession({
        ...(request.sessionId === undefined ? {} : { sessionId: request.sessionId }),
        cwd,
        ...(request.agentPreset === undefined ? {} : { agentPreset: request.agentPreset }),
        reusable: sessionId => !this.ctx.workspaceRegistry.archivedSessionIds.includes(sessionId)
          && (workspace === undefined || workspace.sessionIds.includes(sessionId)),
      })
    } catch (error) {
      this.rejectCreation(error)
    }
    const sessionId = created.agent.id
    if (workspace !== undefined) {
      try {
        await workspace.attachSession(sessionId)
      } catch (error) {
        throw new RemoteError(
          'session/workspace-attach-failed',
          `session "${sessionId}" was created but could not attach to workspace "${workspace.id}": ${String(error)}`,
          { sessionId, workspaceId: workspace.id },
        )
      }
    }
    return { sessionId, ...(created.agentPreset === undefined ? {} : { agentPreset: created.agentPreset }) }
  }

  /**
   * Validate and record one Session model selection; save the default in the background.
   * @param request - Session identity and requested model selection.
   * @returns the normalized selection recorded for the Session, without waiting for default persistence.
   */
  async selectModel(request: SessionSelectModelRequest): Promise<SessionSelectModelValue> {
    const agent = await this.resolveAgent(request.sessionId)
    return this.agents.serializeImageAdmission(agent, async () => {
      try {
        await this.requireModel(request)
        const selected: AgentModelSelection = {
          provider: request.provider,
          model: request.model,
          ...(request.reasoningEffort === undefined
            ? {}
            : { reasoningEffort: brandString<ReasoningEffortId>(request.reasoningEffort) }),
        }
        await this.ctx.llm.resolveCallConfig(selected)
        agent.model.select(selected)
        void this.ctx.agentDefaultModel.saveSelection(selected).catch((error: unknown) => {
          this.ctx.logger.warn(
            `session-controller: model selection changed for the Session but the default was not saved: ${String(error)}`,
          )
        })
        return { selected: { ...selected } }
      } catch (error) {
        if (remoteErrorOf(error) !== undefined) throw error
        throw new RemoteError(
          'session/model-unavailable',
          error instanceof Error ? error.message : String(error),
          { provider: request.provider, model: request.model },
        )
      }
    })
  }

  /**
   * Normalize and append a user-owned Session title.
   * @param request - Session identity and proposed title.
   * @returns the accepted title and durable event sequence.
   */
  async rename(request: SessionRenameRequest): Promise<SessionRenameValue> {
    const agent = await this.resolveAgent(request.sessionId)
    const titles = this.ctx.get('sessionTitle')
    if (titles === undefined) {
      throw new RemoteError('gateway/internal', 'renaming is unavailable: this deployment mounts no session-title service', {})
    }
    try {
      const accepted = titles.rename(agent.session, request.title)
      return { title: accepted.title, seq: accepted.eventSeq }
    } catch (error) {
      if (error instanceof SessionTitleInvalidError) {
        throw new RemoteError('session/title-invalid', error.message, { sessionId: request.sessionId })
      }
      throw new RemoteError(
        'gateway/internal',
        `failed to rename session "${request.sessionId}": ${String(error)}`,
        {},
      )
    }
  }

  /**
   * Delete one Session permanently, together with the subagent Sessions it started (and theirs). Each Agent is closed
   * first and the deletion is refused while one still has work. Then each log is removed from the Session store, its
   * file checkpoints are forgotten, and each removal is announced, subagent descendants first.
   * @param request - the Session to delete.
   * @returns the deleted Session identities, the requested Session last.
   * @throws {RemoteError} `session/not-found`, `session/agent-busy`, `session/writer-held` or `session/delete-unsupported`.
   */
  async delete(request: SessionDeleteRequest): Promise<SessionDeleteValue> {
    const persistence = this.ctx.get('sessionPersistence')
    if (persistence === undefined) {
      throw new RemoteError('gateway/internal', 'deleting is unavailable: this deployment mounts no Session store', {})
    }
    const stored = await persistence.list()
    if (!stored.some(snapshot => snapshot.header.id === request.sessionId)) {
      throw new RemoteError('session/not-found', `Session "${request.sessionId}" does not exist`, { sessionId: request.sessionId })
    }
    const targets = deletionOrder(request.sessionId, stored.map(snapshot => snapshot.header))
    for (const id of targets) await this.agents.closeForDeletion(id)
    const deleted: SessionId[] = []
    const checkpoints: unknown = this.ctx.get('workspaceChanges')
    for (const id of targets) {
      try {
        await persistence.delete(id)
      } catch (error: unknown) {
        if (error instanceof SessionPersistenceNotFoundError && id !== request.sessionId) continue
        throw deletionError(id, error)
      }
      deleted.push(id)
      if (forgetsCheckpoints(checkpoints)) {
        await checkpoints.forget(id).catch((error: unknown) => {
          this.ctx.logger.warn('session-controller: the checkpoints of deleted Session %s were not removed: %s', id, error)
        })
      }
      this.ctx.emit('api-session/removed', id)
    }
    return { deleted }
  }

  /**
   * Create a new ordinary Session from an exact event prefix. An explicit
   * `atSeq` is the inclusive cut; an omitted value selects the latest
   * completed-turn prefix. The cut is a stored event: the interrupted-turn
   * closers a cold read appends in memory are neither selected nor inherited.
   * An open cut receives synthetic fork closers. The child records no source.
   * With `undoLastPrompt` the cut is the one {@link undoCut} finds and the
   * files go back to before the undone turn first.
   * @param request - source Session and optional exact event boundary.
   * @returns the new Session identity, and with an undo the undone prompt.
   */
  async fork(request: SessionForkRequest): Promise<SessionForkValue> {
    let cut: ForkCut | undefined
    if (request.undoLastPrompt !== true) {
      try {
        cut = request.atSeq === undefined ? { kind: 'latest-completed-turn' } : { kind: 'exact', seq: SessionSeq(request.atSeq) }
      } catch {
        throw new RemoteError('gateway/bad-request', 'atSeq must be a non-negative safe integer', {})
      }
    }
    if (request.allowMigration === false && this.ctx.sessions.get(request.sessionId) === undefined) {
      const stored = await this.ctx.get('sessionPersistence')?.stat(request.sessionId)
      if (stored?.formatStatus === 'migration-required' && this.ctx.sessions.get(request.sessionId) === undefined) {
        throw new RemoteError('session/migration-required', 'Open the source Session to complete migration before forking', {
          sessionId: request.sessionId,
        })
      }
    }
    if (request.undoLastPrompt === true) return this.undoLastPrompt(request.sessionId)
    const selectedCut = cut ?? { kind: 'latest-completed-turn' }
    return this.forkSession(request.sessionId, () => ({ cut: selectedCut }))
  }

  /**
   * Fork one Session into a live child: observe the source without resuming
   * it, let `plan` inspect it and choose the cut, resolve that cut over the
   * source's stored events, store the child through `ReadonlySessionData.fork`,
   * publish its Agent composed from the source's Agent preset, and attach it to
   * the Workspace the source belongs to. The source is never changed.
   * @param sessionId - source Session.
   * @param plan - inspects the observed source and returns the cut, child header fields, and setup hooks.
   * @returns the new Session identity.
   * @throws {RemoteError} `session/not-found`; whatever `plan` throws; `session/fork-unavailable` when no stored
   *   event satisfies the cut; the `agent-preset/*` refusal of the source's Agent preset, before any child is
   *   stored; `gateway/internal` when the source cannot be read, its Workspace cannot be resolved, or the child
   *   cannot be stored or published, in which case a stored child stays a complete stored Session; or
   *   `session/workspace-attach-failed`, carrying the child id, once the child is published.
   */
  async forkSession(sessionId: SessionId, plan: ForkPlanner): Promise<SessionForkValue> {
    let observed: SessionObservation
    try {
      observed = await this.ctx.sessionQuery.observeSession(sessionId)
    } catch (error) {
      if (error instanceof SessionQueryError
        && error.code === 'SESSION_QUERY_SESSION_NOT_FOUND') {
        throw new RemoteError('session/not-found', `session "${sessionId}" not found`, { sessionId })
      }
      throw new RemoteError('gateway/internal', `fork source unavailable for session "${sessionId}": ${String(error)}`, {})
    }
    using source = observed
    const chosen = await plan(source)
    let stored: readonly SessionEvent[]
    try {
      // A cold observation also holds the closers its read appended in memory; only stored events are fork points.
      stored = await source.data.readEvents(SessionLogOffset(0), source.persistedEventCount ?? SessionLogOffset(source.cursor + 1))
    } catch (error) {
      throw new RemoteError('gateway/internal', `fork source unavailable for session "${sessionId}": ${String(error)}`, {})
    }
    const boundary = resolveForkBoundary(stored, chosen.cut)
    if (boundary === undefined) {
      throw new RemoteError('session/fork-unavailable', forkUnavailableMessage(sessionId, stored, chosen.cut), { sessionId })
    }
    let workspace: Workspace | undefined
    try {
      workspace = await this.forkWorkspace(source.header)
    } catch (error) {
      throw new RemoteError('gateway/internal', `failed to resolve fork workspace for session "${sessionId}": ${String(error)}`, {})
    }
    const childId = brandString<SessionId>(`session-${randomUUID()}`)
    const composition = await this.agents.composeAgent(this.agents.presetForObservation(source))
    try {
      const child = await source.data.fork(childId, {
        at: boundary,
        meta: {
          ...chosen.meta,
          ...(composition.agentPreset === undefined ? {} : { agentPreset: composition.agentPreset }),
        },
      })
      this.agents.own(await this.ctx.agents.createFromData(child, {
        mode: 'create',
        agentOptions: this.agents.agentOptions(),
        setup: async (agentCtx, agent) => {
          await chosen.beforePresetMount?.(agentCtx, agent)
          await composition.setup(agentCtx, agent)
          await chosen.afterPresetMount?.(agentCtx, agent)
        },
      }))
    } catch (error) {
      throw new RemoteError('gateway/internal', `failed to fork session "${sessionId}": ${String(error)}`, {})
    }
    if (workspace !== undefined) {
      try {
        await workspace.attachSession(childId)
      } catch (error) {
        throw new RemoteError(
          'session/workspace-attach-failed',
          `session "${childId}" was forked but could not attach to workspace "${workspace.id}": ${String(error)}`,
          { sessionId: childId, workspaceId: workspace.id },
        )
      }
    }
    return { sessionId: childId }
  }

  /**
   * Undo the person's newest prompt by restoring workspace files to before that turn, creating a blank or forked
   * child Session, cancelling queued inbox input, attaching the Workspace, inheriting earlier checkpoints, and moving
   * the reminders the undone turns did not create.
   */
  private async undoLastPrompt(sessionId: SessionId): Promise<SessionForkValue> {
    let observed: SessionObservation
    try {
      observed = await this.ctx.sessionQuery.observeSession(sessionId)
    } catch (error) {
      if (error instanceof SessionQueryError
        && error.code === 'SESSION_QUERY_SESSION_NOT_FOUND') {
        throw new RemoteError('session/not-found', `session "${sessionId}" not found`, { sessionId })
      }
      throw new RemoteError('gateway/internal', `fork source unavailable for session "${sessionId}": ${String(error)}`, {})
    }
    using source = observed
    let stored: readonly SessionEvent[]
    try {
      stored = await source.data.readEvents(SessionLogOffset(0), source.persistedEventCount ?? SessionLogOffset(source.cursor + 1))
    } catch (error) {
      throw new RemoteError('gateway/internal', `fork source unavailable for session "${sessionId}": ${String(error)}`, {})
    }
    const undo = undoCut(stored)
    if (undo === undefined) {
      throw new RemoteError('session/fork-unavailable', `session "${sessionId}" has no prompt to undo`, { sessionId })
    }
    // Undoing a Session's only prompt keeps nothing, so the result is a blank Session in the same place.
    const blank = undo.boundary < 0
    const boundary = SessionSeq(Math.max(undo.boundary, 0))
    if (!blank && stored[boundary]?.seq !== boundary) {
      const lastSeq = stored.at(-1)?.seq ?? 'none'
      throw new RemoteError(
        'session/fork-unavailable',
        `event ${String(boundary)} does not exist in session "${sessionId}" (last seq: ${String(lastSeq)})`,
        { sessionId },
      )
    }
    const files = await this.undoFiles(sessionId, source.header.cwd, undo.afterTurn)
    let workspace: Workspace | undefined
    try {
      workspace = await this.forkWorkspace(source.header)
    } catch (error) {
      throw new RemoteError('gateway/internal', `failed to resolve fork workspace for session "${sessionId}": ${String(error)}`, {})
    }
    const childId = blank
      ? await this.createBlankChild(source)
      : await this.createForkChild(source, boundary, true)
    if (workspace !== undefined) {
      try {
        await workspace.attachSession(childId)
      } catch (error) {
        throw new RemoteError(
          'session/workspace-attach-failed',
          `session "${childId}" was forked but could not attach to workspace "${workspace.id}": ${String(error)}`,
          { sessionId: childId, workspaceId: workspace.id },
        )
      }
    }
    await this.inheritCheckpoints(sessionId, childId, source.header.cwd, undo.afterTurn)
    await this.moveReminders(sessionId, childId, stored, undo.boundary + 1)
    return { sessionId: childId, undone: { prompt: undo.prompt, ...files } }
  }

  /**
   * Create the Agent of a fork seeded with the source's events through `boundary`.
   * @param source - the observed source Session.
   * @param boundary - the last inherited event.
   * @param emptyInbox - cancel the input still queued at the cut, for an undo.
   * @returns the new Session identity.
   */
  private async createForkChild(
    source: SessionObservation, boundary: ReturnType<typeof SessionSeq>, emptyInbox: boolean,
  ): Promise<SessionId> {
    const childId = brandString<SessionId>(`session-${randomUUID()}`)
    const composition = await this.agents.composeAgent(this.agents.presetForObservation(source))
    await this.settleDefaultModel()
    try {
      const child = await source.data.fork(childId, {
        at: boundary,
        meta: {
          ...(composition.agentPreset === undefined
            ? {}
            : { agentPreset: composition.agentPreset }),
        },
      })
      const agent = this.agents.own(await this.ctx.agents.createFromData(child, {
        mode: 'create',
        agentOptions: this.agents.agentOptions(),
        setup: composition.setup,
      }))
      if (emptyInbox) {
        const events = await agent.session.readEvents()
        const pending = { 'next-turn': 0, 'next-step': 0 }
        for (const event of events) {
          if (event.type === 'agent/inbox/spliced') pending[event.data.target] += event.data.inserted.length - (event.data.removedCount ?? 0)
        }
        for (const target of ['next-turn', 'next-step'] as const) {
          if (pending[target] <= 0) continue
          agent.session.append('agent/inbox/spliced', {
            target, start: 0, removedCount: pending[target], inserted: [], outcome: 'canceled',
          })
        }
      }
    } catch (error) {
      throw new RemoteError(
        'gateway/internal',
        `failed to fork session "${source.header.id}": ${String(error)}`,
        {},
      )
    }
    return childId
  }

  /**
   * Create an empty Session in the source's directory and preset, for undoing a Session's only prompt.
   * @param source - the observed source Session.
   * @returns the new Session identity.
   */
  private async createBlankChild(source: SessionObservation): Promise<SessionId> {
    await this.settleDefaultModel()
    const preset = this.agents.presetForObservation(source)
    try {
      const created = await this.agents.createSession({
        cwd: source.header.cwd ?? this.defaultCwd,
        ...(preset === undefined ? {} : { agentPreset: preset }),
        reusable: () => false,
      })
      return created.agent.id
    } catch (error) {
      throw new RemoteError(
        'gateway/internal',
        `failed to undo the prompt of session "${source.header.id}": ${String(error)}`,
        {},
      )
    }
  }

  /**
   * Put a Session's workspace files back to how they were after one of its turns, for an undo. A Session without a
   * working directory, or a Host that does not record workspace changes, keeps its files and the undo goes on.
   * @param sessionId - the Session whose prompt is undone.
   * @param cwd - its working directory.
   * @param afterTurn - the last turn whose file changes stay.
   * @returns how many files were written back and removed.
   * @throws RemoteError when the restore fails, so a conversation is never undone without its files.
   */
  private async undoFiles(
    sessionId: SessionId, cwd: string | undefined, afterTurn: number,
  ): Promise<{ restored: number; removed: number }> {
    const changes = this.rewinder()
    if (cwd === undefined || changes === undefined) return { restored: 0, removed: 0 }
    try {
      const outcome = await changes.restore(sessionId, cwd, afterTurn, AbortSignal.timeout(REWIND_TIMEOUT_MS))
      return { restored: outcome.restored.length, removed: outcome.removed.length }
    } catch (error) {
      throw new RemoteError('session/undo-failed', `could not put back the files of session "${sessionId}": ${String(error)}`, { sessionId })
    }
  }

  /**
   * Carry the kept turns' file checkpoints over to the new Session, so an undo there can go back further. A failure
   * only limits later undos, so it is logged, not raised.
   * @param from - the source Session.
   * @param to - the new Session.
   * @param cwd - the shared working directory.
   * @param throughTurn - the last kept turn.
   */
  private async inheritCheckpoints(from: SessionId, to: SessionId, cwd: string | undefined, throughTurn: number): Promise<void> {
    const changes = this.rewinder()
    if (cwd === undefined || changes?.inherit === undefined || throughTurn < 1) return
    try {
      await changes.inherit(from, to, cwd, throughTurn)
    } catch (error) {
      this.ctx.logger.warn(`session undo: could not carry file checkpoints to "${to}": ${String(error)}`)
    }
  }

  /**
   * Move the source's reminders and recurring jobs to the new Session, because archiving the source deletes the ones
   * left on it. Those created while an undone turn ran stay behind and go with it.
   * @param from - the source Session.
   * @param to - the new Session.
   * @param stored - the source's stored events, indexed by seq.
   * @param firstUndone - seq of the first undone event.
   * @throws RemoteError when a reminder could not be moved, so the caller does not archive the source.
   */
  private async moveReminders(
    from: SessionId, to: SessionId, stored: readonly SessionEvent[], firstUndone: number,
  ): Promise<void> {
    const schedule: unknown = this.ctx.get('schedule')
    if (!isReminderMover(schedule)) return
    const running = (this.ctx.agents.get(from)?.status ?? 'idle') !== 'idle'
    try {
      await schedule.retargetSession(from, to, undonePeriods(stored, firstUndone, running))
    } catch (error) {
      throw new RemoteError(
        'session/undo-failed',
        `could not move the reminders of session "${from}" to "${to}", so the original conversation was kept: ${String(error)}`,
        { sessionId: from },
      )
    }
  }

  private rewinder(): WorkspaceRewinder | undefined {
    const service: unknown = this.ctx.get('workspaceChanges')
    return isWorkspaceRewinder(service) ? service : undefined
  }

  /**
   * Admit one prompt after Agent and attachment validation; the Remote method
   * has already validated the content and built the durable message source.
   * @param request - Session identity, prompt content, and delivery mode.
   * @param source - caller metadata recorded on the accepted ordinary or retry user message.
   * @returns acknowledgement that the Agent accepted the prompt.
   */
  async prompt(request: SessionPromptRequest, source: MessageSource): Promise<SessionPromptValue> {
    const agent = await this.resolveAgent(request.sessionId)
    if (this.hasPromptRequest(agent.session, request.requestId)) return { accepted: true }
    if (request.content.length === 0) {
      try {
        return await agent.runMaintenance(() => {
          const inbox = agent.inbox
          if (request.mode !== 'queue' || this.continuation.stateOf(agent.session).ending === null
            || inbox.nextTurn.length > 0 || inbox.nextStep.some(message => message.source.kind === 'user')) {
            throw new RemoteError('session/agent-busy', 'generation continuation is unavailable', { reason: 'NO_CONTINUABLE_FAILURE_OR_PENDING_INPUT' })
          }
          agent.followup(createUserMessage({ content: [], source }))
          return Promise.resolve({ accepted: true as const })
        })
      } catch (error: unknown) {
        if (remoteErrorOf(error) !== undefined) throw error
        const reason = String(error)
        throw new RemoteError('session/agent-busy', `generation continuation was not accepted: ${reason}`, { reason })
      }
    }
    const admission = resolvePromptFileReceipts(
      request.content,
      receiptId => this.ctx.fileUploads.resolve(agent, receiptId),
    )
    // Encoded images and image upload receipts both make an image prompt.
    const hasImage = admission.content.some(part => part.type === 'image')
    const admit = async (): Promise<SessionPromptValue> => {
      try {
        if (this.hasPromptRequest(agent.session, request.requestId)) return { accepted: true }
        // A registered image describer turns images into text for a text-only model, so only refuse without one.
        if (hasImage && !this.ctx.llm.describesImages()) {
          const current = agent.model.current()
          if (current !== undefined) {
            const model = await this.ctx.llm.resolveModelInfo(current.provider, current.model)
            if (model.inputModalities !== undefined && !model.inputModalities.includes('image')) {
              throw new RemoteError(
                'session/attachment-invalid',
                `Model "${current.model}" does not support image input.`,
                { reason: 'MODEL_DOES_NOT_SUPPORT_IMAGES' },
              )
            }
          }
        }
        const content = await this.ctx.attachments.admitPromptContent(admission.content)
        if (this.hasPromptRequest(agent.session, request.requestId)) return { accepted: true }
        const message: UserMessage = createUserMessage({ content, source })
        if (this.ctx.agents.get(agent.id) !== agent) {
          throw new RemoteError(
            'session/not-found',
            `session "${agent.id}" was disposed during prompt admission`,
            { sessionId: agent.id },
          )
        }
        using binding = this.ctx.fileUploads.bindPrompt(agent, admission.receiptIds, request.requestId)
        if (request.mode === 'steer') agent.steer(message)
        else agent.followup(message)
        binding.commit()
      } catch (error) {
        if (this.hasPromptRequest(agent.session, request.requestId)) return { accepted: true }
        if (remoteErrorOf(error) !== undefined) throw error
        if (error instanceof AttachmentError) {
          throw new RemoteError('session/attachment-invalid', error.message, { reason: error.code })
        }
        const reason = String(error)
        throw new RemoteError('session/agent-busy', `prompt rejected: ${reason}`, { reason })
      }
      return { accepted: true }
    }
    return hasImage ? this.agents.serializeImageAdmission(agent, admit) : admit()
  }

  /** Recover first input acceptance, including claimed or removed messages, from unseen log entries. */
  private hasPromptRequest(session: Session, requestId: SessionRequestId): boolean {
    let receipts = this.promptReceipts.get(session)
    if (receipts === undefined) {
      receipts = { offset: SessionLogOffset(0), messages: new Set(), requests: new Set() }
      this.promptReceipts.set(session, receipts)
    }
    if (receipts.offset !== session.seq) {
      // oxlint-disable-next-line typescript/no-deprecated -- Existing prompt retry history read, retained for acceptance recovery.
      for (const event of session.snapshotEvents(receipts.offset)) {
        if (event.type !== 'agent/inbox/spliced' && event.type !== 'user/message') continue
        const messages = event.type === 'agent/inbox/spliced' ? event.data.inserted : [event.data]
        for (const message of messages) {
          if (receipts.messages.has(message.id)) continue
          receipts.messages.add(message.id)
          // A copied input is not a new request in the child, even if later reinserted there.
          if (event.seq < session.inheritedEventCount) continue
          const source = message.source
          if ((source.kind === 'user' || source.kind === 'retry') && 'rpcId' in source) receipts.requests.add(source.rpcId)
        }
      }
      receipts.offset = session.seq
    }
    return receipts.requests.has(requestId)
  }

  private async requireModel(selection: Pick<AgentModelSelection, 'provider' | 'model'>): Promise<void> {
    if (!await modelAvailable(this.ctx, selection)) {
      throw new RemoteError('session/model-unavailable', 'Select an available model before sending a message.',
        { provider: selection.provider, model: selection.model })
    }
  }

  /**
   * Read one durable image using the supplied reference without consulting Session history.
   * @param request - image reference and gateway permission scope; Session existence is not checked.
   * @returns the durable attachment reference and base64-encoded bytes.
   */
  async attachment(request: SessionAttachmentRequest): Promise<SessionAttachmentValue> {
    try {
      const stored = await this.ctx.attachments.readImage(request.attachment)
      return {
        attachment: stored.ref,
        data: Buffer.from(stored.data).toString('base64'),
      }
    } catch (error) {
      if (error instanceof AttachmentError) {
        throw new RemoteError('session/attachment-invalid', error.message, { reason: error.code })
      }
      throw new RemoteError('gateway/internal', 'Unable to read image attachment.', {})
    }
  }

  /**
   * Mutate one pending Inbox occurrence, restoring an ordinary cold Agent when needed.
   * @param request - Session, queue item, and requested mutation.
   * @returns acknowledgement that the queue mutation was applied.
   */
  async updateQueue(request: SessionUpdateQueueRequest): Promise<SessionUpdateQueueValue> {
    if (request.action.kind === 'edit') {
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- Remote callers can submit untyped JSON.
      if (request.action.content.some(block => block.type !== 'text')) {
        throw new RemoteError(
          'session/attachment-invalid',
          'queue edits accept text content only',
          { reason: 'QUEUE_EDIT_NON_TEXT' },
        )
      }
      if (!hasPromptContent(request.action.content)) {
        throw new RemoteError(
          'gateway/bad-request',
          'queue edit content must include non-whitespace text',
          {},
        )
      }
    }
    let agent = this.ctx.agents.get(request.sessionId)
    if (agent === undefined) {
      const found = await this.agents.resolveAgent(request.sessionId)
      if ('error' in found) {
        if (found.error.code !== 'session/not-found') throw found.error
        throw new RemoteError('session/queue-item-not-found', 'queued item is no longer pending', { itemId: request.itemId })
      }
      agent = found.agent
    }
    if (hasApiSessionSubagentOwner(agent.session)) {
      const snapshot = this.ctx.sessionProjections.getProjections(agent.session, ['subagent'])
      // A stopped subagent unit fails the ownership check as its own fold did.
      if ('error' in snapshot) throw snapshot.error
      const identity = snapshot.values.subagent
      if (identity?.mode !== 'continuable'
        || !agent.session.isOwnSeq(identity.seq)) {
        throw apiSessionSubagentOwnershipError(request.sessionId)
      }
    }
    const nextTurn = agent.inbox.nextTurn.find(message => message.id === request.itemId)
    const nextStep = agent.inbox.nextStep.find(message => message.id === request.itemId)
    const located = nextTurn === undefined
      ? nextStep === undefined ? undefined : { target: 'next-step' as const, message: nextStep }
      : { target: 'next-turn' as const, message: nextTurn }
    if (located === undefined) {
      throw new RemoteError('session/queue-item-not-found', 'queued item is no longer pending', { itemId: request.itemId })
    }
    const { target, message } = located
    if (request.action.kind === 'steer' && (target !== 'next-turn' || agent.status !== 'running')) {
      throw new RemoteError('session/steer-unavailable', 'current turn no longer accepts steering', { itemId: request.itemId })
    }
    switch (request.action.kind) {
      case 'edit':
        agent.inbox.replace(request.itemId, freezeMessage<UserMessage>({
          ...message,
          content: [...request.action.content],
        }))
        break
      case 'remove': {
        agent.inbox.remove(request.itemId)
        const source = message.source
        if (source.kind === 'user' && 'rpcId' in source) {
          this.ctx.fileUploads.retirePrompt(agent, source.rpcId)
        }
        break
      }
      case 'steer':
        agent.inbox.remove(request.itemId)
        agent.steer(message)
        break
      /* v8 ignore next 2 -- closed-union exhaustiveness guard */
      default:
        assertNever(request.action, 'queue action')
    }
    return { accepted: true }
  }

  /**
   * Cancel one live ordinary Agent while retaining pending inbox work.
   * @param request - Session whose active Agent turn is cancelled.
   * @returns acknowledgement that cancellation was requested.
   */
  cancel(request: SessionCancelRequest): SessionCancelValue {
    const agent = this.ctx.agents.get(request.sessionId)
    if (agent === undefined) {
      throw new RemoteError(
        'session/not-found',
        `session "${request.sessionId}" not found (not attached)`,
        { sessionId: request.sessionId },
      )
    }
    if (hasApiSessionSubagentOwner(agent.session)) {
      throw apiSessionSubagentOwnershipError(request.sessionId)
    }
    agent.cancel({ kind: 'user' }, { keepInbox: true })
    return { accepted: true }
  }

  private async resolveAgent(sessionId: SessionId): Promise<Agent> {
    const found = await this.agents.resolveAgent(sessionId)
    if ('error' in found) throw found.error
    return found.agent
  }

  private rejectCreation(error: unknown): never {
    if (remoteErrorOf(error) !== undefined) throw error
    if (error instanceof ApiSessionPresetConflict) {
      throw new RemoteError('agent-preset/conflict', error.message, {
        sessionId: error.sessionId,
        requestedPreset: error.requestedPreset,
      })
    }
    if (error instanceof ApiSessionCwdConflict) {
      throw new RemoteError('session/conflict', error.message, {
        sessionId: error.sessionId,
        requestedCwd: error.requestedCwd,
        ...(error.existingCwd === undefined ? {} : { existingCwd: error.existingCwd }),
      })
    }
    if (error instanceof ApiSessionSubagentOwnership) {
      throw apiSessionSubagentOwnershipError(error.sessionId)
    }
    throw new RemoteError('gateway/internal', `failed to create session: ${String(error)}`, {})
  }

  private async forkWorkspace(source: SessionHeader): Promise<Workspace | undefined> {
    const workspaces = this.ctx.workspaceRegistry.list()
    const direct = workspaces.find(workspace => workspace.sessionIds.includes(source.id))
    // A subagent or side child that is not attached itself belongs with its creator's Workspace.
    if (direct !== undefined || source.parentSession === undefined) return direct
    const lineage = await this.ctx.sessionQuery.traceSession(source.id)
    for (const ancestor of lineage.ancestors) {
      const workspace = workspaces.find(candidate => candidate.sessionIds.includes(ancestor.header.id))
      if (workspace !== undefined) return workspace
    }
    return undefined
  }
}

/** Replace each file part with the file or image its staged receipt names. */
function resolvePromptFileReceipts(
  content: SessionPromptRequest['content'],
  staged: (receiptId: FileUploadReceiptId) => StagedAttachment | undefined,
): { readonly content: AttachmentAdmissionPart[]; readonly receiptIds: readonly FileUploadReceiptId[] } {
  const receiptIds = new Set<FileUploadReceiptId>()
  const resolved = content.map((part): AttachmentAdmissionPart => {
    if (part.type !== 'file') return part
    const attachment = staged(part.receiptId)
    if (attachment === undefined) {
      throw new RemoteError(
        'session/attachment-invalid',
        'File was not uploaded for this session.',
        { reason: 'FILE_NOT_STAGED' },
      )
    }
    receiptIds.add(part.receiptId)
    return attachment
  })
  return { content: resolved, receiptIds: [...receiptIds] }
}
