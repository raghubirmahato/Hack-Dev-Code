/** Customize settings section: skills, connectors, MCP servers and App Control, each on its own page. */

import { useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, KeyboardEvent } from 'react'
import type { CustomizeInstalledApp, CustomizeSnapshot } from '@hackdevcode/dsh-api-remotes/client'
import { Button, Input, SegmentedTabs, Switch, Tag } from '@hackdevcode/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@hackdevcode/dsh-client-ui-slots/client'
import { describeFailure } from './apps-store.ts'
import type { AppPendingKind, AppsStoreState } from './apps-store.ts'
import { draftServer, folders, slug } from './forms.ts'
import type { ConnectorConnectChoice, ConnectorRow, CustomServerDraft, ServerRow, SiteRow, SkillRow } from './forms.ts'
import { AppsPage } from './AppsPage.tsx'
import css from './CustomizeSection.module.css'

/** Registration-side business face for the section. */
export interface CustomizeSectionInjected {
  /** Read the servers, connectors and skills as they stand now. */
  read: () => Promise<CustomizeSnapshot>
  /** Turn a server on or off, optionally storing its keys and folders. */
  setServer: (id: string, change: { enabled: boolean; keys?: Record<string, string>; roots?: string[] }) => Promise<void>
  /** Add or replace one of the person's own servers. */
  saveCustom: (id: string, server: CustomServerDraft) => Promise<void>
  /** Remove one of the person's own servers. */
  removeCustom: (id: string) => Promise<void>
  /** Add a connector and start its sign-in; resolves to the link to open, when one is needed. */
  connect: (choice: ConnectorConnectChoice) => Promise<string | undefined>
  /** Sign out of a connector and remove it. */
  disconnect: (id: string) => Promise<void>
  /** Add a website session and open its sign-in window; resolves to the session id. */
  addSite: (site: { url: string; title?: string }) => Promise<string>
  /** Open a website session's sign-in window again. */
  openSite: (id: string) => Promise<void>
  /** Remove a website session with its sign-in. */
  removeSite: (id: string) => Promise<void>
  /** List the apps installed on the Host's machine; refresh reads them again. */
  installedApps: (refresh: boolean) => Promise<CustomizeInstalledApp[]>
  /** Connect an installed app; resolves to the id it is connected under. */
  connectApp: (app: { key: string; map: boolean }) => Promise<string>
  /** Probe a connected app again. */
  refreshApp: (id: string, map: boolean) => Promise<void>
  /** Start an agent session that fixes, re-checks or builds a connected app's tools; resolves to that session's id. */
  improveApp: (id: string) => Promise<string>
  /** Open a session in the main window, such as an app's builder. */
  openSession: (sessionId: string) => void
  /** Offer a connected app to agents, or stop offering it. */
  setApp: (id: string, enabled: boolean) => Promise<void>
  /** Disconnect an app. */
  removeApp: (id: string) => Promise<void>
  /** Load installed apps into the plugin-scoped cache, or refresh without clearing visible rows. */
  loadInstalledApps: (refresh: boolean, fallbackError: string) => void
  /** Run one per-app mutation guarded against concurrent re-entry on the same app. */
  runAppAction: (
    itemKey: string,
    kind: AppPendingKind,
    label: string,
    work: () => Promise<string | undefined>,
    fallbackError: string,
  ) => void
  /** Dismiss the latest App Control outcome banner or toast. */
  dismissAppOutcome: () => void
  /** Retry the latest failed App Control mutation. */
  retryAppOutcome: () => void
  /** Install a directory skill. */
  installSkill: (id: string) => Promise<void>
  /** Remove a skill the directory installed. */
  removeSkill: (id: string) => Promise<void>
  /** Open a link in a new browser window. */
  openLink: (url: string) => void
  hooks: {
    /** Counts the Host's change announcements; each new value asks for a fresh read. */
    revision: HostObservable<number>
    /** Plugin-scoped App Control cache and per-item operation state. */
    appsState: HostObservable<AppsStoreState>
  }
}

