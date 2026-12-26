// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { createAppsController } from '../src/client/apps-store.ts'
import type { AppsController } from '../src/client/apps-store.ts'
import { AppsPage, INSTALLED_PAGE_SIZE } from '../src/client/AppsPage.tsx'
import type { AppRow, AppsPageProps, InstalledAppRow } from '../src/client/AppsPage.tsx'
import { en, type CustomizeLocaleKey } from '../src/client/locales.ts'

afterEach(cleanup)

const t = ((key: CustomizeLocaleKey, params: Record<string, string | number> = {}) =>
  en[key].replace(/\{(\w+)\}/gu, (_match, name: string) => String(params[name]))) as AppsPageProps['t']

function deferred<T>() {
  return Promise.withResolvers<T>()
}

function at<T>(items: readonly T[], index: number): T {
  const item = items[index]
  if (item === undefined) throw new Error(`Expected element at index ${String(index)}`)
  return item
}

const INSTALLED: InstalledAppRow[] = [
  {
    key: 'calc', name: 'Calculator', kind: 'store', version: '11.2607', publisher: 'Microsoft Corporation',
    executable: 'C:/Apps/Calc.exe', description: 'Desktop calculator', connected: '', searchTerms: [], blocked: false,
  },
  {
    key: 'excel', name: 'Excel', kind: 'desktop', version: '', publisher: '',
    executable: 'C:/Office/EXCEL.EXE', description: '', connected: 'excel', searchTerms: [], blocked: false,
  },
  {
    key: 'bare', name: 'Bare', kind: 'flatpak', version: '1.0', publisher: '',
    executable: '', description: '', connected: 'bare', searchTerms: [], blocked: false,
  },
  {
    key: 'snapper', name: 'Snapper', kind: 'snap', version: '', publisher: '',
    executable: '/snap/bin/snapper', description: '', connected: 'snapper', searchTerms: [], blocked: false,
  },
  {
    key: 'exotic', name: 'Exotic', kind: 'appimage', version: '', publisher: '',
    executable: '/opt/exotic', description: '', connected: '', searchTerms: [], blocked: false,
  },
]

const BASE_APP: AppRow = {
  id: 'excel', title: 'Excel', key: 'EXCEL', enabled: true, note: '', kind: 'desktop', version: '16.0',
  publisher: 'Microsoft', executable: 'C:/Office/EXCEL.EXE', clis: ['excel.com'], commands: 4,
  automation: ['Excel.Application', 'Excel.Sheet', 'Excel.Chart', 'Excel.Other'],
  fileTypes: 26, controls: 60,
  checks: [
    { name: 'start', ok: true, detail: '12 tools' },
    { name: 'info', ok: true, detail: '' },
    { name: 'launch', ok: false, detail: 'no window appeared' },
    { name: 'custom_probe', ok: true, detail: 'custom ok' },
  ],
  playbook: true, server: 'C:/home/app-control/excel/server.mjs', probedAt: '2026-11-23',
}

const EXCEL: AppRow = {
  ...BASE_APP,
  probeNotes: ['Windows registrations read cleanly.'],
}

const BARE: AppRow = {
  ...BASE_APP, id: 'bare', title: 'Bare', key: 'bare', enabled: true,
  note: 'its profile is missing; connect it again', version: '', executable: '',
  clis: [], commands: 0, automation: [], fileTypes: 0, controls: 0, checks: [],
  playbook: false, server: 'C:/home/app-control/bare/server.mjs',
}

const SNAPPER: AppRow = {
  ...BASE_APP, id: 'snapper', title: 'Snapper', key: 'snapper', enabled: false, note: '',
  clis: ['snapper'], commands: 0, automation: ['org.example.Snapper'], fileTypes: 1, controls: 1,
  checks: [{ name: 'cli', ok: true, detail: 'v1' }], playbook: false,
  server: '/home/app-control/snapper/server.mjs',
}

