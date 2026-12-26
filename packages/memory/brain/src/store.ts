/**
 * Long-term knowledge in SQLite: sources, their passages, the concepts passages mention, and the links between
 * concepts that use has formed. Passages keep the exact wording; the concept network joins them across sources.
 * @module @hackdevcode/dsh-brain/store
 */

import { mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import { backUp, describeRepair, isDamaged, oweForgetting, renewBackups, repairDatabase, type Rescue } from '@hackdevcode/dsh-memory-store'
import { BrainError } from './errors.ts'
import { alike, Meaning, UNLIKE } from './meaning.ts'
import { contentStems, contentWords, gistOf, mentionsOf, stem, type Passage } from './text.ts'

/** A source that was studied. */
export interface StudiedSource {
  readonly id: string
  /** `pdf`, `epub`, `docx`, `web`, `youtube`, `audio`, `video` or `text`. */
  readonly kind: string
  readonly title: string
  /** File path or address it came from. */
  readonly location: string
  readonly passages: number
  readonly characters: number
  /** Epoch milliseconds. */
  readonly studiedAt: number
}

/** A recalled passage. */
export interface Recalled {
  readonly passageId: number
  readonly sourceId: string
  readonly title: string
  readonly heading: string
  readonly locator: string
  readonly text: string
  /** The part of the text that answers the question. */
  readonly gist: string
  /** Rank score, higher is better; comparable within one recall only. */
  readonly score: number
  /** Share of the question's telling words the passage holds, from 0 to 1. */
  readonly coverage: number
  /** Evidence: how many telling words it shares with the question, a rare one counting up to 1 and a common one near 0. */
  readonly evidence: number
  /** How many telling words it shares with the question. */
  readonly shared: number
  /** Whether it was reached through linked concepts rather than the question's own words. */
  readonly linked: boolean
}

/** Passages that follow each other in a source. */
export interface Page {
  readonly title: string
  readonly passages: readonly { readonly id: number; readonly heading: string; readonly locator: string; readonly text: string }[]
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sources (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, location TEXT NOT NULL,
  passages INTEGER NOT NULL, characters INTEGER NOT NULL, studied_at INTEGER NOT NULL,
  noting INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS passages (
  id INTEGER PRIMARY KEY, source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE, seq INTEGER NOT NULL,
  heading TEXT NOT NULL, locator TEXT NOT NULL, text TEXT NOT NULL, hints TEXT NOT NULL DEFAULT '',
  uses INTEGER NOT NULL DEFAULT 0, used_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_passages_source ON passages (source_id, seq);
CREATE VIRTUAL TABLE IF NOT EXISTS passages_fts USING fts5(
  heading, text, hints, content='passages', content_rowid='id', tokenize='porter unicode61 remove_diacritics 2'
);
CREATE TRIGGER IF NOT EXISTS passages_ai AFTER INSERT ON passages BEGIN
  INSERT INTO passages_fts(rowid, heading, text, hints) VALUES (new.id, new.heading, new.text, new.hints);
END;
CREATE TRIGGER IF NOT EXISTS passages_ad AFTER DELETE ON passages BEGIN
  INSERT INTO passages_fts(passages_fts, rowid, heading, text, hints) VALUES ('delete', old.id, old.heading, old.text, old.hints);
END;
CREATE TRIGGER IF NOT EXISTS passages_au AFTER UPDATE OF hints ON passages BEGIN
  INSERT INTO passages_fts(passages_fts, rowid, heading, text, hints) VALUES ('delete', old.id, old.heading, old.text, old.hints);
  INSERT INTO passages_fts(rowid, heading, text, hints) VALUES (new.id, new.heading, new.text, new.hints);
END;
CREATE TABLE IF NOT EXISTS concepts (id INTEGER PRIMARY KEY, key TEXT NOT NULL UNIQUE, label TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS mentions (
  passage_id INTEGER NOT NULL REFERENCES passages(id) ON DELETE CASCADE, concept_id INTEGER NOT NULL, weight REAL NOT NULL,
  PRIMARY KEY (passage_id, concept_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_mentions_concept ON mentions (concept_id, passage_id, weight);
CREATE TABLE IF NOT EXISTS links (
  a INTEGER NOT NULL, b INTEGER NOT NULL, weight REAL NOT NULL, used_at INTEGER NOT NULL, PRIMARY KEY (a, b)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_links_b ON links (b, a, weight);
`

/** Starts a line of a passage's hints that holds words a person asked with; the other lines are notes on it. */
const CUE = '~ '

/** One kind of a passage's hints: the words people asked with, or the notes. */
function hintLines(hints: string, cues: boolean): string {
  return hints.split('\n').filter(line => line !== '' && line.startsWith(CUE) === cues).join('\n')
}

/** A passage without what differs from one reading of a file to the next. */
function sameText(words: string): string {
  return words.normalize('NFC').replace(/\s+/gu, ' ').trim()
}

/** One studied source with everything that was read in it. */
export interface StudiedText {
  readonly id: string
  readonly kind: string
  readonly title: string
  readonly location: string
  readonly passages: readonly { readonly heading: string; readonly locator: string; readonly text: string; readonly hints: string }[]
}

/** Check one source that came from a file. */
function studiedText(raw: unknown): StudiedText {
  const field = (from: unknown, name: string): unknown => typeof from === 'object' && from !== null ? Reflect.get(from, name) : undefined
  const words = (from: unknown, name: string): string => {
    const value = field(from, name)
    if (typeof value !== 'string') throw new BrainError(`This is not a studied source: it has no ${name}.`, 'BRAIN_INVALID_ARGUMENT')
    return value
  }
  const passages = field(raw, 'passages')
  if (!Array.isArray(passages)) throw new BrainError('This is not a studied source: it has no passages.', 'BRAIN_INVALID_ARGUMENT')
  return {
    id: words(raw, 'id'), kind: words(raw, 'kind'), title: words(raw, 'title'), location: words(raw, 'location'),
    passages: passages.map((passage: unknown) => ({
      heading: words(passage, 'heading'), locator: words(passage, 'locator'), text: words(passage, 'text'), hints: words(passage, 'hints'),
    })),
  }
}

/** Copies kept of the knowledge base, which may hold whole books. */
const KEEP = { daily: 1, weekly: 2 }

/** Passages near in meaning that join those the words found. */
const NEAR = 60
/** Words of a passage that one direction stands for. */
const DIRECTION_WORDS = 160
/** How much nearness of the whole and of the single words adds to what the words say; chosen on 20 questions, judged on others. */
const NEAR_SHARE = 0.5
/** A passage less near than this, as a whole or word by word, has nothing to do with the question. */
const LEAST_WHOLE = 0.3
const LEAST_SINGLE = 0.3
/** Bounds of what one word of a question can weigh; a commoner one says nothing. */
const LEAST_TELLING = 1.6
const MOST_TELLING = 5

type Row = Record<string, SQLOutputValue>
const text = (row: Row, key: string): string => typeof row[key] === 'string' ? row[key] : ''
const int = (row: Row, key: string): number => typeof row[key] === 'number' ? row[key] : 0

/** Passages the question's own words find, before the best are chosen. */
const SEEDS = 40
/** Share of a thing's telling words a passage must hold to be about it, and most steps between two things. */
const CONNECT_COVERAGE = 0.6
const CONNECT_STEPS = 4
const BOTH_COVERAGE = 0.95
/** Words of one request that become cues, and most characters of cues a passage keeps. */
const CUE_WORDS = 10
const MAX_HINT_CHARS = 600
/** Length of the gist of a recalled passage. */
const GIST_CHARS = 300
/** How sure recall must be before it speaks up unasked, measured on questions and unrelated requests. */
const SURE_COVERAGE = 0.7
const SURE_EVIDENCE = 1.2
/** Two shared words are often chance: "do not search the web" would wake every book about the web. */
const SURE_WORDS = 3
/** What the notes count beside the source's own words. */
const NOTES_SHARE = 0.8
/** Weight of a question's word that nothing studied holds. */
const UNKNOWN_WORD = 0.25
/** A concept in more passages than this says too little to follow. */
const FAN_OUT = 60
/** Decay of the strength a passage gains by being used (the power law of ACT-R). */
const DECAY = 0.5
const DAY_MS = 86_400_000

/** The knowledge base. */
/** What the passages mean: directions of their stretches, and of every word they use. */
interface Directions {
  readonly version: string
  readonly ids: number[]
  readonly all: Int8Array[][]
  /** For each passage the places of its words in `words`. */
  readonly holds: Uint32Array[]
  readonly words: { readonly places: Map<string, number>; readonly to: (Int8Array | undefined)[] }
  /** How many passages use each word. */
  readonly users: Uint32Array
}

/** The directions of a passage, one for each stretch of it. */
function directionsOf(table: Meaning, heading: string, body: string): Int8Array[] {
  const words = body.split(/\s+/u)
  const out: Int8Array[] = []
  for (let at = 0; at === 0 || at < words.length - DIRECTION_WORDS / 2; at += DIRECTION_WORDS / 2) {
    const direction = table.direction(`${heading} ${words.slice(at, at + DIRECTION_WORDS).join(' ')}`)
    if (direction !== undefined) out.push(direction)
  }
  return out
}

export class KnowledgeStore {
  private db: DatabaseSync | undefined
  private opening: Promise<DatabaseSync> | undefined
  private meaning: Promise<Meaning | undefined> | undefined
  /** Directions of all passages, kept while the knowledge base stays as it is. */
  private directions: Directions | undefined
  /** Whether a damaged file was replaced in this process already. */
  private repaired = false
  private mending: Promise<void> | undefined

  /**
   * @param path - database file, or `:memory:`.
   * @param warn - tells that a damaged file was replaced.
   */
  constructor(readonly path: string, private readonly warn: (message: string) => void = () => {}) {}

  private async open(): Promise<DatabaseSync> {
    await this.mending
    if (this.db !== undefined) return this.db
    this.opening ??= (async () => {
      try {
        if (this.path !== ':memory:') await mkdir(dirname(this.path), { recursive: true })
        const sqlite = await import('node:sqlite')
        const load = (): DatabaseSync => {
          const db = new sqlite.DatabaseSync(this.path)
          try {
            db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;')
            db.exec(SCHEMA)
          } catch (error) {
            db.close()
            throw error
          }
          return db
        }
        try {
          this.db = load()
        } catch (error) {
          if (!isDamaged(error) || this.repaired) throw error
          await this.repair()
          this.db = load()
        }
        return this.db
      } catch (error) {
        throw new BrainError(
          `Cannot open the knowledge base at "${this.path}": ${error instanceof Error ? error.message : String(error)}`,
          'BRAIN_DB_ERROR', { cause: error },
        )
      }
    })().finally(() => { this.opening = undefined })
    return this.opening
  }

  /** Close the database; the next call opens it again. */
  close(): void {
    this.db?.close()
    this.db = undefined
    this.directions = undefined
  }

  private write<T>(db: DatabaseSync, change: () => T): T {
    db.exec('BEGIN IMMEDIATE;')
    try {
      const result = change()
      db.exec('COMMIT;')
      return result
    } catch (error) {
      db.exec('ROLLBACK;')
      throw error
    }
  }

  /**
   * Store a source with its passages and concepts, replacing an earlier study of the same id.
   * @param source - what was studied.
   * @param passages - its passages in order.
   * @returns the stored source.
   */
  async add(source: Pick<StudiedSource, 'id' | 'kind' | 'title' | 'location'>, passages: readonly Passage[]): Promise<StudiedSource> {
    const db = await this.open()
    // How many passages hold a key tells how much it says; what nearly every passage holds says nothing.
    const holders = new Map<string, number>()
    for (const passage of passages) {
      for (const { key } of mentionsOf(passage)) holders.set(key, (holders.get(key) ?? 0) + 1)
    }
    const rarity = (key: string): number => {
      const count = holders.get(key) ?? 0
      if (count === 0) return 0.6
      return passages.length < 8 ? 1 : Math.log(1 + passages.length / count) / Math.log(1 + passages.length)
    }
    const characters = passages.reduce((sum, passage) => sum + passage.text.length, 0)
    const studiedAt = Date.now()
    this.write(db, () => {
      // What use and notes taught about a passage stays with it when the source is studied again.
      const learned = new Map(db.prepare("SELECT text, hints, uses, used_at FROM passages WHERE source_id = ? AND (hints <> '' OR uses > 0)").all(source.id)
        .map(row => [sameText(text(row, 'text')), row]))
      db.prepare('DELETE FROM sources WHERE id = ?').run(source.id)
      db.prepare('INSERT INTO sources (id, kind, title, location, passages, characters, studied_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(source.id, source.kind, source.title, source.location, passages.length, characters, studiedAt)
      const addPassage = db.prepare('INSERT INTO passages (source_id, seq, heading, locator, text, hints, uses, used_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      const addConcept = db.prepare('INSERT INTO concepts (key, label) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET key = key RETURNING id')
      const addMention = db.prepare('INSERT OR REPLACE INTO mentions VALUES (?, ?, ?)')
      const ids = new Map<string, number>()
      for (const passage of passages) {
        const kept = learned.get(sameText(passage.text))
        const passageId = addPassage.run(
          source.id, passage.seq, passage.heading, passage.locator, passage.text,
          kept === undefined ? '' : text(kept, 'hints'), kept === undefined ? 0 : int(kept, 'uses'), kept?.['used_at'] ?? null,
        ).lastInsertRowid
        for (const mention of mentionsOf(passage, rarity)) {
          let id = ids.get(mention.key)
          if (id === undefined) {
            id = int(addConcept.get(mention.key, mention.label) ?? {}, 'id')
            ids.set(mention.key, id)
          }
          addMention.run(passageId, id, mention.weight)
        }
      }
    })
    return { ...source, passages: passages.length, characters, studiedAt }
  }

  /**
   * Everything studied, the latest first.
   * @returns the sources.
   */
  async sources(): Promise<StudiedSource[]> {
    const db = await this.open()
    return db.prepare('SELECT * FROM sources ORDER BY studied_at DESC').all().map(row => ({
      id: text(row, 'id'), kind: text(row, 'kind'), title: text(row, 'title'), location: text(row, 'location'),
      passages: int(row, 'passages'), characters: int(row, 'characters'), studiedAt: int(row, 'studied_at'),
    }))
  }

  /**
   * What each source is about, for knowing that one knows something.
   * @param most - most sources, the latest first.
   * @param concepts - concepts per source.
   * @returns titles with their main concepts.
   */
  async overview(most: number, concepts: number): Promise<{ id: string; title: string; passages: number; about: string[] }[]> {
    const db = await this.open()
    const main = db.prepare(`SELECT c.key, c.label, SUM(m.weight) AS w FROM mentions m JOIN passages p ON p.id = m.passage_id JOIN concepts c ON c.id = m.concept_id
      WHERE p.source_id = ? GROUP BY c.id ORDER BY w DESC, c.id LIMIT ?`)
    return db.prepare('SELECT id, title, passages FROM sources ORDER BY studied_at DESC, id LIMIT ?').all(most).map((row) => {
      const about: string[] = [], keys: string[] = []
      for (const concept of main.all(text(row, 'id'), concepts * 4)) {
        const key = text(concept, 'key')
        // "virtual environment" says what "virtual" and "environment" would say again.
        if (about.length >= concepts || keys.some(known => known.includes(key) || key.includes(known))) continue
        keys.push(key)
        about.push(text(concept, 'label'))
      }
      return { id: text(row, 'id'), title: text(row, 'title'), passages: int(row, 'passages'), about }
    })
  }

  /**
   * Everything studied with its passages and notes, as plain data to keep or to take to another computer.
   * @returns the sources, the oldest first.
   */
  async exportSources(): Promise<StudiedText[]> {
    const db = await this.open()
    const passages = db.prepare('SELECT heading, locator, text, hints FROM passages WHERE source_id = ? ORDER BY seq')
    return db.prepare('SELECT * FROM sources ORDER BY studied_at').all().map(row => ({
      id: text(row, 'id'), kind: text(row, 'kind'), title: text(row, 'title'), location: text(row, 'location'),
      passages: passages.all(text(row, 'id')).map(one => ({
        heading: text(one, 'heading'), locator: text(one, 'locator'), text: text(one, 'text'), hints: text(one, 'hints'),
      })),
    }))
  }

  /**
   * Study what another computer studied, from its exported texts; a source that is known here stays as it is.
   * @param raw - exported sources, as read from a file.
   * @returns how many were new.
   */
  async importSources(raw: unknown): Promise<number> {
    if (!Array.isArray(raw)) throw new BrainError('This is not a list of studied sources.', 'BRAIN_INVALID_ARGUMENT')
    const known = new Set((await this.sources()).map(source => source.id))
    let added = 0
    for (const given of raw.map(studiedText)) {
      if (known.has(given.id) || given.passages.length === 0) continue
      known.add(given.id)
      await this.add(given, given.passages.map(({ heading, locator, text: words }, seq) => ({ seq, heading, locator, text: words })))
      const ids = await this.passagesOf(given.id)
      await this.addHints(new Map(ids.flatMap(({ id }, index) => {
        const hints = given.passages[index]?.hints ?? ''
        return hints === '' ? [] : [[id, hints] as const]
      })))
      added++
    }
    return added
  }

  /**
   * Forget a source and what only it taught.
   * @param id - source id.
   * @returns whether it existed.
   */
  async forget(id: string): Promise<boolean> {
    const db = await this.open()
    const gone = this.write(db, () => {
      const removed = Number(db.prepare('DELETE FROM sources WHERE id = ?').run(id).changes) > 0
      if (removed) this.dropOrphans(db)
      return removed
    })
    if (gone) {
      const trouble = await renewBackups(db, this.path, [id], KEEP)
      if (trouble !== undefined) {
        await oweForgetting(this.path, [id])
        this.warn(`older copies of the knowledge base may still hold what was forgotten: ${trouble instanceof Error ? trouble.message : ''}`)
      }
    }
    return gone
  }

  /**
   * Make today's copy of the knowledge base, unless there is one or nothing was studied yet.
   * @returns the copy's path, or undefined when nothing had to be made.
   */
  async backUp(): Promise<string | undefined> {
    const db = await this.open()
    if (int(db.prepare('SELECT COUNT(*) AS n FROM sources').get() ?? {}, 'n') === 0) return undefined
    try {
      return await backUp(db, this.path, Date.now(), false, KEEP)
    } catch (error) {
      if (!isDamaged(error) || this.repaired) throw error
      // It still opens: what can be read of it is more than an older copy would give.
      this.close()
      this.mending = this.repair({ prepare: (fresh) => { fresh.exec(SCHEMA) }, tables: ['sources', 'passages', 'concepts', 'mentions', 'links'], fromCopy: false })
        .finally(() => { this.mending = undefined })
      await this.mending
      return backUp(await this.open(), this.path, Date.now(), false, KEEP)
    }
  }

  /** Exchange a damaged file, once in this process. */
  private async repair(rescue?: Rescue): Promise<void> {
    this.repaired = true
    this.directions = undefined
    const said = describeRepair(await repairDatabase(this.path, rescue), 'the knowledge base', this.path)
    if (said !== undefined) this.warn(said)
  }

  private dropOrphans(db: DatabaseSync): void {
    db.exec(`DELETE FROM concepts WHERE NOT EXISTS (SELECT 1 FROM mentions WHERE concept_id = concepts.id);
      DELETE FROM links WHERE a NOT IN (SELECT id FROM concepts) OR b NOT IN (SELECT id FROM concepts);`)
  }

  /**
   * Find a source by its id or its title.
   * @param name - id, title or part of a title.
   * @returns the source, or undefined when none or several fit.
   */
  async find(name: string): Promise<StudiedSource | undefined> {
    const wanted = name.trim().toLowerCase(), sources = await this.sources()
    const exact = sources.find(source => source.id === wanted || source.title.toLowerCase() === wanted)
    const partly = sources.filter(source => source.title.toLowerCase().includes(wanted))
    return exact ?? (partly.length === 1 ? partly[0] : undefined)
  }

  /**
   * The telling words of some questions that occur nowhere in what was studied, in any form: proof that it is not there.
   * @param questions - the questions.
   * @param sourceId - only this source.
   * @returns the words, at most sixteen.
   */
  async absent(questions: readonly string[], sourceId?: string): Promise<string[]> {
    const db = await this.open()
    const held = db.prepare(`SELECT 1 FROM passages_fts JOIN passages p ON p.id = passages_fts.rowid
      WHERE passages_fts MATCH ?${sourceId === undefined ? '' : ' AND p.source_id = ?'} LIMIT 1`)
    const args = sourceId === undefined ? [] : [sourceId]
    return [...new Set(questions.flatMap(contentWords))].filter(word => held.get(`{heading text} : "${word}"`, ...args) === undefined).slice(0, 16)
  }

  /**
   * The table of contents of a source.
   * @param sourceId - the source.
   * @returns each heading with its first passage and place, in order.
   */
  async contents(sourceId: string): Promise<{ passage: number; heading: string; locator: string }[]> {
    const db = await this.open()
    return db.prepare(`SELECT id, heading, locator FROM passages p WHERE source_id = ? AND heading <> ''
      AND NOT EXISTS (SELECT 1 FROM passages q WHERE q.source_id = p.source_id AND q.seq = p.seq - 1 AND q.heading = p.heading) ORDER BY seq`)
      .all(sourceId).map(row => ({ passage: int(row, 'id'), heading: text(row, 'heading'), locator: text(row, 'locator') }))
  }

  /**
   * Read a passage with its neighbours, as turning back to the page does.
   * @param passageId - the passage.
   * @param around - how many passages before and after.
   * @returns the passages in order.
   */
  async read(passageId: number, around: number): Promise<Page> {
    const db = await this.open()
    const at = db.prepare('SELECT p.source_id, p.seq, s.title FROM passages p JOIN sources s ON s.id = p.source_id WHERE p.id = ?').get(passageId)
    if (at === undefined) throw new BrainError(`There is no passage ${String(passageId)}.`, 'BRAIN_NOT_FOUND')
    const rows = db.prepare('SELECT * FROM passages WHERE source_id = ? AND seq BETWEEN ? AND ? ORDER BY seq')
      .all(text(at, 'source_id'), int(at, 'seq') - around, int(at, 'seq') + around)
    return {
      title: text(at, 'title'),
      passages: rows.map(row => ({ id: int(row, 'id'), heading: text(row, 'heading'), locator: text(row, 'locator'), text: text(row, 'text') })),
    }
  }

  /**
   * Recall what a question brings to mind. Its words find passages directly; then the most telling concepts of the best
   * ones lead on to a passage that need not share a word with the question, the way one thought calls up the next.
   * @param question - the question or request.
   * @param limit - most passages.
   * @param sourceId - only this source.
   * @param associate - whether one place in four goes to linked passages; off gives plain word search.
   * @returns passages, the best first, linked ones last.
   */
  async recall(question: string, limit: number, sourceId?: string, associate: boolean = true): Promise<Recalled[]> {
    const db = await this.open()
    const words = contentWords(question).slice(0, 48)
    if (words.length === 0) return []
    const table = await this.table()
    const only = sourceId === undefined ? '' : ' AND p.source_id = ?'
    const args = sourceId === undefined ? [] : [sourceId]
    const match = words.map(word => `"${word}"`).join(' OR ')
    // The source's own words and the notes in everyday words are two memories of one passage: each is searched by itself,
    // or long notes would drown the text and the other way round.
    const search = (columns: string): Row[] => db.prepare(`SELECT p.*, s.title, bm25(passages_fts, 2.0, 1.0, 1.0) AS rank FROM passages_fts
      JOIN passages p ON p.id = passages_fts.rowid JOIN sources s ON s.id = p.source_id
      WHERE passages_fts MATCH ?${only} ORDER BY rank LIMIT ?`).all(`{${columns}} : (${match})`, ...args, SEEDS)
    const found = new Map<number, { row: Row; base: number }>()
    for (const [columns, share] of [['heading text', 1], ['hints', NOTES_SHARE]] as const) {
      const rows = search(columns)
      const best = -int(rows[0] ?? {}, 'rank') || 1
      for (const row of rows) {
        const known = found.get(int(row, 'id')), base = -int(row, 'rank') / best * share
        if (known === undefined) found.set(int(row, 'id'), { row, base })
        else known.base += base
      }
    }
    const total = int(db.prepare('SELECT COUNT(*) AS n FROM passages').get() ?? {}, 'n')
    const weights = this.wordWeights(db, words, total)
    const near = table === undefined ? undefined : this.near(db, table, question, sourceId)
    if (near !== undefined) {
      const one = db.prepare('SELECT p.*, s.title FROM passages p JOIN sources s ON s.id = p.source_id WHERE p.id = ?')
      for (const id of near.keys()) {
        const row = found.has(id) ? undefined : one.get(id)
        if (row !== undefined) found.set(id, { row, base: 0 })
      }
    }
    const seeds = [...found.values()]
    if (seeds.length === 0) return []
    const all = [...weights.values()].reduce((sum, weight) => sum + weight, 0) || 1
    const rarest = Math.log(1 + total / 2)
    const now = Date.now()
    // What proved useful before comes to mind more easily.
    const stronger = new Map<number, number>()
    const recalled = (row: Row, base: number, linked: boolean): Recalled => {
      const held = new Set(contentStems(`${text(row, 'heading')} ${text(row, 'text')} ${text(row, 'hints')}`))
      const coverage = [...weights].reduce((sum, [word, weight]) => held.has(word) ? sum + weight : sum, 0) / all
      const evidence = [...weights].reduce((sum, [word, weight]) => held.has(word) ? sum + weight / rarest : sum, 0)
      const shared = [...weights.keys()].filter(word => held.has(word)).length
      const days = Math.max(1, (now - int(row, 'used_at')) / DAY_MS)
      stronger.set(int(row, 'id'), int(row, 'uses') === 0 ? 1 : 1 + 0.15 * Math.log(1 + int(row, 'uses') * days ** -DECAY))
      return {
        passageId: int(row, 'id'), sourceId: text(row, 'source_id'), title: text(row, 'title'), heading: text(row, 'heading'),
        locator: text(row, 'locator'), text: text(row, 'text'),
        gist: gistOf(text(row, 'text'), GIST_CHARS, word => weights.get(word) ?? 0.02), score: base * (linked ? 1 : 0.15 + coverage), coverage, evidence, shared, linked,
      }
    }
    const seen = new Set<string>()
    // The same text in two sources is one memory.
    const fresh = (hit: Recalled): boolean => {
      const key = hit.text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '').slice(0, 400)
      if (seen.has(key)) return false
      seen.add(key)
      return true
    }
    let ranked = seeds.map(({ row, base }) => recalled(row, base, false))
    if (near !== undefined) {
      const best = Math.max(...ranked.map(hit => hit.score)) || 1
      ranked = ranked.map(hit => ({ ...hit, score: hit.score / best + NEAR_SHARE * (near.get(hit.passageId) ?? 0) }))
    }
    ranked = ranked.map(hit => ({ ...hit, score: hit.score * (stronger.get(hit.passageId) ?? 1) }))
    const direct = ranked.sort((a, b) => b.score - a.score).filter(fresh)
    const places = associate && limit >= 3 ? Math.max(1, Math.floor(limit / 4)) : 0
    const kept = direct.slice(0, limit)
    if (places === 0) return kept
    const ids = kept.map(hit => hit.passageId), matched = new Set(direct.map(hit => hit.passageId))
    const linked = this.associated(db, ids.slice(0, 2), new Set(weights.keys()), new Set(ids), sourceId)
      .map(({ row, strength }) => recalled(row, strength * (kept[0]?.score ?? 1), true))
      // One that also matched directly was counted as seen there and may still be the link.
      .filter(hit => matched.has(hit.passageId) || fresh(hit)).slice(0, places)
    // What is linked comes on top: in place of an answer it cost 4 of 54 of them.
    return [...kept, ...linked]
  }

  /** The table of meanings, or undefined when it cannot be read: recall then goes by words alone. */
  private async table(): Promise<Meaning | undefined> {
    this.meaning ??= Meaning.load().catch((error: unknown) => {
      // A package without its table still remembers, only less well.
      void error
      return undefined
    })
    return await this.meaning
  }

  /** The directions of all passages; only new passages are worked out. */
  private directionsNow(db: DatabaseSync, table: Meaning): Directions {
    const state = db.prepare('SELECT COUNT(*) AS n, COALESCE(MAX(id), 0) AS last, COALESCE(SUM(id), 0) AS sum FROM passages').get() ?? {}
    const version = `${int(state, 'n')}:${int(state, 'last')}:${int(state, 'sum')}`
    const before = this.directions
    if (before?.version === version) return before
    const known = new Map(before?.ids.map((id, i) => [id, i]))
    const words: Directions['words'] = before?.words ?? { places: new Map(), to: [] }
    const ids: number[] = []
    const all: Int8Array[][] = []
    const holds: Uint32Array[] = []
    for (const row of db.prepare('SELECT id, heading, text FROM passages').iterate()) {
      const id = int(row, 'id')
      const old = known.get(id)
      ids.push(id)
      all.push((old === undefined ? undefined : before?.all[old]) ?? directionsOf(table, text(row, 'heading'), text(row, 'text')))
      holds.push((old === undefined ? undefined : before?.holds[old])
        ?? Uint32Array.from(new Set(contentWords(`${text(row, 'heading')} ${text(row, 'text')}`)), (word) => {
          let place = words.places.get(word)
          if (place === undefined) {
            place = words.to.push(table.direction(word)) - 1
            words.places.set(word, place)
          }
          return place
        }))
    }
    const users = new Uint32Array(words.to.length)
    for (const own of holds) for (const place of own) users[place] = (users[place] ?? 0) + 1
    this.directions = { version, ids, all, holds, words, users }
    return this.directions
  }

  /**
   * The passages nearest to a question in meaning: as a whole, and word by word, where a word is also answered by one
   * that means the same.
   * @returns nearness by passage, the two views added, each from 0 to 1; undefined when the table cannot say.
   */
  private near(db: DatabaseSync, table: Meaning, question: string, sourceId: string | undefined): Map<number, number> | undefined {
    const asked = table.direction(question)
    if (asked === undefined) return undefined
    const { ids, all, holds, words, users } = this.directionsNow(db, table)
    const inside = sourceId === undefined ? undefined
      : new Set(db.prepare('SELECT id FROM passages WHERE source_id = ?').all(sourceId).map(row => int(row, 'id')))
    const singles = [...new Set(contentWords(question))].flatMap((word) => {
      const to = table.direction(word)
      // The rarer the more telling; a word the sources never use is the very one that needs another word for the same.
      const weight = Math.min(MOST_TELLING, Math.log(1 + ids.length / (1 + (users[words.places.get(word) ?? -1] ?? 0))))
      if (to === undefined || (weight < LEAST_TELLING && ids.length > NEAR)) return []
      const answers = Float32Array.from(words.to, other => other === undefined ? 0 : Math.max(0, alike(to, other) - UNLIKE) / (1 - UNLIKE))
      return [{ answers, weight }]
    })
    const total = singles.reduce((sum, one) => sum + one.weight, 0) || 1
    const whole = new Float32Array(ids.length)
    const single = new Float32Array(ids.length)
    for (const [i, id] of ids.entries()) {
      if (inside !== undefined && !inside.has(id)) continue
      for (const direction of all[i] ?? []) whole[i] = Math.max(whole[i] ?? 0, alike(asked, direction))
      const own = holds[i] ?? new Uint32Array()
      let sum = 0
      for (const { answers, weight } of singles) {
        let most = 0
        for (const place of own) most = Math.max(most, answers[place] ?? 0)
        sum += weight * most
      }
      single[i] = sum / total
    }
    const out = new Map<number, number>()
    for (const [values, floor] of [[whole, LEAST_WHOLE], [single, LEAST_SINGLE]] as const) {
      const order = Array.from(values, (value, i) => ({ value, i })).sort((a, b) => b.value - a.value)
      const least = order[NEAR]?.value ?? 0
      const span = (order[0]?.value ?? 0) - least + 1e-6
      for (const { value, i } of order.slice(0, NEAR)) {
        const id = ids[i] ?? 0
        if (value > least && value >= floor) out.set(id, (out.get(id) ?? 0) + (value - least) / span)
      }
    }
    return out
  }

  /**
   * What a request brings to mind unasked. Each of its sentences is a cue of its own, since a request also says how to
   * answer; a passage counts only when it holds most of a sentence's telling words, and enough of them.
   * @param request - the request.
   * @param limit - most passages.
   * @returns passages that surely fit, the best first, linked ones last.
   */
  async remind(request: string, limit: number): Promise<Recalled[]> {
    const cues = request.split(/(?<=[.!?;\u0964\u3002])\s+|\n+/u).map(part => part.trim()).filter(part => part !== '').slice(0, 8)
    const found = new Map<number, Recalled>()
    for (const cue of cues) {
      const hits = await this.recall(cue, 4)
      const sure = hits.filter(hit => !hit.linked && hit.shared >= SURE_WORDS
        && hit.coverage >= SURE_COVERAGE && hit.evidence >= SURE_EVIDENCE)
      // What a sure memory leads on to comes along with it.
      for (const hit of sure.length === 0 ? [] : [...sure, ...hits.filter(one => one.linked).slice(0, 1)]) {
        const known = found.get(hit.passageId)
        if (known === undefined || known.score < hit.score) found.set(hit.passageId, hit)
      }
    }
    return [...found.values()].sort((a, b) => Number(a.linked) - Number(b.linked) || b.evidence - a.evidence).slice(0, limit)
  }

  /** Passages that share telling concepts with the ones found, apart from what the question itself named. */
  private associated(
    db: DatabaseSync, from: readonly number[], asked: ReadonlySet<string>, exclude: ReadonlySet<number>, sourceId: string | undefined,
  ): { row: Row; strength: number }[] {
    const concepts = new Map<number, number>()
    const own = db.prepare('SELECT m.concept_id, m.weight, c.key FROM mentions m JOIN concepts c ON c.id = m.concept_id WHERE m.passage_id = ?')
    const learned = db.prepare('SELECT b AS other, weight FROM links WHERE a = ? UNION ALL SELECT a AS other, weight FROM links WHERE b = ?')
    for (const [at, id] of from.entries()) {
      for (const row of own.all(id)) {
        if (text(row, 'key').split(' ').every(word => asked.has(word))) continue
        const concept = int(row, 'concept_id'), weight = int(row, 'weight') / (at + 1)
        concepts.set(concept, Math.max(concepts.get(concept) ?? 0, weight))
        // Concepts that were useful together before call each other up too.
        for (const link of learned.all(concept, concept)) {
          const other = int(link, 'other')
          concepts.set(other, Math.max(concepts.get(other) ?? 0, weight * int(link, 'weight') / (int(link, 'weight') + 4)))
        }
      }
    }
    const holders = db.prepare('SELECT passage_id, weight FROM mentions WHERE concept_id = ? LIMIT ?')
    const strengths = new Map<number, number>()
    for (const [concept, weight] of concepts) {
      const rows = holders.all(concept, FAN_OUT + 1)
      // What very many passages mention leads nowhere in particular.
      if (rows.length > FAN_OUT) continue
      for (const row of rows) {
        const id = int(row, 'passage_id')
        if (!exclude.has(id)) strengths.set(id, (strengths.get(id) ?? 0) + weight * int(row, 'weight') / Math.log(1 + rows.length))
      }
    }
    const one = db.prepare('SELECT p.*, s.title FROM passages p JOIN sources s ON s.id = p.source_id WHERE p.id = ?')
    const top = [...strengths].sort((a, b) => b[1] - a[1]).slice(0, 12)
    const most = top[0]?.[1] ?? 1
    return top.flatMap(([id, strength]) => {
      const row = one.get(id)
      return row === undefined || (sourceId !== undefined && text(row, 'source_id') !== sourceId) ? [] : [{ row, strength: strength / most * 0.5 }]
    })
  }

  /**
   * How telling each word of a question is: the rarer in what was studied, the more. A word never studied counts little,
   * since most requests also hold words that have nothing to do with their subject ("answer in one sentence").
   */
  private wordWeights(db: DatabaseSync, words: readonly string[], total: number): Map<string, number> {
    const count = db.prepare('SELECT COUNT(*) AS n FROM passages_fts WHERE passages_fts MATCH ?')
    return new Map(words.map((word) => {
      const holders = int(count.get(`"${word}"`) ?? {}, 'n')
      return [stem(word), Math.log(1 + total / (1 + holders)) * (holders === 0 ? UNKNOWN_WORD : 1)]
    }))
  }

  /**
   * Find how two things are connected: the shortest chain of passages from one to the other, each sharing a telling
   * concept with the next, through any source.
   * @param from - the one thing.
   * @param to - the other.
   * @returns the chain with the concept that leads on from each passage, empty when nothing links them.
   */
  async connect(from: string, to: string): Promise<{ hit: Recalled; via: string }[]> {
    const db = await this.open()
    const starts = await this.recall(from, 3, undefined, false), ends = await this.recall(to, 3, undefined, false)
    // One passage about both is the shortest connection there is.
    const both = (await this.recall(`${from} ${to}`, 6, undefined, false)).find(hit => hit.coverage >= BOTH_COVERAGE)
    if (both !== undefined) return [{ hit: both, via: '' }]
    const goals = new Map(ends.filter(hit => hit.coverage >= CONNECT_COVERAGE).map(hit => [hit.passageId, hit]))
    const near = starts.filter(hit => hit.coverage >= CONNECT_COVERAGE)
    if (goals.size === 0 || near.length === 0) return []
    const own = db.prepare('SELECT m.concept_id, c.label FROM mentions m JOIN concepts c ON c.id = m.concept_id WHERE m.passage_id = ? ORDER BY m.weight DESC')
    const holders = db.prepare('SELECT passage_id FROM mentions WHERE concept_id = ? ORDER BY weight DESC LIMIT ?')
    const cameFrom = new Map<number, { previous: number; via: string } | undefined>(near.map(hit => [hit.passageId, undefined]))
    const followed = new Set<number>()
    let edge = near.map(hit => hit.passageId), end = edge.find(id => goals.has(id))
    for (let step = 0; end === undefined && step < CONNECT_STEPS && edge.length > 0; step += 1) {
      const next: number[] = []
      for (const id of edge) {
        for (const row of own.all(id)) {
          const concept = int(row, 'concept_id')
          if (followed.has(concept)) continue
          followed.add(concept)
          const others = holders.all(concept, FAN_OUT + 1)
          if (others.length > FAN_OUT) continue
          for (const other of others) {
            const passage = int(other, 'passage_id')
            if (cameFrom.has(passage)) continue
            cameFrom.set(passage, { previous: id, via: text(row, 'label') })
            next.push(passage)
          }
        }
      }
      end = next.find(id => goals.has(id))
      edge = next
    }
    if (end === undefined) return []
    const chain: { id: number; via: string }[] = [{ id: end, via: '' }]
    for (let at = cameFrom.get(end); at !== undefined; at = cameFrom.get(at.previous)) chain.unshift({ id: at.previous, via: at.via })
    const one = db.prepare('SELECT p.*, s.title FROM passages p JOIN sources s ON s.id = p.source_id WHERE p.id = ?')
    const known = new Map([...near, ...goals.values()].map(hit => [hit.passageId, hit]))
    return chain.flatMap(({ id, via }, at) => {
      const row = one.get(id)
      if (row === undefined) return []
      const words = new Set(contentStems(`${chain[at - 1]?.via ?? ''} ${via} ${from} ${to}`))
      const hit = known.get(id) ?? {
        passageId: id, sourceId: text(row, 'source_id'), title: text(row, 'title'), heading: text(row, 'heading'), locator: text(row, 'locator'),
        text: text(row, 'text'), gist: '', score: 0, coverage: 0, evidence: 0, shared: 0, linked: true,
      }
      return [{ hit: { ...hit, gist: gistOf(hit.text, GIST_CHARS, word => words.has(word) ? 1 : 0.02) }, via }]
    })
  }

  /**
   * Strengthen what proved useful: the passages used, and the links between concepts that were used together.
   * @param passageIds - passages an answer relied on.
   */
  async reinforce(passageIds: readonly number[]): Promise<void> {
    if (passageIds.length === 0) return
    const db = await this.open()
    const now = Date.now()
    this.write(db, () => {
      const use = db.prepare('UPDATE passages SET uses = uses + 1, used_at = ? WHERE id = ?')
      for (const id of passageIds) use.run(now, id)
      if (passageIds.length < 2) return
      const top = db.prepare('SELECT concept_id FROM mentions WHERE passage_id = ? ORDER BY weight DESC LIMIT 4')
      const groups = passageIds.slice(0, 6).map(id => top.all(id).map(row => int(row, 'concept_id')))
      const link = db.prepare(`INSERT INTO links VALUES (?, ?, 1, ?)
        ON CONFLICT(a, b) DO UPDATE SET weight = MIN(weight + 1, 20), used_at = excluded.used_at`)
      for (const [i, left] of groups.entries()) {
        for (const right of groups.slice(i + 1)) {
          for (const a of left) for (const b of right) if (a !== b) link.run(Math.min(a, b), Math.max(a, b), now)
        }
      }
    })
  }

  /**
   * What sleep does: links nobody used fade and disappear, concepts nothing mentions go, and the index is put in order.
   * Studied passages are never dropped, only {@link KnowledgeStore.forget} removes them.
   * @returns links that disappeared.
   */
  async sleep(): Promise<number> {
    const db = await this.open()
    const faded = this.write(db, () => {
      db.prepare('UPDATE links SET weight = weight * 0.9 WHERE used_at < ?').run(Date.now() - 7 * DAY_MS)
      const gone = Number(db.prepare('DELETE FROM links WHERE weight < 0.3').run().changes)
      this.dropOrphans(db)
      return gone
    })
    db.exec("INSERT INTO passages_fts(passages_fts) VALUES ('optimize'); PRAGMA optimize;")
    return faded
  }

  /**
   * Add search hints to passages: other words for what they say.
   * @param hints - passage id and hint text.
   */
  async addHints(hints: ReadonlyMap<number, string>): Promise<void> {
    const db = await this.open()
    this.write(db, () => {
      const set = db.prepare('UPDATE passages SET hints = ? WHERE id = ?')
      const read = db.prepare('SELECT hints FROM passages WHERE id = ?')
      for (const [id, hint] of hints) {
        const cues = hintLines(text(read.get(id) ?? { hints: '' }, 'hints'), true)
        set.run([hint, cues].filter(part => part !== '').join('\n'), id)
      }
    })
  }

  /**
   * Let passages be found by the words a person used when they helped: recalling something strengthens its cues.
   * @param passageIds - the passages an answer drew on.
   * @param request - what the person asked.
   */
  async learnCue(passageIds: readonly number[], request: string): Promise<void> {
    const db = await this.open()
    const total = int(db.prepare('SELECT COUNT(*) AS n FROM passages').get() ?? {}, 'n')
    const count = db.prepare('SELECT COUNT(*) AS n FROM passages_fts WHERE passages_fts MATCH ?')
    // Words that many passages hold tell none of them apart.
    const words = contentWords(request).slice(0, 40).filter(word => int(count.get(`"${word}"`) ?? {}, 'n') <= Math.max(3, total * 0.03)).slice(0, CUE_WORDS)
    if (words.length === 0) return
    const read = db.prepare('SELECT heading, text, hints FROM passages WHERE id = ?')
    this.write(db, () => {
      const set = db.prepare('UPDATE passages SET hints = ? WHERE id = ?')
      for (const id of passageIds) {
        const row = read.get(id)
        if (row === undefined) continue
        const held = new Set(contentStems(`${text(row, 'heading')} ${text(row, 'text')} ${text(row, 'hints')}`))
        const fresh = words.filter(word => !held.has(stem(word)))
        if (fresh.length > 0) set.run(`${text(row, 'hints')}\n${CUE}${fresh.join(' ')}`.trim().slice(-MAX_HINT_CHARS), id)
      }
    })
  }

  /**
   * Say whether a source is still to get notes; a process may end while they are taken.
   * @param sourceId - the source.
   * @param wanted - whether notes are missing.
   */
  async setNoting(sourceId: string, wanted: boolean): Promise<void> {
    const db = await this.open()
    db.prepare('UPDATE sources SET noting = ? WHERE id = ?').run(wanted ? 1 : 0, sourceId)
  }

  /**
   * Sources whose notes were not finished.
   * @returns their ids.
   */
  async unfinished(): Promise<string[]> {
    const db = await this.open()
    return db.prepare('SELECT id FROM sources WHERE noting = 1 ORDER BY studied_at').all().map(row => text(row, 'id'))
  }

  /**
   * The passages of a source in order.
   * @param sourceId - the source.
   * @param bare - only those without notes.
   * @returns ids and texts.
   */
  async passagesOf(sourceId: string, bare: boolean = false): Promise<{ id: number; heading: string; text: string }[]> {
    const db = await this.open()
    return db.prepare('SELECT id, heading, text, hints FROM passages WHERE source_id = ? ORDER BY seq').all(sourceId)
      .filter(row => !bare || hintLines(text(row, 'hints'), false) === '')
      .map(row => ({ id: int(row, 'id'), heading: text(row, 'heading'), text: text(row, 'text') }))
  }
}
