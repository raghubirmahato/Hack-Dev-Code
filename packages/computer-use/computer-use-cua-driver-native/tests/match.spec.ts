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
  oneLine,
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
  it('takes the Close of a dialog for the one in its title bar', () => {
    const pick = (name: string, ...lines: string[]): string => {
      const selection = selectControlMatch(rankControlMatches(parseControlLines(lines), name))
      return selection.status === 'matched' ? selection.match.candidate.rawLine : selection.status
    }
    // A folder in an icon view and the button of the same name in the path bar are not the same thing.
    expect(pick('app', '[50] Icon "app" @(390,417)', '[100] Button "app" @(1512,857)')).toBe('tied')
    expect(pick('Close', '[1] Button "Close" @(1251,385)', '[10] Button "Close" @(1196,520)')).toContain('[10]')
    // Two panels side by side both have one: which is meant is for the caller to say.
    expect(pick('Close', '[7] Button "Close" @(300,385)', '[10] Button "Close" @(1196,390)')).toBe('tied')
  })

  it('prefers what is on screen and can be pressed when several controls share a name', () => {
    const pick = (lines: string[], name: string): number | undefined => {
      const chosen = selectControlMatch(rankControlMatches(parseControlLines(lines), name))
      return chosen.status === 'matched' ? chosen.match.candidate.index : undefined
    }
    expect(pick(['=[13] MenuItem "Save As..."', '=[259] Button "Save As..." @(722,292)'], 'Save As...')).toBe(259)
    expect(pick(['~[3] ListItem "alpha.txt. File" @(350,192)', '~[5] Text "alpha.txt selected" @(776,619)'], 'alpha.txt')).toBe(3)
    // Neither gives a position, or both do: the person decides.
    expect(pick(['=[1] Button "OK"', '=[2] Button "OK"'], 'OK')).toBeUndefined()
    expect(pick(['=[1] Button "OK" @(1,1)', '=[2] Button "OK" @(9,9)'], 'OK')).toBeUndefined()
  })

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

  it('never takes a name with another number for the one asked for', () => {
    const parts = parseControlLines(['[1] ListItem "Part 490" @(10,10)', '[2] ListItem "Part 4000" @(10,20)', '[3] ListItem "Part 14" @(10,30)'])
    expect(rankControlMatches(parts, 'Part 400')).toEqual([])
    expect(rankControlMatches(parts, 'Prat 490').map(({ candidate, kind }) => [candidate.index, kind])).toEqual([[1, 'fuzzy']])
    expect(rankControlMatches(parts, 'part 1')).toEqual([])
    expect(rankControlMatches(parseControlLines(['[4] DataItem "A3" = "Part 400" @(10,40)']), 'Part 40')).toEqual([])
    expect(rankControlMatches(parts, 'Part').map(({ candidate }) => candidate.index)).toEqual([1, 2, 3])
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

  it('scrolls a control into view before clicking it, and says so when the list does not move', async () => {
    for (const moves of [true, false]) {
      const { backend, actions } = desktop({ find: '=[7] ListItem "System" @(100,1081)\n' })
      let y = 1081
      // The row gets a new number as the list creates rows.
      const row = (): string => `[${y === 1081 ? '7' : '9'}] ListItem "System" @(100,${String(y)})`
      const scrolling: DisplayBackend = {
        ...backend,
        elementPoint: async () => ({ x: 100, y: 1081 }),
        readText: async () => `[2] ListItem "Wi-Fi" @(100,80)\n${row()}\n`,
        windowAt: async () => 0,
        scroll: async (_x, at, clicks) => { actions.push(`scroll ${String(at)} ${String(clicks)}`); if (moves) y += clicks * 80 },
      }
      const res = await call(scrolling, { action: 'click', name: 'System' })
      if (moves) {
        expect(res.text).toContain('after scrolling it into view')
        expect(actions).toEqual(['scroll 300 -9', 'pointer 100,361 left x1'])
      } else {
        expect(res.isError).toBe(true)
        expect(res.text).toContain('scroll to it with desktop_scroll')
        expect(actions.some(action => action.startsWith('pointer'))).toBe(false)
      }
      await ctx.fiber.dispose()
      ctx = new Context()
      await ctx.plugin(MemorySessionDataService)
      await ctx.plugin(SessionProjectionRegistry)
      await ctx.plugin(SystemPrompt)
      await ctx.plugin(ToolRuntime)
      await ctx.plugin(NativeToolRegistry)
    }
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

  it('takes the cell that says exactly the name, not the row that also holds it', async () => {
    const { backend, actions } = desktop({
      find: '~[17] Custom "Row 1" = "Old printer;Sale;2500" @(762,290)\n~[19] Custom "Item Row 1" = "Old printer" @(408,290)\n', read: '',
    })
    const res = await call(backend, { action: 'click', name: 'Old printer', timeout_ms: 0 })
    expect(res.isError).toBe(false)
    expect(actions).toHaveLength(1)
    expect(res.text).toContain('[19]')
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

describe('line breaks as a read shows them', () => {
  it('compares as a blank, with a number and at the end as well', () => {
    expect(oneLine('first version \u21B5 test only \u21B5')).toBe('first version test only')
    expect(oneLine('a \u21B5 \u21B5 b \u21B5x12 c\r\n\n d')).toBe('a b c d')
    expect(oneLine('x3 \u21B5 x3')).toBe('x3 x3')
  })

  it('leaves the label of an Enter key alone', () => {
    const keys = parseControlLines(['[1] Button "\u21B5" @(5,5)', '[2] Button "a" @(9,9)'])
    expect(rankControlMatches(keys, '\u21B5').map(match => match.candidate.index)).toEqual([1])
    expect(rankControlMatches(keys, 'a').map(match => match.candidate.index)).toEqual([2])
  })

  it('finds a control by a value that goes over two lines', () => {
    const [box] = parseControlLines(['[1] Edit = "first version \u21B5 test only" @(5,5)'])
    expect(rankControlMatches(box === undefined ? [] : [box], 'version test')).toHaveLength(1)
  })
})
