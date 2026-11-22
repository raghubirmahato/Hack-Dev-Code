import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AttachmentId, ImageAttachmentRef } from '@hackdevcode/dsh-attachment/types'
import { brandString } from '@hackdevcode/dsh-brand'
import type { GenerateOptions, StreamChunk } from '@hackdevcode/dsh-llm'
import type { Config } from '../src/index.ts'
import { DESCRIPTION_PROMPT, VisionDescriber, type LocalReader } from '../src/describer.ts'
import { FileDescriptionStore } from '../src/store.ts'

const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function scratch(): string {
  const directory = mkdtempSync(join(tmpdir(), 'vision-descriptions-'))
  directories.push(directory)
  return directory
}

const image: ImageAttachmentRef = {
  attachmentId: brandString<AttachmentId>(`sha256:${'e'.repeat(64)}`), mediaType: 'image/png', bytes: 3, width: 64, height: 64,
}
const textOnly = { provider: 'deepseek', model: 'deepseek-chat' }
const config: Config = { provider: 'vision', model: 'vl', autoSelect: false, maxTokens: 900, ocr: true }

/** A vision route that answers once per call, counting the calls. */
function visionLlm(reply: string | undefined) {
  const calls: GenerateOptions[] = []
  const llm = {
    listProviders: () => [],
    listModels: () => Promise.resolve([]),
    async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
      calls.push(options)
      if (reply === undefined) {
        yield { type: 'finish', reason: { kind: 'error', failure: { code: 'SERVER', message: 'down' } } }
        return
      }
      yield { type: 'text-delta', index: 0, text: reply }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  } as unknown as ConstructorParameters<typeof VisionDescriber>[0]
  return { llm, calls }
}

const ocr: LocalReader = { imagePath: () => 'C:\\a.png', readText: () => Promise.resolve('Saved') }

describe('FileDescriptionStore', () => {
  it('keeps a description per image and prompt, and treats damaged or foreign files as absent', async () => {
    const directory = scratch()
    const store = new FileDescriptionStore(directory, DESCRIPTION_PROMPT)
    expect(await store.read('sha256:a')).toBeUndefined()
    await store.write('sha256:a', 'A login form.')
    expect(await store.read('sha256:a')).toBe('A login form.')
    expect(await store.read('sha256:b')).toBeUndefined()
    // A changed prompt starts a fresh set.
    expect(await new FileDescriptionStore(directory, `${DESCRIPTION_PROMPT}\nMore.`).read('sha256:a')).toBeUndefined()
    const [file] = readdirSync(directory)
    writeFileSync(join(directory, file as string), '{not json')
    expect(await store.read('sha256:a')).toBeUndefined()
    // No temporary file is left behind.
    expect(readdirSync(directory).every(name => name.endsWith('.json'))).toBe(true)
  })
})

describe('descriptions across restarts', () => {
  it('sends the kept description after a restart without asking the vision model again', async () => {
    const directory = scratch()
    const first = visionLlm('A settings dialog with an OK button.')
    const before = new VisionDescriber(first.llm, config, undefined, undefined, new FileDescriptionStore(directory, DESCRIPTION_PROMPT))
    expect(await before.describe(image, textOnly)).toBe('A settings dialog with an OK button.')
    expect(first.calls).toHaveLength(1)

    // A new describer stands in for the restarted host; its vision route would now answer differently.
    const second = visionLlm('Different words.')
    const after = new VisionDescriber(second.llm, config, undefined, undefined, new FileDescriptionStore(directory, DESCRIPTION_PROMPT))
    expect(await after.describe(image, textOnly)).toBe('A settings dialog with an OK button.')
    expect(second.calls).toHaveLength(0)
  })

  it('does not keep text read with OCR, so a later vision route can describe the image', async () => {
    const directory = scratch()
    const down = visionLlm(undefined)
    const offline = new VisionDescriber(down.llm, config, undefined, ocr, new FileDescriptionStore(directory, DESCRIPTION_PROMPT))
    expect(await offline.describe(image, textOnly)).toContain('Saved')
    expect(readdirSync(directory)).toEqual([])

    const up = visionLlm('A save confirmation.')
    const online = new VisionDescriber(up.llm, config, undefined, ocr, new FileDescriptionStore(directory, DESCRIPTION_PROMPT))
    expect(await online.describe(image, textOnly)).toBe('A save confirmation.')
  })

  it('still describes the image when the store cannot be read or written, and says so', async () => {
    const warnings: string[] = []
    const broken = { read: () => Promise.reject(new Error('disk gone')), write: () => Promise.reject(new Error('disk full')) }
    const { llm } = visionLlm('A chart.')
    const describer = new VisionDescriber(llm, config, (message) => { warnings.push(message) }, undefined, broken)
    expect(await describer.describe(image, textOnly)).toBe('A chart.')
    expect(warnings).toEqual([
      'vision bridge: a kept image description could not be read: disk gone',
      'vision bridge: an image description could not be kept: disk full',
    ])
  })
})
