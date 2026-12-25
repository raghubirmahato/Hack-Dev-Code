import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import type { AttachmentId, ImageAttachmentRef } from '@hackdevcode/dsh-attachment/types'
import { brandString } from '@hackdevcode/dsh-brand'
import LlmRuntime, { createUserMessage, LlmAdapter } from '@hackdevcode/dsh-llm'
import type { GenerateOptions, LlmModelInfo, LlmResolvedModelInfo, StreamChunk } from '@hackdevcode/dsh-llm'
import * as VisionBridge from '../src/index.ts'
import { DESCRIPTION_PROMPT, descriptionPrompt, imageHandle, PART_INTRO, PICTURE_LATE, VisionDescriber, type DescriberSettings } from '../src/describer.ts'

const image = (letter: string): ImageAttachmentRef => ({
  attachmentId: brandString<AttachmentId>(`sha256:${letter.repeat(64)}`),
  mediaType: 'image/png',
  bytes: 3,
  width: 800,
  height: 600,
})

const textReply = (text: string): StreamChunk[] => [
  { type: 'block-start', index: 0, blockType: 'text' },
  { type: 'text-delta', index: 0, text },
  { type: 'block-end', index: 0, block: { type: 'text', text } },
  { type: 'finish', reason: { kind: 'stop' } },
]

const failure: StreamChunk[] = [
  { type: 'finish', reason: { kind: 'error', failure: { code: 'SERVER', message: 'vision route down' } } },
]

const config = (overrides: Partial<DescriberSettings> = {}): DescriberSettings => ({
  autoSelect: true, maxTokens: 900, ocr: false, ...overrides,
})

/** A fake runtime: routes and their replies by `provider/model`. */
function fakeLlm(routes: Record<string, StreamChunk[]>, models: Record<string, LlmModelInfo[]> = {}) {
  const calls: GenerateOptions[] = []
  return {
    calls,
    llm: {
      listProviders: () => Object.keys(models).map(id => ({ id, name: id })),
      listModels: (provider: string) => Promise.resolve(models[provider] ?? []),
      async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
        calls.push(options)
        yield * routes[`${options.provider}/${options.model}`] ?? failure
      },
    } as never,
  }
}

/** Routes that answer after some milliseconds, perhaps with a first part at once. */
function slowLlm(routes: Record<string, readonly [ms: number, text: string, first?: string]>) {
  const calls: string[] = [], stopped: string[] = []
  return {
    calls, stopped,
    llm: {
      listProviders: () => Object.keys(routes).map(key => ({ id: key.split('/')[0], name: key })),
      listModels: (provider: string) => Promise.resolve([{ provider, id: 'vl', name: 'vl', inputModalities: ['image'] }]),
      async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
        const key = `${options.provider}/${options.model}`
        const [ms, text, first] = routes[key] ?? [0, '']
        calls.push(key)
        if (first !== undefined) yield { type: 'text-delta', index: 0, text: first }
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, ms)
          options.signal?.addEventListener('abort', () => {
            clearTimeout(timer)
            stopped.push(key)
            reject(new Error('stopped'))
          })
        })
        yield { type: 'text-delta', index: 0, text }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    } as never,
  }
}

afterEach(() => { vi.useRealTimers() })

const textOnly = { provider: 'deepseek', model: 'deepseek-chat' }

