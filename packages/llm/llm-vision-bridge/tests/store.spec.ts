import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AttachmentId, ImageAttachmentRef } from '@hackdevcode/dsh-attachment/types'
import { brandString } from '@hackdevcode/dsh-brand'
import type { GenerateOptions, StreamChunk } from '@hackdevcode/dsh-llm'
import { DESCRIPTION_PROMPT, VisionDescriber, type DescriberSettings, type LocalReader } from '../src/describer.ts'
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
const other: ImageAttachmentRef = {
  attachmentId: brandString<AttachmentId>(`sha256:${'f'.repeat(64)}`), mediaType: 'image/jpeg', bytes: 5, width: 32, height: 16,
}
const textOnly = { provider: 'deepseek', model: 'deepseek-chat' }
const config: DescriberSettings = { provider: 'vision', model: 'vl', autoSelect: false, maxTokens: 900, ocr: true }

/** A vision route that answers once per call, counting the calls. */
function visionLlm(reply: string | undefined) {
  const calls: GenerateOptions[] = []
  const llm: ConstructorParameters<typeof VisionDescriber>[0] = {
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
  }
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

  it('keeps the shown images without their names, and reads a damaged or foreign list as empty or filtered', async () => {
    const directory = scratch()
    const store = new FileDescriptionStore(directory, DESCRIPTION_PROMPT)
    expect(await store.readSeen()).toEqual([])
    await store.writeSeen([{ ...image, name: 'someone-secret.png' }, other])
    expect(await store.readSeen()).toEqual([image, other])
    expect(readFileSync(join(directory, 'seen-images.json'), 'utf8')).not.toContain('secret')
    writeFileSync(join(directory, 'seen-images.json'), '{not json')
    expect(await store.readSeen()).toEqual([])
    writeFileSync(join(directory, 'seen-images.json'), JSON.stringify([
      image, { ...image, attachmentId: 'sha256:short' }, { ...image, mediaType: 'image/tiff' }, { ...image, width: -1 }, null, other,
    ]))
    expect(await store.readSeen()).toEqual([image, other])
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
    await offline.flushSeen()
    // Only the list of shown images is written, not the OCR text.
    expect(readdirSync(directory)).toEqual(['seen-images.json'])

    const up = visionLlm('A save confirmation.')
    const online = new VisionDescriber(up.llm, config, undefined, ocr, new FileDescriptionStore(directory, DESCRIPTION_PROMPT))
    expect(await online.describe(image, textOnly)).toBe('A save confirmation.')
  })

  it('finds an image shown before a restart by its handle, behind the images shown since', async () => {
    const directory = scratch()
    const { llm } = visionLlm('A chart.')
    const before = new VisionDescriber(llm, config, undefined, undefined, new FileDescriptionStore(directory, DESCRIPTION_PROMPT))
    await before.describe(image, textOnly)
    await before.describe(other, textOnly)
    await before.flushSeen()

    const after = new VisionDescriber(llm, config, undefined, undefined, new FileDescriptionStore(directory, DESCRIPTION_PROMPT))
    // The kept list is read on the first lookup that may need it.
    expect(after.lookup('sha256:eeeeeeeeeeeeeeee')).toBeUndefined()
    after.remember(image)
    expect(await after.find('sha256:eeeeeeeeeeeeeeee')).toEqual(image)
    expect(await after.find('sha256:ffffffffffffffff')).toEqual(other)
    await after.flushSeen()
    // The image shown again since the restart is now the newest, and the restart's list was not dropped.
    expect(await new FileDescriptionStore(directory, DESCRIPTION_PROMPT).readSeen()).toEqual([other, image])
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

  it('still finds images shown in this run when the kept list cannot be read or written, and says so', async () => {
    const warnings: string[] = []
    const broken = {
      read: () => Promise.resolve(undefined),
      write: () => Promise.resolve(),
      readSeen: () => Promise.reject(new Error('disk gone')),
      writeSeen: () => Promise.reject(new Error('disk full')),
    }
    const { llm } = visionLlm('A chart.')
    const describer = new VisionDescriber(llm, config, (message) => { warnings.push(message) }, undefined, broken)
    describer.remember(image)
    await describer.flushSeen()
    expect(await describer.find('sha256:eeeeeeeeeeeeeeee')).toEqual(image)
    expect(warnings).toEqual([
      'vision bridge: the list of images shown before could not be read: disk gone',
      'vision bridge: the list of images shown could not be kept: disk full',
    ])
  })
})
