// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { SudoCheckResult, SudoStatus } from '@hackdevcode/dsh-shell-sudo/types'
import type { GlobalStandardProps, PropsLocale } from '@hackdevcode/dsh-client-ui-slots/client'
import { createSnapshotStore } from '@hackdevcode/dsh-client-store'
import { allowAllAccess, bindSnapshotSelector, contextMenuHook, responsiveHooks, themeHooks } from '@hackdevcode/dsh-client-test-runtime'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { CustomInstructionsRow } from '../src/client/CustomInstructionsRow.tsx'
import { SudoPasswordRow } from '../src/client/SudoPasswordRow.tsx'
import { apply } from '../src/client/index.ts'
import { clientPlatform } from '../src/client/sudo-platform.ts'
import { en } from '../src/client/locales.ts'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

const t = ((key: string, params?: Record<string, string>) => {
  const text = (en as Record<string, string>)[key] ?? key
  return Object.entries(params ?? {}).reduce((result, [name, value]) => result.replaceAll(`{${name}}`, value), text)
}) as PropsLocale<'settings'>['t']

const useResource = (() => ({ status: 'none' as const, value: undefined, failure: undefined, reload: () => {} })) as GlobalStandardProps['useResource']
const usePanelInfo: GlobalStandardProps['usePanelInfo'] = selector => selector({ activePanelId: null })
const unusedHook = (() => { throw new Error('unused by the General row fixtures') }) as never
const kit = {
  useSessions: unusedHook, useSessionStatus: unusedHook, usePanelInfo, useSessionRetainInfo: () => undefined,
  useResource, useWorkspaces: unusedHook, ...allowAllAccess, useContextMenu: contextMenuHook(),
  ...responsiveHooks(), ...themeHooks(),
}

describe('General rows layout', () => {
  it('pins the instructions actions to the scrolling options viewport bottom on the card surface', () => {
    const stylesheet = readFileSync(resolve(import.meta.dirname, '../src/client/CustomInstructionsRow.module.css'), 'utf8')
    const footer = /\.footer\s*\{([^}]*)\}/.exec(stylesheet)?.[1] ?? ''
    expect(footer).toMatch(/position:\s*sticky;/)
    expect(footer).toMatch(/bottom:\s*0;/)
    expect(footer).toMatch(/z-index:\s*1;/)
    expect(footer).toMatch(/background:\s*var\(--dsw-alias-settings-card-fill\);/)
    expect(footer).toMatch(/padding:\s*8px 0 10px;/)
    expect(stylesheet.match(/\.footer\s*\{/g)).toHaveLength(1)
    const root = readFileSync(resolve(import.meta.dirname, '../src/client/SettingsRoot.module.css'), 'utf8')
    expect(root).toMatch(/\.options\s*\{[^}]*padding:\s*4px 28px 0;/)
    expect(root).toMatch(/\.options::after\s*\{[^}]*height:\s*28px;/)
    expect(root).toMatch(/\.options\s*\{[^}]*padding:\s*0 16px 0;/)
    expect(root).toMatch(/\.options::after\s*\{[^}]*height:\s*24px;/)
  })
})

