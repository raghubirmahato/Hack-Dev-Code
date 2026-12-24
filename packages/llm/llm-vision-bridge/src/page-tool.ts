/**
 * `view_page`: a model sees the web page it made, on a computer and on a phone, together with what went wrong in it, in
 * one call and without installing a browser driver or leaving files behind.
 * @module @hackdevcode/dsh-llm-vision-bridge/page-tool
 */
import { basename } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Context } from '@hackdevcode/cordis'
import type { AttachmentId, ImageAttachmentRef } from '@hackdevcode/dsh-attachment'
import { brandString } from '@hackdevcode/dsh-brand'
import { FsError } from '@hackdevcode/dsh-fs'
import type { ContentBlock } from '@hackdevcode/dsh-llm'
import { defineTool, ToolArgsError, ToolContextUnavailableError, type ToolExecution } from '@hackdevcode/dsh-tools'
import type { VisionDescriber } from './describer.ts'
import { DEFAULT_SCREENS, MAX_TILES, TILE_HEIGHT, viewPage, type PagePictures, type PageScreen, type PageView } from './page.ts'

/** Most widths one call looks at. */
const MAX_WIDTHS = 3

/** The choices of `pictures`. */
const PICTURES = ['page', 'screen', 'none'] as const satisfies readonly PagePictures[]

/** Hosts of this computer; other addresses belong to the browser tools. */
const LOCAL_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]'])

/**
 * The address of a page on this computer's own server.
 * @param page - what the caller named.
 * @returns the address, or undefined when it names a file.
 * @throws ToolArgsError for an address on another computer.
 */
