/**
 * Single-process ownership of an on-disk derived index. The index supports one writer, but a desktop app and a command
 * line run on the same home can start one each, so the first to open a path claims it with an exclusive owner file
 * beside it, holding its process id. Another live process then searches an in-memory index instead, which works the
 * same and is rebuilt from the Session logs; an owner file whose process has exited is taken over.
 * @module @hackdevcode/dsh-session-query-sqlite/owner
 */

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

/** The path a service actually opens, and how it gives up its claim. */
export interface IndexClaim {
  /** The claimed on-disk path, or `:memory:` when another live process owns it. */
  readonly path: string
  /** Remove the owner file if this process still owns it; harmless to call twice. */
  release(): Promise<void>
}

/** Whether a process id belongs to a running process; one owned by another user still counts as running. */
function running(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error: unknown) {
    return (error as { code?: unknown }).code === 'EPERM'
  }
}

/**
 * The process id an owner file records: `undefined` while it is being written or when it is damaged, `'gone'` when
 * the file no longer exists.
 */
async function ownerOf(file: string): Promise<number | 'gone' | undefined> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (error: unknown) {
    if ((error as { code?: unknown }).code === 'ENOENT') return 'gone'
    throw error
  }
  const pid = Number.parseInt(text.trim(), 10)
  return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined
}

/**
 * Claim an on-disk index path for this process.
 * @param path - the configured index path, or `:memory:`.
 * @param warn - reports a path another process owns.
 * @returns the path to open and the release of the claim.
 */
export async function claimIndex(path: string, warn: (message: string) => void): Promise<IndexClaim> {
  if (path === ':memory:') return { path, release: () => Promise.resolve() }
  const actual = resolve(path)
  const file = `${actual}.owner`
  await mkdir(dirname(actual), { recursive: true, mode: 0o700 })
  const mine = `${String(process.pid)}\n`
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await writeFile(file, mine, { flag: 'wx', mode: 0o600 })
    } catch (error: unknown) {
      if ((error as { code?: unknown }).code !== 'EEXIST') throw error
      const owner = await ownerOf(file)
      // The owner released it between the two calls: try to create it again.
      if (owner === 'gone') continue
      // An owner file without a readable id may be mid-write by a starting process: it counts as owned.
      if (owner === undefined || (owner !== process.pid && running(owner))) {
        warn(`session-search: another process (${owner === undefined ? 'unknown' : String(owner)}) owns the index at ${actual}; this one searches an in-memory index`)
        return { path: ':memory:', release: () => Promise.resolve() }
      }
      // The recorded process has exited, or this process claimed the path before: take the file over.
      await rm(file, { force: true })
      continue
    }
    let released = false
    return {
      path: actual,
      release: async () => {
        if (released) return
        released = true
        // Another process may have taken over a file this one lost; only this process's own claim is removed.
        if (await ownerOf(file).catch(() => undefined) === process.pid) await rm(file, { force: true })
      },
    }
  }
  warn(`session-search: could not claim the index at ${actual}; this process searches an in-memory index`)
  return { path: ':memory:', release: () => Promise.resolve() }
}
