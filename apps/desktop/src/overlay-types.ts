/** Bounded visual overlay state, annotation shapes, and control events shared by main, preload, and tests. */
import type {
  DesktopOverlayBarControlKind,
  DesktopOverlayControlEvent,
  DesktopOverlayState,
  DesktopOverlayStateInput,
  OverlayCallout,
  OverlayGuideStep,
  OverlayHighlight,
  OverlayPoint,
  OverlayPointer,
  OverlayRect,
  OverlayRipple,
  OverlayStatusPill,
  OverlayTheme,
  OverlayTone,
} from './ipc.ts'

export type {
  DesktopOverlayBarControlKind,
  DesktopOverlayControlEvent,
  DesktopOverlayControlKind,
  DesktopOverlayControlSource,
  DesktopOverlayState,
  DesktopOverlayStateInput,
  DesktopOverlayUpdate,
  OverlayCallout,
  OverlayGuideStep,
  OverlayHighlight,
  OverlayPoint,
  OverlayPointer,
  OverlayRect,
  OverlayRipple,
  OverlayStatusPill,
  OverlayTheme,
  OverlayTone,
} from './ipc.ts'

/** Coded validation failure for overlay IPC and control payloads. */
export class OverlayValidationError extends Error {
  readonly code: 'overlay/invalid-payload' | 'overlay/invalid-control'

  /**
   * @param code - stable machine code for the rejected payload class.
   * @param message - actionable description without echoing unbounded input.
   */
  constructor(code: OverlayValidationError['code'], message: string) {
    super(message)
    this.name = 'OverlayValidationError'
    this.code = code
  }
}

/** Maximum bounded annotation items kept per list. */
export const OVERLAY_MAX_ITEMS = 32
/** Maximum characters kept in one annotation label, callout, or step. */
export const OVERLAY_MAX_TEXT = 160
/** Maximum characters kept in the status line. */
export const OVERLAY_MAX_STATUS = 240
/** Maximum characters kept in an annotation or session identifier. */
export const OVERLAY_MAX_ID = 64
/** Maximum absolute display coordinate accepted in DIP pixels. */
export const OVERLAY_COORD_LIMIT = 1_000_000
/** Maximum rectangle width or height accepted in DIP pixels. */
export const OVERLAY_SIZE_LIMIT = 100_000

const TONES: readonly OverlayTone[] = ['info', 'accent', 'success', 'warning', 'danger']
const THEMES: readonly OverlayTheme[] = ['light', 'dark', 'system']
const POINTER_KINDS: readonly ('arrow' | 'line' | 'dot')[] = ['arrow', 'line', 'dot']
const BAR_KINDS: readonly string[] = ['pause', 'resume', 'takeover', 'stop']
const CONTROL_KINDS: readonly string[] = ['pause', 'resume', 'takeover', 'stop', 'emergency-stop']
const CONTROL_SOURCES: readonly string[] = ['control-bar', 'double-escape']

function invalid(path: string, detail: string): never {
  throw new OverlayValidationError('overlay/invalid-payload', `overlay: invalid ${path}: ${detail}`)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function assertKeys(record: Record<string, unknown>, allowed: readonly string[], path: string): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) invalid(path, `unknown field "${key.slice(0, 40)}"`)
  }
}

function readString(value: unknown, path: string, max: number, required: boolean): string | undefined {
  if (value === undefined) {
    if (required) invalid(path, 'is required')
    return undefined
  }
  if (typeof value !== 'string') invalid(path, 'must be a string')
  if (value.length > max) invalid(path, `must be at most ${String(max)} characters`)
  return value
}

function readFinite(value: unknown, path: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) invalid(path, 'must be a finite number')
  if (value < min || value > max) invalid(path, `must be between ${String(min)} and ${String(max)}`)
  return value
}

function readBoolean(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') invalid(path, 'must be a boolean')
  return value
}

function readEnum<T extends string>(value: unknown, allowed: readonly T[], path: string): T {
  if (typeof value !== 'string' || !allowed.some(item => item === value)) invalid(path, `must be one of ${allowed.join(', ')}`)
  return value as T
}

