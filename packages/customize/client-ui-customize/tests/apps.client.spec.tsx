// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AppsPage } from '../src/client/AppsPage.tsx'
import type { AppRow, AppsPageProps, InstalledAppRow } from '../src/client/AppsPage.tsx'
import { en, type CustomizeLocaleKey } from '../src/client/locales.ts'

afterEach(cleanup)

const t = ((key: CustomizeLocaleKey, params: Record<string, string | number> = {}) =>
  en[key].replace(/\{(\w+)\}/gu, (_match, name: string) => String(params[name]))) as AppsPageProps['t']

const INSTALLED: InstalledAppRow[] = [
  { key: 'calc', name: 'Calculator', kind: 'store', version: '11.2607', publisher: 'Microsoft Corporation', executable: 'C:/Apps/Calc.exe', description: '', connected: '' },
  { key: 'excel', name: 'Excel', kind: 'desktop', version: '', publisher: '', executable: 'C:/Office/EXCEL.EXE', description: '', connected: 'excel' },
]

const EXCEL: AppRow = {
  id: 'excel', title: 'Excel', key: 'excel', enabled: true, note: '', kind: 'desktop', version: '16.0', publisher: 'Microsoft',
  executable: 'C:/Office/EXCEL.EXE', clis: ['excel.com'], commands: 4, automation: ['Excel.Application', 'Excel.Sheet', 'Excel.Chart', 'Excel.Other'],
  fileTypes: 26, controls: 60, checks: [{ name: 'start', ok: true, detail: '12 tools' }, { name: 'launch', ok: false, detail: 'no window appeared' }],
  playbook: true, server: 'C:/home/app-control/excel/server.mjs', probedAt: '2026-11-23',
}

const BARE: AppRow = {
  ...EXCEL, id: 'bare', title: 'Bare', key: 'bare', enabled: false, note: 'its profile is missing; connect it again', version: '', clis: [], commands: 0,
  automation: [], fileTypes: 0, controls: 0, checks: [], playbook: false, server: 'C:/home/app-control/bare/server.mjs',
}

function mount(over: Partial<AppsPageProps> = {}) {
  const note = vi.fn()
  const runs: Promise<void>[] = []
  const run = vi.fn((change: () => Promise<void>) => { runs.push(change().catch(() => {})) })
  const face = {
    installedApps: vi.fn(async (_refresh: boolean) => INSTALLED),
    connectApp: vi.fn(async (_app: { key: string; map: boolean }) => 'calculator'),
    refreshApp: vi.fn(async () => {}),
    setApp: vi.fn(async () => {}),
    removeApp: vi.fn(async () => {}),
  }
  const props: AppsPageProps = { t, busy: false, run, face, rows: [EXCEL, BARE], needle: '', note, ...over }
  const view = render(<AppsPage {...props} />)
  return { face, note, run, runs, view, props }
}

