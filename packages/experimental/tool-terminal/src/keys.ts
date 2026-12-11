/**
 * Named terminal key and chord encoder producing VT100/xterm escape sequences.
 * @module @hackdevcode/dsh-tool-terminal/keys
 */

import { ToolArgsError } from '@hackdevcode/dsh-tools'

const NAMED_KEYS: Readonly<Record<string, string>> = {
  // Cursor arrows
  up: '\x1b[A',
  down: '\x1b[B',
  right: '\x1b[C',
  left: '\x1b[D',

  // Navigation
  home: '\x1b[H',
  end: '\x1b[F',
  pageup: '\x1b[5~',
  pgup: '\x1b[5~',
  pagedown: '\x1b[6~',
  pgdn: '\x1b[6~',
  insert: '\x1b[2~',
  ins: '\x1b[2~',
  delete: '\x1b[3~',
  del: '\x1b[3~',

  // Editing and whitespace
  enter: '\r',
  return: '\r',
  tab: '\t',
  'shift+tab': '\x1b[Z',
  backtab: '\x1b[Z',
  backspace: '\x7f',
  bs: '\x7f',
  escape: '\x1b',
  esc: '\x1b',
  space: ' ',

  // VT100 / xterm function keys F1-F12
  f1: '\x1bOP',
  f2: '\x1bOQ',
  f3: '\x1bOR',
  f4: '\x1bOS',
  f5: '\x1b[15~',
  f6: '\x1b[17~',
  f7: '\x1b[18~',
  f8: '\x1b[19~',
  f9: '\x1b[20~',
  f10: '\x1b[21~',
  f11: '\x1b[23~',
  f12: '\x1b[24~',
}

const CTRL_SYMBOL_KEYS: Readonly<Record<string, string>> = {
  '@': '\x00',
  space: '\x00',
  '[': '\x1b',
  '\\': '\x1c',
  ']': '\x1d',
  '^': '\x1e',
  _: '\x1f',
  '/': '\x1f',
}

function unknownKey(key: string): never {
  throw new ToolArgsError([`unknown terminal key: "${key}"`])
}

function encodeControlKey(rawTarget: string, originalKey: string): string {
  if (rawTarget.length === 0) unknownKey(originalKey)
  const lower = rawTarget.toLowerCase()
  const symbol = CTRL_SYMBOL_KEYS[lower]
  if (symbol !== undefined) return symbol
  if (rawTarget.length === 1) {
    const upperCode = rawTarget.toUpperCase().charCodeAt(0)
    if (upperCode >= 0x41 && upperCode <= 0x5a) {
      return String.fromCharCode(upperCode - 0x40)
    }
  }
  unknownKey(originalKey)
}

function encodeAltKey(rawTarget: string, originalKey: string): string {
  if (rawTarget.length === 0) unknownKey(originalKey)
  const lower = rawTarget.toLowerCase()
  if (lower.startsWith('alt+') || lower.startsWith('meta+')) {
    unknownKey(originalKey)
  }
  const encoded = encodeTerminalKeyInternal(rawTarget, originalKey)
  return `\x1b${encoded}`
}

function isPrintableSingleChar(value: string): boolean {
  const chars = Array.from(value)
  if (chars.length !== 1) return false
  const codePoint = chars[0]?.codePointAt(0)
  return codePoint !== undefined && codePoint >= 0x20 && (codePoint < 0x7f || codePoint > 0x9f)
}

function encodeTerminalKeyInternal(key: string, originalKey: string): string {
  if (key.length === 0) unknownKey(originalKey)
  const lower = key.toLowerCase()

  const named = NAMED_KEYS[lower]
  if (named !== undefined) return named

  if (lower.startsWith('ctrl+')) {
    return encodeControlKey(key.slice('ctrl+'.length), originalKey)
  }
  if (lower.startsWith('control+')) {
    return encodeControlKey(key.slice('control+'.length), originalKey)
  }
  if (lower.startsWith('alt+')) {
    return encodeAltKey(key.slice('alt+'.length), originalKey)
  }
  if (lower.startsWith('meta+')) {
    return encodeAltKey(key.slice('meta+'.length), originalKey)
  }

  if (isPrintableSingleChar(key)) return key

  unknownKey(originalKey)
}

/**
 * Encode one named key, modifier chord, or printable character into its terminal escape sequence.
 * Supports arrows (`Up`, `Down`, `Left`, `Right`), navigation (`Home`, `End`, `PageUp`/`PgUp`,
 * `PageDown`/`PgDn`, `Insert`, `Delete`/`Del`), editing (`Enter`/`Return`, `Tab`, `Shift+Tab`/`BackTab`,
 * `Backspace`, `Escape`/`Esc`, `Space`), function keys (`F1`–`F12`), control chords (`Ctrl+A`–`Ctrl+Z`,
 * `Ctrl+[`, `Ctrl+\`, `Ctrl+]`), Alt chords (`Alt+<key>`), and single printable characters.
 * @param key - named key, chord, or single printable character.
 * @returns VT100/xterm byte sequence for the key.
 */
export function encodeTerminalKey(key: string): string {
  return encodeTerminalKeyInternal(key, key)
}

/**
 * Encode an ordered list of terminal keys into one concatenated escape sequence string.
 * @param keys - ordered sequence of named keys, chords, or printable characters.
 * @returns concatenated VT100/xterm byte sequences.
 */
export function encodeTerminalKeys(keys: readonly string[]): string {
  let encoded = ''
  for (const key of keys) {
    encoded += encodeTerminalKey(key)
  }
  return encoded
}
