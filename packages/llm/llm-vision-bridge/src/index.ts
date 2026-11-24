/**
 * Vision bridge: gives text-only models sight. When a request with images goes to a model that accepts text only,
 * the LLM runtime asks this plugin to describe each image; it asks a vision-capable model the installation already
 * has, and the text-only model receives that description in place of the image.
 * @module @hackdevcode/dsh-llm-vision-bridge
 */
import { join } from 'node:path'
import type { Context, Volatile } from '@hackdevcode/cordis'
import z from '@hackdevcode/schemastery'
import type {} from '@hackdevcode/dsh-attachment'
import { resolveDshHome } from '@hackdevcode/dsh-home-paths'
import type {} from '@hackdevcode/dsh-settings'
import type {} from '@hackdevcode/dsh-skill'
import { formatPalette, measureImage } from './analysis.ts'
import { DESCRIPTION_PROMPT, VisionDescriber, type DescriberSettings } from './describer.ts'
import { recognizeText } from './ocr.ts'
import { SKILL_CONTENT, SKILL_DESCRIPTION, SKILL_NAME, SKILL_WHEN_TO_USE } from './skill.ts'
import { FileDescriptionStore } from './store.ts'
import { applyVisionTools } from './tools.ts'
import { WindowsOcrWorker } from './windows-ocr.ts'

export { compareImages, formatComparison, formatMeasurement, measureImage } from './analysis.ts'
export type { ImageComparison, ImageMeasurement } from './analysis.ts'
export { imageHandle, VisionDescriber } from './describer.ts'
export type { VisionAnswer, VisionQuestion, VisionRoute } from './describer.ts'
export { COMPARE_FOCUS_VALUES, FOCUS_PROMPTS, FOCUS_VALUES } from './tools.ts'

declare module '@hackdevcode/dsh-llm' {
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

/**
 * Register the describer for as long as this plugin runs.
 * @param ctx - plugin context with the LLM runtime.
 * @param config - the configured route and limits.
 */
export function apply(ctx: Context, config: Config): void {
  const directory = config.descriptionDir
  const store = directory === 'off'
    ? undefined
    : new FileDescriptionStore(directory === '' ? join(resolveDshHome(), 'vision-descriptions') : directory, DESCRIPTION_PROMPT)
  // One reused OCR process on Windows, stopped with the plugin; started only when an image is first read.
  const windows = process.platform === 'win32' ? new WindowsOcrWorker() : undefined
  if (windows !== undefined) ctx.effect(() => () => { windows.dispose() }, 'llm-vision-bridge.windowsOcr')
  const readText = (path: string, signal?: AbortSignal): Promise<string | undefined> =>
    recognizeText(path, signal, process.platform, undefined, windows)
  const describer = new VisionDescriber(ctx.llm, liveSettings(config), (message) => { ctx.logger.warn(message) }, {
    // The attachment store is optional: without it there is no file to read and images keep their placeholder.
    imagePath: image => ctx.get('attachments')?.imageHostPath(image),
    readText,
    measure: async path => formatPalette(await measureImage(path)),
  }, store)
  ctx.effect(() => ctx.llm.registerImageDescriber(describer), 'llm-vision-bridge.describer')
  // inspect_image and compare_images need files and stored images; they exist while both services are mounted.
  ctx.inject(['tools', 'fs', 'attachments'], (scope) => { applyVisionTools(scope, describer, readText) })
  // The skill's registration belongs to the scope, so it goes when the skill registry or this plugin does.
  ctx.inject(['skills'], (scope) => {
    scope.skills.register({ name: SKILL_NAME, description: SKILL_DESCRIPTION, whenToUse: SKILL_WHEN_TO_USE, content: SKILL_CONTENT, source: 'bundled' })
  })
  ctx.on('llm/adapters-updated', () => { describer.forgetRoutes() })
  ctx.on('llm/models-updated', () => { describer.forgetRoutes() })
  // Settings → Models has its own row for these settings, so no generic settings page is generated.
  ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
}
