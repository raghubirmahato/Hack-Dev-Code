/** Validation, bounding, and merge behavior for Desktop visual overlay payloads and control events. */
import { describe, expect, it } from 'vitest'
import {
  applyOverlayInput,
  createOverlayState,
  isDesktopOverlayControlEvent,
  OVERLAY_COORD_LIMIT,
  OVERLAY_MAX_ITEMS,
  OVERLAY_MAX_STATUS,
  OVERLAY_MAX_TEXT,
  OverlayValidationError,
  parseOverlayBarControl,
  parseOverlayStateInput,
} from '../src/overlay-types.ts'

function expectInvalid(run: () => unknown): OverlayValidationError {
  try {
    run()
  } catch (error) {
    expect(error).toBeInstanceOf(OverlayValidationError)
    const typed = error as OverlayValidationError
    expect(typed.code).toBe('overlay/invalid-payload')
    return typed
  }
  throw new Error('expected overlay validation failure')
}

describe('Desktop overlay payload validation', () => {
  it('creates a hidden bounded default state and merges validated patches', () => {
    const initial = createOverlayState()
    expect(initial).toMatchObject({
      visible: false, phase: '', statusText: '', theme: 'system', paused: false, takeover: false, stopped: false,
    })
    expect(initial.highlights).toEqual([])

    const parsed = parseOverlayStateInput({
      sessionId: 'session-1',
      phase: 'working',
      statusText: 'Clicking the button',
      theme: 'dark',
      highlights: [{ id: 'h1', rect: { x: 10, y: 20, width: 100, height: 40 }, label: 'Target', tone: 'accent' }],
      ripples: [{ id: 'r1', x: 30, y: 40, at: 1000, tone: 'info' }],
      pills: [{ id: 'p1', text: 'Progress', x: 5, y: 6 }],
      pointers: [{ id: 'a1', kind: 'arrow', from: { x: 1, y: 2 }, to: { x: 3, y: 4 }, label: 'Here' }],
      callouts: [{ id: 'c1', index: 1, text: 'First step', rect: { x: 0, y: 0, width: 10, height: 10 } }],
      guides: [{ id: 'g1', text: 'Guide', detail: 'Detail', done: false }],
    }, true)
    const shown = applyOverlayInput(initial, parsed, true)
    expect(shown.visible).toBe(true)
    expect(shown.sessionId).toBe('session-1')
    expect(shown.highlights).toEqual([
      { id: 'h1', rect: { x: 10, y: 20, width: 100, height: 40 }, label: 'Target', tone: 'accent' },
    ])
    expect(shown.pointers[0]).toMatchObject({ id: 'a1', kind: 'arrow', to: { x: 3, y: 4 } })
    expect(shown.callouts[0]).toMatchObject({ id: 'c1', index: 1, text: 'First step' })

    const patched = applyOverlayInput(shown, parseOverlayStateInput({
      statusText: 'Done',
      ripples: [],
    }, false))
    expect(patched.visible).toBe(true)
    expect(patched.statusText).toBe('Done')
    expect(patched.ripples).toEqual([])
    expect(patched.highlights).toEqual(shown.highlights)
    expect(patched.sessionId).toBe('session-1')

    const hidden = applyOverlayInput(shown, {}, false)
    expect(hidden.visible).toBe(false)
    expect(hidden.highlights).toEqual(shown.highlights)
  })

  it('rejects unknown fields, reserved visibility on update, and invalid scalar values', () => {
    expectInvalid(() => parseOverlayStateInput(null, true))
    expectInvalid(() => parseOverlayStateInput([], true))
    expectInvalid(() => parseOverlayStateInput({ extra: true }, true))
    expectInvalid(() => parseOverlayStateInput({ visible: true }, false))
    expectInvalid(() => parseOverlayStateInput({ visible: 'yes' }, true))
    expectInvalid(() => parseOverlayStateInput({ paused: 1 }, true))
    expectInvalid(() => parseOverlayStateInput({ theme: 'neon' }, true))
    expectInvalid(() => parseOverlayStateInput({ phase: 'x'.repeat(65) }, true))
    expectInvalid(() => parseOverlayStateInput({ statusText: 'x'.repeat(OVERLAY_MAX_STATUS + 1) }, true))
    expectInvalid(() => parseOverlayStateInput({ highlights: [{ id: 'h1', rect: { x: NaN, y: 0, width: 1, height: 1 } }] }, true))
    expectInvalid(() => parseOverlayStateInput({
      highlights: [{ id: 'h1', rect: { x: OVERLAY_COORD_LIMIT + 1, y: 0, width: 1, height: 1 } }],
    }, true))
    expectInvalid(() => parseOverlayStateInput({
      highlights: [{ id: 'h1', rect: { x: 0, y: 0, width: 100_001, height: 1 } }],
    }, true))
    expectInvalid(() => parseOverlayStateInput({
      highlights: [{ id: 'h1', rect: { x: 0, y: 0, width: 1, height: 1 }, label: 'y'.repeat(OVERLAY_MAX_TEXT + 1) }],
    }, true))
    expectInvalid(() => parseOverlayStateInput({ highlights: [{ id: '', rect: { x: 0, y: 0, width: 1, height: 1 } }] }, true))
    expectInvalid(() => parseOverlayStateInput({ highlights: [{ id: 'h1', rect: { x: 0, y: 0, width: 1, height: 1 }, tone: 'neon' }] }, true))
    expectInvalid(() => parseOverlayStateInput({ ripples: [{ id: 'r1', x: 0, y: 0, at: -1 }] }, true))
    expectInvalid(() => parseOverlayStateInput({ pills: [{ id: 'p1', text: '   ' }] }, true))
    expectInvalid(() => parseOverlayStateInput({ pointers: [{ id: 'p1', kind: 'elbow', to: { x: 0, y: 0 } }] }, true))
    expectInvalid(() => parseOverlayStateInput({
      callouts: [{ id: 'c1', index: -1, text: 'text' }],
    }, true))
    expectInvalid(() => parseOverlayStateInput({
      guides: [{ id: 'g1', text: 'text', done: 'yes' }],
    }, true))
  })

  it('rejects annotation lists over the item bound', () => {
    const highlights = Array.from({ length: OVERLAY_MAX_ITEMS + 1 }, (_, index) => ({
      id: `h${String(index)}`, rect: { x: 0, y: 0, width: 1, height: 1 },
    }))
    expectInvalid(() => parseOverlayStateInput({ highlights }, true))
  })

  it('accepts control-bar actions except forged emergency stop', () => {
    for (const kind of ['pause', 'resume', 'takeover', 'stop'] as const) {
      expect(parseOverlayBarControl(kind)).toBe(kind)
    }
    for (const kind of ['emergency-stop', 'unknown', 1, null, undefined]) {
      try {
        parseOverlayBarControl(kind)
        throw new Error('expected control validation failure')
      } catch (error) {
        expect(error).toBeInstanceOf(OverlayValidationError)
        expect((error as OverlayValidationError).code).toBe('overlay/invalid-control')
      }
    }
  })

  it('guards control events delivered across preload IPC', () => {
    const base = { kind: 'pause', source: 'control-bar', at: 100, paused: true, takeover: false, stopped: false }
    expect(isDesktopOverlayControlEvent(base)).toBe(true)
    expect(isDesktopOverlayControlEvent({ ...base, sessionId: 's1' })).toBe(true)
    expect(isDesktopOverlayControlEvent({ ...base, kind: 'emergency-stop', source: 'double-escape' })).toBe(true)
    expect(isDesktopOverlayControlEvent({ ...base, kind: 'hack' })).toBe(false)
    expect(isDesktopOverlayControlEvent({ ...base, source: 'renderer' })).toBe(false)
    expect(isDesktopOverlayControlEvent({ ...base, at: Number.NaN })).toBe(false)
    expect(isDesktopOverlayControlEvent({ ...base, paused: 'yes' })).toBe(false)
    expect(isDesktopOverlayControlEvent({ ...base, sessionId: 7 })).toBe(false)
    expect(isDesktopOverlayControlEvent(null)).toBe(false)
  })
})
