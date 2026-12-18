// @vitest-environment jsdom
import { brandString } from '@hackdevcode/dsh-brand'
import type { NodeKey, RenderEntry } from '@hackdevcode/dsh-client-ui-conversation/client'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import {
  CHAT_WINDOW_LIMIT, CHAT_WINDOW_PAGE, chatEntryIdentity, findChatEntryIndex,
  resolveChatWindowRange, useChatWindow,
} from '../src/client/chat/chat-window.ts'

afterEach(() => { cleanup() })

function nodeEntry(key: string, groupPart?: string): RenderEntry {
  return {
    kind: 'node', key: brandString<NodeKey>(key),
    ...(groupPart === undefined ? {} : { groupPart }),
  }
}

function entries(count: number, prefix = 'node', start = 0): RenderEntry[] {
  return Array.from({ length: count }, (_, index) => nodeEntry(`${prefix}:${String(start + index)}`))
}

function Probe({ list, initialKey }: {
  readonly list: readonly RenderEntry[]
  readonly initialKey?: string
}) {
  const window = useChatWindow(list, initialKey)
  const lastVisible = window.visibleEntries.at(-1)
  return (
    <div>
      <output data-range={`${window.range.start},${window.range.end},${window.range.total},${window.range.hiddenEarlier},${window.range.hiddenLater}`} />
      <output data-window-key={window.windowKey} />
      <output data-pending={window.pendingScroll.current?.kind ?? 'none'} />
      <output data-first={window.visibleEntries[0] === undefined ? '' : chatEntryIdentity(window.visibleEntries[0])} />
      <output data-last={lastVisible === undefined ? '' : chatEntryIdentity(lastVisible)} />
      <button type="button" onClick={window.showEarlier}>earlier</button>
      <button type="button" onClick={window.showLater}>later</button>
      <button type="button" onClick={() => { window.revealEntry('node:10') }}>reveal old</button>
      <button type="button" onClick={() => { window.revealEntry('node:299') }}>reveal new</button>
      <button type="button" onClick={window.noteManualHistoryLoad}>note load</button>
      <button type="button" onClick={window.resetTail}>tail</button>
    </div>
  )
}

const readRange = (): string => document.querySelector('[data-range]')?.getAttribute('data-range') ?? ''
const readFirst = (): string => document.querySelector('[data-first]')?.getAttribute('data-first') ?? ''
const readLast = (): string => document.querySelector('[data-last]')?.getAttribute('data-last') ?? ''
const readPending = (): string => document.querySelector('[data-pending]')?.getAttribute('data-pending') ?? ''

it('keeps histories at or below the window limit complete and reveals earlier entries in overlapping pages', () => {
  expect(CHAT_WINDOW_LIMIT).toBe(120)
  expect(CHAT_WINDOW_PAGE).toBe(60)
  const small = entries(12)
  expect(resolveChatWindowRange(small, { kind: 'tail' })).toEqual({
    start: 0, end: 12, total: 12, hiddenEarlier: 0, hiddenLater: 0,
  })
  const list = entries(300)
  render(<Probe list={list} />)
  expect(readRange()).toBe('180,300,300,180,0')
  expect(readFirst()).toBe('node:180')
  expect(readLast()).toBe('node:299')
  fireEvent.click(screen.getByRole('button', { name: 'earlier' }))
  expect(readRange()).toBe('120,240,300,120,60')
  expect(readFirst()).toBe('node:120')
  expect(readLast()).toBe('node:239')
  fireEvent.click(screen.getByRole('button', { name: 'later' }))
  expect(readRange()).toBe('180,300,300,180,0')
  expect(readFirst()).toBe('node:180')
})

it('keeps tail and keyed views on the same entries when older history prepends, and protects the current view', () => {
  const list = entries(300)
  const view = render(<Probe list={list} />)
  const older = entries(100, 'older')
  view.rerender(<Probe list={[...older, ...list]} />)
  expect(readRange()).toBe('280,400,400,280,0')
  expect(readFirst()).toBe('node:180')
  expect(readLast()).toBe('node:299')

  fireEvent.click(screen.getByRole('button', { name: 'earlier' }))
  expect(readFirst()).toBe('node:120')
  view.rerender(<Probe list={[...older, ...list]} />)
  expect(readRange()).toBe('220,340,400,220,60')
  expect(readFirst()).toBe('node:120')
  expect(readLast()).toBe('node:239')
})

it('reveals the new page at the earliest window and on a manual history load', () => {
  const list = entries(300)
  const view = render(<Probe list={list} />)
  fireEvent.click(screen.getByRole('button', { name: 'earlier' }))
  fireEvent.click(screen.getByRole('button', { name: 'earlier' }))
  fireEvent.click(screen.getByRole('button', { name: 'earlier' }))
  expect(readRange()).toBe('0,120,300,0,180')
  const older = entries(100, 'older')
  view.rerender(<Probe list={[...older, ...list]} />)
  expect(readRange()).toBe('0,120,400,0,280')
  expect(readFirst()).toBe('older:0')
  expect(readLast()).toBe('node:19')

  view.unmount()
  const view2 = render(<Probe list={list} />)
  fireEvent.click(screen.getByRole('button', { name: 'note load' }))
  view2.rerender(<Probe list={[...older, ...list]} />)
  expect(readRange()).toBe('0,120,400,0,280')
  expect(readFirst()).toBe('older:0')
  expect(readPending()).toBe('top')
})

it('reveals asked entries, restores the tail, restores a saved anchor, and identifies split entries', () => {
  const list = entries(300)
  const view = render(<Probe list={list} />)
  fireEvent.click(screen.getByRole('button', { name: 'reveal old' }))
  expect(readRange()).toBe('0,120,300,0,180')
  expect(readFirst()).toBe('node:0')
  fireEvent.click(screen.getByRole('button', { name: 'reveal new' }))
  expect(readRange()).toBe('180,300,300,180,0')
  fireEvent.click(screen.getByRole('button', { name: 'reveal old' }))
  fireEvent.click(screen.getByRole('button', { name: 'tail' }))
  expect(readRange()).toBe('180,300,300,180,0')

  view.unmount()
  render(<Probe list={list} initialKey="node:42" />)
  expect(readRange()).toBe('42,162,300,42,138')
  expect(readFirst()).toBe('node:42')

  expect(chatEntryIdentity(nodeEntry('k', 'response'))).toBe('k')
  expect(chatEntryIdentity(nodeEntry('k', 'reasoning'))).toBe('["k","reasoning"]')
  expect(chatEntryIdentity({ kind: 'group', key: brandString('g') } as RenderEntry)).toBe('group:g')
  expect(findChatEntryIndex([nodeEntry('k', 'reasoning')], 'k')).toBe(0)
  expect(findChatEntryIndex([nodeEntry('k')], 'missing')).toBe(-1)
})
