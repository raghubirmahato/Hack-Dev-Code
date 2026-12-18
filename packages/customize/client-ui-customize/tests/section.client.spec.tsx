// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { CustomizeInstalledApp, CustomizeSnapshot } from '@hackdevcode/dsh-api-remotes/client'
import { createSnapshotStore } from '@hackdevcode/dsh-client-store'
import { bindSnapshotSelector } from '@hackdevcode/dsh-client-test-runtime'
import { createAppsController } from '../src/client/apps-store.ts'
import { CustomizeSection } from '../src/client/CustomizeSection.tsx'
import type { CustomizeSectionProps } from '../src/client/CustomizeSection.tsx'
import type { ChromeProfilesListing, ConnectorConnectChoice, SiteProfileBinding } from '../src/client/forms.ts'
import { en, type CustomizeLocaleKey } from '../src/client/locales.ts'

afterEach(cleanup)

const t = ((key: CustomizeLocaleKey, params: Record<string, string | number> = {}) =>
  en[key].replace(/\{(\w+)\}/gu, (_match, name: string) => String(params[name]))) as CustomizeSectionProps['t']

function deferred<T>() {
  return Promise.withResolvers<T>()
}

function at<T>(items: readonly T[], index: number): T {
  const item = items[index]
  if (item === undefined) throw new Error(`Expected element at index ${String(index)}`)
  return item
}

const SNAPSHOT: CustomizeSnapshot = {
  skills: [
    { id: 'review', title: 'Code review', description: 'Reviews a change.', license: 'MIT', state: 'no' },
    { id: 'docs', title: 'Doc writer', description: 'Writes docs.', license: 'Apache-2.0', state: 'directory' },
    { id: 'own', title: 'Own skill', description: 'Hand installed.', license: 'MIT', state: 'other' },
    { id: 'shipped', title: 'Shipped skill', description: 'Always there.', license: 'MIT', state: 'builtin' },
  ],
  sites: [
    {
      id: 'forum', title: 'Forum', url: 'https://forum.example.com/login', host: 'forum.example.com',
      enabled: true, note: '', playbook: true,
    },
  ],
  apps: [],
  connectors: [
    {
      id: 'tracker', title: 'Tracker', description: 'Issues.', homepage: 'https://tracker.example.com',
      url: 'https://tracker.example.com/mcp', custom: false, added: false, signedIn: false,
    },
    {
      id: 'wiki', title: 'Wiki', description: 'Pages.', homepage: '', url: 'https://wiki.example.com/mcp',
      custom: true, added: true, signedIn: false,
    },
    {
      id: 'mail', title: 'Mail', description: 'Mail.', homepage: '', url: 'https://mail.example.com/mcp',
      custom: false, added: true, signedIn: true,
    },
  ],
  servers: [
    {
      id: 'files', title: 'Files', description: 'Reads folders.', homepage: 'https://files.example.com', custom: false, enabled: false,
      note: 'Needs a folder.', requires: [], opensFolders: true, roots: ['C:/work'], command: 'npx -y files-server', url: '',
    },
    {
      id: 'search', title: 'Search', description: 'Web search.', homepage: '', custom: false, enabled: true, note: '',
      requires: [
        { name: 'SEARCH_KEY', description: 'search key', set: false },
        { name: 'SEARCH_REGION', description: 'region', set: false },
        { name: 'SEARCH_OLD', description: 'already stored', set: true },
      ],
      opensFolders: false, roots: [], command: 'npx -y search-server', url: '',
    },
    {
      id: 'mine', title: 'Mine', description: '', homepage: '', custom: true, enabled: true, note: '', requires: [],
      opensFolders: false, roots: [], command: '', url: 'https://mine.example.com/mcp',
    },
  ],
}

const CALC_INSTALLED: CustomizeInstalledApp = {
  key: 'calc', name: 'Calculator', kind: 'store', version: '11.0', publisher: 'Microsoft',
  executable: 'C:/Calc.exe', description: '', connected: '',
}

const EMPTY_CHROME_PROFILES: ChromeProfilesListing = {
  browser: 'none',
  userDataDir: '',
  profiles: [],
  note: 'Google Chrome was not found on this machine.',
}

const CHROME_PROFILES: ChromeProfilesListing = {
  browser: 'chrome',
  userDataDir: 'C:/Users/me/AppData/Local/Google/Chrome/User Data',
  profiles: [
    { directory: 'Default', name: 'Work', email: 'work@example.com', initials: 'W', color: 'blue', running: true },
    { directory: 'Profile 1', name: 'Personal', email: '', initials: 'P1', color: 'green', running: false },
  ],
  note: '',
}

const SEARCH_SNAPSHOT: CustomizeSnapshot = {
  ...SNAPSHOT,
  skills: [
    ...SNAPSHOT.skills,
    { id: 'compact', title: 'Compact conversations', description: 'Keeps replies short.', license: 'MIT', state: 'no' },
    { id: 'cv', title: 'R\u00e9sum\u00e9 helper', description: 'Helps with resumes.', license: 'MIT', state: 'no' },
    { id: 'github-token-guide', title: 'GitHub token guide', description: 'Explains tokens.', license: 'MIT', state: 'no' },
  ],
  connectors: [
    ...SNAPSHOT.connectors,
    {
      id: 'github-personal', title: 'GitHub personal token', description: 'Manages access.', homepage: '',
      url: 'https://github.example.com/mcp', custom: false, added: true, signedIn: true,
    },
    {
      id: 'notes', title: 'Caf\u00e9 notes', description: 'Keeps notes.', homepage: '',
      url: 'https://notes.example.com/mcp', custom: true, added: true, signedIn: true,
    },
  ],
  servers: [
    ...SNAPSHOT.servers,
    {
      id: 'github-access', title: 'GitHub access token', description: 'Stores an access token.', homepage: '', custom: false,
      enabled: true, note: '', requires: [], opensFolders: false, roots: [], command: 'npx github', url: '',
    },
    {
      id: 'reader', title: 'Caf\u00e9 reader', description: 'Reads \uff37\uff49\uff4b\uff49 pages.', homepage: '', custom: false,
      enabled: true, note: '', requires: [], opensFolders: false, roots: [], command: 'npx cafe', url: '',
    },
  ],
}

