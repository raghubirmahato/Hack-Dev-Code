import { writeFile } from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import { executeToolFixture } from '@hackdevcode/dsh-tool-testkit'
import * as NativeToolRegistry from '@hackdevcode/dsh-tool-registry-native'
import ToolRuntime from '@hackdevcode/dsh-tools'
import SystemPrompt from '@hackdevcode/dsh-system-prompt'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import { MemorySessionDataService } from '@hackdevcode/dsh-agent-loop-testkit'
import { ToolCallId } from '@hackdevcode/dsh-llm'
import { registerDisplayTools } from '../src/displays.ts'
import type { DisplayBackend, ElementPatternAction, OcrLine, WindowInfo } from '../src/displays.ts'
import {
  editDistance,
  formatMatchNote,
  parseControlLines,
  rankControlMatches,
  selectControlMatch,
  stripAccelerators,
} from '../src/match.ts'

const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
)

describe('scored control matching (src/match.ts)', () => {
  it('strips single accelerator ampersands while keeping escaped && and spaced &', () => {
    expect(stripAccelerators('&Save')).toBe('Save')
    expect(stripAccelerators('S&ave')).toBe('Save')
    expect(stripAccelerators('Save &As...')).toBe('Save As...')
    expect(stripAccelerators('Save && Exit')).toBe('Save & Exit')
    expect(stripAccelerators('Save & Close')).toBe('Save & Close')
  })

  it('computes Damerau-Levenshtein edit distance including transpositions', () => {
    expect(editDistance('save', 'save')).toBe(0)
    expect(editDistance('svae', 'save')).toBe(1)
    expect(editDistance('savve', 'save')).toBe(1)
    expect(editDistance('exprot', 'export')).toBe(1)
    expect(editDistance('continue', 'save')).toBeGreaterThan(4)
  })

  it('ranks exact > close > prefix > whole-word > substring > fuzzy', () => {
    const candidates = parseControlLines([
      '[1] Button "Exprot" @(10,10)',
      '[2] Button "Re-exported" @(20,20)',
      '[3] Button "Quick Export" @(30,30)',
      '[4] Button "Export PDF" @(40,40)',
      '[5] Button "Export..." @(50,50)',
      '[6] Button "Export" @(60,60)',
    ])
    const ranked = rankControlMatches(candidates, 'Export')
    expect(ranked.map(entry => [entry.candidate.index, entry.kind])).toEqual([
      [6, 'exact'],
      [5, 'close'],
      [4, 'prefix'],
      [3, 'word'],
      [2, 'contains'],
      [1, 'fuzzy'],
    ])
    for (let i = 1; i < ranked.length; i++) {
      expect(ranked[i - 1]!.score).toBeGreaterThan(ranked[i]!.score)
    }
  })

  it('matches accelerator labels (&Save, S&ave) cleanly and ignores punctuation for close matches', () => {
    const candidates = parseControlLines([
      '[11] MenuItem "Save As" @(10,10)',
      '[12] MenuItem "&Save" @(20,20)',
    ])
    const ranked = rankControlMatches(candidates, 'Save')
    expect(ranked[0]?.candidate.index).toBe(12)
    expect(ranked[0]?.kind).toBe('exact')

    const midAccel = parseControlLines(['[7] Button "S&ave" @(10,10)', '[8] Button "Save All" @(20,20)'])
    expect(rankControlMatches(midAccel, 'Save')[0]?.candidate.index).toBe(7)

    const ellipsis = parseControlLines([
      '[11] MenuItem "Save As Copy" @(10,10)',
      '[12] MenuItem "Save As\u2026" @(20,20)',
    ])
    const rankedEllipsis = rankControlMatches(ellipsis, 'Save As')
    expect(rankedEllipsis[0]?.candidate.index).toBe(12)
    expect(rankedEllipsis[0]?.kind).toBe('close')
    expect(formatMatchNote(rankedEllipsis[0]!, rankedEllipsis[1])).toBe(
      "matched 'Save As\u2026' [12] (close match, score 90); next best 'Save As Copy' [11]",
    )
  })

  it('applies role match bonus to break ties without inverting match tiers', () => {
    const tiedName = parseControlLines([
      '[1] MenuItem "Save" @(10,10)',
      '[2] Button "Save" @(20,20)',
    ])
    const withRole = rankControlMatches(tiedName, 'Save', 'Button')
    expect(withRole[0]?.candidate.index).toBe(2)
    expect(withRole[0]!.score).toBeGreaterThan(withRole[1]!.score)
    expect(selectControlMatch(withRole)).toMatchObject({ status: 'matched', match: { candidate: { index: 2 } } })

    // Without role, the two identical-tier matches tie and refuse.
    const withoutRole = rankControlMatches(tiedName, 'Save')
    expect(selectControlMatch(withoutRole)).toMatchObject({ status: 'tied', score: 100 })

    // Exact match without matching role still beats a prefix match with matching role.
    const crossTier = parseControlLines([
      '[3] Button "Save As" @(10,10)',
      '[4] MenuItem "Save" @(20,20)',
    ])
    const rankedCross = rankControlMatches(crossTier, 'Save', 'Button')
    expect(rankedCross[0]?.candidate.index).toBe(4)
    expect(rankedCross[0]?.kind).toBe('exact')
  })

  it('reports tied top matches when scores are equal', () => {
    const candidates = parseControlLines([
      '~[5] Button "Open" @(1,1)',
      '~[6] Button "Open recent" @(2,2)',
    ])
    const ranked = rankControlMatches(candidates, 'Op')
    const selected = selectControlMatch(ranked)
    expect(selected.status).toBe('tied')
    if (selected.status === 'tied') {
      expect(selected.tied.map(entry => entry.candidate.index)).toEqual([5, 6])
    }
  })
})

