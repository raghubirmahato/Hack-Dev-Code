/**
 * Vision bridge: gives text-only models sight. When a request with images goes to a model that accepts text only,
 * the LLM runtime asks this plugin to describe each image; it asks a vision-capable model the installation already
 * has, and the text-only model receives that description in place of the image.
 * @module @hackdevcode/dsh-llm-vision-bridge
 */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context, Volatile } from '@hackdevcode/cordis'
import z from '@hackdevcode/schemastery'
import type {} from '@hackdevcode/dsh-attachment'
import { resolveDshHome } from '@hackdevcode/dsh-home-paths'
import type {} from '@hackdevcode/dsh-settings'
import type {} from '@hackdevcode/dsh-skill'
import { changedRegion, formatPalette, measureImage, rasterOf } from './analysis.ts'
import { DESCRIPTION_PROMPT, VisionDescriber, type DescriberSettings } from './describer.ts'
import { formatPage, MAX_OCR_CHARS, recognizePage, type OcrPage } from './ocr.ts'
import { readCarefully } from './reading.ts'
import { SKILL_CONTENT, SKILL_DESCRIPTION, SKILL_NAME, SKILL_WHEN_TO_USE } from './skill.ts'
import { FileDescriptionStore, type DescriptionStore } from './store.ts'
import { MEANING_PROMPT } from './screen.ts'
import { screenStructure } from './structure.ts'
import { applyPageTool } from './page-tool.ts'
import { applyVisionTools } from './tools.ts'
import { WindowsOcrWorker } from './windows-ocr.ts'

export { compareImages, formatComparison, formatMeasurement, measureImage } from './analysis.ts'
export type { ImageComparison, ImageMeasurement } from './analysis.ts'
export { imageHandle, VisionDescriber } from './describer.ts'
export type { VisionAnswer, VisionQuestion, VisionRoute } from './describer.ts'
export { COMPARE_FOCUS_VALUES, FOCUS_PROMPTS, FOCUS_VALUES } from './tools.ts'

declare module '@hackdevcode/dsh-llm/types' {
  interface LlmRequestPurposeMap {
    /** A vision model describing one image for a text-only model. */
    'image-description': true
  }
}

export const name = 'llm-vision-bridge'
export const inject = ['llm']

/**
 * Which vision model describes images, and how much it may write. The route, automatic selection and OCR switches
 * are live settings: Settings → Models changes them without a restart.
 */
export interface Config {
  /** Provider route of the vision model; with `model`, it is tried first. Empty for none. */
  provider: Volatile<string>
  /** Exact vision model id on `provider`. Empty for none. */
  model: Volatile<string>
  /** Look through the installed providers for a model that accepts images when no route is configured or it fails. */
  autoSelect: Volatile<boolean>
  /** Most tokens one description may use. */
  maxTokens: number
  /** Read the image's text on this machine with OCR when no vision model can describe it. */
  ocr: Volatile<boolean>
  /**
   * Directory that keeps vision model descriptions across restarts; empty uses `vision-descriptions` in the Hack Dev
   * Code home, and `off` keeps them in memory only.
   */
  descriptionDir: string
}

/** Schema of {@link Config}; profiles and settings give plain values, and the live fields arrive as volatile references. */
export const Config = z.object({
  provider: z.string().default('').volatile()
    .description('Provider route of the vision model that describes images for text-only models; empty for none.'),
  model: z.string().default('').volatile().description('Exact vision model id on that provider; empty for none.'),
  autoSelect: z.boolean().default(true).volatile()
    .description('Find a model that accepts images among the installed providers when none is configured or it fails.'),
  maxTokens: z.number().min(64).max(4096).default(1200).description('Most tokens one image description may use.'),
  ocr: z.boolean().default(true).volatile()
    .description('Read the image\'s text on this computer with OCR (Windows OCR, or tesseract on Linux and macOS) when no vision model can describe it.'),
  descriptionDir: z.string().default('')
    .description('Directory that keeps image descriptions across restarts; empty uses vision-descriptions in the Hack Dev Code home, off keeps them in memory only.'),
})

