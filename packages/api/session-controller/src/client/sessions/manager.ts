/** Host catalog, durable projection caches, and explicitly retained Client instances. */

import type { SubagentAddress } from '@hackdevcode/dsh-subagent/client'
import { SessionSeq, type SessionId, type SessionSeqCursor } from '@hackdevcode/dsh-session/types'
import type { SessionProjectionMap, SessionProjectionViewValues } from '@hackdevcode/dsh-session-projection/types'
import type { WorkspaceId } from '@hackdevcode/dsh-workspace/types'
import type {
  SessionControlBaseline,
  SessionControlFrame,
  SessionForkValue,
  SessionProjectionHints,
  SessionRenameValue,
  SessionSearchFrame,
  SessionSearchStreamRequest,
  SessionSummary,
} from '../../types.ts'
import { mergeOrderedBaseline } from '../ordered-baseline.ts'
import { isRemoteFailure } from '@hackdevcode/dsh-api-gateway/client'
import { assertNever } from '@hackdevcode/dsh-util-values'
import type { RemoteFailure, RemoteResult } from '@hackdevcode/dsh-typert-protocol'
import type { SessionListEntry, TitledSessionSummary } from './lineage.ts'
import { flattenLineage } from './lineage.ts'
// Type-only merge edge: the title domain's client-namespace outlet declares
// the 'title' projection key this manager projects into list rows (and any
// useProjection('title') consumer reads). Zero value imports by construction.
import type {} from '@hackdevcode/dsh-session-title/client'
import { Notifier } from './notifier.ts'
import { ProjectionValueStore } from './projection-store.ts'
import { Session } from './session.ts'
import type { SessionRemotes } from './remotes.ts'
import type { SessionTarget } from '../contract/sessions.ts'

function sessionSeqCursor(value: number): SessionSeqCursor {
  return value === -1 ? -1 : SessionSeq(value)
}

/**
 * List arrival lifecycle, orthogonal to the pull-activity `state` axis:
 * `pending` (no successful pull yet — an empty items array means "nothing
 * arrived", not "nothing exists") → `ready` (at least one pull landed).
 * Monotone: `ready` never steps back — later pull failures and reconnect
 * re-pulls ride the `state`/`error` axis, which is where failure is modeled
 * (no `error` phase here; that would duplicate `state`).
 */
export type SessionListPhase = 'pending' | 'ready'

/** Immutable session-list snapshot for useSessionList. */
export interface SessionListSnapshot {
  items: readonly SessionListEntry[]
  state: 'idle' | 'loading' | 'error'
  /** Arrival lifecycle (see {@link SessionListPhase}); `state` stays the pull-activity axis. */
  phase: SessionListPhase
  error: RemoteFailure | null
  projectionsBySession: Readonly<Record<SessionId, SessionProjectionSnapshot>>

}

/**
 * Every projection value the store currently holds, with the summary mark
 * stripped, and the lifecycle of its explicit baseline read. This is the full
 * attached-Session set, not a list row's summary contract (see
 * `SessionListEntry.projectionValues`).
 */
export interface SessionProjectionSnapshot {
  readonly values: Readonly<Partial<SessionProjectionViewValues>>
  readonly state: 'idle' | 'loading' | 'ready' | 'migration-required' | 'error'
  readonly error: RemoteFailure | null
}

interface ProjectionInflight {
  readonly promise: Promise<void>
  readonly controller: AbortController
}

type ProjectionLoad = Omit<SessionProjectionSnapshot, 'values'>

type SessionListMutation =
  | { kind: 'upsert' | 'placeholder'; summary: SessionSummary }
  | { kind: 'remove'; sessionId: SessionId }
  | { kind: 'status'; sessionId: SessionId; running: boolean; agentAvailable: boolean }
  | { kind: 'activity'; sessionId: SessionId; updatedAt: number }
  /** Local first-send flip: the sender clears blank without waiting for a host frame. */
  | { kind: 'engaged'; sessionId: SessionId }

/** Instance cluster + frame entry + the session list. */
export class SessionManager {
  private readonly sessions = new Map<SessionId, Session>()
  /** In-flight Session disposals remain here after instances leave `sessions`, so manager disposal can await quiescence. */
  private readonly sessionDisposals = new Set<Promise<void>>()
  /**
   * Accepted/running presentation must survive a later empty-history list
   * response. Host-asserted running is recorded even before a row, instance, or
   * address holds the identity — the listing that would hold it may not have
   * landed yet — while the client-local acceptance callback requires a current
   * holder, because it can arrive from a replaced or already-dropped Session.
   */
  private readonly engagedSessions = new Set<SessionId>()
  private disposed = false
  /** Per-session projection value stores, retained independently of instance arrival (the
   *  title-snapshot precedent, generalized): push frames land here whether or not the Session
   *  is instantiated (list rows read the 'title' key), and an instantiated Session adopts the
   *  same store so history-baseline seeding and frames converge on one row set. */
  private readonly projectionStores = new Map<SessionId, ProjectionValueStore>()
  private summaries: SessionSummary[] = []
  private listState: 'idle' | 'loading' | 'error' = 'idle'
  /** Arrival phase; the pending → ready edge fires on the first successful pull (see SessionListPhase). */
  private listPhase: SessionListPhase = 'pending'
  private listError: RemoteFailure | null = null
  private listInflight: Promise<void> | null = null
  /** Active list request's mutation log; its identity also fences completion after reconnect. */
  private listMutations: SessionListMutation[] | null = null
  private readonly addresses = new Map<SessionId, SubagentAddress>()
  private readonly projectionLoads = new Map<SessionId, ProjectionLoad>()
  private readonly projectionInflight = new Map<SessionId, ProjectionInflight>()


