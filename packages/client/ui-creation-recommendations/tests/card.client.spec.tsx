// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { brandString } from '@hackdevcode/dsh-brand'
import type { ActionCardId } from '@hackdevcode/dsh-action-cards/types'
import type { SessionId } from '@hackdevcode/dsh-session/types'
import { createSnapshotStore } from '@hackdevcode/dsh-client-store'
import { FoldedText } from '@hackdevcode/dsh-client-ui-action-cards/src/client/Card.tsx'
import type { ActionCardFields, ActionCardResult } from '@hackdevcode/dsh-action-cards/types'
import { PageCardBody, type PageCardProps } from '../src/client/Card.tsx'
import { makeTranslate } from '@hackdevcode/dsh-client-test-runtime'
import { en } from '../src/client/locales.ts'
// English is the only product language; every other locale resolves to it.
const zh = en

afterEach(() => { cleanup(); vi.restoreAllMocks() })
const cardId = brandString<ActionCardId>('creation-1')
const ACTION = 'create_personalized_page'
type Act = (verb: string, payload?: ActionCardFields) => Promise<ActionCardResult | undefined>

function props(decision?: { phase: string; data?: ActionCardFields }, chinese = true, details: ActionCardFields = { slot: 'sidebar-right' }): PageCardProps & { act: ReturnType<typeof vi.fn<Act>> } {
  const proposal = { cardId, turn: 1, action: ACTION, title: 'Counter', brief: 'Keep my task count visible.', details }
  return { proposal, decision: decision === undefined ? undefined : { cardId, action: ACTION, ...decision },
    sessionId: brandString<SessionId>('session-1'), summary: <><strong>{proposal.title}</strong><p>{proposal.brief}</p></>,
    fallback: <p>frame fallback</p>, Folded: FoldedText, act: vi.fn<Act>(async () => ({ status: 'accepted' })), infoDismissed: createSnapshotStore(true),
    t: makeTranslate(chinese ? zh : en) }
}

it('starts with the recommended location, lets the user change it, and starts only on Create', async () => {
  const value = props()
  render(<PageCardBody {...value} />)
  expect(screen.getByText('Counter')).toBeTruthy()
  const location = screen.getByRole('button', { name: 'Add to: Right sidebar' })
  expect(screen.queryByRole('menu')).toBeNull()
  fireEvent.click(location)
  expect(screen.getAllByRole('menuitem')).toHaveLength(4)
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
  expect(screen.queryByRole('menu')).toBeNull()
  fireEvent.click(location)
  fireEvent.click(screen.getByRole('menuitem', { name: /Session tab/ }))
  expect(screen.queryByRole('menu')).toBeNull()
  expect(value.act).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Create' }))
  await waitFor(() => { expect(value.act).toHaveBeenCalledExactlyOnceWith('create', { slot: 'page' }) })
})

