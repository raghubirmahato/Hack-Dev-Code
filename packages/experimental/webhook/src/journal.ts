/** Durable record of webhook deliveries in progress and recently handled, for crash replay and duplicate skipping. */

import { readFile } from 'node:fs/promises'
import { writeFileAtomic } from '@hackdevcode/dsh-atomic-write'
import type { VerifiedWebhookDelivery } from './types.ts'

/** Handled deliveries remembered for duplicate skipping. */
const SEEN_LIMIT = 2_000
/** How long a handled delivery is remembered. */
const SEEN_TTL_MS = 7 * 24 * 3_600_000
/** Replays after restarts before an interrupted delivery is given up. */
export const MAX_REPLAYS = 3

/** A delivery whose rules have not all finished. */
export interface PendingDelivery {
  readonly delivery: VerifiedWebhookDelivery
  /** Rule ids still to finish. */
  remaining: string[]
  /** Times it was replayed after a restart. */
  replays: number
}

interface JournalFile {
  readonly seen: { readonly key: string; readonly at: number }[]
  readonly pending: PendingDelivery[]
}

/** The file as read back, from this or an older version. */
type StoredJournal = Partial<JournalFile>

/**
 * Identity of one provider delivery: providers resend a delivery with the same id after a timeout or failure.
 * @param delivery - the delivery.
 * @returns its key.
 */
export function deliveryKey(delivery: Pick<VerifiedWebhookDelivery, 'kind' | 'source' | 'deliveryId'>): string {
  return `${delivery.kind}\0${delivery.source}\0${delivery.deliveryId}`
}

/** In-memory journal mirrored to one JSON file; every change is written in order. */
export class DeliveryJournal {
  private readonly seen = new Map<string, number>()
  readonly pending = new Map<string, PendingDelivery>()
  private writing: Promise<void> = Promise.resolve()

  constructor(private readonly path: string, private readonly warn: (message: string) => void) {}

  /** Load the file; a missing or unreadable one starts empty. */
  async load(): Promise<void> {
    let file: StoredJournal
    try {
      file = JSON.parse(await readFile(this.path, 'utf8')) as StoredJournal
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.warn(`webhook: could not read ${this.path}: ${String(error)}`)
      return
    }
    const cutoff = Date.now() - SEEN_TTL_MS
    for (const entry of file.seen ?? []) if (entry.at >= cutoff) this.seen.set(entry.key, entry.at)
    for (const entry of file.pending ?? []) this.pending.set(deliveryKey(entry.delivery), entry)
  }

  /** Whether this delivery was handled or is being handled. */
  has(key: string): boolean {
    return this.seen.has(key) || this.pending.has(key)
  }

  /** Record a delivery about to run for the given rules. */
  begin(delivery: VerifiedWebhookDelivery, rules: readonly string[]): void {
    this.pending.set(deliveryKey(delivery), { delivery, remaining: [...rules], replays: 0 })
    this.save()
  }

  /** Record that one rule finished a delivery; the last one moves it to the handled list. */
  finish(key: string, ruleId: string): void {
    const entry = this.pending.get(key)
    if (entry === undefined) return
    entry.remaining = entry.remaining.filter(id => id !== ruleId)
    if (entry.remaining.length === 0) {
      this.pending.delete(key)
      this.seen.set(key, Date.now())
      while (this.seen.size > SEEN_LIMIT) this.seen.delete(this.seen.keys().next().value as string)
    }
    this.save()
  }

  /** Drop an interrupted delivery after too many replays, remembering it as handled. */
  giveUp(key: string): void {
    if (!this.pending.delete(key)) return
    this.seen.set(key, Date.now())
    this.save()
  }

  /** Wait for every queued write. */
  flush(): Promise<void> {
    return this.writing
  }

  private save(): void {
    const file: JournalFile = {
      seen: [...this.seen].map(([key, at]) => ({ key, at })),
      pending: [...this.pending.values()],
    }
    const text = `${JSON.stringify(file)}\n`
    this.writing = this.writing.then(() => writeFileAtomic(this.path, text, { mode: 0o600 })).catch((error: unknown) => {
      this.warn(`webhook: could not save ${this.path}: ${String(error)}`)
    })
  }
}
