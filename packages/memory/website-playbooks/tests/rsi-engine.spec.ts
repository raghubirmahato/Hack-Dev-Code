/** Deterministic tests for RSI metrics capture, versioned self-healing playbooks, and event ingestion. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import MemoryStoreService from '@hackdevcode/dsh-memory-store'
import FeedbackMinerService from '@hackdevcode/dsh-feedback-miner'
import SelfImproveService from '@hackdevcode/dsh-self-improve'
import WebsitePlaybooksService, {
  decodeWebsiteStep,
  encodeWebsiteStep,
  MAX_LATENCY_SAMPLES_PER_KEY,
  WebsitePlaybooksError,
} from '../src/index.ts'
import type { Config, CuaActionEvent, WebsitePlaybookAnchor } from '../src/index.ts'

const tempDirs: string[] = []
const contexts: Context[] = []

async function createHost(config: Config = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-rsi-engine-'))
  tempDirs.push(dir)
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(MemoryStoreService, { dbPath: join(dir, 'memory.sqlite') })
  await ctx.plugin(FeedbackMinerService, { dbPath: join(dir, 'feedback.sqlite'), minErrorClusterSize: 2 })
  await ctx.plugin(SelfImproveService, { repoRoot: dir })
  await ctx.plugin(WebsitePlaybooksService, config)
  return { ctx, dir }
}

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('website-playbooks experience metrics', () => {
  it('aggregates counts, percentiles, costs, errors, idempotency, and bounded latency samples', async () => {
    const { ctx } = await createHost()
    const base = {
      domain: 'shop.example',
      site: 'shop.example',
      app: 'browser',
      tool: 'browser_click',
      taskFamily: 'checkout',
    }
    const latencies = [100, 200, 300, 400]
    for (const [index, latencyMs] of latencies.entries()) {
      const result = await ctx.websitePlaybooks.recordExperienceMetrics({
        ...base,
        outcome: 'success',
        latencyMs,
        retries: 1,
        takeover: false,
        tokenCost: 2,
        idempotencyKey: `success-${String(index)}`,
      })
      expect(result.recorded).toBe(true)
    }
    await ctx.websitePlaybooks.recordExperienceMetrics({
      ...base,
      outcome: 'failure',
      latencyMs: 50,
      retries: 2,
      takeover: true,
      aborted: true,
      corrected: true,
      tokenCost: 3,
      errorMessage: 'Selector timed out',
      errorCode: 'ELEMENT_NOT_FOUND',
      idempotencyKey: 'failure-1',
    })

    const duplicate = await ctx.websitePlaybooks.recordExperienceMetrics({
      ...base,
      outcome: 'failure',
      latencyMs: 999,
      errorMessage: 'should be ignored',
      idempotencyKey: 'failure-1',
    })
    expect(duplicate).toMatchObject({ recorded: false, duplicate: true })
    expect(duplicate.summary.attempts).toBe(5)

    const rows = await ctx.websitePlaybooks.readMetrics({ domain: 'shop.example', tool: 'browser_click' })
    expect(rows).toHaveLength(1)
    const summary = rows[0]
    expect(summary).toMatchObject({
      key: base,
      attempts: 5,
      successes: 4,
      failures: 1,
      successRate: 0.8,
      retries: 6,
      takeovers: 1,
      aborts: 1,
      corrections: 1,
      tokenCost: 11,
      lastError: 'Selector timed out',
      lastErrorCode: 'ELEMENT_NOT_FOUND',
    })
    expect(summary?.latency).toEqual({ count: 5, p50Ms: 200, p95Ms: 380 })

    const aggregate = await ctx.websitePlaybooks.metricsSummary({ domain: 'shop.example' })
    expect(aggregate.attempts).toBe(5)
    expect(aggregate.successRate).toBe(0.8)

    const other = await ctx.websitePlaybooks.recordExperience({
      domain: 'computer-use',
      task: 'desktop_click',
      tool: 'click',
      success: false,
      latencyMs: 25,
      retries: 3,
      costTokens: 7,
      error: 'Target window was covered',
    })
    expect(other.recorded).toBe(true)
    expect(other.summary).toMatchObject({
      key: { domain: 'computer-use', tool: 'click', taskFamily: 'desktop_click' },
      attempts: 1,
      failures: 1,
      retries: 3,
      tokenCost: 7,
      lastError: 'Target window was covered',
    })
    expect(other.summary.latency).toEqual({ count: 1, p50Ms: 25, p95Ms: 25 })

    // Latency sample retention is capped per key, keeping the newest samples.
    for (let index = 1; index <= MAX_LATENCY_SAMPLES_PER_KEY + 10; index += 1) {
      await ctx.websitePlaybooks.recordExperienceMetrics({
        domain: 'bounded.example',
        tool: 'wait',
        outcome: 'success',
        latencyMs: index,
      })
    }
    const bounded = await ctx.websitePlaybooks.metricsSummary({ domain: 'bounded.example', tool: 'wait' })
    expect(bounded.attempts).toBe(MAX_LATENCY_SAMPLES_PER_KEY + 10)
    expect(bounded.latency.count).toBe(MAX_LATENCY_SAMPLES_PER_KEY)
    expect(bounded.latency.p50Ms).toBe(110.5)
    expect(bounded.latency.p95Ms).toBeCloseTo(200.05, 5)

    await expect(ctx.websitePlaybooks.recordExperienceMetrics({
      domain: 'bad.example', outcome: 'success', latencyMs: -1,
    })).rejects.toMatchObject({ code: 'WEBSITE_PLAYBOOK_INVALID_METRICS' })
    await expect(ctx.websitePlaybooks.recordExperience({ domain: '   ', success: true }))
      .rejects.toMatchObject({ code: 'WEBSITE_PLAYBOOK_INVALID_METRICS' })
    await expect(ctx.websitePlaybooks.readMetrics({ limit: 0 }))
      .rejects.toMatchObject({ code: 'WEBSITE_PLAYBOOK_INVALID_METRICS' })
  })

  it('ingests finish-only Computer Use events and idempotent Live talk outcomes', async () => {
    const { ctx } = await createHost()
    const startEvent: CuaActionEvent = {
      tool: 'click',
      phase: 'start',
      at: 900,
      sessionId: 'cua-1',
      action: 'desktop_click',
    }
    ctx.emit('cua/action', startEvent)

    const finishEvent: CuaActionEvent = {
      tool: 'click',
      phase: 'finish',
      at: 1000,
      sessionId: 'cua-1',
      durationMs: 250,
      ok: true,
      action: 'desktop_click',
      target: { x: 10, y: 20, windowTitle: 'Notepad' },
    }
    ctx.emit('cua/action', finishEvent)
    ctx.emit('cua/action', finishEvent)

    await vi.waitFor(async () => {
      const rows = await ctx.websitePlaybooks.readMetrics({ domain: 'computer-use' })
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        attempts: 1,
        successes: 1,
        failures: 0,
        latency: { count: 1, p50Ms: 250, p95Ms: 250 },
      })
      expect(rows[0]?.key).toEqual({ domain: 'computer-use', tool: 'click', taskFamily: 'desktop_click (Notepad)' })
    })

    ctx.emit('cua/action', {
      tool: 'type_text',
      phase: 'finish',
      at: 2000,
      sessionId: 'cua-2',
      durationMs: 40,
      ok: false,
      error: 'Target window was closed',
      action: 'desktop_type',
    })
    await vi.waitFor(async () => {
      const rows = await ctx.websitePlaybooks.readMetrics({ domain: 'computer-use', tool: 'type_text' })
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        attempts: 1,
        failures: 1,
        lastError: 'Target window was closed',
      })
      expect(rows[0]?.key.taskFamily).toBe('desktop_type')
    })

    const failedOutcome = {
      sessionId: 'voice-1',
      utterance: 'open YouTube',
      kind: 'failed',
      reason: 'user-correction',
      detail: 'opened Spotify instead',
      toolNames: ['desktop_open'],
    }
    ctx.emit('live-talk/turn-failed' as never, failedOutcome as never)
    ctx.emit('live-talk/turn-failed' as never, failedOutcome as never)
    await vi.waitFor(async () => {
      const rows = await ctx.websitePlaybooks.readMetrics({ domain: 'voice', app: 'live-talk', tool: 'desktop_open' })
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        attempts: 1,
        failures: 1,
        corrections: 1,
        key: { domain: 'voice', app: 'live-talk', tool: 'desktop_open', taskFamily: 'user-correction' },
      })
    })

    ctx.emit('live-talk/task-completed' as never, {
      sessionId: 'voice-2',
      utterance: 'play a song',
      kind: 'completed',
      reason: 'multi-step',
      toolNames: ['desktop_open', 'browser_click'],
    } as never)
    ctx.emit('live-talk/task-completed' as never, {
      sessionId: 'voice-2',
      utterance: 'play a song',
      kind: 'completed',
      reason: 'multi-step',
      toolNames: ['desktop_open', 'browser_click'],
    } as never)
    await vi.waitFor(async () => {
      const rows = await ctx.websitePlaybooks.readMetrics({ domain: 'voice', app: 'live-talk', taskFamily: 'multi-step-task' })
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ attempts: 1, successes: 1 })
    })
  })

  it('persists metrics across Host restarts in the memory-store database file', async () => {
    const { ctx, dir } = await createHost()
    await ctx.websitePlaybooks.recordExperience({
      domain: 'persist.example',
      tool: 'browser_click',
      success: true,
      latencyMs: 120,
    })
    await ctx.fiber.dispose()
    contexts.splice(contexts.indexOf(ctx), 1)

    const second = new Context()
    contexts.push(second)
    await second.plugin(MemoryStoreService, { dbPath: join(dir, 'memory.sqlite') })
    await second.plugin(FeedbackMinerService, { dbPath: join(dir, 'feedback.sqlite') })
    await second.plugin(SelfImproveService, { repoRoot: dir })
    await second.plugin(WebsitePlaybooksService)
    const rows = await second.websitePlaybooks.readMetrics({ domain: 'persist.example' })
    expect(rows).toHaveLength(1)
    expect(rows[0]?.latency).toEqual({ count: 1, p50Ms: 120, p95Ms: 120 })
  })
})

describe('website-playbooks versioned persistence and self-healing', () => {
  const richFallbacks: readonly WebsitePlaybookAnchor[] = [
    { kind: 'selector', value: '[data-testid="checkout"]' },
    { kind: 'role', value: 'button', label: 'Continue' },
    { kind: 'text', value: 'Continue ⟪fb: literal | text' },
    { kind: 'visual', value: 'cart-icon.png', description: 'Visual anchor near the summary' },
    { kind: 'shortcut', value: 'Alt+S', description: 'Keyboard shortcut' },
    { kind: 'cli', value: 'shop checkout --confirm', description: 'CLI equivalent' },
  ]

  it('round-trips fallback anchors and keeps old stored playbook lines backward compatible', async () => {
    const { ctx } = await createHost()
    const legacy = decodeWebsiteStep('[click] (#old-checkout) — Click old button')
    expect(legacy).toEqual({ action: 'click', selector: '#old-checkout', notes: 'Click old button' })
    const legacyWithoutSelector = decodeWebsiteStep('[wait] — Wait for load')
    expect(legacyWithoutSelector).toEqual({ action: 'wait', notes: 'Wait for load' })

    const trickyNotes = 'Click — "Continue" ⟪fb:not-a-suffix⟫ | [x] : y'
    const encoded = encodeWebsiteStep({
      action: 'click[primary]',
      selector: 'button[data-x="a\\b"]',
      notes: trickyNotes,
      fallbacks: richFallbacks,
    })
    expect(decodeWebsiteStep(encoded)).toEqual({
      action: 'click[primary]',
      selector: 'button[data-x="a\\b"]',
      notes: trickyNotes,
      fallbacks: richFallbacks,
    })

    const saved = await ctx.websitePlaybooks.savePlaybook({
      domain: 'Shop.Example/checkout',
      title: 'Checkout flow',
      steps: [{ action: 'click', selector: '#old', notes: 'Click checkout', fallbacks: richFallbacks }],
    })
    expect(saved).toMatchObject({ domain: 'shop.example', version: 1, confidence: 0.5 })
    expect(saved.steps[0]?.fallbacks).toEqual(richFallbacks)
    expect(await ctx.websitePlaybooks.listPlaybookVersions('shop.example')).toMatchObject([
      { version: 1, source: 'save', title: 'Checkout flow', steps: [{ fallbacks: richFallbacks }] },
    ])

    // Old persisted format written directly to memoryStore still decodes with defaults.
    await ctx.memoryStore.upsertPlaybook({
      name: 'website:legacy.example',
      domain: 'legacy.example',
      trigger: 'v3 | Legacy playbook',
      steps: ['[click] (#legacy) — Legacy click', '[wait] — Legacy wait'],
    })
    const migrated = await ctx.websitePlaybooks.getPlaybook('legacy.example')
    expect(migrated).toMatchObject({
      domain: 'legacy.example',
      version: 3,
      successCount: 0,
      failureCount: 0,
      confidence: 0.5,
      title: 'Legacy playbook',
      steps: [
        { action: 'click', selector: '#legacy', notes: 'Legacy click' },
        { action: 'wait', notes: 'Legacy wait' },
      ],
    })
    expect(migrated?.steps[0]?.fallbacks).toBeUndefined()

    // Recorded domain latency enriches playbook views.
    await ctx.websitePlaybooks.recordExperienceMetrics({
      domain: 'shop.example', outcome: 'success', latencyMs: 80,
    })
    const listed = await ctx.websitePlaybooks.listPlaybooks('shop.example')
    expect(listed[0]?.latencySummary).toEqual({ count: 1, p50Ms: 80, p95Ms: 80 })
  })

  it('promotes a healed candidate only after shadow validation and rolls back explicitly or on regression', async () => {
    const { ctx } = await createHost()
    await ctx.websitePlaybooks.savePlaybook({
      domain: 'shop.example',
      title: 'Checkout flow',
      steps: [{ action: 'click', selector: '#old', notes: 'Click checkout' }],
    })

    let liveDuringEval: number | undefined
    const staged = await ctx.websitePlaybooks.healPlaybook(
      {
        domain: 'shop.example',
        failedSelector: '#old',
        fallbackAnchors: [{ kind: 'role', value: 'button', label: 'Continue' }],
        reason: 'Selector changed',
      },
      async (candidate, previous) => {
        const observed = await ctx.websitePlaybooks.getPlaybook('shop.example')
        liveDuringEval = observed?.version
        expect(previous?.version).toBe(1)
        expect(candidate.version).toBe(2)
        expect(candidate.steps[0]?.fallbacks?.length).toBeGreaterThan(0)
        // A healed version starts at the neutral score, not the old version's record.
        expect(candidate.confidence).toBe(0.5)
        return {
          passed: true,
          baselineScore: previous?.confidence ?? 0.5,
          candidateScore: candidate.confidence,
          regressions: [],
        }
      },
    )
    expect(liveDuringEval).toBe(1)
    expect(staged).toMatchObject({ status: 'applied', applied: true, previousVersion: 1 })
    if (staged.status !== 'applied') throw new Error('expected applied heal')
    expect(staged.playbook.version).toBe(2)
    expect(staged.addedFallbacks).toBeGreaterThan(0)
    const fallbacks = staged.playbook.steps[0]?.fallbacks ?? []
    expect(fallbacks[0]).toEqual({ kind: 'role', value: 'button', label: 'Continue' })
    expect(fallbacks.some(anchor => anchor.kind === 'text')).toBe(true)
    expect(staged.playbook.confidence).toBe(0.5)

    // Failing shadow validation discards the candidate and keeps v2 live.
    const rejected = await ctx.websitePlaybooks.healPlaybook(
      { domain: 'shop.example', failedSelector: '#old', reason: 'Rejected heal' },
      async () => ({
        passed: false,
        baselineScore: 0.5,
        candidateScore: 0.1,
        regressions: ['checkout-regressed'],
        details: 'Shadow validation failed.',
      }),
    )
    expect(rejected).toMatchObject({ status: 'rolled-back', applied: false, previousVersion: 2 })
    expect(rejected.evalOutcome.regressions).toEqual(['checkout-regressed'])
    expect((await ctx.websitePlaybooks.getPlaybook('shop.example'))?.version).toBe(2)

    // No-op heals (no matching step and no new anchors) are rejected deterministically.
    const noChange = await ctx.websitePlaybooks.healPlaybook({ domain: 'shop.example', failedSelector: '#missing' })
    expect(noChange.status).toBe('rolled-back')
    expect(noChange.evalOutcome.passed).toBe(false)

    // Explicit rollback restores v1 content as a new monotonic version with audit history.
    const rolledBack = await ctx.websitePlaybooks.rollbackPlaybook('shop.example', { reason: 'Manual restore' })
    expect(rolledBack).toMatchObject({ status: 'applied', applied: true, previousVersion: 2, restoredFromVersion: 1 })
    if (rolledBack.status !== 'applied') throw new Error('expected applied rollback')
    expect(rolledBack.playbook.version).toBe(3)
    expect(rolledBack.playbook.steps).toEqual([{ action: 'click', selector: '#old', notes: 'Click checkout' }])

    const versions = await ctx.websitePlaybooks.listPlaybookVersions('shop.example')
    expect(versions.map(entry => [entry.version, entry.source])).toEqual([
      [3, 'rollback'],
      [2, 'heal'],
      [1, 'save'],
    ])
    expect(versions[0]?.restoredFromVersion).toBe(1)
    expect(versions[0]?.note).toBe('Manual restore')

    const restoredHealed = await ctx.websitePlaybooks.rollbackPlaybook('shop.example', { toVersion: 2 })
    expect(restoredHealed).toMatchObject({ status: 'applied', restoredFromVersion: 2 })
    if (restoredHealed.status !== 'applied') throw new Error('expected applied rollback to v2')
    expect(restoredHealed.playbook.version).toBe(4)
    expect(restoredHealed.playbook.steps[0]?.fallbacks?.length).toBeGreaterThan(0)

    const inspected = await ctx.websitePlaybooks.inspectPlaybook('shop.example')
    expect(inspected.domain).toBe('shop.example')
    expect(inspected.playbook?.version).toBe(4)
    expect(inspected.versions).toHaveLength(4)
    expect(inspected.metrics).toEqual([])

    await expect(ctx.websitePlaybooks.rollbackPlaybook('shop.example', { toVersion: 99 }))
      .rejects.toMatchObject({ code: 'WEBSITE_PLAYBOOK_VERSION_NOT_FOUND' })
    await expect(ctx.websitePlaybooks.healPlaybook({ domain: 'absent.example' }))
      .rejects.toMatchObject({ code: 'WEBSITE_PLAYBOOK_NOT_FOUND' })

    await ctx.websitePlaybooks.savePlaybook({
      domain: 'single.example',
      title: 'Single version',
      steps: [{ action: 'click', selector: '#x', notes: 'Click x' }],
    })
    await expect(ctx.websitePlaybooks.rollbackPlaybook('single.example'))
      .rejects.toMatchObject({ code: 'WEBSITE_PLAYBOOK_NO_PREVIOUS_VERSION' })

    // Deletion removes the active record and all history, then reports not found.
    const deleted = await ctx.websitePlaybooks.deletePlaybook('shop.example')
    expect(deleted).toEqual({ domain: 'shop.example', name: 'website:shop.example', deleted: true, deletedVersions: 4 })
    await expect(ctx.websitePlaybooks.getPlaybook('shop.example')).resolves.toBeUndefined()
    await expect(ctx.websitePlaybooks.deletePlaybook('shop.example'))
      .rejects.toBeInstanceOf(WebsitePlaybooksError)
    await expect(ctx.websitePlaybooks.deletePlaybook('shop.example'))
      .rejects.toMatchObject({ code: 'WEBSITE_PLAYBOOK_NOT_FOUND' })
  })

  it('auto-heals on repeated failures and auto-rolls back when post-promotion metrics degrade', async () => {
    const { ctx } = await createHost({ autoHealAfterFailures: 2, degradationFailureThreshold: 2 })
    await ctx.websitePlaybooks.savePlaybook({
      domain: 'degrade.example',
      title: 'Checkout flow',
      steps: [{ action: 'click', selector: '#old', notes: 'Click checkout' }],
    })

    const failure = (sessionId: string, errorMessage: string) => ctx.websitePlaybooks.recordSiteOutcome({
      domain: 'degrade.example',
      succeeded: false,
      sessionId,
      tool: 'browser_click',
      action: 'click',
      selector: '#old',
      errorCode: 'ELEMENT_NOT_FOUND',
      errorMessage,
      latencyMs: 150,
      retries: 1,
      takeover: true,
      corrected: true,
      tokenCost: 4,
    })

    const first = await failure('sess-1', 'Selector #old timed out after 1000ms')
    expect(first.healing).toBeUndefined()
    expect(first.playbook?.version).toBe(1)
    expect(first.playbook?.failureCount).toBe(1)

    const second = await failure('sess-2', 'Selector #old timed out after 2000ms')
    expect(second.healing).toMatchObject({ status: 'applied', applied: true, previousVersion: 1 })
    expect(second.playbook?.version).toBe(2)
    expect(second.playbook?.failureCount).toBe(2)
    expect(second.playbook?.steps[0]?.fallbacks?.length).toBeGreaterThan(0)

    const metricsBefore = await ctx.websitePlaybooks.metricsSummary({ domain: 'degrade.example' })
    expect(metricsBefore).toMatchObject({
      attempts: 2,
      failures: 2,
      retries: 2,
      takeovers: 2,
      corrections: 2,
      tokenCost: 8,
    })

    // One success then one failure is still below the degradation threshold / ratio.
    const success = await ctx.websitePlaybooks.recordSiteOutcome({
      domain: 'degrade.example',
      succeeded: true,
      sessionId: 'sess-3',
      tool: 'browser_click',
      action: 'click',
      latencyMs: 90,
    })
    expect(success.playbook?.version).toBe(2)

    const belowThreshold = await failure('sess-4', 'Selector #old timed out after 3000ms')
    expect(belowThreshold.rollback).toBeUndefined()
    expect(belowThreshold.playbook?.version).toBe(2)

    const thirdFailure = await failure('sess-5', 'Selector #old timed out after 4000ms')
    expect(thirdFailure.rollback?.status).toBe('applied')
    expect(thirdFailure.playbook?.version).toBe(3)
    expect(thirdFailure.playbook?.steps[0]?.fallbacks).toBeUndefined()
    expect((thirdFailure.rollback?.status === 'applied') ? thirdFailure.rollback.playbook.version : 0).toBe(3)

    const inspection = await ctx.websitePlaybooks.inspectPlaybook('degrade.example')
    expect(inspection.versions.map(entry => [entry.version, entry.source])).toEqual([
      [3, 'rollback'],
      [2, 'heal'],
      [1, 'save'],
    ])
    expect(inspection.versions[0]?.restoredFromVersion).toBe(1)
    expect(inspection.metrics).toHaveLength(1)
    expect(inspection.metrics[0]?.attempts).toBe(5)
    expect(inspection.summary.attempts).toBe(5)
  })
})