it('requires a written location, preserves its draft, and passes only the chosen location on Create', async () => {
  const value = props()
  const { rerender } = render(<PageCardBody {...value} />)
  fireEvent.click(screen.getByRole('button', { name: 'Add to: Right sidebar' }))
  fireEvent.click(screen.getByRole('menuitem', { name: /Write your own/ }))
  const input = screen.getByRole('textbox', { name: zh.customLabel })
  expect(screen.getByRole('button', { name: 'Create' }).hasAttribute('disabled')).toBe(true)
  fireEvent.change(input, { target: { value: '  \u5de6\u4fa7\u5165\u53e3\u6253\u5f00\u5168\u5c4f\u65e5\u5386  ' } })
  expect(value.act).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Create' }))
  await waitFor(() => { expect(value.act).toHaveBeenCalledWith('create', { slot: 'sidebar-right', customLocation: '\u5de6\u4fa7\u5165\u53e3\u6253\u5f00\u5168\u5c4f\u65e5\u5386' }) })
  rerender(<PageCardBody {...value} />)
  fireEvent.click(screen.getByRole('button', { name: 'Add to: Write your own' }))
  fireEvent.click(screen.getByRole('menuitem', { name: /Global page/ }))
  expect(screen.queryByRole('textbox')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Create' }))
  await waitFor(() => { expect(value.act).toHaveBeenLastCalledWith('create', { slot: 'sidebar-left' }) })
  fireEvent.click(screen.getByRole('button', { name: 'Add to: Global page' }))
  fireEvent.click(screen.getByRole('menuitem', { name: /Write your own/ }))
  expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('  \u5de6\u4fa7\u5165\u53e3\u6253\u5f00\u5168\u5c4f\u65e5\u5386  ')
})

it('shows the recorded placement once settled, not the location picked before the decision', () => {
  const value = props(undefined, false)
  const { rerender } = render(<PageCardBody {...value} />)
  fireEvent.click(screen.getByRole('button', { name: 'Add to: Right sidebar' }))
  fireEvent.click(screen.getByRole('menuitem', { name: /Write your own/ }))
  fireEvent.change(screen.getByRole('textbox', { name: en.customLabel }), { target: { value: 'Next to the composer' } })
  rerender(<PageCardBody {...props({ phase: 'dismissed', data: { slot: 'sidebar-right' } }, false)} />)
  expect(screen.getByText('Add to · Right sidebar')).toBeTruthy()
  expect(screen.queryByText(/Next to the composer/)).toBeNull()
})

it('restores a written location after cancellation and preserves it on retry', async () => {
  const value = props({ phase: 'cancelled', data: { slot: 'page', customLocation: '\u53f3\u4fa7\u67e5\u770b\u5f53\u524d\u4f1a\u8bdd\u7684 Context' } })
  const { rerender } = render(<PageCardBody {...value} />)
  expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('\u53f3\u4fa7\u67e5\u770b\u5f53\u524d\u4f1a\u8bdd\u7684 Context')
  fireEvent.click(screen.getByRole('button', { name: 'Create again' }))
  await waitFor(() => { expect(value.act).toHaveBeenCalledWith('create', { slot: 'page', customLocation: '\u53f3\u4fa7\u67e5\u770b\u5f53\u524d\u4f1a\u8bdd\u7684 Context' }) })
  rerender(<PageCardBody {...props({ phase: 'installed', data: { slot: 'page', customLocation: '\u53f3\u4fa7\u67e5\u770b\u5f53\u524d\u4f1a\u8bdd\u7684 Context' } })} />)
  expect(screen.getByText('Add to · \u53f3\u4fa7\u67e5\u770b\u5f53\u524d\u4f1a\u8bdd\u7684 Context')).toBeTruthy()
})

it('opens the cost notice until dismissed, remembers dismissal, and allows reopening', () => {
  const value = props()
  value.infoDismissed.set(false)
  const first = render(<PageCardBody {...value} />)
  expect(screen.getByRole('note').textContent).toContain(zh.creationCost)
  fireEvent.click(screen.getByRole('button', { name: zh.creationInfo }))
  expect(value.infoDismissed.getSnapshot()).toBe(true)
  expect(screen.queryByRole('note')).toBeNull()
  first.unmount()
  render(<PageCardBody {...value} />)
  expect(screen.queryByRole('note')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: zh.creationInfo }))
  expect(screen.getByRole('note').textContent).toContain(zh.creationBackground)
  expect(value.act).not.toHaveBeenCalled()
})

it('disables pending decisions, labels only a pending Create as starting, and supports dismissal without starting a child', async () => {
  const value = props()
  value.infoDismissed.set(false)
  const dismissal = Promise.withResolvers<ActionCardResult | undefined>()
  const creation = Promise.withResolvers<ActionCardResult | undefined>()
  value.act.mockReturnValueOnce(dismissal.promise).mockReturnValueOnce(creation.promise)
  render(<PageCardBody {...value} />)
  fireEvent.click(screen.getByRole('button', { name: 'Not now' }))
  expect(value.infoDismissed.getSnapshot()).toBe(true)
  expect(screen.getByRole('button', { name: 'Add to: Right sidebar' }).hasAttribute('disabled')).toBe(true)
  expect(screen.getByRole('button', { name: 'Not now' }).hasAttribute('disabled')).toBe(true)
  expect(screen.getByRole('button', { name: 'Create' }).hasAttribute('disabled')).toBe(true)
  expect(screen.queryByRole('button', { name: 'Starting…' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: zh.creationInfo }))
  expect(screen.getByRole('note').textContent).toContain(zh.creationCost)
  expect(value.act).toHaveBeenCalledWith('dismiss', { slot: 'sidebar-right' })
  await act(async () => { dismissal.resolve({ status: 'settled', decision: { cardId, action: ACTION, phase: 'dismissed' } }) })
  fireEvent.click(screen.getByRole('button', { name: 'Create' }))
  expect(screen.getByRole('button', { name: 'Starting…' }).hasAttribute('disabled')).toBe(true)
  expect(screen.getByRole('button', { name: 'Not now' }).hasAttribute('disabled')).toBe(true)
  await act(async () => { creation.resolve({ status: 'accepted' }) })
  expect(screen.getByRole('button', { name: 'Create' }).hasAttribute('disabled')).toBe(false)
})