describe('desktop_element scored matching integration', () => {
  let ctx: Context

  beforeEach(async () => {
    ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
  })

  afterEach(async () => {
    await ctx.fiber.dispose()
  })

  function desktop(options: {
    find?: string
    read?: string
    ocr?: OcrLine[]
  } = {}): { backend: DisplayBackend; actions: string[] } {
    const actions: string[] = []
    const windows: WindowInfo[] = [
      { handle: 10, pid: 1, process: 'app', title: 'Dialog', x: 0, y: 0, width: 800, height: 600, minimized: false, foreground: true },
    ]
    const backend: DisplayBackend = {
      list: async () => [{ index: 0, name: 'main', primary: true, x: 0, y: 0, width: 1920, height: 1080 }],
      capture: async (path) => { await writeFile(path, PIXEL); return { width: 800, height: 600, scale: 1 } },
      pointer: async (x, y, button, count) => { actions.push(`pointer ${String(x)},${String(y)} ${button} x${String(count)}`) },
      drag: async () => {},
      scroll: async () => {},
      keys: async () => {},
      type: async () => {},
      windows: async () => windows.map(w => ({ ...w })),
      window: async () => {},
      open: async () => {},
      readText: async () => options.read ?? '',
      pressButton: async () => {},
      holdKeys: async () => {},
      place: async () => {},
      launch: async app => `Started ${app}`,
      findElements: async () => options.find ?? '',
      elementAction: async (_handle, index, action: ElementPatternAction) => {
        actions.push(`act [${String(index)}] ${action}`)
        return `Control [${String(index)}]`
      },
      elementPoint: async (_handle, index) => ({ x: index * 10, y: 50 }),
      ocr: async () => options.ocr ?? [],
      close: () => {},
    }
    return { backend, actions }
  }

  async function call(backend: DisplayBackend, args: Record<string, unknown>): Promise<{ isError: boolean; text: string }> {
    await ctx.plugin({ inject: ['tools'], apply: (inner: Context) => { registerDisplayTools(inner, backend) } })
    const result = await executeToolFixture(ctx, {
      name: 'desktop_element',
      callId: ToolCallId('match-test'),
      arguments: args,
      signal: new AbortController().signal,
    })
    return { isError: result.isError, text: JSON.stringify(result.content) }
  }

  it('keeps exact-match result unchanged with no extra match note', async () => {
    const { backend, actions } = desktop({
      find: '=[3] Button "Save" @(30,50)\n~[4] Button "Save As" @(40,50)\n',
    })
    const res = await call(backend, { action: 'click', name: 'Save' })
    expect(res.isError).toBe(false)
    expect(res.text).toContain('click on [3] at (30, 50) in \\"Dialog\\"')
    expect(res.text).not.toContain('matched \'')
    expect(actions).toEqual(['pointer 30,50 left x1'])
  })

  it('acts on a clear non-exact winner and reports the score and runner-up', async () => {
    const { backend, actions } = desktop({
      find: '~[11] MenuItem "Save As Copy" @(110,50)\n~[12] MenuItem "Save As\u2026" @(120,50)\n',
    })
    const res = await call(backend, { action: 'invoke', name: 'Save As' })
    expect(res.isError).toBe(false)
    expect(actions).toEqual(['act [12] invoke'])
    expect(res.text).toContain("matched 'Save As\u2026' [12] (close match, score 90); next best 'Save As Copy' [11]")
  })

  it('refuses to act when the top two matches are tied and asks for the [n] index', async () => {
    const { backend, actions } = desktop({
      find: '~[5] Button "Export PDF" @(50,50)\n~[6] Button "Export PNG" @(60,50)\n',
    })
    const res = await call(backend, { action: 'click', name: 'Export' })
    expect(res.isError).toBe(true)
    expect(res.text).toContain('2 controls match; pass index')
    expect(res.text).toContain('[5] Button \\"Export PDF\\"')
    expect(res.text).toContain('[6] Button \\"Export PNG\\"')
    expect(actions).toEqual([])
  })

  it('finds accelerator (&Save) and fuzzy typo matches via readText when findElements returns empty', async () => {
    const { backend, actions } = desktop({
      find: '',
      read: '[1] Window "Dialog"\n  [11] Button "Cancel" @(110,50)\n  [12] Button "S&ave" @(120,50)\n',
    })
    const res = await call(backend, { action: 'click', name: 'Save', timeout_ms: 0 })
    expect(res.isError).toBe(false)
    expect(actions).toEqual(['pointer 120,50 left x1'])
    expect(res.text).not.toContain('matched \'')
  })

  it('falls back to readText for fuzzy matches and reports the fuzzy score', async () => {
    const { backend, actions } = desktop({
      find: '',
      read: '[1] Window "Dialog"\n  [11] Button "Cancel" @(110,50)\n  [12] Button "Settings" @(120,50)\n',
    })
    const res = await call(backend, { action: 'click', name: 'Sttings', timeout_ms: 0 })
    expect(res.isError).toBe(false)
    expect(actions).toEqual(['pointer 120,50 left x1'])
    expect(res.text).toContain("matched 'Settings' [12] (fuzzy match, score 36)")
  })

  it('keeps OCR fallback for clicks when neither controls nor fuzzy match find anything', async () => {
    const { backend, actions } = desktop({
      find: '',
      read: '[1] Window "Dialog"\n  [2] Button "Close" @(20,50)\n',
      ocr: [{ text: 'Play Now', x: 300, y: 200, width: 100, height: 20 }],
    })
    const res = await call(backend, { action: 'click', name: 'Play Now', timeout_ms: 0 })
    expect(res.isError).toBe(false)
    expect(actions).toEqual(['pointer 350,210 left x1'])
    expect(res.text).toContain('recognized on screen was clicked')
  })
})
