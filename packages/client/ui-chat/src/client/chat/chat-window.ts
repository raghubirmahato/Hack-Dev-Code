/** Bounded contiguous Chat rendering window over the loaded RenderEntry sequence. */
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { RenderEntry } from '@hackdevcode/dsh-client-ui-conversation/client'

/** Mounted RenderEntries per Chat window; histories at or below this size render completely. */
export const CHAT_WINDOW_LIMIT = 120

/** Loaded entries one Earlier/Later window control reveals, keeping a half-window overlap. */
export const CHAT_WINDOW_PAGE = 60

/** How the visible window is anchored as entries are appended, prepended, or replaced. */
export type ChatWindowAnchor =
  | { readonly kind: 'tail' }
  | { readonly kind: 'earliest' }
  | { readonly kind: 'entry'; readonly key: string }

/** The resolved contiguous entry range and the hidden counts around it. */
export interface ChatWindowRange {
  readonly start: number
  readonly end: number
  readonly total: number
  readonly hiddenEarlier: number
  readonly hiddenLater: number
}

/** One scroll landing requested after a window change commits. */
export type ChatWindowPendingScroll =
  | { readonly kind: 'top'; readonly start: number }
  | { readonly kind: 'entry'; readonly key: string; readonly start: number }
  | { readonly kind: 'tail'; readonly end: number }

/**
 * Derive the stable identity of one RenderEntry used by DOM anchors and window keys.
 * @param entry - logical Chat render entry.
 * @returns the entry's flow key: raw node key for whole and response parts, tagged split parts, or group key.
 */
export function chatEntryIdentity(entry: RenderEntry): string {
  if (entry.kind === 'group') return `group:${entry.key}`
  if (entry.groupPart === undefined || entry.groupPart === 'response') return entry.key
  return JSON.stringify([entry.key, entry.groupPart])
}

/**
 * Resolve a contiguous window over the loaded entries.
 * @param entries - loaded logical RenderEntry sequence.
 * @param anchor - how the window follows content changes.
 * @returns the bounded range and hidden counts.
 */
export function resolveChatWindowRange(
  entries: readonly RenderEntry[],
  anchor: ChatWindowAnchor,
): ChatWindowRange {
  const total = entries.length
  if (total <= CHAT_WINDOW_LIMIT) {
    return { start: 0, end: total, total, hiddenEarlier: 0, hiddenLater: 0 }
  }
  const maxStart = total - CHAT_WINDOW_LIMIT
  let start = maxStart
  if (anchor.kind === 'earliest') start = 0
  else if (anchor.kind === 'entry') {
    const index = findChatEntryIndex(entries, anchor.key)
    start = index < 0 ? maxStart : Math.min(index, maxStart)
  }
  return {
    start,
    end: start + CHAT_WINDOW_LIMIT,
    total,
    hiddenEarlier: start,
    hiddenLater: total - start - CHAT_WINDOW_LIMIT,
  }
}

/**
 * Find one entry by its DOM identity, or by raw node key when a Turn anchor names a split part.
 * @param entries - loaded logical RenderEntry sequence.
 * @param key - entry identity or Turn anchor key.
 * @returns the index, or -1 when absent.
 */
export function findChatEntryIndex(entries: readonly RenderEntry[], key: string): number {
  const exact = entries.findIndex(entry => chatEntryIdentity(entry) === key)
  if (exact >= 0) return exact
  return entries.findIndex(entry => entry.kind === 'node' && entry.key === key)
}

/** Bounded window view and its navigation operations. */
export interface ChatWindowController {
  readonly range: ChatWindowRange
  readonly visibleEntries: readonly RenderEntry[]
  readonly windowKey: string
  readonly anchor: ChatWindowAnchor
  readonly pendingScroll: { current: ChatWindowPendingScroll | null }
  readonly showEarlier: () => void
  readonly showLater: () => void
  readonly revealEntry: (key: string) => boolean
  readonly prepareRemoteJump: () => void
  readonly noteManualHistoryLoad: () => void
  readonly clearManualHistoryLoad: () => void
  readonly resetTail: () => void
}

/**
 * Keep only a contiguous window of loaded entries mounted while preserving anchor ownership.
 * @param entries - loaded logical RenderEntry sequence.
 * @param initialKey - saved reading anchor key from Session scroll memory, when present.
 * @returns the bounded view, navigation operations, and pending scroll target.
 */
