/**
 * `inspect_image` and `compare_images`: a model, text-only or not, asks a vision model a specific question about images
 * (a file, or an image it was already shown, named by its `sha256:` handle), zooms into a region, reads several video
 * frames together, or compares an attempt with a reference. Each answer comes with facts measured from the pixels on
 * this computer, so exact colours and a match score are known even when no vision route answers.
 * @module @hackdevcode/dsh-llm-vision-bridge/tools
 */
import { basename } from 'node:path'
import type { Context } from '@hackdevcode/cordis'
import type { ImageAttachmentRef, ImageMediaType } from '@hackdevcode/dsh-attachment'
import { FsError } from '@hackdevcode/dsh-fs'
import type {} from '@hackdevcode/dsh-llm'
import { defineTool, ToolArgsError, ToolContextUnavailableError, type GenericCallView, type ToolExecution } from '@hackdevcode/dsh-tools'
import type {} from '@hackdevcode/dsh-working-directory'
import {
  COMPARE_SIZE, compareImages, convertToPng, cropRegion, differenceImage, formatComparison, formatMeasurement, measureImage,
  type PixelRegion,
} from './analysis.ts'
import { detailSheet, findDetails, formatDetails } from './detail.ts'
import { compactPage, looksLikeCode, MIN_TEXT_LINES, textLines } from './screen.ts'
import { imageHandle, type VisionAnswer, type VisionDescriber, type VisionRoute } from './describer.ts'

/** What the answer should concentrate on. */
export const FOCUS_VALUES = ['general', 'ui', 'text', '3d', 'design', 'chart', 'motion', 'detail'] as const

/** One focus of {@link FOCUS_VALUES}. */
export type Focus = typeof FOCUS_VALUES[number]

/** What a comparison should concentrate on. */
export const COMPARE_FOCUS_VALUES = ['general', '3d', 'design', 'ui'] as const

/** One focus of {@link COMPARE_FOCUS_VALUES}. */
export type CompareFocus = typeof COMPARE_FOCUS_VALUES[number]

/** Most images one `inspect_image` call sends. */
export const MAX_INSPECTED_IMAGES = 8

/**
 * The instructions for each focus. Each asks for what a model that cannot see needs in order to act on or rebuild what
 * the image shows, with numbers rather than impressions.
 */
