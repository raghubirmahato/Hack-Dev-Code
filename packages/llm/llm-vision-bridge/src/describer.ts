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
  '6. Anything notable: errors, warnings, highlights, progress, charts and their values. For a clock with hands, compare',
  '   their lengths first: the shorter one shows the hours, the longer one the minutes.',
  'Be factual, specific and complete, small things included. Say "unreadable" rather than guessing. No preamble.',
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

/** What a text-only model is told when no description came in time. */
export const PICTURE_LATE = 'The vision models take too long, so this picture is not described yet; the description follows when it arrives. '
  + 'Go on without it, or ask one question about the image with inspect_image when its content decides something.'

/** What stands before a description that was cut off by the end of the wait. */
export const PART_INTRO = 'Description so far (the vision model was still writing):'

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

/** How long one route may take to begin before another one is asked beside it. */
const PATIENCE_MS = 4_000

/** Longest wait for the description of a picture; what has arrived by then is used. */
const DESCRIPTION_WAIT_MS = 20_000

/** Longest wait for the answer to a question about images, and when every route is known to be slow. */
const ANSWER_WAIT_MS = 60_000
const SLOW_ANSWER_WAIT_MS = 20_000

/** How long a description that came too late may still take in the background, for the next time it is needed. */
const FINISH_MS = 180_000

/** Fewest characters of an unfinished answer that say something. */
const LEAST_PART = 80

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

/** What a route is kept under. */
function routeKey(route: VisionRoute): string {
  return `${route.provider}/${route.model}`
}

/** A provider route and exact model. */
export interface VisionRoute {
  readonly provider: string
  readonly model: string
}

/** A vision model's answer and the route that gave it. */
export interface VisionAnswer {
  readonly text: string
  readonly route: VisionRoute
  /** The wait ended first: the text is unfinished or tells only what this computer read. */
  readonly partial?: true
}

/** What came of asking several routes at once. */
interface RaceResult {
  readonly answer?: VisionAnswer
  /** The wait ended before any route had finished. */
  readonly late?: true
}

/** How long to wait for routes. */
interface RaceLimits {
  readonly signal: AbortSignal | undefined
  /** Milliseconds after which the next route is asked too. */
  readonly patienceMs: number
  /** Milliseconds after which the wait ends. */
  readonly limitMs: number
  /** Takes an answer that is finished only after the wait; without it, late routes are stopped. */
  readonly later?: (answer: VisionAnswer) => void
  /** Called when the wait ended without a whole answer and none will come any more. */
  readonly lost?: () => void
}

/** One question to a vision model about one or more images. */
export interface VisionQuestion {
  /** The images, in the order the prompt refers to them. */
  readonly images: readonly ImageAttachmentRef[]
  /** The prompt sent before the images. */
  readonly prompt: string
  /** Most tokens the answer may use; the configured description limit by default. */
  readonly maxTokens?: number
  /** Milliseconds after which a route that has not answered gets company from the next one. */
  readonly patienceMs?: number
  /** Milliseconds after which the wait ends; what has arrived by then is the answer, marked as partial. */
  readonly limitMs?: number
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
  /** Ends the descriptions that go on in the background. */
  private readonly finishing = new Set<() => void>()
  /** How long each route took for its last answers, in milliseconds; the fastest is asked first. */
  private readonly speeds = new Map<string, number>()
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
    const { answer, late } = await this.question({
      images: [image], prompt, maxTokens: MEANING_TOKENS, patienceMs: PATIENCE_MS, limitMs: MEANING_WAIT_MS, caller,
      ...preferred === undefined ? {} : { preferred },
    })
    if (late === true) {
      // The exact texts are worth more now than their meaning later.
      const slow = preferred ?? (await this.candidates(caller))[0]
      if (slow === undefined) return undefined
      return { text: `${answer?.text ?? MEANING_LATE}\n\n${TEXTS_INTRO}\n${full}`, route: answer?.route ?? slow, partial: true }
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
    this.avoided.set(routeKey(route), Date.now() + AVOID_MS)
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
    return (await this.question(question)).answer
  }

