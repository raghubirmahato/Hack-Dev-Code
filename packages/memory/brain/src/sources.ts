/**
 * Turns what a person hands over (a book, a paper, a web page, a video) into sections of text with their place.
 * @module @hackdevcode/dsh-brain/sources
 */

import { execFile } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, extname, join, posix } from 'node:path'
import { BrainError } from './errors.ts'
import { decodeEntities, htmlSections } from './html.ts'
import { readPdf } from './pdf.ts'
import type { Section } from './text.ts'

/** A source as text. */
export interface ReadSource {
  readonly kind: string
  readonly title: string
  readonly sections: readonly Section[]
  /** Something the reader should know, such as pages without text. */
  readonly note?: string
}

const AUDIO = new Set(['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.opus', '.flac', '.wma'])
const VIDEO = new Set(['.mp4', '.mkv', '.webm', '.mov', '.avi', '.m4v'])
const BINARY = new Set(['.exe', '.dll', '.zip', '.7z', '.rar', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.iso', '.bin', '.doc', '.xls', '.ppt'])

/** Seconds of speech put into one section. */
const SPEECH_SECONDS = 60

/** Speech with its time. */
export interface TimedText { readonly start: number; readonly end: number; readonly text: string }

/**
 * The video id in a YouTube address.
 * @param address - any address.
 * @returns the eleven-character id, or undefined for other addresses.
 */
export function youtubeId(address: string): string | undefined {
  let url: URL
  try {
    url = new URL(address)
  } catch (_noAddress) {
    // Not an address at all, so not a video either.
    return undefined
  }
  const host = url.hostname.replace(/^(?:www|m|music)\./u, '')
  const id = host === 'youtu.be' ? url.pathname.slice(1).split('/')[0]
    : host === 'youtube.com' ? url.searchParams.get('v') ?? /^\/(?:shorts|live|embed)\/([^/]+)/u.exec(url.pathname)?.[1] : undefined
  return id !== undefined && /^[\w-]{11}$/u.test(id) ? id : undefined
}

function clock(seconds: number): string {
  const s = Math.floor(seconds), part = (n: number): string => String(n).padStart(2, '0')
  return `${s >= 3600 ? `${String(Math.floor(s / 3600))}:` : ''}${part(Math.floor(s / 60) % 60)}:${part(s % 60)}`
}

/**
 * Group speech into sections of about a minute.
 * @param cues - speech in order.
 * @returns sections located by their start time.
 */
export function speechSections(cues: readonly TimedText[]): Section[] {
  const out: { heading: string; locator: string; text: string }[] = []
  let from = Number.NEGATIVE_INFINITY
  for (const cue of cues) {
    const text = cue.text.replace(/\s+/gu, ' ').trim()
    if (text === '') continue
    const last = out.at(-1)
    if (last === undefined || cue.start - from >= SPEECH_SECONDS) {
      from = cue.start
      out.push({ heading: '', locator: clock(cue.start), text })
    } else last.text += ` ${text}`
  }
  return out
}

/**
 * Read WebVTT or SubRip subtitles. Automatic captions repeat each line while it scrolls; every line is kept once.
 * @param file - the subtitle file's text.
 * @returns cues in order.
 */
export function readSubtitles(file: string): TimedText[] {
  const seconds = (time: string): number => time.replace(',', '.').split(':').reduce((sum, part) => sum * 60 + Number(part), 0)
  const cues: TimedText[] = []
  const recent: string[] = []
  for (const block of file.replace(/\r/gu, '').split(/\n\s*\n/u)) {
    const time = /((?:\d+:)?\d+:\d+[.,]\d+)\s*-->\s*((?:\d+:)?\d+:\d+[.,]\d+)/u.exec(block)
    if (time?.[1] === undefined || time[2] === undefined) continue
    const lines = block.slice(time.index + time[0].length).split('\n').slice(1)
      .map(line => decodeEntities(line.replace(/<[^>]*>/gu, '')).replace(/\s+/gu, ' ').trim()).filter(line => line !== '' && !recent.includes(line))
    if (lines.length === 0) continue
    recent.push(...lines)
    recent.splice(0, recent.length - 4)
    cues.push({ start: seconds(time[1]), end: seconds(time[2]), text: lines.join(' ') })
  }
  return cues
}

/**
 * Read plain text or Markdown; Markdown headings become section titles, and lines tell the place.
 * @param text - the file.
 * @returns sections.
 */
export function textSections(text: string): Section[] {
  const sections: { heading: string; locator: string; lines: string[] }[] = []
  const path: (string | undefined)[] = []
  let fenced = false
  for (const [i, line] of text.replace(/\r/gu, '').split('\n').entries()) {
    if (/^\s*(?:```|~~~)/u.test(line)) fenced = !fenced
    const title = fenced ? null : /^(#{1,4})\s+(.+?)\s*#*$/u.exec(line)
    if (title?.[1] !== undefined && title[2] !== undefined) {
      path.length = Math.min(path.length, title[1].length - 1)
      path[title[1].length - 1] = title[2]
      sections.push({ heading: path.filter(part => part !== undefined).slice(-2).join(' > '), locator: `line ${String(i + 1)}`, lines: [] })
      continue
    }
    let open = sections.at(-1)
    // Long stretches without a heading still say where they are.
    if (open === undefined || open.lines.length >= 120) sections.push(open = { heading: open?.heading ?? '', locator: `line ${String(i + 1)}`, lines: [] })
    open.lines.push(line)
  }
  return sections.map(({ heading, locator, lines }) => ({ heading, locator, text: lines.join('\n').trim() })).filter(section => section.text !== '')
}

/** Read an EPUB's chapters in reading order, or the paragraphs of a Word document. */
async function readZipped(data: Uint8Array, kind: 'epub' | 'docx'): Promise<Omit<ReadSource, 'kind'>> {
  const { unzipSync, strFromU8 } = await import('fflate')
  const files = unzipSync(data, { filter: file => /\.(?:x?html?|opf|xml|rels)$/iu.test(file.name) })
  const read = (name: string): string => files[name] === undefined ? '' : strFromU8(files[name])
  if (kind === 'docx') {
    const xml = read('word/document.xml')
    const lines = [...xml.matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/gu)].map(([, body = '']) => {
      const text = decodeEntities(body.replace(/<w:tab\b[^>]*>/gu, '\t').replace(/<w:br\b[^>]*>/gu, '\n').replace(/<[^>]*>/gu, ''))
      const level = /<w:pStyle w:val="Heading([1-4])"/u.exec(body)?.[1]
      return level === undefined ? text : `${'#'.repeat(Number(level))} ${text}`
    })
    return { title: /<dc:title>([^<]*)</u.exec(read('docProps/core.xml'))?.[1]?.trim() ?? '', sections: textSections(lines.join('\n')) }
  }
  const opfName = /full-path="([^"]+)"/u.exec(read('META-INF/container.xml'))?.[1] ?? ''
  const opf = read(opfName)
  const attribute = (tag: string, name: string): string => new RegExp(`\\b${name}="([^"]*)"`, 'u').exec(tag)?.[1] ?? ''
  const items = new Map([...opf.matchAll(/<item\b[^>]*>/gu)].map(([tag]) => [attribute(tag, 'id'), attribute(tag, 'href')]))
  const sections = [...opf.matchAll(/<itemref\b[^>]*>/gu)].flatMap(([tag], i) => {
    const href = items.get(attribute(tag, 'idref'))
    if (href === undefined) return []
    const chapter = htmlSections(read(posix.join(posix.dirname(opfName), decodeURIComponent(href))), `chapter file ${String(i + 1)}`)
    return chapter.sections
  })
  return { title: decodeEntities(/<dc:title[^>]*>([^<]*)</u.exec(opf)?.[1] ?? '').trim(), sections }
}

/** Reads files that need more than text handling. */
export interface MediaReader {
  /** Turn the speech of an audio or video file into text. */
  transcribe(path: string, signal: AbortSignal): Promise<TimedText[]>
}

/**
 * Read a local file.
 * @param path - absolute path.
 * @param media - transcription, when it is available.
 * @param signal - stops the reading.
 * @returns the file as text.
 * @throws BrainError for a format it cannot read.
 */
export async function readFileSource(path: string, media: MediaReader | undefined, signal: AbortSignal): Promise<ReadSource> {
  const ending = extname(path).toLowerCase(), name = basename(path, extname(path))
  if (AUDIO.has(ending) || VIDEO.has(ending)) {
    if (media === undefined) throw new BrainError('Speech recognition is not available here.', 'BRAIN_HELPER_MISSING')
    return { kind: AUDIO.has(ending) ? 'audio' : 'video', title: name, sections: speechSections(await media.transcribe(path, signal)) }
  }
  if (BINARY.has(ending)) throw new BrainError(`"${ending}" files cannot be studied; give a PDF, EPUB, Word, HTML, Markdown, text, subtitle, audio or video file.`, 'BRAIN_UNSUPPORTED_SOURCE')
  const data = await readFile(path, { signal }).catch((error: unknown) => {
    signal.throwIfAborted()
    throw new BrainError(`Cannot read "${path}": ${error instanceof Error ? error.message : String(error)}`, 'BRAIN_SOURCE_UNREADABLE', { cause: error })
  })
  if (ending === '.pdf') {
    const pdf = await readPdf(new Uint8Array(data), signal)
    const note = pdf.emptyPages > pdf.pages * 0.1
      ? `${String(pdf.emptyPages)} of ${String(pdf.pages)} pages hold no text, probably scanned images; they were not learned.` : undefined
    return { kind: 'pdf', title: pdf.title === '' ? name : pdf.title, sections: pdf.sections, ...note === undefined ? {} : { note } }
  }
  if (ending === '.epub' || ending === '.docx') {
    const kind = ending === '.epub' ? 'epub' : 'docx'
    const book = await readZipped(new Uint8Array(data), kind)
    return { kind, title: book.title === '' ? name : book.title, sections: book.sections }
  }
  const text = data.toString('utf8')
  if (text.slice(0, 4_000).includes('\0')) throw new BrainError(`"${basename(path)}" is not a text file.`, 'BRAIN_UNSUPPORTED_SOURCE')
  if (/^\.x?html?$/u.test(ending)) {
    const page = htmlSections(text, '')
    return { kind: 'web', title: page.title === '' ? name : page.title, sections: page.sections }
  }
  if (ending === '.vtt' || ending === '.srt') return { kind: 'video', title: name, sections: speechSections(readSubtitles(text)) }
  return { kind: 'text', title: name, sections: textSections(text) }
}

/** Runs a program and returns what it printed. */
export type ProgramRunner = (program: string, args: readonly string[], signal: AbortSignal) => Promise<string>

const runProgram: ProgramRunner = (program, args, signal) => new Promise((resolve, reject) => {
  execFile(program, [...args], { signal, timeout: 600_000, windowsHide: true, maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) => {
    if (error === null) resolve(stdout)
    else if (error.code === 'ENOENT') {
      reject(new BrainError('Learning from YouTube needs yt-dlp. Install it once: "winget install yt-dlp.yt-dlp" on Windows, "sudo apt install yt-dlp" on Debian, Ubuntu or Kali.',
        'BRAIN_HELPER_MISSING', { cause: error }))
    } else reject(new BrainError(`${program} failed: ${stderr.trim().split('\n').at(-1) ?? error.message}`, 'BRAIN_SOURCE_UNREADABLE', { cause: error }))
  })
})

/** What yt-dlp tells about a video, as far as it is used here. */
interface VideoFacts {
  readonly title: string
  readonly channel: string
  readonly language: string
  readonly subtitles: readonly string[]
  readonly automatic: readonly string[]
}

function answered(json: string): VideoFacts {
  let value: unknown
  try {
    value = JSON.parse(json.trim().split('\n')[0] ?? '')
  } catch (_notJson) {
    // Without the facts the sound can still be read.
    value = {}
  }
  const fields: Readonly<Record<string, unknown>> = typeof value === 'object' && value !== null ? Object.fromEntries(Object.entries(value)) : {}
  const text = (key: string): string => typeof fields[key] === 'string' ? fields[key] : ''
  const tracks = (key: string): string[] => typeof fields[key] === 'object' && fields[key] !== null ? Object.keys(fields[key]).filter(name => name !== 'live_chat') : []
  return { title: text('title'), channel: text('channel'), language: text('language'), subtitles: tracks('subtitles'), automatic: tracks('automatic_captions') }
}

/**
 * Choose the caption track in the language spoken: written ones first, then what YouTube heard.
 * @param facts - the video's language and tracks.
 * @returns the track, or undefined when there is none.
 */
export function captionTrack(facts: Pick<VideoFacts, 'language' | 'subtitles' | 'automatic'>): { language: string; automatic: boolean } | undefined {
  const spoken = facts.language.split('-')[0] ?? ''
  const same = (name: string): boolean => spoken !== '' && name.split('-')[0] === spoken
  const written = facts.subtitles.find(same) ?? facts.subtitles.find(name => name.split('-')[0] === 'en') ?? facts.subtitles[0]
  if (written !== undefined) return { language: written, automatic: false }
  const heard = facts.automatic.find(name => name.endsWith('-orig')) ?? facts.automatic.find(name => name === facts.language) ?? facts.automatic.find(same)
  return heard === undefined ? undefined : { language: heard, automatic: true }
}

/**
 * Read what is said in a YouTube video: its captions, or its sound when it has none.
 * @param id - the video id.
 * @param media - transcription for videos without captions.
 * @param signal - stops the reading.
 * @param run - program runner.
 * @returns the video as text.
 */
export async function readYoutube(
  id: string, media: MediaReader | undefined, signal: AbortSignal, run: ProgramRunner = runProgram,
): Promise<ReadSource> {
  const address = `https://www.youtube.com/watch?v=${id}`
  const folder = await mkdtemp(join(tmpdir(), 'dsh-brain-'))
  try {
    const common = ['--no-playlist', '--no-warnings', '--ignore-config', '-P', folder, '-o', 'v.%(ext)s']
    const facts = answered(await run('yt-dlp', [...common, '--skip-download', '--print', '%(.{title,channel,language,subtitles,automatic_captions})j', '--', address], signal))
    const title = [facts.title, facts.channel].filter(part => part !== '').join(' \u2014 ') || id
    // Only the language spoken: every other automatic track is a machine translation, which YouTube refuses in numbers.
    const track = captionTrack(facts)
    if (track !== undefined) {
      try {
        await run('yt-dlp', [...common, '--skip-download', track.automatic ? '--write-auto-subs' : '--write-subs', '--sub-langs', track.language, '--sub-format', 'vtt', '--', address], signal)
        const file = (await readdir(folder)).find(name => name.endsWith('.vtt'))
        const sections = file === undefined ? [] : speechSections(readSubtitles(await readFile(join(folder, file), 'utf8')))
        if (sections.length > 0) return { kind: 'youtube', title, sections }
      } catch (error) {
        // Refused captions still leave the sound to listen to.
        if (signal.aborted || media === undefined) throw error
      }
    }
    if (media === undefined) throw new BrainError('This video has no captions and speech recognition is not available.', 'BRAIN_NO_TEXT')
    await run('yt-dlp', [...common, '-f', 'ba/b', '--', address], signal)
    const sound = (await readdir(folder)).find(file => !file.endsWith('.vtt'))
    if (sound === undefined) throw new BrainError('The sound of this video could not be fetched.', 'BRAIN_SOURCE_UNREADABLE')
    return { kind: 'youtube', title, sections: speechSections(await media.transcribe(join(folder, sound), signal)), note: 'Its captions could not be used, so its speech was transcribed here.' }
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 3 })
  }
}