export const FOCUS_PROMPTS: Readonly<Record<Focus, string>> = {
  general: [
    'Describe the image for an assistant that cannot see it: what it is, every readable text verbatim, the layout with',
    'approximate pixel positions, the subjects with their colours and materials, and anything notable.',
  ].join(' '),
  ui: [
    'This is a screen. List every visible interactive element (buttons, links, fields with their contents, checkboxes,',
    'toggles, tabs, menus, list rows) as one line each: its kind, its label or text, its state (enabled, disabled,',
    'checked, selected, focused, expanded), and its approximate centre as (x, y) pixels and size. Then name the window',
    'or page, any open dialog, and any error, warning or progress indicator.',
  ].join(' '),
  text: [
    'Transcribe every readable text in the image verbatim, in reading order. Keep line breaks, indentation, code,',
    'numbers and punctuation exact; render tables as Markdown tables. Mark text you cannot read as [unreadable].',
  ].join(' '),
  '3d': [
    'Write a reproduction brief detailed enough to rebuild this scene in 3D software (such as Blender) so a render matches',
    'it as closely as possible. Use these sections, with numbers wherever possible:',
    '1. Scene: what it shows, the style (photoreal, stylized, product shot), and the aspect ratio.',
    '2. Objects: each object with its shape broken into simple forms (box, cylinder, sphere, torus, extrusion, curve),',
    'real-world size estimates in metres, proportions relative to each other, position (left/right, front/back, height',
    'above the ground) and rotation, bevels and fine geometric detail.',
    '3. Materials: per object, PBR values: base colour as #rrggbb, roughness 0-1, metallic 0-1, transmission, IOR,',
    'subsurface, emission, and textures or patterns (wood grain, fabric weave, scratches) with their scale.',
    '4. Lighting: each light with its type, direction as azimuth and elevation in degrees, colour temperature in K,',
    'relative intensity, size or softness of shadows; the environment or sky; reflections that reveal light sources.',
    '5. Camera: estimated focal length in mm (35 mm equivalent), height above the ground, distance to the subject, tilt',
    'and roll, depth of field and focus point, motion blur.',
    '6. Background and ground: colours, surfaces, horizon position.',
    '7. Finish: exposure, contrast, colour grade, bloom, grain, vignette, lens effects.',
    'Be specific; where you estimate, say so with a likely range.',
  ].join(' '),
  design: [
    'Write a design spec detailed enough to rebuild this page or interface in HTML and CSS so it looks the same:',
    '1. Overall: viewport size, background, the layout grid (columns, max content width, gutters).',
    '2. Each section from top to bottom: its position and size in pixels, background, contents and alignment.',
    '3. Typography: per text style, the likely font family (and a close free alternative), size in px, weight,',
    'line height, letter spacing, colour as #rrggbb, case.',
    '4. Colours: every distinct colour as #rrggbb with where it is used (text, accents, borders, buttons, hover-looking states).',
    '5. Components: buttons, cards, inputs, navigation, icons: padding, border width and colour, corner radius, shadow',
    '(offset, blur, colour), and their states.',
    '6. Images and illustrations: position, size, crop, and what they show.',
    '7. Spacing rhythm: the recurring gaps and paddings in px.',
  ].join(' '),
  chart: [
    'Read this chart or diagram exactly: its type, title, axes with their labels, units and ranges, the legend, and',
    'every series with its values as a Markdown table (estimate a value from the gridlines when it is not printed, and',
    'say it is estimated). For a diagram, list each node and each connection with its label and direction.',
  ].join(' '),
  motion: [
    'These images are frames of one video, in time order. Describe what happens across them: who or what moves, in',
    'which direction and how fast, what appears, disappears or changes between which frames, camera movement (pan,',
    'tilt, zoom, cut), on-screen text as it changes, and the sequence of actions or events. Refer to frames by number.',
  ].join(' '),
  detail: [
    'Image 1 is a whole picture. Image 2 is a sheet of small places in it, enlarged and numbered. For every number say in',
    'a few words what it is (a scratch, a screw, a stitch, a reflection, dust, a letter, ...) and to what it belongs.',
    'Group numbers that are the same thing. Then name anything among them that looks like a fault or does not belong.',
  ].join(' '),
}

/** The instructions for each comparison focus; image 1 is the reference and image 2 the candidate. */
export const COMPARE_PROMPTS: Readonly<Record<CompareFocus, string>> = {
  general: 'Image 1 is the reference and image 2 is an attempt to match it.',
  '3d': 'Image 1 is the reference and image 2 is a 3D render that tries to reproduce it exactly. Consider geometry and'
    + ' proportions, object placement, materials (colour, roughness, metalness, textures), lighting and shadows, camera'
    + ' angle and focal length, background and the finish.',
  design: 'Image 1 is the reference design and image 2 is a rebuilt page that tries to match it exactly. Consider layout'
    + ' and spacing in pixels, typography, colours, component styles, images and alignment.',
  ui: 'Image 1 is the expected screen and image 2 is the actual screen. Consider every element, its text, state and'
    + ' position, and anything present in one and missing in the other.',
}

/** Shared part of every comparison prompt. */
const COMPARE_INSTRUCTIONS = 'List the differences that matter most first, one per line, each with where it is, what'
  + ' the reference shows, what the attempt shows, and the concrete change that would fix it (with numbers: degrees,'
  + ' metres, pixels, #rrggbb colours, 0-1 material values). Then give an overall match score from 0 to 100 as'
  + ' "Score: N". Say what already matches in one short line.'

/** Most tokens an answer may use, by focus; the reproduction briefs need room. */
const FOCUS_TOKENS: Readonly<Record<Focus, number>> = {
  general: 1200, ui: 1600, text: 2400, '3d': 2400, design: 2400, chart: 1600, motion: 1600, detail: 2400,
}

/** Most tokens a comparison may use. */
const COMPARE_TOKENS = 1600

/** Supported image signatures; anything else Sharp decodes is converted to PNG. */
function sniff(data: Uint8Array): ImageMediaType | undefined {
  const ascii = (offset: number, text: string): boolean => {
    for (let index = 0; index < text.length; index += 1) {
      if (data[offset + index] !== text.charCodeAt(index)) return false
    }
    return true
  }
  if (data[0] === 0x89 && ascii(1, 'PNG')) return 'image/png'
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg'
  if (ascii(0, 'GIF87a') || ascii(0, 'GIF89a')) return 'image/gif'
  if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) return 'image/webp'
  return undefined
}