interface HarnessOptions {
  rows?: readonly AppRow[]
  needle?: string
  active?: boolean
  installedApps?: (refresh: boolean) => Promise<InstalledAppRow[]>
  connectApp?: (app: { key: string; map: boolean; path?: string; title?: string }) => Promise<string>
  refreshApp?: (id: string, map: boolean) => Promise<void>
  improveApp?: (id: string) => Promise<string>
  setApp?: (id: string, enabled: boolean) => Promise<void>
  removeApp?: (id: string) => Promise<void>
  refreshSnapshot?: () => Promise<void>
  controller?: AppsController
}

function mount(options: HarnessOptions = {}) {
  const installedApps = vi.fn(options.installedApps ?? (async () => INSTALLED))
  const connectApp = vi.fn(options.connectApp ?? (async () => 'calculator'))
  const refreshApp = vi.fn(options.refreshApp ?? (async () => {}))
  const improveApp = vi.fn(options.improveApp ?? (async () => 'session-builder'))
  const openSession = vi.fn((_sessionId: string) => {})
  const setApp = vi.fn(options.setApp ?? (async () => {}))
  const setAppBlocked = vi.fn(async (_key: string, _blocked: boolean) => {})
  const removeApp = vi.fn(options.removeApp ?? (async () => {}))
  const refreshSnapshot = vi.fn(options.refreshSnapshot ?? (async () => {}))
  const controller = options.controller ?? createAppsController(installedApps)

  function Harness({
    rows = options.rows ?? [EXCEL, BARE, SNAPPER],
    needle = options.needle ?? '',
    active = options.active ?? true,
  }: { rows?: readonly AppRow[]; needle?: string; active?: boolean }) {
    const appsState = useSyncExternalStore(
      listener => controller.state.subscribe(listener),
      () => controller.state.getSnapshot(),
    )
    return (
      <AppsPage
        t={t}
        active={active}
        rows={rows}
        needle={needle}
        appsState={appsState}
        loadInstalled={controller.loadInstalled}
        runAction={controller.runAction}
        dismissOutcome={controller.dismissOutcome}
        retryOutcome={controller.retryOutcome}
        connectApp={connectApp}
        setAppBlocked={setAppBlocked}
        refreshApp={refreshApp}
        improveApp={improveApp}
        openSession={openSession}
        setApp={setApp}
        removeApp={removeApp}
        refreshSnapshot={refreshSnapshot}
      />
    )
  }

  const view = render(<Harness />)
  return {
    installedApps, connectApp, refreshApp, improveApp, openSession, setApp, setAppBlocked, removeApp, refreshSnapshot, controller,
    rerender: (next: { rows?: readonly AppRow[]; needle?: string; active?: boolean }) => {
      view.rerender(<Harness {...next} />)
    },
    unmount: view.unmount,
  }
}