function readId(record: Record<string, unknown>, path: string): string {
  const id = readString(record['id'], `${path}.id`, OVERLAY_MAX_ID, true)
  if (id === undefined || id.trim().length === 0) invalid(`${path}.id`, 'must not be empty')
  return id
}

function readPoint(value: unknown, path: string): OverlayPoint {
  if (!isRecord(value)) invalid(path, 'must be an object')
  assertKeys(value, ['x', 'y'], path)
  return {
    x: readFinite(value['x'], `${path}.x`, -OVERLAY_COORD_LIMIT, OVERLAY_COORD_LIMIT),
    y: readFinite(value['y'], `${path}.y`, -OVERLAY_COORD_LIMIT, OVERLAY_COORD_LIMIT),
  }
}

function readRect(value: unknown, path: string): OverlayRect {
  if (!isRecord(value)) invalid(path, 'must be an object')
  assertKeys(value, ['x', 'y', 'width', 'height'], path)
  return {
    x: readFinite(value['x'], `${path}.x`, -OVERLAY_COORD_LIMIT, OVERLAY_COORD_LIMIT),
    y: readFinite(value['y'], `${path}.y`, -OVERLAY_COORD_LIMIT, OVERLAY_COORD_LIMIT),
    width: readFinite(value['width'], `${path}.width`, 0, OVERLAY_SIZE_LIMIT),
    height: readFinite(value['height'], `${path}.height`, 0, OVERLAY_SIZE_LIMIT),
  }
}

function readOptionalTone(record: Record<string, unknown>, path: string): OverlayTone | undefined {
  const value = record['tone']
  return value === undefined ? undefined : readEnum<OverlayTone>(value, TONES, `${path}.tone`)
}

function readList<T>(value: unknown, path: string, parse: (item: unknown, itemPath: string) => T): readonly T[] {
  if (!Array.isArray(value)) invalid(path, 'must be an array')
  if (value.length > OVERLAY_MAX_ITEMS) invalid(path, `must contain at most ${String(OVERLAY_MAX_ITEMS)} items`)
  return value.map((item, index) => parse(item, `${path}[${String(index)}]`))
}

function parseHighlight(value: unknown, path: string): OverlayHighlight {
  if (!isRecord(value)) invalid(path, 'must be an object')
  assertKeys(value, ['id', 'rect', 'label', 'tone'], path)
  const label = readString(value['label'], `${path}.label`, OVERLAY_MAX_TEXT, false)
  const tone = readOptionalTone(value, path)
  return {
    id: readId(value, path),
    rect: readRect(value['rect'], `${path}.rect`),
    ...(label === undefined ? {} : { label }),
    ...(tone === undefined ? {} : { tone }),
  }
}

function parseRipple(value: unknown, path: string): OverlayRipple {
  if (!isRecord(value)) invalid(path, 'must be an object')
  assertKeys(value, ['id', 'x', 'y', 'at', 'tone'], path)
  const tone = readOptionalTone(value, path)
  const at = value['at'] === undefined ? undefined : readFinite(value['at'], `${path}.at`, 0, 1e15)
  return {
    id: readId(value, path),
    x: readFinite(value['x'], `${path}.x`, -OVERLAY_COORD_LIMIT, OVERLAY_COORD_LIMIT),
    y: readFinite(value['y'], `${path}.y`, -OVERLAY_COORD_LIMIT, OVERLAY_COORD_LIMIT),
    ...(at === undefined ? {} : { at }),
    ...(tone === undefined ? {} : { tone }),
  }
}

function parsePill(value: unknown, path: string): OverlayStatusPill {
  if (!isRecord(value)) invalid(path, 'must be an object')
  assertKeys(value, ['id', 'text', 'tone', 'x', 'y'], path)
  const text = readString(value['text'], `${path}.text`, OVERLAY_MAX_TEXT, true)
  if (text === undefined || text.trim().length === 0) invalid(`${path}.text`, 'must not be empty')
  const tone = readOptionalTone(value, path)
  const x = value['x'] === undefined ? undefined : readFinite(value['x'], `${path}.x`, -OVERLAY_COORD_LIMIT, OVERLAY_COORD_LIMIT)
  const y = value['y'] === undefined ? undefined : readFinite(value['y'], `${path}.y`, -OVERLAY_COORD_LIMIT, OVERLAY_COORD_LIMIT)
  return {
    id: readId(value, path),
    text,
    ...(tone === undefined ? {} : { tone }),
    ...(x === undefined ? {} : { x }),
    ...(y === undefined ? {} : { y }),
  }
}