describe('VisionDescriber', () => {
  it('asks the configured vision route with the description prompt and the image', async () => {
    const { llm, calls } = fakeLlm({ 'vision/vl-1': textReply('  A settings dialog with an OK button.  ') })
    const describer = new VisionDescriber(llm, config({ provider: 'vision', model: 'vl-1', autoSelect: false }))
    expect(await describer.describe(image('a'), textOnly)).toBe('A settings dialog with an OK button.')
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ provider: 'vision', model: 'vl-1', purpose: 'image-description', maxTokens: 900 })
    expect(calls[0]?.messages[0]?.content).toEqual([{ type: 'text', text: descriptionPrompt(image('a')) }, { type: 'image', attachment: image('a') }])
    expect(descriptionPrompt(image('a'))).toBe(DESCRIPTION_PROMPT.replace('{width}x{height}', '800x600'))
  })

  it('keeps one description per image, so later requests repeat the same text', async () => {
    const { llm, calls } = fakeLlm({ 'vision/vl-1': textReply('A chart.') })
    const describer = new VisionDescriber(llm, config({ provider: 'vision', model: 'vl-1' }))
    const first = describer.describe(image('a'), textOnly)
    const second = describer.describe(image('a'), textOnly)
    expect(await first).toBe('A chart.')
    expect(await second).toBe('A chart.')
    expect(await describer.describe(image('a'), textOnly)).toBe('A chart.')
    expect(calls).toHaveLength(1)
  })

  it('finds vision models among the providers, the text-only call\'s own provider first', async () => {
    const { llm, calls } = fakeLlm({ 'deepseek/deepseek-vl': textReply('From the same provider.') }, {
      other: [{ provider: 'other', id: 'other-vl', name: 'other-vl', inputModalities: ['text', 'image'] }],
      deepseek: [
        { provider: 'deepseek', id: 'deepseek-chat', name: 'chat', inputModalities: ['text'] },
        { provider: 'deepseek', id: 'deepseek-vl', name: 'vl', inputModalities: ['text', 'image'] },
      ],
    })
    const describer = new VisionDescriber(llm, config())
    expect(await describer.describe(image('a'), textOnly)).toBe('From the same provider.')
    expect(calls.map(call => `${call.provider}/${call.model}`)).toEqual(['deepseek/deepseek-vl'])
  })

  it('moves on to the next route when one fails, and reports it', async () => {
    const warnings: string[] = []
    const { llm, calls } = fakeLlm({ 'backup/vl': textReply('Seen by the backup.') }, {
      backup: [{ provider: 'backup', id: 'vl', name: 'vl', inputModalities: ['image'] }],
    })
    const describer = new VisionDescriber(llm, config({ provider: 'broken', model: 'vl' }), (message) => { warnings.push(message) })
    expect(await describer.describe(image('a'), textOnly)).toBe('Seen by the backup.')
    expect(calls.map(call => `${call.provider}/${call.model}`)).toEqual(['broken/vl', 'backup/vl'])
    expect(warnings).toEqual(['vision bridge: broken/vl could not describe an image: vision route down'])
  })

  it('takes a quick answer first, and that of the first choice when it is done, also when that one is known to be slow', async () => {
    vi.useFakeTimers()
    const whole = 'An orange cat with green eyes and three whiskers on each side.'
    const { llm, calls } = slowLlm({ 'slow/vl': [60_000, whole], 'fast/vl': [2_000, 'A cat.'] })
    const describer = new VisionDescriber(llm, config())
    const first = describer.describe(image('a'), textOnly)
    await vi.advanceTimersByTimeAsync(6_500)
    expect(await first).toBe('A cat.')
    expect(calls).toEqual(['slow/vl', 'fast/vl'])
    await vi.advanceTimersByTimeAsync(55_000)
    expect(await describer.describe(image('a'), textOnly)).toBe(whole)
    // Now the fast one is asked first; the first choice still has the last word.
    const second = describer.describe(image('b'), textOnly)
    await vi.advanceTimersByTimeAsync(2_500)
    expect(await second).toBe('A cat.')
    expect(calls).toEqual(['slow/vl', 'fast/vl', 'fast/vl', 'slow/vl'])
    await vi.advanceTimersByTimeAsync(61_000)
    expect(await describer.describe(image('b'), textOnly)).toBe(whole)
  })

  it('asks nobody else while a route is writing', async () => {
    vi.useFakeTimers()
    const { llm, calls } = slowLlm({ 'one/vl': [9_000, 'and a hat.', 'A cat '], 'two/vl': [100, 'Other.'] })
    const seen = new VisionDescriber(llm, config()).describe(image('a'), textOnly)
    await vi.advanceTimersByTimeAsync(9_500)
    expect(await seen).toBe('A cat and a hat.')
    expect(calls).toEqual(['one/vl'])
  })

  it('waits less for an answer once every route has been slow', async () => {
    vi.useFakeTimers()
    const { llm } = slowLlm({ 'slow/vl': [90_000, 'Late.'] })
    const describer = new VisionDescriber(llm, config())
    const seen = describer.describe(image('a'), textOnly)
    await vi.advanceTimersByTimeAsync(20_500)
    await seen
    const answer = describer.ask({ images: [image('b')], prompt: 'What is it?', caller: textOnly })
    await vi.advanceTimersByTimeAsync(20_500)
    expect(await answer).toBeUndefined()
    describer.close()
  })

  it('stops waiting after a while, and puts the whole description in place when it arrives', async () => {
    vi.useFakeTimers()
    const kept: string[] = []
    const store = {
      read: () => Promise.resolve(undefined),
      write: (_key: string, text: string) => { kept.push(text); return Promise.resolve() },
    }
    const { llm } = slowLlm({ 'slow/vl': [90_000, 'An orange cat with the word MEOW.'] })
    const describer = new VisionDescriber(llm, config(), () => {}, undefined, store)
    const seen = describer.describe(image('a'), textOnly)
    await vi.advanceTimersByTimeAsync(20_500)
    expect(await seen).toBe(PICTURE_LATE)
    // Such a note is no description: it must not be kept for later runs.
    expect(kept).toEqual([])
    await vi.advanceTimersByTimeAsync(75_000)
    expect(kept).toEqual(['An orange cat with the word MEOW.'])
    expect(await describer.describe(image('a'), textOnly)).toBe('An orange cat with the word MEOW.')
  })

  it('asks again after a slow route failed in the background, or never finished', async () => {
    vi.useFakeTimers()
    const slow = slowLlm({ 'slow/vl': [90_000, ''] })
    const describer = new VisionDescriber(slow.llm, config())
    const first = describer.describe(image('a'), textOnly)
    await vi.advanceTimersByTimeAsync(20_500)
    expect(await first).toBe(PICTURE_LATE)
    await vi.advanceTimersByTimeAsync(75_000)
    const second = describer.describe(image('a'), textOnly)
    await vi.advanceTimersByTimeAsync(20_500)
    await second
    expect(slow.calls).toHaveLength(2)

    const stuck = slowLlm({ 'stuck/vl': [900_000, 'Never.'] }), other = new VisionDescriber(stuck.llm, config())
    const seen = other.describe(image('b'), textOnly)
    await vi.advanceTimersByTimeAsync(20_500)
    expect(await seen).toBe(PICTURE_LATE)
    // While it still works on it, nobody asks a second time.
    expect(await other.describe(image('b'), textOnly)).toBe(PICTURE_LATE)
    expect(stuck.calls).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(185_000)
    const again = other.describe(image('b'), textOnly)
    await vi.advanceTimersByTimeAsync(20_500)
    await again
    expect(stuck.calls).toHaveLength(2)
    other.close()
    describer.close()
  })

  it('uses what a slow route has written when the wait ends', async () => {
    vi.useFakeTimers()
    const start = 'A digital illustration of an orange cat, centred on a beige background, facing the viewer. '
    const { llm } = slowLlm({ 'slow/vl': [90_000, 'The rest.', start] })
    const describer = new VisionDescriber(llm, config())
    const seen = describer.describe(image('a'), textOnly)
    await vi.advanceTimersByTimeAsync(20_500)
    expect(await seen).toBe(`${PART_INTRO}\n${start.trim()} [\u2026]`)
    describer.close()
  })

  it('leaves the image to its placeholder when no route works, and tries again next time', async () => {
    const routes: Record<string, StreamChunk[]> = {}
    const { llm, calls } = fakeLlm(routes, { vision: [{ provider: 'vision', id: 'vl', name: 'vl', inputModalities: ['image'] }] })
    const describer = new VisionDescriber(llm, config())
    expect(await describer.describe(image('a'), textOnly)).toBeUndefined()
    routes['vision/vl'] = textReply('Now it works.')
    expect(await describer.describe(image('a'), textOnly)).toBe('Now it works.')
    expect(calls).toHaveLength(2)
  })

  it('does not wait on its own description when a vision call comes back as text-only', async () => {
    const holder: { describer?: VisionDescriber } = {}
    let nested: string | undefined = 'unset'
    const llm: ConstructorParameters<typeof VisionDescriber>[0] = {
      listProviders: () => [],
      listModels: () => Promise.resolve([]),
      async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
        // The runtime would ask the describer again for this image if the route turned out text-only.
        nested = await holder.describer?.describe(image('a'), options)
        yield * textReply('Described.')
      },
    }
    const describer = new VisionDescriber(llm, config({ provider: 'vision', model: 'vl', autoSelect: false }))
    holder.describer = describer
    expect(await describer.describe(image('a'), textOnly)).toBe('Described.')
    expect(nested).toBeUndefined()
  })

  it('never routes a description back to the text-only model itself', async () => {
    const { llm, calls } = fakeLlm({}, {
      deepseek: [{ provider: 'deepseek', id: 'deepseek-chat', name: 'chat', inputModalities: ['text', 'image'] }],
    })
    const describer = new VisionDescriber(llm, config())
    expect(await describer.describe(image('a'), textOnly)).toBeUndefined()
    expect(calls).toHaveLength(0)
  })
})

