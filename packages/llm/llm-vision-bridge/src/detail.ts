/**
 * Finding small details: every original pixel is compared with its surroundings at several scales, so a thing a few
 * pixels wide is found, measured and enlarged, however large the image is. No model is needed to find them.
 * @module @hackdevcode/dsh-llm-vision-bridge/detail
 */

import { readFile } from 'node:fs/promises'
import type sharp from 'sharp'
import { createLazyRequire } from '@hackdevcode/dsh-lazy-require'

/** Load Sharp on the first search. */
const requireSharp = createLazyRequire<typeof sharp>('sharp', import.meta.url)

/** One small thing that stands out from what is around it. */
export interface Detail {
  /** Centre in the image's own pixels. */
  readonly x: number
  readonly y: number
  /** About how wide it is, in the image's own pixels. */
  readonly size: number
  /** Its colour and the colour around it, as #rrggbb. */
  readonly colour: string
  readonly around: string
  /** How many times stronger it is than the usual texture near it. */
  readonly strength: number
}

/** What a detail search needs to know. */
export interface DetailOptions {
  /** Most details to return; default 40. */
  readonly most?: number
  /** Least strength that counts; default 4. */
  readonly least?: number
}

/** Largest image that is searched pixel by pixel; a larger one is halved until it fits. */
const MAX_SEARCHED_PIXELS = 50_000_000
/** Side of the squares in which the usual texture is measured, in pixels of each scale. */
const BLOCK = 16
/** Scales searched: each is half the size of the one before. */
const LEVELS = 6
/** Differences weaker than this (0-255) are noise of the camera or of the file format. */
const NOISE = 2.2

interface Level {
  readonly width: number
  readonly height: number
  readonly data: Float32Array
}

/** Half the size, each pixel the mean of four. */
function halve(from: Level): Level {
  const width = from.width >> 1
  const height = from.height >> 1
  const data = new Float32Array(width * height * 3)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const a = (y * 2 * from.width + x * 2) * 3
      const b = a + from.width * 3
      const o = (y * width + x) * 3
      for (let c = 0; c < 3; c += 1) {
        data[o + c] = ((from.data[a + c] ?? 0) + (from.data[a + 3 + c] ?? 0) + (from.data[b + c] ?? 0) + (from.data[b + 3 + c] ?? 0)) / 4
      }
    }
  }
  return { width, height, data }
}

const RING: readonly (readonly [number, number])[] = [
  [-3, 0], [3, 0], [0, -3], [0, 3], [-2, -2], [2, -2], [-2, 2], [2, 2],
]

/** How far each pixel's colour is from the ring around it, as the eye weighs brightness and colour. */
function contrast(level: Level): Float32Array {
  const { width, height, data } = level
  const out = new Float32Array(width * height)
  const steps = RING.map(([x, y]) => (y * width + x) * 3)
  for (let y = 3; y < height - 3; y += 1) {
    for (let x = 3; x < width - 3; x += 1) {
      const i = (y * width + x) * 3
      let r = 0
      let g = 0
      let b = 0
      for (const step of steps) {
        r += data[i + step] ?? 0
        g += data[i + step + 1] ?? 0
        b += data[i + step + 2] ?? 0
      }
      // The ring must agree with itself: an edge has two sides, a detail has one surrounding.
      let spread = 0
      const mr = r / 8
      const mg = g / 8
      const mb = b / 8
      for (const step of steps) {
        spread += Math.abs((data[i + step] ?? 0) - mr) + Math.abs((data[i + step + 1] ?? 0) - mg) + Math.abs((data[i + step + 2] ?? 0) - mb)
      }
      const dr = (data[i] ?? 0) - mr
      const dg = (data[i + 1] ?? 0) - mg
      const db = (data[i + 2] ?? 0) - mb
      const light = 0.3 * dr + 0.59 * dg + 0.11 * db
      const red = dr - dg
      const blue = (dr + dg) / 2 - db
      out[y * width + x] = Math.max(0, Math.sqrt(light * light + 0.3 * red * red + 0.2 * blue * blue) - spread / 24)
    }
  }
  return out
}

