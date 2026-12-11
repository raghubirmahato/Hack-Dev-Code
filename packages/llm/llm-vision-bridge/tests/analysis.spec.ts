import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { describe, expect, it, onTestFinished } from 'vitest'
import {
  compareImages, convertToPng, cropRegion, differenceImage, formatComparison, formatMeasurement, formatPalette, measureImage,
} from '../src/analysis.ts'

/** A solid PNG. */
function solid(width: number, height: number, colour: string): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: colour } }).png().toBuffer()
}

/** A PNG whose top half is one colour and bottom half another. */
async function split(top: string, bottom: string, width = 90, height = 90): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: bottom } })
    .composite([{ input: await solid(width, height / 2, top), left: 0, top: 0 }])
    .png().toBuffer()
}

describe('measureImage', () => {
  it('finds the main colours with their shares and the colour of each region', async () => {
    const measured = await measureImage(await split('#ffffff', '#204080', 120, 60))
    expect(measured.width).toBe(120)
    expect(measured.height).toBe(60)
    expect(measured.palette.map(colour => colour.hex)).toEqual(['#ffffff', '#204080'])
    expect(measured.palette[0]?.share).toBeCloseTo(0.5, 1)
    expect(measured.regions.find(region => region.name === 'top-left')?.hex).toBe('#ffffff')
    expect(measured.regions.find(region => region.name === 'bottom')?.hex).toBe('#204080')
    expect(measured.detail).toBeGreaterThan(0)
    const text = formatMeasurement(measured)
    expect(text).toContain('120x60 px; main colours #ffffff 50%, #204080 50%.')
    expect(text).toContain('top-left #ffffff')
    expect(formatPalette(measured)).toBe('Measured main colours: #ffffff 50%, #204080 50%.')
  })

  it('merges shades of one colour and leaves out colours under 2%', async () => {
    const image = await sharp({ create: { width: 100, height: 100, channels: 3, background: '#808080' } })
      .composite([
        { input: await solid(100, 50, '#848484'), left: 0, top: 0 },
        { input: await solid(1, 1, '#ff0000'), left: 5, top: 5 },
      ])
      .png().toBuffer()
    const measured = await measureImage(image)
    expect(measured.palette).toHaveLength(1)
    expect(measured.palette[0]?.share).toBeGreaterThan(0.99)
    expect(measured.saturation).toBeLessThan(0.05)
  })

  it('reads image file paths without holding open OS file handles', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-analysis-handle-'))
    onTestFinished(() => { rmSync(dir, { recursive: true, force: true }) })
    const imgPath = join(dir, 'sample.png')
    writeFileSync(imgPath, await solid(32, 32, '#336699'))
    const measured = await measureImage(imgPath)
    expect(measured.palette[0]?.hex).toBe('#336699')
    rmSync(imgPath)
  })
})

describe('compareImages resolution and differenceImage', () => {
  /** A white square with a small dark mark in one corner. */
  async function marked(size: number, mark: number): Promise<Buffer> {
    return sharp({ create: { width: size, height: size, channels: 3, background: '#ffffff' } })
      .composite([{ input: await solid(mark, mark, '#000000'), left: 0, top: 0 }])
      .png().toBuffer()
  }

  /** Black and white vertical stripes `width` pixels wide, which shrink to plain grey. */
  async function stripes(size: number, width: number): Promise<Buffer> {
    const raw = Buffer.alloc(size * size)
    for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) raw[y * size + x] = Math.floor(x / width) % 2 === 0 ? 0 : 255
    return sharp(raw, { raw: { width: size, height: size, channels: 1 } }).png().toBuffer()
  }

  it('sees fine texture at a higher resolution that the default side averages away', async () => {
    const grey = await solid(800, 800, '#bcbcbc')
    const striped = await stripes(800, 4)
    const coarse = await compareImages(grey, striped)
    const fine = await compareImages(grey, striped, 512)
    expect(fine.structure).toBeLessThan(coarse.structure - 20)
    const plain = await solid(800, 800, '#ffffff')
    const dotted = await marked(800, 6)
    await expect(compareImages(plain, dotted, 31)).rejects.toThrow(RangeError)
    await expect(compareImages(plain, dotted, 1025)).rejects.toThrow('from 32 to 1024')
    await expect(compareImages(plain, dotted, 64.5)).rejects.toThrow(RangeError)
  })

  it('draws the differing pixels in red over the reference, in the reference shape', async () => {
    const reference = await split('#ff8800', '#003366', 200, 100)
    const candidate = await split('#ff8800', '#6699cc', 200, 100)
    const difference = await differenceImage(reference, candidate, 96)
    // Never smaller than 256 on the long side, and the reference's 2:1 shape.
    expect([difference.width, difference.height]).toEqual([256, 128])
    expect(difference.changed).toBeCloseTo(50, 0)
    const { data, info } = await sharp(difference.data).raw().toBuffer({ resolveWithObject: true })
    const at = (x: number, y: number): number[] => {
      const start = (y * info.width + x) * info.channels
      return [...data.subarray(start, start + 3)]
    }
    const [topR, topG, topB] = at(128, 10)
    expect(topR).toBe(topG)
    expect(topG).toBe(topB)
    const [bottomR, bottomG] = at(128, 118)
    expect(bottomR).toBeGreaterThan(200)
    expect(bottomG).toBeLessThan(120)
    expect((await differenceImage(reference, reference)).changed).toBe(0)
  })
})

