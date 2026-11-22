/** The image-describer row's controller: how a choice maps onto the vision bridge settings and the model catalog. */

import { describe, expect, it, vi } from 'vitest'
import type { Context as ClientContext } from '@hackdevcode/cordis'
import type { SettingsPathOpView } from '@hackdevcode/dsh-api-remotes/client'
import { stubConfigForm, type StubConfigForm } from '@hackdevcode/dsh-client-test-runtime'
import {
  CHOICE_AUTO, CHOICE_OCR, CHOICE_OFF, ImageDescriberController, modelChoice, type ImageDescriberSettings,
} from '../src/client/image-describer-controller.ts'

const defaults: ImageDescriberSettings = { provider: '', model: '', autoSelect: true, ocr: true }

/** A Host that applies every write to the value it serves. */
function host(value: Partial<ImageDescriberSettings> = {}, writable = true): StubConfigForm<ImageDescriberSettings> {
  const form = stubConfigForm<ImageDescriberSettings>()
  form.mutate.mockImplementation((ops: readonly SettingsPathOpView[]) => {
    const next = { ...form.scope.getSnapshot().value } as Record<string, unknown>
    for (const op of ops) if (op.op === 'set') next[op.path[0]!] = op.value
    form.publish({ value: next as unknown as ImageDescriberSettings })
    return Promise.resolve(true)
  })
  form.publish({ status: 'ready', writable, value: { ...defaults, ...value } })
  return form
}

const catalog = {
  ok: true as const,
  value: {
    default: undefined, routableProviders: [], failures: [],
    groups: [{ id: 'vision', name: 'Vision Cloud', models: [{ id: 'vl-1', name: 'VL One' }, { id: 'vl-2', name: 'VL Two' }] }],
  },
}

/** The plugin context down to the catalog call. */
function context(modelCatalog: () => Promise<unknown> = () => Promise.resolve(catalog)): ClientContext {
  return { remote: { session: { modelCatalog: vi.fn(modelCatalog) } } } as unknown as ClientContext
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0))

