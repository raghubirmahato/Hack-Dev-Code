import { describe, expect, it } from 'vitest'
import { SessionSeq } from '@hackdevcode/dsh-session/types'
import type { TurnLocation } from '@hackdevcode/dsh-client-ui-conversation/client'
import { PartialArguments } from '@hackdevcode/dsh-util-values'
import type { ChatNode } from '../src/client/contract/chat-nodes.ts'
import type { ChatLocationNodeIndex, ChatNodeStore } from '../src/client/contract/snapshot.ts'
import {
  turnNavigationEntry, turnNavigationItem, updateTurnNavigationEntry,
} from '../src/client/conversation-nodes/turn-navigation.ts'

const turn: TurnLocation = {
  turn: 1, status: 'open', steps: [], end: undefined,
  start: { type: 'turn/start', seq: SessionSeq(1), time: 1, data: { turn: 1 } },
  data: { get: () => undefined, source: () => ({ getSnapshot: () => undefined, subscribe: () => () => {} }) },
}

function userNode(seq: number, text: string): ChatNode<'user'> {
  return {
    key: `user:${seq}`, id: `user:${seq}`, kind: 'user', target: 'chat', anchorSeq: seq,
    location: { kind: 'turn', turn }, visibility: 'visible',
    data: { kind: 'user', seq, time: seq, content: [{ type: 'text', text }], source: null },
  }
}

function assistantNode(key: string, seq: number, text: string): ChatNode<'assistant-step'> {
  return {
    key, id: key, kind: 'assistant-step', target: 'chat', anchorSeq: seq,
    location: { kind: 'turn', turn }, visibility: 'visible',
    data: {
      status: 'running', turn: 1, step: 1, time: seq,
      blocks: text === '' ? [] : [{ kind: 'text', text }],
    },
  }
}

function toolNode(key: string, seq: number): ChatNode<'tool-call'> {
  return {
    key, id: key, kind: 'tool-call', target: 'chat', anchorSeq: seq,
    location: { kind: 'turn', turn }, visibility: 'visible',
    data: {
      root: {
        phase: 'start', args: PartialArguments.fromText('{"command":"pwd"}'), callId: key, name: 'bash',
        argsRaw: '{"command":"pwd"}', turn: 1, step: 1, time: seq, subCalls: [],
      },
    },
  }
}

function countingStore(nodes: readonly ChatNode[]) {
  const byKey = new Map(nodes.map(node => [node.key, node]))
  let reads = 0
  const store: ChatNodeStore = {
    get: (key) => {
      reads += 1
      return byKey.get(key)
    },
    source: () => ({ getSnapshot: () => undefined, subscribe: () => () => {} }),
    bottomSource: () => ({ getSnapshot: () => false, subscribe: () => () => {} }),
    turnDataSource: () => ({ getSnapshot: () => [], subscribe: () => () => {} }),
    processSource: () => ({ getSnapshot: () => undefined, subscribe: () => () => {} }),
    values: () => [...byKey.values()],
  }
  return {
    store,
    reads: () => reads,
    reset: () => { reads = 0 },
    set: (node: ChatNode) => { byKey.set(node.key, node) },
  }
}

function countingLocations(keys: readonly string[]) {
  let scans = 0
  const index: ChatLocationNodeIndex = {
    getTurn: (number) => {
      scans += 1
      return number === 1 ? keys : []
    },
    getStep: () => [],
  }
  return { index, scans: () => scans, reset: () => { scans = 0 } }
}

describe('Turn navigation preview cache', () => {
  const user = userNode(1, 'ask a question')
  const first = assistantNode('assistant:1', 2, 'first answer')
  const tools = Array.from({ length: 40 }, (_, index) => toolNode(`tool:${index}`, index + 3))
  const last = assistantNode('assistant:2', 50, '')
  const keys = [user.key, first.key, ...tools.map(node => node.key), last.key]

  function setup(lastText = '') {
    const store = countingStore([user, first, ...tools, assistantNode(last.key, last.anchorSeq, lastText)])
    const locations = countingLocations(keys)
    const entry = turnNavigationEntry(1, locations.index, store.store)
    if (entry === undefined) throw new Error('missing Turn navigation entry')
    return { store, locations, entry }
  }

  it('exposes the same item as turnNavigationItem while remembering preview sources', () => {
    const { store, locations, entry } = setup()
    expect(entry.item).toEqual({
      turn: 1, anchorKey: user.key, prompt: 'ask a question', response: 'first answer',
    })
    expect(entry.userKey).toBe(user.key)
    expect(entry.responseKey).toBe(first.key)
    expect(turnNavigationItem(1, locations.index, store.store)).toEqual(entry.item)
  })

  it('updates a streaming response from the changed node without rescanning the Turn', () => {
    const { store, locations, entry } = setup()
    store.reset()
    locations.reset()
    const updated = { ...first, data: { ...first.data, blocks: [{ kind: 'text' as const, text: 'first answer, longer' }] } }
    const next = updateTurnNavigationEntry(entry, [updated], locations.index, store.store)
    expect(next).not.toBe(entry)
    expect(next.item).toEqual({
      turn: 1, anchorKey: user.key, prompt: 'ask a question', response: 'first answer, longer',
    })
    expect(next.userKey).toBe(user.key)
    expect(next.responseKey).toBe(first.key)
    expect(store.reads()).toBe(0)
    expect(locations.scans()).toBe(0)
  })

  it('updates a changed user prompt from the changed node without rescanning the Turn', () => {
    const { store, locations, entry } = setup()
    store.reset()
    locations.reset()
    const updated = { ...user, data: { ...user.data, content: [{ type: 'text' as const, text: 'changed question' }] } }
    const next = updateTurnNavigationEntry(entry, [updated], locations.index, store.store)
    expect(next.item.prompt).toBe('changed question')
    expect(next.item.response).toBe('first answer')
    expect(store.reads()).toBe(0)
    expect(locations.scans()).toBe(0)
  })

  it('keeps the entry identity for an unrelated content-only change', () => {
    const { store, locations, entry } = setup()
    store.reset()
    locations.reset()
    const updated = toolNode(tools[0]!.key, tools[0]!.anchorSeq)
    expect(updateTurnNavigationEntry(entry, [updated], locations.index, store.store)).toBe(entry)
    expect(store.reads()).toBe(0)
    expect(locations.scans()).toBe(0)
  })

  it('reselects the last response when a later assistant step gains text', () => {
    const { store, locations, entry } = setup()
    const later = assistantNode(last.key, last.anchorSeq, 'second answer')
    store.set(later)
    locations.reset()
    const next = updateTurnNavigationEntry(entry, [later], locations.index, store.store)
    expect(next.item.response).toBe('second answer')
    expect(next.responseKey).toBe(last.key)
    expect(locations.scans()).toBe(1)
  })

  it('falls back to the earlier response when the last response clears', () => {
    const { store, locations, entry } = setup('second answer')
    expect(entry.responseKey).toBe(last.key)
    store.set(first)
    store.set(last)
    const cleared = assistantNode(last.key, last.anchorSeq, '   ')
    store.set(cleared)
    locations.reset()
    const next = updateTurnNavigationEntry(entry, [cleared], locations.index, store.store)
    expect(next.item.response).toBe('first answer')
    expect(next.responseKey).toBe(first.key)
    expect(locations.scans()).toBe(1)
  })
})