/** Props the renderer binds for the section. */
export type CustomizeSectionProps =
  PropsRuntime<'settings.section'>
  & PropsLocale<'settings.customize'>
  & InjectFace<CustomizeSectionInjected>

type Page = 'skills' | 'connectors' | 'servers' | 'apps'
type Translate = CustomizeSectionProps['t']
/** Runs one change, then reads the page again; a refusal shows as the page's error line. */
type Run = (change: () => Promise<void>) => void

/** Shared by the non-App-Control pages. */
interface PageProps {
  t: Translate
  busy: boolean
  run: Run
  face: CustomizeSectionProps
}

/** Placeholder card list shown while initial Customize data loads. */
function ListSkeleton({ label }: { readonly label: string }) {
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

function countSummary(
  t: Translate,
  shown: number,
  total: number,
  oneKey: 'skillsCountOne' | 'connectorsCountOne' | 'serversCountOne',
  manyKey: 'skillsCount' | 'connectorsCount' | 'serversCount',
): string {
  if (shown !== total) return t('listShowingCount', { shown, total })
  return total === 1 ? t(oneKey) : t(manyKey, { count: total })
}

function skillStateKey(state: SkillRow['state']): 'skillBuiltin' | 'skillInstalled' | 'skillOther' {
  if (state === 'builtin') return 'skillBuiltin'
  if (state === 'directory') return 'skillInstalled'
  return 'skillOther'
}

function SkillCard({
  t, busy, skill, onInstall, onRemove,
}: {
  readonly t: Translate
  readonly busy: boolean
  readonly skill: SkillRow
  readonly onInstall: (id: string) => void
  readonly onRemove: (id: string) => void
}) {
  const handleInstall = useCallback(() => { onInstall(skill.id) }, [onInstall, skill.id])
  const handleRemove = useCallback(() => { onRemove(skill.id) }, [onRemove, skill.id])
  return (
    <li className={css.card}>
      <div className={css.head}>
        <span className={css.name}>{skill.title}</span>
        <Tag tone="neutral">{skill.license}</Tag>
        {skill.state !== 'no' && (
          <Tag tone="success">
            {t(skillStateKey(skill.state))}
          </Tag>
        )}
        <span className={css.actions}>
          {skill.state === 'no' && (
            <Button variant="outline" size="sm" disabled={busy} onClick={handleInstall}>
              {t('skillInstall')}
            </Button>
          )}
          {skill.state === 'directory' && (
            <Button variant="ghost" size="sm" disabled={busy} onClick={handleRemove}>
              {t('skillRemove')}
            </Button>
          )}
        </span>
      </div>
      <p className={css.text}>{skill.description}</p>
    </li>
  )
}

function SkillsPage({ t, busy, run, face, rows, total }: PageProps & { rows: readonly SkillRow[]; total: number }) {
  const handleInstall = useCallback((id: string) => { run(() => face.installSkill(id)) }, [face, run])
  const handleRemove = useCallback((id: string) => { run(() => face.removeSkill(id)) }, [face, run])
  return (
    <>
      <div className={css.head}>
        <p className={css.intro}>{t('skillsIntro')}</p>
        <Tag tone="neutral">{countSummary(t, rows.length, total, 'skillsCountOne', 'skillsCount')}</Tag>
      </div>
      <ul className={css.cards}>
        {rows.map(skill => (
          <SkillCard
            key={skill.id}
            t={t}
            busy={busy}
            skill={skill}
            onInstall={handleInstall}
            onRemove={handleRemove}
          />
        ))}
      </ul>
    </>
  )
}

function SiteCard({
  t, busy, site, onOpen, onRemove,
}: {
  readonly t: Translate
  readonly busy: boolean
  readonly site: SiteRow
  readonly onOpen: (id: string, title: string) => void
  readonly onRemove: (id: string) => void
}) {
  const handleOpen = useCallback(() => { onOpen(site.id, site.title) }, [onOpen, site.id, site.title])
  const handleRemove = useCallback(() => { onRemove(site.id) }, [onRemove, site.id])
  return (
    <li className={css.card}>
      <div className={css.head}>
        <span className={css.name}>{site.title}</span>
        {site.note === '' && <Tag tone="success">{t('siteReady')}</Tag>}
        {site.playbook && <Tag tone="neutral">{t('sitePlaybook')}</Tag>}
        <span className={css.actions}>
          <Button variant="outline" size="sm" disabled={busy} onClick={handleOpen}>
            {t('siteOpen')}
          </Button>
          <Button variant="ghost" size="sm" disabled={busy} onClick={handleRemove}>
            {t('siteRemove')}
          </Button>
        </span>
      </div>
      <code className={css.code}>{site.url}</code>
      <p className={css.text}>{t('siteTools', { id: site.id })}</p>
      {site.note !== '' && <p className={css.note}>{site.note}</p>}
    </li>
  )
}

/** Website sessions: paste a link, sign in once in the window that opens, and the agent can use that account. */
function SitesPanel({ t, busy, run, face, rows, note }: PageProps & {
  rows: readonly SiteRow[]
  note: (message: string) => void
}) {
  const [url, setUrl] = useState('')
  const add = useCallback(() => {
    const address = url.trim()
    run(async () => {
      await face.addSite({ url: address })
      note(t('siteOpened', { name: address }))
    })
    setUrl('')
  }, [face, note, run, t, url])
  const handleUrlChange = useCallback((event: ChangeEvent<HTMLInputElement>) => { setUrl(event.target.value) }, [])
  const handleUrlKeyDown = useCallback((event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' && !busy && url.trim() !== '') add()
  }, [add, busy, url])
  const handleOpenSite = useCallback((id: string, title: string) => {
    run(async () => {
      await face.openSite(id)
      note(t('siteOpened', { name: title }))
    })
  }, [face, note, run, t])
  const handleRemoveSite = useCallback((id: string) => {
    run(() => face.removeSite(id))
  }, [face, run])
  return (
    <>
      <h3 className={css.subheading}>{t('sitesTitle')}</h3>
      <p className={css.intro}>{t('sitesIntro')}</p>
      <div className={css.form}>
        <Input
          className={css.wide as string}
          aria-label={t('siteUrl')}
          placeholder={t('siteUrl')}
          value={url}
          onChange={handleUrlChange}
          onKeyDown={handleUrlKeyDown}
        />
        <Button variant="primary" size="sm" disabled={busy || url.trim() === ''} onClick={add}>{t('siteAdd')}</Button>
      </div>
      {rows.length > 0 && (
        <ul className={css.cards}>
          {rows.map(site => (
            <SiteCard
              key={site.id}
              t={t}
              busy={busy}
              site={site}
              onOpen={handleOpenSite}
              onRemove={handleRemoveSite}
            />
          ))}
        </ul>
      )}
    </>
  )
}

function ConnectorCard({
  t, busy, connector, onOpenLink, onConnect, onDisconnect,
}: {
  readonly t: Translate
  readonly busy: boolean
  readonly connector: ConnectorRow
  readonly onOpenLink: (url: string) => void
  readonly onConnect: (choice: ConnectorConnectChoice, name: string) => void
  readonly onDisconnect: (id: string) => void
}) {
  const handleWebsite = useCallback(() => { onOpenLink(connector.homepage) }, [connector.homepage, onOpenLink])
  const handleConnect = useCallback(() => { onConnect({ id: connector.id }, connector.title) }, [connector.id, connector.title, onConnect])
  const handleDisconnect = useCallback(() => { onDisconnect(connector.id) }, [connector.id, onDisconnect])
  return (
    <li className={css.card}>
      <div className={css.head}>
        <span className={css.name}>{connector.title}</span>
        {connector.signedIn && <Tag tone="success">{t('connectorConnected')}</Tag>}
        {connector.added && !connector.signedIn && <Tag tone="warning">{t('connectorPending')}</Tag>}
        <span className={css.actions}>
          {connector.homepage !== '' && (
            <Button variant="ghost" size="sm" onClick={handleWebsite}>{t('website')}</Button>
          )}
          {!connector.signedIn && (
            <Button variant="outline" size="sm" disabled={busy} onClick={handleConnect}>
              {t(connector.added ? 'connectorSignIn' : 'connectorConnect')}
            </Button>
          )}
          {connector.added && (
            <Button variant="ghost" size="sm" disabled={busy} onClick={handleDisconnect}>
              {t('connectorDisconnect')}
            </Button>
          )}
        </span>
      </div>
      <p className={css.text}>{connector.description}</p>
    </li>
  )
}

function ConnectorsPage({ t, busy, run, face, rows, total, connectTo, fail }: PageProps & {
  rows: readonly ConnectorRow[]
  total: number
  /** Starts one sign-in and opens its link. */
  connectTo: (choice: ConnectorConnectChoice, name: string) => void
  fail: (message: string) => void
}) {
  const oauthPanelId = useId()
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [oauthOpen, setOauthOpen] = useState(false)
  const [clientId, setClientId] = useState('')
  const [clientSecret, setClientSecret] = useState('')
  const add = useCallback(() => {
    const id = slug(name)
    if (id === undefined) {
      fail(t('badName'))
      return
    }
    const trimmedClientId = clientId.trim()
    const trimmedClientSecret = clientSecret.trim()
    if (trimmedClientId === '' && trimmedClientSecret !== '') {
      fail(t('connectorClientIdRequired'))
      return
    }
    connectTo({
      id,
      url: url.trim(),
      title: name.trim(),
      ...trimmedClientId !== '' ? { clientId: trimmedClientId } : {},
      ...trimmedClientSecret !== '' ? { clientSecret: trimmedClientSecret } : {},
    }, name.trim())
    setName('')
    setUrl('')
    setClientId('')
    setClientSecret('')
    setOauthOpen(false)
  }, [clientId, clientSecret, connectTo, fail, name, t, url])
  const handleDisconnect = useCallback((id: string) => { run(() => face.disconnect(id)) }, [face, run])
  const handleNameChange = useCallback((event: ChangeEvent<HTMLInputElement>) => { setName(event.target.value) }, [])
  const handleUrlChange = useCallback((event: ChangeEvent<HTMLInputElement>) => { setUrl(event.target.value) }, [])
  const handleToggleOauth = useCallback(() => { setOauthOpen(open => !open) }, [])
  const handleClientIdChange = useCallback((event: ChangeEvent<HTMLInputElement>) => { setClientId(event.target.value) }, [])
  const handleClientSecretChange = useCallback((event: ChangeEvent<HTMLInputElement>) => { setClientSecret(event.target.value) }, [])
  return (
    <>
      <div className={css.head}>
        <p className={css.intro}>{t('connectorsIntro')}</p>
        <Tag tone="neutral">{countSummary(t, rows.length, total, 'connectorsCountOne', 'connectorsCount')}</Tag>
      </div>
      <ul className={css.cards}>
        {rows.map(connector => (
          <ConnectorCard
            key={connector.id}
            t={t}
            busy={busy}
            connector={connector}
            onOpenLink={face.openLink}
            onConnect={connectTo}
            onDisconnect={handleDisconnect}
          />
        ))}
      </ul>
      <h3 className={css.subheading}>{t('connectorAddTitle')}</h3>
      <div className={css.form}>
        <Input aria-label={t('name')} placeholder={t('name')} value={name} onChange={handleNameChange} />
        <Input
          className={css.wide as string}
          aria-label={t('connectorUrl')}
          placeholder={t('connectorUrl')}
          value={url}
          onChange={handleUrlChange}
        />
        <Button variant="primary" size="sm" disabled={busy || name.trim() === '' || url.trim() === ''} onClick={add}>
          {t('connectorAdd')}
        </Button>
      </div>
      <div className={css.disclosure}>
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={oauthOpen}
          aria-controls={oauthPanelId}
          onClick={handleToggleOauth}
        >
          {t('connectorOauthToggle')}
        </Button>
        {oauthOpen && (
          <div id={oauthPanelId} className={css.oauthPanel}>
            <p className={css.text}>{t('connectorOauthHint')}</p>
            <div className={css.form}>
              <Input
                className={css.wide as string}
                autoComplete="off"
                aria-label={t('connectorClientId')}
                placeholder={t('connectorClientId')}
                value={clientId}
                onChange={handleClientIdChange}
              />
              <Input
                className={css.wide as string}
                type="password"
                autoComplete="off"
                aria-label={t('connectorClientSecret')}
                placeholder={t('connectorClientSecret')}
                value={clientSecret}
                onChange={handleClientSecretChange}
              />
            </div>
          </div>
        )}
      </div>
    </>
  )
}

function ServerKeyInput({
  keyName, description, value, onChangeKey,
}: {
  readonly keyName: string
  readonly description: string
  readonly value: string
  readonly onChangeKey: (name: string, value: string) => void
}) {
  const handleChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    onChangeKey(keyName, event.target.value)
  }, [keyName, onChangeKey])
  return (
    <Input
      className={css.wide as string}
      type="password"
      autoComplete="off"
      aria-label={keyName}
      placeholder={`${keyName}: ${description}`}
      value={value}
      onChange={handleChange}
    />
  )
}

