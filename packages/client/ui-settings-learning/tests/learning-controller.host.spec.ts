/** Host tests for LearningController backed by real feedback-miner and memory-store SQLite databases. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import FeedbackMinerService from '@hackdevcode/dsh-feedback-miner'
import MemoryStoreService from '@hackdevcode/dsh-memory-store'
import { RemoteError } from '@hackdevcode/dsh-typert-protocol'
import LearningController from '../src/index.ts'

const tempDirs: string[] = []
const contexts: Context[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-learning-settings-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('LearningController (Host)', () => {
  it('lists open pitfalls and stored playbooks, resolves/dismisses pitfalls, and deletes playbooks', async () => {
    const dir = await makeTempDir()
    const ctx = new Context()
    contexts.push(ctx)
    ctx.provide('typert' as never, { register: () => () => {} } as never)
    await ctx.plugin(FeedbackMinerService, { dbPath: join(dir, 'feedback.sqlite') })
    await ctx.plugin(MemoryStoreService, { dbPath: join(dir, 'memory.sqlite') })
    const controller = new LearningController(ctx)

    // Seed two open pitfalls (including one voice pitfall) and two stored playbooks.
    const pitfallA = await ctx.feedbackMiner.ingestThumbsDown({
      sessionId: 's-1',
      messageId: 'm-1',
      category: 'voice-user-correction',
      comment: 'Live talk request "open YouTube" went wrong: wrong window focused',
      domain: 'voice',
    })
    const pitfallB = await ctx.feedbackMiner.ingestThumbsDown({
      sessionId: 's-2',
      messageId: 'm-2',
      category: 'voice-user-stop',
      comment: 'Live talk request "play music" stopped by user',
      domain: 'voice',
    })
    const idA = pitfallA.proposal?.id
    const idB = pitfallB.proposal?.id
    expect(idA).toBeDefined()
    expect(idB).toBeDefined()

    await ctx.memoryStore.upsertPlaybook({
      name: 'youtube-play-song',
      domain: 'voice',
      trigger: 'open YouTube and play a song',
      steps: ['Open browser to youtube.com', 'Search for the song', 'Click the first video'],
    })
    await ctx.memoryStore.recordPlaybookOutcome('youtube-play-song', true)
    await ctx.memoryStore.upsertPlaybook({
      name: 'notepad-write',
      domain: 'desktop',
      trigger: 'open Notepad and write a note',
      steps: ['Launch Notepad', 'Type the requested note'],
    })

    const initial = await controller.list()
    expect(initial.feedbackAvailable).toBe(true)
    expect(initial.memoryAvailable).toBe(true)
    expect(initial.proposals.map(item => item.id).sort()).toEqual([idA, idB].sort())
    expect(initial.playbooks.map(item => item.name)).toEqual(['youtube-play-song', 'notepad-write'])
    expect(initial.playbooks[0]?.successCount).toBe(1)

    // Resolve pitfall A and dismiss pitfall B.
    const resolved = await controller.resolveProposal({ id: idA as string, note: 'Fixed focus handling' })
    expect(resolved).toEqual({ id: idA, status: 'approved' })
    const dismissed = await controller.dismissProposal({ id: idB as string })
    expect(dismissed).toEqual({ id: idB, status: 'rejected' })

    // Delete one playbook.
    const deleted = await controller.deletePlaybook({ name: 'notepad-write' })
    expect(deleted).toEqual({ name: 'notepad-write', deleted: true })

    const after = await controller.list()
    expect(after.proposals).toEqual([])
    expect(after.playbooks.map(item => item.name)).toEqual(['youtube-play-song'])

    // Missing records reject with typed learning/not-found errors.
    await expect(controller.resolveProposal({ id: 'missing-id' })).rejects.toBeInstanceOf(RemoteError)
    await expect(controller.deletePlaybook({ name: 'missing-playbook' })).rejects.toBeInstanceOf(RemoteError)
  })

  it('degrades gracefully when feedbackMiner and memoryStore are not mounted', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    ctx.provide('typert' as never, { register: () => () => {} } as never)
    const controller = new LearningController(ctx)

    const overview = await controller.list()
    expect(overview).toEqual({
      proposals: [],
      playbooks: [],
      feedbackAvailable: false,
      memoryAvailable: false,
    })
    await expect(controller.deletePlaybook({ name: 'any' })).rejects.toBeInstanceOf(RemoteError)
  })
})