  private listSnapshotCache: SessionListSnapshot
  /** Entry-identity cache (reference stability): list rebuilds reuse the previous entry
   *  object when every field matches — wire refreshes mint all-new summary objects, so identity
   *  must be recovered by value or every SessionListItem memo misses on every refresh. */
  private entryCache = new Map<SessionId, SessionListEntry>()
  private itemsCache: readonly SessionListEntry[] = []
  /** Per-session merged-row cache; an untouched summary/projection pair reuses its merged object. */
  private mergedCache = new Map<SessionId, {
    summary: SessionSummary
    projectionValues: Readonly<Partial<SessionProjectionMap>> | undefined
    blank: boolean
    value: TitledSessionSummary
  }>()
  private mergedItems: TitledSessionSummary[] = []
  /** Per-session projection block cache: stable values + load state keep the block identity. */
  private readonly projectionBlockCache = new Map<SessionId, {
    values: Readonly<Partial<SessionProjectionMap>>
    state: SessionProjectionSnapshot['state']
    error: RemoteFailure | null
    block: SessionProjectionSnapshot
  }>()
  private projectionOrder: readonly SessionId[] = []
  private projectionsBySessionCache: Readonly<Record<SessionId, SessionProjectionSnapshot>> = {}
  private builtSnapshot: SessionListSnapshot | undefined
  private readonly notifier = new Notifier(() => {
    this.listSnapshotCache = this.buildListSnapshot()
  })

  /** @param remote - generated Remote namespaces used by catalog and history readers. */
  constructor(private readonly remote: SessionRemotes) {
    this.listSnapshotCache = this.buildListSnapshot()
  }

  /**
   * Resolve an acquisition target without materializing a Session.
   * @param target - known identity or durable direct-parent address.
   * @returns the resolved identity with its explicit or catalog-derived history route installed.
   */
  resolveTarget(target: SessionTarget): SessionId {
    const id = typeof target === 'string' ? target : target.childSessionId
    const address = typeof target === 'string' ? this.subagentAddress(id) : target
    if (typeof target === 'string'
      && !this.sessions.has(id)
      && !this.summaries.some(summary => summary.sessionId === id)
      && address === undefined) {
      throw new Error(`sessions.retain: unknown session ${id}`)
    }
    if (address !== undefined) this.addresses.set(id, address)
    this.sessions.get(id)?.configureSubagent(address)
    return id
  }

  /**
   * Resolve an address for breadcrumb navigation without retaining transport authority.
   * @param sessionId - possible child id in received Session metadata.
   * @returns A retained address, then a catalog address, then an unknown-mode address
   *   from a listed subagent header; undefined without that evidence.
   */
  subagentAddress(sessionId: SessionId): SubagentAddress | undefined {
    const retained = this.addresses.get(sessionId)
    if (retained !== undefined) return retained
    for (const parentSessionId of this.projectionStores.keys()) {
      const child = this.projectionStores.get(parentSessionId)?.values().subagentCatalog
        ?.find(entry => entry.id === sessionId)
      if (child !== undefined && child.mode !== 'external') {
        return {
          parentSessionId,
          childSessionId: sessionId,
          mode: child.mode,
        }
      }
    }
    const summary = this.summaries.find(summary => summary.sessionId === sessionId)
    if (summary?.origin !== 'subagent' || summary.parentSessionId === undefined) return undefined
    return {
      parentSessionId: summary.parentSessionId,
      childSessionId: sessionId,
      mode: 'unknown',
    }
  }

  // ---- Instance management ----

  /**
   * Withdraw an exact Client instance before running its teardown callbacks.
   * @param sessionId - identity to withdraw.
   * @param expected - instance being released; a replacement is left untouched.
   * @returns completion of the detached instance's stream teardown.
   */
  drop(sessionId: SessionId, expected: Session): Promise<void> {
    const session = this.sessions.get(sessionId)
    if (session !== expected) return Promise.resolve()
    this.sessions.delete(sessionId)
    if (session.getSnapshot().removed) this.projectionStores.delete(sessionId)
    this.addresses.delete(sessionId)
    this.pruneEngagement(sessionId, this.retainedIds(this.summaries))
    return this.startSessionDisposal(session)
  }

  /**
   * Stop catalog requests and dispose every resident Session.
   * @returns once catalog requests and every Session stream have stopped.
   */
  async dispose(): Promise<void> {
    this.disposed = true
    this.listMutations = null
    this.listInflight = null
    this.engagedSessions.clear()
    const reads = [...this.projectionInflight.values()]
    for (const { controller } of reads) controller.abort()
    this.projectionInflight.clear()
    await Promise.all(reads.map(read => read.promise))
    const sessions = [...this.sessions.values()]
    this.sessions.clear()
    this.addresses.clear()
    for (const session of sessions) void this.startSessionDisposal(session)
    await this.drainSessionDisposals()
  }

