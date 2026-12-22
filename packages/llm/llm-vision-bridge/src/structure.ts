/**
 * What stands on a screen, found from its pixels alone: which texts are buttons, fields or table cells, their colours,
 * the panels of the layout, and icons and pictures without text. A model that accepts text only gets the structure a
 * person sees at a glance, exactly and without any vision model.
 * @module @hackdevcode/dsh-llm-vision-bridge/structure
 */

import type { OcrLine, OcrPage } from './ocr.ts'

/** Raw RGB pixels. */
export interface Raster {
  readonly data: Uint8Array
  readonly width: number
  readonly height: number
}

/** A rectangle in image pixels. */
export interface Box {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** A text with the shape drawn around it. */
export interface Control {
  /** `highlighted` is a filled strip without a border, such as the selected item of a list. */
  readonly kind: 'button' | 'field' | 'cell' | 'highlighted' | 'text'
  readonly text: string
  /** The shape for a button, field or cell, otherwise the text itself. */
  readonly box: Box
  /** Colours as `#rrggbb`: what the text stands on, and the text. */
  readonly fill: string
  readonly ink: string
}

/** What was found on a screen. */
export interface ScreenStructure {
  readonly controls: readonly Control[]
  readonly panels: readonly (Box & { readonly fill: string })[]
  readonly pictures: readonly (Box & { readonly colour: string })[]
}

type Rgb = readonly [number, number, number]

/** Largest channel difference at which two colours count as one surface. */
const SAME = 10
/** Side of the squares pictures and panels are found with. */
const CELL = 8

const at = ({ data, width }: Raster, x: number, y: number): Rgb => {
  const i = (y * width + x) * 3
  return [data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0]
}
const apart = (a: Rgb, b: Rgb): number => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]))
const hex = (c: Rgb): string => `#${c.map(value => value.toString(16).padStart(2, '0')).join('')}`
const key = (c: Rgb): number => ((c[0] >> 3) << 10) | ((c[1] >> 3) << 5) | (c[2] >> 3)

/** The colour most of the given pixels have. */
function commonest(colours: Iterable<Rgb>): Rgb {
  const counts = new Map<number, { colour: Rgb; count: number }>()
  let best: { colour: Rgb; count: number } = { colour: [255, 255, 255], count: 0 }
  for (const colour of colours) {
    const entry = counts.get(key(colour)) ?? { colour, count: 0 }
    entry.count += 1
    counts.set(key(colour), entry)
    if (entry.count > best.count) best = entry
  }
  return best.colour
}

/** The surface a text stands on and the colour it is written in. */
function colours(image: Raster, line: OcrLine): { fill: Rgb; ink: Rgb } {
  const pixels: Rgb[] = []
  for (let y = Math.max(0, line.y); y < Math.min(image.height, line.y + line.height); y += 1) {
    for (let x = Math.max(0, line.x); x < Math.min(image.width, line.x + line.width); x += 1) pixels.push(at(image, x, y))
  }
  const fill = commonest(pixels)
  const most = pixels.reduce((max, pixel) => Math.max(max, apart(pixel, fill)), 0)
  // Letter edges are tinted by smoothing; the strokes themselves have the colour most of the strongest pixels share.
  return { fill, ink: most === 0 ? fill : commonest(pixels.filter(pixel => apart(pixel, fill) >= most * 0.8)) }
}

/**
 * Follow a surface from a text to where it ends on each side. Several rows and columns are followed, so one letter or
 * an icon in the way does not end it.
 */
function surface(image: Raster, line: OcrLine, fill: Rgb): { box: Box; closed: number } {
  const reach = (
    starts: readonly (readonly [number, number])[], dx: number, dy: number, most: number,
  ): { steps: number; ended: boolean } => {
    const runs = starts.map(([sx, sy]) => {
      let steps = 0
      for (let x = sx, y = sy; steps < most; steps += 1, x += dx, y += dy) {
        if (x < 0 || y < 0 || x >= image.width || y >= image.height) return { steps, ended: false }
        if (apart(at(image, x, y), fill) > SAME) return { steps, ended: true }
      }
      return { steps, ended: false }
    }).sort((a, b) => a.steps - b.steps)
    return runs[Math.floor(runs.length / 2)] ?? { steps: 0, ended: false }
  }
  const { x, y, width, height } = line
  const rows = [0.15, 0.4, 0.6, 0.85].map(part => Math.min(image.height - 1, Math.max(0, Math.round(y + height * part))))
  const columns = [0.1, 0.3, 0.5, 0.7, 0.9].map(part => Math.min(image.width - 1, Math.max(0, Math.round(x + width * part))))
  const left = reach(rows.map(row => [x - 2, row] as const), -1, 0, image.width)
  const right = reach(rows.map(row => [x + width + 1, row] as const), 1, 0, image.width)
  const up = reach(columns.map(column => [column, y - 2] as const), 0, -1, height * 4)
  const down = reach(columns.map(column => [column, y + height + 1] as const), 0, 1, height * 4)
  return {
    box: {
      x: x - 1 - left.steps, y: y - 1 - up.steps,
      width: width + 2 + left.steps + right.steps, height: height + 2 + up.steps + down.steps,
    },
    closed: [left, right, up, down].filter(side => side.ended).length,
  }
}