describe('ImageDescriberController', () => {
  it('shows the current choice and the catalog models once the settings are served', async () => {
    const form = host()
    const controller = new ImageDescriberController(form.scope, context())
    const face = controller.inject()
    await settle()
    const state = face.hooks.imageDescriber.getSnapshot()
    expect(state).toMatchObject({ available: true, writable: true, choice: CHOICE_AUTO, ocrFallback: true, catalogStatus: 'ready' })
    expect(state.models).toEqual([
      { value: modelChoice('vision', 'vl-1'), provider: 'Vision Cloud', model: 'VL One' },
      { value: modelChoice('vision', 'vl-2'), provider: 'Vision Cloud', model: 'VL Two' },
    ])
    controller.dispose()
  })

  it('writes each choice as the settings the vision bridge reads', async () => {
    const form = host()
    const controller = new ImageDescriberController(form.scope, context())
    const face = controller.inject()
    await settle()
    face.choose(modelChoice('vision', 'vl-2'))
    await settle()
    expect(form.scope.getSnapshot().value).toEqual({ provider: 'vision', model: 'vl-2', autoSelect: true, ocr: true })
    expect(face.hooks.imageDescriber.getSnapshot().choice).toBe(modelChoice('vision', 'vl-2'))

    face.choose(CHOICE_OCR)
    await settle()
    expect(form.scope.getSnapshot().value).toEqual({ provider: '', model: '', autoSelect: false, ocr: true })
    expect(face.hooks.imageDescriber.getSnapshot().choice).toBe(CHOICE_OCR)

    face.choose(CHOICE_OFF)
    await settle()
    expect(form.scope.getSnapshot().value).toEqual({ provider: '', model: '', autoSelect: false, ocr: false })

    face.choose(CHOICE_AUTO)
    await settle()
    expect(form.scope.getSnapshot().value).toEqual({ provider: '', model: '', autoSelect: true, ocr: false })
    face.setOcrFallback(true)
    await settle()
    expect(form.scope.getSnapshot().value?.ocr).toBe(true)

    // Choosing what is already chosen, or a model the catalog does not list, writes nothing.
    const writes = form.mutate.mock.calls.length
    face.choose(CHOICE_AUTO)
    face.choose(modelChoice('vision', 'unknown'))
    await settle()
    expect(form.mutate.mock.calls).toHaveLength(writes)
    controller.dispose()
  })

  it('keeps a stored model the catalog no longer lists, marked as missing', async () => {
    const form = host({ provider: 'gone', model: 'old-vl' })
    const controller = new ImageDescriberController(form.scope, context())
    await settle()
    const state = controller.inject().hooks.imageDescriber.getSnapshot()
    expect(state.choice).toBe(modelChoice('gone', 'old-vl'))
    expect(state.models.at(-1)).toEqual({ value: modelChoice('gone', 'old-vl'), provider: 'gone', model: 'old-vl', missing: true })
    controller.dispose()
  })

  it('reports a refused or failed write, and writes nothing while read-only', async () => {
    const form = host()
    const controller = new ImageDescriberController(form.scope, context())
    const face = controller.inject()
    await settle()
    form.mutate.mockResolvedValueOnce(false)
    face.setOcrFallback(false)
    await settle()
    expect(face.hooks.imageDescriber.getSnapshot()).toMatchObject({ saving: false, failed: true })
    form.mutate.mockRejectedValueOnce(new Error('connection lost'))
    face.choose(CHOICE_OCR)
    await settle()
    expect(face.hooks.imageDescriber.getSnapshot()).toMatchObject({ saving: false, failed: true })
    controller.dispose()

    const readOnly = host({}, false)
    const locked = new ImageDescriberController(readOnly.scope, context())
    locked.inject().choose(CHOICE_OCR)
    await settle()
    expect(readOnly.mutate).not.toHaveBeenCalled()
    locked.dispose()
  })

  it('loads the catalog when the settings arrive, retries after an error, and ignores late answers', async () => {
    const form = stubConfigForm<ImageDescriberSettings>()
    const answers = [Promise.reject(new Error('offline')), Promise.resolve({ ok: false }), Promise.resolve(catalog)]
    const ctx = context(() => answers.shift() ?? Promise.resolve(catalog))
    const controller = new ImageDescriberController(form.scope, ctx)
    const face = controller.inject()
    expect(face.hooks.imageDescriber.getSnapshot()).toMatchObject({ available: false, catalogStatus: 'idle' })
    form.publish({ status: 'ready', writable: true, value: defaults })
    await settle()
    expect(face.hooks.imageDescriber.getSnapshot().catalogStatus).toBe('error')
    face.retryCatalog()
    await settle()
    expect(face.hooks.imageDescriber.getSnapshot().catalogStatus).toBe('error')
    controller.refreshCatalog()
    await settle()
    expect(face.hooks.imageDescriber.getSnapshot().catalogStatus).toBe('ready')
    controller.dispose()
    controller.refreshCatalog()
    face.choose(CHOICE_OCR)
    await settle()
    expect(form.mutate).not.toHaveBeenCalled()
  })

  it('drops a catalog answer that a reload has replaced, and a write that settles after disposal', async () => {
    const form = host()
    const first = Promise.withResolvers<unknown>()
    const answers = [first.promise, Promise.resolve(catalog)]
    const controller = new ImageDescriberController(form.scope, context(() => answers.shift() ?? Promise.resolve(catalog)))
    const face = controller.inject()
    controller.refreshCatalog()
    await settle()
    expect(face.hooks.imageDescriber.getSnapshot().models).toHaveLength(2)
    first.resolve({ ok: true, value: { ...catalog.value, groups: [] } })
    await settle()
    expect(face.hooks.imageDescriber.getSnapshot().models).toHaveLength(2)

    const pending = Promise.withResolvers<boolean>()
    form.mutate.mockReturnValueOnce(pending.promise)
    face.choose(CHOICE_OCR)
    expect(face.hooks.imageDescriber.getSnapshot().saving).toBe(true)
    controller.dispose()
    pending.resolve(true)
    await settle()
    expect(face.hooks.imageDescriber.getSnapshot().saving).toBe(true)
  })

  it('reads absent settings as the vision bridge defaults', () => {
    const form = stubConfigForm<ImageDescriberSettings>()
    const controller = new ImageDescriberController(form.scope, context())
    expect(controller.inject().hooks.imageDescriber.getSnapshot()).toMatchObject({ choice: CHOICE_AUTO, ocrFallback: true })
    controller.dispose()
  })
})