  private startSessionDisposal(session: Session): Promise<void> {
    const disposal = session.dispose()
    this.sessionDisposals.add(disposal)
    void disposal.then(
      () => { this.sessionDisposals.delete(disposal) },
      () => { this.sessionDisposals.delete(disposal) },
    )
    return disposal
  }

  private async drainSessionDisposals(): Promise<void> {
    while (this.sessionDisposals.size > 0) {
      await Promise.allSettled([...this.sessionDisposals])
    }
  }

  /**
   * Lazy build: return the existing instance or construct one (no auto-open —
   * the reference allocator opens history after binding the scope).
   * New instances reconcile retained metadata before returning.
   * @param sessionId - the session to get.
   * @returns the resident instance.
   */
  get(sessionId: SessionId): Session {
    let session = this.sessions.get(sessionId)
    if (session === undefined) {
      session = this.createSession(sessionId)
      this.sessions.set(sessionId, session)
      // Sync the running and blank bits from the list snapshot into the new
      // instance (consistency when the list precedes open).
      const summary = this.summaries.find(s => s.sessionId === sessionId)
      if (summary !== undefined) {
        session.handleBlank(this.effectiveBlank(summary))
        session.handleRunning(summary.running)
      } else {
        const address = this.addresses.get(sessionId)
        const child = address === undefined ? undefined : this.projectionStores.get(address.parentSessionId)?.values().subagentCatalog
          ?.find(entry => entry.id === sessionId)
        if (child !== undefined && child.mode !== 'external') {
          // A catalogued child exists only after its delegated session has
          // durable history, even though child rows do not carry `blank`.
          session.handleBlank(false)
          session.handleRunning(false)
        } else {
          // Retained metadata may have notified before this Session existed.
          session.handleBlank(true)
        }
      }
    }
    return session
  }

  private createSession(sessionId: SessionId): Session {
    const address = this.addresses.get(sessionId)
    return new Session(sessionId, this.remote, {
      ...(address === undefined ? {} : { address }),
      // The sender's local first-send flip mirrors into the list row so the
      // session surfaces (lists filter on blank) before any host frame lands.
      onEngaged: (engaged) => {
        if (this.disposed || !this.retainedIds(this.summaries).has(engaged.sessionId)) return
        // An identity already on the ledger needs no second row mutation.
        if (!this.engagedSessions.has(engaged.sessionId)) {
          this.engagedSessions.add(engaged.sessionId)
          this.recordMutation({ kind: 'engaged', sessionId: engaged.sessionId })
        }
        this.sessions.get(engaged.sessionId)?.handleBlank(false)
      },
      projections: this.projectionStore(sessionId),
    })
  }

  private effectiveBlank(summary: SessionSummary): boolean {
    return summary.blank && !this.engagedSessions.has(summary.sessionId)
  }

  /**
   * Identities an engagement may still belong to: the given list rows, resident
   * Session instances, and retained child addresses.
   * @param summaries - list rows of the caller's snapshot.
   * @returns the retained identity set.
   */
  private retainedIds(summaries: readonly SessionSummary[]): Set<SessionId> {
    const retained = new Set(summaries.map(summary => summary.sessionId))
    for (const sessionId of this.sessions.keys()) retained.add(sessionId)
    for (const sessionId of this.addresses.keys()) retained.add(sessionId)
    return retained
  }

  /**
   * Forget one engagement that no retained identity holds.
   * @param sessionId - identity whose engagement may be dropped.
   * @param retained - identities from {@link retainedIds} for the caller's snapshot.
   */
  private pruneEngagement(sessionId: SessionId, retained: ReadonlySet<SessionId>): void {
    if (!retained.has(sessionId)) this.engagedSessions.delete(sessionId)
  }

  /** Resident per-session projection store (create-on-demand; outlives instantiation). */
  private projectionStore(sessionId: SessionId): ProjectionValueStore {
    let store = this.projectionStores.get(sessionId)
    if (store === undefined) {
      store = new ProjectionValueStore()
      const projections = store
      store.subscribeAny(() => {
        // Newer history or control metadata corrects a resident Session's stale list hint.
        if (projections.values().sessionListMetadata?.blank === false) {
          this.sessions.get(sessionId)?.handleBlank(false)
        }
        this.notifier.markDirty()
      })
      this.projectionStores.set(sessionId, store)
    }
    return store
  }

  /** Drop every per-session cache entry that a removed Session no longer needs. */
  private forgetSessionCache(sessionId: SessionId): void {
    this.projectionStores.delete(sessionId)
    this.projectionBlockCache.delete(sessionId)
    this.mergedCache.delete(sessionId)
    this.entryCache.delete(sessionId)
    this.projectionLoads.delete(sessionId)
    const inflight = this.projectionInflight.get(sessionId)
    if (inflight !== undefined) {
      inflight.controller.abort()
      this.projectionInflight.delete(sessionId)
    }
  }

