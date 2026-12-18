/** Customize settings section: skills, connectors, MCP servers and App Control, each on its own page. */

import { useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { CustomizeInstalledApp, CustomizeSnapshot } from '@hackdevcode/dsh-api-remotes/client'
import { Button, Input, SegmentedTabs, Switch, Tag } from '@hackdevcode/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@hackdevcode/dsh-client-ui-slots/client'
import { TextSearchIndex } from '@hackdevcode/dsh-util-text-search'
import { describeFailure } from './apps-store.ts'
import type { AppPendingKind, AppsStoreState } from './apps-store.ts'
import { draftServer, folders, slug } from './forms.ts'
import type {
  ChromeAvatarColor, ChromeProfileRow, ChromeProfilesListing, ConnectorConnectChoice, ConnectorRow, CustomServerDraft, ServerRow,
  SiteProfileBinding, SiteRow, SkillRow,
} from './forms.ts'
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
  /** Add a website session with its selected browser profile and open its sign-in window; resolves to the session id. */
  addSite: (site: { url: string; title?: string; profile?: SiteProfileBinding }) => Promise<string>
  /** Open a website session's sign-in window again. */
  openSite: (id: string) => Promise<void>
  /** List the local Chrome-family profiles a website session can bind to; refresh reads Local State again. */
  chromeProfiles: (refresh: boolean) => Promise<ChromeProfilesListing>
  /** Change a website session's browser profile binding to a detected Chrome profile or the dedicated profile. */
  setSiteProfile: (id: string, profile: SiteProfileBinding) => Promise<void>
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

function SkillsPage({ t, busy, run, face, rows }: PageProps & { rows: readonly SkillRow[] }) {
  return (
    <>
      <p className={css.intro}>{t('skillsIntro')}</p>
      <ul className={css.cards}>
        {rows.map(skill => (
          <li key={skill.id} className={css.card}>
            <div className={css.head}>
              <span className={css.name}>{skill.title}</span>
              <Tag tone="neutral">{skill.license}</Tag>
              {skill.state !== 'no' && (
                <Tag tone="success">
                  {t(skill.state === 'builtin' ? 'skillBuiltin' : skill.state === 'directory' ? 'skillInstalled' : 'skillOther')}
                </Tag>
              )}
              <span className={css.actions}>
                {skill.state === 'no' && (
                  <Button variant="outline" size="sm" disabled={busy} onClick={() => { run(() => face.installSkill(skill.id)) }}>
                    {t('skillInstall')}
                  </Button>
                )}
                {skill.state === 'directory' && (
                  <Button variant="ghost" size="sm" disabled={busy} onClick={() => { run(() => face.removeSkill(skill.id)) }}>
                    {t('skillRemove')}
                  </Button>
                )}
              </span>
            </div>
            <p className={css.text}>{skill.description}</p>
          </li>
        ))}
      </ul>
    </>
  )
}

const PROFILE_SOURCE_LABELS = {
  chrome: 'siteProfileSourceChrome',
  chromium: 'siteProfileSourceChromium',
  edge: 'siteProfileSourceEdge',
} as const

const AVATAR_CLASSES: Readonly<Record<ChromeAvatarColor, string>> = {
  blue: css.avatarBlue ?? '',
  green: css.avatarGreen ?? '',
  purple: css.avatarPurple ?? '',
  orange: css.avatarOrange ?? '',
  red: css.avatarRed ?? '',
  teal: css.avatarTeal ?? '',
}

const PROFILE_PREFIX = 'chrome:'

function profileOptionKey(directory: string): string {
  return `${PROFILE_PREFIX}${directory}`
}

function bindingValue(binding: SiteRow['profile'] | undefined): string {
  if (binding?.kind === 'chrome') return profileOptionKey(binding.directory)
  return 'dedicated'
}

function bindingFromSelection(listing: ChromeProfilesListing | undefined, key: string | undefined): SiteProfileBinding | undefined {
  if (key === undefined) return undefined
  if (key === 'dedicated') return { kind: 'dedicated' }
  const directory = key.slice(PROFILE_PREFIX.length)
  const profile = listing?.profiles.find(candidate => candidate.directory === directory)
  if (profile === undefined) return undefined
  return {
    kind: 'chrome',
    directory: profile.directory,
    name: profile.name,
    ...profile.email === '' ? {} : { email: profile.email },
  }
}

function bindingFromSiteValue(
  listing: ChromeProfilesListing | undefined,
  value: string,
  current: SiteRow['profile'] | undefined,
): SiteProfileBinding | undefined {
  if (value === bindingValue(current) && current !== undefined) return current
  return bindingFromSelection(listing, value)
}

function bindingLabel(binding: SiteRow['profile'] | undefined, dedicatedLabel: string): string {
  if (binding === undefined || binding.kind === 'dedicated') return dedicatedLabel
  const email = binding.email ?? ''
  return email === '' ? binding.name : `${binding.name} (${email})`
}

function profileOptionLabel(profile: ChromeProfileRow, runningLabel: string): string {
  const parts = [profile.email === '' ? profile.name : `${profile.name} (${profile.email})`]
  if (profile.running) parts.push(runningLabel)
  return parts.join(' - ')
}

function selectedChromeProfile(listing: ChromeProfilesListing | undefined, selection: string | undefined): ChromeProfileRow | undefined {
  if (listing === undefined || selection === undefined || selection === 'dedicated') return undefined
  const directory = selection.slice(PROFILE_PREFIX.length)
  return listing.profiles.find(profile => profile.directory === directory)
}

function listingHasProfile(listing: ChromeProfilesListing | undefined, directory: string): boolean {
  return listing?.profiles.some(profile => profile.directory === directory) === true
}

/** Website sessions: choose a Chrome or dedicated profile, paste a link, sign in once, and the agent uses that account. */
function SitesPanel({ t, busy, run, face, rows, note }: PageProps & {
  rows: readonly SiteRow[]
  note: (message: string) => void
}) {
  const [url, setUrl] = useState('')
  const [listing, setListing] = useState<ChromeProfilesListing>()
  const [profilesLoading, setProfilesLoading] = useState(true)
  const [profilesError, setProfilesError] = useState('')
  const [selection, setSelection] = useState<string>()
  const [selectionError, setSelectionError] = useState('')
  const radioName = useId()
  const faceRef = useRef(face)
  const tRef = useRef(t)
  const selectionRef = useRef(selection)
  const mountedRef = useRef(true)
  const profilesSeqRef = useRef(0)
  faceRef.current = face
  tRef.current = t
  selectionRef.current = selection

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const loadProfiles = useCallback((refresh: boolean): void => {
    profilesSeqRef.current += 1
    const seq = profilesSeqRef.current
    setProfilesLoading(true)
    setProfilesError('')
    void faceRef.current.chromeProfiles(refresh).then(
      (next) => {
        if (!mountedRef.current || seq !== profilesSeqRef.current) return
        setListing(next)
        setProfilesLoading(false)
        const current = selectionRef.current
        if (current === undefined || current === 'dedicated') return
        const directory = current.slice(PROFILE_PREFIX.length)
        if (listingHasProfile(next, directory)) return
        setSelection(undefined)
        setSelectionError(tRef.current('siteProfileRemoved'))
      },
      (reason: unknown) => {
        if (!mountedRef.current || seq !== profilesSeqRef.current) return
        setProfilesLoading(false)
        setProfilesError(describeFailure(reason, tRef.current('siteProfileLoadFailed')).message)
      },
    )
  }, [])

  useEffect(() => { loadProfiles(false) }, [loadProfiles])

  const choose = (value: string): void => {
    setSelection(value)
    setSelectionError('')
  }
  const add = () => {
    const address = url.trim()
    const binding = bindingFromSelection(listing, selection)
    if (binding === undefined) {
      setSelectionError(t('siteProfileRequired'))
      return
    }
    setSelectionError('')
    run(async () => {
      await face.addSite({ url: address, profile: binding })
      note(t('siteOpened', { name: address }))
      setUrl('')
    })
  }
  const changeSiteProfile = (site: SiteRow, value: string): void => {
    if (value === bindingValue(site.profile)) return
    const binding = bindingFromSiteValue(listing, value, site.profile)
    if (binding === undefined) {
      setProfilesError(t('siteProfileRemoved'))
      return
    }
    run(async () => { await face.setSiteProfile(site.id, binding) })
  }
  const fetchingFirst = profilesLoading && listing === undefined
  const choicesVisible = !fetchingFirst && (listing !== undefined || profilesError !== '')
  const selectedProfile = selectedChromeProfile(listing, selection)
  const sourceLabel = listing === undefined || listing.browser === 'none' ? '' : t(PROFILE_SOURCE_LABELS[listing.browser])
  const refreshLabel = profilesLoading ? t('siteProfileRefreshing') : t('siteProfileRefresh')
  return (
    <>
      <h3 className={css.subheading}>{t('sitesTitle')}</h3>
      <p className={css.intro}>{t('sitesIntro')}</p>
      <fieldset className={css.profileCard}>
        <legend className={css.profileLegend}>{t('siteProfileTitle')}</legend>
        <div className={css.profileMeta}>
          {sourceLabel !== '' && <span className={css.profileSource}>{sourceLabel}</span>}
          <Button variant="ghost" size="sm" disabled={profilesLoading} onClick={() => { loadProfiles(true) }}>
            {refreshLabel}
          </Button>
        </div>
        <p className={css.text}>{t('siteProfileHint')}</p>
        {profilesError !== '' && (
          <div role="alert" className={css.error}>
            <span>{profilesError}</span>
            <Button variant="ghost" size="sm" disabled={profilesLoading} onClick={() => { loadProfiles(true) }}>
              {t('retry')}
            </Button>
          </div>
        )}
        {listing !== undefined && listing.note !== '' && <p className={css.warning}>{listing.note}</p>}
        {profilesLoading && <p role="status" className={css.text}>{t('siteProfileLoading')}</p>}
        {choicesVisible && (
          <div role="radiogroup" aria-label={t('siteProfileChoose')} className={css.profileChoices}>
            {(listing?.profiles ?? []).map((profile) => {
              const key = profileOptionKey(profile.directory)
              const selected = selection === key
              return (
                <label key={key} className={css.profileOption} data-selected={selected ? 'true' : 'false'}>
                  <input
                    type="radio"
                    name={radioName}
                    value={key}
                    checked={selected}
                    onChange={() => { choose(key) }}
                  />
                  <span className={`${css.avatar} ${AVATAR_CLASSES[profile.color]}`} aria-hidden="true">{profile.initials}</span>
                  <span className={css.profileText}>
                    <span className={css.profileName}>{profile.name}</span>
                    <span className={css.profileEmail}>{profile.email === '' ? t('siteProfileNoEmail') : profile.email}</span>
                  </span>
                  {profile.running && <Tag tone="warning">{t('siteProfileRunning')}</Tag>}
                </label>
              )
            })}
            <label className={css.profileOption} data-selected={selection === 'dedicated' ? 'true' : 'false'}>
              <input
                type="radio"
                name={radioName}
                value="dedicated"
                checked={selection === 'dedicated'}
                onChange={() => { choose('dedicated') }}
              />
              <span className={`${css.avatar} ${css.avatarDedicated}`} aria-hidden="true">{t('siteProfileDedicatedInitial')}</span>
              <span className={css.profileText}>
                <span className={css.profileName}>{t('siteProfileDedicated')}</span>
                <span className={css.profileEmail}>{t('siteProfileDedicatedHint')}</span>
              </span>
            </label>
          </div>
        )}
        {listing !== undefined && listing.profiles.length === 0 && !profilesLoading && profilesError === '' && (
          <p className={css.text}>{t('siteProfileEmpty')}</p>
        )}
        {selectedProfile?.running === true && <p className={css.warning}>{t('siteProfileRunningHint')}</p>}
        {selectionError !== '' && <p role="alert" className={css.note}>{selectionError}</p>}
      </fieldset>
      <div className={css.form}>
        <Input
          className={css.wide as string}
          aria-label={t('siteUrl')}
          placeholder={t('siteUrl')}
          value={url}
          onChange={(event) => { setUrl(event.target.value) }}
          onKeyDown={(event) => { if (event.key === 'Enter' && !busy && url.trim() !== '') add() }}
        />
        <Button variant="primary" size="sm" disabled={busy || url.trim() === '' || selection === undefined} onClick={add}>
          {t('siteAdd')}
        </Button>
      </div>
      {rows.length > 0 && (
        <ul className={css.cards}>
          {rows.map(site => (
            <li key={site.id} className={css.card}>
              <div className={css.head}>
                <span className={css.name}>{site.title}</span>
                {site.note === '' && <Tag tone="success">{t('siteReady')}</Tag>}
                {site.playbook && <Tag tone="neutral">{t('sitePlaybook')}</Tag>}
                <span className={css.actions}>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => {
                      run(async () => {
                        await face.openSite(site.id)
                        note(t('siteOpened', { name: site.title }))
                      })
                    }}
                  >
                    {t('siteOpen')}
                  </Button>
                  <Button variant="ghost" size="sm" disabled={busy} onClick={() => { run(() => face.removeSite(site.id)) }}>
                    {t('siteRemove')}
                  </Button>
                </span>
              </div>
              <code className={css.code}>{site.url}</code>
              <p className={css.text}>{t('siteTools', { id: site.id })}</p>
              <p className={css.text}>{t('siteProfileBound', { profile: bindingLabel(site.profile, t('siteProfileDedicated')) })}</p>
              <label className={css.profileChange}>
                <span className={css.serverLabel}>{t('siteProfileChange')}</span>
                <select
                  className={css.profileSelect}
                  aria-label={t('siteProfileForSite', { name: site.title })}
                  disabled={busy || profilesLoading}
                  value={bindingValue(site.profile)}
                  onChange={(event) => { changeSiteProfile(site, event.target.value) }}
                >
                  <option value="dedicated">{t('siteProfileDedicated')}</option>
                  {site.profile?.kind === 'chrome' && !listingHasProfile(listing, site.profile.directory) && (
                    <option value={bindingValue(site.profile)}>
                      {bindingLabel(site.profile, t('siteProfileDedicated'))}
                    </option>
                  )}
                  {(listing?.profiles ?? []).map(profile => (
                    <option key={profile.directory} value={profileOptionKey(profile.directory)}>
                      {profileOptionLabel(profile, t('siteProfileRunning'))}
                    </option>
                  ))}
                </select>
              </label>
              {site.note !== '' && <p className={css.note}>{site.note}</p>}
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

function ConnectorsPage({ t, busy, run, face, rows, connectTo, fail }: PageProps & {
  rows: readonly ConnectorRow[]
  /** Starts one sign-in and opens its link. */
  connectTo: (choice: ConnectorConnectChoice, name: string, onSuccess?: () => void) => void
  fail: (message: string) => void
}) {
  const oauthPanelId = useId()
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [oauthOpen, setOauthOpen] = useState(false)
  const [clientId, setClientId] = useState('')
  const [clientSecret, setClientSecret] = useState('')
  const add = () => {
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
    }, name.trim(), () => {
      setName('')
      setUrl('')
      setClientId('')
      setClientSecret('')
      setOauthOpen(false)
    })
  }
  return (
    <>
      <p className={css.intro}>{t('connectorsIntro')}</p>
      <ul className={css.cards}>
        {rows.map(connector => (
          <li key={connector.id} className={css.card}>
            <div className={css.head}>
              <span className={css.name}>{connector.title}</span>
              {connector.signedIn && <Tag tone="success">{t('connectorConnected')}</Tag>}
              {connector.added && !connector.signedIn && <Tag tone="warning">{t('connectorPending')}</Tag>}
              <span className={css.actions}>
                {connector.homepage !== '' && (
                  <Button variant="ghost" size="sm" onClick={() => { face.openLink(connector.homepage) }}>{t('website')}</Button>
                )}
                {!connector.signedIn && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => { connectTo({ id: connector.id, url: connector.url, title: connector.title }, connector.title) }}
                  >
                    {t(connector.added ? 'connectorSignIn' : 'connectorConnect')}
                  </Button>
                )}
                {connector.added && (
                  <Button variant="ghost" size="sm" disabled={busy} onClick={() => { run(() => face.disconnect(connector.id)) }}>
                    {t('connectorDisconnect')}
                  </Button>
                )}
              </span>
            </div>
            <p className={css.text}>{connector.description}</p>
          </li>
        ))}
      </ul>
      <h3 className={css.subheading}>{t('connectorAddTitle')}</h3>
      <div className={css.form}>
        <Input aria-label={t('name')} placeholder={t('name')} value={name} onChange={(event) => { setName(event.target.value) }} />
        <Input
          className={css.wide as string}
          aria-label={t('connectorUrl')}
          placeholder={t('connectorUrl')}
          value={url}
          onChange={(event) => { setUrl(event.target.value) }}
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
          onClick={() => { setOauthOpen(open => !open) }}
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
                onChange={(event) => { setClientId(event.target.value) }}
              />
              <Input
                className={css.wide as string}
                type="password"
                autoComplete="off"
                aria-label={t('connectorClientSecret')}
                placeholder={t('connectorClientSecret')}
                value={clientSecret}
                onChange={(event) => { setClientSecret(event.target.value) }}
              />
            </div>
          </div>
        )}
      </div>
    </>
  )
}

function ServerCard({ t, busy, run, face, server }: PageProps & { server: ServerRow }) {
  const [keys, setKeys] = useState<Record<string, string>>({})
  const [roots, setRoots] = useState(() => server.roots.join(', '))
  const missing = server.requires.filter(key => !key.set)
  const save = () => {
    const filled = Object.fromEntries(Object.entries(keys).filter(([, value]) => value !== ''))
    run(async () => {
      await face.setServer(server.id, {
        enabled: server.enabled,
        keys: filled,
        ...server.opensFolders ? { roots: folders(roots) } : {},
      })
      setKeys({})
    })
  }
  return (
    <li className={css.card}>
      <div className={css.head}>
        <Switch
          checked={server.enabled}
          disabled={busy}
          label={t('serverSwitch', { name: server.title })}
          onChange={(enabled) => { run(() => face.setServer(server.id, { enabled })) }}
        />
        <span className={css.name}>{server.title}</span>
        {server.custom && <Tag tone="neutral">{t('serverCustom')}</Tag>}
        <span className={css.actions}>
          {server.homepage !== '' && (
            <Button variant="ghost" size="sm" onClick={() => { face.openLink(server.homepage) }}>{t('website')}</Button>
          )}
          {server.custom && (
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => { run(() => face.removeCustom(server.id)) }}>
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
            <Input
              key={key.name}
              className={css.wide as string}
              type="password"
              autoComplete="off"
              aria-label={key.name}
              placeholder={`${key.name}: ${key.description}`}
              value={keys[key.name] ?? ''}
              onChange={(event) => { setKeys({ ...keys, [key.name]: event.target.value }) }}
            />
          ))}
          {server.opensFolders && (
            <Input
              className={css.wide as string}
              aria-label={t('serverFolders')}
              placeholder={t('serverFolders')}
              value={roots}
              onChange={(event) => { setRoots(event.target.value) }}
            />
          )}
          <Button variant="outline" size="sm" disabled={busy} onClick={save}>{t('serverSave')}</Button>
        </div>
      )}
    </li>
  )
}

