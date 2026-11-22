/**
 * The image describer: asks vision-capable models to describe images for text-only models.
 * @module @hackdevcode/dsh-llm-vision-bridge/describer
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import type { ImageAttachmentRef } from '@hackdevcode/dsh-attachment'
import type { ImageDescriber, ImageDescriptionRequest, LlmRuntime } from '@hackdevcode/dsh-llm'
import type { DescriptionStore } from './store.ts'

/**
 * What the vision model is asked. It targets what an agent acting on the screen needs: exact visible text, the
 * controls and their state, and anything that signals an error, without guessing.
 */
export const DESCRIPTION_PROMPT = [
  'Describe this image for an assistant that cannot see it and must act on it.',
  '1. One line: what it is (a screenshot of which app or page, a photo, a diagram, a chart, a document).',
  '2. All readable text, verbatim, in reading order; keep labels, numbers, code and error messages exact.',
  '3. Layout: the main regions and where things are (top-left, centre, bottom-right).',
  '4. Interactive elements with their labels and state: buttons, fields and their contents, checkboxes, tabs,',
  '   selected items, dialogs and menus that are open.',
  '5. Anything notable: errors, warnings, highlights, progress, charts and their values.',
  'Be factual and specific. Say "unreadable" rather than guessing. No preamble.',
].join('\n')

/** What a text-only model is told before text read locally from an image. */
export const OCR_INTRO = 'No vision model could describe this image, so its text was read on this computer with OCR. '
  + 'Only the text and roughly where it is are known, not the pictures or colours:'

/** What a text-only model is told when local OCR found nothing to read. */
export const OCR_EMPTY = 'No vision model could describe this image, and OCR on this computer found no readable text in it.'

/** Reads an image's text on this machine, the fallback when no vision model works. */
export interface LocalReader {
  /** The image file on this machine, or undefined when the attachment store keeps none. */
  imagePath(image: ImageAttachmentRef): string | undefined
  /** The recognized text, an empty string for none, or undefined when this machine has no OCR. */
  readText(path: string, signal?: AbortSignal): Promise<string | undefined>
}

/** What the describer reads from the configuration; it reads it again for every image. */
export interface DescriberSettings {
  /** Provider route of the vision model tried first, with `model`. */
  readonly provider?: string | undefined
  /** Exact vision model id on `provider`. */
  readonly model?: string | undefined
  /** Look through the installed providers for a model that accepts images. */
  readonly autoSelect: boolean
  /** Most tokens one description may use. */
  readonly maxTokens: number
  /** Read the image's text on this machine when no vision model can describe it. */
  readonly ocr: boolean
}

/** Most routes tried for one image before it is left to the placeholder. */
const MAX_ROUTES_PER_IMAGE = 3

/** Most descriptions kept; the oldest is dropped beyond this. */
const MAX_CACHED_DESCRIPTIONS = 256

/** A provider route and exact model. */
export interface VisionRoute {
  readonly provider: string
  readonly model: string
}

/** A description and where it came from. */
interface Produced {
  text: string
  /** A vision model wrote it; text read with OCR is not kept across restarts, so a vision route can replace it. */
  fromVision: boolean
}

/**
 * Describes images through vision-capable models, one description per attachment, so a conversation's later requests
 * repeat the same text. With a {@link DescriptionStore}, vision model descriptions also survive a restart.
 */
export class VisionDescriber implements ImageDescriber {
  private readonly cache = new Map<string, Promise<string | undefined>>()
  private routes: Promise<VisionRoute[]> | undefined
  /** The images whose description is being produced in this async context, so a nested request never loops. */
  private readonly describing = new AsyncLocalStorage<ReadonlySet<string>>()

  /**
   * @param llm - the LLM runtime that serves the vision calls.
   * @param config - the configured route and limits.
   * @param warn - reports a route that failed.
   * @param local - reads an image's text on this machine when no vision route works.
   * @param store - keeps vision model descriptions across restarts.
   */
  constructor(
    private readonly llm: Pick<LlmRuntime, 'stream' | 'listProviders' | 'listModels'>,
    private readonly config: DescriberSettings,
    private readonly warn: (message: string) => void = () => {},
    private readonly local?: LocalReader,
    private readonly store?: DescriptionStore,
  ) {}

  /** Forget the discovered routes after providers or models change. */
  forgetRoutes(): void {
    this.routes = undefined
  }