it.each(['installing', 'dismissed'] as const)('restores %s without repeat actions', (phase) => {
  render(<PageCardBody {...props({ phase, data: { slot: 'sidebar-left' } }, false, { slot: 'sidebar-left' })} />)
  expect(screen.getByRole('status').textContent).toBe(en[phase])
  expect(screen.getAllByRole('button')).toEqual([screen.getByRole('button', { name: en.creationInfo })])
  expect(screen.getByText('Add to · Global page')).toBeTruthy()
})

it.each([true, false])('explains cost and background creation without starting work (Chinese: %s)', (chinese) => {
  const value = props(undefined, chinese)
  const copy = chinese ? zh : en
  render(<PageCardBody {...value} />)
  const button = screen.getByRole('button', { name: copy.creationInfo })
  expect(screen.queryByRole('note')).toBeNull()
  expect(button.getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(button)
  const note = screen.getByRole('note')
  expect(note.id).toBe(button.getAttribute('aria-controls'))
  expect(button.getAttribute('aria-expanded')).toBe('true')
  expect(note.textContent).toContain(copy.creationMethod)
  expect(note.textContent).toContain(copy.creationCost)
  expect(note.textContent).toContain(copy.creationBackground)
  expect(screen.getByRole('button', { name: copy.create }).hasAttribute('disabled')).toBe(false)
  fireEvent.click(button)
  expect(screen.queryByRole('note')).toBeNull()
  expect(value.act).not.toHaveBeenCalled()
})

it('offers cancellation beside the location during generation, then waits for cleanup before retrying', async () => {
  const value = props({ phase: 'creating', data: { slot: 'page', bundleName: '@dsh-local/view-fixture' } })
  const pending = Promise.withResolvers<ActionCardResult | undefined>()
  value.act.mockImplementation(() => pending.promise)
  const { rerender } = render(<PageCardBody {...value} />)
  expect(screen.queryByText(zh.sourceRetained)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: zh.creationInfo }))
  expect(screen.getByText(zh.sourceRetained)).toBeTruthy()
  const cancel = screen.getByRole('button', { name: 'Cancel creation' })
  expect(cancel.parentElement).toBe(screen.getByText(`${zh.location} · ${zh.page}`).parentElement)
  fireEvent.click(cancel)
  expect(value.act).toHaveBeenCalledWith('cancel', undefined)
  expect(screen.getByRole('button', { name: 'Cancelling…' }).hasAttribute('disabled')).toBe(true)
  expect(screen.queryByRole('button', { name: 'Create again' })).toBeNull()
  await act(async () => { pending.resolve({ status: 'accepted' }) })
  rerender(<PageCardBody {...props({ phase: 'cancelled', data: { slot: 'page' } })} />)
  expect(screen.getByRole('button', { name: 'Create again' })).toBeTruthy()
  rerender(<PageCardBody {...props({ phase: 'installing', data: { slot: 'page' } })} />)
  expect(screen.getByRole('status').textContent).toBe(zh.installing)
  expect(screen.queryByRole('button', { name: 'Cancel creation' })).toBeNull()
})

it.each(['failed', 'interrupted', 'cancelled', 'unconfirmed'] as const)('offers an explicit retry after %s', async (phase) => {
  const value = props({ phase, data: { slot: 'page' } })
  render(<PageCardBody {...value} />)
  fireEvent.click(screen.getByRole('button', { name: 'Create again' }))
  await waitFor(() => { expect(value.act).toHaveBeenCalledWith('create', { slot: 'page' }) })
})

it('offers only Undo, beside the location, on installed and earlier kept plugins, with the actual application outcome', async () => {
  const value = props({ phase: 'installed', data: { slot: 'page', application: 'applied' } })
  const { rerender } = render(<PageCardBody {...value} />)
  expect(screen.getAllByRole('status')).toHaveLength(1)
  const undo = screen.getByRole('button', { name: zh.undo })
  expect(screen.getAllByRole('button')).toEqual([screen.getByRole('button', { name: zh.creationInfo }), undo])
  expect(undo.parentElement).toBe(screen.getByText(`${zh.location} · ${zh.page}`).parentElement)
  fireEvent.click(undo)
  await waitFor(() => { expect(value.act).toHaveBeenCalledWith('undo', undefined) })
  const kept = props({ phase: 'kept', data: { slot: 'page', application: 'restart-required' } })
  rerender(<PageCardBody {...kept} />)
  expect(screen.getByText(zh['restart-required'])).toBeTruthy()
  expect(screen.getAllByRole('button')).toEqual([screen.getByRole('button', { name: zh.creationInfo }), screen.getByRole('button', { name: zh.undo })])
  fireEvent.click(screen.getByRole('button', { name: zh.undo }))
  await waitFor(() => { expect(kept.act).toHaveBeenCalledWith('undo', undefined) })
})

