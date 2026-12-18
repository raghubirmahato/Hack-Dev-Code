/** Client catalog and source-labelled ownership of exact Session generations. */
import type { Context, Fiber } from '@hackdevcode/cordis'
import type { SubagentAddress } from '@hackdevcode/dsh-subagent/client'
import { SessionSeq, type SessionId, type SessionOrigin } from '@hackdevcode/dsh-session/types'
import { workspaceTitleOf } from '@hackdevcode/dsh-util-workspace-path'
import type { WorkspaceId } from '@hackdevcode/dsh-workspace/types'
import { SESSION_SEARCH_RESULT_LIMIT } from '../../types.ts'
import type { SessionProjectionSummaryValues } from '@hackdevcode/dsh-session-projection/types'
import {
  createSnapshotStore, notifySubscribers, type ObservableSnapshot, type SnapshotStore,
} from '@hackdevcode/dsh-client-store'
import type { RemoteFailure, RemoteResult } from '@hackdevcode/dsh-typert-protocol'
import type { SessionEventSource } from '../contract/events.ts'
import type { SessionFace } from '../contract/session.ts'
import type {
  AgentContext, ISessions, SessionReference, SessionRetainInfo, SessionRetainOptions, SessionTarget,
} from '../contract/sessions.ts'
import type { SessionReferenceSource, SessionRetainFacet } from '../index.ts'
import { createScope, scopeIdentityOf, scopeOf as scopeTagOf } from '../scope.ts'
import { EMPTY_RETAIN_INFO, heldFacets, shiftRetention } from './facets.ts'
import { SessionManager } from './manager.ts'
import type { SessionRemotes } from './remotes.ts'
import type { SessionListPhase, SessionSearchResultItem, SessionProjectionSnapshot } from './manager.ts'
import type { Session } from './session.ts'
import type { SessionListEntry } from './lineage.ts'

/** Session list row projected from the host list RPC plus live stream increments. */
export interface SessionSummary {
  id: SessionId
  /** Latest durable log-backed title, absent until the host projects one. */
  title?: string
  /** Human-facing label: durable title, project basename, then session id. */
  displayTitle: string
  cwd?: string
  parentId?: SessionId
  /** Coarse durable origin for navigation filtering; not a continuation capability. */
  origin?: SessionOrigin
  /** Format classification supplied by the Host list, when available. */
  formatStatus?: SessionListEntry['formatStatus']
  /** Host running state for `ids` members; a display fallback for other rows. */
  running: boolean
  /** Local ownership counts; Host metadata refreshes cannot overwrite them. */
  readonly retainedBy: SessionRetainInfo['retainedBy']
  /**
   * New Session presentation and reuse eligibility, derived from the Host
   * summary, `sessionListMetadata`, and client acceptance/running observations.
   * New Session and Workspace reconnection may reuse a blank in the same workspace. Filtering
   * stays with the consumer: the store carries every row, while the Workspace
   * browser shows only the selected blank entry.
   */
  blank: boolean
  updatedAt: number
  /**
   * The row's summary projection values retained by the object layer, never the
   * full projection set. A connected Session's store may hold more values from
   * its control/follow baseline; those are outside the list contract.
   */
  projectionValues?: Readonly<Partial<SessionProjectionSummaryValues>>
}

/** Catalog metadata and local source counts; catalog membership owns no Client generation. */
export interface SessionListState {
  /** Host list order; every id has a matching byId row in the same snapshot. */
  ids: SessionId[]
  /** Host/catalog rows plus retained subagent fallbacks; only `ids` expresses Host-list membership. */
  byId: Record<SessionId, SessionSummary>
  /** Arrival lifecycle projected 1:1 from the manager snapshot (see SessionListPhase): empty-with-ready means "truly no sessions". */
  phase: SessionListPhase
  /** Shared projection values and explicit-read state, including unopened Sessions. */
  projectionsBySession: Readonly<Record<SessionId, SessionProjectionSnapshot>>
}

/** Structured session-create failure. */
export class SessionCreateError extends Error {
  override readonly name = 'SessionCreateError'

  /**
   * @param rpcError - Host business or folded transport error.
   * @param requestedSessionId - caller-preallocated id used for later stream/list reconciliation.
   */
  constructor(
    readonly rpcError: RemoteFailure,
    readonly requestedSessionId: SessionId | undefined,
  ) {
    super(`session create failed: ${rpcError.code}: ${rpcError.message}`)
  }
}

