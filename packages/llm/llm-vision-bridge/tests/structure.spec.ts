import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { describe, expect, it, onTestFinished } from 'vitest'
import { rasterOf } from '../src/analysis.ts'
import { formatPage, type OcrLine, type OcrPage } from '../src/ocr.ts'
import { joinReadings, readCarefully } from '../src/reading.ts'
import { isExplained, screenStructure, withStructure } from '../src/structure.ts'

interface Shape { left: number; top: number; width: number; height: number; fill: string; border?: string }

/** A drawn screen: shapes, and dark bars that stand for text. */
async function screen(shapes: Shape[], texts: OcrLine[], ink: string = '#202020'): Promise<Buffer> {
  const rect = (width: number, height: number, background: string) => ({ create: { width, height, channels: 3 as const, background } })
  return await sharp(rect(640, 400, '#f4f5f8')).composite([
    ...shapes.flatMap(({ left, top, width, height, fill, border }) => border === undefined
      ? [{ input: rect(width, height, fill), left, top }]
      : [{ input: rect(width, height, border), left, top }, { input: rect(width - 2, height - 2, fill), left: left + 1, top: top + 1 }]),
    // Letters are drawn as separate strokes, so a surface shows between them.
    ...texts.flatMap(text => Array.from({ length: Math.floor(text.width / 6) }, (_, i) => (
      { input: rect(2, text.height, ink), left: text.x + i * 6, top: text.y }))),
  ]).png().toBuffer()
}

const line = (text: string, x: number, y: number, width = 60): OcrLine => ({ text, x, y, width, height: 12 })
const page = (lines: OcrLine[]): OcrPage => ({ width: 640, height: 400, lines })

describe('what stands on a screen', () => {
  it('tells buttons, fields, selected items and plain text apart, with their colours', async () => {
    const lines = [line('Save', 140, 34), line('Name', 112, 94), line('Inbox', 26, 154), line('Just words', 300, 200)]
    const image = await screen([
      { left: 110, top: 20, width: 120, height: 40, fill: '#2563eb' }, { left: 100, top: 80, width: 220, height: 40, fill: '#ffffff', border: '#8890a0' },
      { left: 16, top: 142, width: 180, height: 36, fill: '#c8d4f4' },
    ], lines)
    const { controls } = screenStructure(await rasterOf(image), page(lines))
    expect(controls.map(({ text, kind, fill }) => [text, kind, fill])).toEqual([
      ['Save', 'button', '#2563eb'], ['Name', 'field', '#ffffff'], ['Inbox', 'highlighted', '#c8d4f4'], ['Just words', 'text', '#f4f5f8'],
    ])
    expect(controls[0]?.box).toMatchObject({ width: 120, height: 40 })
  })

  it('does not take the lines of a paragraph for buttons', async () => {
    const lines = [0, 1, 2, 3].map(i => line(`line ${String(i)}`, 60, 60 + i * 18, 300))
    const { controls } = screenStructure(await rasterOf(await screen([], lines)), page(lines))
    expect(controls.every(control => control.kind === 'text')).toBe(true)
  })

  it('turns touching cells into a table and lists icons and panels', async () => {
    const lines = [0, 1].flatMap(row => [0, 1, 2].map(column => line(`r${String(row)}c${String(column)}`, 60 + column * 99, 215 + row * 39, 42)))
    const cells = [0, 1].flatMap(row => [0, 1, 2].map(column => ({ left: 40 + column * 99, top: 200 + row * 39, width: 100, height: 40, fill: '#ffffff', border: '#ccccdd' })))
    const image = await sharp(await screen([{ left: 0, top: 0, width: 640, height: 56, fill: '#1e293b' }, ...cells], lines)).composite([
      { input: Buffer.from('<svg width="32" height="32"><circle cx="16" cy="16" r="12" fill="none" stroke="#e01010" stroke-width="4"/></svg>'), left: 480, top: 120 },
    ]).png().toBuffer()
    const structure = screenStructure(await rasterOf(image), page(lines))
    const text = withStructure(formatPage(page(lines)), structure)
    expect(text).toContain('Table; column centres x 90, 189, 288; row centres y 220, 259:\n| r0c0 | r0c1 | r0c2 |\n| r1c0 | r1c1 | r1c2 |')
    expect(text).not.toContain('] r0c0')
    expect(text).toContain('#1e293b 640x56 at 0,0')
    expect(structure.pictures).toHaveLength(1)
    expect(text).toMatch(/Icons and pictures without text: .*mostly #e01010/u)
    expect(isExplained(structure, 640, 400)).toBe(true)
    expect(isExplained({ ...structure, controls: [] }, 640, 400)).toBe(false)
  })
})

describe('small print', () => {
  it('is read again at twice the size, and both readings are joined', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'dsh-reading-test-'))
    onTestFinished(() => rm(folder, { recursive: true, force: true }))
    const file = join(folder, 'screen.png')
    await writeFile(file, await screen([], [line('a', 10, 10)]))
    const sizes: (number | undefined)[] = []
    const found = await readCarefully(file, async (path) => {
      const { width } = await sharp(path).metadata()
      sizes.push(width)
      return width === 640 ? { width: 640, height: 400, lines: [{ text: 'Copv', x: 20, y: 20, width: 30, height: 9 }, { text: 'Only here', x: 20, y: 200, width: 60, height: 9 }] }
        : { width: 1280, height: 800, lines: [{ text: 'Copy', x: 40, y: 40, width: 62, height: 18 }, { text: 'Cut', x: 40, y: 80, width: 40, height: 18 }] }
    })
    expect(sizes).toEqual([640, 1280])
    expect(found?.lines.map(({ text, x, y }) => [text, x, y])).toEqual([['Copy', 20, 20], ['Cut', 20, 40], ['Only here', 20, 200]])
    expect(joinReadings(page([]), page([line('x', 1, 1)])).lines).toHaveLength(1)
  })

  it('is not looked for in an image whose text is large enough', async () => {
    let reads = 0
    await readCarefully('unused.png', () => {
      reads += 1
      return Promise.resolve(page([{ text: 'Big', x: 1, y: 1, width: 80, height: 28 }]))
    })
    expect(reads).toBe(1)
  })
})