  private async question(question: VisionQuestion): Promise<RaceResult> {
    for (const image of question.images) this.remember(image)
    const { preferred } = question
    const candidates = await this.candidates(question.caller)
    const routes = preferred === undefined
      ? candidates
      : [preferred, ...candidates.filter(route => routeKey(route) !== routeKey(preferred))]
    const keys = question.images.map(image => String(image.attachmentId))
    const content: ContentBlock[] = [{ type: 'text', text: question.prompt }]
    for (const [index, image] of question.images.entries()) {
      if (question.images.length > 1) content.push({ type: 'text', text: `Image ${index + 1}:` })
      content.push({ type: 'image', attachment: image })
    }
    // Like a description, the question must not wait on a description of its own images.
    const nested = new Set([...this.describing.getStore() ?? [], ...keys])
    // When every route asked so far was slow, those not asked yet, often of the same provider, are likely no faster.
    const slow = this.speeds.size > 0 && [...this.speeds.values()].every(ms => ms >= MEANING_WAIT_MS)
    return this.race(routes, (route, signal, heard) => this.describing.run(nested, () =>
      this.streamText(route, content, question.maxTokens ?? this.config.maxTokens, signal, heard)), {
      signal: question.caller.signal, patienceMs: question.patienceMs ?? PATIENCE_MS,
      limitMs: question.limitMs ?? (slow ? SLOW_ANSWER_WAIT_MS : ANSWER_WAIT_MS),
    })
  }

  /** Whether a route lately had nothing to say about a picture. */
  private isAvoided(route: VisionRoute): boolean {
    return (this.avoided.get(routeKey(route)) ?? 0) > Date.now()
  }

  /** Note that a route takes at least this long. */
  private slower(route: VisionRoute, atLeastMs: number): void {
    this.speeds.set(routeKey(route), Math.max(this.speeds.get(routeKey(route)) ?? 0, atLeastMs))
  }

  /** Stop the descriptions that are still being finished in the background. */
  close(): void {
    for (const stop of this.finishing) stop()
    this.finishing.clear()
  }

  /** Routes that lately had nothing to say come last, the others as they were given, those known to be fast before slow ones. */
  private bySpeed(routes: readonly VisionRoute[]): VisionRoute[] {
    const avoided = (route: VisionRoute): number => this.isAvoided(route) ? 1 : 0
    const [first, ...rest] = routes
    // A route nobody has timed yet counts as one that is just fast enough, so it gets its try.
    const pace = (route: VisionRoute): number => this.speeds.get(routeKey(route)) ?? PATIENCE_MS
    const ordered = first === undefined ? [] : [first, ...rest.toSorted((a, b) => pace(a) - pace(b))]
    if (first !== undefined && pace(first) > PATIENCE_MS) ordered.sort((a, b) => pace(a) - pace(b))
    return ordered.toSorted((a, b) => avoided(a) - avoided(b)).slice(0, MAX_ROUTES_PER_IMAGE)
  }

