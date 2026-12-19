import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { appendLineage, judge, pickParent, protectedChanges, readLineage, type LineageEntry } from './eval/lineage.ts'
import { isHeldOut, splitTasks } from './eval/split.ts'
import { topOpenFailure } from './improve.ts'
import { TASK_SETS } from './eval.ts'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })
const scratch = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-improve-'))
  dirs.push(dir)
  return dir
}
const entry = (id: string, status: LineageEntry['status']): LineageEntry => ({
  id, baseCommit: 'abc', branch: `self-improve/${id}`, failure: 'f', status, patches: [], at: '2026-12-19T00:00:00.000Z',
  visible: { passed: 1, total: 2 }, heldOut: { passed: 1, total: 1 },
})

describe('held-out split', () => {
  it('holds out a stable share of every task set', () => {
    for (const tasks of Object.values(TASK_SETS)) {
      const { visible, heldOut } = splitTasks(tasks)
      expect(visible.length + heldOut.length).toBe(tasks.length)
      for (const task of heldOut) expect(isHeldOut(task.id)).toBe(true)
    }
    const all = Object.values(TASK_SETS).flat()
    const share = all.filter(task => isHeldOut(task.id)).length / all.length
    expect(share).toBeGreaterThan(0.1)
    expect(share).toBeLessThan(0.6)
  })
})

describe('judging a candidate', () => {
  const base = { visible: { passed: 5, total: 10 }, heldOut: { passed: 2, total: 4 } }
  it('rejects a change that only fits the tasks it saw', () => {
    expect(judge(base, { visible: { passed: 7, total: 10 }, heldOut: { passed: 1, total: 4 } }).status).toBe('rejected')
  })
  it('rejects no gain and accepts a modest gain on both splits', () => {
    expect(judge(base, base).status).toBe('rejected')
    expect(judge(base, { visible: { passed: 6, total: 10 }, heldOut: { passed: 2, total: 4 } }).status).toBe('accepted')
  })
  it('flags an implausible jump for a person instead of accepting it', () => {
    expect(judge(base, { visible: { passed: 10, total: 10 }, heldOut: { passed: 4, total: 4 } }).status).toBe('needs-review')
  })
})

describe('guarding the scorer', () => {
  it('refuses changes to the evals, the guards and the improver itself', () => {
    expect(protectedChanges([
      'scripts/eval/runner.ts', 'scripts/improve.ts', 'packages/guard/risk-guard/src/risk.ts',
      'packages/memory/self-improve/src/policy.ts', 'packages/core/tools/src/search.ts',
    ])).toEqual(['scripts/eval/runner.ts', 'scripts/improve.ts', 'packages/guard/risk-guard/src/risk.ts', 'packages/memory/self-improve/src/policy.ts'])
  })
})

describe('lineage', () => {
  it('builds mostly on the newest kept change, sometimes on an older one, and honours a rollback', async () => {
    const path = join(scratch(), 'lineage.jsonl')
    await appendLineage(path, entry('a', 'accepted'))
    await appendLineage(path, entry('b', 'rejected'))
    await appendLineage(path, entry('c', 'accepted'))
    let lineage = await readLineage(path)
    expect(pickParent(lineage, 0.9)?.id).toBe('c')
    expect(pickParent(lineage, 0.05)?.id).toBe('a')
    await appendLineage(path, { ...entry('c', 'accepted'), status: 'rolled-back' })
    lineage = await readLineage(path)
    expect(lineage.find(item => item.id === 'c')?.status).toBe('rolled-back')
    expect(pickParent(lineage, 0.9)?.id).toBe('a')
  })
})

describe('the failure source', () => {
  it('takes the open failure seen most often', () => {
    const home = scratch()
    mkdirSync(join(home, 'memory'), { recursive: true })
    const db = new DatabaseSync(join(home, 'memory', 'feedback-miner.sqlite'))
    db.exec(`CREATE TABLE proposal_cards (id TEXT, title TEXT, summary TEXT, fingerprint TEXT, status TEXT, updated_at INTEGER);
      CREATE TABLE feedback_signals (id TEXT, fingerprint TEXT);
      INSERT INTO proposal_cards VALUES ('p1', 'Rare', 'once', 'f1', 'pending', 2), ('p2', 'Common', 'often', 'f2', 'pending', 1),
        ('p3', 'Done', 'fixed', 'f3', 'resolved', 3);
      INSERT INTO feedback_signals VALUES ('s1', 'f1'), ('s2', 'f2'), ('s3', 'f2'), ('s4', 'f3'), ('s5', 'f3'), ('s6', 'f3');`)
    db.close()
    expect(topOpenFailure(home)).toBe('Common: often')
  })
})
