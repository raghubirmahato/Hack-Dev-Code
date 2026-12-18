/** Host overlay annotations, control gate, Computer Use translation, prefetch, and CUA action gate for Live talk. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import { brandString } from '@hackdevcode/dsh-brand'
import { createAssistantMessage } from '@hackdevcode/dsh-llm'
import { type SessionId } from '@hackdevcode/dsh-session'
import SessionStore from '@hackdevcode/dsh-session-store'
import { createLiveSession, MemorySessionDataService } from '@hackdevcode/dsh-agent-loop-testkit'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import SystemPromptService from '@hackdevcode/dsh-system-prompt'
import LiveTalkService, { CUA_RIPPLE_TTL_MS, type LiveTalkOverlayControlEvent } from '../src/index.ts'

const roots: Context[] = []
afterEach(async () => {
  vi.useRealTimers()
  for (const ctx of roots.splice(0)) await ctx.fiber.dispose()
})

function host(): { ctx: Context; liveTalk: LiveTalkService } {
  const ctx = new Context()
  roots.push(ctx)
  ctx.provide('typert' as never, { register: () => () => {} } as never)
  const liveTalk = new LiveTalkService(ctx)
  return { ctx, liveTalk }
}

async function sessionHost(): Promise<{ ctx: Context; liveTalk: LiveTalkService }> {
  const ctx = new Context()
  roots.push(ctx)
  ctx.provide('typert' as never, { register: () => () => {} } as never)
  await ctx.plugin(SessionStore)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPromptService)
  return { ctx, liveTalk: new LiveTalkService(ctx) }
}

describe('Live talk Host overlay contract', () => {
  it('sets, bounds, merges, and clears annotations and status per Session', () => {
    const { liveTalk } = host()
    const sid = brandString<SessionId>('s-overlay')
    liveTalk.setActive({ sessionId: sid, active: true })
    const manyHighlights = Array.from({ length: 40 }, (_, index) => ({
      id: `h${String(index)}`.padEnd(80, 'x'),
      rect: { x: 2_000_000, y: -2_000_000, width: 500_000, height: 3 },
      label: 'l'.repeat(500),
      tone: 'accent' as const,
    }))
    const snapshot = liveTalk.setOverlayAnnotations({
      sessionId: sid,
      phase: 'working',
      statusText: 'Clicking ' + 'x'.repeat(300),
      highlights: manyHighlights,
      ripples: [{ id: 'r1', x: 10, y: 20, at: 100, tone: 'info' }],
      pills: [{ id: 'p1', text: 'Status', tone: 'success' }],
      pointers: [{ id: 'a1', kind: 'arrow', to: { x: 5, y: 6 }, label: 'Here' }],
      callouts: [{ id: 'c1', index: 1, text: 'Step one' }],
      guides: [{ id: 'g1', text: 'Guide', done: false }],
    })
    expect(snapshot.active).toBe(true)
    expect(snapshot.phase).toBe('working')
    expect(snapshot.statusText).toHaveLength(240)
    expect(snapshot.annotations.highlights).toHaveLength(32)
    expect(snapshot.annotations.highlights[0]?.id).toHaveLength(64)
    expect(snapshot.annotations.highlights[0]?.label).toHaveLength(160)
    expect(snapshot.annotations.highlights[0]?.rect).toEqual({
      x: 1_000_000, y: -1_000_000, width: 100_000, height: 3,
    })
    expect(snapshot.annotations.ripples).toHaveLength(1)
    expect(snapshot.annotations.pointers[0]).toMatchObject({ id: 'a1', kind: 'arrow', label: 'Here' })
    expect(snapshot.annotations.callouts[0]).toMatchObject({ id: 'c1', index: 1, text: 'Step one' })
    expect(snapshot.annotations.guides[0]).toMatchObject({ id: 'g1', text: 'Guide', done: false })

    const partial = liveTalk.setOverlayAnnotations({
      sessionId: sid,
      highlights: [{ id: 'h-new', rect: { x: 0, y: 0, width: 1, height: 1 } }],
      ripples: [],
    })
    expect(partial.annotations.highlights.map(item => item.id)).toEqual(['h-new'])
    expect(partial.annotations.ripples).toEqual([])
    expect(partial.annotations.pointers).toHaveLength(1)
    expect(partial.statusText).toHaveLength(240)
    expect(partial.revision).toBeGreaterThan(snapshot.revision)

    const clearedRipples = liveTalk.setOverlayAnnotations({
      sessionId: sid, pointers: [], ripples: [{ id: 'r2', x: 1, y: 1 }],
    })
    expect(clearedRipples.annotations.ripples).toHaveLength(1)
    const onlyRipples = liveTalk.clearOverlayAnnotations({ sessionId: sid, kinds: ['ripples'] })
    expect(onlyRipples.annotations.ripples).toEqual([])
    expect(onlyRipples.annotations.highlights).toHaveLength(1)
    expect(onlyRipples.annotations.guides).toHaveLength(1)
    const all = liveTalk.clearOverlayAnnotations({ sessionId: sid })
    expect(all.annotations).toEqual({ highlights: [], ripples: [], pointers: [], callouts: [], pills: [], guides: [] })

    const unknown = liveTalk.clearOverlayAnnotations({ sessionId: brandString<SessionId>('s-none'), kinds: ['ripples'] })
    expect(unknown.active).toBe(false)
    expect(unknown.annotations.highlights).toEqual([])

    liveTalk.setOverlayAnnotations({ sessionId: sid, highlights: [{ id: 'h1', rect: { x: 0, y: 0, width: 1, height: 1 } }] })
    liveTalk.setActive({ sessionId: sid, active: false })
    const afterStop = liveTalk.overlayState({ sessionId: sid })
    expect(afterStop.active).toBe(false)
    expect(afterStop.annotations.highlights).toEqual([])
    expect(afterStop.phase).toBe('idle')
    expect(afterStop.statusText).toBeUndefined()
  })

  it('transitions pause, takeover, stop, emergency stop, and resume while emitting control events', () => {
    const { ctx, liveTalk } = host()
    const sid = brandString<SessionId>('s-control')
    const events: LiveTalkOverlayControlEvent[] = []
    ctx.on('live-talk/overlay-control', (event) => { events.push(event) })
    liveTalk.setActive({ sessionId: sid, active: true })
    expect(liveTalk.overlayControl({ sessionId: sid })).toMatchObject({
      sessionId: sid, paused: false, takeover: false, stopped: false, revision: 0, changedAt: 0,
    })

    const paused = liveTalk.controlOverlay({ sessionId: sid, action: 'pause' })
    expect(paused.control).toMatchObject({ paused: true, takeover: false, stopped: false, reason: 'paused', revision: 1 })
    expect(events.at(-1)).toMatchObject({ sessionId: sid, action: 'pause', source: 'client' })
    const repeated = liveTalk.controlOverlay({ sessionId: sid, action: 'pause' })
    expect(repeated.control.revision).toBe(1)
    expect(events).toHaveLength(1)

    const takeover = liveTalk.controlOverlay({ sessionId: sid, action: 'takeover', source: 'fallback' })
    expect(takeover.control).toMatchObject({ paused: true, takeover: true, stopped: false, reason: 'takeover', revision: 2 })
    expect(events.at(-1)).toMatchObject({ action: 'takeover', source: 'fallback' })

    const stop = liveTalk.controlOverlay({ sessionId: sid, action: 'stop', source: 'control-bar' })
    expect(stop.control).toMatchObject({ paused: true, takeover: false, stopped: true, reason: 'user-stop', revision: 3 })
    const emergency = liveTalk.controlOverlay({ sessionId: sid, action: 'emergency-stop', source: 'double-escape' })
    expect(emergency.control).toMatchObject({ stopped: true, reason: 'emergency-stop', revision: 4 })
    expect(events.at(-1)).toMatchObject({ action: 'emergency-stop', source: 'double-escape' })

    const resumed = liveTalk.controlOverlay({ sessionId: sid, action: 'resume' })
    expect(resumed.control).toMatchObject({ paused: false, takeover: false, stopped: false, revision: 5 })
    expect(resumed.control.reason).toBeUndefined()
    expect(events.at(-1)).toMatchObject({ action: 'resume', control: { revision: 5 } })

    // Stop gate stays observable after Live talk leaves active mode.
    liveTalk.controlOverlay({ sessionId: sid, action: 'stop' })
    liveTalk.setActive({ sessionId: sid, active: false })
    expect(liveTalk.overlayControl({ sessionId: sid }).stopped).toBe(true)
    const eventsBeforeRestart = events.length
    liveTalk.setActive({ sessionId: sid, active: true })
    expect(liveTalk.overlayControl({ sessionId: sid })).toMatchObject({ paused: false, takeover: false, stopped: false })
    expect(events.length).toBe(eventsBeforeRestart + 1)
    expect(events.at(-1)).toMatchObject({ action: 'resume', source: 'host' })
  })

  it('translates Computer Use finish events into bounded highlight, ripple, and status with 800ms cleanup', () => {
    vi.useFakeTimers()
    const { ctx, liveTalk } = host()
    const sid = brandString<SessionId>('s-cua')
    liveTalk.setActive({ sessionId: sid, active: true })

    ctx.emit('cua/action', { tool: 'desktop_click', phase: 'start', at: 1000, sessionId: sid })
    expect(liveTalk.overlayState({ sessionId: sid }).statusText).toBeUndefined()

    ctx.emit('cua/action', {
      tool: 'desktop_click', phase: 'finish', at: 2000, sessionId: sid, action: 'click', ok: true,
      target: { x: 10, y: 20, width: 100, height: 50, windowTitle: 'Report' },
    })
    const withTarget = liveTalk.overlayState({ sessionId: sid })
    expect(withTarget.statusText).toBe('Done: click')
    expect(withTarget.annotations.highlights).toEqual([
      { id: 'cua-action-target', rect: { x: 10, y: 20, width: 100, height: 50 }, label: 'click', tone: 'accent' },
    ])
    expect(withTarget.annotations.ripples).toEqual([
      { id: 'cua-ripple-2000', x: 60, y: 45, at: 2000, tone: 'info' },
    ])

    vi.advanceTimersByTime(CUA_RIPPLE_TTL_MS - 1)
    expect(liveTalk.overlayState({ sessionId: sid }).annotations.ripples).toHaveLength(1)
    vi.advanceTimersByTime(1)
    const afterRipple = liveTalk.overlayState({ sessionId: sid })
    expect(afterRipple.annotations.ripples).toEqual([])
    expect(afterRipple.annotations.highlights).toHaveLength(1)
    expect(afterRipple.revision).toBeGreaterThan(withTarget.revision)

    // A failed action replaces the tracked target highlight and marks the ripple danger.
    ctx.emit('cua/action', {
      tool: 'desktop_type', phase: 'finish', at: 3000, action: 'type', ok: false, error: 'element not found',
      target: { x: 0, y: 0, width: 20, height: 10 },
    })
    const failed = liveTalk.overlayState({ sessionId: sid })
    expect(failed.statusText).toBe('Action failed: type — element not found')
    expect(failed.annotations.highlights).toHaveLength(1)
    expect(failed.annotations.highlights[0]?.tone).toBe('danger')
    expect(failed.annotations.ripples[0]?.tone).toBe('danger')

    // Status-only when no target bounds are present.
    liveTalk.clearOverlayAnnotations({ sessionId: sid })
    ctx.emit('cua/action', {
      tool: 'desktop_key', phase: 'finish', at: 4000, sessionId: sid, action: 'press key', ok: true,
    })
    const statusOnly = liveTalk.overlayState({ sessionId: sid })
    expect(statusOnly.statusText).toBe('Done: press key')
    expect(statusOnly.annotations.highlights).toEqual([])
    expect(statusOnly.annotations.ripples).toEqual([])

    // Events for other or ambiguous Sessions do not draw on an active overlay.
    ctx.emit('cua/action', {
      tool: 'desktop_click', phase: 'finish', at: 5000, sessionId: brandString<SessionId>('s-other'), ok: true, target: { x: 1, y: 1, width: 2, height: 2 },
    })
    expect(liveTalk.overlayState({ sessionId: brandString<SessionId>('s-other') }).statusText).toBeUndefined()
    liveTalk.setActive({ sessionId: brandString<SessionId>('s-second'), active: true })
    ctx.emit('cua/action', {
      tool: 'desktop_click', phase: 'finish', at: 6000, ok: true,
      target: { x: 1, y: 1, width: 2, height: 2 },
    })
    expect(liveTalk.overlayState({ sessionId: sid }).statusText).toBe('Done: press key')

    // Clearing ripples cancels the pending removal timer without resurrecting state.
    ctx.emit('cua/action', {
      tool: 'desktop_click', phase: 'finish', at: 7000, sessionId: sid, action: 'click', ok: true,
      target: { x: 0, y: 0, width: 4, height: 4 },
    })
    expect(liveTalk.overlayState({ sessionId: sid }).annotations.ripples).toHaveLength(1)
    liveTalk.clearOverlayAnnotations({ sessionId: sid, kinds: ['ripples'] })
    vi.advanceTimersByTime(CUA_RIPPLE_TTL_MS)
    expect(liveTalk.overlayState({ sessionId: sid }).annotations.ripples).toEqual([])
  })

  it('blocks the Computer Use pre-action gate while paused, taken over, or stopped, and allows it after resume', async () => {
    const { ctx, liveTalk } = host()
    const sid = brandString<SessionId>('s-gate')
    const other = brandString<SessionId>('s-gate-other')
    liveTalk.setActive({ sessionId: sid, active: true })
    let ran = 0
    const gate = async (sessionId?: string): Promise<void> => {
      await ctx.waterfall('cua/before-action', {
        tool: 'desktop_click', action: 'click', at: 1000,
        ...(sessionId === undefined ? {} : { sessionId }),
      }, async () => { ran += 1 })
    }

    await gate(sid)
    expect(ran).toBe(1)

    liveTalk.controlOverlay({ sessionId: sid, action: 'pause' })
    await expect(gate(sid)).rejects.toThrow(
      'Computer Use is stopped: Live talk is paused. Resume or dismiss the overlay before continuing.',
    )
    await expect(gate()).rejects.toThrow('Computer Use is stopped: Live talk is paused.')
    await gate(other)
    expect(ran).toBe(2)

    liveTalk.controlOverlay({ sessionId: sid, action: 'takeover' })
    await expect(gate(sid)).rejects.toThrow(
      'Computer Use is stopped: the person took over. Resume or dismiss the overlay before continuing.',
    )

    liveTalk.controlOverlay({ sessionId: sid, action: 'stop' })
    await expect(gate(sid)).rejects.toThrow(
      'Computer Use is stopped: Live talk was stopped. Resume or dismiss the overlay before continuing.',
    )

    liveTalk.controlOverlay({ sessionId: sid, action: 'emergency-stop' })
    await expect(gate(sid)).rejects.toThrow(
      'Computer Use is stopped: emergency stop was triggered. Resume or dismiss the overlay before continuing.',
    )
    expect(ran).toBe(2)

    liveTalk.controlOverlay({ sessionId: sid, action: 'resume' })
    await gate(sid)
    expect(ran).toBe(3)

    liveTalk.controlOverlay({ sessionId: sid, action: 'stop' })
    liveTalk.setActive({ sessionId: sid, active: true })
    await gate(sid)
    expect(ran).toBe(4)
  })

  it('returns a bounded read-only prefetch summary from cached Live talk state and latest reply', async () => {
    const { ctx, liveTalk } = await sessionHost()
    const sid = brandString<SessionId>('s-prefetch')
    expect(liveTalk.prefetch({ sessionId: sid })).toMatchObject({
      readOnly: true, active: false, summary: 'Live talk is not active for this Session.',
    })
    liveTalk.setActive({ sessionId: sid, active: true })
    const beforeReply = liveTalk.prefetch({ sessionId: sid })
    expect(beforeReply).toMatchObject({
      readOnly: true, active: true, summary: 'Live talk is active; no assistant reply is available yet.',
    })
    expect(typeof beforeReply.at).toBe('number')

    const session = await createLiveSession(ctx, { id: sid, meta: { cwd: '/work' } })
    session.append('turn/start', { turn: 1 })
    const reply = createAssistantMessage({
      content: [{ type: 'text', text: `Summary ${'word '.repeat(100)}` }],
      source: { provider: 'test', model: 'test' },
    })
    session.append('assistant/message', { turn: 1, step: 1, stream: [], message: reply }, { surfaceOp: 'append' })
    const afterReply = liveTalk.prefetch({ sessionId: sid })
    expect(afterReply.readOnly).toBe(true)
    expect(afterReply.summary.startsWith('Latest assistant reply: Summary')).toBe(true)
    expect(afterReply.summary.length).toBeLessThanOrEqual(240)
    expect(afterReply.summary.endsWith('…')).toBe(true)
  })
})