function ServerCard({ t, busy, run, face, server }: PageProps & { server: ServerRow }) {
  const [keys, setKeys] = useState<Record<string, string>>({})
  const [roots, setRoots] = useState(() => server.roots.join(', '))
  const missing = server.requires.filter(key => !key.set)
  const save = useCallback(() => {
    const filled = Object.fromEntries(Object.entries(keys).filter(([, value]) => value !== ''))
    run(async () => {
      await face.setServer(server.id, {
        enabled: server.enabled,
        keys: filled,
        ...server.opensFolders ? { roots: folders(roots) } : {},
      })
      setKeys({})
    })
  }, [face, keys, roots, run, server.enabled, server.id, server.opensFolders])
  const handleToggle = useCallback((enabled: boolean) => {
    run(() => face.setServer(server.id, { enabled }))
  }, [face, run, server.id])
  const handleWebsite = useCallback(() => { face.openLink(server.homepage) }, [face, server.homepage])
  const handleRemove = useCallback(() => { run(() => face.removeCustom(server.id)) }, [face, run, server.id])
  const handleKeyChange = useCallback((keyName: string, value: string) => {
    setKeys(current => ({ ...current, [keyName]: value }))
  }, [])
  const handleRootsChange = useCallback((event: ChangeEvent<HTMLInputElement>) => { setRoots(event.target.value) }, [])
  return (
    <li className={css.card}>
      <div className={css.head}>
        <Switch
          checked={server.enabled}
          disabled={busy}
          label={t('serverSwitch', { name: server.title })}
          onChange={handleToggle}
        />
        <span className={css.name}>{server.title}</span>
        {server.custom && <Tag tone="neutral">{t('serverCustom')}</Tag>}
        <span className={css.actions}>
          {server.homepage !== '' && (
            <Button variant="ghost" size="sm" onClick={handleWebsite}>{t('website')}</Button>
          )}
          {server.custom && (
            <Button variant="ghost" size="sm" disabled={busy} onClick={handleRemove}>
              {t('serverRemove')}
            </Button>
          )}
        </span>
      </div>
      {server.description !== '' && <p className={css.text}>{server.description}</p>}
      <code className={css.code}>{server.url === '' ? server.command : server.url}</code>
      {server.note !== '' && <p className={css.note}>{server.note}</p>}
      {(missing.length > 0 || server.opensFolders) && (
        <div className={css.form}>
          {missing.map(key => (
            <ServerKeyInput
              key={key.name}
              keyName={key.name}
              description={key.description}
              value={keys[key.name] ?? ''}
              onChangeKey={handleKeyChange}
            />
          ))}
          {server.opensFolders && (
            <Input
              className={css.wide as string}
              aria-label={t('serverFolders')}
              placeholder={t('serverFolders')}
              value={roots}
              onChange={handleRootsChange}
            />
          )}
          <Button variant="outline" size="sm" disabled={busy} onClick={save}>{t('serverSave')}</Button>
        </div>
      )}
    </li>
  )
}

