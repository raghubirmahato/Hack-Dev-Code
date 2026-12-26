/**
 * SQLite DDL, FTS5 query sanitization, BM25 normalization, and cosine similarity
 * helpers for {@link MemoryStoreService}.
 * @module @hackdevcode/dsh-memory-store/schema
 */

import { MemoryStoreError } from './errors.ts'

/** SQLite schema creating episodic FTS5 tables, sync triggers, and procedural playbooks. */
export const MEMORY_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS episodic_memories (
  id TEXT PRIMARY KEY,
  content TEXT NOT NULL,
  tags TEXT NOT NULL,
  tags_json TEXT NOT NULL,
  scope TEXT NOT NULL,
  session_id TEXT,
  importance REAL NOT NULL,
  embedding_json TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  accessed_at INTEGER NOT NULL,
  access_count INTEGER NOT NULL DEFAULT 0,
  -- Set aside: no longer brought up by itself, still found by a search, and back at once when it is told again.
  archived_at INTEGER
);

CREATE VIRTUAL TABLE IF NOT EXISTS episodic_memories_fts USING fts5(
  content,
  tags,
  content='episodic_memories',
  content_rowid='rowid'
);

CREATE TRIGGER IF NOT EXISTS episodic_memories_ai AFTER INSERT ON episodic_memories BEGIN
  INSERT INTO episodic_memories_fts(rowid, content, tags)
  VALUES (new.rowid, new.content, new.tags);
END;

CREATE TRIGGER IF NOT EXISTS episodic_memories_ad AFTER DELETE ON episodic_memories BEGIN
  INSERT INTO episodic_memories_fts(episodic_memories_fts, rowid, content, tags)
  VALUES ('delete', old.rowid, old.content, old.tags);
END;

CREATE TRIGGER IF NOT EXISTS episodic_memories_au AFTER UPDATE OF content, tags ON episodic_memories BEGIN
  INSERT INTO episodic_memories_fts(episodic_memories_fts, rowid, content, tags)
  VALUES ('delete', old.rowid, old.content, old.tags);
  INSERT INTO episodic_memories_fts(rowid, content, tags)
  VALUES (new.rowid, new.content, new.tags);
END;

CREATE INDEX IF NOT EXISTS idx_episodic_scope_importance
  ON episodic_memories (scope, importance DESC, updated_at DESC);

CREATE TABLE IF NOT EXISTS procedural_playbooks (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  domain TEXT NOT NULL,
  trigger TEXT NOT NULL,
  steps_json TEXT NOT NULL,
  success_count INTEGER NOT NULL DEFAULT 0,
  failure_count INTEGER NOT NULL DEFAULT 0,
  best_calls INTEGER,
  last_used_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_playbooks_domain_success
  ON procedural_playbooks (domain, success_count DESC, updated_at DESC);

-- What a conversation gave and nobody has looked back on yet, so it survives a quit or a lost connection.
CREATE TABLE IF NOT EXISTS pending_looks (
  id TEXT PRIMARY KEY,
  look_json TEXT NOT NULL,
  tries INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
`

/** Maximum number of distinct lexical terms included in a single FTS5 `MATCH` expression. */
const MAX_FTS5_TOKENS = 64

/**
 * Extract safe lexical tokens from a free-form query string for SQLite FTS5 `MATCH`.
 * @param query - raw query string supplied by a caller or tool argument.
 * @returns deduplicated lowercase tokens safe for quoted FTS5 matching.
 */
export function tokenizeSearchTerms(query: string): string[] {
  const matches = query.normalize('NFC').toLowerCase().match(/[\p{L}\p{M}\p{N}_]+/gu) ?? []
  const seen = new Set<string>()
  const tokens: string[] = []
  for (const token of matches) {
    if (token.length === 0 || seen.has(token)) continue
    seen.add(token)
    tokens.push(token)
  }
  return tokens
}

/** Words that say nothing about a subject. */
const FILLER_WORDS: ReadonlySet<string> = new Set((
  'a about after all also am an and any are as at be been before being but by can could did do does doing for from had has have having he her '
  + 'here him his how i if in into is it its just me more most my no not of off on once only or other our out over own same she should so some '
  + 'such than that the their them then there these they this those to too under until up very was we were what when where which while who whom '
  + 'why will with would you your yours'
).split(' '))

/**
 * The words of a query that say something about its subject.
 * @param query - raw search query.
 * @returns its tokens without filler words, or all of them when it holds nothing else.
 */
export function tellingTerms(query: string): string[] {
  const all = tokenizeSearchTerms(query)
  // "the" in a request and in a lesson says nothing about either; a query of filler words alone is searched as it is.
  const telling = all.filter(token => !FILLER_WORDS.has(token))
  return telling.length > 0 ? telling : all
}

/**
 * Build a sanitized SQLite FTS5 `MATCH` expression from free-form text.
 * Uses `OR` across quoted terms so BM25 naturally rewards rows matching more terms
 * without failing on punctuation, FTS5 syntax operators, or excessive token counts.
 * @param query - raw search query.
 * @returns FTS5 `MATCH` expression, or `undefined` when no searchable tokens exist.
 */
export function buildFts5Query(query: string): string | undefined {
  const tokens = tellingTerms(query).slice(0, MAX_FTS5_TOKENS)
  if (tokens.length === 0) return undefined
  return tokens.map(token => `"${token.replace(/"/gu, '""')}"`).join(' OR ')
}