function ServersPage({ t, busy, run, face, rows, fail }: PageProps & {
  rows: readonly ServerRow[]
  fail: (message: string) => void
}) {
  const [name, setName] = useState('')
  const [line, setLine] = useState('')
  const add = () => {
    const id = slug(name)
    if (id === undefined) {
      fail(t('badName'))
      return
    }
    run(async () => {
      await face.saveCustom(id, draftServer(name, line))
      setName('')
      setLine('')
    })
  }
  return (
    <>
      <p className={css.intro}>{t('serversIntro')}</p>
      <ul className={css.cards}>
        {rows.map(server => <ServerCard key={server.id} t={t} busy={busy} run={run} face={face} server={server} />)}
      </ul>
      <h3 className={css.subheading}>{t('serverAddTitle')}</h3>
      <div className={css.form}>
        <Input aria-label={t('name')} placeholder={t('name')} value={name} onChange={(event) => { setName(event.target.value) }} />
        <Input
          className={css.wide as string}
          aria-label={t('serverCommand')}
          placeholder={t('serverCommand')}
          value={line}
          onChange={(event) => { setLine(event.target.value) }}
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

  const run: Run = (change) => {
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
            retry: () => { run(change) },
          })
        },
      )
      .finally(() => {
        busyCountRef.current -= 1
        if (mountedRef.current && busyCountRef.current === 0) setBusy(false)
      })
  }

  const selectPage = (next: Page): void => {
    setPage(next)
    setVisited(prev => prev.has(next) ? prev : new Set([...prev, next]))
    setNotice('')
    setActionError(undefined)
  }

  const connectTo = (choice: ConnectorConnectChoice, name: string, onSuccess?: () => void) => {
    run(async () => {
      const link = await connect(choice)
      onSuccess?.()
      if (link === undefined) return
      openLink(link)
      setNotice(t('connectorOpened', { name }))
    })
  }
  const fail = (message: string): void => { setActionError({ message }) }
  const shared: PageProps = { t, busy, run, face: props }

  // Follow the Client search rule for skills, connectors and servers, as App Control does.
  const indexes = useMemo(() => {
    const build = <T extends { id: string; title: string; description: string }>(rows: readonly T[]): TextSearchIndex<T> =>
      new TextSearchIndex(rows, row => ({ fuzzy: [row.id, row.title], substring: [row.description] }))
    return {
      skills: build(snapshot?.skills ?? []),
      connectors: build(snapshot?.connectors ?? []),
      servers: build(snapshot?.servers ?? []),
    }
  }, [snapshot])
  const { skills, connectors, servers } = useMemo(() => ({
    skills: indexes.skills.search(deferredQuery),
    connectors: indexes.connectors.search(deferredQuery),
    servers: indexes.servers.search(deferredQuery),
  }), [deferredQuery, indexes])
  const shown = page === 'skills' ? skills.length : page === 'connectors' ? connectors.length : servers.length
  const tab = (value: Page, label: string) => ({ value, label, id: `${baseId}-tab-${value}`, panelId: `${baseId}-panel-${value}` })

  return (
    <div className={css.section}>
      <h2 className={css.heading}>{t('title')}</h2>
      <p className={css.intro}>{t('intro')}</p>
      <div className={css.tabsScroll}>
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
      </div>
      <Input
        type="search"
        aria-label={t('search')}
        placeholder={t('search')}
        value={query}
        onChange={(event) => { setQuery(event.target.value) }}
      />
      {readError !== '' && (
        <div role="alert" className={css.error}>
          <span>{readError}</span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setReadError('')
              void refreshSnapshot()
            }}
          >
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
          <Button variant="ghost" size="sm" onClick={() => { setActionError(undefined) }}>
            {t('dismiss')}
          </Button>
        </div>
      )}
      {notice !== '' && <p role="status" className={css.notice}>{notice}</p>}
      {snapshot === undefined && readError === '' && <ListSkeleton label={t('loading')} />}
      {snapshot !== undefined && page !== 'apps' && deferredQuery !== '' && shown === 0 && (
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
          <SkillsPage {...shared} rows={skills} />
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
          <ConnectorsPage {...shared} rows={connectors} connectTo={connectTo} fail={fail} />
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
          <ServersPage {...shared} rows={servers} fail={fail} />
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
            openSession={(sessionId) => { openSession(sessionId); close() }}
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