/**
 * Look along the four sides of a box for a drawn edge. Text above or below also stops a surface, but only here and there.
 * @returns whether every side is an edge, and whether it is a line of its own colour rather than the end of a fill.
 */
function edges(image: Raster, box: Box, fill: Rgb): { closed: boolean; bordered: boolean } {
  let drawn = 0, lines = 0
  const sides: readonly (readonly [number, number, number, number, number, number])[] = [
    [box.x, box.y - 1, 1, 0, 0, -1], [box.x, box.y + box.height, 1, 0, 0, 1],
    [box.x - 1, box.y, 0, 1, -1, 0], [box.x + box.width, box.y, 0, 1, 1, 0],
  ]
  for (const [sx, sy, dx, dy, ox, oy] of sides) {
    const length = dx === 1 ? box.width : box.height
    let other = 0, line = 0, looked = 0
    // Corners may be round, so the ends of a side are left out.
    for (let i = Math.floor(length * 0.2); i < length * 0.8; i += Math.max(1, Math.floor(length / 40))) {
      const x = sx + dx * i, y = sy + dy * i
      if (x + ox * 3 < 0 || y + oy * 3 < 0 || x + ox * 3 >= image.width || y + oy * 3 >= image.height || x < 0 || y < 0) continue
      looked += 1
      const edge = at(image, x, y)
      if (apart(edge, fill) <= SAME && apart(at(image, x + ox, y + oy), fill) <= SAME) continue
      other += 1
      if (apart(edge, at(image, x + ox * 3, y + oy * 3)) > SAME) line += 1
    }
    if (looked > 0 && other >= looked * 0.85) drawn += 1
    if (looked > 0 && line >= looked * 0.7) lines += 1
  }
  return { closed: drawn === 4, bordered: lines >= 3 }
}

/** What each text is, from the shape around it. */
function controlsOf(image: Raster, page: OcrPage): Control[] {
  const found = page.lines.filter(line => line.text.trim() !== '' && line.width > 0 && line.height > 0).map((line) => {
    const { fill, ink } = colours(image, line)
    const { box, closed } = surface(image, line, fill)
    // A control wraps its text closely; a panel or page does not.
    const tight = closed === 4 && box.height <= line.height * 4 + 8 && box.width < image.width * 0.7
    const edge = tight ? edges(image, box, fill) : { closed: false, bordered: false }
    const drawn = edge.closed
    const before = line.x - box.x, after = box.x + box.width - line.x - line.width
    const centred = Math.abs(before - after) <= Math.max(6, (before + after) * 0.3)
    return { line, fill, ink, box, drawn, bordered: edge.bordered, centred, before, after }
  })
  // Cells touch each other in rows and columns; free-standing shapes do not.
  const near = (a: number, b: number): boolean => Math.abs(a - b) <= 3
  const cells = new Set(found.filter(one => one.drawn && found.some(other => other !== one && other.drawn
    && near(other.box.y, one.box.y) && (near(other.box.x, one.box.x + one.box.width) || near(other.box.x + other.box.width, one.box.x)))
  && found.some(other => other !== one && other.drawn && near(other.box.x, one.box.x)
    && (near(other.box.y, one.box.y + one.box.height) || near(other.box.y + other.box.height, one.box.y)))))
  return found.map((one) => {
    const { line, box } = one
    const kind = !one.drawn ? 'text' : cells.has(one) ? 'cell' : one.centred ? 'button' : one.bordered ? 'field' : 'highlighted'
    return {
      kind, text: line.text.replace(/\s+/gu, ' ').trim(), box: kind === 'text' ? { x: line.x, y: line.y, width: line.width, height: line.height } : box,
      fill: hex(one.fill), ink: hex(one.ink),
    }
  })
}

