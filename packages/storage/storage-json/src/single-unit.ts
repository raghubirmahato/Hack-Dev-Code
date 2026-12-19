/**
 * Publishes the entire unit atomically once per operation, including batch deletion. Each write takes the file's
 * cross-process lock, re-reads the file, applies only its own change and adopts the result, so two processes sharing
 * the unit (the daemon and the desktop app) do not erase each other's records. Callers must serialize writes through
 * the domain.
 * @see [File formats](../README.md#file-formats)
 * @module @hackdevcode/dsh-storage-json/src/single-unit
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { withFileLock } from '@hackdevcode/dsh-atomic-write'
import { StorageError } from '@hackdevcode/dsh-storage'
import type { KvUnit, KvUnitDescriptor } from '@hackdevcode/dsh-storage'
import { writeAtomic } from './atomic.ts'
import { parse, serialize } from './format.ts'
import type { UnitState } from './format.ts'

/**
 * Open (load or lazily create) one `single`-layout unit under `root`: the
 * unit file is `<root>/<name>.json`.
 * @param descriptor - Static identity and shape of the unit.
 * @param root - Absolute backend root directory.
 * @param onClose - Backend callback releasing the unit's open-slot.
 * @returns the opened unit.
 */
export async function openSingleUnit(
  descriptor: KvUnitDescriptor,
  root: string,
  onClose: () => void,
): Promise<KvUnit> {
  const path = join(root, `${descriptor.name}.json`)
  let text: string | undefined
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    // Missing file = empty unit; materialization defers to the first write.
  }
  const state: UnitState =
    text === undefined
      ? {
        version: descriptor.version,
        global: null,
        tables: new Map(descriptor.tables.map(table => [table, new Map<string, unknown>()])),
      }
      : parse(text, descriptor)
  // Opening leaves the file untouched; the next atomic publish uses the current stamp.
  state.version = descriptor.version
  return new SingleJsonUnit(descriptor, path, state, onClose)
}

/** How long a write waits for another process holding the unit's file lock. */
const PUBLISH_LOCK_WAIT_MS = 10_000

/** A declared table of a unit state, created empty when the file predates it. */
function tableOf(state: UnitState, table: string): Map<string, unknown> {
  let records = state.tables.get(table)
  if (records === undefined) {
    records = new Map()
    state.tables.set(table, records)
  }
  return records
}

class SingleJsonUnit implements KvUnit {
  private closed = false
  /** In-flight publishes; close() drains them before releasing the unit. */
  private readonly inFlight = new Set<Promise<void>>()

  constructor(
    private readonly descriptor: KvUnitDescriptor,
    private readonly path: string,
    private readonly state: UnitState,
    private readonly onClose: () => void,
  ) {}

  // oxlint-disable-next-line typescript/require-await -- async keeps the closed guard a rejection, not a synchronous throw
  async loadAll(): Promise<{ tables: Record<string, Record<string, unknown>>; global: unknown }> {
    this.assertOpen()
    const tables: Record<string, Record<string, unknown>> = {}
    for (const [table, records] of this.state.tables) {
      tables[table] = Object.fromEntries(records)
    }
    return { tables, global: this.state.global }
  }

  async putRecord(table: string, key: string, value: unknown): Promise<void> {
    this.assertOpen()
    this.records(table)
    // A rejected write changes neither memory nor the file: the change is applied to a fresh copy and adopted on success.
    await this.publish((state) => {
      tableOf(state, table).set(key, value)
      return true
    })
  }

  deleteRecord(table: string, key: string): Promise<void> {
    return this.deleteRecords(table, [key])
  }

  async deleteRecords(table: string, keys: readonly string[]): Promise<void> {
    this.assertOpen()
    this.records(table)
    // One atomic publish applies the whole batch; a key another process already removed is skipped.
    await this.publish((state) => {
      const records = tableOf(state, table)
      let removed = false
      for (const key of new Set(keys)) removed = records.delete(key) || removed
      return removed
    })
  }

  async setGlobal(value: unknown): Promise<void> {
    this.assertOpen()
    if (!this.descriptor.hasGlobal) {
      throw new Error(`unit '${this.descriptor.name}' does not declare a global slot`)
    }
    await this.publish((state) => {
      state.global = value
      return true
    })
  }

  /* jscpd:ignore-start -- the two unit classes are standalone; the drain/guard lifecycle mirrors the shared KvUnit contract */
  async close(): Promise<void> {
    if (this.closed) {
      await Promise.allSettled(this.inFlight)
      return
    }
    this.closed = true
    await Promise.allSettled(this.inFlight)
    this.onClose()
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new StorageError('closed', `unit '${this.descriptor.name}' is closed`)
    }
  }
  /* jscpd:ignore-end */

  /** The unit as the file holds it now, or empty when the file was never written. */
  private async readCurrent(): Promise<UnitState> {
    let text: string
    try {
      text = await readFile(this.path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return {
        version: this.descriptor.version,
        global: null,
        tables: new Map(this.descriptor.tables.map(table => [table, new Map<string, unknown>()])),
      }
    }
    return parse(text, this.descriptor)
  }

  private records(table: string): Map<string, unknown> {
    const records = this.state.tables.get(table)
    if (!records) {
      throw new Error(`unit '${this.descriptor.name}' does not declare table '${table}'`)
    }
    return records
  }

  /**
   * Under the file's cross-process lock, apply `change` to the unit as it is on disk now, write it when `change` reports
   * a change, and adopt it as this unit's memory, which also takes in records another process wrote.
   */
  private async publish(change: (state: UnitState) => boolean): Promise<void> {
    const write = withFileLock(this.path, async () => {
      const current = await this.readCurrent()
      if (change(current)) {
        current.version = this.descriptor.version
        await writeAtomic(this.path, serialize(this.descriptor.name, current))
      }
      this.state.global = current.global
      for (const [table, records] of current.tables) this.state.tables.set(table, records)
    }, { waitMs: PUBLISH_LOCK_WAIT_MS })
    this.inFlight.add(write)
    // Swallow only on the tracking branch: the caller still awaits `write`
    // itself, so rejections stay observed exactly once.
    write.catch(() => {}).finally(() => this.inFlight.delete(write))
    return write
  }
}
