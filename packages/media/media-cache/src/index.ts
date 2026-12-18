/**
 * SQLite media cache keyed by content hash, entry kind (`ocr_text`, `image_description`,
 * `audio_transcript`), and pipeline version. Lazy-opens `node:sqlite` on first use.
 * @module @hackdevcode/dsh-media-cache
 */

import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { Context, Service } from '@hackdevcode/cordis'
import z from '@hackdevcode/schemastery'
import { resolveDshHome } from '@hackdevcode/dsh-home-paths'

declare module '@hackdevcode/cordis' {
  interface Context {
    mediaCache: MediaCache
  }
}

/** Well-known media artifact categories stored in {@link MediaCache}. */
export type MediaCacheKind = 'ocr_text' | 'image_description' | 'audio_transcript' | (string & {})

/** Configuration for {@link MediaCache}. */
export interface Config {
  /** Path to the SQLite database file; defaults to `<home>/cache/media-cache.sqlite`. */
  dbPath?: string
  /** Maximum cached entries retained before least-recently-used rows are pruned. */
  maxEntries?: number
  /** Maximum total size of cached JSON payloads retained, in UTF-8 bytes, before least-recently-used rows are pruned. */
  maxBytes?: number
}

/**
 * Compute a `sha256:<hex>` content digest of a file on disk via streaming I/O.
 * @param filePath - local path to hash.
 * @returns `sha256:` prefixed lowercase hex digest.
 */
