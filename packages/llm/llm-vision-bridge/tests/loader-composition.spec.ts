import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import Loader from '@hackdevcode/cordis-plugin-loader'
import Include from '@hackdevcode/cordis-plugin-include'
import type { AttachmentId, ImageAttachmentRef } from '@hackdevcode/dsh-attachment/types'
import { brandString } from '@hackdevcode/dsh-brand'
import LlmRuntime, { createUserMessage, LlmAdapter } from '@hackdevcode/dsh-llm'
import type { GenerateOptions, LlmModelInfo, LlmResolvedModelInfo, StreamChunk } from '@hackdevcode/dsh-llm'
import * as VisionBridge from '../src/index.ts'

let root: string | undefined
let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

const reply = (text: string): StreamChunk[] => [
  { type: 'block-start', index: 0, blockType: 'text' },
  { type: 'text-delta', index: 0, text },
  { type: 'block-end', index: 0, block: { type: 'text', text } },
  { type: 'finish', reason: { kind: 'stop' } },
]

/** One provider with a text-only route and a vision route, recording what each receives. */
class MixedRoutesAdapter extends LlmAdapter {
  readonly received: GenerateOptions[] = []

  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve([
      { provider, id: 'chat', name: 'chat', inputModalities: ['text'] },
      { provider, id: 'vl', name: 'vl', inputModalities: ['text', 'image'] },
    ])
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, inputModalities: model === 'vl' ? ['text', 'image'] : ['text'] })
  }

  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.received.push(options)
    yield * reply(options.model === 'vl' ? 'A login form with an empty password field.' : 'ok')
  }
}

async function loadYaml(lines: readonly string[]): Promise<Context> {
  root = await mkdtemp(join(tmpdir(), 'dsh-llm-vision-bridge-loader-'))
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, [...lines, ''].join('\n'))

  context = new Context()
  context.baseUrl = pathToFileURL(root).href + '/'
  await context.plugin(Loader)
  context.loader.builtins.include = Include
  const modules = new Map<string, unknown>([
    ['@hackdevcode/dsh-llm', LlmRuntime],
    ['@hackdevcode/dsh-llm-vision-bridge', VisionBridge],
  ])
  context.loader.internal = {
    version: 'v2',
    async import(specifier: string) {
      if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
      return modules.get(specifier)
    },
  } as unknown as NonNullable<typeof context.loader.internal>
  await context.loader.create({
    name: 'cordis:include',
    config: { path: pathToFileURL(configPath).href },
  })
  await context.loader.await()
  return context
}

describe('real Loader composition', () => {
  it('mounts the bridge from config and describes an image for a text-only route', { timeout: 60_000 }, async () => {
    const loaded = await loadYaml([
      "- name: '@hackdevcode/dsh-llm'",
      "- name: '@hackdevcode/dsh-llm-vision-bridge'",
      '  config:',
      '    ocr: false',
      '    descriptionDir: off',
    ])

    const unloaded = [...loaded.loader.entries()]
      .filter(entry => entry.fiber === undefined && !entry.disabled)
      .map(entry => entry.options.name)
    expect(unloaded).toEqual([])

    const adapter = new MixedRoutesAdapter()
    loaded.llm.registerAdapter(['mixed'], adapter)
    const image: ImageAttachmentRef = {
      attachmentId: brandString<AttachmentId>(`sha256:${'e'.repeat(64)}`),
      mediaType: 'image/png',
      bytes: 3,
      width: 640,
      height: 480,
    }
    for await (const _ of loaded.llm.stream({
      provider: 'mixed',
      model: 'chat',
      messages: [createUserMessage({ content: [{ type: 'text', text: 'What is on screen?' }, { type: 'image', attachment: image }], source: { kind: 'test' } })],
    })) { /* drain */ }

    expect(adapter.received.map(options => options.model)).toEqual(['vl', 'chat'])
    expect(adapter.received.at(-1)?.messages[0]?.content[1]).toEqual({
      type: 'text',
      text: '[image sha256:eeeeeeee, 640x480, described for this text-only model]\n'
        + 'A login form with an empty password field.\n[end of image description]',
    })
  })
})