interface MountOverrides {
  read?: ReturnType<typeof vi.fn<() => Promise<CustomizeSnapshot>>>
  connect?: ReturnType<typeof vi.fn<(choice: ConnectorConnectChoice) => Promise<string | undefined>>>
  installedApps?: ReturnType<typeof vi.fn<(refresh: boolean) => Promise<CustomizeInstalledApp[]>>>
  chromeProfiles?: ReturnType<typeof vi.fn<(refresh: boolean) => Promise<ChromeProfilesListing>>>
}

function mount(over: MountOverrides = {}) {
  const revision = createSnapshotStore(0)
  const read = over.read ?? vi.fn(async () => SNAPSHOT)
  const connect = over.connect ?? vi.fn(async (): Promise<string | undefined> => undefined)
  const installedApps = over.installedApps ?? vi.fn(async (): Promise<CustomizeInstalledApp[]> => [])
  const chromeProfiles = over.chromeProfiles ?? vi.fn(async (): Promise<ChromeProfilesListing> => EMPTY_CHROME_PROFILES)
  const apps = createAppsController(installedApps)
  const face = {
    t,
    read,
    setServer: vi.fn(async () => {}),
    saveCustom: vi.fn(async () => {}),
    removeCustom: vi.fn(async () => {}),
    connect,
    disconnect: vi.fn(async () => {}),
    addSite: vi.fn(async () => 'shop'),
    openSite: vi.fn(async (_id: string) => {}),
    chromeProfiles,
    setSiteProfile: vi.fn(async (_id: string, _profile: SiteProfileBinding) => {}),
    removeSite: vi.fn(async (_id: string) => {}),
    installedApps,
    connectApp: vi.fn(async () => 'calculator'),
    refreshApp: vi.fn(async () => {}),
    improveApp: vi.fn(async () => 'session-builder'),
    openSession: vi.fn((_sessionId: string) => {}),
    close: vi.fn(),
    setApp: vi.fn(async () => {}),
    removeApp: vi.fn(async () => {}),
    loadInstalledApps: apps.loadInstalled,
    runAppAction: apps.runAction,
    dismissAppOutcome: apps.dismissOutcome,
    retryAppOutcome: apps.retryOutcome,
    installSkill: vi.fn(async () => {}),
    removeSkill: vi.fn(async () => {}),
    openLink: vi.fn(),
    useRevision: bindSnapshotSelector(revision),
    useAppsState: bindSnapshotSelector(apps.state),
  }
  const view = render(<CustomizeSection {...face as CustomizeSectionProps} />)
  return {
    face,
    revision,
    apps,
    unmount: view.unmount,
    rerenderFreshProps: () => {
      // Simulate SettingsPanel/renderSlot creating a new props object on every parent render.
      view.rerender(<CustomizeSection {...{ ...face } as CustomizeSectionProps} />)
    },
  }
}

const type = (label: string, value: string) => { fireEvent.change(screen.getByLabelText(label), { target: { value } }) }
const press = (name: string, index = 0) => { fireEvent.click(at(screen.getAllByRole('button', { name }), index)) }
const open = async (tab: string) => {
  await screen.findByText('Code review')
  fireEvent.click(screen.getByRole('tab', { name: tab }))
}
const settled = (calls: number, read: { mock: { calls: unknown[] } }) => waitFor(() => { expect(read.mock.calls).toHaveLength(calls) })