function parsePointer(value: unknown, path: string): OverlayPointer {
  if (!isRecord(value)) invalid(path, 'must be an object')
  assertKeys(value, ['id', 'kind', 'from', 'to', 'label', 'tone'], path)
  const label = readString(value['label'], `${path}.label`, OVERLAY_MAX_TEXT, false)
  const tone = readOptionalTone(value, path)
  return {
    id: readId(value, path),
    kind: readEnum<'arrow' | 'line' | 'dot'>(value['kind'], POINTER_KINDS, `${path}.kind`),
    ...(value['from'] === undefined ? {} : { from: readPoint(value['from'], `${path}.from`) }),
    to: readPoint(value['to'], `${path}.to`),
    ...(label === undefined ? {} : { label }),
    ...(tone === undefined ? {} : { tone }),
  }
}

function parseCallout(value: unknown, path: string): OverlayCallout {
  if (!isRecord(value)) invalid(path, 'must be an object')
  assertKeys(value, ['id', 'index', 'text', 'rect', 'at'], path)
  const text = readString(value['text'], `${path}.text`, OVERLAY_MAX_TEXT, true)
  if (text === undefined || text.trim().length === 0) invalid(`${path}.text`, 'must not be empty')
  return {
    id: readId(value, path),
    index: readFinite(value['index'], `${path}.index`, 0, 9999),
    text,
    ...(value['rect'] === undefined ? {} : { rect: readRect(value['rect'], `${path}.rect`) }),
    ...(value['at'] === undefined ? {} : { at: readPoint(value['at'], `${path}.at`) }),
  }
}

function parseGuide(value: unknown, path: string): OverlayGuideStep {
  if (!isRecord(value)) invalid(path, 'must be an object')
  assertKeys(value, ['id', 'text', 'detail', 'rect', 'done'], path)
  const text = readString(value['text'], `${path}.text`, OVERLAY_MAX_TEXT, true)
  if (text === undefined || text.trim().length === 0) invalid(`${path}.text`, 'must not be empty')
  const detail = readString(value['detail'], `${path}.detail`, OVERLAY_MAX_STATUS, false)
  const done = value['done'] === undefined ? undefined : readBoolean(value['done'], `${path}.done`)
  return {
    id: readId(value, path),
    text,
    ...(detail === undefined ? {} : { detail }),
    ...(value['rect'] === undefined ? {} : { rect: readRect(value['rect'], `${path}.rect`) }),
    ...(done === undefined ? {} : { done }),
  }
}

/**
 * Build the empty hidden overlay state before any renderer input arrives.
 * @returns normalized default state.
 */
export function createOverlayState(): DesktopOverlayState {
  return {
    visible: false,
    phase: '',
    statusText: '',
    theme: 'system',
    paused: false,
    takeover: false,
    stopped: false,
    highlights: [],
    ripples: [],
    pills: [],
    pointers: [],
    callouts: [],
    guides: [],
  }
}

/**
 * Validate and copy an untrusted `show` or `update` payload; rejects unknown fields and unbounded values.
 * @param value - IPC payload from the product document or a direct caller.
 * @param allowVisible - whether a `visible` field is accepted (show) or reserved (update).
 * @returns a frozen-field copy of the accepted input.
 */
