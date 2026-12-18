import { afterEach, describe, expect, it, vi } from 'vitest'
import { bundledOfficialPreviews, officialPreviewFile, type OfficialPreviewMap } from '../src/client/official-previews.ts'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('official preview convention lookup', () => {
  it('returns an empty map when the build-time define is absent and reads it when present', () => {
    expect(bundledOfficialPreviews()).toEqual({})
    const map: OfficialPreviewMap = { '@hackdevcode/dsh-experimental-forge-bundle': { default: true, zh: true } }
    vi.stubGlobal('__DSH_OFFICIAL_PREVIEWS__', map)
    expect(bundledOfficialPreviews()).toEqual(map)
  })

  it('selects preview.zh.svg for Chinese locales and falls back to preview.svg or zh-only', () => {
    const previews: OfficialPreviewMap = {
      '@hackdevcode/both': { default: true, zh: true },
      '@hackdevcode/default-only': { default: true },
      '@hackdevcode/zh-only': { zh: true },
      '@hackdevcode/empty': {},
    }
    expect(officialPreviewFile('@hackdevcode/both', 'zh-CN', previews)).toBe('preview.zh.svg')
    expect(officialPreviewFile('@hackdevcode/both', 'zh', previews)).toBe('preview.zh.svg')
    expect(officialPreviewFile('@hackdevcode/both', 'en-US', previews)).toBe('preview.svg')
    expect(officialPreviewFile('@hackdevcode/default-only', 'zh-CN', previews)).toBe('preview.svg')
    expect(officialPreviewFile('@hackdevcode/zh-only', 'en', previews)).toBe('preview.zh.svg')
    expect(officialPreviewFile('@hackdevcode/empty', 'en', previews)).toBeUndefined()
    expect(officialPreviewFile('@hackdevcode/unknown', 'en', previews)).toBeUndefined()
  })
})