/** One image ready for a question: its stored reference, its bytes and how the caller named it. */
interface ResolvedImage {
  readonly ref: ImageAttachmentRef
  readonly data: Uint8Array
  readonly label: string
}

/** The calling Agent's route. */
function callerRoute(exec: ToolExecution): VisionRoute | undefined {
  const routed = exec.agent?.session.requestHeader()?.config
  const provider = routed?.provider ?? exec.agent?.options.provider
  const model = routed?.model ?? exec.agent?.options.model
  return provider === undefined || model === undefined ? undefined : { provider, model }
}

/**
 * Register the image tools while the attachment store and filesystem are mounted.
 * @param ctx - registration scope with `tools`, `fs` and `attachments`; disposing it removes the tools.
 * @param describer - the vision bridge's describer: its routes answer, and it knows the images models were shown.
 */
export function applyVisionTools(
  ctx: Context, describer: VisionDescriber,
): void {
  /** Read a file or find a shown image, and store it as an attachment the vision route can receive. */
  async function resolveImage(spec: string, exec: ToolExecution): Promise<ResolvedImage> {
    const attachments = ctx.get('attachments')
    if (attachments === undefined) throw new ToolContextUnavailableError('no attachment service is mounted, so images cannot be read')
    const trimmed = spec.trim()
    if (/^sha256:[0-9a-f]{16,64}$/iu.test(trimmed)) {
      const ref = await describer.find(trimmed)
      if (ref === undefined) {
        throw new ToolArgsError([`no image ${trimmed} is known; pass the image's file path instead`])
      }
      const stored = await attachments.readImage(ref, exec.signal)
      return { ref: stored.ref, data: stored.data, label: imageHandle(ref) }
    }
    const workingDirectory = ctx.get('workingDirectory')
    const cwd = exec.agent === undefined || workingDirectory === undefined
      ? undefined
      : await workingDirectory.ensure(exec.agent, exec.signal)
    const target = await ctx.fs.resolve(trimmed, { ...cwd === undefined ? {} : { cwd }, signal: exec.signal })
    const info = await ctx.fs.stat(target, exec.signal)
    if (info === undefined) {
      ctx.emit('fs/observed', target, { kind: 'absent' }, exec)
      throw new FsError(`cannot read "${target.displayPath}": not found`, 'FS_NOT_FOUND')
    }
    if (info.type !== 'file') throw new FsError(`cannot read "${target.displayPath}": not a regular file`, 'FS_NOT_REGULAR_FILE')
    const limits = attachments.imageLimits
    let data = await ctx.fs.readBytes(target, exec.signal, Math.min(limits.maxImageBytes, limits.maxMessageImageBytes))
    let mediaType = sniff(data)
    if (mediaType === undefined || !limits.mediaTypes.includes(mediaType)) {
      // TIFF, BMP, AVIF, SVG and other formats Sharp decodes are converted, so renders and exports can be read directly.
      try {
        data = await convertToPng(data)
      } catch (error) {
        throw new ToolArgsError([`cannot read "${target.displayPath}" as an image: ${error instanceof Error ? error.message : String(error)}`])
      }
      mediaType = 'image/png'
    }
    const ref = await attachments.saveImage({ data, mediaType, name: basename(target.displayPath) })
    ctx.emit('fs/observed', target, { kind: 'present', version: info.version }, exec)
    describer.remember(ref)
    return { ref, data, label: target.displayPath }
  }

  /** The caller's own route when it accepts images, so a vision model looks with its own eyes first. */
  async function preferredRoute(exec: ToolExecution, caller: VisionRoute): Promise<VisionRoute | undefined> {
    const llm = ctx.get('llm')
    if (llm === undefined) return undefined
    try {
      const info = await llm.resolveModelInfo(caller.provider, caller.model, exec.signal)
      return info.inputModalities?.includes('image') === true ? caller : undefined
    } catch (error) {
      // An unknown route is treated as text-only; the configured and discovered vision routes still answer.
      void error
      return undefined
    }
  }

  /** Measurements of each image, one block per image; an image Sharp cannot decode is skipped. */
  async function measurements(images: readonly ResolvedImage[]): Promise<string> {
    const blocks: string[] = []
    for (const [index, image] of images.entries()) {
      try {
        const measured = formatMeasurement(await measureImage(image.data))
        blocks.push(images.length === 1 ? measured : `Image ${index + 1}: ${measured}`)
      } catch (error) {
        blocks.push(`Image ${index + 1}: could not be measured (${error instanceof Error ? error.message : String(error)}).`)
      }
    }
    return blocks.join('\n')
  }

  ctx.tools.register(defineTool({
    name: 'inspect_image',
    description: 'Ask a vision model a specific question about images and get exact colours measured from the pixels. '
      + 'Pass image files, or the sha256: handle of an image you were already shown (a screenshot, a pasted picture, a '
      + 'read_video frame). Use focus 3d for a brief to rebuild a photo or render in 3D, design to rebuild a web page, '
      + 'ui for clickable elements with pixel positions, text to transcribe, chart for values, and motion with several '
      + 'video frames in order. Focus detail searches every pixel for small things (from 2 px), lists where they are and looks '
      + 'at them enlarged. Use region to zoom into one place. Works for text-only models.',
    parameters: {
      images: {
        type: 'array', required: true, items: { type: 'string' },
        description: `1 to ${MAX_INSPECTED_IMAGES} image file paths or sha256: handles, in the order the question refers to them.`,
      },
      question: {
        type: 'string',
        description: 'What to find out; the focus instructions apply when omitted. Ask everything you want to know in one '
          + 'call, as a numbered list: each call sends the images again.',
      },
      focus: { type: 'string', enum: FOCUS_VALUES, description: 'What the answer concentrates on; default general.' },
      region: {
        type: 'array', items: { type: 'integer' },
        description: 'Zoom into [x, y, width, height] in the first image\'s own pixels; only with one image.',
      },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          text: { type: 'string', required: true },
          images: { type: 'array', required: true, items: { type: 'string' }, description: 'The handle of each image sent.' },
          route: { type: 'string', description: 'The vision route that answered; absent when none did.' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const specs = args.images.map(spec => spec.trim()).filter(spec => spec !== '')
      const problems: string[] = []
      if (specs.length === 0) problems.push('images must name at least one image file or sha256: handle')
      if (specs.length > MAX_INSPECTED_IMAGES) problems.push(`images may name at most ${MAX_INSPECTED_IMAGES} images`)
      if (args.region !== undefined && (args.region.length !== 4 || (args.region[2] ?? 0) <= 0 || (args.region[3] ?? 0) <= 0)) {
        problems.push('region must be [x, y, width, height] with a positive width and height')
      }
      if (args.region !== undefined && specs.length > 1) problems.push('region works with one image only')
      if (args.focus === 'detail' && specs.length > 1) problems.push('focus detail works with one image only')
      if (problems.length > 0) throw new ToolArgsError(problems)
      const caller = callerRoute(exec)
      if (caller === undefined) throw new ToolContextUnavailableError('cannot inspect images: the current model route could not be resolved')
      const focus: Focus = args.focus ?? (specs.length > 1 && args.question === undefined ? 'motion' : 'general')

      let images: ResolvedImage[] = []
      for (const spec of specs) images.push(await resolveImage(spec, exec))
      let zoom = ''
      const [first] = images
      if (args.region !== undefined && first !== undefined) {
        const [x = 0, y = 0, width = 1, height = 1] = args.region
        const region: PixelRegion = { x, y, width, height }
        let cropped
        try {
          cropped = await cropRegion(first.data, region)
        } catch (error) {
          if (error instanceof RangeError) throw new ToolArgsError([error.message])
          throw error
        }
        const attachments = ctx.get('attachments')
        if (attachments === undefined) throw new ToolContextUnavailableError('no attachment service is mounted, so images cannot be read')
        const ref = await attachments.saveImage({ data: cropped.data, mediaType: 'image/png', name: `region-of-${basename(first.label)}.png` })
        describer.remember(ref)
        const r = cropped.region
        const scale = r.width / ref.width
        zoom = `Zoomed into ${r.x},${r.y} ${r.width}x${r.height} of ${imageHandle(first.ref)} ${first.label} (${first.ref.width}x${first.ref.height}), enlarged to `
          + `${ref.width}x${ref.height}; a position (x, y) in the answer is (${r.x} + x*${scale.toFixed(3)}, ${r.y} + y*${scale.toFixed(3)}) in the original.`
        images = [{ ref, data: cropped.data, label: `${imageHandle(ref)} (region of ${first.label})` }]
      }

      let found = ''
      const whole = images[0]
      if (focus === 'detail' && whole !== undefined) {
        const { details } = await findDetails(whole.data)
        found = details.length === 0
          ? 'Nothing small stands out from its surroundings.'
          : `Small things found by searching every pixel, positions in ${zoom === '' ? 'the image' : 'the enlarged region'}:\n${formatDetails(details)}`
        const attachments = ctx.get('attachments')
        if (details.length > 0 && attachments !== undefined) {
          const sheet = await detailSheet(whole.data, details)
          const ref = await attachments.saveImage({ data: sheet, mediaType: 'image/png', name: 'details.png' })
          describer.remember(ref)
          images = [whole, { ref, data: sheet, label: 'details, enlarged and numbered' }]
        }
      }

      const only = images.length === 1 ? images[0] : undefined
      const page = only === undefined ? '' : await describer.texts(only.ref, exec.signal)
      const readable = textLines(page).length >= MIN_TEXT_LINES
      const preferred = await preferredRoute(exec, caller)
      let answer: VisionAnswer | undefined
      // Printed text is read here in a moment and to the letter; only code and questions need a model.
      const local = focus === 'text' && args.question === undefined && readable && !looksLikeCode(page) ? page : undefined
      if (local === undefined && only !== undefined && args.question === undefined && (focus === 'ui' || focus === 'general')) {
        answer = await describer.view(only.ref, { ...caller, signal: exec.signal }, preferred)
      }
      const sizes = images.map((image, index) => `${images.length > 1 ? `image ${index + 1} ` : ''}${image.ref.width}x${image.ref.height} px`).join(', ')
      const prompt = [
        FOCUS_PROMPTS[focus],
        `Size: ${sizes}.`,
        ...args.question === undefined ? [] : [`Question to answer first: ${args.question}`],
        ...found === '' ? [] : [found],
        ...readable ? [`Texts read on this computer with their exact centres, for reference:\n${compactPage(page, true)}`] : [],
        'No preamble. Say "unreadable" or "not visible" rather than guessing.',
      ].join('\n')
      if (local === undefined) answer ??= await describer.ask({
        images: images.map(image => image.ref), prompt, maxTokens: FOCUS_TOKENS[focus],
        caller: { ...caller, signal: exec.signal },
        ...preferred === undefined ? {} : { preferred },
      })

      const handles = images.map(image => imageHandle(image.ref))
      const lines = [`Images: ${images.map((image, index) => `${index + 1}. ${handles[index]} ${image.label}`).join('; ')}`]
      if (zoom !== '') lines.push(zoom)
      if (found !== '') lines.push(found)
      if (local !== undefined) {
        lines.push('Text read on this computer, about 99% exact for printed text; pass a question to have a vision model look as well:', compactPage(local))
      } else if (answer !== undefined) {
        lines.push(`Answer from ${answer.route.provider}/${answer.route.model} (focus ${focus}):`, answer.text)
      } else {
        lines.push('No vision model could look at the images (none is configured, discovered or reachable); what this computer reads from the pixels is all there is.')
        const seen = only === undefined ? '' : await describer.glance(only.ref, exec.signal)
        if (seen !== '') lines.push(seen)
      }
      lines.push('Measured on this computer from the pixels (exact):', await measurements(found === '' ? images : images.slice(0, 1)))
      return {
        text: lines.join('\n'),
        images: handles,
        ...answer === undefined ? {} : { route: `${answer.route.provider}/${answer.route.model}` },
      }
    },
    presentCall(args): GenericCallView {
      const names = args.images.join(', ')
      return { card: 'generic', title: `Inspect image ${names}`, kind: 'read', locations: args.images.filter(spec => !spec.startsWith('sha256:')).map(path => ({ path })) }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'compare_images',
    description: 'Compare an attempt with a reference image: a measured match score (structure and colour, 0-100), '
      + 'the regions that differ, and a vision model\'s list of differences with the concrete fix for each. Use it in a '
      + 'loop when rebuilding a photo as a 3D render (focus 3d) or a design as a web page (focus design): render, '
      + 'compare, fix the largest difference, repeat until the score stops improving. Works for text-only models.',
    parameters: {
      reference: { type: 'string', required: true, description: 'The image to match: a file path or sha256: handle.' },
      candidate: { type: 'string', required: true, description: 'The attempt: a file path or sha256: handle.' },
      focus: { type: 'string', enum: COMPARE_FOCUS_VALUES, description: 'What kind of match matters; default general.' },
      question: { type: 'string', description: 'Something particular to check, answered first.' },
      resolution: {
        type: 'integer',
        description: 'Side in pixels both images are scaled to for the score, 32 to 1024; default 96. Raise it to catch small details.',
      },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          text: { type: 'string', required: true },
          score: { type: 'number', required: true, description: 'The measured overall match, 0 to 100.' },
          diff: { type: 'string', description: 'Handle of an image of the reference with the differing pixels in red.' },
          route: { type: 'string', description: 'The vision route that answered; absent when none did.' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const caller = callerRoute(exec)
      if (caller === undefined) throw new ToolContextUnavailableError('cannot compare images: the current model route could not be resolved')
      const focus: CompareFocus = args.focus ?? 'general'
      const reference = await resolveImage(args.reference, exec)
      const candidate = await resolveImage(args.candidate, exec)
      const resolution = args.resolution ?? COMPARE_SIZE
      let comparison: Awaited<ReturnType<typeof compareImages>>
      try {
        comparison = await compareImages(reference.data, candidate.data, resolution)
      } catch (error) {
        if (error instanceof RangeError) throw new ToolArgsError([error.message])
        throw error
      }
      // Where they differ, as a picture a model can open with inspect_image by its handle.
      const difference = await differenceImage(reference.data, candidate.data, resolution)
      const attachments = ctx.get('attachments')
      if (attachments === undefined) throw new ToolContextUnavailableError('no attachment service is mounted, so images cannot be read')
      const diff = await attachments.saveImage({ data: difference.data, mediaType: 'image/png', name: 'difference.png' })
      describer.remember(diff)
      const prompt = [
        COMPARE_PROMPTS[focus],
        ...args.question === undefined ? [] : [`Check first: ${args.question}`],
        COMPARE_INSTRUCTIONS,
      ].join('\n')
      const preferred = await preferredRoute(exec, caller)
      const answer = await describer.ask({
        images: [reference.ref, candidate.ref], prompt, maxTokens: COMPARE_TOKENS,
        caller: { ...caller, signal: exec.signal },
        ...preferred === undefined ? {} : { preferred },
      })
      const lines = [
        `Reference: ${imageHandle(reference.ref)} ${reference.label}; candidate: ${imageHandle(candidate.ref)} ${candidate.label}.`,
        formatComparison(comparison),
        `Compared at ${resolution}x${resolution}. Difference image: ${imageHandle(diff)} (${difference.width}x${difference.height}, the reference in grey with `
          + `differing pixels in red; ${difference.changed.toFixed(1)}% of pixels differ). Open it with inspect_image to see where.`,
      ]
      if (answer === undefined) {
        lines.push('No vision model could look at the images; only the measured scores and regions above are known.')
      } else {
        lines.push(`Differences from ${answer.route.provider}/${answer.route.model} (focus ${focus}):`, answer.text)
      }
      lines.push('Reference measured:', formatMeasurement(await measureImage(reference.data)))
      lines.push('Candidate measured:', formatMeasurement(await measureImage(candidate.data)))
      return {
        text: lines.join('\n'),
        score: Math.round(comparison.overall * 10) / 10,
        diff: imageHandle(diff),
        ...answer === undefined ? {} : { route: `${answer.route.provider}/${answer.route.model}` },
      }
    },
    presentCall(args): GenericCallView {
      return {
        card: 'generic', title: `Compare ${args.candidate} with ${args.reference}`, kind: 'read',
        locations: [args.reference, args.candidate].filter(spec => !spec.startsWith('sha256:')).map(path => ({ path })),
      }
    },
  }))
}
