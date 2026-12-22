import sharp from 'sharp'
import { brandString } from '@hackdevcode/dsh-brand'
import type { AttachmentId, ImageAttachmentRef } from '@hackdevcode/dsh-attachment'
import type { GenerateOptions, ReasoningEffortId, StreamChunk } from '@hackdevcode/dsh-llm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { changedRegion } from '../src/analysis.ts'
import { VisionDescriber, type LocalReader } from '../src/describer.ts'
import { changedTexts, compactPage, looksLikeCode, MEANING_LATE, textLines, TEXTS_INTRO } from '../src/screen.ts'

const page = (...lines: string[]): string => ['800x600 px; each line with its centre:', ...lines.map((line, i) => `[top-left @(40,${String(20 + i * 20)})] ${line}`)].join('\n')
const DIALOG = page('File Edit View (words: File@(10,20) Edit@(40,20) View@(70,20))', 'Save changes? (words: Save@(20,40) changes?@(60,40))', 'Save', 'Cancel')
const image = (name: string): ImageAttachmentRef => ({
  attachmentId: brandString<AttachmentId>(`sha256:${name.repeat(64).slice(0, 64)}`), mediaType: 'image/png', bytes: 9, width: 800, height: 600,
})
const caller = { provider: 'p', model: 'text' }

function describer(answer: (options: GenerateOptions) => AsyncIterable<StreamChunk>, local: Partial<LocalReader> = {}) {
  const requests: GenerateOptions[] = []
  const llm = {
    stream: (options: GenerateOptions) => {
      requests.push(options)
      return answer(options)
    },
    listProviders: () => [],
    listModels: () => Promise.resolve([]),
    resolveModelInfo: (provider: string, id: string) => Promise.resolve({
      provider, id, name: id, reasoning: { efforts: [{ id: brandString<ReasoningEffortId>('low'), name: 'Low' }] },
    }),
  }
  const reader: LocalReader = { imagePath: one => String(one.attachmentId), readText: () => Promise.resolve(DIALOG), ...local }
  return { requests, see: new VisionDescriber(llm, { provider: 'v', model: 'eye', autoSelect: false, maxTokens: 100, ocr: true }, () => {}, reader) }
}

async function* says(text: string): AsyncIterable<StreamChunk> {
  yield { type: 'text-delta', index: 0, text }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

afterEach(() => { vi.useRealTimers() })

describe('seeing a screen in two parts', () => {
  it('adds the meaning from a model to the exact texts read here', async () => {
    const { see, requests } = describer(() => says('A save dialog; "Save" is the default button.'))
    const seen = await see.view(image('a'), caller)
    expect(seen?.text).toContain(`A save dialog; "Save" is the default button.\n\n${TEXTS_INTRO}`)
    expect(seen?.text).toContain('[top-left @(40,60)] Save')
    const prompt = JSON.stringify(requests[0]?.messages)
    expect(prompt).toContain('Cancel')
    // The least thinking, with room for it: a model that thinks out of the answer's budget says nothing.
    expect(requests[0]).toMatchObject({ reasoningEffort: 'low', maxTokens: 4_600 })
  })

  it('needs no model for a screen that hardly changed, and says what did', async () => {
    let text = DIALOG
    const change = { x: 8, y: 16, width: 40, height: 16, share: 0.01 }
    const { see, requests } = describer(() => says('A save dialog.'), { readText: () => Promise.resolve(text), changed: () => Promise.resolve(change) })
    await see.view(image('a'), caller)
    text = DIALOG.replace('Cancel', 'Saved')
    const seen = await see.view(image('b'), caller)
    expect(requests).toHaveLength(1)
    expect(seen?.text).toContain('only the area 8,16 40x16 changed (new text: "Saved"; gone: "Cancel")')
    change.share = 0.5
    await see.view(image('c'), caller)
    expect(requests).toHaveLength(2)
  })

  it('gives the texts alone when the model takes too long, and leaves photos to a full description', async () => {
    vi.useFakeTimers()
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const stop = new AbortController()
      setTimeout(() => { stop.abort(new Error('late')) }, ms)
      return stop.signal
    })
    const { see } = describer(async function* (options) {
      await new Promise((_resolve, reject) => { options.signal?.addEventListener('abort', () => { reject(new Error('late')) }) })
      yield { type: 'finish', reason: { kind: 'stop' } }
    })
    const seen = see.view(image('a'), caller)
    await vi.advanceTimersByTimeAsync(16_000)
    expect((await seen)?.text.startsWith(MEANING_LATE)).toBe(true)
    vi.restoreAllMocks()
    expect(await describer(() => says('x'), { readText: () => Promise.resolve(page('Stop')) }).see.view(image('a'), caller)).toBeUndefined()
  })
})

describe('recognized pages', () => {
  it('keeps word positions only where a line has several targets', () => {
    expect(compactPage(DIALOG)).toContain('File@(10,20)')
    expect(compactPage(DIALOG)).not.toContain('Save@(20,40)')
    expect(compactPage(DIALOG, true)).not.toContain('@(10,20) Edit')
    expect(textLines(DIALOG)).toHaveLength(4)
    expect(changedTexts(DIALOG, DIALOG)).toBe('')
  })

  it('tells code from prose', () => {
    expect(looksLikeCode(page('export class Pump extends Base {', 'const rate = read(port)', 'if (rate > 4) return rate', '}'))).toBe(true)
    expect(looksLikeCode(page('The pump needs a coupling before it starts.', 'Ask the keeper (at the mill) for the key.', 'It opens at nine.'))).toBe(false)
  })
})

it('finds the box around what changed on a screen', async () => {
  const screen = (boxes: { left: number; top: number }[], width = 320): Promise<Buffer> => sharp({ create: { width, height: 200, channels: 3, background: '#ffffff' } })
    .composite(boxes.map(({ left, top }) => ({ input: { create: { width: 24, height: 16, channels: 3 as const, background: '#d02020' } }, left, top }))).png().toBuffer()
  const before = await screen([])
  expect(await changedRegion(before, await screen([]))).toMatchObject({ share: 0 })
  expect(await changedRegion(before, await screen([{ left: 80, top: 40 }]))).toMatchObject({ x: 80, y: 40, width: 24, height: 16 })
  expect(await changedRegion(before, await screen([], 400))).toBeUndefined()
})
