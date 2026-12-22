/**
 * Image facts measured from the pixels on this computer: the main colours, the colour and brightness of each ninth of
 * the image, and how closely two images match. They need no vision model, so a text-only model gets exact colours
 * even when no vision route works, and a model reproducing an image (a 3D render, a web page) can measure its progress.
 * @module @hackdevcode/dsh-llm-vision-bridge/analysis
 */
import { readFile } from 'node:fs/promises'
import type sharp from 'sharp'
import { createLazyRequire } from '@hackdevcode/dsh-lazy-require'

/** Load Sharp on the first measurement. */
const requireSharp = createLazyRequire<typeof sharp>('sharp', import.meta.url)

/** Read file bytes before passing to Sharp so libvips never keeps a Windows file handle cached. */
async function readImageBytes(input: Uint8Array | string): Promise<Uint8Array> {
  if (typeof input !== 'string') return input
  const buf = await readFile(input)
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
}

/** Names of the nine regions, row by row, as the OCR fallback names them. */
export const REGION_NAMES = ['top-left', 'top', 'top-right', 'left', 'centre', 'right', 'bottom-left', 'bottom', 'bottom-right'] as const

/** One main colour and the share of the image it covers. */
export interface PaletteColour {
  /** `#rrggbb`. */
  readonly hex: string
  /** Share of the pixels, 0 to 1. */
  readonly share: number
}

/** The average colour and brightness of one ninth of the image. */
export interface RegionColour {
  readonly name: typeof REGION_NAMES[number]
  readonly hex: string
  /** Relative luminance, 0 (black) to 1 (white). */
  readonly brightness: number
}

/** Facts measured from one image's pixels. */
export interface ImageMeasurement {
  readonly width: number
  readonly height: number
  /** Up to six main colours, the largest first. */
  readonly palette: readonly PaletteColour[]
  /** Average relative luminance of the whole image. */
  readonly brightness: number
  /** Average colour saturation, 0 (grey) to 1. */
  readonly saturation: number
  /** Share of pixels on a strong edge, a rough measure of detail. */
  readonly detail: number
  /** The nine regions, row by row. */
  readonly regions: readonly RegionColour[]
}

/** How closely a candidate image matches a reference. */
export interface ImageComparison {
  /** Colour match, 0 to 100: 100 minus the mean channel difference in percent, both scaled to the same size. */
  readonly colour: number
  /** Structure match, 0 to 100: SSIM of the brightness, which follows shapes and edges more than colours. */
  readonly structure: number
  /** The two scores combined, structure weighted more. */
  readonly overall: number
  readonly reference: { readonly width: number; readonly height: number }
  readonly candidate: { readonly width: number; readonly height: number }
  /** Per region, what differs, the largest difference first; empty when every region matches closely. */
  readonly regions: readonly RegionDifference[]
}

/** How one ninth of the candidate differs from the reference. */
export interface RegionDifference {
  readonly name: typeof REGION_NAMES[number]
  /** Mean channel difference in percent. */
  readonly difference: number
  readonly reference: string
  readonly candidate: string
  /** Plain words: brighter or darker, warmer or cooler, more or less saturated. */
  readonly notes: readonly string[]
}

/** A pixel region in the image's own pixels. */
export interface PixelRegion {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** Raw RGB pixels at a small working size. */
interface Pixels {
  readonly data: Uint8Array
  readonly width: number
  readonly height: number
}

/** Longest side the palette and region measurements work at. */
const MEASURE_SIZE = 160

/** Side of the square both images are scaled to for a comparison, by default. */
export const COMPARE_SIZE = 96

/** Smallest and largest comparison sides a caller may choose. */
export const COMPARE_SIZE_RANGE = [32, 1024] as const

/** Longest side of a difference image, at the least; a small comparison side would make it unreadable. */
const DIFF_MIN_SIDE = 256

/** Mean channel difference (0 to 255) below which a pixel counts as matching in a difference image. */
const DIFF_THRESHOLD = 8

/** Decode an image to raw RGB, flattened on white and scaled to fit `size`, or stretched to `size` square. */
async function pixels(
  input: Uint8Array | string, size: number, square: boolean,
): Promise<{ pixels: Pixels; width: number; height: number }> {
  const sharpen = requireSharp()
  const bytes = await readImageBytes(input)
  const image = sharpen(bytes, { failOn: 'none' })
  const meta = await image.metadata()
  const { data, info } = await image
    .flatten({ background: '#ffffff' })
    .resize(size, size, { fit: square ? 'fill' : 'inside', withoutEnlargement: !square })
    .removeAlpha()
    .toColourspace('srgb')
    .raw()
    .toBuffer({ resolveWithObject: true })
  return {
    pixels: { data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength), width: info.width, height: info.height },
    width: meta.autoOrient.width,
    height: meta.autoOrient.height,
  }
}