/** Join marked squares that touch into boxes. */
function islands(
  marked: Uint8Array, columns: number, rows: number,
): { x0: number; y0: number; x1: number; y1: number; squares: number[] }[] {
  const seen = new Uint8Array(marked.length)
  const out: { x0: number; y0: number; x1: number; y1: number; squares: number[] }[] = []
  for (let start = 0; start < marked.length; start += 1) {
    if (marked[start] === 0 || seen[start] === 1) continue
    const island = { x0: columns, y0: rows, x1: 0, y1: 0, squares: [] as number[] }
    const queue = [start]
    seen[start] = 1
    for (let square = queue.pop(); square !== undefined; square = queue.pop()) {
      const x = square % columns, y = Math.floor(square / columns)
      island.squares.push(square)
      island.x0 = Math.min(island.x0, x)
      island.x1 = Math.max(island.x1, x)
      island.y0 = Math.min(island.y0, y)
      island.y1 = Math.max(island.y1, y)
      for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]] as const) {
        const next = ny * columns + nx
        if (nx < 0 || ny < 0 || nx >= columns || ny >= rows || seen[next] === 1 || marked[next] === 0) continue
        seen[next] = 1
        queue.push(next)
      }
    }
    out.push(island)
  }
  return out
}

/** Large surfaces of one colour, which make up the layout. */
function panelsOf(image: Raster): (Box & { fill: string })[] {
  const columns = Math.floor(image.width / CELL), rows = Math.floor(image.height / CELL)
  const colour: Rgb[] = []
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const samples: Rgb[] = []
      for (const dy of [1, 4, 6]) for (const dx of [1, 4, 6]) samples.push(at(image, column * CELL + dx, row * CELL + dy))
      colour.push(commonest(samples))
    }
  }
  const counts = new Map<number, { colour: Rgb; count: number }>()
  for (const one of colour) {
    const entry = counts.get(key(one)) ?? { colour: one, count: 0 }
    entry.count += 1
    counts.set(key(one), entry)
  }
  return [...counts.values()].filter(({ count }) => count >= colour.length * 0.02).flatMap(({ colour: fill }) => {
    const marked = Uint8Array.from(colour, one => apart(one, fill) <= 4 ? 1 : 0)
    return islands(marked, columns, rows).filter(island => island.squares.length >= colour.length * 0.02).map(island => ({
      x: island.x0 * CELL, y: island.y0 * CELL,
      width: (island.x1 - island.x0 + 1) * CELL, height: (island.y1 - island.y0 + 1) * CELL, fill: hex(fill),
    }))
  }).sort((a, b) => b.width * b.height - a.width * a.height).slice(0, 8)
}

/** Icons and pictures: places with detail that no text or drawn shape explains. */
function picturesOf(image: Raster, controls: readonly Control[], page: OcrPage): (Box & { colour: string })[] {
  const columns = Math.ceil(image.width / CELL), rows = Math.ceil(image.height / CELL)
  const marked = new Uint8Array(columns * rows)
  const texts = page.lines
  const shapes = controls.filter(control => control.kind !== 'text').map(control => control.box)
  const explained = (x: number, y: number): boolean => texts.some(t =>
    x >= t.x - 5 && x <= t.x + t.width + 5 && y >= t.y - 5 && y <= t.y + t.height + 5)
    || shapes.some(b => x >= b.x - 4 && x <= b.x + b.width + 4 && y >= b.y - 4 && y <= b.y + b.height + 4)
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      let changes = 0, straight = true
      const first = at(image, Math.min(image.width - 1, column * CELL), Math.min(image.height - 1, row * CELL))
      const inRow = new Set<number>(), inColumn = new Set<number>()
      for (let y = row * CELL; y < Math.min(image.height, (row + 1) * CELL); y += 1) {
        for (let x = column * CELL; x < Math.min(image.width, (column + 1) * CELL); x += 1) {
          if (apart(at(image, x, y), first) <= 24) continue
          changes += 1
          inRow.add(y)
          inColumn.add(x)
        }
      }
      // A thin line across a whole square is a border, not a picture.
      if ((inRow.size <= 2 && inColumn.size === CELL) || (inColumn.size <= 2 && inRow.size === CELL)) straight = false
      if (changes >= 3 && straight && !explained(column * CELL + CELL / 2, row * CELL + CELL / 2)) marked[row * columns + column] = 1
    }
  }
  return islands(marked, columns, rows).flatMap((island) => {
    const box = {
      x: island.x0 * CELL, y: island.y0 * CELL, width: (island.x1 - island.x0 + 1) * CELL, height: (island.y1 - island.y0 + 1) * CELL,
    }
    if (box.width < 12 || box.height < 12 || island.squares.length < 3) return []
    // The outline of a panel fills little of its box; a picture fills most of it.
    const share = island.squares.length / ((island.x1 - island.x0 + 1) * (island.y1 - island.y0 + 1))
    if (share < 0.35) return []
    const inside: Rgb[] = []
    for (let y = box.y; y < Math.min(image.height, box.y + box.height); y += 1) {
      for (let x = box.x; x < Math.min(image.width, box.x + box.width); x += 1) inside.push(at(image, x, y))
    }
    const ground = commonest(inside)
    const ink = inside.filter(pixel => apart(pixel, ground) > 60)
    return ink.length < 8 ? [] : [{ ...box, colour: hex(commonest(ink)) }]
  }).sort((a, b) => b.width * b.height - a.width * a.height).slice(0, 24)
}

