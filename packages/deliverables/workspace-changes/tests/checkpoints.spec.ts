/** The checkpoint index reads both kinds of turn record, and putting files back never leaves the working directory. */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { appendCheckpoint, checkpointDir, readCheckpoints, restoreFiles, rewindFiles, rewindTarget } from '../src/checkpoints.ts'
import { scratchDir } from './support.ts'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup()
  cleanups.length = 0
})

describe('checkpoint index', () => {
  it('reads repository and file records, skipping damaged lines', async () => {
    const directory = await checkpointDir(await scratchDir('dsh-checkpoints-', cleanups), '/work')
    await appendCheckpoint(directory, 'sess', { seq: 4, turn: 1, before: 't0', after: 't1' })
    await writeFile(join(directory, 'sessions', 'sess.jsonl'), [
      await readFile(join(directory, 'sessions', 'sess.jsonl'), 'utf8'),
      'not json\n',
      '{"seq":5,"turn":2,"kind":"files","files":[{"path":"a.txt","before":null}]}\n',
      '{"seq":6,"turn":3,"kind":"files","files":[{"path":7,"before":null}]}\n',
      '{"seq":7,"turn":4,"kind":"files","files":[{"path":"a.txt","before":"h1"},{"path":"b.txt","before":"oversized"}]}\n',
    ].join(''), 'utf8')
    const checkpoints = await readCheckpoints(directory, 'sess')
    expect(checkpoints).toEqual([
      { seq: 4, turn: 1, before: 't0', after: 't1' },
      { seq: 5, turn: 2, kind: 'files', files: [{ path: 'a.txt', before: null }] },
      { seq: 7, turn: 4, kind: 'files', files: [{ path: 'a.txt', before: 'h1' }, { path: 'b.txt', before: 'oversized' }] },
    ])
    expect(rewindTarget(checkpoints, 0)).toBe('t0')
    expect(rewindTarget(checkpoints, 1)).toBeUndefined()
    // The earliest later turn decides each file's content.
    expect(rewindFiles(checkpoints, 1)).toEqual(new Map([['a.txt', null], ['b.txt', 'oversized']]))
    expect(rewindFiles(checkpoints, 2)).toEqual(new Map([['a.txt', 'h1'], ['b.txt', 'oversized']]))
    expect(rewindFiles(checkpoints, 4)).toEqual(new Map())
  })
})

describe('restoreFiles', () => {
  it('refuses a path outside the working directory before changing anything', async () => {
    const root = await scratchDir('dsh-checkpoints-restore-', cleanups)
    const cwd = join(root, 'work')
    await mkdir(cwd)
    await writeFile(join(cwd, 'inside.txt'), 'keep\n')
    await writeFile(join(root, 'outside.txt'), 'keep\n')
    await expect(restoreFiles(root, cwd, new Map([['inside.txt', null], ['../outside.txt', null]])))
      .rejects.toThrow('is outside')
    expect(await readFile(join(cwd, 'inside.txt'), 'utf8')).toBe('keep\n')
    expect(await readFile(join(root, 'outside.txt'), 'utf8')).toBe('keep\n')
  })

  it('refuses to replace something that is no longer a regular file', async () => {
    const root = await scratchDir('dsh-checkpoints-restore-', cleanups)
    await mkdir(join(root, 'files'))
    await writeFile(join(root, 'files', 'h1'), 'kept\n')
    await mkdir(join(root, 'became-a-folder'))
    await expect(restoreFiles(root, root, new Map([['became-a-folder', 'h1']]))).rejects.toThrow('no longer a regular file')
  })
})