/** Structured session-fork failure. */
export class SessionForkError extends Error {
  override readonly name = 'SessionForkError'

  /**
   * @param rpcError - Host business or folded transport error.
   * @param sourceSessionId - the session the fork was cut from.
   */
  constructor(
    readonly rpcError: RemoteFailure,
    readonly sourceSessionId: SessionId,
  ) {
    super(`session fork failed: ${rpcError.code}: ${rpcError.message}`)
  }
}

/** Identity-stable logical binding for one materialized Client Session. */
export interface SessionBinding {
  readonly sessionId: SessionId
  /** The outward session face only — feature code never sees the concrete class. */
  readonly session: SessionFace
  /** Contiguous event window reserved for Conversation assembly. */
  readonly eventSource: SessionEventSource
  readonly ctx: AgentContext
}

// Scope primitives live in ../scope.ts (the client mirror of host
// dsh-scope, keyed by Agent identity); re-exported here so existing
// consumers keep their import site.
export { scopeOf } from '../scope.ts'

/**
 * Display title projection: durable title, project directory basename, then
 * the raw id.
 */
function displayTitleOf(title: string | undefined, cwd: string | undefined, id: SessionId): string {
  if (title !== undefined) return title
  if (cwd !== undefined && cwd !== '') {
    const base = workspaceTitleOf(cwd)
    if (base !== '') return base
  }
  return id
}

/** Compare every displayed field of two projected list rows for identity reuse. */
function sameSummaryRow(a: SessionSummary, b: SessionSummary): boolean {
  return a.id === b.id
    && a.title === b.title
    && a.displayTitle === b.displayTitle
    && a.cwd === b.cwd
    && a.parentId === b.parentId
    && a.origin === b.origin
    && a.formatStatus === b.formatStatus
    && a.running === b.running
    && a.retainedBy === b.retainedBy
    && a.blank === b.blank
    && a.updatedAt === b.updatedAt
    && a.projectionValues === b.projectionValues
}

/**
 * Increment the fork number until the candidate is not taken.
 * @param title - source session's durable title.
 * @param taken - durable titles of Host-listed sessions.
 * @returns the title assigned to the fork child.
 */
function increasedForkTitle(title: string, taken: ReadonlySet<string>): string {
  let next = incrementedTitle(title)
  while (taken.has(next)) next = incrementedTitle(next)
  return next
}

/**
 * Increment a trailing fork number while preserving its half-width or
 * full-width parentheses; an unnumbered title starts with ` (1)`.
 * @param title - title to increment.
 * @returns the title with the next fork number.
 */
function incrementedTitle(title: string): string {
  const ascii = /^(.*?)\((\d+)\)$/u.exec(title)
  if (ascii?.[1] !== undefined && ascii[2] !== undefined) {
    return `${ascii[1]}(${BigInt(ascii[2]) + 1n})`
  }
  const fullWidth = /^(.*?)\uFF08(\d+)\uFF09$/u.exec(title)
  if (fullWidth?.[1] !== undefined && fullWidth[2] !== undefined) {
    return `${fullWidth[1]}\uFF08${BigInt(fullWidth[2]) + 1n}\uFF09`
  }
  return `${title} (1)`
}

/**
 * Drop what no remaining reference keeps: the connection when none keeps it, otherwise the older window pages
 * when no facet computes over them any longer.
 */
function releaseConnectionWork(session: Session, before: SessionRetainInfo, after: SessionRetainInfo): void {
  if ((before.connectionCount ?? 0) > 0 && after.connectionCount === undefined) {
    void session.disconnect()
    return
  }
  if (before.retainedFacets !== undefined && after.retainedFacets === undefined) session.releaseConversationWork()
}

interface ScopeRecord {
  fiber: Fiber
  ctx: AgentContext
  binding: SessionBinding
  session: Session
  retention: SessionRetainInfo
  live: boolean
}

interface RetentionObserver {
  readonly source: ObservableSnapshot<SessionRetainInfo>
  readonly listeners: Set<() => void>
  published: SessionRetainInfo
}