  /**
   * Prune per-session stores and read state for identities absent from a full
   * list refresh, keeping resident Sessions, retained addresses, and catalog
   * parents (plus their non-external children) that still provide metadata.
   */
  private pruneAbsentSessionCaches(
    retained: ReadonlySet<SessionId>,
    storesBeforePull: ReadonlySet<SessionId>,
    removedSincePull: ReadonlySet<SessionId>,
  ): void {
    const keep = new Set(retained)
    // An explicit projection read started during the pull (for example the
    // reconnect refresh of previously requested Sessions) keeps its store.
    for (const sessionId of this.projectionInflight.keys()) {
      if (!removedSincePull.has(sessionId)) keep.add(sessionId)
    }
    for (const [sessionId, store] of this.projectionStores) {
      const catalog = store.values().subagentCatalog
      if (catalog === undefined || catalog.length === 0) continue
      keep.add(sessionId)
      for (const child of catalog) {
        if (child.mode !== 'external') keep.add(child.id)
      }
    }
    for (const sessionId of [...this.projectionStores.keys()]) {
      if (keep.has(sessionId)) continue
      if (!storesBeforePull.has(sessionId) && !removedSincePull.has(sessionId)) continue
      this.forgetSessionCache(sessionId)
    }
    for (const sessionId of [...this.projectionLoads.keys()]) {
      if (!keep.has(sessionId) && (storesBeforePull.has(sessionId) || removedSincePull.has(sessionId))) {
        this.projectionLoads.delete(sessionId)
      }
    }
    for (const [sessionId, inflight] of [...this.projectionInflight]) {
      if (!keep.has(sessionId) && (storesBeforePull.has(sessionId) || removedSincePull.has(sessionId))) {
        inflight.controller.abort()
        this.projectionInflight.delete(sessionId)
      }
    }
  }

  /**
   * Read projections without starting migration; retry failed or migration-deferred reads.
   * @param sessionId - Session to inspect without opening its conversation.
   * @returns completion of the current or newly started read.
   */
  refreshProjections(sessionId: SessionId): Promise<void> {
    const existing = this.projectionInflight.get(sessionId)
    if (existing !== undefined) return existing.promise
    if (this.projectionLoads.get(sessionId)?.state === 'ready') return Promise.resolve()
    const controller = new AbortController()
    const store = this.projectionStore(sessionId)
    const initialValues = store.values()
    this.projectionLoads.set(sessionId, { state: 'loading', error: null })
    this.notifier.markDirty()
    const operation = (async () => {
      try {
        const result = await this.remote.session.projections({ sessionId }, controller.signal)
        if (controller.signal.aborted || this.projectionStores.get(sessionId) !== store) return
        if (result.ok) {
          const value = result.value
          if (value !== null) {
            switch (value.kind) {
              case 'sequenced':
                store.seed({ values: value.values, asOfSeq: sessionSeqCursor(value.asOfSeq) })
                break
              case 'migration-required':
                store.applyCached(value.values)
                break
              default:
                assertNever(value, 'session projections result')
            }
          } else if (store.values() === initialValues) {
            // A later frame proves existence independently of an earlier missing read.
            store.clear()
          }
          this.projectionLoads.set(sessionId, {
            state: value?.kind === 'migration-required' ? 'migration-required' : 'ready',
            error: null,
          })
        } else {
          this.projectionLoads.set(sessionId, { state: 'error', error: result.error })
        }
      } catch (error: unknown) {
        if (controller.signal.aborted) return
        if (!isRemoteFailure(error)) throw error
        this.projectionLoads.set(sessionId, { state: 'error', error })
      } finally {
        if (!controller.signal.aborted) {
          this.projectionInflight.delete(sessionId)
          this.notifier.markDirty()
        }
      }
    })()
    this.projectionInflight.set(sessionId, { promise: operation, controller })
    return operation
  }

  // ---- List API ----

  /** Full refresh via session.list (single-flight within one Host generation). */
  refreshList(): Promise<void> {
    if (this.listInflight !== null) return this.listInflight
    this.listState = 'loading'
    this.listError = null
    const established = this.summaries
    // Stores created by live frames after this pull starts may belong to a
    // Session announced after the response snapshot; only pre-existing stores
    // (and identities removed during the pull) are pruned on its completion.
    const storesBeforePull = new Set(this.projectionStores.keys())
    const mutations: SessionListMutation[] = []
    this.listMutations = mutations
    this.notifier.markDirty()
    this.listInflight = (async () => {
      try {
        const result = await this.remote.session.list({})
        if (this.listMutations !== mutations) return
        if (result.ok) {
          const baseline: SessionSummary[] = this.listPhase === 'pending'
            ? [...result.value.items]
            : mergeOrderedBaseline(established, result.value.items, summary => summary.sessionId)
          // A removal supersedes running observed in the pull, including after re-addition.
          const removedSincePull = new Set<SessionId>()
          for (const mutation of mutations) {
            if (mutation.kind === 'remove') removedSincePull.add(mutation.sessionId)
          }
          for (const s of baseline) {
            if (s.running && !removedSincePull.has(s.sessionId)) this.engagedSessions.add(s.sessionId)
          }
          const summaries = mutations.reduce(applyMutation, baseline)
          this.summaries = summaries
          // A full list can remove identities without a removal frame.
          const retained = this.retainedIds(summaries)
          for (const sessionId of this.engagedSessions) this.pruneEngagement(sessionId, retained)
          this.listState = 'idle'
          this.listPhase = 'ready'

          // Resident Sessions and list rows share one display blank, reconciled with the metadata projection.
          for (const s of this.summaries) {
            const session = this.sessions.get(s.sessionId)
            if (session === undefined) continue
            session.handleRemoved(false)
            session.handleBlank(this.effectiveBlank(s))
            session.handleRunning(s.running)
          }
          // Land each row's projection block in the per-session value store
          // (cold titles surface without opening the session). A list block is
          // partial — only the keys its source holds — so an absent key never
          // clears; how the present keys merge depends on the block's kind.
          for (const s of result.value.items) {
            if (s.projections !== undefined) this.applyListBlock(s.sessionId, s.projections)
          }
          this.pruneAbsentSessionCaches(retained, storesBeforePull, removedSincePull)
        } else {
          this.listState = 'error'
          this.listError = result.error
        }
      } catch (error) {
        if (!isRemoteFailure(error)) throw error
        if (this.listMutations !== mutations) return
        this.listState = 'error'
        this.listError = error
      } finally {
        if (this.listMutations === mutations) {
          this.listMutations = null
          this.listInflight = null
          this.notifier.markDirty()
        }
      }
    })()
    return this.listInflight
  }

