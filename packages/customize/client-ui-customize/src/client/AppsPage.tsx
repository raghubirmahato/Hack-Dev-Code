/**
 * App Control page: installed apps on the Host machine, connected with one click to generated MCP servers whose own
 * tested operations and guide an agent session then builds; Update has an agent fix reported problems or re-check them.
 */

import { useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react'
import type { ChangeEvent, KeyboardEvent, ReactNode } from 'react'
import { Button, Input, Modal, StateDot, Switch, Tag, Toast, useClipboardCopy } from '@hackdevcode/dsh-client-ui-primitives/client'
import { TextSearchIndex } from '@hackdevcode/dsh-util-text-search'
import { normalizeAppKey } from './apps-store.ts'
import type { AppPendingEntry, AppPendingKind, AppRow, AppsStoreState } from './apps-store.ts'
import type { CustomizeSectionInjected, CustomizeSectionProps } from './CustomizeSection.tsx'
import { LetterTile } from './LetterTile.tsx'
import type { CustomizeLocaleKey } from './locales.ts'
import css from './CustomizeSection.module.css'

export type { AppRow }
/** One installed app row. */
export type InstalledAppRow = Awaited<ReturnType<CustomizeSectionInjected['installedApps']>>[number]

/** Initial number of installed apps rendered before revealing more. */
export const INSTALLED_PAGE_SIZE = 50

/** Props of {@link AppsPage}. */
export interface AppsPageProps {
  t: CustomizeSectionProps['t']
  /** Whether the App Control tab is currently visible. */
  active: boolean
  /** The connected apps. */
  rows: readonly AppRow[]
  /** Trimmed page search text. */
  needle: string
  /** Plugin-scoped cache, per-item pending state and outcome notice. */
  appsState: AppsStoreState
  /** Load installed apps into the cache or refresh them imperatively. */
  loadInstalled: CustomizeSectionInjected['loadInstalledApps']
  /** Run one per-item App Control mutation guarded against concurrent re-entry. */
  runAction: CustomizeSectionInjected['runAppAction']
  /** Clear the latest App Control outcome banner or toast. */
  dismissOutcome: CustomizeSectionInjected['dismissAppOutcome']
  /** Retry the latest failed App Control mutation. */
  retryOutcome: CustomizeSectionInjected['retryAppOutcome']
  connectApp: CustomizeSectionInjected['connectApp']
  /** Never let agents use an app, or let them again. */
  setAppBlocked: CustomizeSectionInjected['setAppBlocked']
  refreshApp: CustomizeSectionInjected['refreshApp']
  improveApp: CustomizeSectionInjected['improveApp']
  /** Open a builder session in the main window (closing Settings). */
  openSession: CustomizeSectionInjected['openSession']
  setApp: CustomizeSectionInjected['setApp']
  removeApp: CustomizeSectionInjected['removeApp']
  /** Read a fresh Customize snapshot after a mutation succeeds. */
  refreshSnapshot: () => Promise<void>
}

const CHECK_LABELS: Readonly<Record<string, CustomizeLocaleKey>> = {
  start: 'appCheckStart',
  info: 'appCheckInfo',
  cli: 'appCheckCli',
  launch: 'appCheckLaunch',
  windows: 'appCheckWindows',
  ui_tree: 'appCheckUiTree',
  close: 'appCheckClose',
}

const KIND_LABELS: Readonly<Record<string, CustomizeLocaleKey>> = {
  desktop: 'appKindDesktop',
  store: 'appKindStore',
  flatpak: 'appKindFlatpak',
  snap: 'appKindSnap',
}

const PENDING_LABELS: Readonly<Record<AppPendingKind, CustomizeLocaleKey>> = {
  connect: 'appConnecting',
  refresh: 'appStatusChecking',
  toggle: 'appUpdating',
  remove: 'appDisconnecting',
  improve: 'appStartingAgent',
}

const MODE_LABELS: Readonly<Record<string, CustomizeLocaleKey>> = {
  cli: 'appModeCli',
  hybrid: 'appModeHybrid',
  gui: 'appModeGui',
}

const BUILDING_LABELS: Readonly<Record<string, CustomizeLocaleKey>> = {
  build: 'appBuildingBuild',
  improve: 'appBuildingImprove',
  update: 'appBuildingUpdate',
}

type ModalState =
  | { readonly kind: 'recheck'; readonly app: AppRow; readonly missingProfile: boolean }
  | { readonly kind: 'disconnect'; readonly app: AppRow }

function checkLabel(t: AppsPageProps['t'], name: string): string {
  const key = CHECK_LABELS[name]
  return key === undefined ? name : t(key)
}

function kindLabel(t: AppsPageProps['t'], kind: string): string {
  const key = KIND_LABELS[kind]
  return key === undefined ? kind : t(key)
}

function toastHoldMs(text: string): number {
  return Math.min(8_000, Math.max(3_000, text.length * 80))
}

function isMissingProfileNote(note: string): boolean {
  return /profile is missing|needs connecting again/iu.test(note)
}

function isCheckingApp(app: AppRow, pending: AppPendingEntry | undefined): boolean {
  return app.checking === true || app.note === 'being checked' || pending?.kind === 'refresh'
}

/** What a connected app offers, in one line. */
function summary(t: AppsPageProps['t'], app: AppRow): string {
  let cliText: string
  if (app.clis.length === 0) {
    cliText = t('appNoCli')
  } else if (app.commands === 0) {
    cliText = t('appCliNoCommands', { list: app.clis.join(', ') })
  } else {
    cliText = t(app.commands === 1 ? 'appCliOne' : 'appCli', { list: app.clis.join(', '), count: app.commands })
  }
  const parts = [cliText]
  if (app.recipes !== undefined && app.recipes > 0) {
    parts.unshift(t(app.recipes === 1 ? 'appRecipesOne' : 'appRecipes', { count: app.recipes }))
  }
  if (app.automation.length > 0) {
    const list = app.automation.slice(0, 3).join(', ')
    parts.push(app.automation.length > 3
      ? t('appAutomationMore', { list, more: app.automation.length - 3 })
      : t('appAutomation', { list }))
  }
  if (app.fileTypes > 0) {
    parts.push(t(app.fileTypes === 1 ? 'appFileTypesOne' : 'appFileTypes', { count: app.fileTypes }))
  }
  if (app.controls > 0) {
    parts.push(t(app.controls === 1 ? 'appControlsOne' : 'appControls', { count: app.controls }))
  }
  return parts.join(' · ')
}

function connectedStatusBadge(
  t: AppsPageProps['t'],
  options: {
    readonly blocked: boolean
    readonly missing: boolean
    readonly checking: boolean
    readonly enabled: boolean
    readonly startFailed: boolean
    readonly errorNote: string
    readonly anyCheckFailed: boolean
    readonly hasA11yIssue: boolean
  },
): { readonly tone: 'neutral' | 'danger' | 'warning' | 'success'; readonly label: string } {
  if (options.blocked) return { tone: 'danger', label: t('appBlocked') }
  if (options.checking) return { tone: 'neutral', label: t('appStatusChecking') }
  if (options.missing) return { tone: 'warning', label: t('appMissing') }
  if (!options.enabled) return { tone: 'neutral', label: t('appOff') }
  if (options.startFailed || options.errorNote !== '') return { tone: 'danger', label: t('appStatusUnavailable') }
  if (options.anyCheckFailed || options.hasA11yIssue) return { tone: 'warning', label: t('appStatusLimited') }
  return { tone: 'success', label: t('appReady') }
}

function installedStatusBadge(
  t: AppsPageProps['t'],
  connected: AppRow,
  missingProfile: boolean,
): { readonly tone: 'warning' | 'neutral' | 'success' | 'danger'; readonly label: string } {
  if (missingProfile) return { tone: 'warning', label: t('appNeedsReconnect') }
  if (!connected.enabled) return { tone: 'neutral', label: t('appOff') }
  return { tone: 'success', label: t('appConnected') }
}

function recheckConfirmKey(mapChoice: boolean, missingProfile: boolean): 'appRecheckAndMap' | 'appReconnect' | 'appRefresh' {
  if (mapChoice) return 'appRecheckAndMap'
  if (missingProfile) return 'appReconnect'
  return 'appRefresh'
}

/** Labeled MCP server path with a one-click copy action. */
function ServerPathRow({ t, path }: { readonly t: AppsPageProps['t']; readonly path: string }) {
  const { copied, onCopy } = useClipboardCopy(path)
  return (
    <div className={css.serverRow}>
      <span className={css.serverLabel}>{t('appServerLabel')}</span>
      <code className={css.code}>{path}</code>
      <Button variant="ghost" size="sm" onClick={onCopy}>{t(copied ? 'copied' : 'copy')}</Button>
    </div>
  )
}

/** Skeleton placeholder cards shown during the initial installed-app discovery. */
function InstalledSkeleton({ label }: { readonly label: string }) {
  return (
    <div role="status" aria-label={label} className={css.skeletonList}>
      {[0, 1, 2].map(index => (
        <div key={index} className={css.skeletonCard} aria-hidden="true">
          <span className={`${css.skeletonBar as string} ${css.skeletonShort as string}`} />
          <span className={`${css.skeletonBar as string} ${css.skeletonWide as string}`} />
        </div>
      ))}
    </div>
  )
}

/** One connected app card with accurate health status, inline pending feedback and diagnostics. */
function ConnectedAppCard({
  t, app, pending, onToggle, onRecheck, onDisconnect, onImprove, onOpenSession, onBlock,
}: {
  readonly t: AppsPageProps['t']
  readonly app: AppRow
  readonly pending: AppPendingEntry | undefined
  readonly onToggle: (app: AppRow, enabled: boolean) => void
  readonly onRecheck: (app: AppRow, missingProfile: boolean) => void
  readonly onDisconnect: (app: AppRow) => void
  readonly onImprove: (app: AppRow) => void
  readonly onOpenSession: (sessionId: string) => void
  readonly onBlock: (key: string, name: string, blocked: boolean) => void
}) {
  const [detailsOpen, setDetailsOpen] = useState(false)
  const build = app.build
  const building = build?.state === 'building'
  const queued = build?.state === 'queued'
  const modeKey = app.mode === undefined ? undefined : MODE_LABELS[app.mode]
  const issues = app.issues ?? 0
  const recentIssues = app.recentIssues ?? []
  // An agent should look at the app's tools: reported problems, a newer app version, a builder that stopped, or none built yet.
  const needsUpdate = app.blocked !== true && app.missing !== true && !building && !queued && (issues > 0 || app.updatedTo !== undefined || build?.state === 'failed'
    || (app.recipes === undefined && build === undefined && app.note === ''))
  const checking = isCheckingApp(app, pending)
  const errorNote = app.note !== '' && app.note !== 'being checked' ? app.note : ''
  const missingProfile = isMissingProfileNote(errorNote)
  const startFailed = app.checks.some(check => check.name === 'start' && !check.ok)
  const anyCheckFailed = app.checks.some(check => !check.ok)
  const a11yIssue = app.accessibility !== undefined && !app.accessibility.ready ? app.accessibility : undefined
  const failedChecks = app.checks.filter(check => !check.ok)
  const passingDetails = app.checks.filter(check => check.ok && check.detail !== '')
  const probeNotes = app.probeNotes ?? []
  const hasDetails = passingDetails.length > 0 || probeNotes.length > 0 || recentIssues.length > 0
  const busy = pending !== undefined
  const blocked = app.blocked === true
  const missing = app.missing === true
  const status = connectedStatusBadge(t, {
    blocked,
    missing,
    checking,
    enabled: app.enabled,
    startFailed,
    errorNote,
    anyCheckFailed,
    hasA11yIssue: a11yIssue !== undefined,
  })

  const handleToggle = useCallback((enabled: boolean) => { onToggle(app, enabled) }, [app, onToggle])
  const handleRecheck = useCallback(() => { onRecheck(app, missingProfile) }, [app, missingProfile, onRecheck])
  const handleDisconnect = useCallback(() => { onDisconnect(app) }, [app, onDisconnect])
  const handleImprove = useCallback(() => { onImprove(app) }, [app, onImprove])
  const handleBlock = useCallback(() => { onBlock(app.key, app.title, !blocked) }, [app, blocked, onBlock])
  const handleOpenSession = useCallback(() => {
    if (build !== undefined) onOpenSession(build.sessionId)
  }, [build, onOpenSession])
  const toggleDetails = useCallback(() => { setDetailsOpen(open => !open) }, [])

  let buildStatusNode: ReactNode = null
  if (build !== undefined) {
    if (building) {
      buildStatusNode = (
        <span role="status" className={css.inlineStatus}>
          <StateDot state="ongoing" size={12} />
          {t(BUILDING_LABELS[build.kind] ?? 'appBuildingBuild')}
        </span>
      )
    } else if (queued) {
      buildStatusNode = (
        <span role="status" className={css.inlineStatus}>
          <StateDot state="idle" size={12} />
          {t('appBuildQueued')}
        </span>
      )
    } else {
      buildStatusNode = <span className={css.warning}>{t('appBuildFailed', { note: build.note })}</span>
    }
  }

  return (
    <li className={css.card}>
      <div className={css.head}>
        <LetterTile name={app.title} />
        <span className={css.name}>{app.title}</span>
        {app.version !== '' && <Tag tone="neutral">{app.version}</Tag>}
        <Tag tone={status.tone}>{status.label}</Tag>
        {modeKey !== undefined && <Tag tone="neutral">{t(modeKey)}</Tag>}
        {app.playbook && <Tag tone="neutral">{t('appPlaybook')}</Tag>}
        {app.addedBy === 'agent' && <Tag tone="neutral">{t('appByAgent')}</Tag>}
        {issues > 0 && <Tag tone="warning">{t(issues === 1 ? 'appIssuesOne' : 'appIssues', { count: issues })}</Tag>}
        {app.updatedTo !== undefined && <Tag tone="warning">{t('appUpdatedTo', { version: app.updatedTo })}</Tag>}
        <span className={css.actions}>
          {pending !== undefined && (
            <span role="status" className={css.inlineStatus}>
              <StateDot state="ongoing" size={12} />
              {t(PENDING_LABELS[pending.kind])}
            </span>
          )}
          {needsUpdate && (
            <Button variant="primary" size="sm" disabled={busy} onClick={handleImprove}>
              {t('appUpdate')}
            </Button>
          )}
          <Switch
            checked={app.enabled && !blocked}
            disabled={busy || blocked}
            label={t('appSwitch', { name: app.title })}
            onChange={handleToggle}
          />
          <Button
            variant={missingProfile ? 'primary' : 'outline'}
            size="sm"
            disabled={busy || blocked}
            onClick={handleRecheck}
          >
            {t(missingProfile ? 'appReconnect' : 'appRefresh')}
          </Button>
          <Button variant="ghost" size="sm" disabled={busy} onClick={handleBlock}>
            {t(blocked ? 'appAllow' : 'appBlock')}
          </Button>
          <Button variant="ghost" size="sm" disabled={busy} onClick={handleDisconnect}>
            {t('appRemove')}
          </Button>
        </span>
      </div>
      {missing && !blocked && <p className={css.warning}>{t('appMissingHint')}</p>}
      <p className={css.text}>{summary(t, app)}</p>
      {build !== undefined && (
        <div className={css.head}>
          {buildStatusNode}
          {build.sessionId !== '' && (
            <Button variant="ghost" size="sm" onClick={handleOpenSession}>
              {t('appOpenSession')}
            </Button>
          )}
        </div>
      )}
      {app.executable !== '' && <code className={css.code}>{app.executable}</code>}
      {(app.checks.length > 0 || hasDetails) && (
        <div className={css.head}>
          {app.checks.map(check => (
            <Tag key={check.name} tone={check.ok ? 'success' : 'danger'}>
              {t(check.ok ? 'appCheckOk' : 'appCheckFailed', { name: checkLabel(t, check.name) })}
            </Tag>
          ))}
          {hasDetails && (
            <Button variant="ghost" size="sm" onClick={toggleDetails}>
              {t(detailsOpen ? 'appDetailsHide' : 'appDetailsShow')}
            </Button>
          )}
        </div>
      )}
      {failedChecks.map(check => (
        <p key={check.name} className={css.note}>{`${checkLabel(t, check.name)}: ${check.detail}`}</p>
      ))}
      {a11yIssue !== undefined && a11yIssue.note !== '' && <p className={css.warning}>{a11yIssue.note}</p>}
      {detailsOpen && hasDetails && (
        <ul className={css.detailsList}>
          {passingDetails.map(check => (
            <li key={`ok-${check.name}`}>{`${checkLabel(t, check.name)}: ${check.detail}`}</li>
          ))}
          {probeNotes.map((note, index) => (
            <li key={`note-${index}`}>{note}</li>
          ))}
          {recentIssues.map(issue => (
            <li key={`issue-${issue.at}-${issue.tool}`} className={css.warning}>
              {t('appIssueLine', { tool: issue.tool === '' ? t('appIssueReported') : issue.tool, error: issue.error })}
            </li>
          ))}
        </ul>
      )}
      <p className={css.text}>{t('appTools', { id: app.id })}</p>
      <ServerPathRow t={t} path={app.server} />
      {errorNote !== '' && <p className={css.note}>{errorNote}</p>}
    </li>
  )
}

function InstalledAppCard({
  t, app, connected, pending, onConnect, onReconnect, onBlock,
}: {
  readonly t: AppsPageProps['t']
  readonly app: InstalledAppRow
  readonly connected: AppRow | undefined
  readonly pending: AppPendingEntry | undefined
  readonly onConnect: (app: InstalledAppRow) => void
  readonly onReconnect: (app: AppRow, missingProfile: boolean) => void
  readonly onBlock: (key: string, name: string, blocked: boolean) => void
}) {
  const missingProfile = connected !== undefined && isMissingProfileNote(connected.note)
  let badge = connected === undefined ? undefined : installedStatusBadge(t, connected, missingProfile)
  if (app.blocked) badge = { tone: 'danger', label: t('appBlocked') }
  const handleConnect = useCallback(() => { onConnect(app) }, [app, onConnect])
  const handleBlock = useCallback(() => { onBlock(app.key, app.name, !app.blocked) }, [app, onBlock])
  const handleReconnect = useCallback(() => {
    if (connected !== undefined) onReconnect(connected, true)
  }, [connected, onReconnect])

  let actionNode: ReactNode = null
  if (pending !== undefined) {
    actionNode = (
      <span role="status" className={css.inlineStatus}>
        <StateDot state="ongoing" size={12} />
        {t(PENDING_LABELS[pending.kind])}
      </span>
    )
  } else if (app.blocked) {
    actionNode = (
      <Button variant="outline" size="sm" onClick={handleBlock}>
        {t('appAllow')}
      </Button>
    )
  } else if (missingProfile) {
    actionNode = (
      <Button variant="primary" size="sm" onClick={handleReconnect}>
        {t('appReconnect')}
      </Button>
    )
  } else if (connected === undefined) {
    actionNode = (
      <>
        <Button variant="ghost" size="sm" onClick={handleBlock}>
          {t('appBlock')}
        </Button>
        <Button variant="primary" size="sm" onClick={handleConnect}>
          {t('appConnect')}
        </Button>
      </>
    )
  }

  return (
    <li className={css.card}>
      <div className={css.head}>
        <LetterTile name={app.name} />
        <span className={css.name}>{app.name}</span>
        {app.version !== '' && <Tag tone="neutral">{app.version}</Tag>}
        <Tag tone="neutral">{kindLabel(t, app.kind)}</Tag>
        {badge !== undefined && <Tag tone={badge.tone}>{badge.label}</Tag>}
        {actionNode !== null && <span className={css.actions}>{actionNode}</span>}
      </div>
      {app.publisher !== '' && <p className={css.text}>{app.publisher}</p>}
      {app.description !== '' && <p className={css.text}>{app.description}</p>}
      {app.executable !== '' && <code className={css.code}>{app.executable}</code>}
    </li>
  )
}

/** The form for a program the list of installed apps does not have. */
function AddAppForm({
  t, busy, onAdd,
}: {
  readonly t: AppsPageProps['t']
  readonly busy: boolean
  readonly onAdd: (path: string, name: string) => void
}) {
  const [path, setPath] = useState('')
  const [name, setName] = useState('')
  const ready = !busy && path.trim() !== ''
  const add = useCallback(() => { if (ready) onAdd(path.trim(), name.trim()) }, [name, onAdd, path, ready])
  const handlePath = useCallback((event: ChangeEvent<HTMLInputElement>) => { setPath(event.target.value) }, [])
  const handleName = useCallback((event: ChangeEvent<HTMLInputElement>) => { setName(event.target.value) }, [])
  const handleKeyDown = useCallback((event: KeyboardEvent<HTMLInputElement>) => { if (event.key === 'Enter') add() }, [add])
  return (
    <>
      <p className={css.text}>{t('appAddHint')}</p>
      <div className={css.form}>
        <Input
          className={css.wide as string} aria-label={t('appAddPath')} placeholder={t('appAddPath')}
          value={path} onChange={handlePath} onKeyDown={handleKeyDown}
        />
        <Input aria-label={t('appAddName')} placeholder={t('appAddName')} value={name} onChange={handleName} onKeyDown={handleKeyDown} />
        <Button variant="primary" size="sm" disabled={!ready} onClick={add}>{t('appConnect')}</Button>
      </div>
    </>
  )
}

/**
 * The App Control page.
 * @param props - translations, active visibility, connected rows, search text, plugin store state and stable actions.
 * @returns the page.
 */
export function AppsPage({
  t, active, rows, needle, appsState, loadInstalled, runAction, dismissOutcome, retryOutcome,
  connectApp, setAppBlocked, refreshApp, improveApp, openSession, setApp, removeApp, refreshSnapshot,
}: AppsPageProps) {
  const [modal, setModal] = useState<ModalState>()
  const [mapChoice, setMapChoice] = useState(false)
  const [adding, setAdding] = useState(false)
  const [pagination, setPagination] = useState<{ readonly query: string; readonly limit: number }>({
    query: '',
    limit: INSTALLED_PAGE_SIZE,
  })
  const deferredNeedle = useDeferredValue(needle)
  const fallbackError = t('errorFallback')

  // Each time the page is shown: the loader reads only when the list it holds is not new any more.
  useEffect(() => {
    if (active) loadInstalled(false, fallbackError)
  }, [active, loadInstalled, fallbackError])

  const connectedBy = useMemo(
    () => new Map(rows.map(row => [normalizeAppKey(row.key), row])),
    [rows],
  )

  const connectedIndex = useMemo(
    () => new TextSearchIndex(rows, app => ({
      fuzzy: [app.title, app.id],
      substring: [app.publisher, app.executable, app.kind, kindLabel(t, app.kind), ...app.clis, ...app.automation],
    })),
    [rows, t],
  )
  const shownConnected = useMemo(
    () => deferredNeedle === '' ? rows : connectedIndex.search(deferredNeedle),
    [connectedIndex, deferredNeedle, rows],
  )

  const installedList = appsState.installed
  const installedIndex = useMemo(
    () => new TextSearchIndex(installedList ?? [], app => ({
      fuzzy: [app.name],
      substring: [app.publisher, app.description, app.executable, app.kind, kindLabel(t, app.kind), ...app.searchTerms],
    })),
    [installedList, t],
  )
  const shownInstalled = useMemo(
    () => deferredNeedle === '' ? (installedList ?? []) : installedIndex.search(deferredNeedle),
    [deferredNeedle, installedIndex, installedList],
  )

  const visibleLimit = pagination.query === deferredNeedle ? pagination.limit : INSTALLED_PAGE_SIZE
  const visibleInstalled = shownInstalled.slice(0, visibleLimit)
  const remainingCount = shownInstalled.length - visibleInstalled.length

  const openRecheck = useCallback((app: AppRow, missingProfile: boolean): void => {
    setMapChoice(false)
    setModal({ kind: 'recheck', app, missingProfile })
  }, [])
  const openDisconnect = useCallback((app: AppRow): void => {
    setModal({ kind: 'disconnect', app })
  }, [])
  const closeModal = useCallback((): void => { setModal(undefined) }, [])

  // Connect is one click: the command line and interfaces are read without opening the app; Check again maps windows.
  const connect = useCallback((app: InstalledAppRow): void => {
    runAction(
      app.key,
      'connect',
      app.name,
      async () => {
        const id = await connectApp({ key: app.key, map: false })
        await refreshSnapshot()
        return t('appConnectedNote', { name: app.name, id })
      },
      fallbackError,
    )
  }, [connectApp, fallbackError, refreshSnapshot, runAction, t])

  const add = useCallback((path: string, name: string): void => {
    runAction(
      path,
      'connect',
      name === '' ? path : name,
      async () => {
        const id = await connectApp({ key: path, map: false, path, ...name === '' ? {} : { title: name } })
        await refreshSnapshot()
        setAdding(false)
        loadInstalled(true, fallbackError)
        return t('appConnectedNote', { name: name === '' ? id : name, id })
      },
      fallbackError,
    )
  }, [connectApp, fallbackError, loadInstalled, refreshSnapshot, runAction, t])

  const block = useCallback((key: string, name: string, blocked: boolean): void => {
    runAction(
      key,
      'toggle',
      name,
      async () => {
        await setAppBlocked(key, blocked)
        await refreshSnapshot()
        loadInstalled(true, fallbackError)
        return t(blocked ? 'appBlockedNote' : 'appAllowedNote', { name })
      },
      fallbackError,
    )
  }, [fallbackError, loadInstalled, refreshSnapshot, runAction, setAppBlocked, t])

  const confirmRecheck = useCallback((app: AppRow): void => {
    const map = mapChoice
    closeModal()
    runAction(
      app.id,
      'refresh',
      app.title,
      async () => {
        await refreshApp(app.id, map)
        await refreshSnapshot()
        return t('appRecheckedNote', { name: app.title })
      },
      fallbackError,
    )
  }, [closeModal, fallbackError, mapChoice, refreshApp, refreshSnapshot, runAction, t])

  // An agent session fixes the reported problems, re-checks the tools after an app update, or builds them.
  const improve = useCallback((app: AppRow): void => {
    runAction(
      app.id,
      'improve',
      app.title,
      async () => {
        await improveApp(app.id)
        await refreshSnapshot()
        return t('appImproveNote', { name: app.title })
      },
      fallbackError,
    )
  }, [fallbackError, improveApp, refreshSnapshot, runAction, t])

  const confirmDisconnect = useCallback((app: AppRow): void => {
    closeModal()
    runAction(
      app.id,
      'remove',
      app.title,
      async () => {
        await removeApp(app.id)
        await refreshSnapshot()
        return t('appDisconnectedNote', { name: app.title })
      },
      fallbackError,
    )
  }, [closeModal, fallbackError, refreshSnapshot, removeApp, runAction, t])

  const toggleApp = useCallback((app: AppRow, enabled: boolean): void => {
    runAction(
      app.id,
      'toggle',
      app.title,
      async () => {
        await setApp(app.id, enabled)
        await refreshSnapshot()
        return undefined
      },
      fallbackError,
    )
  }, [fallbackError, refreshSnapshot, runAction, setApp])

  const handleRefreshInstalled = useCallback(() => {
    loadInstalled(true, fallbackError)
  }, [fallbackError, loadInstalled])

  const toggleAdding = useCallback(() => { setAdding(open => !open) }, [])

  const handleShowMore = useCallback(() => {
    setPagination({ query: deferredNeedle, limit: visibleLimit + INSTALLED_PAGE_SIZE })
  }, [deferredNeedle, visibleLimit])

  const handleConfirmRecheck = useCallback(() => {
    if (modal?.kind === 'recheck') confirmRecheck(modal.app)
  }, [confirmRecheck, modal])

  const handleConfirmDisconnect = useCallback(() => {
    if (modal?.kind === 'disconnect') confirmDisconnect(modal.app)
  }, [confirmDisconnect, modal])

  const handleChooseCliMode = useCallback(() => { setMapChoice(false) }, [])
  const handleChooseMapMode = useCallback(() => { setMapChoice(true) }, [])

  const totalInstalled = installedList?.length ?? 0
  let countText = ''
  if (installedList !== undefined) {
    if (visibleInstalled.length < shownInstalled.length || shownInstalled.length < totalInstalled) {
      countText = t('appsShowingCount', { shown: visibleInstalled.length, total: shownInstalled.length })
    } else {
      countText = t(totalInstalled === 1 ? 'appsCountOne' : 'appsCount', { count: totalInstalled })
    }
  }

  const outcome = appsState.outcome
  const nothingMatched = active && deferredNeedle !== '' && installedList !== undefined
    && shownConnected.length === 0 && shownInstalled.length === 0

  return (
    <>
      <p className={css.intro}>{t('appsIntro')}</p>
      <p className={css.intro}>{t('appsReach')}</p>
      {active && outcome?.tone === 'success' && (
        <Toast
          key={outcome.id}
          tone="success"
          text={outcome.text}
          holdMs={toastHoldMs(outcome.text)}
          onDone={dismissOutcome}
        />
      )}
      {active && outcome?.tone === 'error' && (
        <div role="alert" className={`${css.error as string} ${css.stickyError as string}`}>
          <span>{outcome.text}</span>
          <Button variant="ghost" size="sm" onClick={retryOutcome}>{t('retry')}</Button>
          <Button variant="ghost" size="sm" onClick={dismissOutcome}>{t('dismiss')}</Button>
        </div>
      )}
      {nothingMatched && <p className={css.intro}>{t('noMatch', { query: deferredNeedle })}</p>}
      {nothingMatched && <p className={css.intro}>{t('appNoMatchHint')}</p>}
      {shownConnected.length > 0 && (
        <>
          <h3 className={css.subheading}>{t('appsConnectedTitle')}</h3>
          <ul className={css.cards}>
            {shownConnected.map(app => (
              <ConnectedAppCard
                key={app.id}
                t={t}
                app={app}
                pending={appsState.pending[normalizeAppKey(app.id)] ?? appsState.pending[normalizeAppKey(app.key)]}
                onBlock={block}
                onToggle={toggleApp}
                onRecheck={openRecheck}
                onDisconnect={openDisconnect}
                onImprove={improve}
                onOpenSession={openSession}
              />
            ))}
          </ul>
        </>
      )}
      <div className={css.head}>
        <h3 className={css.subheading}>{t('appsInstalledTitle')}</h3>
        {countText !== '' && <span className={css.count}>{countText}</span>}
        <span className={css.actions}>
          {appsState.loading && installedList !== undefined && (
            <span role="status" className={css.inlineStatus}>
              <StateDot state="ongoing" size={12} />
              {t('appRefreshing')}
            </span>
          )}
          <Button variant="ghost" size="sm" aria-expanded={adding} onClick={toggleAdding}>
            {t('appAdd')}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={appsState.loading}
            onClick={handleRefreshInstalled}
          >
            {t('appListRefresh')}
          </Button>
        </span>
      </div>
      {adding && <AddAppForm t={t} busy={appsState.loading} onAdd={add} />}
      {appsState.loadError !== '' && (
        <div role="alert" className={css.error}>
          <span>{appsState.loadError}</span>
          <Button variant="ghost" size="sm" onClick={handleRefreshInstalled}>
            {t('retry')}
          </Button>
        </div>
      )}
      {appsState.loading && installedList === undefined && <InstalledSkeleton label={t('appLoading')} />}
      {installedList !== undefined && totalInstalled === 0 && deferredNeedle === '' && (
        <p className={css.intro}>{t('appNone')}</p>
      )}
      {active && deferredNeedle !== '' && totalInstalled > 0 && shownInstalled.length === 0 && shownConnected.length > 0 && (
        <p className={css.intro}>{t('appNoInstalledMatch', { query: deferredNeedle })}</p>
      )}
      {visibleInstalled.length > 0 && (
        <ul className={css.cards}>
          {visibleInstalled.map((app) => {
            const normalizedKey = normalizeAppKey(app.key)
            const connected = connectedBy.get(normalizedKey)
            const pending = appsState.pending[normalizedKey]
              ?? (connected !== undefined ? appsState.pending[normalizeAppKey(connected.id)] : undefined)
            return (
              <InstalledAppCard
                key={app.key}
                t={t}
                app={app}
                connected={connected}
                pending={pending}
                onConnect={connect}
                onReconnect={openRecheck}
                onBlock={block}
              />
            )
          })}
        </ul>
      )}
      {remainingCount > 0 && (
        <div className={css.pagination}>
          <Button variant="outline" size="sm" onClick={handleShowMore}>
            {t('appShowMore', { remaining: remainingCount })}
          </Button>
        </div>
      )}
      {modal?.kind === 'recheck' && (
        <Modal
          open
          onClose={closeModal}
          title={t(modal.missingProfile ? 'appReconnectModalTitle' : 'appRecheckModalTitle', { name: modal.app.title })}
          closeLabel={t('close')}
          footer={(
            <>
              <Button variant="outline" onClick={closeModal}>{t('cancel')}</Button>
              <Button variant="primary" onClick={handleConfirmRecheck}>
                {t(recheckConfirmKey(mapChoice, modal.missingProfile))}
              </Button>
            </>
          )}
        >
          <div className={css.modalBody}>
            {modal.app.executable !== '' && <code className={css.code}>{modal.app.executable}</code>}
            {modal.app.controls > 0 && (
              <p className={css.warning}>
                {t(modal.app.controls === 1 ? 'appRecheckMappedNoteOne' : 'appRecheckMappedNote', { count: modal.app.controls })}
              </p>
            )}
            <fieldset className={css.choices}>
              <label className={css.choice}>
                <input
                  type="radio"
                  name="app-recheck-mode"
                  checked={!mapChoice}
                  onChange={handleChooseCliMode}
                />
                <span className={css.choiceText}>
                  <span className={css.choiceTitle}>{t('appModeCliTitle')}</span>
                  <span className={css.choiceHint}>{t('appModeCliHint')}</span>
                </span>
              </label>
              <label className={css.choice}>
                <input
                  type="radio"
                  name="app-recheck-mode"
                  checked={mapChoice}
                  onChange={handleChooseMapMode}
                />
                <span className={css.choiceText}>
                  <span className={css.choiceTitle}>{t('appRecheckMapTitle')}</span>
                  <span className={css.choiceHint}>{t('appRecheckMapHint')}</span>
                </span>
              </label>
            </fieldset>
          </div>
        </Modal>
      )}
      {modal?.kind === 'disconnect' && (
        <Modal
          open
          onClose={closeModal}
          tone="warning"
          title={t('appDisconnectModalTitle', { name: modal.app.title })}
          closeLabel={t('close')}
          footer={(
            <>
              <Button variant="outline" onClick={closeModal}>{t('cancel')}</Button>
              <Button variant="primary" onClick={handleConfirmDisconnect}>{t('appRemove')}</Button>
            </>
          )}
        >
          <div className={css.modalBody}>
            <p className={css.text}>{t('appDisconnectWarning', { name: modal.app.title })}</p>
            {modal.app.playbook && <p className={css.warning}>{t('appDisconnectPlaybookWarning')}</p>}
            <p className={css.text}>{t('appDisconnectPauseHint')}</p>
          </div>
        </Modal>
      )}
    </>
  )
}