/** `#rrggbb` of three channels. */
function hex(r: number, g: number, b: number): string {
  return `#${[r, g, b].map(value => Math.round(Math.min(255, Math.max(0, value))).toString(16).padStart(2, '0')).join('')}`
}

/** Relative luminance of an sRGB colour, 0 to 1 (the perceptual weights, without linearization). */
function luminance(r: number, g: number, b: number): number {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
}

/** HSL saturation of an sRGB colour, 0 to 1. */
function saturationOf(r: number, g: number, b: number): number {
  const max = Math.max(r, g, b) / 255
  const min = Math.min(r, g, b) / 255
  const light = (max + min) / 2
  return max === min ? 0 : (max - min) / (1 - Math.abs(2 * light - 1))
}

/** Average colour of the pixels in a rectangle of the working image. */
function average(image: Pixels, x0: number, y0: number, x1: number, y1: number): [number, number, number] {
  let r = 0
  let g = 0
  let b = 0
  let count = 0
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const offset = (y * image.width + x) * 3
      r += image.data[offset] ?? 0
      g += image.data[offset + 1] ?? 0
      b += image.data[offset + 2] ?? 0
      count += 1
    }
  }
  return count === 0 ? [0, 0, 0] : [r / count, g / count, b / count]
}

/** The nine regions' bounds in the working image, row by row. */
function regionBounds(width: number, height: number): Array<[number, number, number, number]> {
  const bounds: Array<[number, number, number, number]> = []
  for (let row = 0; row < 3; row += 1) {
    for (let column = 0; column < 3; column += 1) {
      bounds.push([
        Math.floor(column * width / 3), Math.floor(row * height / 3),
        Math.max(Math.floor((column + 1) * width / 3), Math.floor(column * width / 3) + 1),
        Math.max(Math.floor((row + 1) * height / 3), Math.floor(row * height / 3) + 1),
      ])
    }
  }
  return bounds
}

/**
 * The main colours: pixels grouped into 4-bit-per-channel bins, the largest bins merged with near neighbours.
 * @param image - working pixels.
 * @returns up to six colours, the largest share first; colours under 2% are left out.
 */
function palette(image: Pixels): PaletteColour[] {
  const bins = new Map<number, { count: number; r: number; g: number; b: number }>()
  const total = image.width * image.height
  for (let index = 0; index < total; index += 1) {
    const r = image.data[index * 3] ?? 0
    const g = image.data[index * 3 + 1] ?? 0
    const b = image.data[index * 3 + 2] ?? 0
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)
    const bin = bins.get(key) ?? { count: 0, r: 0, g: 0, b: 0 }
    bin.count += 1
    bin.r += r
    bin.g += g
    bin.b += b
    bins.set(key, bin)
  }
  const groups: Array<{ count: number; r: number; g: number; b: number }> = []
  for (const bin of [...bins.values()].sort((left, right) => right.count - left.count)) {
    const [r, g, b] = [bin.r / bin.count, bin.g / bin.count, bin.b / bin.count]
    // A bin close to a larger group's colour is the same colour shaded slightly differently.
    const near = groups.find(group => Math.hypot(group.r / group.count - r, group.g / group.count - g, group.b / group.count - b) < 28)
    if (near === undefined) groups.push({ ...bin })
    else {
      near.count += bin.count
      near.r += bin.r
      near.g += bin.g
      near.b += bin.b
    }
  }
  return groups
    .sort((left, right) => right.count - left.count)
    .filter(group => group.count / total >= 0.02)
    .slice(0, 6)
    .map(group => ({ hex: hex(group.r / group.count, group.g / group.count, group.b / group.count), share: group.count / total }))
}

