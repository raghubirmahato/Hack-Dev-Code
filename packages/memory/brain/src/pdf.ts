/**
 * Reads the text of a PDF page by page, with chapter titles from its outline.
 * @module @hackdevcode/dsh-brain/pdf
 */

import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { BrainError } from './errors.ts'
import type { Section } from './text.ts'

/** Pages read at the same time. */
const PARALLEL_PAGES = 8

/** Lines that repeat on this share of pages are headers and footers. */
const REPEATED = 0.3

/** What this module reads of a pdf.js text item. */
interface TextItem { readonly str: string; readonly transform: readonly number[]; readonly height: number; readonly width: number }

function textItems(items: readonly object[]): TextItem[] {
  return items.filter((item): item is TextItem => 'str' in item && 'transform' in item)
}

/** Put positioned text back into lines, joining words that were cut at a line end. */
function pageLines(items: readonly TextItem[]): string[] {
  const lines: string[] = []
  let line = '', y = Number.NaN, end = 0
  for (const item of items) {
    if (item.str === '') continue
    const x = item.transform[4] ?? 0, top = item.transform[5] ?? 0, size = Math.max(item.height, 6)
    if (Math.abs(top - y) > size * 0.5) {
      if (line.trim() !== '') lines.push(line.trimEnd())
      line = ''
    } else if (line !== '' && x - end > size * 0.18 && !line.endsWith(' ') && !item.str.startsWith(' ')) line += ' '
    line += item.str
    y = top
    end = x + item.width
  }
  if (line.trim() !== '') lines.push(line.trimEnd())
  return lines
}

/** A title without spacing and marks, which differ between the outline and the page. */
function squeeze(title: string): string {
  return title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}

/** Join lines into paragraphs: a line that ends mid-sentence goes on in the next one. */
function paragraphs(lines: readonly string[]): string {
  let out = ''
  for (const line of lines) {
    if (out === '') out = line
    else if (/\p{Ll}-$/u.test(out) && /^\p{Ll}/u.test(line)) out = `${out.slice(0, -1)}${line}`
    else if (/[\p{L}\p{N},;)]$/u.test(out) && /^[\p{Ll}(]/u.test(line)) out += ` ${line}`
    else out += `\n${line}`
  }
  return out
}

/** A PDF as text. */
export interface PdfText {
  readonly title: string
  readonly sections: Section[]
  readonly pages: number
  /** Pages without any text. */
  readonly emptyPages: number
}

/**
 * Read a PDF.
 * @param data - the file's bytes; they are handed over and must not be used afterwards.
 * @param signal - stops the reading.
 * @returns the title in its metadata, its sections, and how many pages hold no text (scanned pages).
 * @throws BrainError when the file is no PDF or needs a password.
 */
export async function readPdf(data: Uint8Array, signal?: AbortSignal): Promise<PdfText> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const root = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'))
  const task = pdfjs.getDocument({
    data, useSystemFonts: false, disableFontFace: true, verbosity: 0,
    cMapUrl: `${join(root, 'cmaps')}/`, cMapPacked: true, standardFontDataUrl: `${join(root, 'standard_fonts')}/`,
  })
  let doc: Awaited<typeof task.promise>
  try {
    doc = await task.promise
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new BrainError(/password/iu.test(reason) ? 'This PDF is protected by a password; save a copy without it first.' : `This PDF cannot be read: ${reason}`,
      'BRAIN_SOURCE_UNREADABLE', { cause: error })
  }
  try {
    const pages: string[][] = new Array<string[]>(doc.numPages).fill([])
    let next = 1
    await Promise.all(Array.from({ length: PARALLEL_PAGES }, async () => {
      for (let number = next++; number <= doc.numPages; number = next++) {
        signal?.throwIfAborted()
        const page = await doc.getPage(number)
        const content = await page.getTextContent()
        pages[number - 1] = pageLines(textItems(content.items))
        page.cleanup()
      }
    }))
    // Running heads and page numbers repeat at the top and bottom of pages.
    const edges = new Map<string, number>()
    const shape = (line: string): string => line.replace(/\d+/gu, '#').trim()
    for (const lines of pages) {
      for (const line of new Set([lines[0], lines.at(-1)])) {
        if (line !== undefined) edges.set(shape(line), (edges.get(shape(line)) ?? 0) + 1)
      }
    }
    const furniture = (line: string | undefined): boolean => line !== undefined
      && (/^[\divxlc]+$/iu.test(line.trim()) || (pages.length > 5 && (edges.get(shape(line)) ?? 0) > pages.length * REPEATED))
    const chapters = await outline(doc)
    const sections: Section[] = []
    let heading = '', emptyPages = 0
    for (const [i, all] of pages.entries()) {
      const lines = [...all]
      if (furniture(lines[0])) lines.shift()
      if (furniture(lines.at(-1))) lines.pop()
      if (lines.length === 0) emptyPages += 1
      const locator = `page ${String(i + 1)}`
      const starts = [...chapters.get(i + 1) ?? []]
      let from = 0
      const push = (to: number): void => {
        if (to > from) sections.push({ heading, locator, text: paragraphs(lines.slice(from, to)) })
        from = to
      }
      for (const [at, line] of lines.entries()) {
        const next = starts.findIndex(start => squeeze(line) !== '' && squeeze(start.title).startsWith(squeeze(line)))
        if (next < 0) continue
        push(at)
        heading = starts[next]?.label ?? heading
        starts.splice(0, next + 1)
      }
      push(lines.length)
      // A title that is drawn as a picture is not among the lines.
      heading = starts.at(-1)?.label ?? heading
    }
    const { info } = await doc.getMetadata()
    const title = 'Title' in info && typeof info.Title === 'string' ? info.Title.trim() : ''
    return { title, sections, pages: doc.numPages, emptyPages }
  } finally {
    await task.destroy()
  }

  /** The outline entries that start on each page. */
  async function outline(document: typeof doc): Promise<Map<number, { title: string; label: string }[]>> {
    const found = new Map<number, { title: string; label: string }[]>()
    type Entries = Awaited<ReturnType<typeof document.getOutline>>
    const walk = async (items: Entries, above: string): Promise<void> => {
      for (const item of items) {
        const label = above === '' ? item.title.trim() : `${above} > ${item.title.trim()}`
        const page = await startPage(document, item.dest)
        if (page !== undefined) found.set(page, [...found.get(page) ?? [], { title: item.title, label }])
        await walk(item.items as Entries, item.title.trim())
      }
    }
    // pdf.js declares an array but answers null for a document without an outline.
    // pdf.js answers null for a document without an outline, whatever its types say.
    const entries: unknown = await document.getOutline()
    if (Array.isArray(entries)) await walk(entries as Entries, '')
    return found
  }
}

/** The page an outline entry starts on, from 1; undefined for one that points nowhere, which only costs a chapter title. */
async function startPage(document: PDFDocumentProxy, dest: unknown): Promise<number | undefined> {
  const target: unknown = typeof dest === 'string' ? await document.getDestination(dest).catch(() => undefined) : dest
  const ref: unknown = Array.isArray(target) ? target[0] : undefined
  if (typeof ref !== 'object' || ref === null || !('num' in ref) || !('gen' in ref)) return undefined
  if (typeof ref.num !== 'number' || typeof ref.gen !== 'number') return undefined
  return await document.getPageIndex({ num: ref.num, gen: ref.gen }).then(index => index + 1, () => undefined)
}