export function localAddress(page: string): string | undefined {
  if (!/^https?:\/\//iu.test(page)) return undefined
  const url = URL.canParse(page) ? new URL(page) : undefined
  if (url === undefined || !(LOCAL_HOSTS.has(url.hostname) || url.hostname.endsWith('.localhost'))) {
    throw new ToolArgsError(['page must be a file or an address on this computer (localhost); use the browser tools for other websites'])
  }
  return url.href
}

/**
 * The screens for a list of widths.
 * @param widths - widths in pixels; the default screens when omitted.
 * @returns one screen per width.
 */
export function screensFor(widths: readonly number[] | undefined): readonly PageScreen[] {
  if (widths === undefined || widths.length === 0) return DEFAULT_SCREENS
  if (widths.length > MAX_WIDTHS || widths.some(width => width < 240 || width > 2_560)) {
    throw new ToolArgsError([`widths takes 1 to ${String(MAX_WIDTHS)} widths from 240 to 2560 pixels`])
  }
  return widths.map(width => ({ name: `${String(width)} px`, width, height: width < 600 ? 844 : 800 }))
}

/**
 * What a view says in words.
 * @param view - one screen.
 * @param before - the screen described before it, whose script result need not be repeated.
 * @returns lines for the model.
 */
export function describeView(view: PageView, before?: PageView): string {
  const cut = view.shown >= MAX_TILES * TILE_HEIGHT && view.pageHeight > view.shown
  return [
    `${view.screen.name} (${String(view.screen.width)}x${String(view.screen.height)}): the page is ${String(view.pageHeight)} px high`
    + (cut ? `; the picture ends at ${String(view.shown)} px.` : '.'),
    ...view.result === undefined ? [] : [view.result === before?.result ? 'Script result: the same.' : `Script result: ${view.result.slice(0, 3_000)}`],
    ...view.tooWide.map(one => `Wider than the screen: ${one}`),
    ...view.problems.map(one => `Problem: ${one}`),
    ...view.tooWide.length + view.problems.length === 0 ? ['Nothing sticks out, and there were no errors.'] : [],
  ].join('\n')
}

/**
 * Register `view_page` while the attachment store and filesystem are mounted.
 * @param ctx - registration scope with `tools`, `fs` and `attachments`.
 * @param describer - remembers the pictures, so a text-only model can ask about them.
 * @param look - opens the page; replaceable in tests.
 */
export function applyPageTool(
  ctx: Context, describer: Pick<VisionDescriber, 'remember'>, look: typeof viewPage = viewPage,
): void {
  /** The address of the page, after the filesystem agreed that the caller may read it. */
  async function addressOf(page: string, exec: ToolExecution): Promise<string> {
    const address = localAddress(page)
    if (address !== undefined) return address
    const workingDirectory = ctx.get('workingDirectory')
    const cwd = exec.agent === undefined || workingDirectory === undefined
      ? undefined
      : await workingDirectory.ensure(exec.agent, exec.signal)
    const target = await ctx.fs.resolve(page, { ...cwd === undefined ? {} : { cwd }, signal: exec.signal })
    const info = await ctx.fs.stat(target, exec.signal)
    if (info === undefined) throw new FsError(`cannot view "${target.displayPath}": not found`, 'FS_NOT_FOUND')
    if (info.type !== 'file') throw new FsError(`cannot view "${target.displayPath}": not a regular file`, 'FS_NOT_REGULAR_FILE')
    return pathToFileURL(ctx.fs.processPath(target)).href
  }

  ctx.tools.register(defineTool({
    name: 'view_page',
    description: 'See a web page you made (an HTML file or a localhost address) as pictures at desktop and phone width, with its '
      + 'script errors, files that did not load and anything wider than the screen. Uses an invisible browser of this computer: '
      + 'install nothing and write no screenshot scripts. Pass script to try the page in the same call (type into a filter, submit '
      + 'a form) and get back what it returns.',
    parameters: {
      page: { type: 'string', required: true, description: 'Path of an HTML file, or an address on localhost.' },
      widths: { type: 'array', items: { type: 'integer' }, description: 'Screen widths in pixels; default 1280 and 390.' },
      script: { type: 'string', description: 'JavaScript to run in the loaded page on each screen; its last value is returned, await works.' },
      pictures: {
        type: 'string', enum: PICTURES,
        description: 'page shows the whole page, column after column (default); screen the visible part (default with script); none.',
      },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          screens: {
            type: 'array', required: true,
            items: {
              type: 'object', additionalProperties: false,
              properties: {
                text: { type: 'string', required: true },
                images: {
                  type: 'array', required: true,
                  items: {
                    type: 'object', additionalProperties: false,
                    properties: {
                      attachmentId: { type: 'string', required: true },
                      bytes: { type: 'integer', required: true },
                      width: { type: 'integer', required: true },
                      height: { type: 'integer', required: true },
                    },
                  },
                },
              },
            },
          },
        },
      },
      render: (_args, value): ContentBlock[] => value.screens.flatMap((screen): ContentBlock[] => [
        { type: 'text', text: screen.text },
        ...screen.images.map((image): ContentBlock => ({ type: 'image', attachment: {
          attachmentId: brandString<AttachmentId>(image.attachmentId), mediaType: 'image/png', bytes: image.bytes, width: image.width, height: image.height,
        } })),
      ]),
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const page = args.page.trim()
      if (page === '') throw new ToolArgsError(['page must name an HTML file or a localhost address'])
      const screens = screensFor(args.widths)
      const attachments = ctx.get('attachments')
      if (attachments === undefined) throw new ToolContextUnavailableError('no attachment service is mounted, so pictures cannot be shown')
      const address = await addressOf(page, exec)
      const views = await look(address, screens, {
        ...args.script === undefined ? {} : { script: args.script },
        pictures: args.pictures ?? (args.script === undefined ? 'page' : 'screen'),
        signal: exec.signal,
      })
      const seen: { text: string; images: Pick<ImageAttachmentRef, 'attachmentId' | 'bytes' | 'width' | 'height'>[] }[] = []
      for (const [at, view] of views.entries()) {
        const images = []
        for (const [index, data] of view.pictures.entries()) {
          const ref = await attachments.saveImage({ data, mediaType: 'image/png', name: `${basename(page)}-${view.screen.name}-${String(index + 1)}.png` })
          describer.remember(ref)
          images.push({ attachmentId: ref.attachmentId, bytes: ref.bytes, width: ref.width, height: ref.height })
        }
        seen.push({ text: describeView(view, views[at - 1]), images })
      }
      return { screens: seen }
    },
    presentCall: args => ({ card: 'generic', title: `View page ${args.page}`, kind: 'read', ...localOrFile(args.page) }),
  }))
}

/** The file a call opens, for the card that shows it. */
function localOrFile(page: string): { locations?: { path: string }[] } {
  return /^https?:\/\//iu.test(page) ? {} : { locations: [{ path: page }] }
}