/** Share of pixels whose brightness differs strongly from the pixel to the right or below. */
function edgeShare(image: Pixels): number {
  let edges = 0
  let count = 0
  const lum = (x: number, y: number): number => {
    const offset = (y * image.width + x) * 3
    return luminance(image.data[offset] ?? 0, image.data[offset + 1] ?? 0, image.data[offset + 2] ?? 0)
  }
  for (let y = 0; y + 1 < image.height; y += 1) {
    for (let x = 0; x + 1 < image.width; x += 1) {
      const here = lum(x, y)
      if (Math.abs(here - lum(x + 1, y)) + Math.abs(here - lum(x, y + 1)) > 0.12) edges += 1
      count += 1
    }
  }
  return count === 0 ? 0 : edges / count
}

/**
 * Measure an image's colours, brightness and detail.
 * @param input - encoded image bytes or a file path.
 * @returns the measurement, in the image's own dimensions.
 */
export async function measureImage(input: Uint8Array | string): Promise<ImageMeasurement> {
  const { pixels: image, width, height } = await pixels(input, MEASURE_SIZE, false)
  const [r, g, b] = average(image, 0, 0, image.width, image.height)
  let saturation = 0
  for (let index = 0; index < image.width * image.height; index += 1) {
    saturation += saturationOf(image.data[index * 3] ?? 0, image.data[index * 3 + 1] ?? 0, image.data[index * 3 + 2] ?? 0)
  }
  return {
    width,
    height,
    palette: palette(image),
    brightness: luminance(r, g, b),
    saturation: saturation / Math.max(1, image.width * image.height),
    detail: edgeShare(image),
    regions: regionBounds(image.width, image.height).map(([x0, y0, x1, y1], index) => {
      const [rr, rg, rb] = average(image, x0, y0, x1, y1)
      return { name: REGION_NAMES[index] ?? 'centre', hex: hex(rr, rg, rb), brightness: luminance(rr, rg, rb) }
    }),
  }
}

/** A share as a whole percentage. */
function percent(value: number): string {
  return `${Math.round(value * 100)}%`
}

/**
 * The measurement as lines a model reads.
 * @param measurement - one image's measurement.
 * @returns the size, main colours, overall tone and the nine regions' colours.
 */
export function formatMeasurement(measurement: ImageMeasurement): string {
  const colours = measurement.palette.map(colour => `${colour.hex} ${percent(colour.share)}`).join(', ')
  const regions = measurement.regions.map(region => `${region.name} ${region.hex}`).join(', ')
  return [
    `${measurement.width}x${measurement.height} px; main colours ${colours === '' ? 'none above 2%' : colours}.`,
    `Brightness ${percent(measurement.brightness)}, saturation ${percent(measurement.saturation)}, detail (edge pixels) ${percent(measurement.detail)}.`,
    `Average colour by region: ${regions}.`,
  ].join('\n')
}

/**
 * The main colours in one short line, for a description that already says what the image shows.
 * @param measurement - one image's measurement.
 * @returns the line, or an empty string when no colour covers 2% of the image.
 */
export function formatPalette(measurement: ImageMeasurement): string {
  const colours = measurement.palette.map(colour => `${colour.hex} ${percent(colour.share)}`).join(', ')
  return colours === '' ? '' : `Measured main colours: ${colours}.`
}

