/**
 * What was learned as plain data, so that a person can keep it, read it and take it to another computer.
 * @module @hackdevcode/dsh-memory-store/transfer
 */

import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { MemoryStoreError } from './errors.ts'
import { normalizeTags } from './schema.ts'
import type { ProceduralPlaybook } from './types.ts'

/** One fact of an exported memory. */
export interface LearnedFact {
  readonly content: string
  readonly tags: readonly string[]
  readonly scope: string
  readonly importance: number
  readonly createdAt: number
  readonly updatedAt: number
  /** When it was set aside; absent for one that still counts. */
  readonly archivedAt?: number
}
/** One lesson of an exported memory. */
export interface LearnedLesson {
  readonly name: string
  readonly domain: string
  readonly trigger: string
  readonly steps: readonly string[]
  readonly successCount: number
  readonly failureCount: number
  readonly createdAt: number
  readonly updatedAt: number
}
/** Everything the memory holds. */
export interface LearnedMemory {
  readonly facts: readonly LearnedFact[]
  readonly lessons: readonly LearnedLesson[]
}

/** Reads the fields of one entry of a file, and says which one is wrong. */
class Entry {
  private readonly fields: Readonly<Record<string, unknown>>

  constructor(raw: unknown, private readonly name: string) {
    if (typeof raw !== 'object' || raw === null) throw this.wrong('is not an entry')
    this.fields = Object.fromEntries(Object.entries(raw))
  }

  private wrong(what: string): MemoryStoreError {
    return new MemoryStoreError(`This is not a file of learned things: ${this.name} ${what}`, 'MEMORY_INVALID_ARGUMENT')
  }

  text(field: string): string {
    const value = this.fields[field]
    if (typeof value !== 'string' || value.trim() === '') throw this.wrong(`has no ${field}`)
    return value.trim()
  }

  texts(field: string): string[] {
    const value = this.fields[field]
    if (!Array.isArray(value)) throw this.wrong(`has no ${field}`)
    return value.map((item: unknown) => {
      if (typeof item !== 'string') throw this.wrong(`has a wrong ${field}`)
      return item
    })
  }

  number(field: string, most: number = Number.MAX_SAFE_INTEGER): number {
    const value = this.fields[field]
    if (typeof value !== 'number' || !(value >= 0 && value <= most)) throw this.wrong(`has a wrong ${field}`)
    return value
  }

  has(field: string): boolean {
    return this.fields[field] !== undefined && this.fields[field] !== null
  }
}

function factOf(entry: Entry): LearnedFact {
  return {
    content: entry.text('content'), tags: entry.texts('tags'), scope: entry.text('scope'), importance: entry.number('importance', 1),
    createdAt: Math.trunc(entry.number('createdAt')), updatedAt: Math.trunc(entry.number('updatedAt')),
    ...entry.has('archivedAt') ? { archivedAt: Math.trunc(entry.number('archivedAt')) } : {},
  }
}

function lessonOf(entry: Entry): LearnedLesson {
  const steps = entry.texts('steps').map(step => step.trim()).filter(step => step !== '')
  if (steps.length === 0) entry.text('steps')
  return {
    name: entry.text('name'), domain: entry.text('domain'), trigger: entry.text('trigger'), steps,
    successCount: Math.trunc(entry.number('successCount')), failureCount: Math.trunc(entry.number('failureCount')),
    createdAt: Math.trunc(entry.number('createdAt')), updatedAt: Math.trunc(entry.number('updatedAt')),
  }
}

/** How much of what was brought in was new here. */
export interface BroughtIn {
  readonly facts: number
  readonly lessons: number
}

/**
 * Read everything, set-aside facts too.
 * @param db - the open database.
 * @returns facts and lessons, the oldest first.
 */
export function readLearned(db: DatabaseSync): LearnedMemory {
  const facts = db.prepare(`SELECT content, tags_json, scope, importance, created_at AS createdAt, updated_at AS updatedAt, archived_at AS archivedAt
    FROM episodic_memories ORDER BY created_at, id`).all()
    .map(row => factOf(new Entry({ ...row, tags: JSON.parse(String(row['tags_json'])) as unknown }, 'a fact')))
  const lessons = db.prepare(`SELECT name, domain, trigger, steps_json, success_count AS successCount, failure_count AS failureCount,
    created_at AS createdAt, updated_at AS updatedAt FROM procedural_playbooks ORDER BY created_at, id`).all()
    .map(row => lessonOf(new Entry({ ...row, steps: JSON.parse(String(row['steps_json'])) as unknown }, 'a lesson')))
  return { facts, lessons }
}

