/**
 * Reads the text of an HTML page or book chapter, split at its headings.
 * @module @hackdevcode/dsh-brain/html
 */

import type { Section } from './text.ts'

const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '\u2013', mdash: '\u2014', hellip: '\u2026',
  lsquo: '\u2018', rsquo: '\u2019', ldquo: '\u201c', rdquo: '\u201d', copy: '\u00a9', times: '\u00d7', middot: '\u00b7', bull: '\u2022',
}

/** Parts of a page that are not its content. */
const FURNITURE = /<(script|style|noscript|svg|nav|footer|template|iframe|form)\b[^>]*>[\s\S]*?<\/\1\s*>/giu
const HEADING = /<h([1-4])\b[^>]*>([\s\S]*?)<\/h\1\s*>/giu

/**
 * Replace character references by their characters.
 * @param text - text with references.
 * @returns plain text.
 */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/giu, (whole, name: string) => {
    if (!name.startsWith('#')) return ENTITIES[name.toLowerCase()] ?? whole
    const code = name[1]?.toLowerCase() === 'x' ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10)
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
  })
}

/** The text of a piece of markup; preformatted text keeps its lines. */
function plain(html: string): string {
  const parts = html.split(/<pre\b[^>]*>([\s\S]*?)<\/pre\s*>/giu)
  return parts.map((part, i) => {
    if (i % 2 === 1) return `\n${decodeEntities(part.replace(/<[^>]*>/gu, ''))}\n`
    return decodeEntities(part.replace(/\s+/gu, ' ')
      .replace(/<(?:br|\/p|\/div|\/li|\/tr|\/dt|\/dd|\/section|\/blockquote|\/table)\b[^>]*>/giu, '\n')
      .replace(/<\/t[dh]\s*>/giu, ' | ').replace(/<[^>]*>/gu, ''))
  }).join('').replace(/[ \t]+\n/gu, '\n').replace(/\n[ \t]*(?:\n[ \t]*)+/gu, '\n').trim()
}

/**
 * Split a page into sections.
 * @param html - the page.
 * @param locator - where the page is, kept on every section.
 * @returns its title and its sections in order.
 */
export function htmlSections(html: string, locator: string): { title: string; sections: Section[] } {
  const title = plain(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/iu.exec(html)?.[1] ?? '')
  const main = /<(main|article)\b[^>]*>([\s\S]*)<\/\1\s*>/iu.exec(html)?.[2]
  const body = main ?? /<body\b[^>]*>([\s\S]*)<\/body\s*>/iu.exec(html)?.[1] ?? html
  const clean = body.replace(/<!--[\s\S]*?-->/gu, '').replace(FURNITURE, ' ')
  const sections: Section[] = []
  const path: (string | undefined)[] = []
  let heading = '', at = 0
  const push = (piece: string): void => {
    const text = plain(piece)
    if (text !== '') sections.push({ heading, locator, text })
  }
  for (const match of clean.matchAll(HEADING)) {
    push(clean.slice(at, match.index))
    at = match.index + match[0].length
    const level = Number(match[1])
    path.length = Math.min(path.length, level - 1)
    path[level - 1] = plain(match[2] ?? '').replace(/\s*(?:\u00b6|#)$/u, '')
    heading = path.filter(part => part !== undefined && part !== '').slice(-2).join(' > ')
  }
  push(clean.slice(at))
  return { title, sections }
}