  describe(image: ImageAttachmentRef, request: ImageDescriptionRequest): Promise<string | undefined> {
    const key = String(image.attachmentId)
    // A vision call that came back to the runtime as text-only must not wait on its own description.
    if (this.describing.getStore()?.has(key) === true) return Promise.resolve(undefined)
    const cached = this.cache.get(key)
    if (cached !== undefined) return cached
    const pending = this.kept(key).then(async (stored) => {
      if (stored !== undefined) return stored
      const produced = await this.produce(image, request)
      if (produced?.fromVision === true) await this.keep(key, produced.text)
      return produced?.text
    })
    this.cache.set(key, pending)
    if (this.cache.size > MAX_CACHED_DESCRIPTIONS) {
      const oldest = this.cache.keys().next().value
      if (oldest !== undefined) this.cache.delete(oldest)
    }
    // Only a description is worth keeping: a miss or failure is retried by the next request.
    pending.then((text) => { if (text === undefined) this.cache.delete(key) }, () => { this.cache.delete(key) })
    return pending
  }

  /** The description kept from an earlier run; a store that cannot be read only costs a fresh description. */
  private async kept(key: string): Promise<string | undefined> {
    if (this.store === undefined) return undefined
    try {
      return await this.store.read(key)
    } catch (error) {
      this.warn(`vision bridge: a kept image description could not be read: ${error instanceof Error ? error.message : String(error)}`)
      return undefined
    }
  }

  /** Keep a vision model description for later runs; a failed write only loses that. */
  private async keep(key: string, text: string): Promise<void> {
    if (this.store === undefined) return
    try {
      await this.store.write(key, text)
    } catch (error) {
      this.warn(`vision bridge: an image description could not be kept: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private async produce(image: ImageAttachmentRef, request: ImageDescriptionRequest): Promise<Produced | undefined> {
    const key = String(image.attachmentId)
    const routes = (await this.candidates(request)).slice(0, MAX_ROUTES_PER_IMAGE)
    for (const route of routes) {
      request.signal?.throwIfAborted()
      try {
        const nested = new Set(this.describing.getStore() ?? [])
        nested.add(key)
        const text = await this.describing.run(nested, () => this.describeWith(route, image, request.signal))
        if (text !== '') return { text, fromVision: true }
      } catch (error) {
        if (request.signal?.aborted === true) throw error
        this.warn(`vision bridge: ${route.provider}/${route.model} could not describe an image: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    const read = this.config.ocr ? await this.readLocally(image, request.signal) : undefined
    return read === undefined ? undefined : { text: read, fromVision: false }
  }

  /** The image's text read on this machine, labelled as OCR so the model knows what it is missing. */
  private async readLocally(image: ImageAttachmentRef, signal?: AbortSignal): Promise<string | undefined> {
    const path = this.local?.imagePath(image)
    if (this.local === undefined || path === undefined) return undefined
    try {
      const text = await this.local.readText(path, signal)
      if (text === undefined) return undefined
      return text === '' ? OCR_EMPTY : `${OCR_INTRO}\n${text}`
    } catch (error) {
      if (signal?.aborted === true) throw error
      this.warn(`vision bridge: local OCR could not read an image: ${error instanceof Error ? error.message : String(error)}`)
      return undefined
    }
  }

  /** The routes to try, configured first, then discovered ones on the text-only call's own provider, then others. */
  private async candidates(request: ImageDescriptionRequest): Promise<VisionRoute[]> {
    const configured: VisionRoute[] = this.config.provider !== undefined && this.config.model !== undefined
      ? [{ provider: this.config.provider, model: this.config.model }]
      : []
    if (!this.config.autoSelect) return configured
    this.routes ??= this.discover()
    const discovered = await this.routes
    const sameProvider = discovered.filter(route => route.provider === request.provider)
    const others = discovered.filter(route => route.provider !== request.provider)
    const ordered = [...configured, ...sameProvider, ...others]
      .filter(route => !(route.provider === request.provider && route.model === request.model))
    return ordered.filter((route, index) => ordered.findIndex(other =>
      other.provider === route.provider && other.model === route.model) === index)
  }

  /** Every listed model that accepts images, across the installed providers. */
  private async discover(): Promise<VisionRoute[]> {
    const routes: VisionRoute[] = []
    for (const provider of this.llm.listProviders()) {
      try {
        for (const model of await this.llm.listModels(provider.id)) {
          if (model.inputModalities?.includes('image') === true) routes.push({ provider: provider.id, model: model.id })
        }
      } catch (error) {
        // A provider that cannot list its models offers no vision route; the others still can.
        this.warn(`vision bridge: listing models of ${provider.id} failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    return routes
  }

  private async describeWith(route: VisionRoute, image: ImageAttachmentRef, signal?: AbortSignal): Promise<string> {
    let text = ''
    for await (const chunk of this.llm.stream({
      provider: route.provider,
      model: route.model,
      purpose: 'image-description',
      maxTokens: this.config.maxTokens,
      messages: [{ role: 'user', content: [{ type: 'text', text: DESCRIPTION_PROMPT }, { type: 'image', attachment: image }] }],
      ...signal === undefined ? {} : { signal },
    })) {
      if (chunk.type === 'text-delta') text += chunk.text
      else if (chunk.type === 'finish' && (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted')) {
        throw new Error(chunk.reason.failure.message)
      }
    }
    return text.trim()
  }
}
