/**
 * Vision bridge: gives text-only models sight. When a request with images goes to a model that accepts text only,
 * the LLM runtime asks this plugin to describe each image; it asks a vision-capable model the installation already
 * has, and the text-only model receives that description in place of the image.
 * @module @hackdevcode/dsh-llm-vision-bridge
 */
import { join } from 'node:path'
import type { Context } from '@hackdevcode/cordis'
import z from '@hackdevcode/schemastery'
import type {} from '@hackdevcode/dsh-attachment'
import { resolveDshHome } from '@hackdevcode/dsh-home-paths'
import { DESCRIPTION_PROMPT, VisionDescriber } from './describer.ts'
import { recognizeText } from './ocr.ts'
import { FileDescriptionStore } from './store.ts'
import { WindowsOcrWorker } from './windows-ocr.ts'

declare module '@hackdevcode/dsh-llm' {
  interface LlmRequestPurposeMap {
    /** A vision model describing one image for a text-only model. */
    'image-description': true
  }
}

export const name = 'llm-vision-bridge'
export const inject = ['llm']

/** Which vision model describes images, and how much it may write. */
export interface Config {
  /** Provider route of the vision model; with `model`, it is tried first. */
  provider?: string
  /** Exact vision model id on `provider`. */
  model?: string
  /** Look through the installed providers for a model that accepts images when no route is configured or it fails. */
  autoSelect: boolean
  /** Most tokens one description may use. */
  maxTokens: number
  /** Read the image's text on this machine with OCR when no vision model can describe it. */
  ocr: boolean
  /**
   * Directory that keeps vision model descriptions across restarts; empty uses `vision-descriptions` in the Hack Dev
   * Code home, and `off` keeps them in memory only.
   */
  descriptionDir?: string
}

export const Config: z<Config> = z.object({
  provider: z.string().description('Provider route of the vision model that describes images for text-only models.'),
  model: z.string().description('Exact vision model id on that provider.'),
  autoSelect: z.boolean().default(true)
    .description('Find a model that accepts images among the installed providers when none is configured or it fails.'),
  maxTokens: z.number().min(64).max(4096).default(900).description('Most tokens one image description may use.'),
  ocr: z.boolean().default(true)
    .description('Read the image\'s text on this computer with OCR (Windows OCR, or tesseract on Linux and macOS) when no vision model can describe it.'),
  descriptionDir: z.string().default('')
    .description('Directory that keeps image descriptions across restarts; empty uses vision-descriptions in the Hack Dev Code home, off keeps them in memory only.'),
})

/**
 * Register the describer for as long as this plugin runs.
 * @param ctx - plugin context with the LLM runtime.
 * @param config - the configured route and limits.
 */
export function apply(ctx: Context, config: Config): void {
  const directory = config.descriptionDir ?? ''
  const store = directory === 'off'
    ? undefined
    : new FileDescriptionStore(directory === '' ? join(resolveDshHome(), 'vision-descriptions') : directory, DESCRIPTION_PROMPT)
  // One reused OCR process on Windows, stopped with the plugin; started only when an image is first read.
  const windows = process.platform === 'win32' && config.ocr ? new WindowsOcrWorker() : undefined
  if (windows !== undefined) ctx.effect(() => () => { windows.dispose() }, 'llm-vision-bridge.windowsOcr')
  const describer = new VisionDescriber(ctx.llm, config, (message) => { ctx.logger.warn(message) }, {
    // The attachment store is optional: without it there is no file to read and images keep their placeholder.
    imagePath: image => ctx.get('attachments')?.imageHostPath(image),
    readText: (path, signal) => recognizeText(path, signal, process.platform, undefined, windows),
  }, store)
  ctx.effect(() => ctx.llm.registerImageDescriber(describer), 'llm-vision-bridge.describer')
  ctx.on('llm/adapters-updated', () => { describer.forgetRoutes() })
  ctx.on('llm/models-updated', () => { describer.forgetRoutes() })
}