  /**
   * Ask the first route, and the next ones beside it when it takes long or fails; the first answer wins. One slow
   * provider then costs a few seconds instead of minutes.
   */
  private async race(
    given: readonly VisionRoute[],
    run: (route: VisionRoute, signal: AbortSignal, heard: (text: string) => void) => Promise<string>,
    limits: RaceLimits,
  ): Promise<RaceResult> {
    limits.signal?.throwIfAborted()
    const routes = this.bySpeed(given)
    const live = new Map<VisionRoute, { readonly stop: AbortController; text: string }>()
    const stopAll = (): void => { for (const { stop } of live.values()) stop.abort() }
    const { promise, resolve, reject } = Promise.withResolvers<RaceResult>()
    let next = 0, over = false, waiting = true, finishing = false, longest = 0
    // The one a person or the caller chose, else the first found, whatever its speed.
    const best = given[0]
    const failed = new Set<VisionRoute>()
    let company: ReturnType<typeof setTimeout> | undefined
    const settle = (result: RaceResult): void => {
      waiting = false
      clearTimeout(company)
      resolve(result)
    }
    /** Give what is still running its time in the background. */
    const finishLater = (): void => {
      if (finishing) return
      finishing = true
      const stop = (): void => {
        over = true
        clearTimeout(end)
        this.finishing.delete(stop)
        stopAll()
        if (longest === 0) limits.lost?.()
      }
      const end = setTimeout(stop, FINISH_MS)
      end.unref()
      this.finishing.add(stop)
    }
    const start = (): void => {
      clearTimeout(company)
      const route = waiting ? routes[next] : undefined
      if (route === undefined) {
        if (live.size > 0) return
        if (waiting) settle({})
        else if (longest === 0) limits.lost?.()
        return
      }
      next += 1
      launch(route)
      // A route that is writing already is no slow one; a second answer would only cost.
      if (next < routes.length) {
        company = setTimeout(() => {
          if (![...live.values()].some(({ text }) => text !== '')) start()
        }, limits.patienceMs)
      }
    }
    const launch = (route: VisionRoute): void => {
      const one = { stop: new AbortController(), text: '' }, began = Date.now()
      live.set(route, one)
      run(route, one.stop.signal, (text) => { one.text = text }).then((text) => {
        live.delete(route)
        if (over) return
        if (text === '') {
          this.avoid(route)
          start()
          return
        }
        const took = Date.now() - began, before = this.speeds.get(routeKey(route))
        this.speeds.set(routeKey(route), before === undefined ? took : (before + took) / 2)
        // Whoever was asked earlier and is still thinking is slower than that.
        for (const other of live.keys()) this.slower(other, Math.max(took, limits.patienceMs) * 2)
        if (waiting) settle({ answer: { text, route } })
        else if (route === best || text.length > longest) limits.later?.({ text, route })
        longest = Math.max(longest, text.length)
        if (limits.later === undefined || route === best || best === undefined || failed.has(best) || this.isAvoided(best)) {
          over = true
          stopAll()
          return
        }
        // The route of first choice may see more than a quick one: it finishes, and its answer takes the place of this one.
        for (const [other, { stop }] of live) if (other !== best) stop.abort()
        if (!live.has(best)) launch(best)
        finishLater()
      }, (error: unknown) => {
        live.delete(route)
        if (over || one.stop.signal.aborted) return
        failed.add(route)
        this.warn(`vision bridge: ${routeKey(route)} could not describe an image: ${error instanceof Error ? error.message : String(error)}`)
        start()
      })
    }
    const cancelled = (): void => {
      over = true
      waiting = false
      clearTimeout(company)
      stopAll()
      reject(limits.signal?.reason)
    }
    limits.signal?.addEventListener('abort', cancelled, { once: true })
    const limit = setTimeout(() => {
      const furthest = [...live].toSorted(([, a], [, b]) => b.text.length - a.text.length)[0]
      for (const route of live.keys()) this.slower(route, limits.limitMs)
      if (limits.later === undefined) {
        over = true
        stopAll()
      } else {
        finishLater()
      }
      const part = furthest?.[1].text.trim() ?? ''
      settle({
        late: true,
        ...furthest === undefined || part.length < LEAST_PART ? {} : { answer: { text: `${part} [\u2026]`, route: furthest[0], partial: true } },
      })
    }, limits.limitMs)
    start()
    try {
      return await promise
    } finally {
      clearTimeout(limit)
      // From here on the work goes on without the request that asked for it.
      limits.signal?.removeEventListener('abort', cancelled)
    }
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
    if (view !== undefined) return { text: await this.withPalette(image, view.text), fromVision: view.partial !== true }
    const nested = new Set([...this.describing.getStore() ?? [], key])
    const { answer, late } = await this.race(await this.candidates(request), (route, signal, heard) =>
      this.describing.run(nested, () => this.describeWith(route, image, signal, heard)), {
      signal: request.signal, patienceMs: PATIENCE_MS, limitMs: DESCRIPTION_WAIT_MS,
      later: (whole) => { void this.replace(image, whole.text) },
      // Nothing will take the place of what was used meanwhile, so the next request asks again.
      lost: () => { this.cache.delete(key) },
    })
    if (answer !== undefined && late !== true) return { text: await this.withPalette(image, answer.text), fromVision: true }
    if (late === true) {
      const local = this.config.ocr ? await this.page(image, request.signal) : undefined
      const texts = local === undefined || local === '' ? '' : `\nText read on this computer: ${local}`
      return { text: await this.withPalette(image, `${answer === undefined ? PICTURE_LATE : `${PART_INTRO}\n${answer.text}`}${texts}`), fromVision: false }
    }
    const read = this.config.ocr ? await this.readLocally(image, request.signal) : undefined
    return read === undefined ? undefined : { text: read, fromVision: false }
  }

  /** Put the whole description, which came after the wait, in the place of what was used meanwhile. */
  private async replace(image: ImageAttachmentRef, text: string): Promise<void> {
    const key = String(image.attachmentId), whole = await this.withPalette(image, text)
    this.cache.set(key, Promise.resolve(whole))
    await this.keep(key, whole)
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

  private describeWith(route: VisionRoute, image: ImageAttachmentRef, signal: AbortSignal, heard: (text: string) => void): Promise<string> {
    const content: ContentBlock[] = [{ type: 'text', text: descriptionPrompt(image) }, { type: 'image', attachment: image }]
    return this.streamText(route, content, this.config.maxTokens, signal, heard)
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

  private async streamText(
    route: VisionRoute, content: ContentBlock[], maxTokens: number, signal: AbortSignal, heard: (text: string) => void,
  ): Promise<string> {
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
      signal,
    })) {
      if (chunk.type === 'text-delta') {
        text += chunk.text
        heard(text)
      } else if (chunk.type === 'finish' && (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted')) {
        throw /* plain-error: Internal stream finish failure caught by route fallback loop. */ new Error(
          chunk.reason.failure.message,
        )
      }
    }
    return text.trim()
  }
}
