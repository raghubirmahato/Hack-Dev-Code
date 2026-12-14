/** Product copy for Computer Use action rows in the conversation. */
import type { CuaActionKind } from './action-model.ts'

/** Locale namespace of the action row. */
export const NS = 'cuaActions'

/**
 * Keys shared by every dictionary. `action.*` names a call in the verb's base
 * form, so one label reads correctly while the call runs and after it
 * completes, fails, or is stopped. `scroll.*` states a direction and a line
 * count, in the `one` form for a single line. `detail.quoted` wraps literal
 * text in the language's quotation marks, and `detail.pair` joins the
 * vertical and horizontal parts of a diagonal scroll.
 */
export type CuaActionLocaleKey =
  | 'row.title' | 'row.preparing' | 'row.running' | 'row.failed' | 'row.failedWith' | 'row.stopped'
  | 'row.input' | 'row.output' | 'row.inspect' | 'row.imageSize'
  | 'detail.quoted' | 'detail.pair'
  | `scroll.${'up' | 'down' | 'left' | 'right'}.${'one' | 'other'}`
  | `action.${CuaActionKind}`

type Dictionary = Record<CuaActionLocaleKey, string>

/** English action-row dictionary. */
export const en: Dictionary = {
  'row.title': 'Computer use',
  'row.preparing': 'Preparing computer action',
  'row.running': 'Running',
  'row.failed': 'Failed',
  'row.failedWith': 'Failed: {reason}',
  'row.stopped': 'Stopped',
  'row.input': 'IN',
  'row.output': 'OUT',
  'row.inspect': 'Inspect',
  'row.imageSize': '{width}x{height}px, {bytes} bytes',
  'detail.quoted': '“{text}”',
  'detail.pair': '{first}, {second}',
  'scroll.up.one': 'Up {count} line',
  'scroll.up.other': 'Up {count} lines',
  'scroll.down.one': 'Down {count} line',
  'scroll.down.other': 'Down {count} lines',
  'scroll.left.one': 'Left {count} line',
  'scroll.left.other': 'Left {count} lines',
  'scroll.right.one': 'Right {count} line',
  'scroll.right.other': 'Right {count} lines',
  'action.getCapabilities': 'Check computer access',
  'action.listApps': 'List apps',
  'action.findApps': 'Search apps',
  'action.getApp': 'Select app',
  'action.launchApp': 'Launch app',
  'action.activate': 'Activate app',
  'action.show': 'Show window',
  'action.listWindows': 'List windows',
  'action.getState': 'Read window content',
  'action.listActions': 'List element actions',
  'action.getActionSchema': 'Check action parameters',
  'action.performAction': 'Perform action',
  'action.mouseMove': 'Move pointer',
  'action.click': 'Click',
  'action.doubleClick': 'Double-click',
  'action.rightClick': 'Right-click',
  'action.mouseDown': 'Press mouse button',
  'action.mouseUp': 'Release mouse button',
  'action.setValue': 'Set value',
  'action.selectText': 'Select text',
  'action.typeText': 'Type text',
  'action.paste': 'Paste text',
  'action.pressKey': 'Press key',
  'action.keyDown': 'Hold key down',
  'action.keyUp': 'Release key',
  'action.scroll': 'Scroll',
  'action.drag': 'Drag',
  'action.screenshot': 'Take screenshot',
  'action.middleClick': 'Middle-click',
  'action.rightDoubleClick': 'Right double-click',
  'action.middleDoubleClick': 'Middle double-click',
  'action.rightDrag': 'Drag with right button',
  'action.middleDrag': 'Drag with middle button',
  'action.rightMouseDown': 'Press right mouse button',
  'action.rightMouseUp': 'Release right mouse button',
  'action.middleMouseDown': 'Press middle mouse button',
  'action.middleMouseUp': 'Release middle mouse button',
  'action.clickAndHold': 'Click and hold',
  'action.doubleClickAndHold': 'Double-click and hold',
  'action.rightClickAndHold': 'Right-click and hold',
  'action.middleClickAndHold': 'Middle-click and hold',
  'action.rightDoubleClickAndHold': 'Right double-click and hold',
  'action.middleDoubleClickAndHold': 'Middle double-click and hold',
  'action.findAllApps': 'List all apps',
  'action.getAppState': 'Read app content',
  'action.getStateChanges': 'Read window changes',
  'action.getAppStateChanges': 'Read app changes',
  'action.placeCursorBefore': 'Place cursor before',
  'action.placeCursorAfter': 'Place cursor after',
}
