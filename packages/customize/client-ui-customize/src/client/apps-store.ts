/** Plugin-scoped App Control cache, per-item operation state, and remote error helpers. */

import type { CustomizeInstalledApp, CustomizeSnapshot } from '@hackdevcode/dsh-api-remotes/client'
import { createSnapshotStore } from '@hackdevcode/dsh-client-store'
import type { HostObservable } from '@hackdevcode/dsh-client-ui-slots/client'

/** Error thrown when a Customize Remote call returns a Host refusal, preserving its machine code. */
export class CustomizeRemoteError extends /* plain-error: Browser UI remote error wrapper; package has no dsh-error dep. */ Error {
  /** Machine error code returned by the Host. */
  readonly code: string

  /**
   * Create a Customize Remote error.
   * @param code - Host error code such as `customize/unavailable` or `customize/failed`.
   * @param message - Host-provided reason.
   */
  constructor(code: string, message: string) {
    super(message)
    this.name = 'CustomizeRemoteError'
    this.code = code
  }
}

/**
 * Extract displayable failure text and optional machine error code from any rejection value.
 * @param reason - rejected value.
 * @param fallback - localized fallback used when the rejection carries no message text.
 * @returns non-empty display text and machine error code (empty when absent).
 */
export function describeFailure(reason: unknown, fallback: string): { readonly message: string; readonly code: string } {
  const code = reason instanceof CustomizeRemoteError ? reason.code : ''
  let raw = ''
  if (reason instanceof Error) raw = reason.message
  else if (typeof reason === 'string') raw = reason
  const message = raw.trim()
  return { message: message !== '' ? message : fallback, code }
}

/**
 * Normalize an installed or connected app key for case-insensitive lookups.
 * @param key - app key or id.
 * @returns trimmed, lowercased key.
 */
export function normalizeAppKey(key: string): string {
  return key.trim().toLowerCase()
}

/** One connected app row as returned by the Customize snapshot. */
export type AppRow = CustomizeSnapshot['apps'][number]

/** Kind of per-app mutation currently running. */
export type AppPendingKind = 'connect' | 'refresh' | 'toggle' | 'remove' | 'improve'

/** One in-flight App Control operation tracked per app key or id. */
export interface AppPendingEntry {
  readonly kind: AppPendingKind
  readonly label: string
}

/** Last App Control completion or failure outcome, surviving tab and Settings remounts. */
export interface AppOutcome {
  readonly id: number
  readonly tone: 'success' | 'error'
  readonly text: string
  readonly code: string
}

/** Plugin-scoped App Control state exposed through the renderer's `useAppsState` hook. */
export interface AppsStoreState {
  /** Cached installed apps list; undefined until the first successful read. */
  readonly installed: readonly CustomizeInstalledApp[] | undefined
  /** True while `installedApps` is being fetched. */
  readonly loading: boolean
  /** Error message from the last failed `installedApps` call; empty when clear. */
  readonly loadError: string
  /** Machine error code from the last failed `installedApps` call; empty when absent. */
  readonly loadErrorCode: string
  /** Active per-item operations keyed by normalized app key (connect) or app id. */
  readonly pending: Readonly<Record<string, AppPendingEntry>>
  /** Last transient completion or failure outcome. */
  readonly outcome: AppOutcome | undefined
}

/** Initial empty state for a fresh App Control store. */
export const INITIAL_APPS_STATE: AppsStoreState = {
  installed: undefined,
  loading: false,
  loadError: '',
  loadErrorCode: '',
  pending: {},
  outcome: undefined,
}

/** Plugin-scoped controller managing App Control list caching and per-item mutations. */
export interface AppsController {
  /** Observable snapshot of the App Control cache and active operations. */
  readonly state: HostObservable<AppsStoreState>
  /** Load the installed apps unless the list on show is new, or force a fresh Host read; visible rows stay meanwhile. */
  loadInstalled: (refresh: boolean, fallbackError: string) => void
  /** Run one per-item mutation guarded against concurrent re-entry on the same key. */
  runAction: (
    itemKey: string,
    kind: AppPendingKind,
    label: string,
    work: () => Promise<string | undefined>,
    fallbackError: string,
  ) => void
  /** Clear the latest outcome banner or toast. */
  dismissOutcome: () => void
  /** Retry the latest failed App Control mutation, if any. */
  retryOutcome: () => void
  /** Invalidate in-flight updates when the plugin disposes. */
  dispose: () => void
}

