import { describe, expect, it } from 'vitest'
import { actionFromArguments, describeActionError } from '../src/events.ts'

describe('Computer Use action events', () => {
  it('extracts action labels and target bounds from display arguments', () => {
    expect(actionFromArguments('desktop_pointer', { x: 10, y: 20, button: 'right' })).toEqual({
      action: 'pointer_right', target: { x: 10, y: 20 },
    })
    expect(actionFromArguments('desktop_drag', { from_x: 10, from_y: 20, to_x: 40, to_y: 80 })).toEqual({
      action: 'drag', target: { x: 10, y: 20, width: 30, height: 60 },
    })
    expect(actionFromArguments('desktop_window', { action: 'focus', handle: 7, title: 'Editor' })).toEqual({
      action: 'focus', target: { windowHandle: 7, windowTitle: 'Editor' },
    })
    expect(actionFromArguments('desktop_element', { name: 'Save', element_action: 'invoke' })).toEqual({ action: 'invoke' })
    expect(actionFromArguments('desktop_keys', { keys: 'ctrl+s' })).toEqual({ action: 'keys' })
    expect(actionFromArguments('desktop_open', null)).toEqual({ action: 'desktop_open' })
  })

  it('flattens and caps error summaries for observer transport', () => {
    expect(describeActionError(new Error('  first\nsecond  '))).toBe('first second')
    expect(describeActionError('plain')).toBe('plain')
    expect(describeActionError(undefined)).toBe('Computer Use action failed')
    expect(describeActionError(new Error('x'.repeat(500)))).toHaveLength(240)
  })
})
