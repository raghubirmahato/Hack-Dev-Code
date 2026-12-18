import { describe, expect, it, vi } from 'vitest'
import type { ChatConversationViewNode } from '@hackdevcode/dsh-client-ui-chat/client'
import type {
  ConversationLocation, ConversationTimelineSnapshot, TurnLocation,
} from '@hackdevcode/dsh-client-ui-conversation/client'
import { ChatSnapshotBuilder } from '../src/client/conversation-nodes/chat-snapshot-builder.ts'

function turn(index: number): TurnLocation {
  return {
    turn: index, start: undefined, end: undefined, status: 'closed', steps: [],
    data: { get: () => undefined, source: () => ({ getSnapshot: () => undefined, subscribe: () => () => {} }) },
  }
}

function timeline(turns: readonly TurnLocation[]): ConversationTimelineSnapshot {
  return { turnOrder: turns.map(value => value.turn), turns: new Map(turns.map(value => [value.turn, value])) }
}

function userNode(
  index: number,
  location: ConversationLocation = { kind: 'session' },
  text = `message ${String(index)}`,
): ChatConversationViewNode {
  return {
    key: `user:${String(index)}`,
    id: String(index),
    target: 'chat',
    kind: 'user',
    anchorSeq: index,
    location,
    visibility: 'visible',
    data: {
      kind: 'user',
      messageId: `message-${String(index)}`,
      seq: index,
      time: index,
      content: [{ type: 'text', text }],
      source: null,
    },
  }
}

function storeMaps(builder: ChatSnapshotBuilder) {
  const store = Reflect.get(builder, 'store') as object
  return {
    sources: Reflect.get(store, 'sources') as Map<string, unknown>,
    processSources: Reflect.get(store, 'processSources') as Map<string, unknown>,
    bottomSources: Reflect.get(store, 'bottomSources') as Map<string, unknown>,
    turnKinds: Reflect.get(store, 'turnKinds') as Map<number, Map<string, unknown>>,
  }
}

describe('Chat snapshot builder retention', () => {
  it('prunes replaced Node sources and empty unobserved Turn collections while keeping observed ones', () => {
    const builder = new ChatSnapshotBuilder()
    const turns = Array.from({ length: 2_000 }, (_, index) => turn(index + 1))
    const nodes = turns.map((value, index) => userNode(index + 1, { kind: 'turn', turn: value }))
    const snapshot = builder.replace({ nodes, timeline: timeline(turns) })
    for (const node of nodes) {
      snapshot.nodes.source(node.key)
      snapshot.nodes.processSource(node.key)
      snapshot.nodes.bottomSource(node.key)
    }
    expect(storeMaps(builder).sources.size).toBe(2_000)
    expect(storeMaps(builder).processSources.size).toBe(2_000)
    expect(storeMaps(builder).bottomSources.size).toBe(2_000)
    expect(storeMaps(builder).turnKinds.size).toBe(2_000)

    const survivors = nodes.slice(0, 6).map(node => ({ ...node }))
    const observedRemoved = nodes[1999]!
    const observedSource = snapshot.nodes.source(observedRemoved.key)
    const observedListener = vi.fn()
    const unsubscribeSource = observedSource.subscribe(observedListener)
    const observedProcess = snapshot.nodes.processSource(observedRemoved.key)
    const observedProcessListener = vi.fn()
    const unsubscribeProcess = observedProcess.subscribe(observedProcessListener)
    const observedBottom = snapshot.nodes.bottomSource(observedRemoved.key)
    const observedBottomListener = vi.fn()
    const unsubscribeBottom = observedBottom.subscribe(observedBottomListener)
    const observedKind = snapshot.nodes.turnDataSource(2_000, 'user')
    const observedKindListener = vi.fn()
    const unsubscribeKind = observedKind.subscribe(observedKindListener)
    const keptKey = survivors[0]!.key
    const keptSource = snapshot.nodes.source(keptKey)
    const keptListener = vi.fn()
    keptSource.subscribe(keptListener)

    const reduced = builder.replace({ nodes: survivors, timeline: timeline(turns.slice(0, 6)) })
    builder.publish()
    const maps = storeMaps(builder)
    expect(maps.sources.size).toBe(7)
    expect(maps.processSources.size).toBe(7)
    expect(maps.bottomSources.size).toBe(7)
    expect([...maps.turnKinds.keys()].sort((left, right) => left - right)).toEqual([1, 2, 3, 4, 5, 6, 2_000])
    expect([...maps.turnKinds.get(2_000)!.values()][0]).toBeDefined()
    expect(reduced.nodes.source(keptKey)).toBe(keptSource)
    expect(observedSource.getSnapshot()).toBeUndefined()
    expect(observedListener).toHaveBeenCalledOnce()
    expect(observedProcess.getSnapshot()).toBeUndefined()
    expect(observedBottomListener).toHaveBeenCalledOnce()
    expect(observedKindListener).toHaveBeenCalledOnce()
    expect(observedKind.getSnapshot()).toEqual([])

    builder.replace({ nodes: [survivors[0]!], timeline: timeline(turns.slice(0, 1)) })
    builder.publish()
    const retainedMaps = storeMaps(builder)
    expect(retainedMaps.sources.size).toBe(2)
    expect(retainedMaps.processSources.size).toBe(2)
    expect(retainedMaps.bottomSources.size).toBe(2)
    expect([...retainedMaps.turnKinds.keys()].sort((left, right) => left - right)).toEqual([1, 2_000])
    unsubscribeSource()
    unsubscribeProcess()
    unsubscribeBottom()
    unsubscribeKind()
    builder.replace({ nodes: [survivors[0]!], timeline: timeline(turns.slice(0, 1)) })
    const finalMaps = storeMaps(builder)
    expect(finalMaps.sources.size).toBe(1)
    expect(finalMaps.processSources.size).toBe(1)
    expect(finalMaps.bottomSources.size).toBe(1)
    expect([...finalMaps.turnKinds.keys()]).toEqual([1])
  })

  it('keeps a replaced Node source identity and subscription when the key remains loaded', () => {
    const builder = new ChatSnapshotBuilder()
    const node = userNode(1)
    const initial = builder.replace({ nodes: [node], timeline: timeline([]) })
    const source = initial.nodes.source(node.key)
    const listener = vi.fn()
    source.subscribe(listener)
    const next = builder.replace({ nodes: [userNode(1, { kind: 'session' }, 'updated')], timeline: timeline([]) })
    builder.publish()
    expect(next.nodes.source(node.key)).toBe(source)
    expect(source.getSnapshot()).toMatchObject({ key: node.key })
    expect(listener).toHaveBeenCalledOnce()
  })
})
