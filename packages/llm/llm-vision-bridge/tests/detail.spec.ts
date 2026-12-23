import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { detailSheet, findDetails, formatDetails } from '../src/detail.ts'

/** A textured picture with one small square planted in it. */
async function picture(x: number, y: number, side: number): Promise<Uint8Array> {
  const width = 1600
  const height = 900
  const data = Buffer.alloc(width * height * 3)
  let seed = 7
  for (let i = 0; i < width * height; i += 1) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    const column = i % width
    const row = Math.floor(i / width)
    const planted = column >= x && column < x + side && row >= y && row < y + side
    const light = 90 + 40 * Math.sin(column / 90) + (seed >> 16) % 9
    data[i * 3] = planted ? 230 : light
    data[i * 3 + 1] = planted ? 60 : light
    data[i * 3 + 2] = planted ? 40 : light + 10
  }
  return await sharp(data, { raw: { width, height, channels: 3 } }).png().toBuffer()
}

describe('small details', () => {
  it.each([2, 3, 6, 12, 32])('finds a mark %i pixels wide first of all', async (side) => {
    const { details, width, height } = await findDetails(await picture(700, 500, side), { most: 8 })
    expect([width, height]).toEqual([1600, 900])
    const near = details.find(d => Math.hypot(d.x - 700 - side / 2, d.y - 500 - side / 2) <= Math.max(4, side))
    expect(near).toBeDefined()
    expect(Number.parseInt((near?.colour ?? '#000000').slice(1, 3), 16)).toBeGreaterThan(130)
  })

  it('finds nothing in plain noise', async () => {
    const { details } = await findDetails(await picture(0, 0, 0), { least: 7 })
    expect(details).toEqual([])
  })

  it('shows what it found on one numbered sheet', async () => {
    const image = await picture(700, 500, 4)
    const { details } = await findDetails(image, { most: 7 })
    const sheet = await sharp(await detailSheet(image, details)).metadata()
    expect(sheet.width).toBe(1176)
    expect(sheet.height).toBe(Math.ceil(details.length / 6) * 196)
    expect(formatDetails(details).split('\n')).toHaveLength(details.length)
    expect(formatDetails(details)).toMatch(/^1\. at \d+,\d+, about \d+ px wide, #[0-9a-f]{6} on #[0-9a-f]{6}/u)
  })
})