export function parseOverlayStateInput(value: unknown, allowVisible: boolean): DesktopOverlayStateInput {
  if (!isRecord(value)) invalid('state', 'must be an object')
  const allowed = ['visible', 'sessionId', 'phase', 'statusText', 'theme', 'paused', 'takeover', 'stopped',
    'highlights', 'ripples', 'pills', 'pointers', 'callouts', 'guides']
  assertKeys(value, allowed, 'state')
  if (!allowVisible && 'visible' in value) invalid('state.visible', 'is reserved for show and hide')
  const sessionId = readString(value['sessionId'], 'state.sessionId', OVERLAY_MAX_ID, false)
  const phase = readString(value['phase'], 'state.phase', OVERLAY_MAX_ID, false)
  const statusText = readString(value['statusText'], 'state.statusText', OVERLAY_MAX_STATUS, false)
  const input: DesktopOverlayStateInput = {
    ...(value['visible'] === undefined ? {} : { visible: readBoolean(value['visible'], 'state.visible') }),
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(phase === undefined ? {} : { phase }),
    ...(statusText === undefined ? {} : { statusText }),
    ...(value['theme'] === undefined ? {} : { theme: readEnum<OverlayTheme>(value['theme'], THEMES, 'state.theme') }),
    ...(value['paused'] === undefined ? {} : { paused: readBoolean(value['paused'], 'state.paused') }),
    ...(value['takeover'] === undefined ? {} : { takeover: readBoolean(value['takeover'], 'state.takeover') }),
    ...(value['stopped'] === undefined ? {} : { stopped: readBoolean(value['stopped'], 'state.stopped') }),
    ...(value['highlights'] === undefined ? {} : { highlights: readList(value['highlights'], 'state.highlights', parseHighlight) }),
    ...(value['ripples'] === undefined ? {} : { ripples: readList(value['ripples'], 'state.ripples', parseRipple) }),
    ...(value['pills'] === undefined ? {} : { pills: readList(value['pills'], 'state.pills', parsePill) }),
    ...(value['pointers'] === undefined ? {} : { pointers: readList(value['pointers'], 'state.pointers', parsePointer) }),
    ...(value['callouts'] === undefined ? {} : { callouts: readList(value['callouts'], 'state.callouts', parseCallout) }),
    ...(value['guides'] === undefined ? {} : { guides: readList(value['guides'], 'state.guides', parseGuide) }),
  }
  return input
}

/**
 * Merge a validated input onto the previous normalized state.
 * @param previous - current normalized state.
 * @param input - validated merge patch.
 * @param forceVisible - sets visibility explicitly, used by `show` and `hide`.
 * @returns next normalized state with every list present.
 */
export function applyOverlayInput(previous: DesktopOverlayState, input: DesktopOverlayStateInput,
  forceVisible?: boolean): DesktopOverlayState {
  const sessionId = input.sessionId ?? previous.sessionId
  return {
    visible: forceVisible ?? input.visible ?? previous.visible,
    ...(sessionId === undefined ? {} : { sessionId }),
    phase: input.phase ?? previous.phase,
    statusText: input.statusText ?? previous.statusText,
    theme: input.theme ?? previous.theme,
    paused: input.paused ?? previous.paused,
    takeover: input.takeover ?? previous.takeover,
    stopped: input.stopped ?? previous.stopped,
    highlights: input.highlights ?? previous.highlights,
    ripples: input.ripples ?? previous.ripples,
    pills: input.pills ?? previous.pills,
    pointers: input.pointers ?? previous.pointers,
    callouts: input.callouts ?? previous.callouts,
    guides: input.guides ?? previous.guides,
  }
}

/**
 * Validate one control-bar button message.
 * @param value - untrusted IPC payload.
 * @returns accepted bar control action.
 * @throws {OverlayValidationError} when the action is unknown or tries to forge emergency stop.
 */
export function parseOverlayBarControl(value: unknown): DesktopOverlayBarControlKind {
  if (typeof value !== 'string' || !BAR_KINDS.includes(value)) {
    throw new OverlayValidationError('overlay/invalid-control', 'overlay: rejected unknown control-bar action')
  }
  return value as DesktopOverlayBarControlKind
}

/**
 * Runtime guard for one typed control event crossing preload IPC.
 * @param value - event payload delivered by main.
 * @returns whether the payload is a complete typed control event.
 */
export function isDesktopOverlayControlEvent(value: unknown): value is DesktopOverlayControlEvent {
  if (!isRecord(value)) return false
  if (typeof value['kind'] !== 'string' || !CONTROL_KINDS.includes(value['kind'])) return false
  if (typeof value['source'] !== 'string' || !CONTROL_SOURCES.includes(value['source'])) return false
  if (typeof value['at'] !== 'number' || !Number.isFinite(value['at'])) return false
  if (typeof value['paused'] !== 'boolean' || typeof value['takeover'] !== 'boolean' || typeof value['stopped'] !== 'boolean') return false
  return value['sessionId'] === undefined || typeof value['sessionId'] === 'string'
}