function ServersPage({ t, busy, run, face, rows, total, fail }: PageProps & {
  rows: readonly ServerRow[]
  total: number
  fail: (message: string) => void
}) {
  const [name, setName] = useState('')
  const [line, setLine] = useState('')
  const add = useCallback(() => {
    const id = slug(name)
    if (id === undefined) {
      fail(t('badName'))
      return
    }
    run(() => face.saveCustom(id, draftServer(name, line)))
    setName('')
    setLine('')
  }, [face, fail, line, name, run, t])
  const handleNameChange = useCallback((event: ChangeEvent<HTMLInputElement>) => { setName(event.target.value) }, [])
  const handleLineChange = useCallback((event: ChangeEvent<HTMLInputElement>) => { setLine(event.target.value) }, [])
  return (
    <>
      <div className={css.head}>
        <p className={css.intro}>{t('serversIntro')}</p>
        <Tag tone="neutral">{countSummary(t, rows.length, total, 'serversCountOne', 'serversCount')}</Tag>
      </div>
      <ul className={css.cards}>
        {rows.map(server => <ServerCard key={server.id} t={t} busy={busy} run={run} face={face} server={server} />)}
      </ul>
      <h3 className={css.subheading}>{t('serverAddTitle')}</h3>
      <div className={css.form}>
        <Input aria-label={t('name')} placeholder={t('name')} value={name} onChange={handleNameChange} />
        <Input
          className={css.wide as string}
          aria-label={t('serverCommand')}
          placeholder={t('serverCommand')}
          value={line}
          onChange={handleLineChange}
        />
        <Button variant="primary" size="sm" disabled={busy || name.trim() === '' || line.trim() === ''} onClick={add}>
          {t('serverAdd')}
        </Button>
      </div>
    </>
  )
}

