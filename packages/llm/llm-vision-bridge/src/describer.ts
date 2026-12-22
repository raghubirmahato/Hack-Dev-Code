/**
 * The image describer: asks vision-capable models to describe images for text-only models.
 * @module @hackdevcode/dsh-llm-vision-bridge/describer
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import type { ImageAttachmentRef } from '@hackdevcode/dsh-attachment'
import type { ContentBlock, ImageDescriber, ImageDescriptionRequest, LlmRuntime, ReasoningEffortId } from '@hackdevcode/dsh-llm'
import { changedTexts, compactPage, MEANING_LATE, SCREEN_INTRO, MEANING_PROMPT, MEANING_TOKENS, MIN_TEXT_LINES, textLines, TEXTS_INTRO } from './screen.ts'
import type { DescriptionStore } from './store.ts'
import { isExplained, withStructure, type ScreenStructure } from './structure.ts'

/**
 * What the vision model is asked. It targets what an agent acting on the screen needs: exact visible text, the
 * controls and their state, and anything that signals an error, without guessing.
 */
export const DESCRIPTION_PROMPT = [
  'Describe this {width}x{height} px image for an assistant that cannot see it and must act on it or recreate it.',
  '1. One line: what it is (a screenshot of which app or web page, a photo, a render, artwork, a diagram, a chart, a document).',
  '2. All readable text, verbatim, in reading order; keep labels, numbers, code and error messages exact.',
  '3. Layout: the main regions and where things are, with approximate pixel positions (x, y from the top-left).',
  '4. For a screen: interactive elements with their labels, state and approximate centre in pixels: buttons, fields',
  '   and their contents, checkboxes, tabs, selected items, dialogs and menus that are open.',
  '5. For a photo, render or artwork: each subject with its shape, size in the frame, colours, materials and textures;',
  '   the lighting (direction, softness, colour); the camera (angle, height, distance, lens, depth of field); the background.',
  '6. Anything notable: errors, warnings, highlights, progress, charts and their values.',
  'Be factual and specific. Say "unreadable" rather than guessing. No preamble.',
].join('\n')

/**
 * The description prompt for one image, with its size filled in so the positions it asks for are in that image's
 * pixels.
 * @param image - the image to describe.
 * @returns the prompt.
 */
export function descriptionPrompt(image: Pick<ImageAttachmentRef, 'width' | 'height'>): string {
  return DESCRIPTION_PROMPT.replace('{width}', String(image.width)).replace('{height}', String(image.height))
}

/**
 * A short handle a model can name an image by.
 * @param image - the image.
 * @returns `sha256:` and the first sixteen hex digits of its attachment id, as text-only placeholders show it.
 */
export function imageHandle(image: Pick<ImageAttachmentRef, 'attachmentId'>): string {
  return String(image.attachmentId).slice(0, 'sha256:'.length + HANDLE_HEX_LENGTH)
}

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
  /** The image's main colours measured from its pixels, as one line, or undefined when they cannot be measured. */
  measure?(path: string): Promise<string | undefined>
  /**
   * Find controls, tables, panels and pictures from the pixels.
   * @param path - the image file.
   * @returns what stands on it, or undefined when this machine cannot tell.
   */
  structure?(path: string, signal?: AbortSignal): Promise<ScreenStructure | undefined>
  /**
   * Find where two images of the same size differ.
   * @param before - the earlier image file.
   * @param after - the later image file.
   * @returns the box around the changes and its share of the image, or undefined when they cannot be compared.
   */
  changed?(before: string, after: string): Promise<{ x: number; y: number; width: number; height: number; share: number } | undefined>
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

/** Longest wait for the meaning of a screen whose texts are already known. */
const MEANING_WAIT_MS = 15_000

/** How long one route may take for it while another one could be asked. */
const PATIENCE_MS = 6_000

/** How long a route that gave no answer about an image is asked last. */
const AVOID_MS = 10 * 60_000