describe('CustomizeSection', () => {
  it('opens an app builder session and closes Settings', async () => {
    const app = {
      id: 'calculator', title: 'Calculator', key: 'calc', enabled: true, note: '', kind: 'store', version: '11.0', publisher: '',
      executable: 'C:/Calc.exe', clis: [], commands: 0, automation: [], fileTypes: 0, controls: 0, checks: [], playbook: false,
      server: 'C:/home/app-control/calculator/server.mjs', probedAt: '', build: { state: 'building', kind: 'build', sessionId: 's-calc', note: '' },
    }
    const { face } = mount({ read: vi.fn(async () => ({ ...SNAPSHOT, apps: [app] })) })
    await open('App Control')
    fireEvent.click(await screen.findByRole('button', { name: en.appOpenSession }))
    expect(face.openSession).toHaveBeenCalledWith('s-calc')
    expect(face.close).toHaveBeenCalledOnce()
  })
  it('narrows the open page with the search box and says when nothing matches', async () => {
    mount()
    await screen.findByText('Code review')
    fireEvent.change(screen.getByLabelText(en.search), { target: { value: 'doc' } })
    expect(screen.queryByText('Code review')).toBeNull()
    expect(screen.getByText('Doc writer')).toBeTruthy()
    fireEvent.change(screen.getByLabelText(en.search), { target: { value: 'zzz' } })
    expect(screen.getByText('Nothing here matches "zzz".')).toBeTruthy()
    // The same box narrows the next page too.
    fireEvent.change(screen.getByLabelText(en.search), { target: { value: 'WIKI' } })
    fireEvent.click(screen.getByRole('tab', { name: en.tabConnectors }))
    expect(await screen.findByText('Wiki')).toBeTruthy()
    expect(screen.queryByText('Tracker')).toBeNull()
  })

  it('does not re-fetch installedApps on parent re-renders or tab switches, and connects with one click', async () => {
    const installedApps = vi.fn(async () => [CALC_INSTALLED])
    const { face, rerenderFreshProps } = mount({ installedApps })
    await open('App Control')
    expect(await screen.findByText('Calculator')).toBeTruthy()
    expect(installedApps).toHaveBeenCalledTimes(1)
    expect(installedApps).toHaveBeenCalledWith(false)

    // Parent re-renders with a brand-new props object must NEVER re-trigger installedApps().
    rerenderFreshProps()
    rerenderFreshProps()
    expect(installedApps).toHaveBeenCalledTimes(1)

    // Explicit refresh calls installedApps(true) once; subsequent parent re-renders must NOT re-trigger it!
    fireEvent.click(screen.getByRole('button', { name: en.appListRefresh }))
    await waitFor(() => { expect(installedApps).toHaveBeenCalledTimes(2) })
    expect(installedApps).toHaveBeenLastCalledWith(true)
    rerenderFreshProps()
    rerenderFreshProps()
    expect(installedApps).toHaveBeenCalledTimes(2)

    // Switching tabs keeps App Control mounted and avoids re-fetching installed apps.
    fireEvent.click(screen.getByRole('tab', { name: en.tabSkills }))
    fireEvent.click(screen.getByRole('tab', { name: en.tabApps }))
    expect(installedApps).toHaveBeenCalledTimes(2)

    // Search with no match on App Control shows noMatch once.
    fireEvent.change(screen.getByLabelText(en.search), { target: { value: 'zzz' } })
    expect(screen.getByText('Nothing here matches "zzz".')).toBeTruthy()
    fireEvent.change(screen.getByLabelText(en.search), { target: { value: '' } })

    // Connect Calculator with one click inside CustomizeSection.
    fireEvent.click(screen.getByRole('button', { name: en.appConnect }))
    await waitFor(() => { expect(face.connectApp).toHaveBeenCalledWith({ key: 'calc', map: false }) })
    await settled(2, face.read)
  })

  it('ignores out-of-order read() responses and late settlements after unmount', async () => {
    const firstRead = deferred<CustomizeSnapshot>()
    const secondRead = deferred<CustomizeSnapshot>()
    const thirdRead = deferred<CustomizeSnapshot>()
    const fourthRead = deferred<CustomizeSnapshot>()
    const read = vi.fn()
      .mockReturnValueOnce(firstRead.promise)
      .mockReturnValueOnce(secondRead.promise)
      .mockReturnValueOnce(thirdRead.promise)
      .mockReturnValueOnce(fourthRead.promise)

    const { revision, unmount } = mount({ read })
    revision.set(1)
    await waitFor(() => { expect(read).toHaveBeenCalledTimes(2) })

    // Second (newer) read finishes with updated title; stale first read resolving later must not overwrite it.
    await act(async () => {
      secondRead.resolve({
        ...SNAPSHOT,
        skills: [{ id: 'fresh', title: 'Fresh skill', description: 'New.', license: 'MIT', state: 'no' }],
      })
    })
    expect(await screen.findByText('Fresh skill')).toBeTruthy()

    await act(async () => { firstRead.resolve(SNAPSHOT) })
    expect(screen.getByText('Fresh skill')).toBeTruthy()
    expect(screen.queryByText('Code review')).toBeNull()

    // Stale read rejection after a newer read must not set readError.
    revision.set(2)
    await waitFor(() => { expect(read).toHaveBeenCalledTimes(3) })
    revision.set(3)
    await waitFor(() => { expect(read).toHaveBeenCalledTimes(4) })
    await act(async () => { fourthRead.resolve(SNAPSHOT) })
    await act(async () => { thirdRead.reject(new Error('stale read failed')) })
    expect(screen.queryByRole('alert')).toBeNull()

    // Unmounting mid-read and mid-mutation causes no errors.
    const lateRead = deferred<CustomizeSnapshot>()
    read.mockReturnValueOnce(lateRead.promise)
    revision.set(4)
    await waitFor(() => { expect(read).toHaveBeenCalledTimes(5) })
    unmount()
    await act(async () => { lateRead.reject(new Error('after unmount')) })
  })

  it('requires an explicit profile choice before opening a website sign-in with Enter', async () => {
    const { face } = mount()
    await open('Connectors')
    const dedicated = await screen.findByRole('radio', { name: /Dedicated isolated profile/u })
    expect((dedicated as HTMLInputElement).checked).toBe(false)
    const box = screen.getByLabelText(en.siteUrl)
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(face.addSite).not.toHaveBeenCalled()
    type(en.siteUrl, 'shop.example.com')
    const add = screen.getByRole('button', { name: en.siteAdd }) as HTMLButtonElement
    expect(add.disabled).toBe(true)
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(face.addSite).not.toHaveBeenCalled()
    expect((await screen.findByRole('alert')).textContent).toContain(en.siteProfileRequired)
    fireEvent.keyDown(box, { key: 'a' })
    expect(face.addSite).not.toHaveBeenCalled()
    fireEvent.click(dedicated)
    expect(add.disabled).toBe(false)
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => {
      expect(face.addSite).toHaveBeenCalledWith({ url: 'shop.example.com', profile: { kind: 'dedicated' } })
    })
  })

  it('says why a kept website session cannot be used', async () => {
    const noted = {
      id: 'shop', title: 'Shop', url: 'https://shop.example.com/', host: 'shop.example.com',
      enabled: true, note: 'needs Chrome, Edge or Chromium installed', playbook: false,
    }
    mount({ read: vi.fn(async () => ({ ...SNAPSHOT, sites: [noted] })) })
    await open('Connectors')
    await screen.findByRole('radio', { name: /Dedicated isolated profile/u })
    expect(screen.getByText('needs Chrome, Edge or Chromium installed')).toBeTruthy()
  })

  it('marks a built-in skill and offers nothing to install or remove for it', async () => {
    mount()
    const name = await screen.findByText('Shipped skill')
    const card = name.closest('li') as HTMLElement
    expect(card.textContent).toContain(en.skillBuiltin)
    expect(card.querySelector('button')).toBeNull()
  })

  it('signs in to a website from a pasted link, and reopens or removes a kept session', async () => {
    const { face } = mount()
    fireEvent.click(await screen.findByRole('tab', { name: en.tabConnectors }))
    expect(await screen.findByText(en.sitesTitle)).toBeTruthy()
    await screen.findByRole('radio', { name: /Dedicated isolated profile/u })
    const forum = screen.getByText('Forum').closest('li') as HTMLElement
    expect(forum.textContent).toContain(en.siteReady)
    expect(forum.textContent).toContain(en.sitePlaybook)
    expect(forum.textContent).toContain('Tools: mcp-forum · Skill: site-forum')
    const add = screen.getByRole('button', { name: en.siteAdd }) as HTMLButtonElement
    expect(add.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText(en.siteUrl), { target: { value: ' shop.example.com ' } })
    expect(add.disabled).toBe(true)
    fireEvent.click(screen.getByRole('radio', { name: /Dedicated isolated profile/u }))
    expect(add.disabled).toBe(false)
    fireEvent.click(add)
    await waitFor(() => {
      expect(face.addSite).toHaveBeenCalledWith({ url: 'shop.example.com', profile: { kind: 'dedicated' } })
    })
    expect((await screen.findByRole('status')).textContent).toContain('Sign in to shop.example.com in the browser window that opened')
    fireEvent.click(screen.getByRole('button', { name: en.siteOpen }))
    await waitFor(() => { expect(face.openSite).toHaveBeenCalledWith('forum') })
    fireEvent.click(within(forum).getByRole('button', { name: en.siteRemove }))
    await waitFor(() => { expect(face.removeSite).toHaveBeenCalledWith('forum') })
  })

  it('shows Chrome profile cards, requires a selection, refreshes profiles and binds the chosen Chrome profile', async () => {
    const chromeProfiles = vi.fn<(refresh: boolean) => Promise<ChromeProfilesListing>>(async () => CHROME_PROFILES)
    const { face } = mount({ chromeProfiles })
    await open('Connectors')
    expect(await screen.findByText(en.siteProfileSourceChrome)).toBeTruthy()
    expect(chromeProfiles).toHaveBeenNthCalledWith(1, false)
    const group = screen.getByRole('radiogroup', { name: en.siteProfileChoose })
    expect(within(group).getAllByRole('radio')).toHaveLength(3)
    for (const radio of within(group).getAllByRole('radio')) expect((radio as HTMLInputElement).checked).toBe(false)
    const work = screen.getByRole('radio', { name: /Work/u })
    const workCard = work.closest('label') as HTMLElement
    expect(workCard.textContent).toContain('W')
    expect(workCard.textContent).toContain('work@example.com')
    expect(workCard.textContent).toContain(en.siteProfileRunning)
    const personal = screen.getByRole('radio', { name: /Personal/u })
    expect((personal.closest('label') as HTMLElement).textContent).toContain(en.siteProfileNoEmail)

    const add = screen.getByRole('button', { name: en.siteAdd }) as HTMLButtonElement
    type(en.siteUrl, 'shop.example.com')
    expect(add.disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: en.siteProfileRefresh }))
    await waitFor(() => { expect(chromeProfiles).toHaveBeenLastCalledWith(true) })
    await screen.findByRole('radio', { name: /Work/u })
    expect(add.disabled).toBe(true)
    fireEvent.click(screen.getByRole('radio', { name: /Work/u }))
    expect(screen.getByText(en.siteProfileRunningHint)).toBeTruthy()
    expect(add.disabled).toBe(false)
    fireEvent.click(add)
    await waitFor(() => {
      expect(face.addSite).toHaveBeenCalledWith({
        url: 'shop.example.com',
        profile: { kind: 'chrome', directory: 'Default', name: 'Work', email: 'work@example.com' },
      })
    })
  })

  it('shows profile loading and error states in place, keeps the dedicated choice available, and retries', async () => {
    const pending = deferred<ChromeProfilesListing>()
    const chromeProfiles = vi.fn<(refresh: boolean) => Promise<ChromeProfilesListing>>()
      .mockImplementationOnce(() => pending.promise)
      .mockResolvedValueOnce(CHROME_PROFILES)
    mount({ chromeProfiles })
    await open('Connectors')
    expect(await screen.findByText(en.siteProfileLoading)).toBeTruthy()
    expect(screen.queryByRole('radiogroup')).toBeNull()
    await act(async () => { pending.reject(new Error('Local State could not be read')) })
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Local State could not be read')
    expect(screen.getByRole('radio', { name: /Dedicated isolated profile/u })).toBeTruthy()
    expect(screen.queryByRole('radio', { name: /Work/u })).toBeNull()
    fireEvent.click(within(alert).getByRole('button', { name: en.retry }))
    expect(await screen.findByRole('radio', { name: /Work/u })).toBeTruthy()
    expect(chromeProfiles).toHaveBeenLastCalledWith(true)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows an empty Chrome profile list with the host note and still offers the dedicated profile', async () => {
    const chromeProfiles = vi.fn<(refresh: boolean) => Promise<ChromeProfilesListing>>(async () => EMPTY_CHROME_PROFILES)
    mount({ chromeProfiles })
    await open('Connectors')
    expect(await screen.findByText(EMPTY_CHROME_PROFILES.note)).toBeTruthy()
    expect(screen.getByText(en.siteProfileEmpty)).toBeTruthy()
    expect(screen.getByRole('radio', { name: /Dedicated isolated profile/u })).toBeTruthy()
    expect(screen.queryByRole('radio', { name: /Work/u })).toBeNull()
  })

  it('shows each site profile binding, changes it, and keeps the error visible when a change fails', async () => {
    const boundSite = {
      id: 'forum', title: 'Forum', url: 'https://forum.example.com/login', host: 'forum.example.com',
      enabled: true, note: '', playbook: true,
      profile: { kind: 'chrome' as const, directory: 'Default', name: 'Work', email: 'work@example.com' },
    }
    const dedicatedSite = {
      id: 'shop', title: 'Shop', url: 'https://shop.example.com/', host: 'shop.example.com',
      enabled: true, note: '', playbook: false, profile: { kind: 'dedicated' as const },
    }
    let snapshot: CustomizeSnapshot = { ...SNAPSHOT, sites: [boundSite, dedicatedSite] }
    const read = vi.fn(async () => snapshot)
    const { face } = mount({ read, chromeProfiles: vi.fn(async () => CHROME_PROFILES) })
    await open('Connectors')
    await screen.findByRole('radio', { name: /Work/u })
    const forum = screen.getByText('Forum').closest('li') as HTMLElement
    const shop = screen.getByText('Shop').closest('li') as HTMLElement
    expect(forum.textContent).toContain('Profile: Work (work@example.com)')
    expect(shop.textContent).toContain(`Profile: ${en.siteProfileDedicated}`)
    const select = within(forum).getByRole('combobox', { name: en.siteProfileForSite.replace('{name}', 'Forum') }) as HTMLSelectElement
    expect(select.value).toBe('chrome:Default')
    expect(within(select).getAllByRole<HTMLOptionElement>('option').map(option => option.value)).toEqual([
      'dedicated', 'chrome:Default', 'chrome:Profile 1',
    ])

    face.setSiteProfile.mockImplementationOnce(async (id, profile) => {
      snapshot = {
        ...snapshot,
        sites: snapshot.sites.map(site => site.id === id ? { ...site, profile } : site),
      }
    })
    fireEvent.change(select, { target: { value: 'chrome:Profile 1' } })
    await waitFor(() => {
      expect(face.setSiteProfile).toHaveBeenCalledWith('forum', { kind: 'chrome', directory: 'Profile 1', name: 'Personal' })
    })
    await waitFor(() => { expect(forum.textContent).toContain('Profile: Personal') })
    expect(select.value).toBe('chrome:Profile 1')

    face.setSiteProfile.mockRejectedValueOnce(new Error('The profile could not be changed.'))
    fireEvent.change(select, { target: { value: 'dedicated' } })
    expect((await screen.findByRole('alert')).textContent).toContain('The profile could not be changed.')
    expect(select.value).toBe('chrome:Profile 1')
  })

  it('clears a selected Chrome profile when a refresh no longer lists it', async () => {
    const chromeProfiles = vi.fn<(refresh: boolean) => Promise<ChromeProfilesListing>>()
      .mockResolvedValueOnce(CHROME_PROFILES)
      .mockResolvedValueOnce({
        ...CHROME_PROFILES,
        profiles: [CHROME_PROFILES.profiles[1]!],
      })
    mount({ chromeProfiles })
    await open('Connectors')
    const work = await screen.findByRole('radio', { name: /Work/u })
    fireEvent.click(work)
    type(en.siteUrl, 'shop.example.com')
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en.siteAdd }).disabled).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: en.siteProfileRefresh }))
    expect((await screen.findByRole('alert')).textContent).toContain(en.siteProfileRemoved)
    expect(screen.queryByRole('radio', { name: /Work/u })).toBeNull()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en.siteAdd }).disabled).toBe(true)
  })

  it('shows a loading skeleton, then the skills with what each one allows', async () => {
    const { face } = mount()
    expect(screen.getByRole('status', { name: en.loading })).toBeTruthy()
    await screen.findByText('Code review')
    expect(screen.queryByRole('status', { name: en.loading })).toBeNull()
    expect(screen.getByText('Installed')).toBeTruthy()
    expect(screen.getByText('Installed separately')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'Install' })).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: 'Remove' })).toHaveLength(1)

    press('Install')
    await settled(2, face.read)
    expect(face.installSkill).toHaveBeenCalledWith('review')
    press('Remove')
    await settled(3, face.read)
    expect(face.removeSkill).toHaveBeenCalledWith('docs')
  })

  it('reads again when the Host announces a change', async () => {
    const { face, revision } = mount()
    await settled(1, face.read)
    revision.set(1)
    await settled(2, face.read)
  })

  it('shows a failed read with Try again, and distinguishes mutation Retry/Dismiss and tab clearing', async () => {
    const read = vi.fn(async () => SNAPSHOT).mockRejectedValueOnce(new Error('The Host is not reachable.'))
    const { face } = mount({ read })
    expect((await screen.findByRole('alert')).textContent).toContain('The Host is not reachable.')
    expect(screen.queryByRole('status', { name: en.loading })).toBeNull()
    press('Try again')
    await screen.findByText('Code review')
    expect(screen.queryByRole('alert')).toBeNull()

    // Failed mutation shows Retry (re-running the mutation) and Dismiss.
    face.installSkill.mockRejectedValueOnce(new Error('The skill could not be installed.'))
    press('Install')
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('The skill could not be installed.')
    fireEvent.click(within(alert).getByRole('button', { name: en.retry }))
    await settled(3, read)
    expect(face.installSkill).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).toBeNull()

    // Dismiss clears a failed mutation alert, and empty/non-Error rejections use errorFallback.
    face.installSkill.mockRejectedValueOnce(new Error(''))
    press('Install')
    const fallbackAlert = await screen.findByRole('alert')
    expect(fallbackAlert.textContent).toContain(en.errorFallback)
    fireEvent.click(within(fallbackAlert).getByRole('button', { name: en.dismiss }))
    expect(screen.queryByRole('alert')).toBeNull()

    // Late mutation rejection after unmount is safely ignored.
    const hanging = deferred<undefined>()
    face.installSkill.mockReturnValueOnce(hanging.promise.then(() => {}))
    press('Install')
    await waitFor(() => { expect(face.installSkill).toHaveBeenCalledTimes(4) })
  })

  it('ignores late mutation failure after unmount', async () => {
    const hanging = deferred<undefined>()
    const { face, unmount } = mount()
    await screen.findByText('Code review')
    face.installSkill.mockReturnValueOnce(hanging.promise.then(() => {}))
    press('Install')
    unmount()
    await act(async () => { hanging.reject(new Error('late error')) })
  })

  it('connects, signs in to and disconnects connectors, and clears notices on tab switch', async () => {
    const connect = vi.fn(async (): Promise<string | undefined> => undefined)
      .mockResolvedValueOnce('https://tracker.example.com/authorize')
    const { face } = mount({ connect })
    await open('Connectors')
    expect(screen.getByText('Connected')).toBeTruthy()
    expect(screen.getByText('Sign-in needed')).toBeTruthy()

    press('Website')
    expect(face.openLink).toHaveBeenCalledWith('https://tracker.example.com')

    press('Connect')
    expect((await screen.findByRole('status')).textContent).toBe('Finish signing in to Tracker in the browser window that opened.')
    expect(connect).toHaveBeenCalledWith({ id: 'tracker', url: 'https://tracker.example.com/mcp', title: 'Tracker' })
    expect(face.openLink).toHaveBeenCalledWith('https://tracker.example.com/authorize')

    // Switching tabs clears transient notices.
    fireEvent.click(screen.getByRole('tab', { name: en.tabSkills }))
    expect(screen.queryByRole('status')).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: en.tabConnectors }))

    // A connector that needs no browser step opens nothing and leaves no notice.
    press('Sign in')
    await settled(3, face.read)
    expect(connect).toHaveBeenLastCalledWith({ id: 'wiki', url: 'https://wiki.example.com/mcp', title: 'Wiki' })
    expect(screen.queryByRole('status')).toBeNull()
    expect(face.openLink).toHaveBeenCalledTimes(2)

    expect(screen.getAllByRole('button', { name: 'Disconnect' })).toHaveLength(2)
    press('Disconnect', 1)
    await settled(4, face.read)
    expect(face.disconnect).toHaveBeenCalledWith('mail')
  })

  it('passes the snapshot address and name when signing in again to an added custom connector', async () => {
    const connect = vi.fn(async (): Promise<string | undefined> => 'https://wiki.example.com/authorize')
    const { face } = mount({ connect })
    await open('Connectors')
    const wiki = screen.getByText('Wiki').closest('li') as HTMLElement
    fireEvent.click(within(wiki).getByRole('button', { name: en.connectorSignIn }))
    await waitFor(() => {
      expect(connect).toHaveBeenCalledWith({ id: 'wiki', url: 'https://wiki.example.com/mcp', title: 'Wiki' })
    })
    expect(face.openLink).toHaveBeenCalledWith('https://wiki.example.com/authorize')
  })

  it('searches skills, connectors and servers with fuzzy names, multi-term queries and folding', async () => {
    mount({ read: vi.fn(async () => SEARCH_SNAPSHOT) })
    await screen.findByText('Code review')
    const query = (value: string): void => {
      fireEvent.change(screen.getByLabelText(en.search), { target: { value } })
    }

    // Fuzzy name match from a word start.
    query('cpt')
    expect(screen.getByText('Compact conversations')).toBeTruthy()
    expect(screen.queryByText('Code review')).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: en.tabConnectors }))
    query('ghpt')
    expect(screen.getByText('GitHub personal token')).toBeTruthy()
    expect(screen.queryByText('Tracker')).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: en.tabServers }))
    query('gthb')
    expect(screen.getByText('GitHub access token')).toBeTruthy()
    expect(screen.queryByText('Files')).toBeNull()

    // Every space-separated term must match.
    query('github token')
    fireEvent.click(screen.getByRole('tab', { name: en.tabSkills }))
    expect(screen.getByText('GitHub token guide')).toBeTruthy()
    expect(screen.queryByText('Code review')).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: en.tabConnectors }))
    expect(screen.getByText('GitHub personal token')).toBeTruthy()
    expect(screen.queryByText('Tracker')).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: en.tabServers }))
    expect(screen.getByText('GitHub access token')).toBeTruthy()
    expect(screen.queryByText('Files')).toBeNull()

    // Diacritics and full-width text fold on both sides.
    fireEvent.click(screen.getByRole('tab', { name: en.tabSkills }))
    query('resume')
    expect(screen.getByText('R\u00e9sum\u00e9 helper')).toBeTruthy()
    expect(screen.queryByText('Code review')).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: en.tabConnectors }))
    query('\uff43\uff41\uff46\uff45')
    expect(screen.getByText('Caf\u00e9 notes')).toBeTruthy()
    expect(screen.queryByText('Tracker')).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: en.tabServers }))
    query('wiki')
    expect(screen.getByText('Caf\u00e9 reader')).toBeTruthy()
    expect(screen.queryByText('Files')).toBeNull()
  })

  it('ranks name prefixes before name substrings and descriptions, and keeps all rows for an empty query', async () => {
    const ranked: CustomizeSnapshot = {
      ...SNAPSHOT,
      skills: [
        { id: 'desc', title: 'Handbook', description: 'Explains compact writing.', license: 'MIT', state: 'no' },
        { id: 'substring', title: 'Recompact guide', description: '', license: 'MIT', state: 'no' },
        { id: 'prefix', title: 'Compact guide', description: '', license: 'MIT', state: 'no' },
      ],
    }
    mount({ read: vi.fn(async () => ranked) })
    await screen.findByText('Compact guide')
    expect(screen.getAllByRole('listitem').map(item => item.textContent)).toHaveLength(3)

    type(en.search, 'compact')
    const rows = screen.getAllByRole('listitem')
    expect(within(rows[0] as HTMLElement).getByText('Compact guide')).toBeTruthy()
    expect(within(rows[1] as HTMLElement).getByText('Recompact guide')).toBeTruthy()
    expect(within(rows[2] as HTMLElement).getByText('Handbook')).toBeTruthy()

    type(en.search, '   ')
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
  })

  it('adds a connector by address and refuses a name that makes no id', async () => {
    const { face } = mount()
    await open('Connectors')
    const add = screen.getByRole('button', { name: 'Add connector' }) as HTMLButtonElement
    expect(add.disabled).toBe(true)

    type('Name', '9 lives')
    type('MCP address, such as https://example.com/mcp', 'https://lives.example.com/mcp')
    press('Add connector')
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Start the name with a letter')
    expect(within(alert).queryByRole('button', { name: en.retry })).toBeNull()
    expect(face.connect).not.toHaveBeenCalled()

    type('Name', ' Team Board ')
    type('MCP address, such as https://example.com/mcp', ' https://board.example.com/mcp ')
    press('Add connector')
    await settled(2, face.read)
    expect(face.connect).toHaveBeenCalledWith({ id: 'team-board', url: 'https://board.example.com/mcp', title: 'Team Board' })
    const sent = at(face.connect.mock.calls, 0)[0]
    expect(Object.hasOwn(sent, 'clientId')).toBe(false)
    expect(Object.hasOwn(sent, 'clientSecret')).toBe(false)
    expect(screen.getByLabelText<HTMLInputElement>('Name').value).toBe('')
  })

  it('keeps the typed website link when adding it fails, and clears it only after success', async () => {
    const { face } = mount()
    face.addSite.mockRejectedValueOnce(new Error('The address was refused.'))
    await open('Connectors')
    fireEvent.click(await screen.findByRole('radio', { name: /Dedicated isolated profile/u }))
    type(en.siteUrl, 'shop.example.com')
    press(en.siteAdd)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('The address was refused.')
    expect(screen.getByLabelText<HTMLInputElement>(en.siteUrl).value).toBe('shop.example.com')
    await waitFor(() => { expect(screen.getByRole<HTMLButtonElement>('button', { name: en.siteAdd }).disabled).toBe(false) })
    press(en.siteAdd)
    await waitFor(() => { expect(screen.getByLabelText<HTMLInputElement>(en.siteUrl).value).toBe('') })
  })

  it('keeps typed connector fields, including the secret, when adding fails, and clears them after success', async () => {
    const connect = vi.fn(async (): Promise<string | undefined> => 'https://oauth.example.com/authorize')
    connect.mockRejectedValueOnce(new Error('The connector was refused.'))
    const { face } = mount({ connect })
    await open('Connectors')
    fireEvent.click(screen.getByRole('button', { name: en.connectorOauthToggle }))
    type(en.name, 'Corp MCP')
    type(en.connectorUrl, 'https://corp.example.com/mcp')
    type(en.connectorClientId, 'corp-client-id')
    type(en.connectorClientSecret, 'super-secret-value')
    press(en.connectorAdd)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('The connector was refused.')
    expect(screen.getByLabelText<HTMLInputElement>(en.name).value).toBe('Corp MCP')
    expect(screen.getByLabelText<HTMLInputElement>(en.connectorUrl).value).toBe('https://corp.example.com/mcp')
    expect(screen.getByLabelText<HTMLInputElement>(en.connectorClientId).value).toBe('corp-client-id')
    expect(screen.getByLabelText<HTMLInputElement>(en.connectorClientSecret).value).toBe('super-secret-value')
    await waitFor(() => {
      expect(screen.getByRole<HTMLButtonElement>('button', { name: en.connectorAdd }).disabled).toBe(false)
    })
    press(en.connectorAdd)
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLInputElement>(en.name).value).toBe('')
      expect(screen.getByLabelText<HTMLInputElement>(en.connectorUrl).value).toBe('')
    })
    fireEvent.click(screen.getByRole('button', { name: en.connectorOauthToggle }))
    expect(screen.getByLabelText<HTMLInputElement>(en.connectorClientId).value).toBe('')
    expect(screen.getByLabelText<HTMLInputElement>(en.connectorClientSecret).value).toBe('')
    expect(face.openLink).toHaveBeenCalledWith('https://oauth.example.com/authorize')
  })

  it('supports an optional collapsed OAuth client section and omits blank credentials', async () => {
    const connect = vi.fn(async (_choice: ConnectorConnectChoice): Promise<string | undefined> => 'https://oauth.example.com/authorize')
    const { face } = mount({ connect })
    await open('Connectors')

    // Collapsed by default: toggle is closed and the OAuth fields are not rendered.
    const toggle = screen.getByRole('button', { name: en.connectorOauthToggle })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByLabelText(en.connectorClientId)).toBeNull()
    expect(screen.queryByLabelText(en.connectorClientSecret)).toBeNull()

    // Expanding reveals Client ID and a password-masked Client secret with autocomplete disabled.
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    const idInput = screen.getByLabelText<HTMLInputElement>(en.connectorClientId)
    const secretInput = screen.getByLabelText<HTMLInputElement>(en.connectorClientSecret)
    expect(idInput.autocomplete).toBe('off')
    expect(secretInput.type).toBe('password')
    expect(secretInput.autocomplete).toBe('off')

    // Whitespace-only values are omitted from the connect() payload.
    type(en.name, 'Blank OAuth')
    type(en.connectorUrl, 'https://blank.example.com/mcp')
    type(en.connectorClientId, '   ')
    type(en.connectorClientSecret, '   ')
    press(en.connectorAdd)
    await settled(2, face.read)
    const blankChoice = at(connect.mock.calls, 0)[0]
    expect(blankChoice).toEqual({ id: 'blank-oauth', url: 'https://blank.example.com/mcp', title: 'Blank OAuth' })
    expect(Object.hasOwn(blankChoice, 'clientId')).toBe(false)
    expect(Object.hasOwn(blankChoice, 'clientSecret')).toBe(false)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')

    // A secret without a Client ID is refused before calling connect().
    fireEvent.click(toggle)
    type(en.name, 'Secret Only')
    type(en.connectorUrl, 'https://secret-only.example.com/mcp')
    type(en.connectorClientSecret, 'orphan-secret')
    press(en.connectorAdd)
    expect((await screen.findByRole('alert')).textContent).toContain(en.connectorClientIdRequired)
    expect(connect).toHaveBeenCalledTimes(1)

    // Client ID alone reaches connect() while clientSecret is omitted.
    type(en.connectorClientId, ' public-client ')
    type(en.connectorClientSecret, '   ')
    press(en.connectorAdd)
    await settled(3, face.read)
    const publicChoice = at(connect.mock.calls, 1)[0]
    expect(publicChoice).toEqual({
      id: 'secret-only',
      url: 'https://secret-only.example.com/mcp',
      title: 'Secret Only',
      clientId: 'public-client',
    })
    expect(Object.hasOwn(publicChoice, 'clientSecret')).toBe(false)

    // Both Client ID and Client secret reach connect() trimmed, and the secret is cleared and never shown back.
    fireEvent.click(toggle)
    type(en.name, 'Corp MCP')
    type(en.connectorUrl, 'https://corp.example.com/mcp')
    type(en.connectorClientId, ' corp-client-id ')
    type(en.connectorClientSecret, ' super-secret-value ')
    press(en.connectorAdd)
    await settled(4, face.read)
    expect(at(connect.mock.calls, 2)[0]).toEqual({
      id: 'corp-mcp',
      url: 'https://corp.example.com/mcp',
      title: 'Corp MCP',
      clientId: 'corp-client-id',
      clientSecret: 'super-secret-value',
    })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(document.body.textContent).not.toContain('super-secret-value')
    // Re-opening confirms both inputs were cleared and the secret is not shown back.
    fireEvent.click(toggle)
    expect(screen.getByLabelText<HTMLInputElement>(en.connectorClientId).value).toBe('')
    expect(screen.getByLabelText<HTMLInputElement>(en.connectorClientSecret).value).toBe('')
    expect(document.body.textContent).not.toContain('super-secret-value')
  })

  it('switches servers, stores their keys and folders, and removes your own', async () => {
    const { face } = mount()
    await open('MCP servers')
    expect(screen.getByText('Yours')).toBeTruthy()
    expect(screen.getByText('Needs a folder.')).toBeTruthy()
    expect(screen.getByText('npx -y files-server')).toBeTruthy()
    expect(screen.getByText('https://mine.example.com/mcp')).toBeTruthy()
    expect(screen.queryByLabelText('SEARCH_OLD')).toBeNull()

    press('Website')
    expect(face.openLink).toHaveBeenCalledWith('https://files.example.com')

    fireEvent.click(screen.getByRole('switch', { name: 'Use Files' }))
    await settled(2, face.read)
    expect(face.setServer).toHaveBeenCalledWith('files', { enabled: true })

    type('Folders it may open, separated by commas', 'C:/work, D:/notes')
    press('Save')
    await settled(3, face.read)
    expect(face.setServer).toHaveBeenLastCalledWith('files', { enabled: false, keys: {}, roots: ['C:/work', 'D:/notes'] })

    type('SEARCH_KEY', 'value-one')
    type('SEARCH_REGION', 'eu')
    type('SEARCH_REGION', '')
    press('Save', 1)
    await settled(4, face.read)
    expect(face.setServer).toHaveBeenLastCalledWith('search', { enabled: true, keys: { SEARCH_KEY: 'value-one' } })
    await waitFor(() => { expect(screen.getByLabelText<HTMLInputElement>('SEARCH_KEY').value).toBe('') })

    press('Remove')
    await settled(5, face.read)
    expect(face.removeCustom).toHaveBeenCalledWith('mine')
  })

  it('adds your own server and refuses a name that makes no id', async () => {
    const { face } = mount()
    await open('MCP servers')
    type('Name', '!!!')
    type('Command to start it, or its https address', 'npx -y notes-server')
    press('Add server')
    expect((await screen.findByRole('alert')).textContent).toContain('Start the name with a letter')
    expect(face.saveCustom).not.toHaveBeenCalled()

    type('Name', 'Notes')
    press('Add server')
    await settled(2, face.read)
    expect(face.saveCustom).toHaveBeenCalledWith('notes', { enabled: true, title: 'Notes', command: 'npx', args: ['-y', 'notes-server'] })
    expect(screen.getByLabelText<HTMLInputElement>('Command to start it, or its https address').value).toBe('')
  })

  it('displays counts on skills, connectors and servers pages and searches 120+ entries quickly', async () => {
    const bigSnapshot: CustomizeSnapshot = {
      skills: Array.from({ length: 110 }, (_, idx) => ({
        id: `skill-${String(idx)}`,
        title: idx === 77 ? 'Quantum Diagnostics' : `Skill ${String(idx)}`,
        description: `Description for skill ${String(idx)}.`,
        license: 'MIT',
        state: 'no' as const,
      })),
      connectors: Array.from({ length: 105 }, (_, idx) => ({
        id: `conn-${String(idx)}`,
        title: idx === 42 ? 'Nebula Tracker' : `Connector ${String(idx)}`,
        description: `Connector description ${String(idx)}.`,
        homepage: `https://conn-${String(idx)}.example.com`,
        url: `https://mcp.conn-${String(idx)}.example.com/mcp`,
        custom: false,
        added: false,
        signedIn: false,
      })),
      servers: Array.from({ length: 124 }, (_, idx) => ({
        id: `srv-${String(idx)}`,
        title: idx === 99 ? 'Hyperion Database' : `Server ${String(idx)}`,
        description: `Server description ${String(idx)}.`,
        homepage: `https://srv-${String(idx)}.example.com`,
        custom: false,
        enabled: false,
        note: '',
        requires: [],
        opensFolders: false,
        roots: [],
        command: `npx -y srv-${String(idx)}`,
        url: '',
      })),
      sites: [],
      apps: [],
    }
    mount({ read: vi.fn(async () => bigSnapshot) })
    expect(await screen.findByText('110 skills')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Connectors' }))
    expect(await screen.findByText('105 connectors')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'MCP servers' }))
    expect(await screen.findByText('124 servers')).toBeTruthy()

    type('Search this page', 'hyperion')
    expect(await screen.findByText('Showing 1 of 124')).toBeTruthy()
    expect(screen.getByText('Hyperion Database')).toBeTruthy()
  })
  it('keeps the typed server name and command when adding fails, and clears them only after success', async () => {
    const { face } = mount()
    face.saveCustom.mockRejectedValueOnce(new Error('The server was refused.'))
    await open('MCP servers')
    type(en.name, 'Notes')
    type(en.serverCommand, 'npx -y notes-server')
    press(en.serverAdd)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('The server was refused.')
    expect(screen.getByLabelText<HTMLInputElement>(en.name).value).toBe('Notes')
    expect(screen.getByLabelText<HTMLInputElement>(en.serverCommand).value).toBe('npx -y notes-server')
    await waitFor(() => { expect(screen.getByRole<HTMLButtonElement>('button', { name: en.serverAdd }).disabled).toBe(false) })
    press(en.serverAdd)
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLInputElement>(en.name).value).toBe('')
      expect(screen.getByLabelText<HTMLInputElement>(en.serverCommand).value).toBe('')
    })
  })
})