describe('CustomInstructionsRow', () => {
  it('counts the limit, saves a trimmed draft, and restores accepted text on discard', async () => {
    const store = createSnapshotStore('abc')
    const save = vi.fn(async (text: string) => {
      store.set(text)
      return true
    })
    render(<CustomInstructionsRow {...kit} t={t} useCustomInstructions={bindSnapshotSelector(store)} limit={8} save={save} />)
    const textarea = screen.getByRole<HTMLTextAreaElement>('textbox', { name: en['customInstructions.title'] })
    const discard = screen.getByRole<HTMLButtonElement>('button', { name: en['customInstructions.discard'] })
    const saveButton = screen.getByRole<HTMLButtonElement>('button', { name: en['customInstructions.save'] })
    expect(textarea.value).toBe('abc')
    expect(screen.getByText('3 / 8')).toBeTruthy()
    expect(discard.disabled).toBe(true)
    expect(saveButton.disabled).toBe(true)
    fireEvent.change(textarea, { target: { value: 'draft' } })
    expect(screen.getByText('5 / 8')).toBeTruthy()
    expect(discard.disabled).toBe(false)
    expect(saveButton.disabled).toBe(false)
    fireEvent.click(discard)
    expect(textarea.value).toBe('abc')
    expect(screen.getByText('3 / 8')).toBeTruthy()
    // Plain Enter does not save; Ctrl+Enter and Cmd+Enter save the trimmed draft.
    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(save).not.toHaveBeenCalled()
    fireEvent.change(textarea, { target: { value: '  next  ' } })
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true })
    await waitFor(() => { expect(save).toHaveBeenCalledWith('next') })
    await waitFor(() => { expect(screen.getByRole('status').textContent).toBe(en['customInstructions.saved']) })
    expect(textarea.value).toBe('next')
    expect(screen.getByRole('button', { name: en['customInstructions.save'] }).hasAttribute('disabled')).toBe(true)
    // Cmd+Enter reaches the same submit path.
    fireEvent.change(textarea, { target: { value: 'other' } })
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true })
    await waitFor(() => { expect(save).toHaveBeenLastCalledWith('other') })
  })

  it('blocks over-limit drafts and disables the controls while saving', async () => {
    const pending = Promise.withResolvers<boolean>()
    const store = createSnapshotStore('abcdef')
    const save = vi.fn(() => pending.promise)
    render(<CustomInstructionsRow {...kit} t={t} useCustomInstructions={bindSnapshotSelector(store)} limit={5} save={save} />)
    const textarea = screen.getByRole<HTMLTextAreaElement>('textbox', { name: en['customInstructions.title'] })
    const discard = screen.getByRole<HTMLButtonElement>('button', { name: en['customInstructions.discard'] })
    const saveButton = screen.getByRole<HTMLButtonElement>('button', { name: en['customInstructions.save'] })
    expect(screen.getByText('6 / 5')).toBeTruthy()
    expect(saveButton.disabled).toBe(true)
    expect(discard.disabled).toBe(true)
    // Shortening an over-limit accepted value makes the draft saveable.
    fireEvent.change(textarea, { target: { value: 'ok' } })
    expect(saveButton.disabled).toBe(false)
    fireEvent.click(saveButton)
    expect(save).toHaveBeenCalledWith('ok')
    expect(textarea.disabled).toBe(true)
    expect(saveButton.disabled).toBe(true)
    expect(discard.disabled).toBe(true)
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true })
    expect(save).toHaveBeenCalledOnce()
    pending.resolve(false)
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(en['customInstructions.error']) })
    expect(textarea.disabled).toBe(false)
    expect(screen.getByRole('button', { name: en['customInstructions.save'] }).hasAttribute('disabled')).toBe(false)
    // Discard clears the failed status and the draft.
    fireEvent.click(screen.getByRole('button', { name: en['customInstructions.discard'] }))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(textarea.value).toBe('abcdef')
  })

  it('reports a rejected save and clears the failure on the next edit', async () => {
    const store = createSnapshotStore('abc')
    const save = vi.fn(async () => { throw new Error('rejected') })
    render(<CustomInstructionsRow {...kit} t={t} useCustomInstructions={bindSnapshotSelector(store)} limit={5} save={save} />)
    const textarea = screen.getByRole<HTMLTextAreaElement>('textbox', { name: en['customInstructions.title'] })
    fireEvent.change(textarea, { target: { value: 'draft' } })
    fireEvent.click(screen.getByRole('button', { name: en['customInstructions.save'] }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(en['customInstructions.error']) })
    fireEvent.change(textarea, { target: { value: 'again' } })
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('SudoPasswordRow', () => {
  type SudoProps = {
    loadStatus: () => Promise<SudoStatus>
    save: (password: string) => Promise<SudoCheckResult>
    check: () => Promise<SudoCheckResult>
    remove: () => Promise<void>
  }

  function viewSudo(overrides: Partial<SudoProps> = {}) {
    const props: SudoProps = {
      loadStatus: vi.fn(async () => ({ state: 'ready', user: 'raghu' }) satisfies SudoStatus),
      save: vi.fn(async (): Promise<SudoCheckResult> => ({ ok: true })),
      check: vi.fn(async (): Promise<SudoCheckResult> => ({ ok: true })),
      remove: vi.fn(async () => {}),
      ...overrides,
    }
    const result = render(<SudoPasswordRow {...kit} t={t} {...props} />)
    return { ...props, ...result }
  }

  it('renders nothing while loading and explains a machine without sudo', async () => {
    const pending = Promise.withResolvers<SudoStatus>()
    const loadStatus = vi.fn(() => pending.promise)
    viewSudo({ loadStatus })
    expect(screen.queryByText(en['sudo.title'])).toBeNull()
    await act(async () => { pending.resolve({ state: 'no-sudo', user: 'raghu' }) })
    expect(screen.getByText(en['sudo.title'])).toBeTruthy()
    expect(screen.getByText(en['sudo.noSudo'])).toBeTruthy()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('checks, saves, checks again, and removes a password with visible status', async () => {
    const loadStatus = vi.fn()
      .mockResolvedValueOnce({ state: 'unconfigured', user: 'raghu' } satisfies SudoStatus)
      .mockResolvedValue({ state: 'ready', user: 'raghu' } satisfies SudoStatus)
    const save = vi.fn(async (): Promise<SudoCheckResult> => ({ ok: true }))
    const check = vi.fn(async (): Promise<SudoCheckResult> => ({ ok: true }))
    const remove = vi.fn(async () => {})
    viewSudo({ loadStatus, save, check, remove })
    await screen.findByText(en['sudo.state.unconfigured'])
    expect(screen.getByText(en['sudo.description'].replace('{user}', 'raghu'))).toBeTruthy()
    const input = screen.getByLabelText<HTMLInputElement>(en['sudo.inputLabel'])
    expect(input.placeholder).toBe(en['sudo.placeholder'])
    const removeButton = screen.getByRole<HTMLButtonElement>('button', { name: en['sudo.remove'] })
    const checkButton = screen.getByRole<HTMLButtonElement>('button', { name: en['sudo.check'] })
    const saveButton = screen.getByRole<HTMLButtonElement>('button', { name: en['sudo.save'] })
    expect(removeButton.disabled).toBe(true)
    expect(checkButton.disabled).toBe(true)
    expect(saveButton.disabled).toBe(true)
    fireEvent.change(input, { target: { value: 'secret' } })
    expect(saveButton.disabled).toBe(false)
    // The field saves on Enter and clears once sudo accepts it and the reloaded status is ready.
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => { expect(save).toHaveBeenCalledWith('secret') })
    await waitFor(() => { expect(screen.getByText(en['sudo.saved'])).toBeTruthy() })
    await waitFor(() => { expect(screen.getByText(en['sudo.state.ready'])).toBeTruthy() })
    expect(screen.getByLabelText<HTMLInputElement>(en['sudo.inputLabel']).placeholder).toBe(en['sudo.placeholderReplace'])
    expect(screen.getByLabelText<HTMLInputElement>(en['sudo.inputLabel']).value).toBe('')
    expect(removeButton.disabled).toBe(false)
    expect(checkButton.disabled).toBe(false)
    fireEvent.click(checkButton)
    await waitFor(() => { expect(screen.getByText(en['sudo.checked'])).toBeTruthy() })
    fireEvent.click(removeButton)
    await waitFor(() => { expect(screen.getByText(en['sudo.removed'])).toBeTruthy() })
    // Enter on an empty field does nothing.
    fireEvent.keyDown(screen.getByLabelText(en['sudo.inputLabel']), { key: 'Enter' })
    expect(save).toHaveBeenCalledOnce()
  })

  it('shows the rejected state and reports review failures while keeping the draft', async () => {
    const loadStatus = vi.fn(async () => ({ state: 'rejected', user: 'raghu' }) satisfies SudoStatus)
    const save = vi.fn(async (): Promise<SudoCheckResult> => ({ ok: false, reason: 'wrong-password', message: 'sudo refused it' }))
    viewSudo({ loadStatus, save })
    await screen.findByText(en['sudo.state.rejected'])
    const input = screen.getByLabelText<HTMLInputElement>(en['sudo.inputLabel'])
    fireEvent.change(input, { target: { value: 'secret' } })
    fireEvent.click(screen.getByRole('button', { name: en['sudo.save'] }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('sudo refused it') })
    expect(input.value).toBe('secret')
    expect(screen.getByText(en['sudo.state.rejected'])).toBeTruthy()
  })

  it('disables controls while a check is pending and reports thrown failures', async () => {
    const pending = Promise.withResolvers<SudoCheckResult>()
    const loadStatus = vi.fn(async () => ({ state: 'unconfigured', user: 'raghu' }) satisfies SudoStatus)
    const save = vi.fn(() => pending.promise)
    const first = viewSudo({ loadStatus, save })
    await screen.findByText(en['sudo.state.unconfigured'])
    const input = screen.getByLabelText<HTMLInputElement>(en['sudo.inputLabel'])
    fireEvent.change(input, { target: { value: 'secret' } })
    fireEvent.click(screen.getByRole('button', { name: en['sudo.save'] }))
    expect(input.disabled).toBe(true)
    expect(screen.getByText(en['sudo.checking'])).toBeTruthy()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en['sudo.save'] }).disabled).toBe(true)
    await act(async () => { pending.reject(new Error('network down')) })
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('network down') })
    expect(input.disabled).toBe(false)
    first.unmount()
    // A non-Error rejection also surfaces its text, and the remove action rejects the same way.
    const check = vi.fn(async () => { throw 'plain failure' })
    const remove = vi.fn(async () => { throw new Error('remove denied') })
    const saved = vi.fn(async () => ({ state: 'ready', user: 'raghu' }) satisfies SudoStatus)
    viewSudo({ loadStatus: saved, check, remove })
    await screen.findByText(en['sudo.state.ready'])
    fireEvent.click(screen.getByRole('button', { name: en['sudo.check'] }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('plain failure') })
    fireEvent.click(screen.getByRole('button', { name: en['sudo.remove'] }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('remove denied') })
  })

  it('hides the row when the Host does not serve shellSudo', async () => {
    const unavailable = [
      new Error('client api: shellSudo/status failed: transport failure for /api/shellSudo/status: HTTP 404'),
      new Error('client api: Remote method shellSudo/status is no longer mounted'),
    ]
    for (const error of unavailable) {
      const loadStatus = vi.fn(async () => { throw error })
      const view = viewSudo({ loadStatus })
      await waitFor(() => { expect(loadStatus).toHaveBeenCalledOnce() })
      expect(screen.queryByText(en['sudo.title'])).toBeNull()
      view.unmount()
    }
    const plainLoad = vi.fn(async () => { throw 'offline' })
    viewSudo({ loadStatus: plainLoad })
    await waitFor(() => { expect(plainLoad).toHaveBeenCalledOnce() })
    expect(screen.queryByText(en['sudo.title'])).toBeNull()
  })

  it('hides the row when a status reload or action loses the remote after it was visible', async () => {
    const missing = new Error('client api: shellSudo/check failed: transport failure for /api/shellSudo/check: HTTP 404')
    const loadStatus = vi.fn(async () => ({ state: 'ready', user: 'raghu' }) satisfies SudoStatus)
    const check = vi.fn(async () => { throw missing })
    const view = viewSudo({ loadStatus, check })
    await screen.findByText(en['sudo.state.ready'])
    fireEvent.click(screen.getByRole('button', { name: en['sudo.check'] }))
    await waitFor(() => { expect(screen.queryByText(en['sudo.title'])).toBeNull() })
    view.unmount()

    const remove = vi.fn(async () => { throw new Error('client api: shellSudo/forget failed: HTTP 404') })
    const viewTwo = viewSudo({ loadStatus, remove })
    await screen.findByText(en['sudo.state.ready'])
    fireEvent.click(screen.getByRole('button', { name: en['sudo.remove'] }))
    await waitFor(() => { expect(screen.queryByText(en['sudo.title'])).toBeNull() })
    viewTwo.unmount()
  })
})

