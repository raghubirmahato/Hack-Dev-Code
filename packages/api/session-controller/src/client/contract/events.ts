/** Observable contiguous Session event window consumed by domain assemblers. */
import { notifySubscribers, type ObservableSnapshot } from '@hackdevcode/dsh-client-store'
import type { LlmAttemptId, StreamChunk } from '@hackdevcode/dsh-llm/types'
import type { SessionEvent } from '@hackdevcode/dsh-session/types'

/** Client-only live chunk presentation; `seq` orders the transient row between durable Session seqs. */
export interface AssistantLiveChunkEvent {
  readonly type: 'assistant/live-chunk'
  readonly seq: number
  readonly time: number
  readonly data: {
    readonly attemptId: LlmAttemptId
    readonly turn: number
    readonly step: number
    readonly chunk: StreamChunk
  }
}

/** Current durable Session event or one client-only live chunk presentation. */
export type SessionEventLike = SessionEvent | AssistantLiveChunkEvent

/** Client history entry retaining its coarse transport discriminator. */
export type SessionEventLikeEntry =
  | { readonly type: 'event'; readonly event: SessionEvent }
  | { readonly type: 'transient'; readonly event: AssistantLiveChunkEvent }

/** Scalar live entry accepted by append-only Client paths. */
export type SessionLiveEventEntry = Extract<SessionEventLikeEntry, { readonly type: 'event' }>
/** Durable Assistant event that atomically supersedes one attempt's transient rows. */
export interface SessionAssistantSettlementEntry {
  readonly type: 'event'
  readonly event: SessionEvent<'assistant/message'> | SessionEvent<'assistant/attempt'>
}
/** Client-only Assistant frame admitted outside durable cursor algebra. */
export type SessionTransientEventEntry = Extract<SessionEventLikeEntry, { readonly type: 'transient' }>

interface EventWindowLeaf {
  readonly kind: 'leaf'
  readonly entries: readonly SessionEventLikeEntry[]
  readonly length: number
  /** Highest event seq in this subtree; `-Infinity` for an empty window. */
  readonly maxSeq: number
  /** Attempt ids with at least one transient row in this subtree. */
  readonly transients: ReadonlySet<LlmAttemptId> | undefined
}

interface EventWindowConcat {
  readonly kind: 'concat'
  readonly left: EventWindowNode
  readonly right: EventWindowNode
  readonly length: number
  /** Highest event seq in this subtree; `-Infinity` for an empty window. */
  readonly maxSeq: number
  /** Attempt ids with at least one transient row in this subtree. */
  readonly transients: ReadonlySet<LlmAttemptId> | undefined
}

type EventWindowNode = EventWindowLeaf | EventWindowConcat

const EMPTY_LEAF: EventWindowLeaf = {
  kind: 'leaf',
  entries: [],
  length: 0,
  maxSeq: -Infinity,
  transients: undefined,
}

function mergeTransients(
  left: ReadonlySet<LlmAttemptId> | undefined,
  right: ReadonlySet<LlmAttemptId> | undefined,
): ReadonlySet<LlmAttemptId> | undefined {
  if (left === undefined) return right
  if (right === undefined) return left
  let merged: Set<LlmAttemptId> | undefined
  for (const attemptId of right) {
    if (!left.has(attemptId)) {
      merged ??= new Set(left)
      merged.add(attemptId)
    }
  }
  return merged ?? left
}

function makeLeaf(entries: readonly SessionEventLikeEntry[]): EventWindowLeaf {
  if (entries.length === 0) return EMPTY_LEAF
  let maxSeq = -Infinity
  let transients: Set<LlmAttemptId> | undefined
  // Indexed traversal keeps window metadata independent from the caller's
  // array iterator (settlement must not force a full materialization pass).
  for (let index = 0; index < entries.length; index++) {
    const candidate = entries[index]
    if (candidate === undefined) continue
    const seq = candidate.event.seq
    if (seq > maxSeq) maxSeq = seq
    if (candidate.type === 'transient') {
      transients ??= new Set<LlmAttemptId>()
      transients.add(candidate.event.data.attemptId)
    }
  }
  return { kind: 'leaf', entries, length: entries.length, maxSeq, transients }
}

