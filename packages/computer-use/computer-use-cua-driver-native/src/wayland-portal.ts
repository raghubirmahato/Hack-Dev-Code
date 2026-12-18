/**
 * Wayland input through the freedesktop `xdg-desktop-portal` RemoteDesktop D-Bus interface, with persistent
 * `restore_token` storage (so the compositor does not re-prompt on every run) and active XKB layout keymap resolution.
 * @module @hackdevcode/dsh-computer-use-cua-driver-native/wayland-portal
 */

import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { HarnessError } from '@hackdevcode/dsh-error'
import { resolveDshHome } from '@hackdevcode/dsh-home-paths'
import type { Chord } from './keys.ts'
import type { CommandRunner, PointerButton } from './displays.ts'
import { evdevCodes } from './wayland.ts'

/** D-Bus bus name for xdg-desktop-portal. */
export const PORTAL_BUS_NAME = 'org.freedesktop.portal.Desktop'
/** D-Bus object path for xdg-desktop-portal. */
export const PORTAL_OBJECT_PATH = '/org/freedesktop/portal/desktop'
/** D-Bus interface for the RemoteDesktop portal. */
export const REMOTE_DESKTOP_INTERFACE = 'org.freedesktop.portal.RemoteDesktop'

/** RemoteDesktop device bitmask flags from org.freedesktop.portal.RemoteDesktop. */
export const PORTAL_DEVICE_KEYBOARD = 1
/** RemoteDesktop pointer bitmask flag. */
export const PORTAL_DEVICE_POINTER = 2
/** RemoteDesktop persistence mode: persist until explicitly revoked by the user. */
export const PORTAL_PERSIST_UNTIL_REVOKED = 2

/** Linux input-event-codes.h pointer button numbers used by `NotifyPointerButton`. */
export const PORTAL_BUTTON_CODES: Readonly<Record<PointerButton, number>> = {
  left: 0x110,
  right: 0x111,
  middle: 0x112,
}

/** Portal Request::Response reply payload (`response === 0` means success). */
export interface PortalResponse<T extends Record<string, unknown> = Record<string, unknown>> {
  readonly response: number
  readonly results: T
}

/** Result dictionary of `RemoteDesktop.CreateSession`. */
export interface PortalCreateSessionResults extends Record<string, unknown> {
  readonly session_handle?: string
}

/** One stream entry returned by `RemoteDesktop.Start` when screencast streams are attached. */
export interface PortalStreamInfo {
  readonly node_id: number
  readonly width?: number
  readonly height?: number
}

/** Stream entry returned by `RemoteDesktop.Start` (object or raw D-Bus `(node_id, props)` tuple). */
export type PortalStreamEntry =
  | PortalStreamInfo
  | readonly [number, Readonly<Record<string, unknown>>?]

/** Result dictionary of `RemoteDesktop.Start`. */
export interface PortalStartResults extends Record<string, unknown> {
  readonly devices?: number
  readonly restore_token?: string
  readonly streams?: readonly PortalStreamEntry[]
}

/** Options passed to `RemoteDesktop.SelectDevices`. */
export interface PortalSelectDevicesOptions {
  readonly handle_token: string
  readonly types: number
  readonly persist_mode: number
  readonly restore_token?: string
}

/**
 * Transport seam for the `org.freedesktop.portal.RemoteDesktop` D-Bus API.
 * Production code uses a persistent Python GLib/Gio helper; tests inject a faked D-Bus portal.
 */
export interface PortalBus {
  /** Probe whether `org.freedesktop.portal.RemoteDesktop` is reachable on the session bus. */
  isAvailable(): Promise<boolean>
  /** Open a new RemoteDesktop portal session handle. */
  createSession(
    options: { readonly handle_token: string; readonly session_handle_token: string },
  ): Promise<PortalResponse<PortalCreateSessionResults>>
  /** Request keyboard + pointer devices and supply an optional saved `restore_token`. */
  selectDevices(sessionHandle: string, options: PortalSelectDevicesOptions): Promise<PortalResponse>
  /** Start the session, returning granted devices and a new or rotated `restore_token`. */
  start(
    sessionHandle: string,
    parentWindow: string,
    options: { readonly handle_token: string },
  ): Promise<PortalResponse<PortalStartResults>>
  /** Move pointer to an absolute stream coordinate. */
  notifyPointerMotionAbsolute(sessionHandle: string, stream: number, x: number, y: number): Promise<void>
  /** Move pointer by a relative delta when no absolute stream id is attached. */
  notifyPointerMotion(sessionHandle: string, dx: number, dy: number): Promise<void>
  /** Press (`state = 1`) or release (`state = 0`) a Linux `BTN_*` button code. */
  notifyPointerButton(sessionHandle: string, button: number, state: 0 | 1): Promise<void>
  /** Scroll vertically (`axis = 0`) or horizontally (`axis = 1`) in discrete wheel steps. */
  notifyPointerAxisDiscrete(sessionHandle: string, axis: 0 | 1, steps: number): Promise<void>
  /** Press or release an X11 keysym (`NotifyKeyboardKeysym`). */
  notifyKeyboardKeysym(sessionHandle: string, keysym: number, state: 0 | 1): Promise<void>
  /** Press or release a physical evdev keycode (`NotifyKeyboardKeycode`). */
  notifyKeyboardKeycode(sessionHandle: string, keycode: number, state: 0 | 1): Promise<void>
  /** Close the portal session and release any underlying bus connection. */
  closeSession(sessionHandle: string): Promise<void>
  /** Release any underlying transport/helper process when no session is open. */
  dispose?(): void
}

/** Persisted restore token record stored on disk between runs. */
export interface StoredRestoreToken {
  readonly restoreToken: string
  readonly updatedAt: string
  readonly desktop?: string
}

/** Persistence seam for the RemoteDesktop `restore_token`. */
export interface PortalRestoreTokenStore {
  /** Load the previously saved restore token, or undefined when none is stored. */
  load(): Promise<string | undefined>
  /** Save a new or rotated restore token. */
  save(token: string, desktop?: string): Promise<void>
  /** Delete any stored token (called when the compositor rejects a stale or revoked token). */
  clear(): Promise<void>
}

/**
 * File-backed restore token store under `<dshHome>/cua/wayland-portal-token.json` (or an explicit path).
 * @param filePath - explicit JSON file path, or omit to use the Hack Dev Code home directory.
 * @param env - process environment used when resolving the Hack Dev Code home.
 * @returns a restore token store.
 */