  /**
   * Stream ranked content search hits as the Host's index finds them, without adding transient
   * query state to the list snapshot.
   * @param request - search text, archived-Session choice, and follow-up `expanded`, `seen`, and `continuation` options.
   * @param signal - cancellation for a superseded search; it closes the Remote stream.
   * @returns `matches` batches followed by one `done` frame; a transport or Host failure rejects iteration.
   */
  searchStream(request: SessionSearchStreamRequest, signal: AbortSignal): AsyncIterable<SessionSearchFrame> {
    return this.remote.session.searchStream(request, signal)
  }

  /**
   * Contract session.create; on success merge into summaries immediately (no
   * wait for the next refresh). A created session is blank by definition
   * (entity birth precedes the first message).
   * @param opts - target workspace or working directory, an optional blank Session to reuse, and an optional Agent preset.
   * @returns the create result, naming the Session the Host created or reused.
  */
  async create(
    opts: {
      workspaceId?: WorkspaceId
      cwd?: string
      sessionId?: SessionId
      agentPreset?: string
    } = {},
  ): Promise<RemoteResult<{ sessionId: SessionId }>> {
    const shared = {
      ...(opts.sessionId === undefined ? {} : { sessionId: opts.sessionId }),
      ...(opts.agentPreset === undefined ? {} : { agentPreset: opts.agentPreset }),
    }
    const payload = opts.workspaceId !== undefined
      ? { workspaceId: opts.workspaceId, ...shared }
      : { ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }), ...shared }
    const result = await this.remote.session.create(payload)
    if (result.ok) {
      this.recordMutation({ kind: 'placeholder', summary: { agentAvailable: true,
        sessionId: result.value.sessionId, updatedAt: Date.now(), running: false, blank: true,
        ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
      } })
    } else {
      const publishedSessionId = workspaceAttachSessionId(result.error)
      // Publication precedes attachment. The error's id is a real Session,
      // so expose it immediately as Ungrouped while the caller keeps the
      // prompt buffer and decides whether to retry attachment.
      if (publishedSessionId !== undefined) {
        this.recordMutation({ kind: 'placeholder', summary: { agentAvailable: true,
          sessionId: publishedSessionId,
          updatedAt: Date.now(),
          running: false,
          blank: true,
        } })
      }
    }
    return result
  }

  /**
   * Contract session.fork; on success merge the child into summaries
   * immediately (same synchronous-addressability guarantee as create).
   * Blankness starts provisionally true so the authoritative Host summary can
   * preserve it or lower it after an exact cut before the first `turn/start`.
   * The child records no source. A child published before Workspace
   * attachment fails is also reconciled into the list.
   * @param opts - source session, optional exact inclusive boundary seq, and permission to start migration.
   * @returns the fork result (the child session id).
   */
  async fork(
    opts: { sessionId: SessionId; atSeq?: SessionSeq; allowMigration?: boolean; undoLastPrompt?: boolean },
  ): Promise<RemoteResult<SessionForkValue>> {
    const source = this.summaries.find(s => s.sessionId === opts.sessionId)
    const result = await this.remote.session.fork({
      sessionId: opts.sessionId,
      ...opts.atSeq === undefined ? {} : { atSeq: opts.atSeq },
      ...opts.allowMigration === undefined ? {} : { allowMigration: opts.allowMigration },
      ...opts.undoLastPrompt === true ? { undoLastPrompt: true } : {},
    })
    const childId = result.ok
      ? result.value.sessionId
      : workspaceAttachSessionId(result.error)
    if (childId !== undefined) {
      this.recordMutation({ kind: 'placeholder', summary: { agentAvailable: true,
        sessionId: childId, updatedAt: Date.now(), running: false, blank: true,
        ...(source?.cwd !== undefined ? { cwd: source.cwd } : {}),
      } })
    }
    return result
  }

  /**
   * Rename a Session and update its title projection without opening its history.
   * @param sessionId - Session to rename.
   * @param title - raw title text for Host normalization.
   * @returns the accepted title and event position, or the Remote failure.
   */
  async rename(sessionId: SessionId, title: string): Promise<RemoteResult<SessionRenameValue>> {
    const result = await this.remote.session.rename({ sessionId, title })
    if (result.ok) {
      this.projectionStore(sessionId).apply('title', result.value.title, SessionSeq(result.value.seq))
    }
    return result
  }

  /**
   * Merge a Host summary, replacing live state and filling missing metadata.
   * Local create/fork placeholders only fill metadata on an existing row.
   */
  private mergeSummary(summary: SessionSummary): void {
    this.recordMutation({ kind: 'upsert', summary })
  }

  /** Apply immediately and retain for replay when a list response is in flight. */
  private recordMutation(mutation: SessionListMutation): void {
    if (this.disposed) return
    this.listMutations?.push(mutation)
    this.summaries = applyMutation(this.summaries, mutation)
    this.notifier.markDirty()
  }

  // ---- Subscription API (for useSessionList) ----

  /**
   * uSES subscription entry for useSessionList.
   * @param listener - change callback.
   * @returns the unsubscribe function.
   */
  subscribe(listener: () => void): () => void {
    return this.notifier.subscribe(listener)
  }

  /**
   * Cached list snapshot (rebuilt lazily when dirty with no listeners).
   * @returns the cached reference (stable until the next flush).
   */
  getListSnapshot(): SessionListSnapshot {
    this.notifier.ensureFresh()
    return this.listSnapshotCache
  }

  /**
   * Read cached projection values for a Session that may exist only in a loaded subagent catalog.
   * @param sessionId - Session whose control or history baseline supplied projections.
   * @returns current values, or undefined before any projection store exists.
   */
  projectionValues(sessionId: SessionId): Readonly<Partial<SessionProjectionMap>> | undefined {
    return this.projectionStores.get(sessionId)?.values()
  }

  // ---- Live control and Host-event sinks ----

  /**
   * Apply a complete control baseline or one later per-event projection frame.
   * @param frame - baseline or live per-event projection change from Session Controller.
   */
  handleControlFrame(frame: SessionControlFrame): void {
    if (frame.type === 'baseline') {
      this.replaceControlBaseline(frame.value)
      return
    }
    const store = this.projectionStore(frame.sessionId)
    const seq = SessionSeq(frame.seq)
    for (const change of frame.changes) store.apply(change.key, change.val, seq)
    this.notifier.markDirty()
  }

  private replaceControlBaseline(baseline: SessionControlBaseline): void {

    for (const [sessionId, block] of Object.entries(baseline.projections)) {
      const store = this.projectionStore(sessionId as SessionId)
      const asOfSeq = sessionSeqCursor(block.asOfSeq)
      store.seed({ ...block, asOfSeq })
    }
    this.notifier.markDirty()
  }

  /**
   * Apply one Session-list addition forwarded through `ctx.remote.$on`.
   * @param summary - current Host summary for the added Session.
   */
  handleSessionAdded(summary: SessionSummary): void {
    const { sessionId } = summary
    const released = !summary.agentAvailable
      && this.summaries.some(row => row.sessionId === sessionId && row.agentAvailable)
    this.mergeSummary(summary)
    if (!this.disposed && summary.running) this.engagedSessions.add(sessionId)
    const session = this.sessions.get(sessionId)
    session?.handleRemoved(false)
    session?.handleBlank(this.effectiveBlank(summary))
    if (released) {
      session?.handleRunning(false)
      this.discardReleasedProjections(sessionId)
    }
    if (summary.projections !== undefined) this.applyListBlock(sessionId, summary.projections)
  }

  /**
   * Merge one list-surface projection block by the sequence space it declares.
   * A `sequenced` block came from the Host's live registry for an attached
   * Session, so each key lands under higher-seq-wins against that Session's
   * baselines and frames. A `cached` block was viewed from the persisted
   * checkpoint by a header-only listing: its watermark is not comparable with
   * this connection's seqs, so it only fills keys no sequenced row holds.
   */
  private applyListBlock(sessionId: SessionId, block: SessionProjectionHints): void {
    const store = this.projectionStore(sessionId)
    switch (block.kind) {
      case 'sequenced': {
        const seq = sessionSeqCursor(block.asOfSeq)
        for (const [key, value] of Object.entries(block.values)) store.apply(key, value, seq)
        return
      }
      case 'cached':
        store.applyCached(block.values)
        return
      default:
        assertNever(block.kind, 'session list projection block kind')
    }
  }

  /**
   * Apply one permanent-deletion notification forwarded through `ctx.remote.$on`.
   * The row and its cached projections go even for a durable subagent, whose
   * history a release keeps listed but a deletion removes.
   * @param sessionId - removed Session identity.
   */
  handleSessionRemoved(sessionId: SessionId): void {
    this.recordMutation({ kind: 'remove', sessionId })
    this.sessions.get(sessionId)?.handleRemoved(true)
    this.addresses.delete(sessionId)
    this.forgetSessionCache(sessionId)
    this.pruneEngagement(sessionId, this.retainedIds(this.summaries))
  }

  /**
   * Stop the projection work of a Session whose Agent the Host released and discard its projections.
   * Their sequence numbers belong to the released Agent's Host Session, so the summary that reports the
   * release re-seeds them. A durable subagent keeps its projections as readable history, and a store
   * holding a subagent catalog keeps its children addressable. A resident Session and its subscribers hold
   * the store, so it is emptied in place.
   */
  private discardReleasedProjections(sessionId: SessionId): void {
    this.pruneEngagement(sessionId, this.retainedIds(this.summaries))
    this.projectionInflight.get(sessionId)?.controller.abort()
    this.projectionInflight.delete(sessionId)
    this.projectionLoads.delete(sessionId)
    const durableSubagent = this.subagentAddress(sessionId) !== undefined
      || this.summaries.some(summary => summary.sessionId === sessionId && summary.origin === 'subagent')
    const catalog = this.projectionStores.get(sessionId)?.values().subagentCatalog
    if (durableSubagent || (catalog !== undefined && catalog.length > 0)) return
    if (this.sessions.has(sessionId)) this.projectionStores.get(sessionId)?.clear()
    else this.projectionStores.delete(sessionId)
    this.notifier.markDirty()
  }

  /**
   * Apply one live Agent running-state change.
   * @param sessionId - Session whose Agent state changed.
   * @param running - current Agent running state.
   */
  handleSessionStatus(sessionId: SessionId, running: boolean): void {
    if (!this.disposed && running) this.engagedSessions.add(sessionId)
    this.recordMutation({ kind: 'status', sessionId, running, agentAvailable: true })
    this.sessions.get(sessionId)?.handleRunning(running)
  }

  /**
   * Advance Session-list activity from one user-authored durable message.
   * @param sessionId - Session whose activity changed.
   * @param updatedAt - durable message timestamp.
   */
  handleSessionActivity(sessionId: SessionId, updatedAt: number): void {
    this.recordMutation({ kind: 'activity', sessionId, updatedAt })
  }

  /**
   * Surface one live Agent failure on an already-materialized Session.
   * @param sessionId - Session whose Agent failed.
   * @param message - caller-visible failure description.
   */
  handleSessionError(sessionId: SessionId, message: string): void {
    this.sessions.get(sessionId)?.handleAgentError(message)
  }

  /**
   * Repair one re-established Host-event generation with queryable baselines.
   * Discard old projection cuts before new queries, including cold Sessions
   * absent from the process-local control baseline.
   * Opened Session follow streams resume independently through API Gateway.
   */
  handleConnected(): void {
    for (const store of this.projectionStores.values()) store.clear()
    this.listMutations = null
    this.listInflight = null
    void this.refreshList()
    const parents = new Set(this.projectionLoads.keys())
    for (const id of this.sessions.keys()) {
      const address = this.addresses.get(id)
      if (address !== undefined) parents.add(address.parentSessionId)
    }
    for (const { controller } of this.projectionInflight.values()) controller.abort()
    this.projectionInflight.clear()
    this.projectionLoads.clear()
    for (const parentSessionId of parents) void this.refreshProjections(parentSessionId)
  }

  private buildListSnapshot(): SessionListSnapshot {
    const summaries = this.summaries
    const merged: TitledSessionSummary[] = []
    let mergedSame = summaries.length === this.mergedItems.length
    let sawUncached = false
    const mergedCacheSizeBefore = this.mergedCache.size
    for (const summary of summaries) {
      const sessionId = summary.sessionId
      // List rows read the generic 'title' projection key (host-computed unit
      // value; there is no dedicated title frame).
      const projectionStore = this.projectionStores.get(sessionId)
      const projectionValues = projectionStore?.values()
      const metadata = projectionValues?.sessionListMetadata
      const blank = this.effectiveBlank(summary) && metadata?.blank !== false
      const cached = this.mergedCache.get(sessionId)
      let value: TitledSessionSummary
      if (cached !== undefined && cached.summary === summary
        && cached.projectionValues === projectionValues && cached.blank === blank) {
        value = cached.value
      } else {
        if (cached === undefined) sawUncached = true
        const title = projectionStore?.get('title')
        value = {
          ...summary,
          // Cached list hints can precede a history opening or control update.
          blank,
          updatedAt: Math.max(summary.updatedAt, metadata?.lastPromptAt ?? 0),
          ...(typeof title === 'string' && title !== '' ? { title } : {}),
          ...(projectionValues === undefined ? {} : { projectionValues }),
        }
        this.mergedCache.set(sessionId, { summary, projectionValues, blank, value })
      }
      const position = merged.length
      merged.push(value)
      if (mergedSame && value !== this.mergedItems[position]) mergedSame = false
    }
    if (sawUncached || mergedCacheSizeBefore > summaries.length) {
      const live = new Set(summaries.map(summary => summary.sessionId))
      for (const sessionId of this.mergedCache.keys()) {
        if (!live.has(sessionId)) this.mergedCache.delete(sessionId)
      }
    }
    if (!mergedSame) {
      const fresh = flattenLineage(merged)
      const items: SessionListEntry[] = []
      let sawUncachedEntry = false
      for (const entry of fresh) {
        const prev = this.entryCache.get(entry.sessionId)
        if (
          prev !== undefined && prev.updatedAt === entry.updatedAt && prev.running === entry.running
          && prev.blank === entry.blank
          && prev.parentSessionId === entry.parentSessionId && prev.cwd === entry.cwd
          && prev.origin === entry.origin && prev.title === entry.title && prev.depth === entry.depth
          && prev.formatStatus === entry.formatStatus
          && prev.projectionValues === entry.projectionValues
        ) {
          items.push(prev)
        } else {
          if (prev === undefined) sawUncachedEntry = true
          this.entryCache.set(entry.sessionId, entry)
          items.push(entry)
        }
      }
      const previousCount = this.itemsCache.length
      const sameOrder = items.length === previousCount && items.every((entry, index) => entry === this.itemsCache[index])
      if (!sameOrder) this.itemsCache = items
      if (sawUncachedEntry || items.length < previousCount || this.entryCache.size !== items.length) {
        const itemIds = new Set(items.map(entry => entry.sessionId))
        for (const id of this.entryCache.keys()) {
          if (!itemIds.has(id)) this.entryCache.delete(id)
        }
      }
      this.mergedItems = merged
    }
    const projectionsBySession = this.buildProjectionsBySession()
    const previous = this.builtSnapshot
    const snapshot = previous !== undefined
      && previous.items === this.itemsCache
      && previous.state === this.listState
      && previous.phase === this.listPhase
      && previous.error === this.listError
      && previous.projectionsBySession === projectionsBySession
      ? previous
      : {
        items: this.itemsCache,
        state: this.listState,
        phase: this.listPhase,
        error: this.listError,
        projectionsBySession,
      }
    this.builtSnapshot = snapshot
    return snapshot
  }

  /**
   * Projection blocks keyed by Session, preserving each unchanged block and the
   * outer record so a per-session update only replaces that Session's entry.
   */
  private buildProjectionsBySession(): Readonly<Record<SessionId, SessionProjectionSnapshot>> {
    let changed = this.projectionStores.size !== this.projectionOrder.length
    for (const [sessionId, store] of this.projectionStores) {
      const values = store.values()
      const load = this.projectionLoads.get(sessionId)
      const state = load?.state ?? 'idle'
      const error = load?.error ?? null
      const cached = this.projectionBlockCache.get(sessionId)
      if (cached === undefined || cached.values !== values || cached.state !== state || cached.error !== error) {
        changed = true
        this.projectionBlockCache.set(sessionId, {
          values, state, error, block: { values, state, error },
        })
      }
    }
    if (!changed) {
      let index = 0
      for (const sessionId of this.projectionStores.keys()) {
        if (this.projectionOrder[index++] !== sessionId) {
          changed = true
          break
        }
      }
    }
    if (!changed) return this.projectionsBySessionCache
    for (const sessionId of this.projectionBlockCache.keys()) {
      if (!this.projectionStores.has(sessionId)) this.projectionBlockCache.delete(sessionId)
    }
    const next: Record<SessionId, SessionProjectionSnapshot> = {}
    const order: SessionId[] = []
    for (const sessionId of this.projectionStores.keys()) {
      order.push(sessionId)
      const cached = this.projectionBlockCache.get(sessionId)
      if (cached !== undefined) next[sessionId] = cached.block
    }
    this.projectionOrder = order
    this.projectionsBySessionCache = next
    return next
  }
}