/**
 * Find what stands on a screen.
 * @param image - its pixels at full size.
 * @param page - its recognized texts with their boxes.
 * @returns controls, panels and pictures.
 */
export function screenStructure(image: Raster, page: OcrPage): ScreenStructure {
  const controls = controlsOf(image, page)
  return { controls, panels: panelsOf(image), pictures: picturesOf(image, controls, page) }
}

/** Rows and columns of cells that touch each other. */
function tablesOf(cells: readonly Control[]): Control[][][] {
  const near = (a: number, b: number): boolean => Math.abs(a - b) <= 4
  const left = new Set(cells)
  const tables: Control[][][] = []
  for (const cell of cells) {
    if (!left.delete(cell)) continue
    const group = [cell]
    for (const one of group) {
      for (const other of [...left]) {
        const beside = near(other.box.y, one.box.y)
          && (near(other.box.x, one.box.x + one.box.width) || near(other.box.x + other.box.width, one.box.x))
        const stacked = near(other.box.x, one.box.x)
          && (near(other.box.y, one.box.y + one.box.height) || near(other.box.y + other.box.height, one.box.y))
        if ((beside || stacked) && left.delete(other)) group.push(other)
      }
    }
    const rows: Control[][] = []
    for (const one of group.toSorted((a, b) => a.box.y - b.box.y || a.box.x - b.box.x)) {
      const row = rows.find(known => near(known[0]?.box.y ?? 0, one.box.y))
      if (row === undefined) rows.push([one])
      else row.push(one)
    }
    if (rows.length > 1 || (rows[0]?.length ?? 0) > 1) tables.push(rows)
  }
  return tables
}

const middle = ({ x, y, width, height }: Box): string => `@(${String(Math.round(x + width / 2))},${String(Math.round(y + height / 2))})`

/**
 * Add what stands on a screen to its list of texts: controls are named with their colours, cells become tables, and
 * panels, icons and pictures follow.
 * @param page - the texts as the text reader renders them, one per line with its centre.
 * @param structure - what was found in the pixels.
 * @returns the fuller list.
 */
export function withStructure(page: string, structure: ScreenStructure): string {
  const tables = tablesOf(structure.controls.filter(control => control.kind === 'cell'))
  const inTable = new Set(tables.flat(2).map(cell => cell.text))
  const named = new Map(structure.controls.filter(control => control.kind !== 'cell' && control.kind !== 'text').map(control => [control.text, control]))
  const lines = page.split('\n').flatMap((line) => {
    const text = /^\[[^\]]*\] (.*?)(?: \(words: .*\))?$/u.exec(line)?.[1]
    if (text === undefined) return [line]
    if (inTable.has(text)) return []
    const control = named.get(text)
    return [control === undefined ? line : `${line} {${control.kind}, fill ${control.fill}, text ${control.ink}}`]
  })
  for (const rows of tables) {
    const widest = rows.toSorted((a, b) => b.length - a.length)[0] ?? []
    lines.push(
      `Table; column centres x ${widest.map(({ box }) => String(Math.round(box.x + box.width / 2))).join(', ')}; row centres y `
      + `${rows.map(row => String(Math.round((row[0]?.box.y ?? 0) + (row[0]?.box.height ?? 0) / 2))).join(', ')}:`,
      ...rows.map(row => `| ${row.map(cell => cell.text).join(' | ')} |`),
    )
  }
  if (structure.panels.length > 0) {
    lines.push(`Areas of one colour: ${structure.panels.map(({ x, y, width, height, fill }) => `${fill} ${String(width)}x${String(height)} at ${String(x)},${String(y)}`).join('; ')}`)
  }
  if (structure.pictures.length > 0) {
    lines.push(`Icons and pictures without text: ${structure.pictures.map(box => `${String(box.width)}x${String(box.height)} ${middle(box)} mostly ${box.colour}`).join('; ')}`)
  }
  return lines.join('\n')
}

/**
 * Whether the texts and shapes explain a screen well enough to act on it without a vision model.
 * @param structure - what was found.
 * @param width - image width.
 * @param height - image height.
 * @returns true when it has controls or tables and pictures cover next to nothing.
 */
export function isExplained(structure: ScreenStructure, width: number, height: number): boolean {
  const pictures = structure.pictures.reduce((sum, box) => sum + box.width * box.height, 0)
  return structure.controls.filter(control => control.kind !== 'text').length >= 2 && pictures <= width * height * 0.03
}