/** Names this computer where a vision route would be named. */
export const LOCAL_ROUTE: VisionRoute = { provider: 'this computer', model: 'pixels and text' }

/** Images whose texts are kept. */
const MAX_PAGES = 32

/** Screens kept to recognize one that hardly changed. */
const MAX_VIEWS = 6

/** Largest share of a screen that may differ for its meaning to be reused. */
const SAME_SCREEN_SHARE = 0.06

/** Extra output tokens for a model that thinks before it answers. */
const THINKING_TOKENS = 4_000

/** Most routes tried for one image before it is left to the placeholder. */
const MAX_ROUTES_PER_IMAGE = 3

/** Most descriptions kept; the oldest is dropped beyond this. */
const MAX_CACHED_DESCRIPTIONS = 256

/** Most images remembered by handle for {@link VisionDescriber.lookup}. */
const MAX_REMEMBERED_IMAGES = 512

/** Hex digits of the attachment digest used in handles and lookups. */
const HANDLE_HEX_LENGTH = 16

/** A provider route and exact model. */
export interface VisionRoute {
  readonly provider: string
  readonly model: string
}

/** A vision model's answer and the route that gave it. */
export interface VisionAnswer {
  readonly text: string
  readonly route: VisionRoute
}

/** One question to a vision model about one or more images. */
export interface VisionQuestion {
  /** The images, in the order the prompt refers to them. */
  readonly images: readonly ImageAttachmentRef[]
  /** The prompt sent before the images. */
  readonly prompt: string
  /** Most tokens the answer may use; the configured description limit by default. */
  readonly maxTokens?: number
  /** Milliseconds after which a route that has not answered is given up for the next one. */
  readonly patienceMs?: number
  /** The calling route, so a text-only caller is not asked to look at its own images. */
  readonly caller: ImageDescriptionRequest
  /** A route tried first, such as the caller's own when it accepts images. */
  readonly preferred?: VisionRoute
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
  /** Routes that lately gave no answer about an image, with when to trust them again. */
  private readonly avoided = new Map<string, number>()
  /** Texts of the images read last. */
  private readonly pages = new Map<string, Promise<string | undefined>>()
  /** The screens seen last, the latest first. */
  private readonly views: { image: ImageAttachmentRef; page: string; meaning: string; route: VisionRoute }[] = []
  private readonly efforts = new Map<string, Promise<ReasoningEffortId | undefined>>()
  /** The images whose description is being produced in this async context, so a nested request never loops. */
  private readonly describing = new AsyncLocalStorage<ReadonlySet<string>>()
  /** Images seen by this describer, by handle, so a text-only model can ask about one again. */
  private seen = new Map<string, ImageAttachmentRef>()
  /** The kept list of seen images, read once into {@link seen}. */
  private seenRestored: Promise<void> | undefined
  /** A write of the seen list is running; another one follows it when {@link seenDirty} is set. */
  private seenWriting: Promise<void> | undefined
  private seenDirty = false

  /**
   * @param llm - the LLM runtime that serves the vision calls.
   * @param config - the configured route and limits.
   * @param warn - reports a route that failed.
   * @param local - reads an image's text on this machine when no vision route works.
   * @param store - keeps vision model descriptions across restarts.
   */
  constructor(
    private readonly llm: Pick<LlmRuntime, 'stream' | 'listProviders' | 'listModels'> & Partial<Pick<LlmRuntime, 'resolveModelInfo'>>,
    private readonly config: DescriberSettings,
    private readonly warn: (message: string) => void = () => {},
    private readonly local?: LocalReader,
    private readonly store?: DescriptionStore,
  ) {}

  /** Forget the discovered routes after providers or models change. */
  forgetRoutes(): void {
    this.routes = undefined
    this.efforts.clear()
  }