/** Apply one list mutation without deriving display order. */
function applyMutation(summaries: readonly SessionSummary[], mutation: SessionListMutation): SessionSummary[] {
  switch (mutation.kind) {
    case 'upsert':
    case 'placeholder': {
      const existing = summaries.find(summary => summary.sessionId === mutation.summary.sessionId)
      if (existing === undefined) return [mutation.summary, ...summaries]
      const filled: SessionSummary = {
        ...existing,
        // Blank only lowers: a stale true (session-added racing the local
        // first send) never re-hides an already-surfaced session.
        blank: existing.blank && mutation.summary.blank,
        ...(mutation.kind === 'upsert' ? {
          agentAvailable: mutation.summary.agentAvailable,
          running: mutation.summary.running,
          ...(mutation.summary.formatStatus === undefined ? {} : { formatStatus: mutation.summary.formatStatus }),
        } : {}),
        ...(existing.cwd === undefined && mutation.summary.cwd !== undefined ? { cwd: mutation.summary.cwd } : {}),
        ...(existing.parentSessionId === undefined && mutation.summary.parentSessionId !== undefined
          ? { parentSessionId: mutation.summary.parentSessionId } : {}),
        ...(existing.origin === undefined && mutation.summary.origin !== undefined
          ? { origin: mutation.summary.origin } : {}),
      }
      if (filled.cwd === existing.cwd && filled.parentSessionId === existing.parentSessionId
        && filled.origin === existing.origin && filled.blank === existing.blank
        && filled.agentAvailable === existing.agentAvailable && filled.running === existing.running
        && filled.formatStatus === existing.formatStatus
      ) return [...summaries]
      return summaries.map(summary => summary.sessionId === mutation.summary.sessionId ? filled : summary)
    }
    case 'remove':
      return summaries.filter(summary => summary.sessionId !== mutation.sessionId)
    case 'status':
      // Running converts display state; it does not establish durable history.
      return summaries.map(summary => summary.sessionId === mutation.sessionId
        && (summary.running !== mutation.running
          || summary.agentAvailable !== mutation.agentAvailable || (mutation.running && summary.blank))
        ? { ...summary, running: mutation.running, agentAvailable: mutation.agentAvailable, blank: summary.blank && !mutation.running }
        : summary)
    case 'activity':
      return summaries.map(summary => summary.sessionId === mutation.sessionId
        && mutation.updatedAt > summary.updatedAt
        ? { ...summary, updatedAt: mutation.updatedAt }
        : summary)
    case 'engaged':
      return summaries.map(summary => summary.sessionId === mutation.sessionId && summary.blank
        ? { ...summary, blank: false }
        : summary)
  }
}

/** Temporary source-plane bridge while the Host contract and client project build independently. */
function workspaceAttachSessionId(error: RemoteFailure): SessionId | undefined {
  return error.code === 'session/workspace-attach-failed' ? error.details.sessionId : undefined
}