describe('sudo platform registration', () => {
  const nav = (platform: string): Navigator => ({ platform }) as Navigator
  function doc(platform?: string): Document {
    const parsed = document.implementation.createHTMLDocument('')
    if (platform !== undefined) parsed.documentElement.dataset.platform = platform
    return parsed
  }

  it.each([
    ['MacIntel', 'macos'],
    ['iPhone', 'macos'],
    ['Win32', 'windows'],
    ['Linux x86_64', 'linux'],
    ['', 'linux'],
  ] as const)('maps navigator platform %s to %s', (platform, expected) => {
    expect(clientPlatform(doc(), nav(platform))).toBe(expected)
  })

  it('prefers the desktop preload marker over the browser platform', () => {
    expect(clientPlatform(doc('darwin'), nav('Linux x86_64'))).toBe('macos')
    expect(clientPlatform(doc('win32'), nav('MacIntel'))).toBe('windows')
  })

  function fakeContext() {
    const inject = vi.fn()
    const instructions = createSnapshotStore<{ customInstructions?: string }>({})
    const slots = {
      inject: vi.fn(),
      register: vi.fn(),
      registerFactory: vi.fn(),
    }
    const connection = { state: createSnapshotStore<'connected'>('connected'), reconnect: vi.fn() }
    const ctx = {
      slots,
      configForms: {
        get: vi.fn(() => instructions),
        developerTools: { enabled: createSnapshotStore(false) },
        whileServed: vi.fn(),
      },
      effect: vi.fn(),
      locale: {
        register: vi.fn(),
        bind: vi.fn(() => (key: string) => key),
        getSnapshot: () => ({ revision: 0 }),
        subscribe: () => () => {},
      },
      get: vi.fn((name: string) => name === 'connection' ? connection : undefined),
      remote: { $host: { isLoopback: false } },
      remoteAccess: { whenAccess: vi.fn() },
      layout: { selectPanel: vi.fn() },
      shortcuts: { register: vi.fn(() => () => {}), catalog: createSnapshotStore([]) },
      modules: { entries: {} },
      inject,
    }
    // The fixture supplies only the context surface apply reads during registration.
    return { ctx: ctx as never, inject }
  }

  it.each([
    ['Win32', false],
    ['MacIntel', false],
    ['Linux x86_64', true],
    ['', true],
  ] as const)('registers the sudo row only on Linux devices (%s)', (platform, expected) => {
    const spy = vi.spyOn(Navigator.prototype, 'platform', 'get').mockReturnValue(platform)
    onTestFinished(() => { spy.mockRestore() })
    const { ctx, inject } = fakeContext()
    apply(ctx)
    if (expected) {
      expect(inject).toHaveBeenCalledTimes(1)
      expect(inject).toHaveBeenCalledWith(['remote.shellSudo'], expect.any(Function))
    } else {
      expect(inject).not.toHaveBeenCalled()
    }
  })
})