  /**
   * Keep an image so it can be found again by its handle.
   * @param image - an image a model has been shown.
   */
  remember(image: ImageAttachmentRef): void {
    const handle = imageHandle(image)
    // Showing the newest image again changes nothing worth writing.
    const newest = [...this.seen.keys()].at(-1)
    if (newest === handle && this.seen.get(handle)?.attachmentId === image.attachmentId) return
    this.seen.delete(handle)
    this.seen.set(handle, image)
    if (this.seen.size > MAX_REMEMBERED_IMAGES) {
      const oldest = this.seen.keys().next().value
      if (oldest !== undefined) this.seen.delete(oldest)
    }
    this.persistSeen()
  }

  /**
   * Find an image this describer has seen by its handle or full attachment id.
   * @param handle - `sha256:` and at least sixteen hex digits.
   * @returns the image, or undefined when it has not been seen in this run; {@link find} also reads the kept list.
   */
  lookup(handle: string): ImageAttachmentRef | undefined {
    const normalized = handle.trim().toLowerCase()
    if (!/^sha256:[0-9a-f]{16,64}$/u.test(normalized)) return undefined
    const image = this.seen.get(normalized.slice(0, 'sha256:'.length + HANDLE_HEX_LENGTH))
    return image !== undefined && String(image.attachmentId).startsWith(normalized) ? image : undefined
  }

  /**
   * Like {@link lookup}, but also finds images shown before a restart when a store keeps them.
   * @param handle - `sha256:` and at least sixteen hex digits.
   * @returns the image, or undefined when it was never seen or is no longer kept.
   */
  async find(handle: string): Promise<ImageAttachmentRef | undefined> {
    await this.restoreSeen()
    return this.lookup(handle)
  }

  /** Read the kept seen list once, behind the images already seen in this run; an unreadable list only loses it. */
  private restoreSeen(): Promise<void> {
    const readSeen = this.store?.readSeen?.bind(this.store)
    if (readSeen === undefined) return Promise.resolve()
    this.seenRestored ??= (async () => {
      let kept: ImageAttachmentRef[]
      try {
        kept = await readSeen()
      } catch (error) {
        this.warn(`vision bridge: the list of images shown before could not be read: ${error instanceof Error ? error.message : String(error)}`)
        return
      }
      const merged = new Map<string, ImageAttachmentRef>()
      for (const image of kept) merged.set(imageHandle(image), image)
      // Images seen in this run are newer than any kept one.
      for (const [handle, image] of this.seen) {
        merged.delete(handle)
        merged.set(handle, image)
      }
      const overflow = merged.size - MAX_REMEMBERED_IMAGES
      this.seen = new Map([...merged].slice(Math.max(0, overflow)))
    })()
    return this.seenRestored
  }

  /** Keep the seen list; writes never overlap, and a change made during a write is written after it. */
  private persistSeen(): void {
    if (this.store?.writeSeen === undefined) return
    if (this.seenWriting !== undefined) {
      this.seenDirty = true
      return
    }
    this.seenWriting = (async () => {
      // A restart's list is merged in before the first write, so writing never drops the images kept before.
      await this.restoreSeen()
      do {
        this.seenDirty = false
        try {
          await this.store?.writeSeen?.([...this.seen.values()])
        } catch (error) {
          this.warn(`vision bridge: the list of images shown could not be kept: ${error instanceof Error ? error.message : String(error)}`)
        }
      } while (this.seenChangedDuringWrite())
    })().finally(() => { this.seenWriting = undefined })
  }

  /** Whether {@link remember} changed the list while the last write ran. */
  private seenChangedDuringWrite(): boolean {
    return this.seenDirty
  }

  /**
   * Wait for the seen list to be written.
   * @returns once no write is pending.
   */
  async flushSeen(): Promise<void> {
    while (this.seenWriting !== undefined) await this.seenWriting
  }

  /**
   * Read the text of an image on this computer.
   * @param image - the image.
   * @param signal - cancellation.
   * @returns the page with positions, empty when there is none or no text reader.
   */
  async texts(image: ImageAttachmentRef, signal?: AbortSignal): Promise<string> {
    return await this.page(image, signal) ?? ''
  }