describe('AppsPage', () => {
  it('shows a loading skeleton, then installed apps with localized kinds and case-insensitive connection status', async () => {
    const pending = deferred<InstalledAppRow[]>()
    const { installedApps } = mount({ installedApps: () => pending.promise })
    expect(screen.getByRole('status', { name: en.appLoading })).toBeTruthy()
    expect(installedApps).toHaveBeenCalledWith(false)

    await act(async () => { pending.resolve(INSTALLED) })
    expect(await screen.findByText('Calculator')).toBeTruthy()
    expect(screen.getByText('Microsoft Corporation')).toBeTruthy()
    expect(screen.getByText('Desktop calculator')).toBeTruthy()
    expect(screen.getByText('Store')).toBeTruthy()
    expect(screen.getByText('Desktop')).toBeTruthy()
    expect(screen.getByText('Flatpak')).toBeTruthy()
    expect(screen.getByText('Snap')).toBeTruthy()
    expect(screen.getByText('appimage')).toBeTruthy()
    expect(screen.getByText('5 apps')).toBeTruthy()
    // Excel matched case-insensitively (`EXCEL` vs `excel`), Bare needs reconnect, Snapper is off.
    expect(screen.getByText(en.appConnected)).toBeTruthy()
    expect(screen.getByText(en.appNeedsReconnect)).toBeTruthy()
    expect(screen.getAllByRole('button', { name: en.appConnect })).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: en.appReconnect })).toHaveLength(2)
  })

  it('keeps agents from an app, connected or not, and allows it again', async () => {
    const calculator = INSTALLED.find(app => app.name === 'Calculator')!
    const { setAppBlocked, installedApps, rerender } = mount({ rows: [EXCEL] })
    const card = (await screen.findByText('Calculator')).closest('li') as HTMLElement
    fireEvent.click(within(card).getByRole('button', { name: en.appBlock }))
    await waitFor(() => { expect(setAppBlocked).toHaveBeenCalledWith(calculator.key, true) })
    expect(await screen.findByText('Agents will not open, read or operate Calculator any more.')).toBeTruthy()
    // The list is read again, so the card shows it.
    await waitFor(() => { expect(installedApps).toHaveBeenLastCalledWith(true) })
    rerender({ rows: [{ ...EXCEL, blocked: true }] })
    const excel = screen.getAllByText(EXCEL.title)[0]!.closest('li') as HTMLElement
    expect(within(excel).getByText(en.appBlocked)).toBeTruthy()
    expect(within(excel).getByRole('switch').getAttribute('aria-checked')).toBe('false')
    expect(within(excel).getByRole<HTMLButtonElement>('button', { name: en.appRefresh }).disabled).toBe(true)
    fireEvent.click(within(excel).getByRole('button', { name: en.appAllow }))
    await waitFor(() => { expect(setAppBlocked).toHaveBeenLastCalledWith(EXCEL.key, false) })
  })

  it('offers a blocked app in the list to be allowed again, not to be connected', async () => {
    const { setAppBlocked } = mount({ rows: [], installedApps: async () => [{ ...INSTALLED[0]!, name: 'Bank', key: 'bank', blocked: true }] })
    const card = (await screen.findByText('Bank')).closest('li') as HTMLElement
    expect(within(card).queryByRole('button', { name: en.appConnect })).toBeNull()
    fireEvent.click(within(card).getByRole('button', { name: en.appAllow }))
    await waitFor(() => { expect(setAppBlocked).toHaveBeenCalledWith('bank', false) })
  })

  it('adds a program by its path', async () => {
    const { connectApp } = mount({ rows: [] })
    await screen.findByText('Calculator')
    fireEvent.click(screen.getByRole('button', { name: en.appAdd }))
    fireEvent.change(screen.getByLabelText(en.appAddPath), { target: { value: ' C:/Tools/box.exe ' } })
    fireEvent.change(screen.getByLabelText(en.appAddName), { target: { value: 'Box' } })
    fireEvent.keyDown(screen.getByLabelText(en.appAddName), { key: 'Enter' })
    await waitFor(() => { expect(connectApp).toHaveBeenCalledWith({ key: 'C:/Tools/box.exe', map: false, path: 'C:/Tools/box.exe', title: 'Box' }) })
    await waitFor(() => { expect(screen.queryByLabelText(en.appAddPath)).toBeNull() })
  })

  it('says when a connected app is gone and who connected it, and finds an app by its other words', async () => {
    const { rerender } = mount({
      rows: [{ ...EXCEL, missing: true, addedBy: 'agent' }],
      installedApps: async () => [{ ...INSTALLED[0]!, name: 'Calc', key: 'calc', searchTerms: ['Tabellenkalkulation'] }],
    })
    await screen.findByText('Calc')
    expect(screen.getByText(en.appMissing)).toBeTruthy()
    expect(screen.getByText(en.appMissingHint)).toBeTruthy()
    expect(screen.getByText(en.appByAgent)).toBeTruthy()
    rerender({ rows: [], needle: 'tabellen' })
    await waitFor(() => { expect(screen.getByText('Calc')).toBeTruthy() })
    rerender({ rows: [], needle: 'nothing-like-it' })
    await waitFor(() => { expect(screen.getByText(en.appNoMatchHint)).toBeTruthy() })
  })

  it('derives accurate health badges, singular/plural summaries, details toggle, accessibility warnings, and server copy', async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })

    const readyApp: AppRow = {
      ...BASE_APP, id: 'ready-app', title: 'ReadyApp', key: 'ready', enabled: true, note: '',
      clis: ['ready'], commands: 1, automation: ['Ready.App'], fileTypes: 2, controls: 2,
      checks: [{ name: 'start', ok: true, detail: '8 tools' }],
      accessibility: { api: 'uia', ready: true, note: '' },
    }
    const unavailableApp: AppRow = {
      ...readyApp, id: 'dead', title: 'DeadApp', key: 'dead',
      checks: [{ name: 'start', ok: false, detail: 'exited 1' }],
    }
    const a11yLimited: AppRow = {
      ...readyApp, id: 'linux-app', title: 'LinuxApp', key: 'linux',
      checks: [{ name: 'start', ok: true, detail: '10 tools' }],
      accessibility: { api: 'atspi', ready: false, note: 'Install python3-gi for window control.' },
    }
    const checkingHost: AppRow = {
      ...readyApp, id: 'checking-host', title: 'CheckingHost', key: 'chk', checking: true,
    }
    const legacyChecking: AppRow = {
      ...readyApp, id: 'legacy-chk', title: 'LegacyChecking', key: 'lchk', note: 'being checked',
    }
    const detailsOnly: AppRow = {
      ...BARE, id: 'notes-only', title: 'NotesOnly', key: 'no', note: '',
      probeNotes: ['Binary could not be read.'],
    }

    mount({ rows: [EXCEL, BARE, SNAPPER, readyApp, unavailableApp, a11yLimited, checkingHost, legacyChecking, detailsOnly] })
    await screen.findByText('Calculator')

    // Summaries: plural, 0 commands omitted, 1 command/fileType/control singular, >3 automation "+1 more".
    expect(screen.getByText(
      'Command line: excel.com (4 commands) · Automation: Excel.Application, Excel.Sheet, Excel.Chart (+1 more)'
      + ' · 26 file types · 60 window controls mapped',
    )).toBeTruthy()
    expect(screen.getAllByText('No command line')).toHaveLength(2)
    expect(screen.getByText(
      'Command line: snapper · Automation: org.example.Snapper · 1 file type · 1 window control mapped',
    )).toBeTruthy()
    expect(screen.getAllByText(
      'Command line: ready (1 command) · Automation: Ready.App · 2 file types · 2 window controls mapped',
    ).length).toBeGreaterThan(0)

    // Accurate badges: Excel has failed launch -> Limited (not Ready!), dead has failed start -> Unavailable.
    expect(screen.getAllByText(en.appStatusLimited)).toHaveLength(2)
    expect(screen.getAllByText(en.appStatusUnavailable)).toHaveLength(2)
    expect(screen.getAllByText(en.appReady)).toHaveLength(2)
    expect(screen.getAllByText(en.appStatusChecking)).toHaveLength(2)
    expect(screen.getByText('Install python3-gi for window control.')).toBeTruthy()
    expect(screen.queryByText('being checked')).toBeNull()

    // Localized check names + custom fallback.
    expect(screen.getByText('Window launch failed')).toBeTruthy()
    expect(screen.getByText('Window launch: no window appeared')).toBeTruthy()
    expect(screen.getByText('custom_probe works')).toBeTruthy()

    // Expandable details show passing check details and probe notes.
    const excelCard = at(screen.getAllByText('Excel'), 0).closest('li') as HTMLElement
    fireEvent.click(within(excelCard).getByRole('button', { name: en.appDetailsShow }))
    expect(within(excelCard).getByText('Server start: 12 tools')).toBeTruthy()
    expect(within(excelCard).getByText('Windows registrations read cleanly.')).toBeTruthy()
    fireEvent.click(within(excelCard).getByRole('button', { name: en.appDetailsHide }))
    expect(within(excelCard).queryByText('Windows registrations read cleanly.')).toBeNull()

    // Copy MCP server path.
    fireEvent.click(within(excelCard).getByRole('button', { name: en.copy }))
    await waitFor(() => { expect(writeText).toHaveBeenCalledWith('C:/home/app-control/excel/server.mjs') })
    expect(await within(excelCard).findByRole('button', { name: en.copied })).toBeTruthy()
  })

  it('connects with one click without opening the app, and shows inline pending state and toast', async () => {
    const pending = deferred<string>()
    const { connectApp, refreshSnapshot } = mount({ connectApp: () => pending.promise })
    await screen.findByText('Calculator')

    const calcCard = screen.getByText('Calculator').closest('li') as HTMLElement
    fireEvent.click(within(calcCard).getByRole('button', { name: en.appConnect }))

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(connectApp).toHaveBeenCalledWith({ key: 'calc', map: false })
    expect(within(calcCard).getByText(en.appConnecting)).toBeTruthy()

    await act(async () => { pending.resolve('calculator') })
    await waitFor(() => { expect(refreshSnapshot).toHaveBeenCalledOnce() })
    expect((await screen.findByRole('alert')).textContent).toContain(
      t('appConnectedNote', { name: 'Calculator', id: 'calculator' }),
    )
  })

  it('confirms Check again / Reconnect (preserving mapped-control warning) and Disconnect (playbook warning)', async () => {
    const { refreshApp, removeApp, setApp } = mount()
    await screen.findByText('Calculator')

    // Recheck Excel (60 mapped controls -> plural warning).
    const excelCard = at(screen.getAllByText('Excel'), 0).closest('li') as HTMLElement
    fireEvent.click(within(excelCard).getByRole('button', { name: en.appRefresh }))
    const recheckDialog = screen.getByRole('dialog', { name: 'Check Excel again' })
    expect(within(recheckDialog).getByText(
      en.appRecheckMappedNote.replace('{count}', '60'),
    )).toBeTruthy()
    const radios = within(recheckDialog).getAllByRole('radio')
    fireEvent.click(at(radios, 1))
    fireEvent.click(at(radios, 0))
    fireEvent.click(within(recheckDialog).getByRole('button', { name: en.appRefresh }))
    await waitFor(() => { expect(refreshApp).toHaveBeenCalledWith('excel', false) })

    // Recheck Snapper (1 mapped control -> singular warning) with remap checked.
    const snapperCard = at(screen.getAllByText('Snapper'), 0).closest('li') as HTMLElement
    fireEvent.click(within(snapperCard).getByRole('button', { name: en.appRefresh }))
    const snapDialog = screen.getByRole('dialog', { name: 'Check Snapper again' })
    expect(within(snapDialog).getByText(en.appRecheckMappedNoteOne)).toBeTruthy()
    fireEvent.click(at(within(snapDialog).getAllByRole('radio'), 1))
    fireEvent.click(within(snapDialog).getByRole('button', { name: en.appRecheckAndMap }))
    await waitFor(() => { expect(refreshApp).toHaveBeenCalledWith('snapper', true) })

    // Reconnect Bare from the installed list (missing profile).
    const bareInstalled = at(screen.getAllByText('Bare'), 1).closest('li') as HTMLElement
    fireEvent.click(within(bareInstalled).getByRole('button', { name: en.appReconnect }))
    const reconnectDialog = screen.getByRole('dialog', { name: 'Reconnect Bare' })
    fireEvent.click(within(reconnectDialog).getByRole('button', { name: en.appReconnect }))
    await waitFor(() => { expect(refreshApp).toHaveBeenCalledWith('bare', false) })

    // Toggle switch directly updates enabled state.
    fireEvent.click(screen.getByRole('switch', { name: 'Offer the tools of Excel to agents' }))
    await waitFor(() => { expect(setApp).toHaveBeenCalledWith('excel', false) })

    // Disconnect Excel (has playbook -> warns about permanent playbook deletion).
    fireEvent.click(within(excelCard).getByRole('button', { name: en.appRemove }))
    const disconnectDialog = screen.getByRole('dialog', { name: 'Disconnect Excel' })
    expect(within(disconnectDialog).getByText(en.appDisconnectPlaybookWarning)).toBeTruthy()
    expect(within(disconnectDialog).getByText(en.appDisconnectPauseHint)).toBeTruthy()
    fireEvent.click(within(disconnectDialog).getByRole('button', { name: en.appRemove }))
    await waitFor(() => { expect(removeApp).toHaveBeenCalledWith('excel') })

    // Disconnect Bare (no playbook -> no playbook warning).
    const bareCard = at(screen.getAllByText('Bare'), 0).closest('li') as HTMLElement
    fireEvent.click(within(bareCard).getByRole('button', { name: en.appRemove }))
    const bareDisconnect = screen.getByRole('dialog', { name: 'Disconnect Bare' })
    expect(within(bareDisconnect).queryByText(en.appDisconnectPlaybookWarning)).toBeNull()
    fireEvent.click(within(bareDisconnect).getByRole('button', { name: en.cancel }))
  })

  it('shows sticky mutation errors with Retry and Dismiss, and retains installed list during refresh and failure', async () => {
    const refreshPending = deferred<InstalledAppRow[]>()
    const connectApp = vi.fn()
      .mockRejectedValueOnce(new Error('probe failed'))
      .mockResolvedValueOnce('calculator')
    const installedApps = vi.fn<(refresh: boolean) => Promise<InstalledAppRow[]>>()
      .mockResolvedValueOnce(INSTALLED)
      .mockReturnValueOnce(refreshPending.promise)
      .mockResolvedValueOnce(INSTALLED)

    mount({ connectApp, installedApps })
    await screen.findByText('Calculator')

    // Trigger connect failure, verify sticky alert + Retry + Dismiss.
    const calcCard = screen.getByText('Calculator').closest('li') as HTMLElement
    fireEvent.click(within(calcCard).getByRole('button', { name: en.appConnect }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('probe failed')

    // Retry actually retries connectApp!
    fireEvent.click(within(alert).getByRole('button', { name: en.retry }))
    await waitFor(() => { expect(connectApp).toHaveBeenCalledTimes(2) })
    await screen.findByText(t('appConnectedNote', { name: 'Calculator', id: 'calculator' }))

    // Clicking Refresh retains visible rows and shows inline Refreshing status.
    fireEvent.click(screen.getByRole('button', { name: en.appListRefresh }))
    expect(screen.getByText(en.appRefreshing)).toBeTruthy()
    expect(screen.getByText('Calculator')).toBeTruthy()

    // If refresh fails, visible rows stay intact alongside Retry button.
    await act(async () => { refreshPending.reject(new Error('PowerShell timed out')) })
    const loadErrorText = await screen.findByText('PowerShell timed out')
    const loadAlert = loadErrorText.closest('[role="alert"]') as HTMLElement
    expect(screen.getByText('Calculator')).toBeTruthy()
    fireEvent.click(within(loadAlert).getByRole('button', { name: en.retry }))
    await waitFor(() => { expect(installedApps).toHaveBeenCalledTimes(3) })
  })

  it('handles initial discovery failure and empty installed lists', async () => {
    const broken = mount({ rows: [], installedApps: async () => { throw new Error('PowerShell is missing') } })
    expect((await screen.findByRole('alert')).textContent).toContain('PowerShell is missing')
    expect(screen.queryByRole('status', { name: en.appLoading })).toBeNull()
    broken.unmount()

    mount({ rows: [], installedApps: async () => [] })
    expect(await screen.findByText(en.appNone)).toBeTruthy()
    expect(screen.queryByText(en.appsConnectedTitle)).toBeNull()
  })

  it('filters both connected and installed apps with TextSearchIndex, paginates large lists, and shows noMatch', async () => {
    const many: InstalledAppRow[] = Array.from({ length: INSTALLED_PAGE_SIZE + 15 }, (_, index) => ({
      key: `app-${index}`,
      name: `Tool ${String(index).padStart(2, '0')}`,
      kind: 'desktop',
      version: '1.0',
      publisher: index === 0 ? 'Acme Corp' : 'Other',
      executable: `/usr/bin/tool-${index}`,
      description: index === 1 ? 'Packet analyzer' : '',
      connected: '', searchTerms: [], blocked: false,
    }))

    const view = mount({ rows: [EXCEL], installedApps: async () => many })
    await screen.findByText('Tool 00')
    expect(screen.getByText(`Showing ${INSTALLED_PAGE_SIZE} of ${INSTALLED_PAGE_SIZE + 15}`)).toBeTruthy()
    expect(screen.queryByText('Tool 60')).toBeNull()

    // Show more reveals remaining rows.
    fireEvent.click(screen.getByRole('button', { name: 'Show more (15 remaining)' }))
    expect(screen.getByText('Tool 60')).toBeTruthy()

    // Search filters by description and hides non-matching connected apps.
    view.rerender({ rows: [EXCEL], needle: 'packet' })
    expect(screen.getByText('Tool 01')).toBeTruthy()
    expect(screen.queryByText('Tool 00')).toBeNull()
    expect(screen.queryByText('Excel')).toBeNull()

    // Search matching only connected app shows appNoInstalledMatch under Installed apps.
    view.rerender({ rows: [EXCEL], needle: 'excel' })
    expect(screen.getByText('Excel')).toBeTruthy()
    expect(screen.getByText('No installed apps match "excel".')).toBeTruthy()

    // Search matching neither connected nor installed shows noMatch.
    view.rerender({ rows: [EXCEL], needle: 'zzzzzz' })
    expect(screen.getByText('Nothing here matches "zzzzzz".')).toBeTruthy()

    // Hidden tab suppresses active-only noMatch.
    view.rerender({ rows: [EXCEL], needle: 'zzzzzz', active: false })
    expect(screen.queryByText('Nothing here matches "zzzzzz".')).toBeNull()

    // Single installed app uses singular count label.
    view.unmount()
    mount({ rows: [], installedApps: async () => [at(many, 0)] })
    expect(await screen.findByText(en.appsCountOne)).toBeTruthy()
  })
})

