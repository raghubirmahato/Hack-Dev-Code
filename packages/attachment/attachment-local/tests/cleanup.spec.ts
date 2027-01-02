import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { Context } from '@hackdevcode/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { LocalAttachmentStore } from '../src/index.ts'
import { cleanAttachments, referencedAttachments } from '../src/cleanup.ts'

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.now()
const homes: string[] = []
afterEach(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }) })

/** A Hack Dev Code home with an attachment root and a sessions directory. */
function home(): { dir: string; root: string; sessions: string } {
  const dir = mkdtempSync(join(tmpdir(), 'attachment-cleanup-'))
  homes.push(dir)
  const root = join(dir, 'attachments', 'v1')
  const sessions = join(dir, 'sessions')
  mkdirSync(sessions, { recursive: true })
  return { dir, root, sessions }
}

const sha = (name: string): string => createHash('sha256').update(name).digest('hex')

/** Store an object of `bytes` bytes, `days` old; a file object also gets its name directory. */
function store(root: string, name: string, days: number, bytes = 100, kind: 'image' | 'file' = 'image'): string {
  const digest = sha(name)
  const directory = join(root, kind === 'image' ? 'objects' : 'file-objects', digest.slice(0, 2))
  mkdirSync(directory, { recursive: true })
  const path = join(directory, digest)
  writeFileSync(path, Buffer.alloc(bytes))
  const time = (NOW - days * DAY) / 1000
  utimesSync(path, time, time)
  if (kind === 'file') {
    const alias = join(root, 'files', digest.slice(0, 2), digest)
    mkdirSync(alias, { recursive: true })
    writeFileSync(join(alias, 'report.pdf'), Buffer.alloc(bytes))
  }
  return digest
}

/** A Session log naming attachments, plain or zstd-compressed as the default persistence writes it. */
function session(sessions: string, id: string, digests: readonly string[], compressed = true): void {
  const directory = join(sessions, '--project--', id)
  mkdirSync(directory, { recursive: true })
  const text = digests.map(digest => JSON.stringify({ type: 'user/message', attachment: { attachmentId: `sha256:${digest}` } })).join('\n')
  if (compressed) writeFileSync(join(directory, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(text)))
  else writeFileSync(join(directory, 'session.v3.jsonl'), text)
}

const objectPath = (root: string, digest: string, kind = 'objects'): string => join(root, kind, digest.slice(0, 2), digest)

describe('attachment cleanup', () => {
  it('reads the attachments named by plain and compressed Session logs', async () => {
    const { sessions } = home()
    session(sessions, 'a', [sha('one')])
    session(sessions, 'b', [sha('two'), sha('one')], false)
    // A real log is a header frame followed by one frame per event batch; a name in a later frame counts too.
    const framed = join(sessions, '--project--', 'c')
    mkdirSync(framed, { recursive: true })
    writeFileSync(join(framed, 'session.v4.jsonl.zstd'), Buffer.concat([
      zstdCompressSync(Buffer.from('{"type":"session"}\n')),
      zstdCompressSync(Buffer.from(`{"attachmentId":"sha256:${sha('three')}"}\n`)),
    ]))
    expect(await referencedAttachments(sessions)).toEqual(new Set([sha('one'), sha('two'), sha('three')]))
  })

  it('refuses a sessions directory that holds the SQLite store', async () => {
    const sessions = mkdtempSync(join(tmpdir(), 'attachment-sqlite-'))
    mkdirSync(join(sessions, '.segments'))
    try {
      await expect(referencedAttachments(sessions)).rejects.toThrow(/stored in SQLite/u)
    } finally {
      rmSync(sessions, { recursive: true, force: true })
    }
  })

  it('deletes only old attachments no Session names, and never one younger than a day', async () => {
    const { root, sessions } = home()
    const kept = store(root, 'in-a-chat', 400)
    const orphan = store(root, 'orphan', 40)
    const fileOrphan = store(root, 'file-orphan', 40, 100, 'file')
    const recent = store(root, 'recent', 0.5)
    session(sessions, 'chat', [kept])
    const result = await cleanAttachments({ root, sessionsDir: sessions, maxAgeDays: 30, maxTotalBytes: 0, now: NOW })
    expect(result).toEqual({ deleted: 2, freedBytes: 200, totalBytes: 200, referenced: 1 })
    expect(existsSync(objectPath(root, kept))).toBe(true)
    expect(existsSync(objectPath(root, recent))).toBe(true)
    expect(existsSync(objectPath(root, orphan))).toBe(false)
    expect(existsSync(objectPath(root, fileOrphan, 'file-objects'))).toBe(false)
    // The file attachment's name directory goes with its object.
    expect(existsSync(join(root, 'files', fileOrphan.slice(0, 2), fileOrphan))).toBe(false)
  })

  it('deletes the oldest unreferenced attachments until the store fits, keeping named ones even above the limit', async () => {
    const { root, sessions } = home()
    const named = store(root, 'named', 90, 500)
    const oldest = store(root, 'oldest', 20, 100)
    const middle = store(root, 'middle', 10, 100)
    const newest = store(root, 'newest', 5, 100)
    session(sessions, 'chat', [named])
    expect(await cleanAttachments({ root, sessionsDir: sessions, maxAgeDays: 0, maxTotalBytes: 650, now: NOW }))
      .toMatchObject({ deleted: 2, totalBytes: 600 })
    expect([oldest, middle, newest].map(digest => existsSync(objectPath(root, digest)))).toEqual([false, false, true])
    expect(await cleanAttachments({ root, sessionsDir: sessions, maxAgeDays: 0, maxTotalBytes: 100, now: NOW }))
      .toMatchObject({ deleted: 1, totalBytes: 500, referenced: 1 })
    expect(existsSync(objectPath(root, named))).toBe(true)
  })

  it('deletes nothing when the Session logs cannot all be read', async () => {
    const { root, sessions, dir } = home()
    const orphan = store(root, 'orphan', 400)
    await expect(cleanAttachments({ root, sessionsDir: join(dir, 'elsewhere'), maxAgeDays: 1, maxTotalBytes: 0, now: NOW })).rejects.toThrow()
    mkdirSync(join(sessions, '--p--', 'broken'), { recursive: true })
    writeFileSync(join(sessions, '--p--', 'broken', 'session.v4.jsonl.zstd'), 'not zstd')
    await expect(cleanAttachments({ root, sessionsDir: sessions, maxAgeDays: 1, maxTotalBytes: 0, now: NOW })).rejects.toThrow()
    expect(existsSync(objectPath(root, orphan))).toBe(true)
  })

  it('is off by default, and sweeps at startup once a limit is set', async () => {
    const { dir, root } = home()
    const orphan = store(root, 'orphan', 400)
    const plain = new Context()
    const off = plain.use(LocalAttachmentStore, { dshHome: dir })
    await off
    await off.dispose()
    expect(existsSync(objectPath(root, orphan))).toBe(true)
    expect(LocalAttachmentStore.Config({})).toMatchObject({ cleanupMaxAgeDays: 0, cleanupMaxTotalMiB: 0, cleanupIntervalHours: 24 })

    const swept = new Context()
    // Disposal waits for the running sweep, so the startup sweep has finished after it.
    const on = swept.use(LocalAttachmentStore, { dshHome: dir, cleanupMaxAgeDays: 30 })
    await on
    await on.dispose()
    expect(existsSync(objectPath(root, orphan))).toBe(false)
  })
})