/** A cancelled waiter releases only its own reference, not the shared opening. */
async function waitForOpen(opening: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (signal === undefined) return opening
  const aborted = Promise.withResolvers<never>()
  const onAbort = (): void => { aborted.reject(signal.reason) }
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    if (signal.aborted) onAbort()
    await Promise.race([opening, aborted.promise])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

class ClientSessionReference implements SessionReference {
  private readonly released = new AbortController()
  private readonly readiness = Promise.withResolvers<SessionBinding>()
  readonly ready = this.readiness.promise

  constructor(
    readonly sessionId: SessionId,
    private record: ScopeRecord | undefined,
    private releaseReference: (() => void) | undefined,
  ) {
    void this.ready.catch(() => {})
  }

  get binding(): SessionBinding {
    if (this.record === undefined || !this.record.live) throw new Error(`Session reference "${this.sessionId}" is released`)
    return this.record.binding
  }

  attachOpening(opening: Promise<void>, signal?: AbortSignal): void {
    const waitSignal = signal === undefined
      ? this.released.signal
      : AbortSignal.any([this.released.signal, signal])
    void waitForOpen(opening, waitSignal).then(
      () => {
        try {
          waitSignal.throwIfAborted()
          this.readiness.resolve(this.binding)
        } catch (error: unknown) {
          this.readiness.reject(error)
        }
      },
      (error: unknown) => { this.readiness.reject(error) },
    )
  }

  release(): void {
    const reason = new Error(`Session reference "${this.sessionId}" is released`)
    const release = this.releaseReference
    this.released.abort(reason)
    this.readiness.reject(reason)
    this.record = undefined
    this.releaseReference = undefined
    release?.()
  }

  [Symbol.dispose](): void {
    this.release()
  }
}

/** Host catalog and local reference allocator; view selection remains outside the Controller. */
export class ClientSessions implements ISessions {
  /**
   * The wire schema's own result bound, re-exposed for presentation plugins as
   * injected data. Not per-connection state: the `session.search` response
   * schema caps `items` at this constant, so every transport (fixture included)
   * reports the same number.
   */
  readonly searchResultLimit = SESSION_SEARCH_RESULT_LIMIT
  /** Catalog metadata and local reference-source projection. */
  readonly list: SnapshotStore<SessionListState>
  /** The object-layer instance cluster and frame dispatch entry. */
  private readonly manager: SessionManager
  private readonly scopes = new Map<SessionId, ScopeRecord>()
  /** Stable per-id sources retained for the Client root lifetime, including across generation replacement. */
  private readonly retainObservers = new Map<SessionId, RetentionObserver>()
  private readonly scopeDrops = new Set<Promise<void>>()
  /** Non-item rows (catalog children and retained descendants) projected in the last list state. */
  private extraRowIds = new Set<SessionId>()
  private readonly displayTitleCache = new WeakMap<SessionListEntry, string>()
  private closed = false

  /**
   * @param ctx - client root context (scope fibers mount under it).
   * @param remote - generated Remote namespaces shared with every Session.
   */
  constructor(
    private readonly rootCtx: Context,
    remote: SessionRemotes,
  ) {
    this.manager = new SessionManager(remote)
    this.list = createSnapshotStore<SessionListState>({
      ids: [], byId: {}, phase: 'pending', projectionsBySession: {},
    })
    const disposeManagerProjection = this.manager.subscribe(() => { this.projectList() })
    rootCtx.effect(() => async () => {
      this.closed = true
      disposeManagerProjection()
      const scopes = [...this.scopes]
      this.scopes.clear()
      for (const [, record] of scopes) {
        record.live = false
        record.session.unbindScope()
      }
      const managerDisposal = this.manager.dispose()
      for (const [id, record] of scopes) {
        this.startScopeDrop(id, record)
        this.publishRetention(id)
      }
      await this.drainScopeDrops()
      await managerDisposal
    }, 'session-controller.client.sessions')
    rootCtx.reflect.provide('sessions', this, undefined)
  }

  retain(target: SessionTarget, options: SessionRetainOptions): SessionReference {
    const { source, signal, facets } = options
    const connected = options.connection !== false
    signal?.throwIfAborted()
    if (this.closed) throw new Error('Session Controller is disposed')
    const id = this.manager.resolveTarget(target)
    const reference = this.retainScope(id, source, heldFacets(facets), connected)
    try {
      reference.attachOpening(connected ? this.manager.get(id).open() : Promise.resolve(), signal)
      return reference
    } catch (error) {
      reference.release()
      throw error
    }
  }

  async using<T>(
    target: SessionTarget,
    options: SessionRetainOptions,
    operation: (reference: SessionReference) => T | Promise<T>,
  ): Promise<T> {
    const reference = this.retain(target, options)
    try {
      await reference.ready
      return await operation(reference)
    } finally {
      reference.release()
    }
  }

  retainInfo(id: SessionId): ObservableSnapshot<SessionRetainInfo> {
    let observer = this.retainObservers.get(id)
    if (observer === undefined) {
      const listeners = new Set<() => void>()
      observer = {
        listeners,
        published: this.retentionSnapshot(id),
        source: {
          getSnapshot: () => this.retentionSnapshot(id),
          subscribe: (listener) => {
            listeners.add(listener)
            return () => { listeners.delete(listener) }
          },
        },
      }
      this.retainObservers.set(id, observer)
    }
    return observer.source
  }

  /**
   * Resolve an already discovered direct-parent address without opening it.
   * Feature plugins use this to avoid Agent-bound RPCs in persisted child views.
   * @param id - possible addressed child id.
   * @returns A retained, catalog-derived, or unknown-mode listed address, without retaining a new selection or scope.
   */
  subagentAddress(id: SessionId): SubagentAddress | undefined {
    return this.manager.subagentAddress(id)
  }

  /**
   * Read projections without starting migration; retry failed or migration-deferred reads.
   * @param sessionId - Session to inspect without opening its conversation.
   */
  refreshProjections(sessionId: SessionId): Promise<void> {
    return this.manager.refreshProjections(sessionId)
  }

  /**
   * Refresh the real Session baseline, reusing an in-flight pull.
   * @returns completion of the current or newly started baseline pull.
   */
  refresh(): Promise<void> {
    return this.manager.refreshList()
  }

  /**
   * Search the Host's visible message-content index. Results stay
   * request-local; the list snapshot remains the metadata authority.
   * @param query - non-blank literal phrase.
   * @param signal - cancellation for a superseded search.
   * @returns bounded results or a business/transport error.
   */
  search(
    query: string,
    signal: AbortSignal,
  ): Promise<RemoteResult<{ items: SessionSearchResultItem[]; hasMore: boolean }>> {
    return this.manager.search(query, signal)
  }

  /**
   * Apply one Session Controller live-control frame.
   * @param frame - baseline or live control replacement.
   */
  handleControlFrame(frame: Parameters<SessionManager['handleControlFrame']>[0]): void {
    this.manager.handleControlFrame(frame)
  }

  /**
   * Apply one remotely forwarded Session-list addition.
   * @param summary - current Host summary for the added Session.
   */
  handleSessionAdded(summary: Parameters<SessionManager['handleSessionAdded']>[0]): void {
    this.manager.handleSessionAdded(summary)
  }

  /**
   * Apply one remotely forwarded Session removal.
   * @param sessionId - removed Session identity.
   */
  handleSessionRemoved(sessionId: Parameters<SessionManager['handleSessionRemoved']>[0]): void {
    this.manager.handleSessionRemoved(sessionId)
  }

  /**
   * Delete a Session permanently, with the subagent Sessions it started.
   * @param sessionId - Session to delete.
   * @returns the deleted Session identities, or the Remote failure.
   */
  delete(sessionId: Parameters<SessionManager['delete']>[0]): ReturnType<SessionManager['delete']> {
    return this.manager.delete(sessionId)
  }

  /**
   * Apply one remotely forwarded running-state change.
   * @param args - Session identity and current Agent running state.
   */
  handleSessionStatus(...args: Parameters<SessionManager['handleSessionStatus']>): void {
    this.manager.handleSessionStatus(...args)
  }

  /**
   * Apply one remotely forwarded list-activity change.
   * @param args - Session identity and durable activity timestamp.
   */
  handleSessionActivity(...args: Parameters<SessionManager['handleSessionActivity']>): void {
    this.manager.handleSessionActivity(...args)
  }

  /**
   * Apply one remotely forwarded Agent failure.
   * @param args - Session identity and caller-visible failure description.
   */
  handleSessionError(...args: Parameters<SessionManager['handleSessionError']>): void {
    this.manager.handleSessionError(...args)
  }

  /** Rebuild the Session baseline and every opened window after connection. */
  handleConnected(): void {
    this.manager.handleConnected()
  }

  /**
   * Create a Host Session and publish its catalog row before resolving.
   * Callers retain the returned identity before borrowing its binding.
   * @param opts - target workspace or directory, an optional blank Session to reuse, and an optional Agent preset.
   * @returns the created or reused session id.
   * @throws {SessionCreateError} with the requested id.
   */
  async create(opts: {
    workspaceId?: WorkspaceId
    cwd?: string
    sessionId?: SessionId
    agentPreset?: string
  } = {}): Promise<SessionId> {
    const result = await this.manager.create(opts)
    if (!result.ok) throw new SessionCreateError(result.error, opts.sessionId)
    this.projectList()
    return result.value.sessionId
  }

  /**
   * Fork a session from an exact inclusive prefix of the source (same
   * synchronous-addressability guarantee as {@link ClientSessions.create}:
   * on resolution the child is catalogued and may be explicitly retained).
   * @param opts - source session id, the optional exact inclusive boundary
   *   seq (a real event seq the caller already knows; a cut inside an open
   *   turn is balanced Host-side with synthetic closers, and omission selects
   *   the latest completed-turn prefix), and whether to increment an
   *   inherited durable title, skipping numbers Host-listed titles already use,
   *   before resolving, plus permission to start source migration and the child origin.
   *   `onCreated` also observes a child published before Workspace attachment failed.
   * @returns the child session id.
   * @throws {SessionForkError} with the source id.
   * @throws {Error} when a requested child-title rename fails after creation.
   */
  async fork(opts: {
    sessionId: SessionId
    atSeq?: number
    increaseTitle?: boolean
    onCreated?: (childId: SessionId) => void
    allowMigration?: boolean
    origin?: 'side'
  }): Promise<SessionId> {
    const sourceTitle = opts.increaseTitle
      ? this.list.getSnapshot().byId[opts.sessionId]?.title
      : undefined
    const result = await this.manager.fork({
      sessionId: opts.sessionId,
      ...(opts.atSeq === undefined ? {} : { atSeq: SessionSeq(opts.atSeq) }),
      ...(opts.allowMigration === undefined ? {} : { allowMigration: opts.allowMigration }),
      ...(opts.origin === undefined ? {} : { origin: opts.origin }),
    })
    if (!result.ok) {
      // A Workspace attachment failure still published the child, so the caller can open it.
      if (result.error.code === 'session/workspace-attach-failed') {
        this.projectList()
        opts.onCreated?.(result.error.details.sessionId)
      }
      throw new SessionForkError(result.error, opts.sessionId)
    }
    this.projectList()
    const childId = result.value.sessionId
    opts.onCreated?.(childId)
    if (sourceTitle !== undefined) {
      const list = this.list.getSnapshot()
      const taken = new Set(list.ids.flatMap(id => list.byId[id]?.title ?? []))
      const renamed = await this.manager.rename(childId, increasedForkTitle(sourceTitle, taken))
      if (!renamed.ok) throw new Error(`fork child rename failed: ${renamed.error.code}: ${renamed.error.message}`)
    }
    return childId
  }

  /**
   * Undo the person's newest prompt into a new Session (see {@link ClientSessions.undo}); the source is left as is.
   * @param sessionId - the Session whose newest prompt is undone.
   * @returns the new Session, the undone prompt text, and the file counts.
   * @throws {SessionForkError} with the source id.
   */
  async undo(sessionId: SessionId): Promise<{ sessionId: SessionId; prompt: string; restored: number; removed: number }> {
    const result = await this.manager.fork({ sessionId, undoLastPrompt: true })
    if (!result.ok) throw new SessionForkError(result.error, sessionId)
    this.projectList()
    const undone = result.value.undone ?? { prompt: '', restored: 0, removed: 0 }
    return { sessionId: result.value.sessionId, ...undone }
  }

  /**
   * Borrow an already-retained Agent-scoped Context.
   * @param id - session id (the agent identity — 1:1 same axis).
   * @returns the scoped Context, or undefined without a retained generation.
   */
  scope(id: SessionId): AgentContext | undefined {
    return this.scopes.get(id)?.ctx
  }

  /**
   * Retain a validated Gateway identity synchronously, without history or catalog I/O.
   * @param id - Host-projected Session identity, possibly not yet catalogued.
   * @returns a Gateway-source reference owned by the invocation.
   */
  retainAgentScope(id: SessionId): SessionReference {
    if (this.closed) throw new Error('Session Controller is disposed')
    return this.retainScope(id, 'gateway', [], false)
  }

  /**
   * Read the Agent scope tag off a context. Service-method boundary: fetch
   * bundles must reach scope resolution through ctx.sessions — a cross-bundle
   * value import of the standalone helper would inline a second module
   * instance whose private tag Symbol never matches.
   * @param ctx - any client context.
   * @returns the session id, or undefined on root contexts.
   */
  scopeOf(ctx: Context): SessionId | undefined {
    return scopeTagOf(ctx)
  }

  /**
   * Resolve the business Session behind an Agent-scoped context — the one
   * hop every scoped consumer (event listeners, per-session controllers)
   * takes from ctx-space into object-space (the client mirror of host
   * `agent.session`). Same service-method boundary as
   * {@link ClientSessions.scopeOf}.
   * @param ctx - an Agent-scoped context.
   * @returns the matching live Session, or undefined for an untagged or ended generation.
   */
  sessionOf(ctx: Context): SessionFace | undefined {
    const id = scopeTagOf(ctx)
    if (id === undefined) return undefined
    const record = this.scopes.get(id)
    return record !== undefined && scopeIdentityOf(record.ctx) === scopeIdentityOf(ctx)
      ? record.binding.session
      : undefined
  }

  /**
   * Borrow an already-retained binding without extending its lifetime.
   * @param id - Session identity.
   * @returns the live binding, or undefined without a retained generation.
   */
  binding(id: SessionId): SessionBinding | undefined {
    return this.scopes.get(id)?.binding
  }

  private retainScope(
    id: SessionId,
    source: SessionReferenceSource,
    facets: readonly SessionRetainFacet[],
    connected: boolean,
  ): ClientSessionReference {
    const record = this.scopes.get(id) ?? this.materializeScope(id)
    const use = { source, facets, connected }
    record.retention = shiftRetention(record.retention, use, 1)
    const reference = new ClientSessionReference(id, record, () => {
      if (!record.live) return
      const before = record.retention
      record.retention = shiftRetention(before, use, -1)
      if (record.retention.referenceCount === 0) {
        this.retireScope(id, record)
        return
      }
      this.publishRetention(id)
      releaseConnectionWork(record.session, before, record.retention)
    })
    if (this.list.getSnapshot().byId[id] === undefined && this.manager.subagentAddress(id) !== undefined) {
      this.projectList()
    }
    this.publishRetention(id)
    return reference
  }

  private retentionSnapshot(id: SessionId): SessionRetainInfo {
    return this.scopes.get(id)?.retention ?? EMPTY_RETAIN_INFO
  }

  private publishRetention(id: SessionId): void {
    const state = this.list.getSnapshot()
    const row = state.byId[id]
    const retainedBy = this.retentionSnapshot(id).retainedBy
    if (row !== undefined && row.retainedBy !== retainedBy) {
      this.list.set({ ...state, byId: { ...state.byId, [id]: { ...row, retainedBy } } })
    }
    const observer = this.retainObservers.get(id)
    const snapshot = this.retentionSnapshot(id)
    if (observer === undefined || observer.published === snapshot) return
    observer.published = snapshot
    notifySubscribers(observer.listeners, '[session-controller] reference sources')
  }

  private retireScope(id: SessionId, record: ScopeRecord, disposeFiber = true): void {
    if (!record.live) return
    record.live = false
    if (this.scopes.get(id) === record) this.scopes.delete(id)
    record.session.unbindScope()
    const sessionDisposal = this.manager.drop(id, record.session)
    this.projectList()
    this.publishRetention(id)
    this.startScopeDrop(id, record, disposeFiber, sessionDisposal)
  }

  /** Materialize one scope after its caller establishes that the id may be addressed. */
  private materializeScope(id: SessionId): ScopeRecord {
    const { fiber, ctx } = createScope(this.rootCtx, id)
    const session = this.manager.get(id)
    // The Session owns its scoped dispatch point (host Agent.loopCtx mirror);
    // mint and bind are one step so a live scope record implies a bound actx.
    session.bindScope(ctx)
    const binding: SessionBinding = { sessionId: id, session, eventSource: session.eventSource, ctx }
    const record: ScopeRecord = {
      fiber,
      ctx,
      binding,
      session,
      retention: EMPTY_RETAIN_INFO,
      live: true,
    }
    this.scopes.set(id, record)
    ctx.effect(() => () => { this.retireScope(id, record, false) }, 'session-controller: exact generation')
    return record
  }

  /** Project the manager's list snapshot into the store (title derivation is display-only). */
  private projectList(): void {
    const previousState = this.list.getSnapshot()
    const previousById = previousState.byId
    const {
      items, phase, projectionsBySession,
    } = this.manager.getListSnapshot()
    const sameIds = items.length === previousState.ids.length
      && items.every((entry, index) => entry.sessionId === previousState.ids[index])
    const ids: SessionId[] = sameIds ? previousState.ids : items.map(entry => entry.sessionId)

    // Rows are compared against the previous publication and reused when every
    // derived field matches, so an unrelated frame keeps every untouched row.
    const working = new Map<SessionId, SessionSummary>()
    const nextExtraRowIds = new Set<SessionId>()
    let liveIds: Set<SessionId> | undefined
    const isItemId = (id: SessionId): boolean => {
      liveIds ??= new Set(ids)
      return liveIds.has(id)
    }
    const rowOf = (id: SessionId): SessionSummary | undefined => {
      const changed = working.get(id)
      if (changed !== undefined) return changed
      return isItemId(id) || nextExtraRowIds.has(id) ? previousById[id] : undefined
    }

    for (const entry of items) {
      const id = entry.sessionId
      const previousRow = previousById[id]
      const displayTitle = this.displayTitleFor(entry)
      const retainedBy = this.retentionSnapshot(id).retainedBy
      if (previousRow !== undefined
        && previousRow.id === id
        && previousRow.title === entry.title
        && previousRow.displayTitle === displayTitle
        && previousRow.running === entry.running
        && previousRow.retainedBy === retainedBy
        && previousRow.blank === entry.blank
        && previousRow.updatedAt === entry.updatedAt
        && previousRow.formatStatus === entry.formatStatus
        && previousRow.projectionValues === entry.projectionValues
        && previousRow.cwd === entry.cwd
        && previousRow.parentId === entry.parentSessionId
        && previousRow.origin === entry.origin
      ) continue
      working.set(id, {
        id,
        displayTitle,
        running: entry.running,
        retainedBy,
        blank: entry.blank,
        updatedAt: entry.updatedAt,
        formatStatus: entry.formatStatus,
        ...(entry.projectionValues === undefined
          ? {}
          : { projectionValues: entry.projectionValues }),
        ...(entry.title !== undefined ? { title: entry.title } : {}),
        ...(entry.cwd !== undefined ? { cwd: entry.cwd } : {}),
        ...(entry.parentSessionId !== undefined ? { parentId: entry.parentSessionId } : {}),
        ...(entry.origin !== undefined ? { origin: entry.origin } : {}),
      })
    }

    for (const parentId of Object.keys(projectionsBySession)) {
      const projection = projectionsBySession[parentId as SessionId]
      if (projection === undefined) continue
      const catalog = projection.values.subagentCatalog
      if (catalog === undefined) continue
      for (const child of catalog) {
        if (child.mode === 'external') continue
        const childId = child.id
        const summary = rowOf(childId)
        const projectionValues = summary?.projectionValues ?? this.manager.projectionValues(childId)
        const projectedTitle = projectionValues?.title
        const title = typeof projectedTitle === 'string' && projectedTitle !== '' ? projectedTitle : undefined
        const displayTitle = title ?? child.label ?? childId
        if (summary === undefined) {
          const previousRow = previousById[childId]
          const running = this.scopes.get(childId)?.session.getSnapshot().running ?? false
          const retainedBy = this.retentionSnapshot(childId).retainedBy
          let row: SessionSummary
          if (previousRow !== undefined
            && previousRow.id === childId
            && previousRow.title === title
            && previousRow.displayTitle === displayTitle
            && previousRow.cwd === undefined
            && previousRow.formatStatus === undefined
            && previousRow.parentId === parentId
            && previousRow.origin === 'subagent'
            && previousRow.running === running
            && previousRow.retainedBy === retainedBy
            && !previousRow.blank
            && previousRow.updatedAt === 0
            && previousRow.projectionValues === projectionValues
          ) {
            row = previousRow
          } else {
            row = {
              id: childId, displayTitle, parentId: parentId as SessionId,
              origin: 'subagent', running, blank: false, updatedAt: 0,
              retainedBy,
              ...(projectionValues === undefined ? {} : { projectionValues }),
              ...(title === undefined ? {} : { title }),
            }
          }
          nextExtraRowIds.add(childId)
          if (row !== previousRow) working.set(childId, row)
        } else if (summary.displayTitle !== displayTitle || summary.projectionValues !== projectionValues) {
          const previousRow = previousById[childId]
          const updated: SessionSummary = {
            ...summary,
            displayTitle,
            ...(projectionValues === undefined ? {} : { projectionValues }),
          }
          if (previousRow !== undefined && sameSummaryRow(previousRow, updated)) {
            working.delete(childId)
          } else {
            working.set(childId, updated)
          }
          if (!isItemId(childId)) nextExtraRowIds.add(childId)
        }
      }
    }

    for (const [id, record] of this.scopes) {
      if (rowOf(id) !== undefined) continue
      const address = this.manager.subagentAddress(id)
      if (address === undefined) continue
      const previous = previousById[id]
      const snapshot = record.session.getSnapshot()
      const projectionValues = this.manager.projectionValues(id)
      const projectedTitle = projectionValues?.title
      const title = typeof projectedTitle === 'string' && projectedTitle !== '' ? projectedTitle : previous?.title
      const row: SessionSummary = {
        ...(previous ?? { id, displayTitle: id, updatedAt: 0 }),
        running: snapshot.running,
        retainedBy: record.retention.retainedBy,
        blank: snapshot.blank,
        parentId: address.parentSessionId,
        origin: 'subagent',
        ...(projectionValues === undefined ? {} : { projectionValues }),
        ...(title === undefined ? {} : { title, displayTitle: title }),
      }
      nextExtraRowIds.add(id)
      if (previous === undefined || !sameSummaryRow(previous, row)) working.set(id, row)
    }

    let byId: Record<SessionId, SessionSummary>
    if (sameIds) {
      const removed: SessionId[] = []
      for (const id of this.extraRowIds) {
        if (!nextExtraRowIds.has(id)) removed.push(id)
      }
      const changed: Array<[SessionId, SessionSummary]> = []
      for (const [id, row] of working) {
        if (row !== previousById[id]) changed.push([id, row])
      }
      if (changed.length === 0 && removed.length === 0) {
        byId = previousById
      } else if (removed.length > 0) {
        const removedIds = new Set(removed)
        const next: Record<SessionId, SessionSummary> = {}
        for (const key of Object.keys(previousById) as SessionId[]) {
          if (removedIds.has(key)) continue
          const row = previousById[key]
          if (row !== undefined) next[key] = row
        }
        for (const [id, row] of changed) next[id] = row
        byId = next
      } else {
        byId = { ...previousById }
        for (const [id, row] of changed) byId[id] = row
      }
    } else {
      const next: Record<SessionId, SessionSummary> = {}
      for (const id of ids) {
        const row = working.get(id) ?? previousById[id]
        if (row !== undefined) next[id] = row
      }
      for (const id of nextExtraRowIds) {
        const row = working.get(id) ?? previousById[id]
        if (row !== undefined) next[id] = row
      }
      byId = next
    }
    this.extraRowIds = nextExtraRowIds
    if (ids === previousState.ids && byId === previousById
      && phase === previousState.phase && projectionsBySession === previousState.projectionsBySession) return
    this.list.set({ ids, byId, phase, projectionsBySession })
  }

  private displayTitleFor(entry: SessionListEntry): string {
    let displayTitle = this.displayTitleCache.get(entry)
    if (displayTitle === undefined) {
      displayTitle = displayTitleOf(entry.title, entry.cwd, entry.sessionId)
      this.displayTitleCache.set(entry, displayTitle)
    }
    return displayTitle
  }

  private startScopeDrop(
    id: SessionId,
    record: ScopeRecord,
    disposeFiber = true,
    sessionDisposal = this.manager.drop(id, record.session),
  ): void {
    const drop = this.dropScope(record, disposeFiber, sessionDisposal)
    this.scopeDrops.add(drop)
    void drop.then(
      () => { this.scopeDrops.delete(drop) },
      () => { this.scopeDrops.delete(drop) },
    )
  }

  private async drainScopeDrops(): Promise<void> {
    while (this.scopeDrops.size > 0) {
      await Promise.allSettled([...this.scopeDrops])
    }
  }

  /** Await the already-withdrawn Session and scoped cleanup to quiescence. */
  private async dropScope(
    record: ScopeRecord,
    disposeFiber: boolean,
    sessionDisposal: Promise<void>,
  ): Promise<void> {
    await Promise.allSettled([sessionDisposal, ...disposeFiber ? [record.fiber.dispose()] : []])
  }
}