describe('AppsPage', () => {
  it('shows a loading line, then the installed apps with what is already connected', async () => {
    const { face } = mount()
    expect(screen.getByText(en.appLoading)).toBeTruthy()
    await screen.findByText('Calculator')
    expect(face.installedApps).toHaveBeenCalledWith(false)
    expect(screen.getByText('Microsoft Corporation')).toBeTruthy()
    expect(screen.getByText('C:/Apps/Calc.exe')).toBeTruthy()
    // The connected one says so and offers no second connect; the other offers one.
    expect(screen.getAllByRole('button', { name: en.appConnect })).toHaveLength(1)
    expect(screen.getAllByText(en.appConnected).length).toBeGreaterThan(0)
  })

  it('describes each connected app: what it offers, its checks and why it cannot be used', async () => {
    mount()
    await screen.findByText('Calculator')
    expect(screen.getByText('Command line: excel.com (4 commands) · Automation: Excel.Application, Excel.Sheet, Excel.Chart · 26 file types · 60 window controls mapped')).toBeTruthy()
    expect(screen.getByText('No command line')).toBeTruthy()
    expect(screen.getByText('start works')).toBeTruthy()
    expect(screen.getByText('launch failed')).toBeTruthy()
    expect(screen.getByText('launch: no window appeared')).toBeTruthy()
    expect(screen.getByText('Tools: mcp-excel · Skill: app-excel')).toBeTruthy()
    expect(screen.getByText('C:/home/app-control/excel/server.mjs')).toBeTruthy()
    expect(screen.getByText(en.appReady)).toBeTruthy()
    expect(screen.getByText(en.appOff)).toBeTruthy()
    expect(screen.getByText(en.appPlaybook)).toBeTruthy()
    expect(screen.getByText('its profile is missing; connect it again')).toBeTruthy()
  })

  it('connects an app, showing that it is being checked, and reports where its tools are', async () => {
    let finish: (id: string) => void = () => {}
    const { face, note, runs } = mount()
    face.connectApp.mockImplementation(() => new Promise<string>((resolve) => { finish = resolve }))
    await screen.findByText('Calculator')
    fireEvent.click(screen.getByRole('button', { name: en.appConnect }))
    expect(await screen.findByText('Checking Calculator. This can take a minute.')).toBeTruthy()
    expect(face.connectApp).toHaveBeenCalledWith({ key: 'calc', map: false })
    await act(async () => {
      finish('calculator')
      await Promise.all(runs)
    })
    expect(note).toHaveBeenCalledWith('Connected Calculator. Agents load its tools with the group mcp-calculator.')
    expect(screen.queryByText('Checking Calculator. This can take a minute.')).toBeNull()
  })

  it('maps windows when asked, and clears the checking line when a connect fails', async () => {
    const { face, runs, note } = mount()
    face.connectApp.mockRejectedValueOnce(new Error('probe failed'))
    await screen.findByText('Calculator')
    fireEvent.click(screen.getByRole('switch', { name: en.appMap }))
    fireEvent.click(screen.getByRole('button', { name: en.appConnect }))
    await act(async () => { await Promise.all(runs) })
    expect(face.connectApp).toHaveBeenCalledWith({ key: 'calc', map: true })
    expect(note).not.toHaveBeenCalled()
    expect(screen.queryByRole('status')).toBeNull()
    // Checking a connected app again uses the same choice.
    fireEvent.click(screen.getAllByRole('button', { name: en.appRefresh })[0]!)
    await act(async () => { await Promise.all(runs) })
    expect(face.refreshApp).toHaveBeenCalledWith('excel', true)
  })

  it('clears the checking line when a recheck fails', async () => {
    const { face, runs } = mount()
    face.refreshApp.mockRejectedValueOnce(new Error('gone'))
    await screen.findByText('Calculator')
    fireEvent.click(screen.getAllByRole('button', { name: en.appRefresh })[0]!)
    await act(async () => { await Promise.all(runs) })
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('switches a connected app off and disconnects it', async () => {
    const { face, runs } = mount()
    await screen.findByText('Calculator')
    fireEvent.click(screen.getByRole('switch', { name: 'Offer Excel to agents' }))
    fireEvent.click(screen.getAllByRole('button', { name: en.appRemove })[1]!)
    await act(async () => { await Promise.all(runs) })
    expect(face.setApp).toHaveBeenCalledWith('excel', false)
    expect(face.removeApp).toHaveBeenCalledWith('bare')
  })

  it('narrows the installed list by the page search and reads it again on request', async () => {
    const { face, view, props } = mount({ needle: 'excel' })
    await screen.findByText('C:/Office/EXCEL.EXE')
    expect(screen.queryByText('Calculator')).toBeNull()
    view.rerender(<AppsPage {...props} needle="microsoft" />)
    expect(screen.getByText('Calculator')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.appListRefresh }))
    expect(screen.getByText(en.appLoading)).toBeTruthy()
    await waitFor(() => { expect(face.installedApps).toHaveBeenLastCalledWith(true) })
    await screen.findByText('Calculator')
  })

  it('says when no apps are installed, and shows a listing that failed', async () => {
    const empty = mount({ rows: [] })
    empty.face.installedApps.mockResolvedValue([])
    fireEvent.click(await screen.findByRole('button', { name: en.appListRefresh }))
    expect(await screen.findByText(en.appNone)).toBeTruthy()
    expect(screen.queryByText(en.appsConnectedTitle)).toBeNull()
    cleanup()
    const broken = mount({ rows: [] })
    broken.face.installedApps.mockRejectedValue(new Error('PowerShell is missing'))
    fireEvent.click(await screen.findByRole('button', { name: en.appListRefresh }))
    expect((await screen.findByRole('alert')).textContent).toBe('PowerShell is missing')
    expect(screen.queryByText(en.appLoading)).toBeNull()
  })
})