/** SSIM of two equally sized brightness planes, averaged over 8-pixel windows. */
function ssim(left: Float64Array, right: Float64Array, size: number): number {
  const window = 8
  const c1 = (0.01) ** 2
  const c2 = (0.03) ** 2
  let total = 0
  let windows = 0
  for (let y0 = 0; y0 + window <= size; y0 += window / 2) {
    for (let x0 = 0; x0 + window <= size; x0 += window / 2) {
      let meanL = 0
      let meanR = 0
      for (let y = y0; y < y0 + window; y += 1) {
        for (let x = x0; x < x0 + window; x += 1) {
          meanL += left[y * size + x] ?? 0
          meanR += right[y * size + x] ?? 0
        }
      }
      const n = window * window
      meanL /= n
      meanR /= n
      let varL = 0
      let varR = 0
      let covariance = 0
      for (let y = y0; y < y0 + window; y += 1) {
        for (let x = x0; x < x0 + window; x += 1) {
          const dl = (left[y * size + x] ?? 0) - meanL
          const dr = (right[y * size + x] ?? 0) - meanR
          varL += dl * dl
          varR += dr * dr
          covariance += dl * dr
        }
      }
      varL /= n - 1
      varR /= n - 1
      covariance /= n - 1
      total += ((2 * meanL * meanR + c1) * (2 * covariance + c2)) / ((meanL ** 2 + meanR ** 2 + c1) * (varL + varR + c2))
      windows += 1
    }
  }
  return windows === 0 ? 1 : total / windows
}

/** Brightness plane of square working pixels. */
function brightnessPlane(image: Pixels): Float64Array {
  const plane = new Float64Array(image.width * image.height)
  for (let index = 0; index < plane.length; index += 1) {
    plane[index] = luminance(image.data[index * 3] ?? 0, image.data[index * 3 + 1] ?? 0, image.data[index * 3 + 2] ?? 0)
  }
  return plane
}

/** HSL hue of an sRGB colour in degrees, 0 to 360. */
function hueOf(r: number, g: number, b: number): number {
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  if (max === min) return 0
  const delta = max - min
  let hue: number
  if (max === r) hue = ((g - b) / delta) % 6
  else if (max === g) hue = (b - r) / delta + 2
  else hue = (r - g) / delta + 4
  return (hue * 60 + 360) % 360
}

/** A plain name for a hue. */
function hueName(hue: number): string {
  if (hue < 15 || hue >= 345) return 'red'
  if (hue < 45) return 'orange'
  if (hue < 70) return 'yellow'
  if (hue < 160) return 'green'
  if (hue < 200) return 'cyan'
  if (hue < 260) return 'blue'
  if (hue < 290) return 'purple'
  return 'magenta'
}

/** Below this saturation a colour reads as grey, so only its tint (warm or cool) is compared. */
const GREY = 0.15

/** Words for how a candidate colour differs from a reference colour. */
function differenceNotes(reference: [number, number, number], candidate: [number, number, number]): string[] {
  const notes: string[] = []
  const brightness = luminance(...candidate) - luminance(...reference)
  if (Math.abs(brightness) >= 0.06) notes.push(`${brightness > 0 ? 'brighter' : 'darker'} by ${percent(Math.abs(brightness))}`)
  const [referenceSaturation, candidateSaturation] = [saturationOf(...reference), saturationOf(...candidate)]
  const saturation = candidateSaturation - referenceSaturation
  if (saturation >= 0.1) notes.push(`more saturated${candidateSaturation > GREY ? ` (${hueName(hueOf(...candidate))})` : ''}`)
  else if (saturation <= -0.1) notes.push('less saturated')
  if (referenceSaturation > GREY && candidateSaturation > GREY) {
    const shift = Math.abs(hueOf(...candidate) - hueOf(...reference))
    const degrees = Math.min(shift, 360 - shift)
    if (degrees >= 12) {
      notes.push(`hue shifted ${Math.round(degrees)}° (reference ${hueName(hueOf(...reference))}, candidate ${hueName(hueOf(...candidate))})`)
    }
  } else if (referenceSaturation <= GREY && candidateSaturation <= GREY) {
    // Near-grey surfaces differ by the tint of the light on them: red against blue.
    const warmth = (candidate[0] - candidate[2]) - (reference[0] - reference[2])
    if (Math.abs(warmth) >= 12) notes.push(warmth > 0 ? 'warmer tint' : 'cooler tint')
  }
  return notes
}

/**
 * Compare a candidate image with a reference: both are scaled to the same square, so a different size or aspect ratio
 * is reported but does not stop the comparison.
 * @param reference - the image to match, as bytes or a file path.
 * @param candidate - the attempt, as bytes or a file path.
 * @param size - side of the square both are scaled to, 32 to 1024; larger catches finer differences and takes longer.
 * @returns the scores and the regions that differ.
 * @throws RangeError when `size` is outside 32 to 1024 or not a whole number.
 */