/** The usual contrast in every block: the middle value of the block and its neighbours, so one detail does not hide itself. */
function usual(map: Float32Array, width: number, height: number): { data: Float32Array; columns: number; rows: number } {
  const columns = Math.max(1, Math.ceil(width / BLOCK))
  const rows = Math.max(1, Math.ceil(height / BLOCK))
  const means = new Float32Array(columns * rows)
  for (let by = 0; by < rows; by += 1) {
    for (let bx = 0; bx < columns; bx += 1) {
      let sum = 0
      let count = 0
      for (let y = by * BLOCK; y < Math.min(height, (by + 1) * BLOCK); y += 1) {
        for (let x = bx * BLOCK; x < Math.min(width, (bx + 1) * BLOCK); x += 1) {
          const v = map[y * width + x] ?? 0
          sum += v * v
          count += 1
        }
      }
      means[by * columns + bx] = Math.sqrt(sum / Math.max(1, count))
    }
  }
  const data = new Float32Array(columns * rows)
  for (let by = 0; by < rows; by += 1) {
    for (let bx = 0; bx < columns; bx += 1) {
      const near: number[] = []
      for (let y = Math.max(0, by - 1); y <= Math.min(rows - 1, by + 1); y += 1) {
        for (let x = Math.max(0, bx - 1); x <= Math.min(columns - 1, bx + 1); x += 1) near.push(means[y * columns + x] ?? 0)
      }
      near.sort((a, b) => a - b)
      data[by * columns + bx] = near[Math.floor(near.length / 2)] ?? 0
    }
  }
  return { data, columns, rows }
}

function hexAt(level: Level, x: number, y: number): string {
  const i = (Math.min(level.height - 1, Math.max(0, y)) * level.width + Math.min(level.width - 1, Math.max(0, x))) * 3
  return `#${[0, 1, 2].map(c => Math.round(level.data[i + c] ?? 0).toString(16).padStart(2, '0')).join('')}`
}

/**
 * Find the small things in an image that stand out from their surroundings, strongest first.
 * @param input - the image file's bytes, or its path.
 * @param options - how many to return and how strong they must be.
 * @returns the details in the image's own pixels, and the image's size.
 */
export async function findDetails(
  input: Uint8Array | string, options: DetailOptions = {},
): Promise<{ details: Detail[]; width: number; height: number }> {
  const { most = 40, least = 4 } = options
  const open = requireSharp()
  const bytes = typeof input === 'string' ? await readFile(input) : input
  const { data, info } = await open(bytes, { failOn: 'none', limitInputPixels: false })
    .rotate().flatten({ background: '#ffffff' }).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true })
  let level: Level = { width: info.width, height: info.height, data: Float32Array.from(data) }
  let scale = 1
  while (level.width * level.height > MAX_SEARCHED_PIXELS) {
    level = halve(level)
    scale *= 2
  }
  const scales: Detail[][] = []
  for (let step = 0; step < LEVELS && level.width > 24 && level.height > 24; step += 1) {
    const map = contrast(level)
    const near = usual(map, level.width, level.height)
    const { width, height } = level
    const found: Detail[] = []
    for (let y = 3; y < height - 3; y += 1) {
      for (let x = 3; x < width - 3; x += 1) {
        const at = y * width + x
        const value = map[at] ?? 0
        if (value < NOISE * least) continue
        const strength = value / ((near.data[Math.floor(y / BLOCK) * near.columns + Math.floor(x / BLOCK)] ?? 0) + NOISE)
        if (strength < least) continue
        if (value < (map[at - 1] ?? 0) || value <= (map[at + 1] ?? 0)) continue
        if (value < (map[at - width] ?? 0) || value <= (map[at + width] ?? 0)) continue
        found.push({
          x: Math.round((x + 0.5) * scale), y: Math.round((y + 0.5) * scale), size: Math.max(1, Math.round(1.8 * scale)),
          colour: hexAt(level, x, y), around: hexAt(level, x + 3, y), strength: Math.round(strength * 10) / 10,
        })
      }
    }
    scales.push(found.sort((a, b) => b.strength - a.strength))
    level = halve(level)
    scale *= 2
  }
  // Every scale names its strongest in turn, or a thousand grains of sand would hide the stone among them.
  const details: Detail[] = []
  const next = scales.map(() => 0)
  while (details.length < most) {
    let added = false
    for (const [index, found] of scales.entries()) {
      while ((next[index] ?? 0) < found.length && details.length < most) {
        const candidate = found[next[index] ?? 0]
        next[index] = (next[index] ?? 0) + 1
        if (candidate === undefined) break
        const apart = (one: Detail): number => 2 * Math.max(Math.min(one.size, candidate.size), 4)
        const known = details.some(one => Math.hypot(one.x - candidate.x, one.y - candidate.y) < apart(one))
        if (known) continue
        details.push(candidate)
        added = true
        break
      }
    }
    if (!added) break
  }
  return { details, width: info.width, height: info.height }
}