describe('compareImages', () => {
  it('scores identical images as a full match', async () => {
    const image = await split('#ff8800', '#003366')
    const comparison = await compareImages(image, image)
    expect(comparison.overall).toBeCloseTo(100, 5)
    expect(comparison.regions).toEqual([])
    expect(formatComparison(comparison)).toContain('Every region matches closely')
  })

  it('names the regions that differ and how, and notes a different shape', async () => {
    const reference = await split('#ff8800', '#003366')
    const candidate = await split('#ff8800', '#6699cc', 90, 44)
    const comparison = await compareImages(reference, candidate)
    expect(comparison.overall).toBeLessThan(95)
    expect(comparison.regions.map(region => region.name)).toEqual(expect.arrayContaining(['bottom-left', 'bottom', 'bottom-right']))
    expect(comparison.regions.map(region => region.name)).not.toContain('top')
    expect(comparison.regions[0]?.notes).toEqual(['brighter by 40%', 'less saturated'])
    const text = formatComparison(comparison)
    expect(text).toContain('The shapes differ: reference 90x90, candidate 90x44')
    expect(text).toMatch(/- bottom(-left|-right)?: differs \d+% \(reference #003366, candidate #6699cc\); candidate is brighter/u)
  })

  it('names saturation, hue shifts and the tint of near-grey surfaces', async () => {
    const notes = async (reference: string, candidate: string) =>
      (await compareImages(await solid(30, 30, reference), await solid(30, 30, candidate))).regions[0]?.notes ?? []
    expect(await notes('#808080', '#c07040')).toEqual(['more saturated (orange)'])
    expect(await notes('#c07040', '#808080')).toEqual(['less saturated'])
    expect(await notes('#ff0000', '#ff8000')).toEqual(['brighter by 36%', 'hue shifted 30° (reference red, candidate orange)'])
    expect(await notes('#808080', '#78788c')).toEqual(['cooler tint'])
    expect(await notes('#808080', '#8c7c78')).toEqual(['warmer tint'])
    // A deeper shade of the same red differs, but only in amount, so no words are added.
    expect(await notes('#c00000', '#ff0000')).toEqual([])
  })
})

describe('cropRegion', () => {
  it('cuts the region, clips it to the image and enlarges it', async () => {
    const image = await split('#ffffff', '#000000', 200, 100)
    const { data, region } = await cropRegion(image, { x: 150, y: 60, width: 100, height: 100 }, 400)
    expect(region).toEqual({ x: 150, y: 60, width: 50, height: 40 })
    const meta = await sharp(data).metadata()
    expect([meta.width, meta.height]).toEqual([400, 320])
    const measured = await measureImage(data)
    expect(measured.palette[0]?.hex).toBe('#000000')
  })

  it('refuses a region outside the image', async () => {
    await expect(cropRegion(await solid(10, 10, '#ffffff'), { x: 20, y: 0, width: 5, height: 5 })).rejects.toThrow(RangeError)
  })
})

describe('convertToPng', () => {
  it('converts a format the attachment store does not take', async () => {
    const tiff = await sharp({ create: { width: 8, height: 4, channels: 3, background: '#123456' } }).tiff({ compression: 'lzw' }).toBuffer()
    const png = await convertToPng(tiff)
    expect([...png.subarray(1, 4)]).toEqual([0x50, 0x4e, 0x47])
    expect((await measureImage(png)).palette[0]?.hex).toBe('#123456')
  })
})