export async function compareImages(
  reference: Uint8Array | string, candidate: Uint8Array | string, size: number = COMPARE_SIZE,
): Promise<ImageComparison> {
  if (!Number.isInteger(size) || size < COMPARE_SIZE_RANGE[0] || size > COMPARE_SIZE_RANGE[1]) {
    throw /* plain-error: Public pixel-geometry API contracts RangeError for out-of-range size. */ new RangeError(
      `the comparison resolution must be a whole number from ${COMPARE_SIZE_RANGE[0]} to ${COMPARE_SIZE_RANGE[1]}`,
    )
  }
  const [left, right] = await Promise.all([pixels(reference, size, true), pixels(candidate, size, true)])
  let difference = 0
  for (let index = 0; index < left.pixels.data.length; index += 1) {
    difference += Math.abs((left.pixels.data[index] ?? 0) - (right.pixels.data[index] ?? 0))
  }
  const colour = 100 * (1 - difference / (left.pixels.data.length * 255))
  const structure = Math.max(0, 100 * ssim(brightnessPlane(left.pixels), brightnessPlane(right.pixels), size))
  const regions: RegionDifference[] = []
  for (const [index, [x0, y0, x1, y1]] of regionBounds(size, size).entries()) {
    const a = average(left.pixels, x0, y0, x1, y1)
    const b = average(right.pixels, x0, y0, x1, y1)
    let regionDifference = 0
    let count = 0
    for (let y = y0; y < y1; y += 1) {
      for (let x = x0; x < x1; x += 1) {
        for (let channel = 0; channel < 3; channel += 1) {
          const offset = (y * size + x) * 3 + channel
          regionDifference += Math.abs((left.pixels.data[offset] ?? 0) - (right.pixels.data[offset] ?? 0))
          count += 1
        }
      }
    }
    const share = 100 * regionDifference / (count * 255)
    const notes = differenceNotes(a, b)
    if (share >= 6 || notes.length > 0) {
      regions.push({ name: REGION_NAMES[index] ?? 'centre', difference: share, reference: hex(...a), candidate: hex(...b), notes })
    }
  }
  regions.sort((first, second) => second.difference - first.difference)
  return {
    colour,
    structure,
    overall: 0.4 * colour + 0.6 * structure,
    reference: { width: left.width, height: left.height },
    candidate: { width: right.width, height: right.height },
    regions,
  }
}

/**
 * The comparison as lines a model reads.
 * @param comparison - the scores and region differences.
 * @returns the scores, a size note when the shapes differ, and each differing region.
 */
export function formatComparison(comparison: ImageComparison): string {
  const lines = [
    `Measured match: overall ${comparison.overall.toFixed(1)}/100 (structure ${comparison.structure.toFixed(1)}, colour ${comparison.colour.toFixed(1)}).`,
  ]
  const { reference, candidate } = comparison
  const ratio = (reference.width / reference.height) / (candidate.width / candidate.height)
  if (Math.abs(ratio - 1) > 0.02) {
    lines.push(`The shapes differ: reference ${reference.width}x${reference.height}, candidate ${candidate.width}x${candidate.height}; render the candidate at the reference's aspect ratio.`)
  }
  if (comparison.regions.length === 0) lines.push('Every region matches closely in colour and brightness.')
  for (const region of comparison.regions) {
    const notes = region.notes.length === 0 ? '' : `; candidate is ${region.notes.join(', ')}`
    lines.push(`- ${region.name}: differs ${region.difference.toFixed(0)}% (reference ${region.reference}, candidate ${region.candidate})${notes}`)
  }
  return lines.join('\n')
}

/**
 * Cut one region out of an image and enlarge it, so a vision model sees small details.
 * @param input - encoded image bytes or a file path.
 * @param region - the region in the image's own pixels; it is clipped to the image.
 * @param longSide - the enlarged region's longest side.
 * @returns the region as PNG bytes and its clipped bounds.
 * @throws RangeError when the region lies outside the image.
 */
