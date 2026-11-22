import { describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import type { AttachmentId, ImageAttachmentRef } from '@hackdevcode/dsh-attachment/types'
import { brandString } from '@hackdevcode/dsh-brand'
import LlmRuntime, { createUserMessage, LlmAdapter } from '@hackdevcode/dsh-llm'
import type { GenerateOptions, LlmModelInfo, LlmResolvedModelInfo, StreamChunk } from '@hackdevcode/dsh-llm'
import * as VisionBridge from '../src/index.ts'
import { DESCRIPTION_PROMPT, VisionDescriber, type DescriberSettings } from '../src/describer.ts'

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
    } as unknown as ConstructorParameters<typeof VisionDescriber>[0],
  }
}

const textOnly = { provider: 'deepseek', model: 'deepseek-chat' }

describe('VisionDescriber', () => {
  it('asks the configured vision route with the description prompt and the image', async () => {
    const { llm, calls } = fakeLlm({ 'vision/vl-1': textReply('  A settings dialog with an OK button.  ') })
    const describer = new VisionDescriber(llm, config({ provider: 'vision', model: 'vl-1', autoSelect: false }))
    expect(await describer.describe(image('a'), textOnly)).toBe('A settings dialog with an OK button.')
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ provider: 'vision', model: 'vl-1', purpose: 'image-description', maxTokens: 900 })
    expect(calls[0]?.messages[0]?.content).toEqual([{ type: 'text', text: DESCRIPTION_PROMPT }, { type: 'image', attachment: image('a') }])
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
    const llm = {
      listProviders: () => [],
      listModels: () => Promise.resolve([]),
      async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
        // The runtime would ask the describer again for this image if the route turned out text-only.
        nested = await holder.describer?.describe(image('a'), options)
        yield * textReply('Described.')
      },
    } as unknown as ConstructorParameters<typeof VisionDescriber>[0]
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
        text: '[image sha256:cccccccc, 800x600, described for this text-only model]\n'
          + 'A terminal showing "npm test" with 3 failing tests.\n[end of image description]',
      },
    ])
    expect(adapter.received.filter(options => options.model === 'vision-model')).toHaveLength(1)

    await fiber.dispose()
    expect((await ask())?.[1]).toEqual({ type: 'text', text: '[image omitted because this model accepts text only; attachment sha256:cccccccc]' })
  })
})