/** An adapter serving one text-only route and one vision route, recording what each receives. */
class TwoModelAdapter extends LlmAdapter {
  readonly received: GenerateOptions[] = []

  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve([
      { provider, id: 'text-model', name: 'text', inputModalities: ['text'] },
      { provider, id: 'vision-model', name: 'vision', inputModalities: ['text', 'image'] },
    ])
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, inputModalities: model === 'vision-model' ? ['text', 'image'] : ['text'] })
  }

  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.received.push(options)
    yield * textReply(options.model === 'vision-model' ? 'A terminal showing "npm test" with 3 failing tests.' : 'ok')
  }
}

describe('vision bridge plugin', () => {
  it('gives a text-only model the description of an image through the runtime, and unloads cleanly', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    const adapter = new TwoModelAdapter()
    ctx.llm.registerAdapter(['route'], adapter)
    // Descriptions stay in memory, so no test writes into the Hack Dev Code home.
    const fiber = ctx.plugin(VisionBridge, { autoSelect: true, maxTokens: 900, ocr: false, descriptionDir: 'off' })
    await fiber.await()
    const ask = async () => {
      for await (const _ of ctx.llm.stream({
        provider: 'route',
        model: 'text-model',
        messages: [createUserMessage({ content: [{ type: 'text', text: 'What failed?' }, { type: 'image', attachment: image('c') }], source: { kind: 'test' } })],
      })) { /* drain */ }
      return adapter.received.at(-1)?.messages[0]?.content
    }

    expect(await ask()).toEqual([
      { type: 'text', text: 'What failed?' },
      {
        type: 'text',
        text: '[image sha256:cccccccccccccccc, 800x600, described for this text-only model]\n'
          + 'A terminal showing "npm test" with 3 failing tests.\n[end of image description]',
      },
    ])
    expect(adapter.received.filter(options => options.model === 'vision-model')).toHaveLength(1)

    await fiber.dispose()
    expect((await ask())?.[1]).toEqual({ type: 'text', text: '[image omitted because this model accepts text only; attachment sha256:cccccccccccccccc]' })
  })
})