/** How long the list of installed apps counts as new. */
const LIST_FRESH_MS = 120_000

function withoutKey(
  record: Readonly<Record<string, AppPendingEntry>>,
  target: string,
): Record<string, AppPendingEntry> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => key !== target))
}

/**
 * Create a plugin-scoped App Control controller backed by a snapshot store.
 * @param installedApps - stable Remote fetcher for the Host's installed app list.
 * @returns controller with observable state and identity-stable callbacks.
 */
export function createAppsController(
  installedApps: (refresh: boolean) => Promise<CustomizeInstalledApp[]>,
): AppsController {
  const store = createSnapshotStore<AppsStoreState>(INITIAL_APPS_STATE)
  const activeKeys = new Set<string>()
  let loadSeq = 0
  let outcomeSeq = 0
  let inFlight = false
  let refreshing = false
  let disposed = false
  /** When the list on show was read. */
  let readAt = 0
  let lastRetry: (() => void) | undefined

  const loadInstalled = (refresh: boolean, fallbackError: string): void => {
    const current = store.getSnapshot()
    // An app installed or removed meanwhile shows when the page is opened again.
    const fresh = current.installed !== undefined && current.loadError === '' && Date.now() - readAt < LIST_FRESH_MS
    if (!refresh && (fresh || inFlight)) return
    if (refresh && refreshing) return
    loadSeq += 1
    const seq = loadSeq
    inFlight = true
    refreshing = refresh
    store.set({ ...current, loading: true, loadError: '', loadErrorCode: '' })
    void installedApps(refresh).then(
      (rows) => {
        if (disposed || seq !== loadSeq) return
        inFlight = false
        refreshing = false
        const latest = store.getSnapshot()
        readAt = Date.now()
        store.set({ ...latest, installed: rows, loading: false, loadError: '', loadErrorCode: '' })
      },
      (reason: unknown) => {
        if (disposed || seq !== loadSeq) return
        inFlight = false
        refreshing = false
        const { message, code } = describeFailure(reason, fallbackError)
        const latest = store.getSnapshot()
        store.set({ ...latest, loading: false, loadError: message, loadErrorCode: code })
      },
    )
  }

  const runAction = (
    itemKey: string,
    kind: AppPendingKind,
    label: string,
    work: () => Promise<string | undefined>,
    fallbackError: string,
  ): void => {
    const key = normalizeAppKey(itemKey)
    if (activeKeys.has(key)) return
    activeKeys.add(key)
    const current = store.getSnapshot()
    store.set({
      ...current,
      pending: { ...current.pending, [key]: { kind, label } },
      ...current.outcome?.tone === 'error' ? { outcome: undefined } : {},
    })
    void work().then(
      (successText) => {
        activeKeys.delete(key)
        if (disposed) return
        const latest = store.getSnapshot()
        const nextPending = withoutKey(latest.pending, key)
        if (successText !== undefined && successText !== '') {
          lastRetry = undefined
          outcomeSeq += 1
          store.set({
            ...latest,
            pending: nextPending,
            outcome: { id: outcomeSeq, tone: 'success', text: successText, code: '' },
          })
        } else {
          store.set({ ...latest, pending: nextPending })
        }
      },
      (reason: unknown) => {
        activeKeys.delete(key)
        if (disposed) return
        const { message, code } = describeFailure(reason, fallbackError)
        lastRetry = () => { runAction(itemKey, kind, label, work, fallbackError) }
        outcomeSeq += 1
        const latest = store.getSnapshot()
        store.set({
          ...latest,
          pending: withoutKey(latest.pending, key),
          outcome: { id: outcomeSeq, tone: 'error', text: message, code },
        })
      },
    )
  }

  const dismissOutcome = (): void => {
    lastRetry = undefined
    const latest = store.getSnapshot()
    store.set({ ...latest, outcome: undefined })
  }

  const retryOutcome = (): void => {
    const retry = lastRetry
    lastRetry = undefined
    const latest = store.getSnapshot()
    store.set({ ...latest, outcome: undefined })
    retry?.()
  }

  const dispose = (): void => {
    disposed = true
    loadSeq += 1
    lastRetry = undefined
  }

  return { state: store, loadInstalled, runAction, dismissOutcome, retryOutcome, dispose }
}