it('offers only Restore on a removed card, labels it while pending and explains missing page files', async () => {
  const value = props({ phase: 'removed', data: { slot: 'page', bundleName: '@dsh-local/view-fixture', application: 'applied' } })
  const pending = Promise.withResolvers<ActionCardResult | undefined>()
  value.act.mockImplementation(() => pending.promise)
  render(<PageCardBody {...value} />)
  expect(screen.getByRole('status').textContent).toBe(zh.removed)
  const restore = screen.getByRole('button', { name: zh.restore })
  expect(screen.getAllByRole('button')).toEqual([screen.getByRole('button', { name: zh.creationInfo }), restore])
  expect(restore.parentElement).toBe(screen.getByText(`${zh.location} · ${zh.page}`).parentElement)
  fireEvent.click(restore)
  expect(value.act).toHaveBeenCalledExactlyOnceWith('restore', undefined)
  expect(screen.getByRole('button', { name: zh.restoring }).hasAttribute('disabled')).toBe(true)
  await act(async () => { pending.resolve({ status: 'refused', reason: 'source-missing' }) })
  expect(screen.getByRole('alert').textContent).toBe(zh['source-missing'])
  expect(screen.getByRole('button', { name: zh.restore }).hasAttribute('disabled')).toBe(false)
})

it.each([
  ['installed', 'failed', zh.applicationFailed],
  ['kept', 'cancelled', zh.applicationCancelled],
  ['removed', 'overridden', zh.overridden],
] as const)('describes a %s receipt whose change ended %s with application copy, not phase copy', (phase, application, text) => {
  render(<PageCardBody {...props({ phase, data: { slot: 'page', application } })} />)
  expect(screen.getAllByRole('status').map(status => status.textContent)).toEqual([zh[phase], text])
})

it('leaves a failed creation to its phase line when the change also failed to apply', () => {
  render(<PageCardBody {...props({ phase: 'failed', data: { slot: 'page', application: 'failed' } })} />)
  expect(screen.getAllByRole('status').map(status => status.textContent)).toEqual([zh.failed])
})

it('keeps uncertain actions recoverable on refusal and connection loss', async () => {
  const value = props()
  value.act.mockResolvedValueOnce({ status: 'refused', reason: 'unavailable' })
    .mockResolvedValueOnce({ status: 'refused', reason: 'read-only' })
    .mockResolvedValueOnce({ status: 'unconfirmed', reason: 'later-reason' })
    .mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('disconnected'))
  render(<PageCardBody {...value} />)
  for (const text of [zh.unavailable, zh['read-only'], zh.unavailable, zh.transport, zh.transport]) {
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(text) })
  }
})

it('shows supplied initial content as folded data below the plan and omits it otherwise', () => {
  const view = render(<PageCardBody {...props()} />)
  expect(screen.queryByText('Starts with')).toBeNull()
  const items = '1. \u5bfc\u51fa\u6210\u529f\n2. \u65ad\u7f51\u63d0\u793a\u6e05\u695a'
  view.rerender(<PageCardBody {...props(undefined, true, { slot: 'sidebar-right', initialContent: items })} />)
  expect(screen.getByText('Starts with')).toBeTruthy()
  expect(screen.getByText(/\u5bfc\u51fa\u6210\u529f/).textContent).toBe(items)
  expect(screen.queryByRole('button', { name: 'View all content' })).toBeNull()
  view.rerender(<PageCardBody {...props(undefined, true, { slot: 'sidebar-right', initialContent: '\u6761'.repeat(131) })} />)
  fireEvent.click(screen.getByRole('button', { name: 'View all content' }))
  expect(screen.getByRole('button', { name: 'Collapse content' }).getAttribute('aria-expanded')).toBe('true')
})

it('shows only the frame fallback for invalid fields and ignores unknown phases and invalid data', () => {
  const invalid = render(<PageCardBody {...props(undefined, true, { slot: 'elsewhere' })} />)
  expect(screen.getByText('frame fallback')).toBeTruthy()
  expect(screen.queryByText('Counter')).toBeNull()
  expect(screen.queryByRole('button')).toBeNull()
  invalid.unmount()
  render(<PageCardBody {...props({ phase: 'archived', data: { slot: 'elsewhere' } }, false)} />)
  expect(screen.queryByRole('status')).toBeNull()
  expect(screen.getByText('Add to · Right sidebar')).toBeTruthy()
})