interface ActionError {
  readonly message: string
  readonly retry?: (() => void) | undefined
}

/**
 * Render the Customize page.
 * @param props - the renderer-bound face: translations, the Host calls and the change counter.
 * @returns the section with its four pages.
 */
export function CustomizeSection(props: CustomizeSectionProps) {
  const {
    t, read, connect, openLink, useRevision, useAppsState,
    connectApp, refreshApp, improveApp, openSession, close, setApp, removeApp,
    loadInstalledApps, runAppAction, dismissAppOutcome, retryAppOutcome,
  } = props
  const baseId = useId()
  const revision = useRevision(value => value)
  const appsState = useAppsState(value => value)
  const [page, setPage] = useState<Page>('skills')
  const [visited, setVisited] = useState<ReadonlySet<Page>>(() => new Set<Page>(['skills']))
  const [snapshot, setSnapshot] = useState<CustomizeSnapshot>()
  const [readError, setReadError] = useState('')
  const [actionError, setActionError] = useState<ActionError>()
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [query, setQuery] = useState('')
  const deferredQuery = useDeferredValue(query.trim())

  const mountedRef = useRef(true)
  const readSeqRef = useRef(0)
  const busyCountRef = useRef(0)
  const fallbackRef = useRef(t('errorFallback'))
  fallbackRef.current = t('errorFallback')

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const refreshSnapshot = useCallback(async (): Promise<void> => {
    readSeqRef.current += 1
    const seq = readSeqRef.current
    try {
      const next = await read()
      if (!mountedRef.current || seq !== readSeqRef.current) return
      setSnapshot(next)
      setReadError('')
    } catch (reason: unknown) {
      if (!mountedRef.current || seq !== readSeqRef.current) return
      setReadError(describeFailure(reason, fallbackRef.current).message)
    }
  }, [read])

  // Every Host announcement reads the page again, discarding out-of-order answers.
  useEffect(() => {
    void refreshSnapshot()
  }, [refreshSnapshot, revision])

  const runRef = useRef<Run>(() => {})
  const run: Run = useCallback((change) => {
    busyCountRef.current += 1
    setBusy(true)
    setActionError(undefined)
    setNotice('')
    void change()
      .then(
        async () => { await refreshSnapshot() },
        (reason: unknown) => {
          if (!mountedRef.current) return
          setActionError({
            message: describeFailure(reason, fallbackRef.current).message,
            retry: () => { runRef.current(change) },
          })
        },
      )
      .finally(() => {
        busyCountRef.current -= 1
        if (mountedRef.current && busyCountRef.current === 0) setBusy(false)
      })
  }, [refreshSnapshot])
  runRef.current = run

  const selectPage = useCallback((next: Page): void => {
    setPage(next)
    setVisited(prev => prev.has(next) ? prev : new Set([...prev, next]))
    setNotice('')
    setActionError(undefined)
  }, [])

  const connectTo = useCallback((choice: ConnectorConnectChoice, name: string) => {
    run(async () => {
      const link = await connect(choice)
      if (link === undefined) return
      openLink(link)
      setNotice(t('connectorOpened', { name }))
    })
  }, [connect, openLink, run, t])
  const fail = useCallback((message: string): void => { setActionError({ message }) }, [])
  const handleQueryChange = useCallback((event: ChangeEvent<HTMLInputElement>) => { setQuery(event.target.value) }, [])
  const handleRetryRead = useCallback(() => {
    setReadError('')
    void refreshSnapshot()
  }, [refreshSnapshot])
  const handleDismissActionError = useCallback(() => { setActionError(undefined) }, [])
  const handleOpenSession = useCallback((sessionId: string) => {
    openSession(sessionId)
    close()
  }, [close, openSession])

  const shared: PageProps = { t, busy, run, face: props }

  // Pre-index lowercase search text once per snapshot so filtering 100+ skills, connectors or servers stays fast.
  const searchIndex = useMemo(() => {
    const index = <T extends { id: string; title: string; description: string }>(rows: readonly T[]) =>
      rows.map(row => ({ row, text: `${row.id} ${row.title} ${row.description}`.toLowerCase() }))
    return {
      skills: index(snapshot?.skills ?? []),
      connectors: index(snapshot?.connectors ?? []),
      servers: index(snapshot?.servers ?? []),
    }
  }, [snapshot])
  const needle = deferredQuery.toLowerCase()
  const { skills, connectors, servers } = useMemo(() => {
    const filterIndexed = <T,>(indexed: readonly { readonly row: T; readonly text: string }[]): readonly T[] =>
      needle === '' ? indexed.map(item => item.row) : indexed.filter(item => item.text.includes(needle)).map(item => item.row)
    return {
      skills: filterIndexed(searchIndex.skills),
      connectors: filterIndexed(searchIndex.connectors),
      servers: filterIndexed(searchIndex.servers),
    }
  }, [needle, searchIndex])
  let shown = servers.length
  if (page === 'skills') shown = skills.length
  else if (page === 'connectors') shown = connectors.length
  const tab = (value: Page, label: string) => ({ value, label, id: `${baseId}-tab-${value}`, panelId: `${baseId}-panel-${value}` })

  return (
    <div className={css.section}>
      <h2 className={css.heading}>{t('title')}</h2>
      <p className={css.intro}>{t('intro')}</p>
      <SegmentedTabs
        size="sm"
        className={css.tabs}
        label={t('tabs')}
        value={page}
        onChange={selectPage}
        items={[
          tab('skills', t('tabSkills')),
          tab('connectors', t('tabConnectors')),
          tab('servers', t('tabServers')),
          tab('apps', t('tabApps')),
        ]}
      />
      <Input
        type="search"
        aria-label={t('search')}
        placeholder={t('search')}
        value={query}
        onChange={handleQueryChange}
      />
      {readError !== '' && (
        <div role="alert" className={css.error}>
          <span>{readError}</span>
          <Button variant="ghost" size="sm" onClick={handleRetryRead}>
            {t('retry')}
          </Button>
        </div>
      )}
      {actionError !== undefined && (
        <div role="alert" className={css.error}>
          <span>{actionError.message}</span>
          {actionError.retry !== undefined && (
            <Button variant="ghost" size="sm" onClick={actionError.retry}>
              {t('retry')}
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={handleDismissActionError}>
            {t('dismiss')}
          </Button>
        </div>
      )}
      {notice !== '' && <p role="status" className={css.notice}>{notice}</p>}
      {snapshot === undefined && readError === '' && <ListSkeleton label={t('loading')} />}
      {snapshot !== undefined && page !== 'apps' && needle !== '' && shown === 0 && (
        <p className={css.intro}>{t('noMatch', { query: deferredQuery })}</p>
      )}
      {snapshot !== undefined && visited.has('skills') && (
        <div
          id={`${baseId}-panel-skills`}
          role="tabpanel"
          aria-labelledby={`${baseId}-tab-skills`}
          className={css.panel}
          hidden={page !== 'skills'}
        >
          <SkillsPage {...shared} rows={skills} total={snapshot.skills.length} />
        </div>
      )}
      {snapshot !== undefined && visited.has('connectors') && (
        <div
          id={`${baseId}-panel-connectors`}
          role="tabpanel"
          aria-labelledby={`${baseId}-tab-connectors`}
          className={css.panel}
          hidden={page !== 'connectors'}
        >
          <SitesPanel {...shared} rows={snapshot.sites} note={setNotice} />
          <ConnectorsPage {...shared} rows={connectors} total={snapshot.connectors.length} connectTo={connectTo} fail={fail} />
        </div>
      )}
      {snapshot !== undefined && visited.has('servers') && (
        <div
          id={`${baseId}-panel-servers`}
          role="tabpanel"
          aria-labelledby={`${baseId}-tab-servers`}
          className={css.panel}
          hidden={page !== 'servers'}
        >
          <ServersPage {...shared} rows={servers} total={snapshot.servers.length} fail={fail} />
        </div>
      )}
      {snapshot !== undefined && visited.has('apps') && (
        <div
          id={`${baseId}-panel-apps`}
          role="tabpanel"
          aria-labelledby={`${baseId}-tab-apps`}
          className={css.panel}
          hidden={page !== 'apps'}
        >
          <AppsPage
            t={t}
            active={page === 'apps'}
            rows={snapshot.apps}
            needle={deferredQuery}
            appsState={appsState}
            loadInstalled={loadInstalledApps}
            runAction={runAppAction}
            dismissOutcome={dismissAppOutcome}
            retryOutcome={retryAppOutcome}
            connectApp={connectApp}
            refreshApp={refreshApp}
            improveApp={improveApp}
            openSession={handleOpenSession}
            setApp={setApp}
            removeApp={removeApp}
            refreshSnapshot={refreshSnapshot}
          />
        </div>
      )}
      <p className={css.footnote}>{t('pluginsNote')}</p>
    </div>
  )
}