describe('App Control agent builds', () => {
  const card = (title: string) => at(screen.getAllByText(title), 0).closest('li') as HTMLElement

  it('shows how an app is controlled, its tested operations, reported problems and a newer version, and starts an agent with Update', async () => {
    const built: AppRow = { ...SNAPPER, enabled: true, mode: 'cli', recipes: 12, guide: true, issues: 3, updatedTo: '2.0' }
    const one: AppRow = { ...BASE_APP, id: 'one', title: 'One', key: 'one', mode: 'gui', recipes: 1, issues: 1 }
    const hybrid: AppRow = { ...BASE_APP, id: 'hy', title: 'Hy', key: 'hy', mode: 'hybrid', recipes: 4 }
    const odd: AppRow = { ...BASE_APP, id: 'odd', title: 'Odd', key: 'odd', mode: 'weird', recipes: 0 }
    const pending = deferred<string>()
    const { improveApp, refreshSnapshot } = mount({ rows: [built, one, hybrid, odd], improveApp: () => pending.promise })
    await screen.findByText('Calculator')

    const snapperCard = card('Snapper')
    expect(within(snapperCard).getByText(en.appModeCli)).toBeTruthy()
    expect(within(snapperCard).getByText('12 tested operations', { exact: false })).toBeTruthy()
    expect(within(snapperCard).getByText('3 problems reported')).toBeTruthy()
    expect(within(snapperCard).getByText('Updated to 2.0')).toBeTruthy()
    const oneCard = card('One')
    expect(within(oneCard).getByText(en.appModeGui)).toBeTruthy()
    expect(within(oneCard).getByText(en.appIssuesOne)).toBeTruthy()
    expect(within(oneCard).getByText(en.appRecipesOne, { exact: false })).toBeTruthy()
    // Built, no problems and no newer version: nothing to update.
    const hyCard = card('Hy')
    expect(within(hyCard).getByText(en.appModeHybrid)).toBeTruthy()
    expect(within(hyCard).queryByRole('button', { name: en.appUpdate })).toBeNull()
    // An unknown mode shows no mode tag; zero recipes show no count.
    const oddCard = card('Odd')
    expect(within(oddCard).queryByText('weird')).toBeNull()
    expect(within(oddCard).queryByText('0 tested operations', { exact: false })).toBeNull()

    fireEvent.click(within(snapperCard).getByRole('button', { name: en.appUpdate }))
    expect(improveApp).toHaveBeenCalledWith('snapper')
    expect(within(snapperCard).getByText(en.appStartingAgent)).toBeTruthy()
    await act(async () => { pending.resolve('session-builder') })
    await waitFor(() => { expect(refreshSnapshot).toHaveBeenCalled() })
    expect(await screen.findByText(t('appImproveNote', { name: 'Snapper' }))).toBeTruthy()
  })

  it('shows a queued build without Update or a session, and lists recent problems under details', async () => {
    const rows: AppRow[] = [
      { ...BASE_APP, id: 'q', title: 'Queued', key: 'q', build: { state: 'queued', kind: 'build', sessionId: '', note: '' } },
      {
        ...BASE_APP, id: 'p', title: 'Problems', key: 'p', recipes: 3, issues: 2,
        recentIssues: [{ at: 't1', tool: 'do_open', error: 'no window appeared' }, { at: 't2', tool: '', error: 'no export operation' }],
      },
    ]
    mount({ rows })
    await screen.findByText('Calculator')
    const queued = card('Queued')
    expect(within(queued).getByText(en.appBuildQueued)).toBeTruthy()
    expect(within(queued).queryByRole('button', { name: en.appUpdate })).toBeNull()
    expect(within(queued).queryByRole('button', { name: en.appOpenSession })).toBeNull()
    const problems = card('Problems')
    fireEvent.click(within(problems).getByRole('button', { name: en.appDetailsShow }))
    expect(within(problems).getByText('Problem with do_open: no window appeared')).toBeTruthy()
    expect(within(problems).getByText(`Problem with ${en.appIssueReported}: no export operation`)).toBeTruthy()
  })

  it('offers Update for an app whose tools were never built, but not for one that needs reconnecting', async () => {
    mount({ rows: [EXCEL, BARE] })
    await screen.findByText('Calculator')
    expect(within(card('Excel')).getByRole('button', { name: en.appUpdate })).toBeTruthy()
    expect(within(card('Bare')).queryByRole('button', { name: en.appUpdate })).toBeNull()
  })

  it('shows a running builder, a stopped one, and opens its session', async () => {
    const rows: AppRow[] = [
      { ...BASE_APP, id: 'a', title: 'Alpha', key: 'a', build: { state: 'building', kind: 'build', sessionId: 's-a', note: '' } },
      { ...BASE_APP, id: 'b', title: 'Beta', key: 'b', recipes: 2, build: { state: 'building', kind: 'improve', sessionId: 's-b', note: '' } },
      { ...BASE_APP, id: 'c', title: 'Gamma', key: 'c', recipes: 2, build: { state: 'building', kind: 'update', sessionId: 's-c', note: '' } },
      { ...BASE_APP, id: 'd', title: 'Delta', key: 'd', recipes: 2, build: { state: 'building', kind: 'other', sessionId: 's-d', note: '' } },
      { ...BASE_APP, id: 'e', title: 'Epsilon', key: 'e', recipes: 2, build: { state: 'failed', kind: 'build', sessionId: 's-e', note: 'no save' } },
    ]
    const { openSession } = mount({ rows })
    await screen.findByText('Calculator')
    expect(within(card('Alpha')).getByText(en.appBuildingBuild)).toBeTruthy()
    // A running builder hides Update.
    expect(within(card('Alpha')).queryByRole('button', { name: en.appUpdate })).toBeNull()
    expect(within(card('Beta')).getByText(en.appBuildingImprove)).toBeTruthy()
    expect(within(card('Gamma')).getByText(en.appBuildingUpdate)).toBeTruthy()
    expect(within(card('Delta')).getByText(en.appBuildingBuild)).toBeTruthy()
    const epsilon = card('Epsilon')
    expect(within(epsilon).getByText(t('appBuildFailed', { note: 'no save' }))).toBeTruthy()
    expect(within(epsilon).getByRole('button', { name: en.appUpdate })).toBeTruthy()
    fireEvent.click(within(epsilon).getByRole('button', { name: en.appOpenSession }))
    expect(openSession).toHaveBeenCalledWith('s-e')
  })
})