export async function cropRegion(
  input: Uint8Array | string, region: PixelRegion, longSide = 1280,
): Promise<{ data: Uint8Array; region: PixelRegion }> {
  const sharpen = requireSharp()
  const bytes = await readImageBytes(input)
  const meta = await sharpen(bytes, { failOn: 'none' }).metadata()
  const width = meta.autoOrient.width
  const height = meta.autoOrient.height
  const left = Math.max(0, Math.floor(region.x))
  const top = Math.max(0, Math.floor(region.y))
  const right = Math.min(width, Math.ceil(region.x + region.width))
  const bottom = Math.min(height, Math.ceil(region.y + region.height))
  if (right - left < 1 || bottom - top < 1) {
    throw /* plain-error: Public pixel-geometry API contracts RangeError for out-of-bounds crop. */ new RangeError(
      `the region ${region.x},${region.y} ${region.width}x${region.height} is outside the ${width}x${height} image`,
    )
  }
  const clipped = { x: left, y: top, width: right - left, height: bottom - top }
  const data = await sharpen(bytes, { failOn: 'none' })
    .rotate()
    .extract({ left, top, width: clipped.width, height: clipped.height })
    .resize(longSide, longSide, { fit: 'inside', kernel: 'lanczos3' })
    .png()
    .toBuffer()
  return { data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength), region: clipped }
}

/** A picture of where two images differ, and how much of it does. */
export interface DifferenceImage {
  /** PNG bytes: the reference in grey, with differing pixels in red, stronger where they differ more. */
  readonly data: Uint8Array
  readonly width: number
  readonly height: number
  /** Share of pixels that differ, 0 to 100. */
  readonly changed: number
}

/**
 * Draw where a candidate differs from a reference. Both are scaled to the reference's shape, with its longest side at
 * `size` (at least 256), so the picture lines up with the reference.
 * @param reference - the image to match.
 * @param candidate - the attempt.
 * @param size - the comparison side; the picture is never smaller than 256 pixels on its longest side.
 * @returns the PNG and the share of differing pixels.
 */
export async function differenceImage(
  reference: Uint8Array | string, candidate: Uint8Array | string, size: number = COMPARE_SIZE,
): Promise<DifferenceImage> {
  const sharpen = requireSharp()
  const [referenceBytes, candidateBytes] = await Promise.all([readImageBytes(reference), readImageBytes(candidate)])
  const meta = await sharpen(referenceBytes, { failOn: 'none' }).metadata()
  const side = Math.min(COMPARE_SIZE_RANGE[1] * 2, Math.max(DIFF_MIN_SIDE, size))
  const scale = side / Math.max(meta.autoOrient.width, meta.autoOrient.height, 1)
  const width = Math.max(1, Math.round(meta.autoOrient.width * scale))
  const height = Math.max(1, Math.round(meta.autoOrient.height * scale))
  const raw = async (bytes: Uint8Array): Promise<Buffer> => sharpen(bytes, { failOn: 'none' })
    .rotate().flatten({ background: '#ffffff' }).resize(width, height, { fit: 'fill' }).removeAlpha().toColourspace('srgb').raw().toBuffer()
  const [left, right] = await Promise.all([raw(referenceBytes), raw(candidateBytes)])
  const out = Buffer.alloc(width * height * 3)
  let changed = 0
  for (let pixel = 0; pixel < width * height; pixel += 1) {
    const offset = pixel * 3
    const r = left[offset] ?? 0
    const g = left[offset + 1] ?? 0
    const b = left[offset + 2] ?? 0
    const difference = (Math.abs(r - (right[offset] ?? 0)) + Math.abs(g - (right[offset + 1] ?? 0))
      + Math.abs(b - (right[offset + 2] ?? 0))) / 3
    // The reference, faded to light grey, so the red marks stand out and still line up with its shapes.
    const grey = 160 + Math.round(luminance(r, g, b) * 95)
    if (difference < DIFF_THRESHOLD) {
      out[offset] = grey
      out[offset + 1] = grey
      out[offset + 2] = grey
      continue
    }
    changed += 1
    const strength = Math.min(1, 0.35 + difference / 128)
    out[offset] = Math.round(grey + (220 - grey) * strength)
    out[offset + 1] = Math.round(grey * (1 - strength))
    out[offset + 2] = Math.round(grey * (1 - strength))
  }
  const png = await sharpen(out, { raw: { width, height, channels: 3 } }).png().toBuffer()
  return { data: new Uint8Array(png.buffer, png.byteOffset, png.byteLength), width, height, changed: 100 * changed / (width * height) }
}

