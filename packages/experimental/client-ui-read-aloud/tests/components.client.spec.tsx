// @vitest-environment jsdom
/** The message control, the Session notice, and the bundle details with the voice preference as the user sees them. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { MessageId } from '@hackdevcode/dsh-api-remotes/client'
import { createSnapshotStore } from '@hackdevcode/dsh-client-store'
import { bindSnapshotSelector, makeTranslate } from '@hackdevcode/dsh-client-test-runtime'
import type { ReadAloudStatus } from '@hackdevcode/dsh-read-aloud/types'
import type { SessionId } from '@hackdevcode/dsh-session/types'
import { afterEach, expect, it, vi } from 'vitest'
import { ReadAloudAction, type ReadAloudActionProps } from '../src/client/ReadAloudAction.tsx'
import { ReadAloudNotice, type ReadAloudNoticeProps } from '../src/client/ReadAloudNotice.tsx'
import { ReadAloudSettings, type ReadAloudSettingsProps } from '../src/client/ReadAloudSettings.tsx'
import { en } from '../src/client/locales.ts'
// English is the only product language; every other locale resolves to it.
const zh = en
import type { ReaderState } from '../src/client/reader.ts'

afterEach(() => { cleanup(); vi.useRealTimers() })

const sessionId = 's1' as SessionId, messageId = 'm1' as MessageId
const mine = { sessionId, messageId }
const IDLE: ReaderState = { reading: null, notice: null, sample: null, sampleNotice: null }
const SYNTHESIS = { voices: ['stella', 'tide'], voice: 'stella', sampleRate: 24_000 }

function action(access = true) {
  const reader = createSnapshotStore<ReaderState>(IDLE, { flush: 'sync' })
  const status = createSnapshotStore<ReadAloudStatus>({ state: 'ready', synthesis: SYNTHESIS }, { flush: 'sync' })
  const toggle = vi.fn()
  const props = {
    sessionId, messageId, toggle, t: makeTranslate(zh), useAccess: () => access,
    useReader: bindSnapshotSelector(reader), useReadAloudStatus: bindSnapshotSelector(status),
  } as Partial<ReadAloudActionProps> as ReadAloudActionProps
  const view = render(<ReadAloudAction {...props} />)
  return {
    toggle, view,
    read: (state: ReaderState) => { act(() => { reader.set(state) }) },
    report: (state: ReadAloudStatus['state']) => { act(() => { status.set({ state, synthesis: SYNTHESIS }) }) },
  }
}

it('offers a speaker while idle and hands the message to the reader on click', () => {
  const b = action()
  const button = screen.getByRole('button', { name: 'Read aloud' })
  expect(button.dataset['readAloud']).toBe('idle')
  expect(button.hasAttribute('data-action-ongoing')).toBe(false)
  expect(button.querySelector('svg')).not.toBeNull()
  fireEvent.click(button)
  expect(b.toggle).toHaveBeenCalledExactlyOnceWith(messageId)
})

it('shows four bars while loading and a five-bar waveform while playing, both marked as an action in progress', () => {
  const b = action()
  b.read({ ...IDLE, reading: { ...mine, phase: 'loading' } })
  const button = screen.getByRole('button', { name: 'Stop reading' })
  expect([button.dataset['readAloud'], button.getAttribute('data-action-ongoing'), button.querySelectorAll('i').length])
    .toEqual(['loading', '', 4])
  expect(button.querySelector('svg')).toBeNull()
  b.read({ ...IDLE, reading: { ...mine, phase: 'playing' } })
  expect([button.dataset['readAloud'], button.querySelectorAll('i').length]).toEqual(['playing', 5])
  b.read({ ...IDLE, reading: { sessionId, messageId: 'm2' as MessageId, phase: 'playing' } })
  expect(screen.getByRole('button', { name: 'Read aloud' }).dataset['readAloud']).toBe('idle')
  b.read({ ...IDLE, reading: { sessionId: 's2' as SessionId, messageId, phase: 'playing' } })
  expect(screen.getByRole('button', { name: 'Read aloud' }).dataset['readAloud']).toBe('idle')
})

it('hides while a reading cannot start, yet stays while this message is being read', () => {
  const b = action()
  b.report('sign-in-required')
  expect(screen.queryByRole('button')).toBeNull()
  b.report('unavailable')
  expect(screen.queryByRole('button')).toBeNull()
  b.read({ ...IDLE, reading: { ...mine, phase: 'playing' } })
  expect(screen.getByRole('button', { name: 'Stop reading' })).toBeTruthy()
  cleanup()
  action(false)
  expect(screen.queryByRole('button')).toBeNull()
})

function notice(initial: ReaderState = IDLE) {
  const reader = createSnapshotStore<ReaderState>(initial, { flush: 'sync' })
  const leave = vi.fn(), dismissNotice = vi.fn()
  const useReader = bindSnapshotSelector(reader)
  const partial: Partial<ReadAloudNoticeProps> = { sessionId, leave, dismissNotice, t: makeTranslate(zh), useReader }
  const props = partial as ReadAloudNoticeProps
  const view = render(<div data-composer-card=""><ReadAloudNotice {...props} /></div>)
  return { leave, dismissNotice, view, publish: (state: ReaderState) => { act(() => { reader.set(state) }) } }
}

it('shows the notice of its own Session as a toast and retires it after it faded', () => {
  vi.useFakeTimers()
  const b = notice()
  expect(screen.queryByRole('alert')).toBeNull()
  b.publish({ ...IDLE, notice: { sessionId: 's2' as SessionId, messageId, seq: 1, kind: 'failed' } })
  expect(screen.queryByRole('alert')).toBeNull()
  b.publish({ ...IDLE, notice: { ...mine, seq: 2, kind: 'no-text' } })
  expect(screen.getByRole('alert').textContent).toBe('This reply has no text to read aloud')
  act(() => { vi.advanceTimersByTime(6999) })
  expect(b.dismissNotice).not.toHaveBeenCalled()
  act(() => { vi.advanceTimersByTime(1) })
  expect(b.dismissNotice).toHaveBeenCalledExactlyOnceWith(2)
})

it('has a sentence for every notice kind and ends the Session reading when it leaves the screen', () => {
  const b = notice()
  const kinds = ['failed', 'rate-limited', 'service-unavailable', 'timeout', 'service-error', 'sign-in-required', 'api-key-invalid',
    'quota-exceeded', 'text-rejected'] as const
  for (const [index, kind] of kinds.entries()) {
    b.publish({ ...IDLE, notice: { ...mine, seq: index + 1, kind } })
    expect(screen.getByRole('alert').textContent).toBe(zh[`notice.${kind}`])
  }
  expect(b.leave).not.toHaveBeenCalled()
  b.view.unmount()
  expect(b.leave).toHaveBeenCalledOnce()
})

function settings(
  initial: ReadAloudStatus,
  account = true,
  configureLanguageVoices?: ReadAloudSettingsProps['configureLanguageVoices'],
) {
  const status = createSnapshotStore<ReadAloudStatus>(initial, { flush: 'sync' })
  const reader = createSnapshotStore<ReaderState>(IDLE, { flush: 'sync' })
  const signIn = vi.fn(), toggleSample = vi.fn(), stopSample = vi.fn(), dismissSampleNotice = vi.fn()
  let settle = Promise.withResolvers<undefined>()
  const configure = vi.fn(() => { settle = Promise.withResolvers<undefined>(); return settle.promise.then(() => {}) })
  const props: ReadAloudSettingsProps = {
    signIn, configure, configureLanguageVoices, toggleSample, stopSample, dismissSampleNotice, t: makeTranslate(zh),
    useReadAloudStatus: bindSnapshotSelector(status), useReader: bindSnapshotSelector(reader),
    useAccountSignIn: bindSnapshotSelector(createSnapshotStore(account, { flush: 'sync' })),
  }
  const view = render(<ReadAloudSettings {...props} />)
  return {
    signIn, configure, toggleSample, stopSample, dismissSampleNotice, view,
    report: (next: ReadAloudStatus) => { act(() => { status.set(next) }) },
    read: (next: ReaderState) => { act(() => { reader.set(next) }) },
    saved: async () => { await act(async () => { settle.resolve(undefined); await settle.promise }) },
    refused: async () => { await act(async () => { settle.reject(new Error('Host unreachable')); await settle.promise.catch(() => {}) }) },
  }
}

it('states the local synthesis, pacing, and supported languages when reading is available', () => {
  settings({ state: 'ready', synthesis: SYNTHESIS })
  expect(screen.getByText(zh['settings.billing'])).toBeTruthy()
  expect(screen.getByText(zh['settings.languages'])).toBeTruthy()
  expect(zh['settings.billing']).toContain('run locally on this device')
  expect(zh['settings.languages']).toContain('English, Hindi, and Nepali')
  expect(screen.queryByRole('link')).toBeNull()
  expect(screen.queryByRole('status')).toBeNull()
})

it('explains a hidden control and offers sign-in only while the account entry exists', () => {
  const signedOut = settings({ state: 'sign-in-required', synthesis: SYNTHESIS })
  expect(screen.getByRole('status').textContent).toContain(zh['settings.signInRequired'])
  fireEvent.click(screen.getByRole('button', { name: 'Sign in to DeepSeek' }))
  expect(signedOut.signIn).toHaveBeenCalledOnce()
  // The voice can be chosen before a credential exists; hearing it cannot.
  expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Voice' }).disabled).toBe(false)
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Listen' }).disabled).toBe(true)
  cleanup()
  settings({ state: 'sign-in-required', synthesis: SYNTHESIS }, false)
  expect(screen.queryByRole('button', { name: 'Sign in to DeepSeek' })).toBeNull()
  cleanup()
  settings({ state: 'unavailable' })
  expect(screen.getByRole('status').textContent).toBe(zh['settings.unavailable'])
  expect(screen.queryByRole('button')).toBeNull()
  expect(screen.queryByRole('combobox')).toBeNull()
})

it('lists the voices by name, saves a choice, and says when a choice was not saved', async () => {
  const b = settings({ state: 'ready', synthesis: { ...SYNTHESIS, voices: ['stella', 'tide', 'nova'] } })
  const select = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Voice' })
  expect([...select.options].map(option => [option.value, option.textContent])).toEqual([
    ['stella', 'Stella (female)'], ['tide', 'Tide (male)'], ['nova', 'nova'],
  ])
  expect(select.value).toBe('stella')
  fireEvent.change(select, { target: { value: 'tide' } })
  expect(b.configure).toHaveBeenCalledExactlyOnceWith('tide')
  expect(select.disabled).toBe(true)
  await b.saved()
  expect(select.disabled).toBe(false)
  expect(screen.queryByRole('alert')).toBeNull()
  // The Host reports the saved voice; the field shows what the Host holds.
  b.report({ state: 'ready', synthesis: { ...SYNTHESIS, voice: 'tide' } })
  expect(select.value).toBe('tide')
  fireEvent.change(select, { target: { value: 'stella' } })
  await b.refused()
  expect(screen.getByRole('alert').textContent).toBe('The voice was not saved. Try again in a moment')
  expect([select.disabled, select.value]).toEqual([false, 'tide'])
  fireEvent.change(select, { target: { value: 'stella' } })
  expect(screen.queryByRole('alert')).toBeNull()
  await b.saved()
})

it('auditions the saved voice with the three states of the control and stops when the details leave the screen', () => {
  const b = settings({ state: 'ready', synthesis: SYNTHESIS })
  const button = screen.getByRole('button', { name: 'Listen' })
  expect(button.dataset['readAloud']).toBe('idle')
  fireEvent.click(button)
  expect(b.toggleSample).toHaveBeenCalledExactlyOnceWith({ voice: 'stella', language: 'en', sampleRate: 24_000 })
  b.read({ ...IDLE, sample: { voice: 'stella', phase: 'loading' } })
  expect([button.getAttribute('aria-label'), button.dataset['readAloud'], button.querySelectorAll('i').length]).toEqual(['Stop', 'loading', 4])
  b.read({ ...IDLE, sample: { voice: 'stella', phase: 'playing' } })
  expect([button.dataset['readAloud'], button.querySelectorAll('i').length]).toEqual(['playing', 5])
  expect(b.stopSample).not.toHaveBeenCalled()
  b.view.unmount()
  expect(b.stopSample).toHaveBeenCalledOnce()
})

it('shows the busy state only on the control whose voice is being auditioned', () => {
  const synthesis = {
    ...SYNTHESIS,
    allVoices: ['hi_IN-rohan-medium', 'ne_NP-google-medium'],
    voiceByLanguage: { hi: 'hi_IN-rohan-medium', ne: 'ne_NP-google-medium' },
  }
  const b = settings({ state: 'ready', synthesis }, true, vi.fn())
  const [main, hindi, nepali] = screen.getAllByRole('button', { name: 'Listen' })
  expect([main!.dataset['readAloud'], hindi!.dataset['readAloud'], nepali!.dataset['readAloud']])
    .toEqual(['idle', 'idle', 'idle'])
  b.read({ ...IDLE, sample: { voice: 'hi_IN-rohan-medium', phase: 'loading' } })
  expect([main!.dataset['readAloud'], hindi!.dataset['readAloud'], nepali!.dataset['readAloud']])
    .toEqual(['idle', 'loading', 'idle'])
  expect([main!.getAttribute('aria-label'), hindi!.getAttribute('aria-label'), nepali!.getAttribute('aria-label')])
    .toEqual(['Listen', 'Stop', 'Listen'])
  b.read({ ...IDLE, sample: { voice: 'stella', phase: 'playing' } })
  expect([main!.dataset['readAloud'], hindi!.dataset['readAloud'], nepali!.dataset['readAloud']])
    .toEqual(['playing', 'idle', 'idle'])
})

it('reports an audition failure as a toast that names what to check and retires it after it faded', () => {
  vi.useFakeTimers()
  const b = settings({ state: 'ready', synthesis: SYNTHESIS })
  expect(screen.queryByRole('alert')).toBeNull()
  for (const [index, kind] of (['sign-in-required', 'api-key-invalid', 'quota-exceeded'] as const).entries()) {
    b.read({ ...IDLE, sampleNotice: { seq: index + 1, kind } })
    expect(screen.getByRole('alert').textContent).toBe(zh['sample.credential'])
  }
  for (const [index, kind] of (['failed', 'rate-limited', 'service-unavailable', 'timeout', 'service-error', 'text-rejected'] as const).entries()) {
    b.read({ ...IDLE, sampleNotice: { seq: index + 4, kind } })
    expect(screen.getByRole('alert').textContent).toBe(zh['sample.unavailable'])
  }
  act(() => { vi.advanceTimersByTime(6999) })
  expect(b.dismissSampleNotice).not.toHaveBeenCalled()
  act(() => { vi.advanceTimersByTime(1) })
  expect(b.dismissSampleNotice).toHaveBeenCalledExactlyOnceWith(9)
})