export function createFileRestoreTokenStore(
  filePath?: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): PortalRestoreTokenStore {
  const path = filePath ?? join(resolveDshHome(undefined, { ...env }), 'cua', 'wayland-portal-token.json')
  return {
    async load(): Promise<string | undefined> {
      try {
        const raw = await readFile(path, 'utf8')
        const parsed = JSON.parse(raw) as Partial<StoredRestoreToken>
        return typeof parsed.restoreToken === 'string' && parsed.restoreToken.trim().length > 0
          ? parsed.restoreToken.trim()
          : undefined
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
        // Corrupt or unreadable token file is treated as absent so the portal can issue a fresh token.
        return undefined
      }
    },
    async save(token: string, desktop?: string): Promise<void> {
      const dir = dirname(path)
      await mkdir(dir, { recursive: true, mode: 0o700 })
      const payload: StoredRestoreToken = {
        restoreToken: token,
        updatedAt: new Date().toISOString(),
        ...(desktop !== undefined && desktop.length > 0 ? { desktop } : {}),
      }
      const tmpPath = `${path}.${String(process.pid)}.${randomBytes(6).toString('hex')}.tmp`
      try {
        await writeFile(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
        await chmod(tmpPath, 0o600).catch(() => {})
        await rename(tmpPath, path)
      } catch (error) {
        await rm(tmpPath, { force: true }).catch(() => {})
        throw error
      }
    },
    async clear(): Promise<void> {
      await rm(path, { force: true })
    },
  }
}

/** Detected active XKB keyboard layout and optional variant. */
export interface XkbLayoutInfo {
  /** Normalized base layout code, such as `us`, `de`, `fr`, `gb`, `es`, `dvorak`, or `colemak`. */
  readonly layout: string
  /** Optional XKB variant, such as `nodeadkeys`, `oss`, `dvorak`, or `colemak`. */
  readonly variant?: string
  /** Where the layout was detected from. */
  readonly source: 'env' | 'gnome' | 'sway' | 'hyprland' | 'localectl' | 'setxkbmap' | 'default'
}

/** Supported normalized XKB layout identifiers with explicit physical keycode tables. */
export const SUPPORTED_XKB_LAYOUTS = ['us', 'de', 'fr', 'gb', 'es', 'dvorak', 'colemak'] as const

/** Physical evdev keycode plus modifiers needed to produce a keysym/character under an active XKB layout. */
export interface XkbKeyStroke {
  /** Linux evdev keycode (e.g., 21 for the QWERTY Y / QWERTZ Z physical key). */
  readonly keycode: number
  /** Whether Left Shift (evdev 42) must be held. */
  readonly shift?: boolean
  /** Whether Right Alt / AltGr (evdev 100) must be held. */
  readonly altGr?: boolean
}

const EVDEV_LSHIFT = 42
const EVDEV_ALTGR = 100

/**
 * Normalize an XKB layout name/description (e.g. `German (no dead keys)`, `fr+oss`, `us(dvorak)`) into layout + variant.
 * @param rawLayout - raw XKB layout name or description.
 * @param rawVariant - optional raw XKB variant name.
 * @returns normalized layout and optional variant.
 */
export function normalizeXkbLayout(rawLayout: string, rawVariant?: string): { readonly layout: string; readonly variant?: string } {
  let layout = rawLayout.trim().toLowerCase()
  let variant = rawVariant?.trim().toLowerCase()
  if (layout.includes(',')) layout = layout.split(',')[0]?.trim() ?? layout
  if (variant?.includes(',')) variant = variant.split(',')[0]?.trim()
  const plus = /^([a-z0-9_-]+)\+([a-z0-9_-]+)$/u.exec(layout)
  if (plus?.[1] !== undefined && plus[2] !== undefined) {
    layout = plus[1]
    variant = variant && variant.length > 0 ? variant : plus[2]
  }
  const paren = /^([a-z0-9_-]+)\(([^)]+)\)$/u.exec(layout)
  if (paren?.[1] !== undefined && paren[2] !== undefined) {
    layout = paren[1]
    variant = variant && variant.length > 0 ? variant : paren[2].trim()
  }
  if (variant === 'dvorak' || layout.includes('dvorak')) return { layout: 'dvorak', variant: variant || 'dvorak' }
  if (variant === 'colemak' || layout.includes('colemak')) return { layout: 'colemak', variant: variant || 'colemak' }
  const friendly: Readonly<Record<string, string>> = {
    english: 'us',
    'english (us)': 'us',
    'english (uk)': 'gb',
    'english (united kingdom)': 'gb',
    german: 'de',
    deutsch: 'de',
    french: 'fr',
    spanish: 'es',
    espanol: 'es',
  }
  for (const [label, code] of Object.entries(friendly)) {
    if (layout === label || layout.startsWith(`${label} (`)) {
      layout = code
      break
    }
  }
  return { layout: layout.length > 0 ? layout : 'us', ...(variant && variant.length > 0 ? { variant } : {}) }
}

/**
 * Parse GNOME `gsettings get org.gnome.desktop.input-sources mru-sources` (or `sources`) output.
 * Example: `[('xkb', 'de+nodeadkeys'), ('xkb', 'us')]`.
 * @param output - gsettings stdout.
 * @returns parsed layout info, or undefined when none is present.
 */
export function parseGnomeInputSources(output: string): XkbLayoutInfo | undefined {
  const match = /\(\s*'xkb'\s*,\s*'([^']+)'\s*\)/u.exec(output)
  if (match?.[1] === undefined) return undefined
  return { ...normalizeXkbLayout(match[1]), source: 'gnome' }
}

/**
 * Parse Sway `swaymsg -t get_inputs` JSON for the first keyboard's active XKB layout.
 * @param json - swaymsg stdout.
 * @returns parsed layout info, or undefined.
 */
export function parseSwayActiveLayout(json: string): XkbLayoutInfo | undefined {
  let inputs: unknown
  try {
    inputs = JSON.parse(json)
  } catch (error) {
    void error // Invalid or empty swaymsg JSON falls through to next layout detector.
    return undefined
  }
  if (!Array.isArray(inputs)) return undefined
  for (const entry of inputs) {
    if (typeof entry !== 'object' || entry === null) continue
    const rec = entry as { type?: unknown; xkb_active_layout_name?: unknown }
    if (rec.type === 'keyboard' && typeof rec.xkb_active_layout_name === 'string' && rec.xkb_active_layout_name.trim().length > 0) {
      return { ...normalizeXkbLayout(rec.xkb_active_layout_name), source: 'sway' }
    }
  }
  return undefined
}

/**
 * Parse Hyprland `hyprctl devices -j` JSON for the main keyboard's active keymap.
 * @param json - hyprctl stdout.
 * @returns parsed layout info, or undefined.
 */
export function parseHyprlandActiveKeymap(json: string): XkbLayoutInfo | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch (error) {
    void error // Invalid or empty hyprctl JSON falls through to next layout detector.
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined
  const keyboards: readonly unknown[] = Array.isArray((parsed as { keyboards?: unknown }).keyboards)
    ? (parsed as { keyboards: readonly unknown[] }).keyboards
    : []
  if (keyboards.length === 0) return undefined
  const ordered = [...keyboards].sort((a, b) => {
    const aMain = typeof a === 'object' && a !== null && (a as { main?: unknown }).main === true ? 0 : 1
    const bMain = typeof b === 'object' && b !== null && (b as { main?: unknown }).main === true ? 0 : 1
    return aMain - bMain
  })
  for (const kb of ordered) {
    if (typeof kb !== 'object' || kb === null) continue
    const keymap = (kb as { active_keymap?: unknown }).active_keymap
    if (typeof keymap === 'string' && keymap.trim().length > 0) {
      return { ...normalizeXkbLayout(keymap), source: 'hyprland' }
    }
  }
  return undefined
}

/**
 * Parse `localectl status` output for `X11 Layout:` and `X11 Variant:`.
 * @param output - localectl stdout.
 * @returns parsed layout info, or undefined.
 */
export function parseLocalectlStatus(output: string): XkbLayoutInfo | undefined {
  const layout = /^\s*X11 Layout:\s*(.+)$/imu.exec(output)?.[1]?.trim()
  if (layout === undefined || layout.length === 0 || layout === '(unset)') return undefined
  const variant = /^\s*X11 Variant:\s*(.+)$/imu.exec(output)?.[1]?.trim()
  return { ...normalizeXkbLayout(layout, variant === '(unset)' ? undefined : variant), source: 'localectl' }
}

/**
 * Parse `setxkbmap -query` output for `layout:` and `variant:`.
 * @param output - setxkbmap stdout.
 * @returns parsed layout info, or undefined.
 */
export function parseSetxkbmapQuery(output: string): XkbLayoutInfo | undefined {
  const layout = /^\s*layout:\s*(.+)$/imu.exec(output)?.[1]?.trim()
  if (layout === undefined || layout.length === 0) return undefined
  const variant = /^\s*variant:\s*(.+)$/imu.exec(output)?.[1]?.trim()
  return { ...normalizeXkbLayout(layout, variant), source: 'setxkbmap' }
}

/**
 * Detect the active XKB keyboard layout of the Linux Wayland session.
 * Checks `XKB_DEFAULT_LAYOUT`, GNOME `gsettings`, Sway `swaymsg`, Hyprland `hyprctl`, `localectl`, and `setxkbmap`,
 * falling back to `us`.
 * @param run - command runner for compositor/system queries.
 * @param env - process environment.
 * @returns detected active XKB layout.
 */
