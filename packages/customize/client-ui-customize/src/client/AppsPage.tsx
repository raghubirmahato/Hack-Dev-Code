/**
 * App Control page: installed apps on the Host machine, connected with one click to generated MCP servers whose own
 * tested operations and guide an agent session then builds; Update has an agent fix reported problems or re-check them.
 */

import { useDeferredValue, useEffect, useMemo, useState } from 'react'
import { Button, Modal, StateDot, Switch, Tag, Toast, useClipboardCopy } from '@hackdevcode/dsh-client-ui-primitives/client'
import { TextSearchIndex } from '@hackdevcode/dsh-util-text-search'
import { normalizeAppKey } from './apps-store.ts'
import type { AppPendingEntry, AppPendingKind, AppRow, AppsStoreState } from './apps-store.ts'
import type { CustomizeSectionInjected, CustomizeSectionProps } from './CustomizeSection.tsx'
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
  const cliText = app.clis.length === 0
    ? t('appNoCli')
    : app.commands === 0
      ? t('appCliNoCommands', { list: app.clis.join(', ') })
      : t(app.commands === 1 ? 'appCliOne' : 'appCli', { list: app.clis.join(', '), count: app.commands })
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
  t, app, pending, onToggle, onRecheck, onDisconnect, onImprove, onOpenSession,
}: {
  readonly t: AppsPageProps['t']
  readonly app: AppRow
  readonly pending: AppPendingEntry | undefined
  readonly onToggle: (enabled: boolean) => void
  readonly onRecheck: (missingProfile: boolean) => void
  readonly onDisconnect: () => void
  readonly onImprove: () => void
  readonly onOpenSession: (sessionId: string) => void
}) {
  const [detailsOpen, setDetailsOpen] = useState(false)
  const build = app.build
  const building = build?.state === 'building'
  const queued = build?.state === 'queued'
  const modeKey = app.mode === undefined ? undefined : MODE_LABELS[app.mode]
  const issues = app.issues ?? 0
  const recentIssues = app.recentIssues ?? []
  // An agent should look at the app's tools: reported problems, a newer app version, a builder that stopped, or none built yet.
  const needsUpdate = !building && !queued && (issues > 0 || app.updatedTo !== undefined || build?.state === 'failed'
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

  return (
    <li className={css.card}>
      <div className={css.head}>
        <span className={css.name}>{app.title}</span>
        {app.version !== '' && <Tag tone="neutral">{app.version}</Tag>}
        {checking ? (
          <Tag tone="neutral">{t('appStatusChecking')}</Tag>
        ) : !app.enabled ? (
          <Tag tone="neutral">{t('appOff')}</Tag>
        ) : startFailed || errorNote !== '' ? (
          <Tag tone="danger">{t('appStatusUnavailable')}</Tag>
        ) : anyCheckFailed || a11yIssue !== undefined ? (
          <Tag tone="warning">{t('appStatusLimited')}</Tag>
        ) : (
          <Tag tone="success">{t('appReady')}</Tag>
        )}
        {modeKey !== undefined && <Tag tone="neutral">{t(modeKey)}</Tag>}
        {app.playbook && <Tag tone="neutral">{t('appPlaybook')}</Tag>}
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
            <Button variant="primary" size="sm" disabled={busy} onClick={onImprove}>
              {t('appUpdate')}
            </Button>
          )}
          <Switch
            checked={app.enabled}
            disabled={busy}
            label={t('appSwitch', { name: app.title })}
            onChange={onToggle}
          />
          <Button
            variant={missingProfile ? 'primary' : 'outline'}
            size="sm"
            disabled={busy}
            onClick={() => { onRecheck(missingProfile) }}
          >
            {t(missingProfile ? 'appReconnect' : 'appRefresh')}
          </Button>
          <Button variant="ghost" size="sm" disabled={busy} onClick={onDisconnect}>
            {t('appRemove')}
          </Button>
        </span>
      </div>
      <p className={css.text}>{summary(t, app)}</p>
      {build !== undefined && (
        <div className={css.head}>
          {building ? (
            <span role="status" className={css.inlineStatus}>
              <StateDot state="ongoing" size={12} />
              {t(BUILDING_LABELS[build.kind] ?? 'appBuildingBuild')}
            </span>
          ) : queued ? (
            <span role="status" className={css.inlineStatus}>
              <StateDot state="idle" size={12} />
              {t('appBuildQueued')}
            </span>
          ) : (
            <span className={css.warning}>{t('appBuildFailed', { note: build.note })}</span>
          )}
          {build.sessionId !== '' && (
            <Button variant="ghost" size="sm" onClick={() => { onOpenSession(build.sessionId) }}>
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
            <Button variant="ghost" size="sm" onClick={() => { setDetailsOpen(open => !open) }}>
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

/**
 * The App Control page.
 * @param props - translations, active visibility, connected rows, search text, plugin store state and stable actions.
 * @returns the page.
 */
export function AppsPage({
  t, active, rows, needle, appsState, loadInstalled, runAction, dismissOutcome, retryOutcome,
  connectApp, refreshApp, improveApp, openSession, setApp, removeApp, refreshSnapshot,
}: AppsPageProps) {
  const [modal, setModal] = useState<ModalState>()
  const [mapChoice, setMapChoice] = useState(false)
  const [pagination, setPagination] = useState<{ readonly query: string; readonly limit: number }>({
    query: '',
    limit: INSTALLED_PAGE_SIZE,
  })
  const deferredNeedle = useDeferredValue(needle)
  const fallbackError = t('errorFallback')

  // Load once into the plugin-scoped cache using the destructured stable loader (never depends on `face`).
  useEffect(() => {
    loadInstalled(false, fallbackError)
  }, [loadInstalled, fallbackError])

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
      substring: [app.publisher, app.description, app.executable, app.kind, kindLabel(t, app.kind)],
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

  const openRecheck = (app: AppRow, missingProfile: boolean): void => {
    setMapChoice(false)
    setModal({ kind: 'recheck', app, missingProfile })
  }
  const openDisconnect = (app: AppRow): void => {
    setModal({ kind: 'disconnect', app })
  }
  const closeModal = (): void => { setModal(undefined) }

  // Connect is one click: the command line and interfaces are read without opening the app; Check again maps windows.
  const connect = (app: InstalledAppRow): void => {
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
  }

  const confirmRecheck = (app: AppRow): void => {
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
  }

  // An agent session fixes the reported problems, re-checks the tools after an app update, or builds them.
  const improve = (app: AppRow): void => {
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
  }

  const confirmDisconnect = (app: AppRow): void => {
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
  }

  const toggleApp = (app: AppRow, enabled: boolean): void => {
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
  }

  const totalInstalled = installedList?.length ?? 0
  const countText = installedList === undefined
    ? ''
    : visibleInstalled.length < shownInstalled.length || shownInstalled.length < totalInstalled
      ? t('appsShowingCount', { shown: visibleInstalled.length, total: shownInstalled.length })
      : t(totalInstalled === 1 ? 'appsCountOne' : 'appsCount', { count: totalInstalled })

  const outcome = appsState.outcome
  const nothingMatched = active && deferredNeedle !== '' && installedList !== undefined
    && shownConnected.length === 0 && shownInstalled.length === 0

  return (
    <>
      <p className={css.intro}>{t('appsIntro')}</p>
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
      {shownConnected.length > 0 && (
        <>
          <h3 className={css.subheading}>{t('appsConnectedTitle')}</h3>
          <ul className={css.cards}>
            {shownConnected.map(app => (
              <ConnectedAppCard
                key={app.id}
                t={t}
                app={app}
                pending={appsState.pending[normalizeAppKey(app.id)]}
                onToggle={(enabled) => { toggleApp(app, enabled) }}
                onRecheck={(missingProfile) => { openRecheck(app, missingProfile) }}
                onDisconnect={() => { openDisconnect(app) }}
                onImprove={() => { improve(app) }}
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
          <Button
            variant="ghost"
            size="sm"
            disabled={appsState.loading}
            onClick={() => { loadInstalled(true, fallbackError) }}
          >
            {t('appListRefresh')}
          </Button>
        </span>
      </div>
      {appsState.loadError !== '' && (
        <div role="alert" className={css.error}>
          <span>{appsState.loadError}</span>
          <Button variant="ghost" size="sm" onClick={() => { loadInstalled(true, fallbackError) }}>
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
            const missingProfile = connected !== undefined && isMissingProfileNote(connected.note)
            return (
              <li key={app.key} className={css.card}>
                <div className={css.head}>
                  <span className={css.name}>{app.name}</span>
                  {app.version !== '' && <Tag tone="neutral">{app.version}</Tag>}
                  <Tag tone="neutral">{kindLabel(t, app.kind)}</Tag>
                  {connected !== undefined && (
                    missingProfile ? (
                      <Tag tone="warning">{t('appNeedsReconnect')}</Tag>
                    ) : !connected.enabled ? (
                      <Tag tone="neutral">{t('appOff')}</Tag>
                    ) : (
                      <Tag tone="success">{t('appConnected')}</Tag>
                    )
                  )}
                  {(pending !== undefined || connected === undefined || missingProfile) && (
                    <span className={css.actions}>
                      {pending !== undefined ? (
                        <span role="status" className={css.inlineStatus}>
                          <StateDot state="ongoing" size={12} />
                          {t(PENDING_LABELS[pending.kind])}
                        </span>
                      ) : missingProfile ? (
                        <Button variant="primary" size="sm" onClick={() => { openRecheck(connected, true) }}>
                          {t('appReconnect')}
                        </Button>
                      ) : (
                        <Button variant="primary" size="sm" onClick={() => { connect(app) }}>
                          {t('appConnect')}
                        </Button>
                      )}
                    </span>
                  )}
                </div>
                {app.publisher !== '' && <p className={css.text}>{app.publisher}</p>}
                {app.description !== '' && <p className={css.text}>{app.description}</p>}
                {app.executable !== '' && <code className={css.code}>{app.executable}</code>}
              </li>
            )
          })}
        </ul>
      )}
      {remainingCount > 0 && (
        <div className={css.pagination}>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setPagination({ query: deferredNeedle, limit: visibleLimit + INSTALLED_PAGE_SIZE })
            }}
          >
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
              <Button variant="primary" onClick={() => { confirmRecheck(modal.app) }}>
                {t(mapChoice ? 'appRecheckAndMap' : modal.missingProfile ? 'appReconnect' : 'appRefresh')}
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
                  onChange={() => { setMapChoice(false) }}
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
                  onChange={() => { setMapChoice(true) }}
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
              <Button variant="primary" onClick={() => { confirmDisconnect(modal.app) }}>{t('appRemove')}</Button>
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
