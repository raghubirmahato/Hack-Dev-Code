/** Host tests for LearningController backed by real feedback-miner and memory-store SQLite databases. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import { KnowledgeStore } from '@hackdevcode/dsh-brain'
import FeedbackMinerService, { FeedbackMinerError } from '@hackdevcode/dsh-feedback-miner'
import MemoryStoreService, { MemoryStoreError } from '@hackdevcode/dsh-memory-store'
import SelfImproveService from '@hackdevcode/dsh-self-improve'
import WebsitePlaybooksService, { WebsitePlaybooksError } from '@hackdevcode/dsh-website-playbooks'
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

    const overview = await controller.list()
    expect(overview.feedbackAvailable).toBe(true)
    expect(overview.memoryAvailable).toBe(true)
    expect(overview.proposals.map(item => item.id).sort()).toEqual([idA, idB].sort())
    expect(overview.playbooks.map(item => item.name)).toEqual(['youtube-play-song', 'notepad-write'])
    expect(overview.playbooks.map(item => item.source)).toEqual(['memory', 'memory'])
    expect(overview.playbooks[0]?.successCount).toBe(1)
    expect(overview.playbooks[0]?.version).toBe(1)
    expect(overview.playbooks[0]?.confidence).toBeCloseTo(2 / 3)
    expect(overview.websitePlaybooksAvailable).toBe(false)
    expect(overview.metrics).toEqual([])
    expect(overview.errors).toEqual([])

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

  it('takes facts, lessons and studied sources to another computer in one file, and loses nothing there', async () => {
    const home = await makeTempDir()
    // The person's folder, where the file goes.
    vi.stubEnv('USERPROFILE', home)
    vi.stubEnv('HOME', home)
    onTestFinished(() => { vi.unstubAllEnvs() })
    await mkdir(join(home, 'Downloads'))
    const computer = async () => {
      const dir = await makeTempDir()
      const ctx = new Context()
      contexts.push(ctx)
      ctx.provide('typert' as never, { register: () => () => {} } as never)
      await ctx.plugin(MemoryStoreService, { dbPath: join(dir, 'memory.sqlite'), learnFromTasks: false, learnPreferences: false })
      const store = new KnowledgeStore(join(dir, 'brain.sqlite'))
      ctx.effect(() => () => { store.close() }, 'test: knowledge store')
      ctx.provide('brain' as never, { store } as never)
      return { ctx, store, controller: new LearningController(ctx) }
    }
    const old = await computer()
    await old.ctx.memoryStore.storeEpisode({ content: 'The person does not eat meat.', tags: ['preference'], importance: 0.95 })
    const gone = await old.ctx.memoryStore.storeEpisode({ content: 'The person used Windows 10.', importance: 0.4 })
    await old.ctx.memoryStore.archiveEpisodes([gone.id])
    await old.ctx.memoryStore.upsertPlaybook({ name: 'report', trigger: 'a weekly report', steps: ['Collect', 'Write'] })
    await old.ctx.memoryStore.recordPlaybookOutcome('report', true)
    await old.store.add({ id: 'b1', kind: 'pdf', title: 'Python basics', location: '/books/python.pdf' }, [
      { seq: 0, heading: 'Loops', locator: 'p. 3', text: 'A for loop repeats a block of statements for every item of a sequence.' },
      { seq: 1, heading: 'Functions', locator: 'p. 9', text: 'A function groups statements under a name and returns a value.' },
    ])
    const [first] = await old.store.passagesOf('b1')
    await old.store.addHints(new Map([[first!.id, 'iterate over a list']]))
    expect((await old.controller.list()).facts?.map(fact => fact.text)).toEqual(['The person does not eat meat.'])

    const saved = await old.controller.saveAll()
    expect(saved).toMatchObject({ facts: 2, lessons: 1, sources: 1 })
    expect(saved.path.startsWith(join(home, 'Downloads'))).toBe(true)

    const fresh = await computer()
    await fresh.ctx.memoryStore.storeEpisode({ content: 'the person does not eat  meat.', importance: 0.9 })
    await fresh.ctx.memoryStore.storeEpisode({ content: 'The person has a sister.', importance: 0.9 })
    await fresh.ctx.memoryStore.upsertPlaybook({ name: 'report', trigger: 'a weekly report', steps: ['Ask first', 'Write'] })
    expect(await fresh.controller.bringIn({ path: `"${saved.path}"` })).toEqual({ facts: 1, lessons: 0, sources: 1 })
    // What was known here stays, and the newer lesson of this computer is not replaced by the older one.
    expect((await fresh.ctx.memoryStore.getPlaybook('report'))?.steps).toEqual(['Ask first', 'Write'])
    expect((await fresh.controller.list()).facts?.map(fact => fact.text).sort()).toEqual(['The person has a sister.', 'the person does not eat  meat.'])
    expect((await fresh.store.recall('iterate over a list', 1))[0]).toMatchObject({ heading: 'Loops' })
    expect(await fresh.controller.bringIn({ path: saved.path })).toEqual({ facts: 0, lessons: 0, sources: 0 })
    // An empty computer gets everything, the lesson with its record.
    const empty = await computer()
    expect(await empty.controller.bringIn({ path: saved.path })).toEqual({ facts: 2, lessons: 1, sources: 1 })
    expect(await empty.ctx.memoryStore.getPlaybook('report')).toMatchObject({ successCount: 1, steps: ['Collect', 'Write'] })

    const wrong = join(home, 'wrong.json')
    await writeFile(wrong, '{"kind":"hack-dev-code-learning","facts":[{"content":""}],"lessons":[]}')
    await expect(empty.controller.bringIn({ path: wrong })).rejects.toThrow('fact 1 has no content')
    await writeFile(wrong, '{"facts":[]}')
    await expect(empty.controller.bringIn({ path: wrong })).rejects.toThrow('was not saved by')
    await expect(empty.controller.bringIn({ path: join(home, 'none.json') })).rejects.toThrow('There is no file at')
    await expect(empty.controller.bringIn({ path: 'learning.json' })).rejects.toThrow('Give the full path')

    const [fact] = (await empty.controller.list()).facts ?? []
    expect(await empty.controller.forgetFact({ id: fact!.id })).toEqual({ id: fact!.id, removed: true })
    expect((await empty.controller.list()).facts).toEqual([])
  }, 30_000)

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
      metrics: [],
      voicePreferences: [],
      websiteProposals: [],
      websitePlaybooksAvailable: false,
      errors: [],
      facts: [],
    })
    await expect(controller.saveAll()).rejects.toBeInstanceOf(RemoteError)
    await expect(controller.deletePlaybook({ name: 'any' })).rejects.toBeInstanceOf(RemoteError)
    await expect(controller.deleteVoicePreference({ key: 'brevity', value: 'concise' })).rejects.toBeInstanceOf(RemoteError)
  })

  it('projects website playbooks, metrics, version history, and inspect/rollback/delete/approve actions', async () => {
    const dir = await makeTempDir()
    const ctx = new Context()
    contexts.push(ctx)
    ctx.provide('typert' as never, { register: () => () => {} } as never)
    await ctx.plugin(FeedbackMinerService, { dbPath: join(dir, 'feedback.sqlite'), minErrorClusterSize: 1 })
    await ctx.plugin(MemoryStoreService, { dbPath: join(dir, 'memory.sqlite') })
    await ctx.plugin(SelfImproveService, { repoRoot: dir })
    await ctx.plugin(WebsitePlaybooksService)
    const controller = new LearningController(ctx)

    await ctx.websitePlaybooks.savePlaybook({
      domain: 'shop.example',
      title: 'Checkout flow',
      steps: [{ action: 'click', selector: '#old-checkout', notes: 'Click checkout' }],
    })
    await ctx.websitePlaybooks.recordExperience({
      domain: 'shop.example',
      site: 'shop.example',
      tool: 'browser_click',
      taskFamily: 'click',
      success: true,
      latencyMs: 120,
      retries: 1,
      costTokens: 12,
    })
    await ctx.websitePlaybooks.recordExperience({
      domain: 'shop.example',
      site: 'shop.example',
      tool: 'browser_click',
      taskFamily: 'click',
      success: false,
      latencyMs: 80,
      error: 'Selector timed out',
      errorCode: 'ELEMENT_NOT_FOUND',
    })
    await ctx.memoryStore.upsertPlaybook({
      name: 'local-note',
      domain: 'desktop',
      trigger: 'write a local note',
      steps: ['Open notes', 'Type the note'],
    })

    const overview = await controller.list()
    expect(overview.websitePlaybooksAvailable).toBe(true)
    expect(overview.playbooks.map(item => [item.name, item.source])).toEqual([
      ['website:shop.example', 'website'],
      ['local-note', 'memory'],
    ])
    expect(overview.playbooks[0]).toMatchObject({ name: 'website:shop.example', version: 1, confidence: 0.5 })
    expect(overview.errors).toEqual([])
    expect(overview.metrics).toHaveLength(1)
    expect(overview.metrics?.[0]).toMatchObject({
      domain: 'shop.example', site: 'shop.example', tool: 'browser_click', taskFamily: 'click',
      attempts: 2, successes: 1, failures: 1, successRate: 0.5, retries: 1, tokenCost: 12,
      lastError: 'Selector timed out', lastErrorCode: 'ELEMENT_NOT_FOUND',
    })
    expect(overview.metrics?.[0]?.latency).toEqual({ count: 2, p50Ms: 100, p95Ms: 118 })

    ctx.emit('live-talk/turn-failed' as never, {
      sessionId: 'voice-session',
      kind: 'failed',
      utterance: 'Be brief.',
      reason: 'user-correction',
    } as never)
    await vi.waitFor(async () => {
      const listed = await controller.list()
      expect(listed.voicePreferences).toEqual([
        expect.objectContaining({ key: 'brevity', value: 'concise', evidenceCount: 1, confidence: 0.5 }),
      ])
    })
    expect(await controller.deleteVoicePreference({ key: 'brevity', value: 'concise' })).toEqual({
      key: 'brevity', value: 'concise', removed: true,
    })
    expect(await controller.deleteVoicePreference({ key: 'brevity', value: 'concise' })).toEqual({
      key: 'brevity', value: 'concise', removed: false,
    })

    // Heal through the service to create v2 with fallback anchors, then inspect history and rollback.
    const healed = await ctx.websitePlaybooks.healPlaybook({ domain: 'shop.example', reason: 'Selector broke' })
    expect(healed.status).toBe('applied')

    const inspected = await controller.inspectPlaybook({ domain: 'shop.example' })
    expect(inspected.domain).toBe('shop.example')
    expect(inspected.playbook?.version).toBe(2)
    expect(inspected.playbook?.stepDetails?.[0]?.fallbacks.length).toBeGreaterThan(0)
    expect(inspected.versions.map(entry => entry.version)).toEqual([2, 1])

    const rolledBack = await controller.rollbackPlaybook({ domain: 'shop.example', reason: 'Manual restore' })
    expect(rolledBack).toMatchObject({ domain: 'shop.example', status: 'applied', restoredFromVersion: 1 })
    expect(rolledBack.playbook?.version).toBe(3)

    // Missing version maps to learning/not-found.
    await expect(controller.rollbackPlaybook({ domain: 'shop.example', toVersion: 99 })).rejects.toBeInstanceOf(RemoteError)

    // Deleting a website playbook removes version history as well.
    const deleted = await controller.deletePlaybook({ name: 'website:shop.example' })
    expect(deleted).toEqual({ name: 'website:shop.example', deleted: true })
    await expect(controller.inspectPlaybook({ domain: 'shop.example' })).resolves.toMatchObject({ versions: [] })
  })

  it('approves a pending website playbook proposal through the staged eval gate', async () => {
    const dir = await makeTempDir()
    const ctx = new Context()
    contexts.push(ctx)
    ctx.provide('typert' as never, { register: () => () => {} } as never)
    await ctx.plugin(FeedbackMinerService, { dbPath: join(dir, 'feedback.sqlite'), minErrorClusterSize: 1 })
    await ctx.plugin(MemoryStoreService, { dbPath: join(dir, 'memory.sqlite') })
    await ctx.plugin(SelfImproveService, { repoRoot: dir })
    await ctx.plugin(WebsitePlaybooksService)
    const controller = new LearningController(ctx)

    await ctx.websitePlaybooks.savePlaybook({
      domain: 'shop.example',
      title: 'Checkout flow',
      steps: [{ action: 'click', selector: '#old-checkout', notes: 'Click checkout' }],
    })
    const failed = await ctx.websitePlaybooks.recordSiteOutcome({
      domain: 'shop.example',
      succeeded: false,
      sessionId: 'sess-1',
      tool: 'browser_click',
      errorCode: 'ELEMENT_NOT_FOUND',
      errorMessage: 'Selector timed out',
      proposedSteps: [{ action: 'click', selector: '#new-checkout', notes: 'Click new checkout' }],
      rationale: 'Selector changed',
    })
    const proposalId = failed.proposal?.id
    expect(proposalId).toBeDefined()

    const overview = await controller.list()
    expect(overview.websiteProposals?.map(item => item.id)).toEqual([proposalId])
    expect(overview.websiteProposals?.[0]?.proposedSteps[0]).toMatchObject({
      action: 'click', selector: '#new-checkout', notes: 'Click new checkout',
    })

    const approved = await controller.approvePlaybookProposal({ id: proposalId as string })
    expect(approved).toMatchObject({ id: proposalId, status: 'applied' })
    expect(approved.playbook?.version).toBe(2)
    expect(approved.playbook?.stepDetails?.[0]?.selector).toBe('#new-checkout')

    await expect(controller.approvePlaybookProposal({ id: 'missing' })).rejects.toBeInstanceOf(RemoteError)
    await expect(controller.inspectPlaybook({ domain: 'shop.example' })).resolves.toMatchObject({
      versions: [expect.objectContaining({ version: 2, source: 'accept' }), expect.objectContaining({ version: 1 })],
    })
  })

  it('maps non-not-found backing-store failures to learning/action-failed with action and original code', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    ctx.provide('typert' as never, { register: () => () => {} } as never)
    ctx.provide('feedbackMiner' as never, {
      approveProposal: async () => { throw new FeedbackMinerError('Feedback database is locked', 'FEEDBACK_DB_ERROR') },
      rejectProposal: async () => { throw new FeedbackMinerError('Feedback database is locked', 'FEEDBACK_DB_ERROR') },
      listProposals: async () => [],
    } as never)
    ctx.provide('memoryStore' as never, {
      preferences: async () => [],
      aboutPerson: async () => [],
      listPlaybooks: async () => [],
      deletePlaybook: async () => { throw new MemoryStoreError('Memory database is locked', 'MEMORY_DB_ERROR') },
    } as never)
    const controller = new LearningController(ctx)

    await expect(controller.resolveProposal({ id: 'proposal-1' })).rejects.toMatchObject({
      code: 'learning/action-failed',
      details: { action: 'resolveProposal', code: 'FEEDBACK_DB_ERROR' },
      message: 'Feedback database is locked',
    })
    await expect(controller.dismissProposal({ id: 'proposal-1' })).rejects.toMatchObject({
      code: 'learning/action-failed',
      details: { action: 'dismissProposal', code: 'FEEDBACK_DB_ERROR' },
    })
    await expect(controller.deletePlaybook({ name: 'local-note' })).rejects.toMatchObject({
      code: 'learning/action-failed',
      details: { action: 'deletePlaybook', code: 'MEMORY_DB_ERROR' },
      message: 'Memory database is locked',
    })
  })

  it('contains per-source list failures while returning healthy sources and their section errors', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    ctx.provide('typert' as never, { register: () => () => {} } as never)
    ctx.provide('memoryStore' as never, {
      preferences: async () => [],
      aboutPerson: async () => [],
      listPlaybooks: async () => [
        {
          id: 'mem-1',
          name: 'local-note',
          domain: 'desktop',
          trigger: 'write a local note',
          steps: ['Open notes'],
          successCount: 1,
          failureCount: 0,
          createdAt: 1,
          updatedAt: 2,
        },
        {
          id: 'web-1',
          name: 'website:shop.example',
          domain: 'shop.example',
          trigger: 'Checkout flow',
          steps: ['Click checkout'],
          successCount: 0,
          failureCount: 0,
          createdAt: 1,
          updatedAt: 2,
        },
      ],
    } as never)
    ctx.provide('websitePlaybooks' as never, {
      preferences: async () => [],
      aboutPerson: async () => [],
      listPlaybooks: async () => [
        {
          name: 'website:shop.example',
          domain: 'shop.example',
          title: 'Checkout flow',
          steps: [{ action: 'click', selector: '#checkout', notes: 'Click checkout' }],
          successCount: 0,
          failureCount: 0,
          updatedAt: 3,
          version: 1,
          confidence: 0.5,
        },
      ],
      readMetrics: async () => { throw new WebsitePlaybooksError('Metrics database is locked', 'WEBSITE_PLAYBOOK_DB_ERROR') },
      listPendingProposals: async () => [],
      listVoicePreferences: async () => [],
    } as never)
    const controller = new LearningController(ctx)

    const overview = await controller.list()
    expect(overview.feedbackAvailable).toBe(false)
    expect(overview.memoryAvailable).toBe(true)
    expect(overview.websitePlaybooksAvailable).toBe(true)
    expect(overview.playbooks.map(item => [item.name, item.source])).toEqual([
      ['website:shop.example', 'website'],
      ['local-note', 'memory'],
    ])
    expect(overview.metrics).toEqual([])
    expect(overview.errors).toEqual([
      {
        source: 'metrics',
        action: 'readMetrics',
        code: 'WEBSITE_PLAYBOOK_DB_ERROR',
        message: 'Metrics database is locked',
      },
    ])
  })

  it('reports feedback and memory list failures independently instead of failing the whole list call', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    ctx.provide('typert' as never, { register: () => () => {} } as never)
    ctx.provide('feedbackMiner' as never, {
      listProposals: async () => { throw new FeedbackMinerError('Feedback database is locked', 'FEEDBACK_DB_ERROR') },
    } as never)
    ctx.provide('memoryStore' as never, {
      listPlaybooks: async () => { throw new MemoryStoreError('Memory database is locked', 'MEMORY_DB_ERROR') },
    } as never)
    const controller = new LearningController(ctx)

    const overview = await controller.list()
    expect(overview.proposals).toEqual([])
    expect(overview.playbooks).toEqual([])
    expect(overview.feedbackAvailable).toBe(true)
    expect(overview.memoryAvailable).toBe(true)
    expect(overview.errors).toEqual([
      { source: 'feedback', action: 'listProposals', code: 'FEEDBACK_DB_ERROR', message: 'Feedback database is locked' },
      { source: 'memory', action: 'listPlaybooks', code: 'MEMORY_DB_ERROR', message: 'Memory database is locked' },
    ])
  })
})