/**
 * Convert any image Sharp decodes (TIFF, BMP, AVIF, SVG and others) to PNG, applying its orientation.
 * @param data - encoded image bytes.
 * @returns PNG bytes.
 * @throws when Sharp cannot decode the bytes.
 */
export async function convertToPng(data: Uint8Array): Promise<Uint8Array> {
  const png = await requireSharp()(data, { failOn: 'none' }).rotate().png().toBuffer()
  return new Uint8Array(png.buffer, png.byteOffset, png.byteLength)
}

/** Pixels of the original that one cell of a change check covers. */
const CHANGE_CELL = 8
/** Brightness step, of 255, from which a cell counts as changed. */
const CHANGE_STEP = 10

/**
 * Find where two pictures of the same size differ, as a person notices what changed on a screen.
 * @param before - the earlier picture.
 * @param after - the later picture.
 * @returns the smallest box around every change in pixels and its share of the picture, or undefined when the sizes differ;
 *   a share of 0 means nothing visible changed.
 */
export async function changedRegion(before: Uint8Array, after: Uint8Array): Promise<(PixelRegion & { share: number }) | undefined> {
  const sharpen = requireSharp()
  const [a, b] = await Promise.all([sharpen(before).metadata(), sharpen(after).metadata()])
  if (a.width !== b.width || a.height !== b.height) return undefined
  const width = Math.max(1, Math.ceil(b.width / CHANGE_CELL)), height = Math.max(1, Math.ceil(b.height / CHANGE_CELL))
  const cells = (data: Uint8Array): Promise<Uint8Array> => sharpen(data).flatten({ background: '#ffffff' })
    .resize(width, height, { fit: 'fill' }).greyscale().raw().toBuffer()
  const [one, two] = await Promise.all([cells(before), cells(after)])
  let left = width, top = height, right = -1, bottom = -1
  for (let i = 0; i < one.length; i += 1) {
    if (Math.abs((one[i] ?? 0) - (two[i] ?? 0)) < CHANGE_STEP) continue
    const x = i % width, y = Math.floor(i / width)
    left = Math.min(left, x)
    right = Math.max(right, x)
    top = Math.min(top, y)
    bottom = Math.max(bottom, y)
  }
  if (right < 0) return { x: 0, y: 0, width: 0, height: 0, share: 0 }
  const box = {
    x: left * CHANGE_CELL, y: top * CHANGE_CELL, width: (right - left + 1) * CHANGE_CELL, height: (bottom - top + 1) * CHANGE_CELL,
  }
  return { ...box, share: box.width * box.height / (b.width * b.height) }
}

/**
 * Decode an image to raw RGB at its own size.
 * @param input - the image's bytes.
 * @returns its pixels.
 */
export async function rasterOf(input: Uint8Array): Promise<{ data: Uint8Array; width: number; height: number }> {
  const sharpen = requireSharp()
  const { data, info } = await sharpen(input, { failOn: 'none' }).flatten({ background: '#ffffff' }).removeAlpha().toColourspace('srgb')
    .raw().toBuffer({ resolveWithObject: true })
  return { data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength), width: info.width, height: info.height }
}

/**
 * Enlarge an image so that small text in it can be read.
 * @param input - the image's bytes.
 * @param width - the new width in pixels.
 * @returns the enlarged image as PNG.
 */
export async function enlarge(input: Uint8Array, width: number): Promise<Uint8Array> {
  const sharpen = requireSharp()
  return await sharpen(input, { failOn: 'none' }).removeAlpha().resize(width, null, { kernel: 'lanczos3' }).png({ compressionLevel: 1 }).toBuffer()
}