export async function hashFileContent(filePath: string): Promise<string> {
  const hash = createHash('sha256')
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(filePath)
    stream.on('data', (chunk: Buffer | string) => { hash.update(chunk) })
    stream.on('error', reject)
    stream.on('end', resolve)
  })
  return `sha256:${hash.digest('hex')}`
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS media_cache (
  content_hash TEXT NOT NULL,
  kind TEXT NOT NULL,
  pipeline_version TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_accessed_at INTEGER NOT NULL,
  PRIMARY KEY (content_hash, kind, pipeline_version)
);
CREATE INDEX IF NOT EXISTS idx_media_cache_lru ON media_cache (last_accessed_at ASC);
`

/**
 * Persistent SQLite cache for derived media outputs (OCR text, image descriptions,
 * and audio transcripts), keyed by `(contentHash, kind, pipelineVersion)`.
 */
export class MediaCache extends Service {
  /** Configuration schema validated by the Cordis loader. */
  static Config: z<Config> = z.object({
    dbPath: z.string().description('SQLite file path for cached OCR, vision descriptions, and transcripts; defaults under Hack Dev Code home.'),
    maxEntries: z.natural().min(10).max(500_000).default(5_000).description('Maximum cached media entries kept before LRU eviction.'),
    maxBytes: z.natural().min(1).max(1024 * 1024 * 1024).default(64 * 1024 * 1024).description('Maximum total UTF-8 bytes of cached JSON payloads before LRU eviction; single entries larger than this are not cached.'),
  })

  private readonly dbPath: string
  private readonly maxEntries: number
  private readonly maxBytes: number
  private db: DatabaseSync | undefined
  private opening: Promise<DatabaseSync> | undefined
  private closeGeneration = 0
  private disposed = false
  private lastTick = 0
  private readonly inFlight = new Map<string, Promise<unknown>>()

  /**
   * @param ctx - Host context owning the service lifecycle.
   * @param config - database path and eviction limit.
   */
  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'mediaCache')
    this.dbPath = config.dbPath && config.dbPath.trim().length > 0
      ? config.dbPath
      : join(resolveDshHome(), 'cache', 'media-cache.sqlite')
    this.maxEntries = Math.max(1, Math.floor(config.maxEntries ?? 5_000))
    this.maxBytes = Math.max(1, Math.floor(config.maxBytes ?? 64 * 1024 * 1024))
    ctx.effect(() => () => {
      this.disposed = true
      this.close()
    }, 'media-cache: close sqlite')
  }

  /** Monotonic access timestamp so same-millisecond reads and writes preserve strict LRU order. */
  private nextAccessTimestamp(): number {
    this.lastTick = Math.max(Date.now(), this.lastTick + 1)
    return this.lastTick
  }

  private isDisposed(): boolean {
    return this.disposed
  }

  /** Whether `close()` or disposal ran after `open()` captured `generation`. */
  private isStaleOpen(generation: number): boolean {
    return this.disposed || generation !== this.closeGeneration
  }

  private async open(): Promise<DatabaseSync> {
    if (this.disposed) {
      throw /* plain-error: MediaCache lifecycle invariant; caller invoked a disposed cache. */ new Error(
        'MediaCache has been disposed',
      )
    }
    if (this.db !== undefined) return this.db
    if (this.opening !== undefined) return this.opening
    const generation = this.closeGeneration
    this.opening = (async () => {
      if (this.dbPath !== ':memory:') {
        await mkdir(dirname(this.dbPath), { recursive: true })
      }
      if (this.isStaleOpen(generation)) {
        throw /* plain-error: MediaCache lifecycle cancellation when closed mid-open. */ new Error(
          'MediaCache was closed while opening',
        )
      }
      const sqlite = await import('node:sqlite')
      if (this.isStaleOpen(generation)) {
        throw /* plain-error: MediaCache lifecycle cancellation when closed mid-open. */ new Error(
          'MediaCache was closed while opening',
        )
      }
      const db = new sqlite.DatabaseSync(this.dbPath)
      try {
        if (this.isStaleOpen(generation)) {
          db.close()
          throw /* plain-error: MediaCache lifecycle cancellation when closed mid-open. */ new Error(
            'MediaCache was closed while opening',
          )
        }
        db.exec('PRAGMA busy_timeout = 5000;')
        db.exec('PRAGMA journal_mode = WAL;')
        db.exec('PRAGMA synchronous = NORMAL;')
        db.exec(SCHEMA_SQL)
        const maxRow = db.prepare('SELECT MAX(last_accessed_at) AS max_ts FROM media_cache').get() as { max_ts?: unknown } | undefined
        if (typeof maxRow?.max_ts === 'number' && Number.isFinite(maxRow.max_ts)) {
          this.lastTick = Math.max(this.lastTick, maxRow.max_ts)
        }
        this.db = db
        return db
      } catch (error: unknown) {
        try {
          db.close()
        } catch (_alreadyClosed) {
          // Database may already be closed when unwinding a failed or aborted open.
        }
        throw error
      }
    })().finally(() => {
      this.opening = undefined
    })
    return this.opening
  }

  /**
   * Read one cached value by content hash, kind, and pipeline version.
   * @param contentHash - content digest (for example `sha256:...`).
   * @param kind - entry kind (`ocr_text`, `image_description`, `audio_transcript`).
   * @param pipelineVersion - version string identifying the model/prompt/settings pipeline.
   * @returns deserialized value, or `undefined` on a cache miss.
   */
  async get<T>(contentHash: string, kind: MediaCacheKind, pipelineVersion: string): Promise<T | undefined> {
    const db = await this.open()
    const row = db
      .prepare('SELECT payload FROM media_cache WHERE content_hash = ? AND kind = ? AND pipeline_version = ?')
      .get(contentHash, kind, pipelineVersion) as { payload?: unknown } | undefined
    if (row === undefined) return undefined
    if (typeof row.payload !== 'string') {
      db.prepare('DELETE FROM media_cache WHERE content_hash = ? AND kind = ? AND pipeline_version = ?')
        .run(contentHash, kind, pipelineVersion)
      return undefined
    }
    let value: T
    try {
      value = JSON.parse(row.payload) as T
    } catch (_damagedPayload) {
      // Corrupt cached JSON is evicted cleanly so the caller recomputes fresh output.
      db.prepare('DELETE FROM media_cache WHERE content_hash = ? AND kind = ? AND pipeline_version = ?')
        .run(contentHash, kind, pipelineVersion)
      return undefined
    }
    db.prepare('UPDATE media_cache SET last_accessed_at = ? WHERE content_hash = ? AND kind = ? AND pipeline_version = ?')
      .run(this.nextAccessTimestamp(), contentHash, kind, pipelineVersion)
    return value
  }

  /**
   * Store one derived media output and enforce the configured LRU row and byte limits.
   * An output whose JSON payload exceeds `maxBytes` is not cached; an older value under
   * the same key is removed so callers do not observe stale output.
   * @param contentHash - content digest.
   * @param kind - entry kind.
   * @param pipelineVersion - pipeline version string.
   * @param value - JSON-serializable result to cache (`undefined` is ignored).
   */
  async set(contentHash: string, kind: MediaCacheKind, pipelineVersion: string, value: unknown): Promise<void> {
    if (value === undefined || typeof value === 'function' || typeof value === 'symbol') return
    const payload: string | undefined = JSON.stringify(value)
    if (typeof payload !== 'string') return
    const payloadBytes = Buffer.byteLength(payload, 'utf8')
    if (payloadBytes > this.maxBytes) {
      const db = await this.open()
      db.prepare('DELETE FROM media_cache WHERE content_hash = ? AND kind = ? AND pipeline_version = ?')
        .run(contentHash, kind, pipelineVersion)
      return
    }
    const db = await this.open()
    const now = this.nextAccessTimestamp()
    db.prepare(
      `INSERT INTO media_cache (content_hash, kind, pipeline_version, payload, created_at, last_accessed_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(content_hash, kind, pipeline_version)
       DO UPDATE SET payload = excluded.payload, last_accessed_at = excluded.last_accessed_at`,
    ).run(contentHash, kind, pipelineVersion, payload, now, now)
    const totals = db.prepare(
      'SELECT COUNT(*) AS count, COALESCE(SUM(LENGTH(CAST(payload AS BLOB))), 0) AS bytes FROM media_cache',
    ).get() as { count?: number; bytes?: number } | undefined
    let count = totals?.count ?? 0
    let bytes = totals?.bytes ?? 0
    while (count > this.maxEntries || bytes > this.maxBytes) {
      const oldest = db.prepare(
        'SELECT rowid AS id, LENGTH(CAST(payload AS BLOB)) AS bytes FROM media_cache ORDER BY last_accessed_at ASC, created_at ASC, rowid ASC LIMIT 1',
      ).get() as { id?: number; bytes?: number } | undefined
      if (oldest === undefined || typeof oldest.id !== 'number') break
      db.prepare('DELETE FROM media_cache WHERE rowid = ?').run(oldest.id)
      count -= 1
      bytes -= typeof oldest.bytes === 'number' ? oldest.bytes : 0
      if (bytes < 0) bytes = 0
    }
  }

  /**
   * Look up `(contentHash, kind, pipelineVersion)` and compute + cache it on a miss,
   * coalescing concurrent in-flight misses for the same key.
   * @param contentHash - content digest.
   * @param kind - entry kind.
   * @param pipelineVersion - pipeline version string.
   * @param compute - producer called only on cache miss.
   * @returns cached or freshly computed value.
   */
  async getOrCompute<T>(
    contentHash: string,
    kind: MediaCacheKind,
    pipelineVersion: string,
    compute: () => Promise<T>,
  ): Promise<T> {
    const cached = await this.get<T>(contentHash, kind, pipelineVersion)
    if (cached !== undefined) return cached
    const compositeKey = `${contentHash}\u0000${kind}\u0000${pipelineVersion}`
    const pending = this.inFlight.get(compositeKey) as Promise<T> | undefined
    if (pending !== undefined) return pending
    const task = (async () => {
      const fresh = await compute()
      if (fresh !== undefined && !this.isDisposed()) {
        try {
          await this.set(contentHash, kind, pipelineVersion, fresh)
        } catch (error: unknown) {
          if (!this.isDisposed()) throw error
        }
      }
      return fresh
    })().finally(() => {
      this.inFlight.delete(compositeKey)
    })
    this.inFlight.set(compositeKey, task)
    return task
  }

  /**
   * Hash `filePath` and look up or compute its cached media output.
   * @param filePath - local path whose SHA-256 content hash keys the cache.
   * @param kind - entry kind (`ocr_text`, `image_description`, `audio_transcript`).
   * @param pipelineVersion - pipeline version string.
   * @param compute - producer called only on cache miss.
   * @returns cached or freshly computed value.
   */
  async getOrComputeFile<T>(
    filePath: string,
    kind: MediaCacheKind,
    pipelineVersion: string,
    compute: () => Promise<T>,
  ): Promise<T> {
    const hash = await hashFileContent(filePath)
    return this.getOrCompute(hash, kind, pipelineVersion, compute)
  }

  /**
   * Delete every row in the media cache.
   * @returns resolves once cleared.
   */
  async clear(): Promise<void> {
    const db = await this.open()
    db.exec('DELETE FROM media_cache;')
  }

  /** Close the underlying SQLite connection, if open. */
  close(): void {
    this.closeGeneration += 1
    const db = this.db
    if (db === undefined) return
    this.db = undefined
    db.close()
  }
}

export default MediaCache