/**
 * The describer's view of the configuration, read again on every image so a changed setting applies to the next one.
 * @param config - the plugin configuration.
 * @returns live settings.
 */
function liveSettings(config: Config): DescriberSettings {
  return {
    get provider() { return config.provider.get() || undefined },
    get model() { return config.model.get() || undefined },
    get autoSelect() { return config.autoSelect.get() },
    get ocr() { return config.ocr.get() },
    maxTokens: config.maxTokens,
  }
}

/** Structural face of `@hackdevcode/dsh-media-cache` consumed optionally without a hard dependency. */
interface OptionalMediaCache {
  get<T>(contentHash: string, kind: string, pipelineVersion: string): Promise<T | undefined>
  set(contentHash: string, kind: string, pipelineVersion: string, value: unknown): Promise<void>
  getOrComputeFile<T>(
    filePath: string,
    kind: string,
    pipelineVersion: string,
    compute: () => Promise<T>,
  ): Promise<T>
}

/** Pipeline version key for cached image descriptions in `mediaCache`. */
export const DESCRIPTION_PIPELINE_VERSION = `vision-desc:${createHash('sha256').update(DESCRIPTION_PROMPT + MEANING_PROMPT).digest('hex').slice(0, 16)}`

/** Readings kept for finding shapes. */
const MAX_PAGES = 8

/** Pipeline version key for cached OCR results in `mediaCache`. */
export const OCR_PIPELINE_VERSION = `ocr:${process.platform}:v2`

/** Optional deterministic test seams accepted by {@link apply}. */
export interface VisionBridgeInternals {
  /** Override local OCR execution for deterministic cache and fallback tests. */
  readonly recognizeText?: (path: string, signal?: AbortSignal) => Promise<string | undefined>
}

/**
 * Register the describer for as long as this plugin runs.
 * @param ctx - plugin context with the LLM runtime.
 * @param config - the configured route and limits.
 * @param internals - optional test seams for local OCR.
 */