describe('VisionDescriber questions and handles', () => {
  it('finds an image it described by its handle or full id, and nothing else', async () => {
    const { llm } = fakeLlm({ 'vision/vl-1': textReply('A photo.') })
    const describer = new VisionDescriber(llm, config({ provider: 'vision', model: 'vl-1' }))
    await describer.describe(image('a'), textOnly)
    expect(imageHandle(image('a'))).toBe('sha256:aaaaaaaaaaaaaaaa')
    expect(describer.lookup('SHA256:AAAAAAAAAAAAAAAA')).toEqual(image('a'))
    expect(describer.lookup(String(image('a').attachmentId))).toEqual(image('a'))
    expect(describer.lookup('sha256:aaaaaaaa')).toBeUndefined()
    expect(describer.lookup('sha256:aaaaaaaaaaaaaaab')).toBeUndefined()
    expect(describer.lookup('sha256:bbbbbbbbbbbbbbbb')).toBeUndefined()
    expect(describer.lookup('a.png')).toBeUndefined()
  })

  it('asks the preferred route first with every image labelled, then falls back', async () => {
    const { llm, calls } = fakeLlm({ 'vision/vl-1': textReply('Frames show a ball rolling right.') })
    const describer = new VisionDescriber(llm, config({ provider: 'vision', model: 'vl-1', autoSelect: false }))
    const answer = await describer.ask({
      images: [image('a'), image('b')], prompt: 'What moves?', maxTokens: 321, caller: textOnly,
      preferred: { provider: 'caller', model: 'own-vl' },
    })
    expect(answer).toEqual({ text: 'Frames show a ball rolling right.', route: { provider: 'vision', model: 'vl-1' } })
    expect(calls.map(call => `${call.provider}/${call.model}`)).toEqual(['caller/own-vl', 'vision/vl-1'])
    expect(calls[1]?.maxTokens).toBe(321)
    expect(calls[1]?.messages[0]?.content).toEqual([
      { type: 'text', text: 'What moves?' },
      { type: 'text', text: 'Image 1:' }, { type: 'image', attachment: image('a') },
      { type: 'text', text: 'Image 2:' }, { type: 'image', attachment: image('b') },
    ])
    // Asked images can be named by handle afterwards.
    expect(describer.lookup('sha256:bbbbbbbbbbbbbbbb')).toEqual(image('b'))
    const down = new VisionDescriber(llm, config({ provider: 'down', model: 'vl-0', autoSelect: false }))
    expect(await down.ask({ images: [image('c')], prompt: 'x', caller: textOnly })).toBeUndefined()
  })

  it('adds the measured colours to a description, and leaves them out when measuring fails', async () => {
    const { llm } = fakeLlm({ 'vision/vl-1': textReply('A red square.') })
    const warnings: string[] = []
    const measure = (path: string): Promise<string | undefined> => path === 'broken'
      ? Promise.reject(new Error('cannot decode'))
      : Promise.resolve('Measured main colours: #ff0000 100%.')
    const reader = (path: string) => ({ imagePath: () => path, readText: () => Promise.resolve(''), measure })
    const measured = new VisionDescriber(llm, config({ provider: 'vision', model: 'vl-1' }), undefined, reader('a.png'))
    expect(await measured.describe(image('a'), textOnly)).toBe('A red square.\nMeasured main colours: #ff0000 100%.')
    const broken = new VisionDescriber(llm, config({ provider: 'vision', model: 'vl-1' }), message => warnings.push(message), reader('broken'))
    expect(await broken.describe(image('a'), textOnly)).toBe('A red square.')
    expect(warnings).toEqual(['vision bridge: the colours of an image could not be measured: cannot decode'])
  })
})
