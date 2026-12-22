import { describe, expect, it } from 'vitest'
import { menuArea, nameItems, unnamedItems } from '../src/menu-names.ts'
import type { OcrLine } from '../src/displays.ts'

// Files' menu on GNOME 51: the items as GTK 4 reports them, about 14 pixels below where they are drawn.
const READ = [228, 260, 292, 337, 369].map((y, at) => `                [${String(at + 9)}] MenuItem @(641,${String(y)}) {224x32}${at === 0 ? ' (focused)' : ''}`).join('\n')

function line(y: number, ...words: [text: string, x: number][]): OcrLine {
  const boxes = words.map(([text, x]) => ({ text, x, y: y - 7, width: text.length * 8, height: 14 }))
  return { text: words.map(([text]) => text).join(' '), x: boxes[0]!.x, y: y - 7, width: 200, height: 14, words: boxes }
}

describe('names of GTK 4 menu items', () => {
  const items = unnamedItems(READ)

  it('reads the unnamed items and the area that shows them', () => {
    expect(items).toHaveLength(5)
    expect(items[0]).toEqual({ index: 9, x: 641, y: 228, width: 224, height: 32 })
    expect(unnamedItems('[1] MenuItem "Copy" @(5,5)')).toEqual([])
    expect(menuArea(items)).toEqual({ x: 489, y: 172, width: 264, height: 213 })
  })

  it('pairs each item with its own row although all are reported too low', () => {
    const named = nameItems(items, [
      line(214, ['Open', 521], ['With', 558], ['Editor', 595], ['Return', 678]),
      line(247, ['Open', 521], ['With...', 558]),
      line(279, ['Scripts', 521], ['>', 712]),
      line(324, ['Cut', 521], ['Ctrl+X', 681]),
      line(356, ['Copy', 521], ['Ctrl+C', 681]),
    ])
    expect([...named.values()].map(item => item.name)).toEqual(['Open With Editor', 'Open With...', 'Scripts', 'Cut', 'Copy'])
    expect(named.get(13)).toEqual({ name: 'Copy', x: 537, y: 356 })
  })

  it('names nothing when the text does not fit the rows', () => {
    expect(nameItems(items, []).size).toBe(0)
    expect(nameItems(items, [line(100, ['Unrelated', 500])]).size).toBe(0)
  })
})