export function apply(ctx: Context, config: Config, internals: VisionBridgeInternals = {}): void {
  const directory = config.descriptionDir
  let fileStore: FileDescriptionStore | undefined
  if (directory !== 'off') {
    const resolvedDir = directory === '' ? join(resolveDshHome(), 'vision-descriptions') : directory
    fileStore = new FileDescriptionStore(resolvedDir, DESCRIPTION_PROMPT + MEANING_PROMPT)
  }
  const mediaCache = (): OptionalMediaCache | undefined =>
    (ctx.get as (name: string) => unknown)('mediaCache') as OptionalMediaCache | undefined
  const store: DescriptionStore | undefined = fileStore === undefined
    ? {
      read: async attachmentId => mediaCache()?.get<string>(attachmentId, 'image_description', DESCRIPTION_PIPELINE_VERSION),
      write: async (attachmentId, text) => { await mediaCache()?.set(attachmentId, 'image_description', DESCRIPTION_PIPELINE_VERSION, text) },
    }
    : {
      read: async (attachmentId) => {
        try {
          const cached = await mediaCache()?.get<string>(attachmentId, 'image_description', DESCRIPTION_PIPELINE_VERSION)
          if (cached !== undefined) return cached
        } catch (error) {
          ctx.logger.warn(`vision bridge: mediaCache read skipped: ${error instanceof Error ? error.message : String(error)}`)
        }
        const fromDisk = await fileStore.read(attachmentId)
        if (fromDisk !== undefined) {
          try {
            await mediaCache()?.set(attachmentId, 'image_description', DESCRIPTION_PIPELINE_VERSION, fromDisk)
          } catch (error) {
            ctx.logger.warn(`vision bridge: mediaCache backfill skipped: ${error instanceof Error ? error.message : String(error)}`)
          }
        }
        return fromDisk
      },
      write: async (attachmentId, text) => {
        const results = await Promise.allSettled([
          fileStore.write(attachmentId, text),
          mediaCache()?.set(attachmentId, 'image_description', DESCRIPTION_PIPELINE_VERSION, text),
        ])
        for (const result of results) {
          if (result.status === 'rejected') {
            ctx.logger.warn(`vision bridge: description cache write failed: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`)
          }
        }
      },
      readSeen: () => fileStore.readSeen(),
      writeSeen: images => fileStore.writeSeen(images),
    }
  // One reused OCR process on Windows, stopped with the plugin; started only when an image is first read.
  const windows = internals.recognizeText === undefined && process.platform === 'win32' ? new WindowsOcrWorker() : undefined
  if (windows !== undefined) ctx.effect(() => () => { windows.dispose() }, 'llm-vision-bridge.windowsOcr')
  // The shapes of a screen are found around the same texts, so the last readings are kept.
  const pages = new Map<string, Promise<OcrPage | undefined>>()
  const readPage = (path: string, signal?: AbortSignal): Promise<OcrPage | undefined> => {
    let page = pages.get(path)
    if (page === undefined) {
      page = readCarefully(path, file => recognizePage(file, signal, process.platform, undefined, windows))
      pages.set(path, page)
      page.catch(() => { pages.delete(path) })
      const oldest = pages.keys().next().value
      if (pages.size > MAX_PAGES && oldest !== undefined) pages.delete(oldest)
    }
    return page
  }
  const readText = (path: string, signal?: AbortSignal): Promise<string | undefined> => {
    signal?.throwIfAborted()
    const cache = mediaCache()
    const compute = async (): Promise<string | undefined> => {
      if (internals.recognizeText !== undefined) return await internals.recognizeText(path, signal)
      const page = await readPage(path, signal)
      return page === undefined ? undefined : formatPage(page).slice(0, MAX_OCR_CHARS)
    }
    return cache === undefined ? compute() : cache.getOrComputeFile(path, 'ocr_text', OCR_PIPELINE_VERSION, compute)
  }
  const describer = new VisionDescriber(ctx.llm, liveSettings(config), (message) => { ctx.logger.warn(message) }, {
    // The attachment store is optional: without it there is no file to read and images keep their placeholder.
    imagePath: image => ctx.get('attachments')?.imageHostPath(image),
    readText,
    measure: async path => formatPalette(await measureImage(await readFile(path))),
    structure: async (path, signal) => {
      const page = internals.recognizeText === undefined ? await readPage(path, signal) : undefined
      return page === undefined ? undefined : screenStructure(await rasterOf(await readFile(path)), page)
    },
    changed: async (before, after) => changedRegion(...await Promise.all([readFile(before), readFile(after)])),
  }, store)
  ctx.effect(() => ctx.llm.registerImageDescriber(describer), 'llm-vision-bridge.describer')
  ctx.effect(() => () => { describer.close() }, 'llm-vision-bridge.background')
  // inspect_image and compare_images need files and stored images; they exist while both services are mounted.
  ctx.inject(['tools', 'fs', 'attachments'], (scope) => {
    applyVisionTools(scope, describer)
    applyPageTool(scope, describer)
  })
  // The skill's registration belongs to the scope, so it goes when the skill registry or this plugin does.
  ctx.inject(['skills'], (scope) => {
    scope.skills.register({ name: SKILL_NAME, description: SKILL_DESCRIPTION, whenToUse: SKILL_WHEN_TO_USE, content: SKILL_CONTENT, source: 'bundled' })
  })
  ctx.on('llm/adapters-updated', () => { describer.forgetRoutes() })
  ctx.on('llm/models-updated', () => { describer.forgetRoutes() })
  // Settings → Models has its own row for these settings, so no generic settings page is generated.
  ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
}
