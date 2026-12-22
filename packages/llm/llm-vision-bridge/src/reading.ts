/**
 * Reading the text of an image with care for small print: text recognition misses much of what is written smaller than
 * it expects, so an image with small text is read once more at twice its size and both readings are joined.
 * @module @hackdevcode/dsh-llm-vision-bridge/reading
 */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { enlarge } from './analysis.ts'
import type { OcrLine, OcrPage } from './ocr.ts'

/** Lines lower than this many pixels are small print. */
const SMALL_LINE = 15
/** Largest image that is enlarged, in pixels; a larger one has room for its text. */
const MAX_PIXELS = 2_600_000
const FACTOR = 2

/** Whether a page's text is mostly small. */
function hasSmallPrint(page: OcrPage): boolean {
  if (page.width * page.height > MAX_PIXELS) return false
  const heights = page.lines.map(line => line.height).sort((a, b) => a - b)
  return heights.length > 0 && (heights[Math.floor(heights.length / 2)] ?? 0) < SMALL_LINE
}

function shrink<T extends Pick<OcrLine, 'x' | 'y' | 'width' | 'height'>>(box: T): T {
  const shrink = (value: number): number => Math.round(value / FACTOR)
  return { ...box, x: shrink(box.x), y: shrink(box.y), width: shrink(box.width), height: shrink(box.height) }
}

const touches = (a: OcrLine, b: OcrLine): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

/**
 * Join two readings of one image: the closer one counts, and the other adds what it missed.
 * @param close - the reading of the enlarged image, in the pixels of the original.
 * @param plain - the reading at the original size.
 * @returns one page in reading order.
 */
export function joinReadings(close: OcrPage, plain: OcrPage): OcrPage {
  const added = plain.lines.filter(line => !close.lines.some(known => touches(line, known)))
  const lines = [...close.lines, ...added].sort((a, b) => Math.abs(a.y - b.y) > 6 ? a.y - b.y : a.x - b.x)
  return { width: plain.width, height: plain.height, lines }
}

/**
 * Read an image, a second time closer when its text is small.
 * @param path - the image file.
 * @param recognize - reads the lines of one image file.
 * @returns the page, or undefined when this machine reads no text.
 */
export async function readCarefully(path: string, recognize: (path: string) => Promise<OcrPage | undefined>): Promise<OcrPage | undefined> {
  const plain = await recognize(path)
  if (plain === undefined || !hasSmallPrint(plain)) return plain
  const folder = await mkdtemp(join(tmpdir(), 'dsh-reading-'))
  try {
    const larger = join(folder, 'larger.png')
    await writeFile(larger, await enlarge(await readFile(path), plain.width * FACTOR))
    const close = await recognize(larger)
    if (close === undefined) return plain
    return joinReadings({
      ...close, lines: close.lines.map(line => ({ ...shrink(line), ...line.words === undefined ? {} : { words: line.words.map(shrink) } })),
    }, plain)
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 3 })
  }
}
