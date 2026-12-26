/**
 * Look backs that are still to be done, kept in the memory database so a quit, a crash or a lost connection does not
 * lose what a conversation taught.
 * @module @hackdevcode/dsh-memory-store/looks
 */

import type { DatabaseSync } from 'node:sqlite'
import type { TaskRecord } from './lessons.ts'

/** What one look back needs, without its conversation. */
export interface KeptLook {
  readonly sessionId: string
  readonly folder: string
  readonly provider: string
  readonly model: string
  /** When it was said or done, which "tomorrow" counts from. */
  readonly at: number
  readonly tasks: readonly TaskRecord[]
  readonly said: readonly string[]
  readonly lasting: boolean
}

/** Tries of one look back before it is given up. */
const MOST_TRIES = 8
/** A look back this old has nothing to do with a running conversation, in this program or another one. */
const LEFT_BEHIND_MS = 10 * 60_000
/** Waits after the first, second and every later failed try, so a day without a connection does not use them up. */
const WAITS_MS = [60 * 60_000, 6 * 3_600_000, 24 * 3_600_000] as const
/** Age after which one that failed before is no longer worth a call; one never tried is, however long the computer was off. */
const TOO_OLD_MS = 7 * 86_400_000

/** Where look backs wait. */
export interface LookStore {
  /** Keep one, in the place of an earlier state of it. */
  keep(id: string, look: KeptLook): Promise<void>
  /** Forget one that was done. */
  drop(id: string): Promise<void>
  /** Take the ones left behind; another program that asks at the same time gets others. */
  claim(limit: number): Promise<{ readonly id: string; readonly look: KeptLook; readonly tries: number }[]>
}

/**
 * The look backs of one memory database.
 * @param run - runs a step on the open database.
 * @param now - the current time.
 * @returns their store.
 */
export function lookStore(
  run: <T>(operation: string, step: (db: DatabaseSync) => T) => Promise<T>, now: () => number = Date.now,
): LookStore {
  return {
    async keep(id, look) {
      await run('keepLook', db => db.prepare(
        `INSERT INTO pending_looks (id, look_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET look_json = excluded.look_json, updated_at = excluded.updated_at`,
      ).run(id, JSON.stringify(look), now()))
    },
    async drop(id) {
      await run('dropLook', db => db.prepare('DELETE FROM pending_looks WHERE id = ?').run(id))
    },
    claim: limit => run('claimLooks', (db) => {
      const time = now()
      // Its age counts from when it was said; the time of the last change moves with every try.
      db.prepare("DELETE FROM pending_looks WHERE tries >= ? OR (tries > 0 AND json_extract(look_json, '$.at') < ?)").run(MOST_TRIES, time - TOO_OLD_MS)
      const rows = db.prepare(
        `SELECT id, look_json, tries, updated_at FROM pending_looks
         WHERE updated_at < ? - CASE tries WHEN 0 THEN ? WHEN 1 THEN ? WHEN 2 THEN ? ELSE ? END ORDER BY updated_at LIMIT ?`,
      ).all(time, LEFT_BEHIND_MS, ...WAITS_MS, limit)
      const take = db.prepare('UPDATE pending_looks SET tries = tries + 1, updated_at = ? WHERE id = ? AND updated_at = ?')
      return rows.flatMap((row) => {
        const id = String(row['id'])
        if (Number(take.run(time, id, row['updated_at'] ?? 0).changes) !== 1) return []
        // Written by keep above, by this version or a later one that only adds fields.
        return [{ id, look: JSON.parse(String(row['look_json'])) as KeptLook, tries: Number(row['tries']) }]
      })
    }),
  }
}
