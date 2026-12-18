/**
 * Long-session list projection identity: an unrelated projection or status
 * update keeps every untouched list row, the ids array, and each unchanged
 * projection block reference stable, while a no-op update emits no list
 * notification.
 */
import { Context } from '@hackdevcode/cordis'
import { describe, expect, onTestFinished, vi } from 'vitest'
import type { SessionId } from '@hackdevcode/dsh-api-remotes/client'
import { ok } from '@hackdevcode/dsh-remote-mock'
import { createClientTest, webApp } from '@hackdevcode/dsh-client-test-runtime/src/assembly/index.ts'
import { ClientSessions } from '../src/client/sessions/service.ts'
import { sessionWorld } from './remote/session.client.ts'

const sid = (value: string): SessionId => value as SessionId
const API_ROSTER = webApp.closure(['@hackdevcode/dsh-api-gateway'])
const COLD_BOOT_TIMEOUT_MS = 60_000
const SESSION_COUNT = 1_000
const it = createClientTest({ roster: API_ROSTER })
const flush = async (): Promise<void> => {
  await new Promise<void>((resolve) => { setTimeout(resolve, 0) })
}

function listItems(ids: readonly SessionId[]) {
  return ids.map((sessionId, index) => ({
    agentAvailable: true,
    sessionId,
    updatedAt: 100 + index,
    running: false,
    blank: false,
    projections: {
      kind: 'sequenced' as const,
      asOfSeq: 0,
      values: {
        title: `Session ${String(index)}`,
        sessionListMetadata: { blank: false, lastPromptAt: null },
      },
    },
  }))
}

describe('session list identity at scale', () => {
  it('reuses untouched rows, ids, and projection blocks on one-session updates', async ({ mock, start }) => {
    mock.load(sessionWorld)
    const client = await start()
    const ctx = new Context()
    const svc = new ClientSessions(ctx, client.ctx.remote)
    onTestFinished(() => ctx.fiber.dispose())
    const ids = Array.from({ length: SESSION_COUNT }, (_, index) => sid(`bulk-${String(index)}`))
    mock.remote.session.list.mockResolvedValue(ok({ items: listItems(ids) }))

    await svc.refresh()
    await flush()
    const initial = svc.list.getSnapshot()
    expect(initial.ids).toEqual(ids)
    expect(initial.byId[ids[0]!]?.title).toBe('Session 0')
    expect(initial.byId[ids[SESSION_COUNT - 1]!]?.title).toBe(`Session ${String(SESSION_COUNT - 1)}`)

    const notifications = vi.fn()
    const unsubscribe = svc.list.subscribe(notifications)
    onTestFinished(unsubscribe)

    // One projection frame changes only the first Session's row block.
    svc.handleControlFrame({
      type: 'projection',
      sessionId: ids[0]!,
      changes: [{ key: 'turnOutline', val: [] }],
      seq: 1,
    })
    await flush()

    const afterProjection = svc.list.getSnapshot()
    expect(notifications).toHaveBeenCalledTimes(1)
    expect(afterProjection).not.toBe(initial)
    expect(afterProjection.ids).toBe(initial.ids)
    expect(afterProjection.byId[ids[0]!]).not.toBe(initial.byId[ids[0]!])
    expect(afterProjection.byId[ids[0]!]?.projectionValues).toEqual({ title: 'Session 0', sessionListMetadata: { blank: false, lastPromptAt: null }, turnOutline: [] })
    expect(afterProjection.projectionsBySession).not.toBe(initial.projectionsBySession)
    expect(afterProjection.projectionsBySession[ids[0]!]).not.toBe(initial.projectionsBySession[ids[0]!])
    for (let index = 1; index < SESSION_COUNT; index++) {
      const id = ids[index]!
      expect(afterProjection.byId[id]).toBe(initial.byId[id])
      expect(afterProjection.projectionsBySession[id]).toBe(initial.projectionsBySession[id])
    }

    // One status update likewise replaces only the affected row.
    svc.handleSessionStatus(ids[0]!, true)
    await flush()

    const afterStatus = svc.list.getSnapshot()
    expect(notifications).toHaveBeenCalledTimes(2)
    expect(afterStatus).not.toBe(afterProjection)
    expect(afterStatus.ids).toBe(initial.ids)
    expect(afterStatus.projectionsBySession).toBe(afterProjection.projectionsBySession)
    expect(afterStatus.byId[ids[0]!]).not.toBe(afterProjection.byId[ids[0]!])
    expect(afterStatus.byId[ids[0]!]).toMatchObject({ running: true, blank: false })
    for (let index = 1; index < SESSION_COUNT; index++) {
      const id = ids[index]!
      expect(afterStatus.byId[id]).toBe(initial.byId[id])
    }

    // A status update that changes no visible field publishes no list state.
    svc.handleSessionStatus(ids[1]!, false)
    await flush()
    expect(notifications).toHaveBeenCalledTimes(2)
    expect(svc.list.getSnapshot()).toBe(afterStatus)
  }, COLD_BOOT_TIMEOUT_MS)
})