/**
 * Check data that came from a file.
 * @param raw - the parsed file.
 * @returns the memory it holds.
 * @throws MemoryStoreError `MEMORY_INVALID_ARGUMENT` naming the first thing that is wrong.
 */
export function parseLearned(raw: unknown): LearnedMemory {
  const list = (field: 'facts' | 'lessons'): unknown[] => {
    const value: unknown = typeof raw === 'object' && raw !== null ? Reflect.get(raw, field) : undefined
    if (!Array.isArray(value)) throw new MemoryStoreError(`This is not a file of learned things: it has no ${field}`, 'MEMORY_INVALID_ARGUMENT')
    return value
  }
  return {
    facts: list('facts').map((fact, index) => factOf(new Entry(fact, `fact ${String(index + 1)}`))),
    lessons: list('lessons').map((lesson, index) => lessonOf(new Entry(lesson, `lesson ${String(index + 1)}`))),
  }
}

/**
 * Add what is not known here yet, and take the newer wording of a lesson that is. Nothing that is here is replaced by
 * something older, and nothing is removed; the caller runs it in one transaction.
 * @param db - the open database.
 * @param learned - what another memory held.
 * @param nameFor - the name a lesson of a folder is kept under, and the lesson that has it now.
 * @returns how much was new or newer.
 */
export function mergeLearned(
  db: DatabaseSync, learned: LearnedMemory,
  nameFor: (db: DatabaseSync, wanted: string, domain: string) => { name: string; before?: ProceduralPlaybook },
): BroughtIn {
  const known = new Map(db.prepare('SELECT id, content, scope, tags_json, importance, updated_at, accessed_at, archived_at FROM episodic_memories').all()
    .map(row => [keyOf(String(row['content']), String(row['scope'])), row]))
  const change = db.prepare('UPDATE episodic_memories SET tags = ?, tags_json = ?, importance = ?, updated_at = ?, archived_at = ? WHERE id = ?')
  const addFact = db.prepare(`INSERT INTO episodic_memories (
    id, content, tags, tags_json, scope, importance, created_at, updated_at, accessed_at, access_count, archived_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`)
  let facts = 0, lessons = 0
  for (const fact of learned.facts) {
    const key = keyOf(fact.content, fact.scope)
    const here = known.get(key)
    const tags = normalizeTags(fact.tags)
    if (here !== undefined) {
      // Whichever memory heard of it last knows whether it still holds, and what else is known about it.
      const last = Math.max(fact.updatedAt, fact.archivedAt ?? 0)
      // Set aside there may only mean unused there: a fact that came up here since then is in use.
      const used = fact.archivedAt === undefined ? 0 : Number(here['accessed_at'] ?? 0)
      const lastHere = Math.max(Number(here['updated_at']), Number(here['archived_at'] ?? 0), used)
      if (last <= lastHere || here['id'] === undefined) continue
      change.run(tags.join(' '), JSON.stringify(tags), Math.max(fact.importance, Number(here['importance'])), fact.updatedAt, fact.archivedAt ?? null, String(here['id']))
      facts++
      continue
    }
    known.set(key, {})
    addFact.run(randomUUID(), fact.content.normalize('NFC'), tags.join(' '), JSON.stringify(tags), fact.scope, fact.importance,
      fact.createdAt, fact.updatedAt, fact.updatedAt, fact.archivedAt ?? null)
    facts++
  }
  const put = db.prepare(`INSERT INTO procedural_playbooks (
    id, name, domain, trigger, steps_json, success_count, failure_count, created_at, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(name) DO UPDATE SET domain = excluded.domain, trigger = excluded.trigger, steps_json = excluded.steps_json,
    success_count = MAX(success_count, excluded.success_count), failure_count = MAX(failure_count, excluded.failure_count),
    best_calls = NULL, updated_at = excluded.updated_at`)
  for (const lesson of learned.lessons) {
    // A lesson of one folder never takes the place of the one another folder has under the same name.
    const { name, before } = nameFor(db, lesson.name, lesson.domain)
    if (before !== undefined && before.updatedAt >= lesson.updatedAt) continue
    put.run(randomUUID(), name, lesson.domain, lesson.trigger, JSON.stringify(lesson.steps), lesson.successCount,
      lesson.failureCount, lesson.createdAt, lesson.updatedAt)
    lessons++
  }
  return { facts, lessons }
}

/** The same sentence in the same place is the same fact. */
function keyOf(content: string, scope: string): string {
  return `${scope}\n${content.normalize('NFC').toLowerCase().replace(/\s+/gu, ' ').trim()}`
}