export async function detectXkbLayout(
  run: CommandRunner,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<XkbLayoutInfo> {
  const envLayout = env['XKB_DEFAULT_LAYOUT']?.trim()
  if (envLayout !== undefined && envLayout.length > 0) {
    return { ...normalizeXkbLayout(envLayout, env['XKB_DEFAULT_VARIANT']), source: 'env' }
  }
  const desktop = (env['XDG_CURRENT_DESKTOP'] ?? '').toLowerCase()
  if (desktop.includes('gnome')) {
    const mru = await run('gsettings', ['get', 'org.gnome.desktop.input-sources', 'mru-sources'], 3000).catch(() => '')
    const parsedMru = parseGnomeInputSources(mru)
    if (parsedMru !== undefined) return parsedMru
    const sources = await run('gsettings', ['get', 'org.gnome.desktop.input-sources', 'sources'], 3000).catch(() => '')
    const parsedSources = parseGnomeInputSources(sources)
    if (parsedSources !== undefined) return parsedSources
  }
  if ((env['SWAYSOCK'] ?? '').length > 0) {
    const sway = await run('swaymsg', ['-t', 'get_inputs', '--raw'], 3000).catch(() => '')
    const parsed = parseSwayActiveLayout(sway)
    if (parsed !== undefined) return parsed
  }
  if ((env['HYPRLAND_INSTANCE_SIGNATURE'] ?? '').length > 0) {
    const hypr = await run('hyprctl', ['devices', '-j'], 3000).catch(() => '')
    const parsed = parseHyprlandActiveKeymap(hypr)
    if (parsed !== undefined) return parsed
  }
  const localectl = await run('localectl', ['status'], 3000).catch(() => '')
  const parsedLocalectl = parseLocalectlStatus(localectl)
  if (parsedLocalectl !== undefined) return parsedLocalectl
  const setxkbmap = await run('setxkbmap', ['-query'], 3000).catch(() => '')
  const parsedSetxkbmap = parseSetxkbmapQuery(setxkbmap)
  if (parsedSetxkbmap !== undefined) return parsedSetxkbmap
  return { layout: 'us', source: 'default' }
}

/** X11 keysym numbers (X11/keysymdef.h) for named keys produced by `parseKeys`. */
const X11_KEYSYMS: Readonly<Record<string, number>> = {
  ctrl: 0xFFE3, // Control_L
  shift: 0xFFE1, // Shift_L
  alt: 0xFFE9, // Alt_L
  super: 0xFFEB, // Super_L
  Return: 0xFF0D,
  Tab: 0xFF09,
  space: 0x0020,
  Escape: 0xFF1B,
  BackSpace: 0xFF08,
  Delete: 0xFFFF,
  Insert: 0xFF63,
  Home: 0xFF50,
  End: 0xFF57,
  Prior: 0xFF55,
  Next: 0xFF56,
  Up: 0xFF52,
  Down: 0xFF54,
  Left: 0xFF51,
  Right: 0xFF53,
  Menu: 0xFF67,
  Caps_Lock: 0xFFE5,
  Num_Lock: 0xFF7F,
  Scroll_Lock: 0xFF14,
  Print: 0xFF61,
  Pause: 0xFF13,
  XF86AudioRaiseVolume: 0x1008FF13,
  XF86AudioLowerVolume: 0x1008FF11,
  XF86AudioMute: 0x1008FF12,
  XF86AudioPlay: 0x1008FF14,
  XF86AudioNext: 0x1008FF17,
  XF86AudioPrev: 0x1008FF16,
  semicolon: 0x003B,
  equal: 0x003D,
  comma: 0x002C,
  minus: 0x002D,
  period: 0x002E,
  slash: 0x002F,
  grave: 0x0060,
  bracketleft: 0x005B,
  backslash: 0x005C,
  bracketright: 0x005D,
  apostrophe: 0x0027,
  plus: 0x002B,
  KP_0: 0xFFB0, KP_1: 0xFFB1, KP_2: 0xFFB2, KP_3: 0xFFB3, KP_4: 0xFFB4,
  KP_5: 0xFFB5, KP_6: 0xFFB6, KP_7: 0xFFB7, KP_8: 0xFFB8, KP_9: 0xFFB9,
}

/**
 * Resolve an X11 keysym name (such as `ctrl`, `Return`, `F5`, or `a`) to its numeric X11 keysym code.
 * @param name - X11 key name from `parseKeys`.
 * @returns numeric X11 keysym.
 * @throws when the name cannot be mapped to a keysym.
 */
export function resolveX11Keysym(name: string): number {
  const fn = /^F(\d{1,2})$/u.exec(name)
  if (fn?.[1] !== undefined) {
    const n = Number(fn[1])
    if (n >= 1 && n <= 35) return 0xFFBE + (n - 1)
  }
  const direct = X11_KEYSYMS[name]
  if (direct !== undefined) return direct
  if (Array.from(name).length === 1) return charToKeysym(name)
  throw new HarnessError(
    `Key "${name}" has no X11 keysym mapping for Wayland RemoteDesktop portal`,
    'WAYLAND_PORTAL_UNKNOWN_KEYSYM',
  )
}

/**
 * Convert one Unicode character into an X11 keysym suitable for `NotifyKeyboardKeysym`.
 * Printable ASCII (`0x20`–`0x7E`) and Latin-1 (`0xA0`–`0xFF`) map directly to their code point;
 * newline maps to Return (`0xFF0D`), tab to Tab (`0xFF09`), and all other Unicode characters use `0x01000000 | cp`.
 * @param char - single Unicode character (one code point).
 * @returns numeric X11 keysym.
 */
export function charToKeysym(char: string): number {
  if (char === '\n' || char === '\r') return 0xFF0D
  if (char === '\t') return 0xFF09
  const cp = char.codePointAt(0)
  if (cp === undefined) {
    throw new HarnessError('Cannot resolve keysym for empty character', 'WAYLAND_PORTAL_EMPTY_CHAR')
  }
  if ((cp >= 0x20 && cp <= 0x7E) || (cp >= 0xA0 && cp <= 0xFF)) return cp
  return 0x01000000 | cp
}

/** US QWERTY physical keymap for shifted punctuation and ASCII characters. */
const US_CHAR_MAP: Readonly<Record<string, XkbKeyStroke>> = {
  ' ': { keycode: 57 }, '\t': { keycode: 15 }, '\n': { keycode: 28 },
  '`': { keycode: 41 }, '~': { keycode: 41, shift: true },
  '1': { keycode: 2 }, '!': { keycode: 2, shift: true },
  '2': { keycode: 3 }, '@': { keycode: 3, shift: true },
  '3': { keycode: 4 }, '#': { keycode: 4, shift: true },
  '4': { keycode: 5 }, '$': { keycode: 5, shift: true },
  '5': { keycode: 6 }, '%': { keycode: 6, shift: true },
  '6': { keycode: 7 }, '^': { keycode: 7, shift: true },
  '7': { keycode: 8 }, '&': { keycode: 8, shift: true },
  '8': { keycode: 9 }, '*': { keycode: 9, shift: true },
  '9': { keycode: 10 }, '(': { keycode: 10, shift: true },
  '0': { keycode: 11 }, ')': { keycode: 11, shift: true },
  '-': { keycode: 12 }, '_': { keycode: 12, shift: true },
  '=': { keycode: 13 }, '+': { keycode: 13, shift: true },
  '[': { keycode: 26 }, '{': { keycode: 26, shift: true },
  ']': { keycode: 27 }, '}': { keycode: 27, shift: true },
  '\\': { keycode: 43 }, '|': { keycode: 43, shift: true },
  ';': { keycode: 39 }, ':': { keycode: 39, shift: true },
  '\'': { keycode: 40 }, '"': { keycode: 40, shift: true },
  ',': { keycode: 51 }, '<': { keycode: 51, shift: true },
  '.': { keycode: 52 }, '>': { keycode: 52, shift: true },
  '/': { keycode: 53 }, '?': { keycode: 53, shift: true },
  q: { keycode: 16 }, w: { keycode: 17 }, e: { keycode: 18 }, r: { keycode: 19 }, t: { keycode: 20 },
  y: { keycode: 21 }, u: { keycode: 22 }, i: { keycode: 23 }, o: { keycode: 24 }, p: { keycode: 25 },
  a: { keycode: 30 }, s: { keycode: 31 }, d: { keycode: 32 }, f: { keycode: 33 }, g: { keycode: 34 },
  h: { keycode: 35 }, j: { keycode: 36 }, k: { keycode: 37 }, l: { keycode: 38 },
  z: { keycode: 44 }, x: { keycode: 45 }, c: { keycode: 46 }, v: { keycode: 47 }, b: { keycode: 48 },
  n: { keycode: 49 }, m: { keycode: 50 },
}

/** Per-layout character overrides relative to US QWERTY evdev codes. */
const XKB_LAYOUT_OVERRIDES: Readonly<Record<string, Readonly<Record<string, XkbKeyStroke>>>> = {
  // German QWERTZ
  de: {
    y: { keycode: 44 }, z: { keycode: 21 },
    '-': { keycode: 53 }, _: { keycode: 53, shift: true },
    '+': { keycode: 27 }, '*': { keycode: 27, shift: true }, '~': { keycode: 27, altGr: true },
    '#': { keycode: 43 }, '\'': { keycode: 43, shift: true },
    '/': { keycode: 8, shift: true }, '(': { keycode: 9, shift: true }, ')': { keycode: 10, shift: true },
    '=': { keycode: 11, shift: true }, '?': { keycode: 12, shift: true }, '\\': { keycode: 12, altGr: true },
    '"': { keycode: 3, shift: true }, '&': { keycode: 7, shift: true },
    ';': { keycode: 51, shift: true }, ':': { keycode: 52, shift: true },
    '@': { keycode: 16, altGr: true }, '[': { keycode: 9, altGr: true }, ']': { keycode: 10, altGr: true },
    '{': { keycode: 8, altGr: true }, '}': { keycode: 11, altGr: true }, '|': { keycode: 86, altGr: true },
    '<': { keycode: 86 }, '>': { keycode: 86, shift: true },
    '^': { keycode: 41 }, '`': { keycode: 13, shift: true },
    '\u00FC': { keycode: 26 }, '\u00F6': { keycode: 39 }, '\u00E4': { keycode: 40 }, '\u00DF': { keycode: 12 },
  },
  // French AZERTY
  fr: {
    a: { keycode: 16 }, z: { keycode: 17 }, q: { keycode: 30 }, m: { keycode: 39 }, w: { keycode: 44 },
    '1': { keycode: 2, shift: true }, '2': { keycode: 3, shift: true }, '3': { keycode: 4, shift: true },
    '4': { keycode: 5, shift: true }, '5': { keycode: 6, shift: true }, '6': { keycode: 7, shift: true },
    '7': { keycode: 8, shift: true }, '8': { keycode: 9, shift: true }, '9': { keycode: 10, shift: true },
    '0': { keycode: 11, shift: true },
    '&': { keycode: 2 }, '"': { keycode: 4 }, '\'': { keycode: 5 }, '(': { keycode: 6 }, '-': { keycode: 7 },
    '_': { keycode: 9 }, ')': { keycode: 12 }, '=': { keycode: 13 }, '+': { keycode: 13, shift: true },
    ',': { keycode: 50 }, '?': { keycode: 50, shift: true },
    ';': { keycode: 51 }, '.': { keycode: 51, shift: true },
    ':': { keycode: 52 }, '/': { keycode: 52, shift: true },
    '!': { keycode: 53 }, '*': { keycode: 43 }, '$': { keycode: 27 }, '%': { keycode: 40, shift: true },
    '<': { keycode: 86 }, '>': { keycode: 86, shift: true },
    '~': { keycode: 3, altGr: true }, '`': { keycode: 8, altGr: true }, '^': { keycode: 10, altGr: true },
    '@': { keycode: 11, altGr: true }, '#': { keycode: 4, altGr: true },
    '[': { keycode: 6, altGr: true }, ']': { keycode: 12, altGr: true },
    '{': { keycode: 5, altGr: true }, '}': { keycode: 13, altGr: true },
    '\\': { keycode: 9, altGr: true }, '|': { keycode: 7, altGr: true },
    '\u00E9': { keycode: 3 }, '\u00E8': { keycode: 8 }, '\u00E7': { keycode: 10 }, '\u00E0': { keycode: 11 },
  },
  // UK QWERTY
  gb: {
    '"': { keycode: 3, shift: true }, '@': { keycode: 40, shift: true },
    '#': { keycode: 43 }, '~': { keycode: 43, shift: true },
    '\\': { keycode: 86 }, '|': { keycode: 86, shift: true },
    '\u00A3': { keycode: 4, shift: true },
  },
  // Spanish QWERTY
  es: {
    '-': { keycode: 53 }, '_': { keycode: 53, shift: true },
    '+': { keycode: 27 }, '*': { keycode: 27, shift: true },
    ';': { keycode: 51, shift: true }, ':': { keycode: 52, shift: true },
    '"': { keycode: 3, shift: true }, '&': { keycode: 7, shift: true }, '/': { keycode: 8, shift: true },
    '(': { keycode: 9, shift: true }, ')': { keycode: 10, shift: true },
    '=': { keycode: 11, shift: true }, '\'': { keycode: 12 }, '?': { keycode: 12, shift: true },
    '<': { keycode: 86 }, '>': { keycode: 86, shift: true },
    '|': { keycode: 2, altGr: true }, '@': { keycode: 3, altGr: true }, '#': { keycode: 4, altGr: true },
    '~': { keycode: 5, altGr: true }, '\\': { keycode: 41, altGr: true },
    '[': { keycode: 26, altGr: true }, ']': { keycode: 27, altGr: true },
    '{': { keycode: 40, altGr: true }, '}': { keycode: 43, altGr: true },
    '\u00F1': { keycode: 39 },
  },
  // US Dvorak
  dvorak: {
    '\'': { keycode: 16 }, '"': { keycode: 16, shift: true },
    ',': { keycode: 17 }, '<': { keycode: 17, shift: true },
    '.': { keycode: 18 }, '>': { keycode: 18, shift: true },
    p: { keycode: 19 }, y: { keycode: 20 }, f: { keycode: 21 }, g: { keycode: 22 }, c: { keycode: 23 },
    r: { keycode: 24 }, l: { keycode: 25 }, '/': { keycode: 26 }, '?': { keycode: 26, shift: true },
    '=': { keycode: 27 }, '+': { keycode: 27, shift: true },
    a: { keycode: 30 }, o: { keycode: 31 }, e: { keycode: 32 }, u: { keycode: 33 }, i: { keycode: 34 },
    d: { keycode: 35 }, h: { keycode: 36 }, t: { keycode: 37 }, n: { keycode: 38 }, s: { keycode: 39 },
    '-': { keycode: 40 }, '_': { keycode: 40, shift: true },
    ';': { keycode: 44 }, ':': { keycode: 44, shift: true },
    q: { keycode: 45 }, j: { keycode: 46 }, k: { keycode: 47 }, x: { keycode: 48 }, b: { keycode: 49 },
    m: { keycode: 50 }, w: { keycode: 51 }, v: { keycode: 52 }, z: { keycode: 53 },
    '[': { keycode: 12 }, '{': { keycode: 12, shift: true },
    ']': { keycode: 13 }, '}': { keycode: 13, shift: true },
  },
  // US Colemak
  colemak: {
    f: { keycode: 18 }, p: { keycode: 19 }, g: { keycode: 20 }, j: { keycode: 21 }, l: { keycode: 22 },
    u: { keycode: 23 }, y: { keycode: 24 }, ';': { keycode: 25 }, ':': { keycode: 25, shift: true },
    r: { keycode: 31 }, s: { keycode: 32 }, t: { keycode: 33 }, d: { keycode: 34 },
    n: { keycode: 36 }, e: { keycode: 37 }, i: { keycode: 38 }, o: { keycode: 39 },
    k: { keycode: 49 },
  },
}

/** X11 named punctuation to character for XKB layout lookup. */
const X11_SYMBOL_CHAR: Readonly<Record<string, string>> = {
  semicolon: ';',
  equal: '=',
  comma: ',',
  minus: '-',
  period: '.',
  slash: '/',
  grave: '`',
  bracketleft: '[',
  backslash: '\\',
  bracketright: ']',
  apostrophe: '\'',
  plus: '+',
  space: ' ',
}

/**
 * Resolve one character to its physical evdev keycode + shift/AltGr modifiers under an active XKB layout.
 * @param char - single character.
 * @param layout - normalized XKB layout code (e.g. `us`, `de`, `fr`, `dvorak`).
 * @returns keystroke, or undefined when the character is outside the static layout table (caller can use keysym).
 */
export function xkbKeyStrokeForChar(char: string, layout: string): XkbKeyStroke | undefined {
  const normalized = normalizeXkbLayout(layout).layout
  const overrides = XKB_LAYOUT_OVERRIDES[normalized]
  const exactOverride = overrides?.[char]
  if (exactOverride !== undefined) return exactOverride
  const lower = char.toLowerCase()
  const isUpper = char !== lower && char === char.toUpperCase()
  if (isUpper) {
    const base = overrides?.[lower] ?? US_CHAR_MAP[lower]
    if (base !== undefined) return { keycode: base.keycode, shift: true, ...(base.altGr ? { altGr: true } : {}) }
  }
  const baseOverride = overrides?.[lower]
  if (baseOverride !== undefined && char === lower) return baseOverride
  return US_CHAR_MAP[char]
}

/**
 * Resolve an X11 keysym name (from `parseKeys`) to layout-aware physical evdev keycodes under the active XKB layout.
 * Modifiers, arrows, and function keys remain position-independent; letters and punctuation follow the XKB layout.
 * @param name - X11 keysym name such as `ctrl`, `z`, `slash`, or `Return`.
 * @param layout - active XKB layout code (default `us`).
 * @returns evdev keycodes in press order (including Shift/AltGr when required by the layout).
 */
export function evdevCodesForXkbLayout(name: string, layout = 'us'): readonly number[] {
  const char = name.length === 1 ? name : X11_SYMBOL_CHAR[name]
  if (char !== undefined) {
    const stroke = xkbKeyStrokeForChar(char, layout)
    if (stroke !== undefined) {
      const codes: number[] = []
      if (stroke.shift === true) codes.push(EVDEV_LSHIFT)
      if (stroke.altGr === true) codes.push(EVDEV_ALTGR)
      codes.push(stroke.keycode)
      return codes
    }
  }
  return evdevCodes(name)
}

/**
 * Persistent Python 3 D-Bus helper script implementing `org.freedesktop.portal.RemoteDesktop` over Gio/GLib.
 * Reads one JSON command per line from stdin and emits one JSON reply per line on stdout.
 * Keeps the session bus connection alive for the entire RemoteDesktop session lifetime.
 */
export const WAYLAND_PORTAL_HELPER = String.raw`
import json, sys
import gi
gi.require_version('Gio', '2.0')
gi.require_version('GLib', '2.0')
from gi.repository import Gio, GLib

BUS_NAME = 'org.freedesktop.portal.Desktop'
OBJ_PATH = '/org/freedesktop/portal/desktop'
RD_IFACE = 'org.freedesktop.portal.RemoteDesktop'
REQ_IFACE = 'org.freedesktop.portal.Request'
SESS_IFACE = 'org.freedesktop.portal.Session'

bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
loop = GLib.MainLoop()

def to_variant_dict(d):
    out = {}
    for k, v in d.items():
        if isinstance(v, bool):
            out[k] = GLib.Variant('b', v)
        elif isinstance(v, int):
            out[k] = GLib.Variant('u', v) if v >= 0 else GLib.Variant('i', v)
        elif isinstance(v, str):
            out[k] = GLib.Variant('s', v)
    return out

def expected_request_path(handle_token):
    if not handle_token:
        return None
    unique = bus.get_unique_name() or ''
    sender = unique.lstrip(':').replace('.', '_')
    if not sender:
        return None
    return f'/org/freedesktop/portal/desktop/request/{sender}/{handle_token}'

def normalize_results(results):
    if not isinstance(results, dict):
        return {}
    out = dict(results)
    streams = out.get('streams')
    if isinstance(streams, (list, tuple)):
        norm = []
        for entry in streams:
            if isinstance(entry, dict) and 'node_id' in entry:
                norm.append(entry)
            elif isinstance(entry, (list, tuple)) and len(entry) >= 1:
                item = {'node_id': int(entry[0])}
                props = entry[1] if len(entry) > 1 and isinstance(entry[1], dict) else {}
                size = props.get('size')
                if isinstance(size, (list, tuple)) and len(size) >= 2:
                    item['width'] = int(size[0])
                    item['height'] = int(size[1])
                norm.append(item)
        out['streams'] = norm
    return out

def wait_request(method, signature, args, handle_token=None, timeout_ms=120000):
    res_box = {}
    def on_signal(_conn, _sender, _path, _iface, _signal, params):
        code, results = params.unpack()
        res_box['response'] = int(code)
        res_box['results'] = normalize_results(results)
        loop.quit()
    expected = expected_request_path(handle_token)
    sub_id = None
    tid = None
    try:
        if expected:
            sub_id = bus.signal_subscribe(BUS_NAME, REQ_IFACE, 'Response', expected, None, Gio.DBusSignalFlags.NONE, on_signal)
        reply = bus.call_sync(BUS_NAME, OBJ_PATH, RD_IFACE, method, GLib.Variant(signature, args), None, Gio.DBusCallFlags.NONE, 30000, None)
        req_path = reply.unpack()[0]
        if req_path != expected:
            if sub_id is not None:
                bus.signal_unsubscribe(sub_id)
            sub_id = bus.signal_subscribe(BUS_NAME, REQ_IFACE, 'Response', req_path, None, Gio.DBusSignalFlags.NONE, on_signal)
        if 'response' not in res_box:
            tid = GLib.timeout_add(timeout_ms, lambda: (res_box.setdefault('timeout', True), loop.quit(), False)[-1])
            loop.run()
    finally:
        if sub_id is not None:
            bus.signal_unsubscribe(sub_id)
        if tid is not None and not res_box.get('timeout'):
            GLib.source_remove(tid)
    if res_box.get('timeout'):
        raise TimeoutError(f'Portal {method} timed out')
    return {'response': res_box.get('response', 2), 'results': res_box.get('results', {})}

def handle(cmd):
    op = cmd['op']
    if op == 'probe':
        intro = bus.call_sync(BUS_NAME, OBJ_PATH, 'org.freedesktop.DBus.Introspectable', 'Introspect', None, None, Gio.DBusCallFlags.NONE, 3000, None)
        return {'available': RD_IFACE in intro.unpack()[0]}
    if op == 'create_session':
        opts = cmd['options']
        return wait_request('CreateSession', '(a{sv})', (to_variant_dict(opts),), opts.get('handle_token'))
    if op == 'select_devices':
        opts = cmd['options']
        return wait_request('SelectDevices', '(oa{sv})', (cmd['session'], to_variant_dict(opts)), opts.get('handle_token'))
    if op == 'start':
        opts = cmd['options']
        return wait_request('Start', '(osa{sv})', (cmd['session'], cmd.get('parent', ''), to_variant_dict(opts)), opts.get('handle_token'))
    if op == 'pointer_abs':
        bus.call_sync(BUS_NAME, OBJ_PATH, RD_IFACE, 'NotifyPointerMotionAbsolute', GLib.Variant('(oa{sv}udd)', (cmd['session'], {}, int(cmd['stream']), float(cmd['x']), float(cmd['y']))), None, Gio.DBusCallFlags.NONE, 5000, None)
        return {}
    if op == 'pointer_rel':
        bus.call_sync(BUS_NAME, OBJ_PATH, RD_IFACE, 'NotifyPointerMotion', GLib.Variant('(oa{sv}dd)', (cmd['session'], {}, float(cmd['dx']), float(cmd['dy']))), None, Gio.DBusCallFlags.NONE, 5000, None)
        return {}
    if op == 'pointer_button':
        bus.call_sync(BUS_NAME, OBJ_PATH, RD_IFACE, 'NotifyPointerButton', GLib.Variant('(oa{sv}iu)', (cmd['session'], {}, int(cmd['button']), int(cmd['state']))), None, Gio.DBusCallFlags.NONE, 5000, None)
        return {}
    if op == 'pointer_axis':
        bus.call_sync(BUS_NAME, OBJ_PATH, RD_IFACE, 'NotifyPointerAxisDiscrete', GLib.Variant('(oa{sv}ui)', (cmd['session'], {}, int(cmd['axis']), int(cmd['steps']))), None, Gio.DBusCallFlags.NONE, 5000, None)
        return {}
    if op == 'key_sym':
        bus.call_sync(BUS_NAME, OBJ_PATH, RD_IFACE, 'NotifyKeyboardKeysym', GLib.Variant('(oa{sv}iu)', (cmd['session'], {}, int(cmd['keysym']), int(cmd['state']))), None, Gio.DBusCallFlags.NONE, 5000, None)
        return {}
    if op == 'key_code':
        bus.call_sync(BUS_NAME, OBJ_PATH, RD_IFACE, 'NotifyKeyboardKeycode', GLib.Variant('(oa{sv}iu)', (cmd['session'], {}, int(cmd['keycode']), int(cmd['state']))), None, Gio.DBusCallFlags.NONE, 5000, None)
        return {}
    if op == 'close_session':
        bus.call_sync(BUS_NAME, cmd['session'], SESS_IFACE, 'Close', None, None, Gio.DBusCallFlags.NONE, 3000, None)
        return {}
    raise ValueError(f'unknown op {op}')

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    rid = None
    try:
        req = json.loads(line)
        rid = req.get('id')
        data = handle(req)
        sys.stdout.write(json.dumps({'id': rid, 'ok': True, 'data': data}, default=str) + '\n')
    except Exception as exc:
        sys.stdout.write(json.dumps({'id': rid, 'ok': False, 'error': str(exc)}) + '\n')
    sys.stdout.flush()
`.trim()

/**
 * Create a real D-Bus `PortalBus` backed by a persistent Python 3 GLib/Gio helper process.
 * @param pythonBin - Python 3 executable path (default `python3`).
 * @returns a PortalBus instance.
 */
export function createPythonPortalBus(pythonBin = 'python3'): PortalBus {
  let child: ReturnType<typeof spawn> | undefined
  let reader: ReturnType<typeof createInterface> | undefined
  let nextId = 1
  const inflight = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()

  const stopChild = (reason: Error): void => {
    const proc = child
    child = undefined
    const rl = reader
    reader = undefined
    if (rl !== undefined) rl.close()
    if (proc !== undefined) {
      proc.kill()
    }
    for (const pending of inflight.values()) pending.reject(reason)
    inflight.clear()
  }

  const ensureChild = (): NonNullable<typeof child> => {
    if (child !== undefined && child.exitCode === null && !child.killed) return child
    const proc = spawn(pythonBin, ['-u', '-c', WAYLAND_PORTAL_HELPER], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    child = proc
    proc.stderr.resume()
    proc.stdin.on('error', () => {})
    const rl = createInterface({ input: proc.stdout })
    reader = rl
    rl.on('line', (line) => {
      if (line.trim().length === 0) return
      let parsed: { id?: number; ok?: boolean; data?: unknown; error?: string }
      try {
        parsed = JSON.parse(line) as typeof parsed
      } catch (error) {
        void error // Non-JSON diagnostic line on stdout is ignored.
        return
      }
      if (typeof parsed.id !== 'number') return
      const entry = inflight.get(parsed.id)
      if (entry === undefined) return
      inflight.delete(parsed.id)
      if (parsed.ok === true) entry.resolve(parsed.data)
      else entry.reject(new HarnessError(parsed.error ?? 'Wayland portal D-Bus call failed', 'WAYLAND_PORTAL_DBUS_ERROR'))
    })
    proc.on('error', (error) => {
      stopChild(new HarnessError(error.message, 'WAYLAND_PORTAL_HELPER_ERROR', { cause: error }))
    })
    proc.on('exit', (code) => {
      if (child === proc) {
        stopChild(new HarnessError(`Wayland portal helper exited with code ${String(code)}`, 'WAYLAND_PORTAL_HELPER_EXITED'))
      }
    })
    return proc
  }

  const call = <T>(payload: Record<string, unknown>): Promise<T> => new Promise<T>((resolve, reject) => {
    const proc = ensureChild()
    if (proc.stdin === null) {
      reject(new HarnessError('Wayland portal helper stdin is unavailable', 'WAYLAND_PORTAL_WRITE_ERROR'))
      return
    }
    const id = nextId++
    inflight.set(id, { resolve: (value) => { resolve(value as T) }, reject })
    proc.stdin.write(`${JSON.stringify({ ...payload, id })}\n`, (error) => {
      if (error !== null && error !== undefined) {
        inflight.delete(id)
        reject(new HarnessError(error.message, 'WAYLAND_PORTAL_WRITE_ERROR', { cause: error }))
      }
    })
  })

  return {
    async isAvailable(): Promise<boolean> {
      try {
        const res = await call<{ available?: boolean }>({ op: 'probe' })
        if (res.available === true) return true
        stopChild(new HarnessError('Wayland RemoteDesktop portal unavailable', 'WAYLAND_PORTAL_UNAVAILABLE'))
        return false
      } catch (error) {
        void error // Missing python3/gi or absent D-Bus portal reports unavailable so backend falls back.
        stopChild(new HarnessError('Wayland RemoteDesktop portal probe failed', 'WAYLAND_PORTAL_UNAVAILABLE'))
        return false
      }
    },
    createSession: options => call<PortalResponse<PortalCreateSessionResults>>({ op: 'create_session', options }),
    selectDevices: (session, options) => call<PortalResponse>({ op: 'select_devices', session, options }),
    start: (session, parent, options) => call<PortalResponse<PortalStartResults>>({ op: 'start', session, parent, options }),
    notifyPointerMotionAbsolute: (session, stream, x, y) => call<void>({ op: 'pointer_abs', session, stream, x, y }),
    notifyPointerMotion: (session, dx, dy) => call<void>({ op: 'pointer_rel', session, dx, dy }),
    notifyPointerButton: (session, button, state) => call<void>({ op: 'pointer_button', session, button, state }),
    notifyPointerAxisDiscrete: (session, axis, steps) => call<void>({ op: 'pointer_axis', session, axis, steps }),
    notifyKeyboardKeysym: (session, keysym, state) => call<void>({ op: 'key_sym', session, keysym, state }),
    notifyKeyboardKeycode: (session, keycode, state) => call<void>({ op: 'key_code', session, keycode, state }),
    async closeSession(session: string): Promise<void> {
      try {
        await call<void>({ op: 'close_session', session })
      } finally {
        stopChild(new HarnessError('Wayland RemoteDesktop portal session closed', 'WAYLAND_PORTAL_CLOSED'))
      }
    },
    dispose(): void {
      stopChild(new HarnessError('Wayland RemoteDesktop portal transport disposed', 'WAYLAND_PORTAL_CLOSED'))
    },
  }
}

/** Keyboard event dispatch mode for {@link WaylandPortalInput}. */
export type PortalKeyboardMode = 'keysym' | 'keycode'

/** Options for {@link WaylandPortalInput}. */
export interface WaylandPortalOptions {
  /** D-Bus portal transport (defaults to the Python GLib/Gio helper). */
  readonly bus?: PortalBus | undefined
  /** Persistent restore token storage (defaults to `~/.hackdevcode/cua/wayland-portal-token.json`). */
  readonly tokenStore?: PortalRestoreTokenStore | undefined
  /** Command runner used to detect the active XKB layout. */
  readonly run?: CommandRunner | undefined
  /** Process environment used for desktop/XKB detection. */
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  /** Parent window identifier passed to `RemoteDesktop.Start` (default `""`). */
  readonly parentWindow?: string | undefined
  /** Keyboard dispatch mode: `keysym` uses `NotifyKeyboardKeysym` (default); `keycode` uses layout-aware evdev `NotifyKeyboardKeycode`. */
  readonly keyboardMode?: PortalKeyboardMode | undefined
  /** Delay between repeated clicks or drag steps in ms (default 0 in tests when overridden, 12 in production). */
  readonly stepDelayMs?: number | undefined
}

/** Active portal session state. */
export interface ActivePortalSession {
  readonly sessionHandle: string
  readonly streamId: number
  readonly devices: number
  readonly restored: boolean
  readonly xkbLayout: XkbLayoutInfo
}

function makeHandleToken(prefix: string): string {
  return `hackdev_${prefix}_${randomBytes(6).toString('hex')}`
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * Stateful Wayland RemoteDesktop portal input client.
 * Manages one portal session with persistent `restore_token` reuse and XKB-layout-aware keyboard dispatch.
 */
export class WaylandPortalInput {
  private readonly bus: PortalBus
  private readonly tokenStore: PortalRestoreTokenStore
  private readonly run: CommandRunner | undefined
  private readonly env: Readonly<Record<string, string | undefined>>
  private readonly parentWindow: string
  private readonly keyboardMode: PortalKeyboardMode
  private readonly stepDelayMs: number
  private session: ActivePortalSession | undefined
  private opening: Promise<ActivePortalSession> | undefined
  private generation = 0

  /**
   * Create a Wayland portal input driver.
   * @param options - transport, restore-token store, XKB detector runner, and dispatch mode.
   */
  constructor(options: WaylandPortalOptions = {}) {
    this.bus = options.bus ?? createPythonPortalBus()
    this.tokenStore = options.tokenStore ?? createFileRestoreTokenStore(undefined, options.env)
    this.run = options.run
    this.env = options.env ?? process.env
    this.parentWindow = options.parentWindow ?? ''
    this.keyboardMode = options.keyboardMode ?? 'keysym'
    this.stepDelayMs = options.stepDelayMs ?? 12
  }

  /**
   * Whether the `org.freedesktop.portal.RemoteDesktop` D-Bus interface is available.
   * @returns true when the portal interface is reachable on the session bus.
   */
  isAvailable(): Promise<boolean> {
    return this.bus.isAvailable()
  }

  /**
   * Current active session metadata, or undefined before the first input call or after `close()`.
   * @returns active portal session state, or undefined.
   */
  currentSession(): ActivePortalSession | undefined {
    return this.session
  }

  /**
   * Ensure a RemoteDesktop portal session is open and started.
   * Reuses any stored `restore_token` (`persist_mode = 2`) so the compositor does not re-prompt.
   * If a stored token is rejected as stale or revoked, clears it and retries once cleanly.
   * @param signal - optional cancellation signal.
   * @returns active session handle, stream id, and detected XKB layout.
   */
  async ensureSession(signal?: AbortSignal): Promise<ActivePortalSession> {
    signal?.throwIfAborted()
    if (this.session !== undefined) return this.session
    if (this.opening === undefined) {
      const gen = this.generation
      const pending = this.openSession(true, gen)
      this.opening = pending.finally(() => {
        if (this.opening === pending) this.opening = undefined
      })
    }
    const active = await this.opening
    signal?.throwIfAborted()
    return active
  }

  private async openSession(allowStoredToken: boolean, gen: number): Promise<ActivePortalSession> {
    const storedToken = allowStoredToken ? await this.tokenStore.load() : undefined
    const createReply = await this.bus.createSession({
      handle_token: makeHandleToken('create'),
      session_handle_token: makeHandleToken('session'),
    })
    const sessionHandle = createReply.results.session_handle
    if (createReply.response !== 0 || typeof sessionHandle !== 'string' || sessionHandle.length === 0) {
      throw new HarnessError(
        `RemoteDesktop.CreateSession failed with response code ${String(createReply.response)}`,
        'WAYLAND_PORTAL_CREATE_FAILED',
      )
    }
    if (gen !== this.generation) {
      await this.bus.closeSession(sessionHandle).catch(() => {})
      throw new HarnessError('Wayland RemoteDesktop portal session was closed while opening', 'WAYLAND_PORTAL_CLOSED')
    }
    let selectReply: PortalResponse
    let startReply: PortalResponse<PortalStartResults>
    try {
      selectReply = await this.bus.selectDevices(sessionHandle, {
        handle_token: makeHandleToken('select'),
        types: PORTAL_DEVICE_KEYBOARD | PORTAL_DEVICE_POINTER,
        persist_mode: PORTAL_PERSIST_UNTIL_REVOKED,
        ...(storedToken !== undefined ? { restore_token: storedToken } : {}),
      })
      if (selectReply.response !== 0) {
        await this.bus.closeSession(sessionHandle).catch(() => {})
        if (storedToken !== undefined && gen === this.generation) {
          await this.tokenStore.clear()
          return await this.openSession(false, gen)
        }
        throw new HarnessError(
          `RemoteDesktop.SelectDevices failed with response code ${String(selectReply.response)}`,
          'WAYLAND_PORTAL_SELECT_FAILED',
        )
      }
      startReply = await this.bus.start(sessionHandle, this.parentWindow, {
        handle_token: makeHandleToken('start'),
      })
    } catch (error) {
      if (!(error instanceof HarnessError) || (error.code !== 'WAYLAND_PORTAL_SELECT_FAILED' && error.code !== 'WAYLAND_PORTAL_CLOSED')) {
        await this.bus.closeSession(sessionHandle).catch(() => {})
      }
      throw error
    }
    if (startReply.response !== 0) {
      await this.bus.closeSession(sessionHandle).catch(() => {})
      if (storedToken !== undefined && gen === this.generation) {
        await this.tokenStore.clear()
        return this.openSession(false, gen)
      }
      throw new HarnessError(
        startReply.response === 1
          ? 'The user declined the Wayland RemoteDesktop permission dialog.'
          : `RemoteDesktop.Start failed with response code ${String(startReply.response)}`,
        'WAYLAND_PORTAL_DENIED',
      )
    }
    if (gen !== this.generation) {
      await this.bus.closeSession(sessionHandle).catch(() => {})
      throw new HarnessError('Wayland RemoteDesktop portal session was closed while opening', 'WAYLAND_PORTAL_CLOSED')
    }
    const returnedToken = startReply.results.restore_token
    if (typeof returnedToken === 'string' && returnedToken.trim().length > 0) {
      await this.tokenStore.save(returnedToken.trim(), this.env['XDG_CURRENT_DESKTOP'])
    }
    let xkbLayout: XkbLayoutInfo
    if (this.run !== undefined) {
      xkbLayout = await detectXkbLayout(this.run, this.env)
    } else if (this.env['XKB_DEFAULT_LAYOUT'] !== undefined && this.env['XKB_DEFAULT_LAYOUT'].trim().length > 0) {
      xkbLayout = { ...normalizeXkbLayout(this.env['XKB_DEFAULT_LAYOUT'], this.env['XKB_DEFAULT_VARIANT']), source: 'env' }
    } else {
      xkbLayout = { layout: 'us', source: 'default' }
    }
    if (gen !== this.generation) {
      await this.bus.closeSession(sessionHandle).catch(() => {})
      throw new HarnessError('Wayland RemoteDesktop portal session was closed while opening', 'WAYLAND_PORTAL_CLOSED')
    }
    const firstStream = startReply.results.streams?.[0]
    let streamId = 0
    if (firstStream !== undefined) {
      streamId = 'node_id' in firstStream ? firstStream.node_id : firstStream[0]
    }
    const devices = typeof startReply.results.devices === 'number'
      ? startReply.results.devices
      : PORTAL_DEVICE_KEYBOARD | PORTAL_DEVICE_POINTER
    const active: ActivePortalSession = {
      sessionHandle,
      streamId,
      devices,
      restored: storedToken !== undefined,
      xkbLayout,
    }
    this.session = active
    return active
  }

  /**
   * Move the pointer and optionally click `count` times while holding `modifiers`.
   * @param x - desktop x coordinate.
   * @param y - desktop y coordinate.
   * @param button - pointer button to click, or `'none'` to move only.
   * @param count - number of clicks to emit.
   * @param modifiers - optional keyboard modifiers held during the clicks.
   * @param signal - optional cancellation signal.
   */
  async pointer(
    x: number,
    y: number,
    button: PointerButton | 'none',
    count: number,
    modifiers?: Chord,
    signal?: AbortSignal,
  ): Promise<void> {
    const session = await this.ensureSession(signal)
    if (button !== 'none' && modifiers !== undefined) await this.holdKeys(modifiers, true, signal)
    try {
      await this.bus.notifyPointerMotionAbsolute(session.sessionHandle, session.streamId, Math.round(x), Math.round(y))
      if (button !== 'none') {
        const code = PORTAL_BUTTON_CODES[button]
        for (let i = 0; i < count; i++) {
          signal?.throwIfAborted()
          await this.bus.notifyPointerButton(session.sessionHandle, code, 1)
          await this.bus.notifyPointerButton(session.sessionHandle, code, 0)
          if (i + 1 < count) await sleep(this.stepDelayMs)
        }
      }
    } finally {
      if (button !== 'none' && modifiers !== undefined) await this.holdKeys(modifiers, false)
    }
  }

  /**
   * Drag from `(fromX, fromY)` to `(toX, toY)` and always release the pointer button.
   * @param fromX - starting desktop x coordinate.
   * @param fromY - starting desktop y coordinate.
   * @param toX - ending desktop x coordinate.
   * @param toY - ending desktop y coordinate.
   * @param button - pointer button held during the drag.
   * @param signal - optional cancellation signal.
   */
  async drag(fromX: number, fromY: number, toX: number, toY: number, button: PointerButton, signal?: AbortSignal): Promise<void> {
    const session = await this.ensureSession(signal)
    const code = PORTAL_BUTTON_CODES[button]
    await this.bus.notifyPointerMotionAbsolute(session.sessionHandle, session.streamId, Math.round(fromX), Math.round(fromY))
    await this.bus.notifyPointerButton(session.sessionHandle, code, 1)
    try {
      const steps = Math.max(8, Math.min(40, Math.round((Math.abs(toX - fromX) + Math.abs(toY - fromY)) / 25)))
      for (let step = 1; step <= steps; step++) {
        signal?.throwIfAborted()
        const nx = Math.round(fromX + (toX - fromX) * step / steps)
        const ny = Math.round(fromY + (toY - fromY) * step / steps)
        await this.bus.notifyPointerMotionAbsolute(session.sessionHandle, session.streamId, nx, ny)
        await sleep(this.stepDelayMs)
      }
    } finally {
      await this.bus.notifyPointerButton(session.sessionHandle, code, 0)
    }
  }

  /**
   * Move the pointer to `(x, y)` and send discrete wheel ticks (`clicks > 0` scrolls up or right).
   * @param x - desktop x coordinate.
   * @param y - desktop y coordinate.
   * @param clicks - signed wheel notches.
   * @param horizontal - true for horizontal scrolling, false for vertical.
   * @param signal - optional cancellation signal.
   */
  async scroll(x: number, y: number, clicks: number, horizontal: boolean, signal?: AbortSignal): Promise<void> {
    const session = await this.ensureSession(signal)
    await this.bus.notifyPointerMotionAbsolute(session.sessionHandle, session.streamId, Math.round(x), Math.round(y))
    // Portal discrete vertical axis: negative steps scroll up, positive scroll down.
    const steps = horizontal ? Math.round(clicks) : -Math.round(clicks)
    await this.bus.notifyPointerAxisDiscrete(session.sessionHandle, horizontal ? 1 : 0, steps)
  }

  /**
   * Press or release one pointer button at optional coordinates.
   * @param x - optional desktop x coordinate to move to first.
   * @param y - optional desktop y coordinate to move to first.
   * @param button - pointer button.
   * @param down - true to press, false to release.
   * @param signal - optional cancellation signal.
   */
  async pressButton(
    x: number | undefined,
    y: number | undefined,
    button: PointerButton,
    down: boolean,
    signal?: AbortSignal,
  ): Promise<void> {
    const session = await this.ensureSession(signal)
    if (x !== undefined && y !== undefined) {
      await this.bus.notifyPointerMotionAbsolute(session.sessionHandle, session.streamId, Math.round(x), Math.round(y))
    }
    await this.bus.notifyPointerButton(session.sessionHandle, PORTAL_BUTTON_CODES[button], down ? 1 : 0)
  }

  /**
   * Press and release a sequence of chords following the active XKB layout.
   * @param chords - parsed keyboard chords to send in order.
   * @param signal - optional cancellation signal.
   */
  async keys(chords: readonly Chord[], signal?: AbortSignal): Promise<void> {
    const session = await this.ensureSession(signal)
    for (const chord of chords) {
      signal?.throwIfAborted()
      await this.tapChord(session, chord)
    }
  }

  /**
   * Press (`down = true`) or release (`down = false`) one chord and keep it held.
   * @param chord - keyboard chord to press or release.
   * @param down - true to press, false to release.
   * @param signal - optional cancellation signal.
   */
  async holdKeys(chord: Chord, down: boolean, signal?: AbortSignal): Promise<void> {
    const session = await this.ensureSession(signal)
    await this.pressChord(session, chord, down)
  }

  /**
   * Type text through the portal.
   * In `keysym` mode, dispatches X11 keysyms (`NotifyKeyboardKeysym`) which the compositor resolves in the active
   * XKB layout; in `keycode` mode, translates each character using the detected active XKB layout table
   * (`evdev` keycodes + Shift/AltGr) and falls back to `NotifyKeyboardKeysym` for characters outside the table.
   * @param text - UTF-8 text to type.
   * @param signal - optional cancellation signal.
   */
  async type(text: string, signal?: AbortSignal): Promise<void> {
    const session = await this.ensureSession(signal)
    const normalizedText = text.replace(/\r\n/gu, '\n').replace(/\r/gu, '\n')
    for (const char of normalizedText) {
      signal?.throwIfAborted()
      if (this.keyboardMode === 'keycode') {
        const stroke = xkbKeyStrokeForChar(char, session.xkbLayout.layout)
        if (stroke !== undefined) {
          const sequence: number[] = []
          if (stroke.shift === true) sequence.push(EVDEV_LSHIFT)
          if (stroke.altGr === true) sequence.push(EVDEV_ALTGR)
          sequence.push(stroke.keycode)
          const pressed: number[] = []
          try {
            for (const code of sequence) {
              await this.bus.notifyKeyboardKeycode(session.sessionHandle, code, 1)
              pressed.push(code)
            }
          } finally {
            for (const code of pressed.toReversed()) {
              await this.bus.notifyKeyboardKeycode(session.sessionHandle, code, 0).catch(() => {})
            }
          }
          continue
        }
      }
      const sym = charToKeysym(char)
      await this.bus.notifyKeyboardKeysym(session.sessionHandle, sym, 1)
      await this.bus.notifyKeyboardKeysym(session.sessionHandle, sym, 0)
    }
  }

  /** Close the open portal session (including any in-flight open), if any. */
  async close(): Promise<void> {
    this.generation += 1
    const active = this.session
    this.session = undefined
    const pending = this.opening
    this.opening = undefined
    if (pending !== undefined) {
      await pending.catch(() => {})
    }
    if (active !== undefined) {
      await this.bus.closeSession(active.sessionHandle).catch(() => {})
    }
    this.bus.dispose?.()
  }

  private async tapChord(session: ActivePortalSession, chord: Chord): Promise<void> {
    const names = chord.x11.split('+').filter(part => part.length > 0)
    if (this.keyboardMode === 'keycode') {
      const codes = [...new Set(names.flatMap(name => evdevCodesForXkbLayout(name, session.xkbLayout.layout)))]
      const pressed: number[] = []
      try {
        for (const code of codes) {
          await this.bus.notifyKeyboardKeycode(session.sessionHandle, code, 1)
          pressed.push(code)
        }
      } finally {
        for (const code of pressed.toReversed()) {
          await this.bus.notifyKeyboardKeycode(session.sessionHandle, code, 0).catch(() => {})
        }
      }
      return
    }
    const syms = [...new Set(names.map(resolveX11Keysym))]
    const pressed: number[] = []
    try {
      for (const sym of syms) {
        await this.bus.notifyKeyboardKeysym(session.sessionHandle, sym, 1)
        pressed.push(sym)
      }
    } finally {
      for (const sym of pressed.toReversed()) {
        await this.bus.notifyKeyboardKeysym(session.sessionHandle, sym, 0).catch(() => {})
      }
    }
  }

  private async pressChord(session: ActivePortalSession, chord: Chord, down: boolean): Promise<void> {
    const names = chord.x11.split('+').filter(part => part.length > 0)
    if (this.keyboardMode === 'keycode') {
      const codes = [...new Set(names.flatMap(name => evdevCodesForXkbLayout(name, session.xkbLayout.layout)))]
      const ordered = down ? codes : codes.toReversed()
      for (const code of ordered) {
        await this.bus.notifyKeyboardKeycode(session.sessionHandle, code, down ? 1 : 0)
      }
      return
    }
    const syms = [...new Set(names.map(resolveX11Keysym))]
    const ordered = down ? syms : syms.toReversed()
    for (const sym of ordered) {
      await this.bus.notifyKeyboardKeysym(session.sessionHandle, sym, down ? 1 : 0)
    }
  }
}