/** Side of one enlarged piece on a sheet, in pixels, and how many stand in a row. */
const PIECE = 192
const PIECES_IN_A_ROW = 6

/**
 * Put enlarged pieces of an image on one numbered sheet, so that a single look shows every small detail.
 * @param input - the image's bytes.
 * @param details - what to show; the number on a piece is its place in this list, from 1.
 * @returns the sheet as PNG.
 */
export async function detailSheet(input: Uint8Array, details: readonly Detail[]): Promise<Uint8Array> {
  const open = requireSharp()
  // Pixels, not the file: decoding a large file again for every piece takes most of the time.
  const { data, info } = await open(input, { failOn: 'none', limitInputPixels: false })
    .rotate().flatten({ background: '#ffffff' }).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true })
  const raw = { width: info.width, height: info.height, channels: 3 as const }
  const pieces = await Promise.all(details.map(async (detail, index) => {
    const side = Math.min(info.width, info.height, Math.max(24, detail.size * 5))
    const left = Math.min(info.width - side, Math.max(0, Math.round(detail.x - side / 2)))
    const top = Math.min(info.height - side, Math.max(0, Math.round(detail.y - side / 2)))
    const image = await open(data, { raw }).extract({ left, top, width: side, height: side })
      .resize(PIECE, PIECE, { kernel: side < PIECE / 3 ? 'cubic' : 'lanczos3' }).png({ compressionLevel: 1 }).toBuffer()
    return { input: image, left: (index % PIECES_IN_A_ROW) * (PIECE + 4), top: Math.floor(index / PIECES_IN_A_ROW) * (PIECE + 4) }
  }))
  const width = PIECES_IN_A_ROW * (PIECE + 4)
  const height = Math.max(1, Math.ceil(details.length / PIECES_IN_A_ROW)) * (PIECE + 4)
  const labels = pieces.map((piece, index) => `<rect x="${piece.left}" y="${piece.top}" width="30" height="20" fill="#000"/>`
    + `<text x="${piece.left + 4}" y="${piece.top + 15}" font-family="sans-serif" font-size="15" fill="#fff">${index + 1}</text>`).join('')
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${labels}</svg>`)
  return await open({ create: { width, height, channels: 3, background: '#fff' } })
    .composite([...pieces, { input: svg, left: 0, top: 0 }]).png({ compressionLevel: 6 }).toBuffer()
}

/**
 * The details as lines a model can use.
 * @param details - what was found.
 * @returns one line each: number, centre, width, colours and strength.
 */
export function formatDetails(details: readonly Detail[]): string {
  return details.map((d, index) => `${index + 1}. at ${d.x},${d.y}, about ${d.size} px wide, `
    + `${d.colour} on ${d.around}, ${d.strength}x its surroundings`).join('\n')
}