  /** The recognized page of an image, read once; undefined when this machine cannot read it. */
  private page(image: ImageAttachmentRef, signal?: AbortSignal): Promise<string | undefined> {
    const key = String(image.attachmentId), path = this.local?.imagePath(image)
    if (path === undefined || !this.config.ocr) return Promise.resolve(undefined)
    let known = this.pages.get(key)
    if (known === undefined) {
      known = (async () => {
        try {
          return await this.local?.readText(path, signal)
        } catch (error) {
          if (signal?.aborted === true) {
            this.pages.delete(key)
            throw error
          }
          this.warn(`vision bridge: local OCR could not read an image: ${error instanceof Error ? error.message : String(error)}`)
          return undefined
        }
      })()
      this.pages.set(key, known)
      const oldest = this.pages.keys().next().value
      if (this.pages.size > MAX_PAGES && oldest !== undefined) this.pages.delete(oldest)
    }
    return known
  }

  /**
   * What this computer sees by itself: texts, controls, tables, areas and icons.
   * @param image - the image.
   * @param signal - cancellation.
   * @returns the view, empty for an image without text.
   */
  async glance(image: ImageAttachmentRef, signal?: AbortSignal): Promise<string> {
    const page = await this.texts(image, signal)
    if (textLines(page).length === 0) return ''
    const structure = await this.structure(image, signal)
    return `${SCREEN_INTRO}\n${structure === undefined ? compactPage(page) : withStructure(compactPage(page), structure)}`
  }

  /**
   * See a screen or page: its texts are read here, and a vision model adds what they mean. A screen that hardly differs
   * from one seen a moment ago needs no model at all.
   * @param image - the image.
   * @param caller - the request it is for.
   * @param preferred - a route to try first.
   * @returns the view with the route that answered, or undefined for an image without enough text or when no model answered.
   */
  async view(image: ImageAttachmentRef, caller: ImageDescriptionRequest, preferred?: VisionRoute): Promise<VisionAnswer | undefined> {
    const page = await this.texts(image, caller.signal)
    if (textLines(page).length < MIN_TEXT_LINES) return undefined
    const structure = await this.structure(image, caller.signal)
    const full = structure === undefined ? compactPage(page) : withStructure(compactPage(page), structure)
    // The pixels already say what a person sees at a glance; what it means, the reading model can tell from the texts.
    if (structure !== undefined && isExplained(structure, image.width, image.height)) {
      return { text: `${SCREEN_INTRO}\n${full}`, route: LOCAL_ROUTE }
    }
    const known = await this.similar(image, page, full)
    if (known !== undefined) return known
    const prompt = MEANING_PROMPT.replace('{width}', String(image.width)).replace('{height}', String(image.height))
      .replace('{texts}', () => compactPage(page, true))
    const late = AbortSignal.timeout(MEANING_WAIT_MS)
    const signal = caller.signal === undefined ? late : AbortSignal.any([caller.signal, late])
    let answer: VisionAnswer | undefined
    try {
      answer = await this.ask({
        images: [image], prompt, maxTokens: MEANING_TOKENS, patienceMs: PATIENCE_MS, caller: { ...caller, signal },
        ...preferred === undefined ? {} : { preferred },
      })
    } catch (error) {
      if (caller.signal?.aborted === true || !late.aborted) throw error
      // The exact texts are worth more now than their meaning later.
      const slow = preferred ?? (await this.candidates(caller))[0]
      if (slow === undefined) return undefined
      this.avoid(slow)
      return { text: `${MEANING_LATE}\n\n${TEXTS_INTRO}\n${full}`, route: slow }
    }
    if (answer === undefined) return undefined
    this.views.unshift({ image, page, meaning: answer.text, route: answer.route })
    this.views.length = Math.min(this.views.length, MAX_VIEWS)
    return { text: `${answer.text}\n\n${TEXTS_INTRO}\n${full}`, route: answer.route }
  }