function concat(left: EventWindowNode, right: EventWindowNode): EventWindowNode {
  if (left.length === 0) return right
  if (right.length === 0) return left
  return {
    kind: 'concat',
    left,
    right,
    length: left.length + right.length,
    maxSeq: Math.max(left.maxSeq, right.maxSeq),
    transients: mergeTransients(left.transients, right.transients),
  }
}

function hasTransientAttempt(node: EventWindowNode, attemptId: LlmAttemptId): boolean {
  return node.transients !== undefined && node.transients.has(attemptId)
}

function filterLeafAttempt(leaf: EventWindowLeaf, attemptId: LlmAttemptId): EventWindowLeaf {
  const kept: SessionEventLikeEntry[] = []
  for (let index = 0; index < leaf.entries.length; index++) {
    const candidate = leaf.entries[index]
    if (candidate === undefined) continue
    if (candidate.type === 'transient' && candidate.event.data.attemptId === attemptId) continue
    kept.push(candidate)
  }
  if (kept.length === leaf.entries.length) return leaf
  return makeLeaf(kept)
}

/**
 * Remove one attempt's transient rows without traversing subtrees whose
 * metadata proves they hold none of that attempt's transients.
 */
function removeAttempt(root: EventWindowNode, attemptId: LlmAttemptId): EventWindowNode {
  if (!hasTransientAttempt(root, attemptId)) return root
  interface RemovalTask {
    readonly node: EventWindowNode
    readonly visited: boolean
  }
  const tasks: RemovalTask[] = [{ node: root, visited: false }]
  const replaced = new Map<EventWindowNode, EventWindowNode>()
  while (tasks.length > 0) {
    const task = tasks.pop() as RemovalTask
    const node = task.node
    if (!hasTransientAttempt(node, attemptId)) {
      replaced.set(node, node)
      continue
    }
    if (node.kind === 'leaf') {
      replaced.set(node, filterLeafAttempt(node, attemptId))
      continue
    }
    if (!task.visited) {
      tasks.push({ node, visited: true })
      tasks.push({ node: node.right, visited: false })
      tasks.push({ node: node.left, visited: false })
      continue
    }
    const left = replaced.get(node.left) ?? node.left
    const right = replaced.get(node.right) ?? node.right
    replaced.set(node, left === node.left && right === node.right ? node : concat(left, right))
  }
  return replaced.get(root) ?? root
}

/**
 * Insert one durable settlement at the first entry whose seq exceeds its seq,
 * or append it when every entry is older. Subtrees with no larger seq are
 * skipped through metadata instead of materializing the complete window.
 */
function insertOrdered(root: EventWindowNode, entry: SessionAssistantSettlementEntry): EventWindowNode {
  const target = entry.event.seq
  if (root.length === 0) return makeLeaf([entry])
  if (root.maxSeq <= target) return concat(root, makeLeaf([entry]))
  interface DescentStep {
    readonly node: EventWindowConcat
    readonly descendedLeft: boolean
  }
  const path: DescentStep[] = []
  let node = root
  while (node.kind === 'concat') {
    if (node.left.maxSeq > target) {
      path.push({ node, descendedLeft: true })
      node = node.left
    } else {
      path.push({ node, descendedLeft: false })
      node = node.right
    }
  }
  let insertionIndex = 0
  while (insertionIndex < node.entries.length) {
    const candidate = node.entries[insertionIndex]
    if (candidate !== undefined && candidate.event.seq > target) break
    insertionIndex += 1
  }
  const nextEntries: SessionEventLikeEntry[] = []
  for (let index = 0; index < insertionIndex; index++) {
    const candidate = node.entries[index]
    if (candidate !== undefined) nextEntries.push(candidate)
  }
  nextEntries.push(entry)
  for (let index = insertionIndex; index < node.entries.length; index++) {
    const candidate = node.entries[index]
    if (candidate !== undefined) nextEntries.push(candidate)
  }
  let result: EventWindowNode = makeLeaf(nextEntries)
  for (let index = path.length - 1; index >= 0; index--) {
    const step = path[index]
    if (step === undefined) continue
    result = step.descendedLeft
      ? concat(result, step.node.right)
      : concat(step.node.left, result)
  }
  return result
}