export function useChatWindow(
  entries: readonly RenderEntry[],
  initialKey?: string,
): ChatWindowController {
  const [anchor, setAnchor] = useState<ChatWindowAnchor>(() => initialKey === undefined
    ? { kind: 'tail' }
    : { kind: 'entry', key: initialKey })
  const range = useMemo(() => resolveChatWindowRange(entries, anchor), [entries, anchor])
  const visibleEntries = useMemo(() => entries.slice(range.start, range.end), [entries, range.start, range.end])
  const windowKey = useMemo(() => {
    const first = entries[range.start]
    const last = entries[range.end - 1]
    return `${String(range.start)}:${String(range.end)}:${first === undefined ? '' : chatEntryIdentity(first)}:${last === undefined ? '' : chatEntryIdentity(last)}`
  }, [entries, range.start, range.end])
  const pendingScroll = useRef<ChatWindowPendingScroll | null>(null)
  const manualHistoryLoad = useRef(false)
  const previousHead = useRef<{ readonly key: string | null; readonly count: number }>({ key: null, count: 0 })

  // A prepended Host page keeps the tail/keyed view stable, unless the reader asked for older history
  // explicitly; then the earliest loaded page becomes visible with a top landing.
  useLayoutEffect(() => {
    const previous = previousHead.current
    const first = entries[0]
    const firstKey = first === undefined ? null : chatEntryIdentity(first)
    const previousIndex = previous.key === null
      ? -1
      : entries.findIndex(entry => chatEntryIdentity(entry) === previous.key)
    if (previous.count > 0 && previousIndex > 0 && manualHistoryLoad.current) {
      manualHistoryLoad.current = false
      setAnchor(current => current.kind === 'earliest' ? current : { kind: 'earliest' })
      pendingScroll.current = { kind: 'top', start: 0 }
    }
    previousHead.current = { key: firstKey, count: entries.length }
  }, [entries])

  const clearManualHistoryLoad = useCallback(() => { manualHistoryLoad.current = false }, [])
  const noteManualHistoryLoad = useCallback(() => { manualHistoryLoad.current = true }, [])

  const showEarlier = useCallback(() => {
    if (range.total <= CHAT_WINDOW_LIMIT || range.start === 0) return
    const nextStart = Math.max(0, range.start - CHAT_WINDOW_PAGE)
    const target = entries[nextStart]
    if (target === undefined) return
    const key = chatEntryIdentity(target)
    manualHistoryLoad.current = false
    pendingScroll.current = { kind: 'entry', key, start: nextStart }
    setAnchor(nextStart === 0 ? { kind: 'earliest' } : { kind: 'entry', key })
  }, [entries, range.start, range.total])

  const showLater = useCallback(() => {
    if (range.total <= CHAT_WINDOW_LIMIT || range.end >= range.total) return
    const maxStart = range.total - CHAT_WINDOW_LIMIT
    const nextStart = Math.min(maxStart, range.start + CHAT_WINDOW_PAGE)
    if (nextStart === range.start) return
    manualHistoryLoad.current = false
    if (nextStart === maxStart) {
      pendingScroll.current = { kind: 'tail', end: range.total }
      setAnchor({ kind: 'tail' })
      return
    }
    const targetIndex = Math.min(range.total - 1, Math.max(nextStart, range.end))
    const target = entries[targetIndex]
    const first = entries[nextStart]
    if (target === undefined || first === undefined) return
    const key = chatEntryIdentity(target)
    const firstKey = chatEntryIdentity(first)
    pendingScroll.current = { kind: 'entry', key, start: nextStart }
    setAnchor(nextStart === 0 ? { kind: 'earliest' } : { kind: 'entry', key: firstKey })
  }, [entries, range.end, range.start, range.total])

  const revealEntry = useCallback((key: string): boolean => {
    const index = findChatEntryIndex(entries, key)
    if (index < 0) return false
    manualHistoryLoad.current = false
    pendingScroll.current = null
    if (entries.length <= CHAT_WINDOW_LIMIT || (index >= range.start && index < range.end)) return true
    const maxStart = entries.length - CHAT_WINDOW_LIMIT
    const nextStart = Math.min(Math.max(0, index - Math.floor(CHAT_WINDOW_LIMIT / 2)), maxStart)
    const first = entries[nextStart]
    setAnchor(nextStart === 0 || first === undefined
      ? { kind: 'earliest' }
      : { kind: 'entry', key: chatEntryIdentity(first) })
    return true
  }, [entries, range.end, range.start])

  const prepareRemoteJump = useCallback(() => {
    manualHistoryLoad.current = false
    pendingScroll.current = null
    if (entries.length > CHAT_WINDOW_LIMIT) setAnchor(current => current.kind === 'earliest' ? current : { kind: 'earliest' })
  }, [entries.length])

  const resetTail = useCallback(() => {
    manualHistoryLoad.current = false
    pendingScroll.current = null
    setAnchor(current => current.kind === 'tail' ? current : { kind: 'tail' })
  }, [])

  return {
    range, visibleEntries, windowKey, anchor, pendingScroll,
    showEarlier, showLater, revealEntry, prepareRemoteJump,
    noteManualHistoryLoad, clearManualHistoryLoad, resetTail,
  }
}
