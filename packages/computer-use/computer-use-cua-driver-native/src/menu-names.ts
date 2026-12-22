/**
 * Names for the items of an open GTK 4 menu. GTK 4 lists the items without names and a few pixels off, so both come from
 * the text on the screen: the rows of the menu and the lines of text have the same spacing, which pairs them up.
 * @module @hackdevcode/dsh-computer-use-cua-driver-native/menu-names
 */

import type { CaptureArea, OcrLine, OcrWord } from './displays.ts'

/** One menu item without a name, as the accessibility reader lists it. */
export interface UnnamedItem {
  readonly index: number
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** A menu item's name and the middle of its text on the desktop. */
export interface NamedItem {
  readonly name: string
  readonly x: number
  readonly y: number
}

const UNNAMED = /\[(\d+)\] MenuItem @\((-?\d+),(-?\d+)\) \{(\d+)x(\d+)\}/u

/** Farthest a menu is drawn from where GTK says it is. */
const MAX_SHIFT = 40

/** Farthest a line of text may be from the middle of its item once the shift is known. */
const ROW_TOLERANCE = 6

/**
 * Find the menu items without names in the reader's output.
 * @param text - rows of a read or find.
 * @returns the items.
 */
export function unnamedItems(text: string): UnnamedItem[] {
  return text.split('\n').flatMap((line) => {
    const match = UNNAMED.exec(line)
    if (match === null) return []
    const [index = 0, x = 0, y = 0, width = 0, height = 0] = match.slice(1).map(Number)
    return [{ index, x, y, width, height }]
  })
}

/**
 * The part of the desktop that shows a menu.
 * @param items - the menu's items; at least one.
 * @returns the area, with room for the shift.
 */
export function menuArea(items: readonly UnnamedItem[]): CaptureArea {
  const left = Math.max(0, Math.min(...items.map(item => item.x - item.width / 2)) - MAX_SHIFT)
  const top = Math.max(0, Math.min(...items.map(item => item.y - item.height / 2)) - MAX_SHIFT)
  const right = Math.max(...items.map(item => item.x + item.width / 2))
  const bottom = Math.max(...items.map(item => item.y + item.height / 2))
  return { x: Math.round(left), y: Math.round(top), width: Math.round(right - left), height: Math.round(bottom - top) }
}

/** The words of a line up to the wide gap before a keyboard shortcut or a submenu arrow. */
function label(line: OcrLine): NamedItem {
  const words: OcrWord[] = []
  for (const word of line.words ?? []) {
    const last = words.at(-1)
    if (last !== undefined && word.x - (last.x + last.width) > Math.max(last.height, word.height) * 0.8) break
    words.push(word)
  }
  const first = words[0], last = words.at(-1)
  if (first === undefined || last === undefined) {
    return { name: line.text.trim(), x: Math.round(line.x + line.width / 2), y: Math.round(line.y + line.height / 2) }
  }
  return {
    name: words.map(word => word.text).join(' ').trim(),
    x: Math.round((first.x + last.x + last.width) / 2),
    y: Math.round(line.y + line.height / 2),
  }
}

/**
 * Pair menu items with the text on the screen.
 * @param items - the items of the open menu.
 * @param lines - text recognized in {@link menuArea}.
 * @returns name and exact position by item number; items without a line of their own are left out.
 */
export function nameItems(items: readonly UnnamedItem[], lines: readonly OcrLine[]): Map<number, NamedItem> {
  const middle = (line: OcrLine): number => line.y + line.height / 2
  const nearest = (y: number): OcrLine | undefined => lines
    .filter(line => Math.abs(middle(line) - y) <= ROW_TOLERANCE)
    .toSorted((a, b) => Math.abs(middle(a) - y) - Math.abs(middle(b) - y))[0]
  let best = { shift: 0, found: 0, miss: Infinity }
  for (let step = 0; step <= MAX_SHIFT * 2; step++) {
    // 0, -1, 1, -2, 2 and so on: the smallest shift wins a tie.
    const shift = step % 2 === 0 ? step / 2 : -(step + 1) / 2
    const rows = items.map(item => ({ y: item.y + shift, line: nearest(item.y + shift) })).filter(row => row.line !== undefined)
    const miss = rows.reduce((sum, row) => sum + Math.abs(middle(row.line as OcrLine) - row.y), 0)
    if (rows.length > best.found || rows.length === best.found && miss < best.miss) best = { shift, found: rows.length, miss }
  }
  const named = new Map<number, NamedItem>()
  // One or two items of many can fall together by chance.
  if (best.found < Math.max(1, Math.ceil(items.length / 2))) return named
  for (const item of items) {
    const line = nearest(item.y + best.shift)
    if (line !== undefined) named.set(item.index, label(line))
  }
  return named
}