function materialize(node: EventWindowNode): readonly SessionEventLikeEntry[] {
  if (node.kind === 'leaf') return node.entries
  const entries = new Array<SessionEventLikeEntry>(node.length)
  const pending: EventWindowNode[] = [node]
  let index = 0
  while (pending.length > 0) {
    const current = pending.pop() as EventWindowNode
    if (current.kind === 'concat') {
      pending.push(current.right, current.left)
      continue
    }
    for (const entry of current.entries) {
      entries[index] = entry
      index += 1
    }
  }
  return entries
}

function windowSnapshot(
  node: EventWindowNode,
  hasMore: boolean,
  revision: number,
  change: SessionEventChange,
): SessionEventWindow {
  let entries: readonly SessionEventLikeEntry[] | undefined
  return {
    get entries() {
      entries ??= materialize(node)
      return entries
    },
    hasMore,
    revision,
    change,
  }
}

/** Exact delta that produced the latest event-window revision. */
export type SessionEventChange =
  | { readonly kind: 'replace'; readonly entries: readonly SessionEventLikeEntry[] }
  | { readonly kind: 'prepend'; readonly entries: readonly SessionEventLikeEntry[] }
  | { readonly kind: 'append'; readonly entries: readonly SessionEventLikeEntry[] }
  | {
    readonly kind: 'settle-assistant'
    readonly attemptId: LlmAttemptId
    readonly entry?: SessionAssistantSettlementEntry
  }

/** Current contiguous event window and its latest synchronous delta. */
export interface SessionEventWindow {
  readonly entries: readonly SessionEventLikeEntry[]
  readonly hasMore: boolean
  readonly revision: number
  readonly change: SessionEventChange
}

/** Conversation-facing event source exposed by one Session binding. */
export type SessionEventSource = ObservableSnapshot<SessionEventWindow>

/** Session-owned event feed; every accepted window mutation publishes synchronously. */
export class MutableSessionEventSource implements SessionEventSource {
  private readonly listeners = new Set<() => void>()
  private window: EventWindowNode = EMPTY_LEAF
  private snapshot: SessionEventWindow = windowSnapshot(
    this.window,
    false,
    0,
    { kind: 'replace', entries: [] },
  )

  /** @returns the cached event-window snapshot. */
  getSnapshot(): SessionEventWindow { return this.snapshot }

  /**
   * Subscribe to synchronous window publication.
   * @param listener - invalidation callback.
   * @returns unsubscribe function.
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Replace the complete contiguous window.
   * @param entries - complete window.
   * @param hasMore - whether older history remains.
   */
  replace(entries: readonly SessionEventLikeEntry[], hasMore: boolean): void {
    this.window = makeLeaf(entries)
    this.publish(hasMore, { kind: 'replace', entries })
  }

  /**
   * Prepend one older contiguous page.
   * @param entries - newly loaded older entries.
   * @param hasMore - whether still older history remains.
   */
  prepend(entries: readonly SessionEventLikeEntry[], hasMore: boolean): void {
    this.window = concat(makeLeaf(entries), this.window)
    this.publish(hasMore, { kind: 'prepend', entries })
  }

  /**
   * Append one contiguous live entry.
   * @param entry - live tail entry.
   */
  append(entry: SessionEventLikeEntry): void {
    const entries = [entry]
    this.window = concat(this.window, makeLeaf(entries))
    this.publish(this.snapshot.hasMore, {
      kind: 'append',
      entries,
    })
  }

  /**
   * Replace one attempt's transient rows with its committed durable settlement.
   * @param attemptId - process-local attempt whose live rows are now redundant.
   * @param entry - durable settlement committed for that attempt.
   */
  settleAssistant(attemptId: LlmAttemptId, entry?: SessionAssistantSettlementEntry): void {
    let window = removeAttempt(this.window, attemptId)
    if (entry !== undefined) window = insertOrdered(window, entry)
    this.window = window
    this.publish(this.snapshot.hasMore, {
      kind: 'settle-assistant',
      attemptId,
      ...(entry === undefined ? {} : { entry }),
    })
  }

  private publish(
    hasMore: boolean,
    change: SessionEventChange,
  ): void {
    this.snapshot = windowSnapshot(this.window, hasMore, this.snapshot.revision + 1, change)
    notifySubscribers(this.listeners, '[session-controller] event feed')
  }
}
