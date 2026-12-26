import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { strToU8, zipSync } from 'fflate'
import { describe, expect, it, onTestFinished } from 'vitest'
import { listBackups } from '@hackdevcode/dsh-memory-store'
import { htmlSections } from '../src/html.ts'
import { parseNotes, sectionsOf } from '../src/notes.ts'
import { readPdf } from '../src/pdf.ts'
import { captionTrack, readFileSource, readSubtitles, readYoutube, speechSections, textSections, youtubeId } from '../src/sources.ts'
import { KnowledgeStore } from '../src/store.ts'
import { gistOf, mentionsOf, passagesOf, stem } from '../src/text.ts'

const signal = new AbortController().signal

async function folder(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'dsh-brain-test-'))
  onTestFinished(() => rm(path, { recursive: true, force: true }))
  return path
}

/** A one-font PDF with one line per array entry. */
function pdf(pages: readonly (readonly string[])[]): Uint8Array {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>']
  const kids: string[] = []
  for (const lines of pages) {
    const stream = `BT /F1 12 Tf 72 720 Td ${lines.map(line => `(${line}) Tj 0 -16 Td`).join(' ')} ET`
    objects.push(`<< /Length ${String(stream.length)} >>\nstream\n${stream}\nendstream`)
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${String(objects.length)} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`)
    kids.push(`${String(objects.length)} 0 R`)
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${String(pages.length)} >>`
  let out = '%PDF-1.4\n'
  const at = objects.map((body, i) => {
    const offset = out.length
    out += `${String(i + 1)} 0 obj\n${body}\nendobj\n`
    return offset
  })
  const xref = out.length
  out += `xref\n0 ${String(objects.length + 1)}\n0000000000 65535 f \n${at.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`
  return new TextEncoder().encode(`${out}trailer\n<< /Size ${String(objects.length + 1)} /Root 1 0 R >>\nstartxref\n${String(xref)}\n%%EOF`)
}

const HANDBOOK = `# Couplings
The Marn coupling needs the tessel lock to be held before it is opened. Otherwise the pump answers with code 88 and refuses commands for ten minutes. The lock is released by itself when the program ends or after one hour.
# Loops
Repetition is written with the word furrow. To leave a furrow before its end, write lift. To skip to the next round, write hop. A furrow without a condition runs until it is left.
# Lists
A list is called a row and starts at position 1. Reading a position that does not exist returns the word fallow. To drop repeated entries from a row, call the thin tool on it.`
const STATIONS = `# Kelda
Station Kelda lies on the north slope above the mill. Its single pump was fitted with a Marn coupling in spring, and the key to the shed hangs at the mill.
# Burrow
Station Burrow has two pumps near the river. The water there is hard, so the filters are changed every month by the keeper.`

async function studied(): Promise<KnowledgeStore> {
  const store = new KnowledgeStore(':memory:')
  onTestFinished(() => { store.close() })
  await store.add({ id: 'hand', kind: 'text', title: 'Handbook', location: '/h.md' }, passagesOf(textSections(HANDBOOK)))
  await store.add({ id: 'stat', kind: 'text', title: 'Stations', location: '/s.md' }, passagesOf(textSections(STATIONS)))
  return store
}

describe('reading sources', () => {
  it('reads a PDF with its pages and joins words cut at a line end', async () => {
    const book = await readPdf(pdf([['The pump needs a coup-', 'ling before it starts.'], ['Second page here.'], []]))
    expect(book.sections).toEqual([
      { heading: '', locator: 'page 1', text: 'The pump needs a coupling before it starts.' }, { heading: '', locator: 'page 2', text: 'Second page here.' },
    ])
    expect(book).toMatchObject({ pages: 3, emptyPages: 1 })
    await expect(readPdf(new TextEncoder().encode('not a pdf'))).rejects.toMatchObject({ code: 'BRAIN_SOURCE_UNREADABLE' })
  })

  it('reads the chapters of an EPUB in reading order, and Word headings', async () => {
    const path = await folder()
    await writeFile(join(path, 'b.epub'), zipSync({
      'META-INF/container.xml': strToU8('<rootfile full-path="O/c.opf"/>'),
      'O/c.opf': strToU8('<dc:title>My &amp; Book</dc:title><item id="b" href="b.xhtml"/><item id="a" href="a.xhtml"/><itemref idref="a"/><itemref idref="b"/>'),
      'O/a.xhtml': strToU8('<body><h1>One</h1><p>First.</p></body>'), 'O/b.xhtml': strToU8('<body><h1>Two</h1><p>Last.</p></body>'),
    }))
    const book = await readFileSource(join(path, 'b.epub'), undefined, signal)
    expect(book.title).toBe('My & Book')
    expect(book.sections.map(section => `${section.heading}: ${section.text}`)).toEqual(['One: First.', 'Two: Last.'])
    await writeFile(join(path, 'd.docx'), zipSync({ 'word/document.xml': strToU8('<w:p><w:pStyle w:val="Heading1"/><w:t>Rules</w:t></w:p><w:p><w:t>Be </w:t><w:t>kind.</w:t></w:p>') }))
    expect((await readFileSource(join(path, 'd.docx'), undefined, signal)).sections).toMatchObject([{ heading: 'Rules', text: 'Be kind.' }])
    await writeFile(join(path, 'x.txt'), 'a\0b')
    await expect(readFileSource(join(path, 'x.txt'), undefined, signal)).rejects.toMatchObject({ code: 'BRAIN_UNSUPPORTED_SOURCE' })
    await expect(readFileSource(join(path, 'p.png'), undefined, signal)).rejects.toMatchObject({ code: 'BRAIN_UNSUPPORTED_SOURCE' })
  })

  it('reads a page without its menus and scripts, keeping code lines', () => {
    const { title, sections } = htmlSections('<title>T</title><body><nav>Menu</nav><h1>A</h1><p>x &lt; y</p><h2>B</h2><pre>if a:\n  b()</pre><script>evil()</script></body>', '')
    expect(title).toBe('T')
    expect(sections).toEqual([{ heading: 'A', locator: '', text: 'x < y' }, { heading: 'A > B', locator: '', text: 'if a:\n  b()' }])
  })

  it('knows YouTube addresses and keeps each caption line once', async () => {
    expect(youtubeId('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=3')).toBe('dQw4w9WgXcQ')
    expect(youtubeId('https://youtu.be/dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ')
    expect(youtubeId('https://evil.example/watch?v=dQw4w9WgXcQ')).toBeUndefined()
    const vtt = 'WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nhello<00:00:02.000> there\n\n00:00:03.000 --> 00:00:05.000\nhello there\nnext line\n\n00:01:10.000 --> 00:01:12.000\nlater\n'
    expect(speechSections(readSubtitles(vtt))).toEqual([{ heading: '', locator: '00:01', text: 'hello there next line' }, { heading: '', locator: '01:10', text: 'later' }])
    const calls: string[][] = []
    const video = await readYoutube('dQw4w9WgXcQ', undefined, signal, async (_program, args) => {
      calls.push([...args])
      if (args.includes('--print')) return '{"title": "A talk", "channel": "Ann", "language": "en", "subtitles": {}, "automatic_captions": {"de": [], "en-orig": [], "en": []}}\n'
      await writeFile(join(args[args.indexOf('-P') + 1] ?? '', 'v.en-orig.vtt'), vtt)
      return ''
    })
    expect(video).toMatchObject({ kind: 'youtube', title: 'A talk \u2014 Ann' })
    expect(calls[1]).toEqual(expect.arrayContaining(['--write-auto-subs', 'en-orig']))
    expect(captionTrack({ language: 'ne', subtitles: ['en', 'ne'], automatic: ['ne-orig'] })).toEqual({ language: 'ne', automatic: false })
    expect(captionTrack({ language: '', subtitles: [], automatic: ['de', 'fr'] })).toBeUndefined()
    expect(calls[0]?.at(-1)).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ')
  })
})

describe('knowledge', () => {
  it('joins word forms and finds names, but not filler words', () => {
    expect(new Set(['studies', 'study', 'studied'].map(stem)).size).toBeLessThan(3)
    expect(stem('classes')).toBe(stem('class'))
    const keys = mentionsOf({ heading: '', text: 'Call os.path.join when the virtual environment has a sort_keys option.' }).map(mention => mention.key)
    expect(keys).toEqual(expect.arrayContaining(['os.path.join', 'sort_keys']))
    expect(keys).not.toContain('when')
  })

  it('reaches a fact in one source from a question about another through what links them', async () => {
    const store = await studied()
    const question = 'What must happen before I start the pump at Kelda?'
    const linked = await store.recall(question, 3)
    expect(linked[0]?.text).toContain('Kelda')
    expect(linked.some(hit => hit.text.includes('tessel lock'))).toBe(true)
    expect(await store.recall('quarterly tax audit', 3)).toEqual([])
    expect((await store.recall('coupling', 5, 'stat')).every(hit => hit.sourceId === 'stat')).toBe(true)
  })

  it('finds a passage by everyday words once notes name them', async () => {
    const store = await studied()
    const before = await store.recall('remove duplicate values', 1)
    expect(before).toEqual([])
    const passage = (await store.passagesOf('hand')).find(one => one.text.includes('thin tool'))
    const sections = sectionsOf(await store.passagesOf('hand'))
    const at = sections.findIndex(section => section.ids.includes(passage?.id ?? 0))
    const notes = parseNotes(`{"${String(at)}": ["How do I remove duplicate values?", 5], "999": ["other"]}`, sections)
    await store.addHints(notes)
    expect((await store.recall('remove duplicate values', 1))[0]?.passageId).toBe(passage?.id)
  })

  it('explains how two things in different sources are connected, or that they are not', async () => {
    const store = await studied()
    const chain = await store.connect('station Kelda', 'tessel lock')
    expect(chain.map(step => step.hit.title)).toEqual(['Stations', 'Handbook'])
    expect(chain[0]?.via).toContain('marn')
    expect(chain[1]?.hit.gist).toContain('tessel lock')
    expect(await store.connect('station Kelda', 'purple elephants')).toEqual([])
  })

  it('learns the words a person asks with, but not words that say nothing', async () => {
    const store = await studied()
    const [hit] = await store.recall('furrow lift', 1)
    await store.learnCue([hit?.passageId ?? 0], 'how do I escape from the pump merry-go-round')
    expect((await store.recall('escape the merry thing', 1))[0]?.passageId).toBe(hit?.passageId)
    expect(hit?.gist.length).toBeLessThanOrEqual(hit?.text.length ?? 0)
  })

  it('gives the sentences that answer instead of the whole passage, and one of two equal texts', async () => {
    const long = Array.from({ length: 12 }, (_, i) => i === 7 ? 'The quell valve opens at dawn.' : `Sentence number ${String(i)} tells about the weather in the valley.`).join('\n')
    const gist = gistOf(long, 120, word => word === stem('quell') || word === stem('valve') ? 1 : 0)
    expect(gist).toContain('The quell valve opens at dawn.')
    expect(gist).toContain('...')
    expect(gist.length).toBeLessThan(260)
    const store = await studied()
    await store.add({ id: 'copy', kind: 'text', title: 'Copy', location: '/c.md' }, passagesOf(textSections(HANDBOOK)))
    expect((await store.recall('furrow', 5)).filter(one => one.text.includes('furrow'))).toHaveLength(1)
  })

  it('makes used passages easier to recall, links their concepts and lets unused links fade', async () => {
    const store = await studied()
    const [first, second] = await store.recall('pump', 2)
    expect(first).toBeDefined()
    expect(second).toBeDefined()
    if (first === undefined || second === undefined) return
    for (let i = 0; i < 5; i += 1) await store.reinforce([second.passageId, first.passageId])
    for (let i = 0; i < 20; i += 1) await store.reinforce([second.passageId])
    const again = (await store.recall('pump', 2)).find(hit => hit.passageId === second.passageId)
    expect(again?.score ?? 0).toBeGreaterThan(second.score)
    expect(await store.sleep()).toBe(0)
  })

  it('keeps what use taught about a passage when its source is studied again', async () => {
    const store = await studied()
    const [hit] = await store.recall('furrow lift', 1)
    await store.learnCue([hit?.passageId ?? 0], 'how do I escape from the pump merry-go-round')
    await store.add({ id: 'hand', kind: 'text', title: 'Handbook', location: '/h.md' }, passagesOf(textSections(HANDBOOK)))
    const [again] = await store.recall('escape the merry thing', 1)
    expect(again?.text).toBe(hit?.text)
    // Words a person asked with are no notes: it still gets some, and keeps the words beside them.
    const id = again?.passageId ?? 0
    expect((await store.passagesOf('hand', true)).map(one => one.id)).toContain(id)
    await store.addHints(new Map([[id, 'How is a furrow lifted?']]))
    expect((await store.passagesOf('hand', true)).map(one => one.id)).not.toContain(id)
    expect((await store.recall('escape the merry thing', 1))[0]?.passageId).toBe(id)
  })

  it('replaces a source studied again and forgets one completely', async () => {
    const store = await studied()
    await store.add({ id: 'hand', kind: 'text', title: 'Handbook 2', location: '/h.md' }, passagesOf(textSections('# Only\nThe quell valve opens at dawn.')))
    expect((await store.sources()).map(source => source.title).sort()).toEqual(['Handbook 2', 'Stations'])
    expect(await store.recall('furrow', 3)).toEqual([])
    expect(await store.forget('hand')).toBe(true)
    expect(await store.forget('hand')).toBe(false)
    expect(await store.recall('quell valve', 3)).toEqual([])
  })

  it('names the words that occur nowhere, in any form', async () => {
    const store = await studied()
    expect(await store.absent(['leaving loops with furrows', 'print text on the screen'])).toEqual(['leaving', 'loops', 'print', 'text', 'screen'].filter(word => !['leaving', 'loops'].includes(word)))
    expect(await store.absent(['furrow'], 'stat')).toEqual(['furrow'])
  })

  it('finds a source by name and gives its table of contents', async () => {
    const store = await studied()
    expect((await store.find('handbook'))?.id).toBe('hand')
    expect((await store.find('stat'))?.id).toBe('stat')
    expect(await store.find('nothing like it')).toBeUndefined()
    expect((await store.contents('hand')).map(chapter => chapter.heading)).toEqual(['Couplings', 'Loops', 'Lists'])
  })

  it('reads on around a passage', async () => {
    const store = await studied()
    const [hit] = await store.recall('furrow', 1)
    const page = await store.read(hit?.passageId ?? 0, 1)
    expect(page.title).toBe('Handbook')
    expect(page.passages.map(passage => passage.heading)).toEqual(['Couplings', 'Loops', 'Lists'])
    await expect(store.read(99_999, 1)).rejects.toMatchObject({ code: 'BRAIN_NOT_FOUND' })
  })
})

it('goes on with its copy after damage, and keeps no copy of what is to be forgotten', async () => {
  const path = join(await folder(), 'brain.sqlite'), warnings: string[] = []
  const open = (): KnowledgeStore => {
    const store = new KnowledgeStore(path, (message) => { warnings.push(message) })
    onTestFinished(() => { store.close() })
    return store
  }
  const first = open()
  expect(await first.backUp()).toBeUndefined()
  await first.add({ id: 'hand', kind: 'text', title: 'Handbook', location: '/h.md' }, passagesOf(textSections(HANDBOOK)))
  const copy = await first.backUp()
  expect(copy).toBeDefined()
  first.close()
  await writeFile(path, 'no database '.repeat(500))
  const second = open()
  expect((await second.sources()).map(({ title }) => title)).toEqual(['Handbook'])
  expect(warnings.join()).toContain('was damaged; the copy of')
  await second.forget('hand')
  const left = await listBackups(path)
  expect(left).toHaveLength(1)
  expect((await readFile(left[0]!.path)).includes('Handbook')).toBe(false)
})

it('keeps how things are connected when a damaged file is mended', async () => {
  const path = join(await folder(), 'brain.sqlite'), warnings: string[] = []
  const first = new KnowledgeStore(path)
  await first.add({ id: 'hand', kind: 'text', title: 'Handbook', location: '/h.md' }, passagesOf(textSections(HANDBOOK)))
  const about = await first.overview(1, 3)
  expect(about[0]!.about.length).toBeGreaterThan(0)
  first.close()
  // The search index is spoiled; the passages, concepts and their links are whole.
  // SQLite keeps its index tables from being spoiled on purpose unless this is off; Node's types do not know it yet.
  const spoil = { readOnly: false, defensive: false }
  const db = new DatabaseSync(path, spoil)
  db.exec("UPDATE passages_fts_data SET block = x'00000000' WHERE id > 10; PRAGMA wal_checkpoint(TRUNCATE);")
  db.close()
  const second = new KnowledgeStore(path, (message) => { warnings.push(message) })
  onTestFinished(() => { second.close() })
  expect(await second.backUp()).toBeDefined()
  expect(warnings.join()).toContain('were carried into a new one')
  expect(await second.overview(1, 3)).toEqual(about)
  expect((await second.recall(about[0]!.about[0]!, 1))).toHaveLength(1)
})