  private async structure(image: ImageAttachmentRef, signal?: AbortSignal): Promise<ScreenStructure | undefined> {
    const path = this.local?.imagePath(image)
    if (path === undefined || this.local?.structure === undefined) return undefined
    try {
      return await this.local.structure(path, signal)
    } catch (error) {
      if (signal?.aborted === true) throw error
      this.warn(`vision bridge: the shapes of a screen could not be found: ${error instanceof Error ? error.message : String(error)}`)
      return undefined
    }
  }

  private avoid(route: VisionRoute): void {
    this.avoided.set(`${route.provider}/${route.model}`, Date.now() + AVOID_MS)
  }

  /** Reuse what a nearly identical screen meant, and say what changed since. */
  private async similar(image: ImageAttachmentRef, page: string, full: string): Promise<VisionAnswer | undefined> {
    const path = this.local?.imagePath(image)
    if (path === undefined || this.local?.changed === undefined) return undefined
    for (const view of this.views) {
      if (view.image.width !== image.width || view.image.height !== image.height) continue
      const before = this.local.imagePath(view.image)
      if (before === undefined) continue
      try {
        const change = await this.local.changed(before, path)
        if (change === undefined || change.share > SAME_SCREEN_SHARE) continue
        const texts = changedTexts(view.page, page)
        const where = change.share === 0 ? 'Nothing visible changed since then.'
          : `Since then only the area ${String(change.x)},${String(change.y)} ${String(change.width)}x${String(change.height)} changed${texts === '' ? '' : ` (${texts})`}; look at that region for details.`
        return { text: `Nearly the same screen as ${imageHandle(view.image)}, seen before: ${view.meaning}\n${where}\n\n${TEXTS_INTRO}\n${full}`, route: view.route }
      } catch (error) {
        // An image that cannot be compared is simply looked at.
        this.warn(`vision bridge: two screens could not be compared: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    return undefined
  }

  /**
   * Ask a vision model a question about images: the preferred route first, then the configured and discovered ones.
   * @param question - the images, the prompt and the calling route.
   * @returns the first non-empty answer, or undefined when no route answered.
   * @throws the signal's reason when the call is cancelled.
   */
  async ask(question: VisionQuestion): Promise<VisionAnswer | undefined> {
    const signal = question.caller.signal
    for (const image of question.images) this.remember(image)
    const { preferred } = question
    const candidates = await this.candidates(question.caller)
    const routes = preferred === undefined
      ? candidates
      : [preferred, ...candidates.filter(route => route.provider !== preferred.provider || route.model !== preferred.model)]
    const now = Date.now()
    // A route that lately had nothing to say about a picture is asked last.
    const avoided = (route: VisionRoute): boolean => (this.avoided.get(`${route.provider}/${route.model}`) ?? 0) > now
    const ordered = [...routes.filter(route => !avoided(route)), ...routes.filter(avoided)]
    const keys = question.images.map(image => String(image.attachmentId))
    const content: ContentBlock[] = [{ type: 'text', text: question.prompt }]
    for (const [index, image] of question.images.entries()) {
      if (question.images.length > 1) content.push({ type: 'text', text: `Image ${index + 1}:` })
      content.push({ type: 'image', attachment: image })
    }
    const tried = ordered.slice(0, MAX_ROUTES_PER_IMAGE)
    for (const [index, route] of tried.entries()) {
      signal?.throwIfAborted()
      // Another route is worth trying before a slow one has finished thinking; the last one gets all the time there is.
      const slow = question.patienceMs === undefined || index === tried.length - 1 ? undefined : AbortSignal.timeout(question.patienceMs)
      try {
        // Like a description, the question must not wait on a description of its own images.
        const nested = new Set([...this.describing.getStore() ?? [], ...keys])
        const text = await this.describing.run(nested, () =>
          this.streamText(route, content, question.maxTokens ?? this.config.maxTokens,
            slow === undefined ? signal : AbortSignal.any([slow, ...signal === undefined ? [] : [signal]])))
        if (text !== '') return { text, route }
        this.avoid(route)
      } catch (error) {
        if (signal?.aborted === true) throw error
        if (slow?.aborted === true) this.avoid(route)
        this.warn(`vision bridge: ${route.provider}/${route.model} could not answer about an image: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    return undefined
  }

  describe(image: ImageAttachmentRef, request: ImageDescriptionRequest): Promise<string | undefined> {
    const key = String(image.attachmentId)
    this.remember(image)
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
    const view = await this.view(image, request)
    if (view !== undefined) return { text: await this.withPalette(image, view.text), fromVision: true }
    const routes = (await this.candidates(request)).slice(0, MAX_ROUTES_PER_IMAGE)
    for (const route of routes) {
      request.signal?.throwIfAborted()
      try {
        const nested = new Set(this.describing.getStore() ?? [])
        nested.add(key)
        const text = await this.describing.run(nested, () => this.describeWith(route, image, request.signal))
        if (text !== '') return { text: await this.withPalette(image, text), fromVision: true }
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
    const text = await this.page(image, signal)
    return text === undefined ? undefined : await this.withPalette(image, text === '' ? OCR_EMPTY : `${OCR_INTRO}\n${text}`)
  }

  /** The text followed by the image's measured main colours, when they can be measured. */
  private async withPalette(image: ImageAttachmentRef, text: string): Promise<string> {
    const path = this.local?.imagePath(image)
    if (path === undefined || this.local?.measure === undefined) return text
    try {
      const line = await this.local.measure(path)
      return line === undefined || line === '' ? text : `${text}\n${line}`
    } catch (error) {
      // The colours only add to the description; without them it is still complete.
      this.warn(`vision bridge: the colours of an image could not be measured: ${error instanceof Error ? error.message : String(error)}`)
      return text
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

  private describeWith(route: VisionRoute, image: ImageAttachmentRef, signal?: AbortSignal): Promise<string> {
    const content: ContentBlock[] = [{ type: 'text', text: descriptionPrompt(image) }, { type: 'image', attachment: image }]
    return this.streamText(route, content, this.config.maxTokens, signal)
  }

  /** The least thinking a route offers: looking at a picture needs none, and it costs most of the time. */
  private lowestEffort(route: VisionRoute, signal?: AbortSignal): Promise<ReasoningEffortId | undefined> {
    const key = `${route.provider}/${route.model}`
    let known = this.efforts.get(key)
    if (known === undefined) {
      known = (async () => (await this.llm.resolveModelInfo?.(route.provider, route.model, signal))?.reasoning?.efforts[0]?.id)()
        .catch(() => {
          // A route that does not say what it offers is asked with its defaults.
          this.efforts.delete(key)
          return undefined
        })
      this.efforts.set(key, known)
    }
    return known
  }

  private async streamText(route: VisionRoute, content: ContentBlock[], maxTokens: number, signal?: AbortSignal): Promise<string> {
    let text = ''
    const effort = await this.lowestEffort(route, signal)
    for await (const chunk of this.llm.stream({
      provider: route.provider,
      model: route.model,
      purpose: 'image-description',
      // A reasoning model thinks out of the same budget; without room for it, it ends before it has said anything.
      maxTokens: effort === undefined ? maxTokens : maxTokens + THINKING_TOKENS,
      ...effort === undefined ? {} : { reasoningEffort: effort },
      messages: [{ role: 'user', content }],
      ...signal === undefined ? {} : { signal },
    })) {
      if (chunk.type === 'text-delta') text += chunk.text
      else if (chunk.type === 'finish' && (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted')) {
        throw /* plain-error: Internal stream finish failure caught by route fallback loop. */ new Error(
          chunk.reason.failure.message,
        )
      }
    }
    return text.trim()
  }
}