/**
 * Convert SQLite FTS5 `bm25()` output (where more negative means better match)
 * into a bounded relevance score in `(0, 1]`.
 * @param bm25Value - raw numeric rank returned by `bm25(episodic_memories_fts)`.
 * @returns positive score in `[0, 1]` where larger values represent stronger matches.
 */
export function normalizeBm25Score(bm25Value: number): number {
  if (!Number.isFinite(bm25Value)) return 0
  return 1 / (1 + Math.exp(Math.max(-50, Math.min(50, bm25Value))))
}

/**
 * Validate an embedding vector to guarantee non-empty finite numeric entries.
 * @param vector - candidate embedding vector.
 * @param label - diagnostic label naming the vector source.
 * @returns shallow copy of the validated numeric array.
 */
export function validateEmbeddingVector(vector: readonly number[], label: string): number[] {
  if (!Array.isArray(vector) || vector.length === 0) {
    throw new MemoryStoreError(`${label} must be a non-empty array of finite numbers`, 'MEMORY_VECTOR_INVALID')
  }
  const out: number[] = []
  for (const value of vector) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new MemoryStoreError(`${label} contains a non-finite value`, 'MEMORY_VECTOR_INVALID')
    }
    out.push(value)
  }
  return out
}

/**
 * Compute normalized cosine similarity in `[0, 1]` between two equal-length vectors.
 * Returns `undefined` when dimensions differ, either vector contains non-finite values,
 * or either vector has zero or non-finite magnitude.
 * @param a - first embedding vector.
 * @param b - second embedding vector.
 * @returns normalized similarity `(cos + 1) / 2` in `[0, 1]`, or `undefined` if incomparable.
 */
export function normalizedCosineSimilarity(a: readonly number[], b: readonly number[]): number | undefined {
  if (a.length === 0 || a.length !== b.length) return undefined
  let dot = 0
  let normA = 0
  let normB = 0
  for (let i = 0; i < a.length; i += 1) {
    const av = a[i]
    const bv = b[i]
    if (av === undefined || bv === undefined || !Number.isFinite(av) || !Number.isFinite(bv)) return undefined
    dot += av * bv
    normA += av * av
    normB += bv * bv
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB)
  if (!Number.isFinite(dot) || !Number.isFinite(denom) || denom <= 0) return undefined
  const raw = Math.max(-1, Math.min(1, dot / denom))
  return (raw + 1) / 2
}

/**
 * Normalize and deduplicate a list of memory tags.
 * @param tags - optional raw tag strings.
 * @returns sorted, trimmed, lowercase non-empty unique tags.
 */
export function normalizeTags(tags: readonly string[] | undefined): string[] {
  if (tags === undefined) return []
  const unique = new Set<string>()
  for (const tag of tags) {
    const cleaned = tag.normalize('NFC').trim().toLowerCase()
    if (cleaned.length > 0) unique.add(cleaned)
  }
  return [...unique].sort()
}
