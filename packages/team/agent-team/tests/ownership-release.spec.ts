import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@hackdevcode/cordis'
import type { Agent, AgentHandle } from '@hackdevcode/dsh-agent'
import AgentLoop from '@hackdevcode/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@hackdevcode/dsh-agent-loop-testkit'
import { brandString } from '@hackdevcode/dsh-brand'
import { createUserMessage } from '@hackdevcode/dsh-llm'
import type { SessionId } from '@hackdevcode/dsh-session'
import * as JsonlSessionPersistence from '@hackdevcode/dsh-session-persistence-jsonl'
import SubagentService, { type SubagentActivation } from '@hackdevcode/dsh-subagent'
import * as SubagentSpawn from '@hackdevcode/dsh-subagent-spawn-in-process'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { mountWorkingDirectoryFixture } from '../../../subagent/subagent/tests/working-directory-fixture.ts'
import { bindSubagentActivation } from '../../../subagent/subagent/tests/manager-internals.ts'
import TeamService from '../src/index.ts'
import type { TeamTaskOwnershipRelease, TeamTaskReleaseReason } from '../src/types.ts'
import { TestSessionQuery } from './test-session-query.ts'

const SIGNAL = new AbortController().signal
const roots: string[] = []
const contexts = new Set<Context>()

async function disposeContext(ctx: Context): Promise<void> {
  try {
    await ctx.fiber.dispose()
  } finally {
    contexts.delete(ctx)
  }
}

afterEach(async () => {
  vi.restoreAllMocks()
  const failures: unknown[] = []
  for (const ctx of [...contexts].reverse()) {
    try {
      await disposeContext(ctx)
    } catch (error: unknown) {
      failures.push(error)
    }
  }
  for (const root of roots.splice(0)) {
    try {
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch (error: unknown) {
      failures.push(error)
    }
  }
  if (failures.length > 0) throw new AggregateError(failures, 'ownership-release test cleanup failed')
})

async function createStack(
  storageRoot: string,
  script: ConstructorParameters<typeof MockAdapter>[0],
) {
  const ctx = new Context()
  contexts.add(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await mountWorkingDirectoryFixture(ctx)
  await ctx.use(JsonlSessionPersistence, { root: join(storageRoot, 'jsonl'), compression: 'none' })
  await ctx.use(TestSessionQuery)
  await ctx.use(AgentLoop, { agents: [] })
  await ctx.use(SubagentService)
  await ctx.use(SubagentSpawn, { providerName: 'spawn' })
  await ctx.use(TeamService)
  const adapter = new MockAdapter(script)
  ctx.llm.registerAdapter(['mock'], adapter)
  return { ctx, adapter, dispose: async () => { await disposeContext(ctx) } }
}

async function setup(script: ConstructorParameters<typeof MockAdapter>[0] = []) {
  const storageRoot = mkdtempSync(join(tmpdir(), 'dsh-team-release-'))
  roots.push(storageRoot)
  const runtime = await createStack(storageRoot, script)
  const rootId = brandString<SessionId>('team-root')
  const lead = (await runtime.ctx.agents.create({ sessionId: rootId, agentOptions: { provider: 'mock', model: 'mock' } })).agent
  await runtime.ctx.agentTeams.setEnabled(lead, true)
  return { ...runtime, storageRoot, rootId, lead }
}

/** Resident continuable member that stays alive across idle turns until explicitly disposed. */
async function createResident(ctx: Context, root: Agent, id: string): Promise<AgentHandle> {
  return await ctx.agents.create({
    sessionId: brandString<SessionId>(id),
    agentOptions: { provider: 'mock', model: 'mock' },
    meta: { origin: 'subagent', parentSession: root.id },
    setup: (_ctx, agent) => { bindSubagentActivation(ctx, agent, root) },
  })
}

async function spawnMember(ctx: Context, lead: Agent, label: string): Promise<SubagentActivation> {
  return await ctx.subagents.startActivation({
    provider: 'spawn',
    label,
    prompt: [{ type: 'text', text: `${label} start` }],
    parent: lead,
    signal: SIGNAL,
    delivery: 'caller',
  })
}

async function waitRunning(ctx: Context, id: SessionId): Promise<Agent> {
  return vi.waitFor(() => {
    const agent = ctx.agents.get(id)
    expect(agent?.status).toBe('running')
    if (agent === undefined) throw new Error('expected running agent')
    return agent
  }, { timeout: 5_000 })
}

async function waitNoAgent(ctx: Context, id: SessionId): Promise<void> {
  await vi.waitFor(() => { expect(ctx.agents.get(id)).toBeUndefined() }, { timeout: 5_000 })
}

function releaseEvents(lead: Agent): Array<{ taskId: string; revision: number; release: TeamTaskOwnershipRelease }> {
  const events: Array<{ taskId: string; revision: number; release: TeamTaskOwnershipRelease }> = []
  for (const event of lead.session.ownEvents()) {
    if (event.type !== 'team/task' || event.data.release === undefined) continue
    events.push({
      taskId: event.data.task.id,
      revision: event.data.task.revision,
      release: event.data.release,
    })
  }
  return events
}

describe('Automatic task ownership release', () => {
  it('releases all uncompleted tasks when a member session is disposed and makes them claimable', async () => {
    const { ctx, lead } = await setup()
    const workerHandle = await createResident(ctx, lead, 'worker-a')
    const peerHandle = await createResident(ctx, lead, 'worker-b')
    const worker = workerHandle.agent
    const peer = peerHandle.agent

    const first = await ctx.agentTeams.createTask(lead, {
      subject: 'first',
      description: 'uncompleted work',
      writeScopes: ['src/alpha'],
    })
    const second = await ctx.agentTeams.createTask(lead, {
      subject: 'second',
      description: 'also uncompleted',
      writeScopes: ['src/beta'],
    })
    const sibling = await ctx.agentTeams.createTask(lead, {
      subject: 'sibling',
      description: 'overlaps alpha while first is in progress',
      writeScopes: ['src/alpha/file.ts'],
    })

    const claimedFirst = await ctx.agentTeams.updateTask(worker, {
      taskId: first.id, expectedRevision: first.revision, action: 'claim',
    })
    const claimedSecond = await ctx.agentTeams.updateTask(worker, {
      taskId: second.id, expectedRevision: second.revision, action: 'claim',
    })
    expect(ctx.agentTeams.getTask(lead, sibling.id).writeScopeWarnings).toEqual([`write scopes overlap with ${first.id}`])

    await workerHandle.dispose()
    await waitNoAgent(ctx, worker.id)

    await vi.waitFor(() => {
      expect(ctx.agentTeams.getTask(lead, first.id).status).toBe('pending')
    }, { timeout: 5_000 })

    const releasedFirst = ctx.agentTeams.getTask(lead, first.id)
    const releasedSecond = ctx.agentTeams.getTask(lead, second.id)
    expect(releasedFirst).toMatchObject({
      id: first.id,
      revision: claimedFirst.revision + 1,
      status: 'pending',
      ready: true,
    })
    expect('ownerId' in releasedFirst).toBe(false)
    expect('ownerName' in releasedFirst).toBe(false)
    expect(releasedSecond).toMatchObject({
      id: second.id,
      revision: claimedSecond.revision + 1,
      status: 'pending',
      ready: true,
    })
    expect('ownerId' in releasedSecond).toBe(false)
    expect('ownerName' in releasedSecond).toBe(false)
    expect(ctx.agentTeams.getTask(lead, sibling.id).writeScopeWarnings).toEqual([])

    expect(releaseEvents(lead)).toEqual([
      { taskId: first.id, revision: 3, release: { ownerId: worker.id, reason: 'member-ended' } },
      { taskId: second.id, revision: 3, release: { ownerId: worker.id, reason: 'member-ended' } },
    ])

    const reclaimed = await ctx.agentTeams.updateTask(peer, {
      taskId: first.id, expectedRevision: releasedFirst.revision, action: 'claim',
    })
    expect(reclaimed).toMatchObject({ status: 'in_progress', ownerId: peer.id, revision: 4 })
  })

  it('releases uncompleted tasks with member-ended when a spawned subagent ends naturally', async () => {
    const turnGate = Promise.withResolvers<undefined>()
    const { ctx, lead, adapter } = await setup([textResponse('finished without completing task')])
    const originalStream = adapter.stream.bind(adapter)
    vi.spyOn(adapter, 'stream').mockImplementationOnce(async function* (options) {
      await turnGate.promise
      yield* originalStream(options)
    })

    const task = await ctx.agentTeams.createTask(lead, { subject: 'natural end', description: 'left in progress' })
    const started = await spawnMember(ctx, lead, 'natural-worker')
    const worker = await waitRunning(ctx, started.childId)
    await ctx.agentTeams.updateTask(worker, {
      taskId: task.id, expectedRevision: task.revision, action: 'claim',
    })
    turnGate.resolve(undefined)
    await started.result
    await waitNoAgent(ctx, started.childId)

    await vi.waitFor(() => {
      expect(ctx.agentTeams.getTask(lead, task.id).status).toBe('pending')
    }, { timeout: 5_000 })

    const updated = ctx.agentTeams.getTask(lead, task.id)
    expect(updated).toMatchObject({ status: 'pending', ready: true, revision: 3 })
    expect('ownerId' in updated).toBe(false)
    expect('ownerName' in updated).toBe(false)
    expect(releaseEvents(lead)).toEqual([
      { taskId: task.id, revision: 3, release: { ownerId: started.childId, reason: 'member-ended' } },
    ])
  })

  it('releases uncompleted tasks with member-failed when a member run fails', async () => {
    const { ctx, lead } = await setup([
      () => { throw new Error('upstream model crashed') },
    ])
    const workerHandle = await createResident(ctx, lead, 'failing-resident')
    const peerHandle = await createResident(ctx, lead, 'recovery-peer')
    const worker = workerHandle.agent
    const peer = peerHandle.agent

    const task = await ctx.agentTeams.createTask(lead, { subject: 'fragile', description: 'will fail' })
    const claimed = await ctx.agentTeams.updateTask(worker, {
      taskId: task.id, expectedRevision: task.revision, action: 'claim',
    })

    worker.followup(createUserMessage({ content: [{ type: 'text', text: 'do work' }], source: { kind: 'user' } }))
    await worker.whenIdle()

    await vi.waitFor(() => {
      expect(ctx.agentTeams.getTask(lead, task.id).status).toBe('pending')
    }, { timeout: 5_000 })

    const released = ctx.agentTeams.getTask(lead, task.id)
    expect(released).toMatchObject({ status: 'pending', ready: true, revision: claimed.revision + 1 })
    expect('ownerId' in released).toBe(false)
    expect('ownerName' in released).toBe(false)
    expect(releaseEvents(lead)).toEqual([
      { taskId: task.id, revision: 3, release: { ownerId: worker.id, reason: 'member-failed' } },
    ])

    // Disposing the already-failed member must not append a duplicate release event.
    await workerHandle.dispose()
    await waitNoAgent(ctx, worker.id)
    expect(releaseEvents(lead)).toHaveLength(1)

    const reclaimed = await ctx.agentTeams.updateTask(peer, {
      taskId: task.id, expectedRevision: released.revision, action: 'claim',
    })
    expect(reclaimed).toMatchObject({ status: 'in_progress', ownerId: peer.id })
  })

  it('releases uncompleted tasks once with member-failed when a spawned subagent run fails', async () => {
    const turnGate = Promise.withResolvers<undefined>()
    const { ctx, lead, adapter } = await setup([])
    vi.spyOn(adapter, 'stream').mockImplementationOnce(async function* () {
      await turnGate.promise
      throw new Error('spawned model failure')
    })

    const task = await ctx.agentTeams.createTask(lead, { subject: 'spawn fail', description: 'fails mid-turn' })
    const started = await spawnMember(ctx, lead, 'failing-spawn')
    const worker = await waitRunning(ctx, started.childId)
    await ctx.agentTeams.updateTask(worker, {
      taskId: task.id, expectedRevision: task.revision, action: 'claim',
    })

    turnGate.resolve(undefined)
    const outcome = await started.result
    expect(outcome.stopReason).toBe('error')
    await waitNoAgent(ctx, worker.id)

    await vi.waitFor(() => {
      expect(ctx.agentTeams.getTask(lead, task.id).status).toBe('pending')
    }, { timeout: 5_000 })

    const released = ctx.agentTeams.getTask(lead, task.id)
    expect(released).toMatchObject({ status: 'pending', ready: true, revision: 3 })
    expect('ownerId' in released).toBe(false)
    expect('ownerName' in released).toBe(false)
    expect(releaseEvents(lead)).toEqual([
      { taskId: task.id, revision: 3, release: { ownerId: worker.id, reason: 'member-failed' } },
    ])
  })

  it('releases uncompleted tasks with member-released when a spawned subagent is disposed or removed', async () => {
    const { ctx, lead } = await setup(['hang'])
    const started = await spawnMember(ctx, lead, 'released-worker')
    const worker = await waitRunning(ctx, started.childId)
    const task = await ctx.agentTeams.createTask(lead, { subject: 'released', description: 'owned by disposed subagent' })
    const claimed = await ctx.agentTeams.updateTask(worker, {
      taskId: task.id, expectedRevision: task.revision, action: 'claim',
    })

    await started.dispose()
    await waitNoAgent(ctx, worker.id)

    await vi.waitFor(() => {
      expect(ctx.agentTeams.getTask(lead, task.id).status).toBe('pending')
    }, { timeout: 5_000 })

    const updated = ctx.agentTeams.getTask(lead, task.id)
    expect(updated).toMatchObject({ status: 'pending', ready: true, revision: claimed.revision + 1 })
    expect('ownerId' in updated).toBe(false)
    expect('ownerName' in updated).toBe(false)
    expect(releaseEvents(lead)).toEqual([
      { taskId: task.id, revision: 3, release: { ownerId: worker.id, reason: 'member-released' } },
    ])
  })

  it('does NOT release ownership while a member finishes a turn and stays alive as idle', async () => {
    const { ctx, lead } = await setup([textResponse('first step done, staying alive')])
    const workerHandle = await createResident(ctx, lead, 'idle-worker')
    const worker = workerHandle.agent
    const task = await ctx.agentTeams.createTask(lead, { subject: 'long task', description: 'spans multiple turns' })
    const claimed = await ctx.agentTeams.updateTask(worker, {
      taskId: task.id, expectedRevision: task.revision, action: 'claim',
    })

    worker.followup(createUserMessage({ content: [{ type: 'text', text: 'make progress' }], source: { kind: 'user' } }))
    await worker.whenIdle()

    expect(worker.status).toBe('idle')
    expect(ctx.agents.get(worker.id)).toBe(worker)
    const current = ctx.agentTeams.getTask(lead, task.id)
    expect(current).toEqual(claimed)
    expect(current).toMatchObject({ status: 'in_progress', ownerId: worker.id, revision: 2 })
    expect(releaseEvents(lead)).toEqual([])
  })

  it('keeps owner on completed tasks when a member ends, fails, or is released', async () => {
    const { ctx, lead } = await setup(['hang', () => { throw new Error('failed after completing one') }])
    const endedHandle = await createResident(ctx, lead, 'mixed-ended')
    const endedWorker = endedHandle.agent
    const completedOnlyHandle = await createResident(ctx, lead, 'completed-only')
    const completedOnly = completedOnlyHandle.agent

    const doneTask = await ctx.agentTeams.createTask(lead, { subject: 'done', description: 'finished' })
    const openTask = await ctx.agentTeams.createTask(lead, { subject: 'open', description: 'still in progress' })
    const soloDone = await ctx.agentTeams.createTask(lead, { subject: 'solo', description: 'only completed task' })

    const claimedDone = await ctx.agentTeams.updateTask(endedWorker, {
      taskId: doneTask.id, expectedRevision: doneTask.revision, action: 'claim',
    })
    const completedDone = await ctx.agentTeams.updateTask(endedWorker, {
      taskId: doneTask.id, expectedRevision: claimedDone.revision, action: 'complete',
    })
    await ctx.agentTeams.updateTask(endedWorker, {
      taskId: openTask.id, expectedRevision: openTask.revision, action: 'claim',
    })

    const claimedSolo = await ctx.agentTeams.updateTask(completedOnly, {
      taskId: soloDone.id, expectedRevision: soloDone.revision, action: 'claim',
    })
    const completedSolo = await ctx.agentTeams.updateTask(completedOnly, {
      taskId: soloDone.id, expectedRevision: claimedSolo.revision, action: 'complete',
    })

    await endedHandle.dispose()
    await waitNoAgent(ctx, endedWorker.id)

    await vi.waitFor(() => {
      expect(ctx.agentTeams.getTask(lead, openTask.id).status).toBe('pending')
    }, { timeout: 5_000 })

    expect(ctx.agentTeams.getTask(lead, doneTask.id)).toEqual(completedDone)
    expect(ctx.agentTeams.getTask(lead, doneTask.id)).toMatchObject({
      status: 'completed',
      ownerId: endedWorker.id,
      revision: completedDone.revision,
    })

    // A member owning only completed tasks appends no release event at all.
    const countBeforeSolo = lead.session.ownEvents().length
    await completedOnlyHandle.dispose()
    await waitNoAgent(ctx, completedOnly.id)
    expect(ctx.agentTeams.getTask(lead, soloDone.id)).toEqual(completedSolo)
    expect(lead.session.ownEvents()).toHaveLength(countBeforeSolo)

    // Also verify released spawned subagent keeps completed task owner while releasing uncompleted work.
    const started = await spawnMember(ctx, lead, 'spawn-mixed')
    const spawned = await waitRunning(ctx, started.childId)
    const spawnedDone = await ctx.agentTeams.createTask(lead, { subject: 'spawn-done', description: 'done' })
    const spawnedOpen = await ctx.agentTeams.createTask(lead, { subject: 'spawn-open', description: 'open' })
    const c1 = await ctx.agentTeams.updateTask(spawned, {
      taskId: spawnedDone.id, expectedRevision: spawnedDone.revision, action: 'claim',
    })
    const finished = await ctx.agentTeams.updateTask(spawned, {
      taskId: spawnedDone.id, expectedRevision: c1.revision, action: 'complete',
    })
    await ctx.agentTeams.updateTask(spawned, {
      taskId: spawnedOpen.id, expectedRevision: spawnedOpen.revision, action: 'claim',
    })

    await started.dispose()
    await waitNoAgent(ctx, spawned.id)
    await vi.waitFor(() => {
      expect(ctx.agentTeams.getTask(lead, spawnedOpen.id).status).toBe('pending')
    }, { timeout: 5_000 })

    expect(ctx.agentTeams.getTask(lead, spawnedDone.id)).toEqual(finished)
    expect(ctx.agentTeams.getTask(lead, spawnedDone.id)).toMatchObject({
      status: 'completed',
      ownerId: spawned.id,
      ownerName: 'agent-1',
    })
  })

  it('replays released ownership durably across a restart and keeps completed owners intact', async () => {
    const storageRoot = mkdtempSync(join(tmpdir(), 'dsh-team-release-restart-'))
    roots.push(storageRoot)
    const rootId = brandString<SessionId>('restart-release-root')

    const first = await createStack(storageRoot, [
      () => { throw new Error('worker failed before restart') },
    ])
    const lead = (await first.ctx.agents.create({ sessionId: rootId, agentOptions: { provider: 'mock', model: 'mock' } })).agent
    await first.ctx.agentTeams.setEnabled(lead, true)

    const endedHandle = await createResident(first.ctx, lead, 'ended-member')
    const failedHandle = await createResident(first.ctx, lead, 'failed-member')
    const ended = endedHandle.agent
    const failed = failedHandle.agent

    const endedTask = await first.ctx.agentTeams.createTask(lead, { subject: 'ended work', description: 'released on dispose' })
    const failedTask = await first.ctx.agentTeams.createTask(lead, { subject: 'failed work', description: 'released on error' })
    const doneTask = await first.ctx.agentTeams.createTask(lead, { subject: 'finished work', description: 'keeps owner across restart' })

    await first.ctx.agentTeams.updateTask(ended, {
      taskId: endedTask.id, expectedRevision: endedTask.revision, action: 'claim',
    })
    const doneClaim = await first.ctx.agentTeams.updateTask(ended, {
      taskId: doneTask.id, expectedRevision: doneTask.revision, action: 'claim',
    })
    const doneCompleted = await first.ctx.agentTeams.updateTask(ended, {
      taskId: doneTask.id, expectedRevision: doneClaim.revision, action: 'complete',
    })
    await first.ctx.agentTeams.updateTask(failed, {
      taskId: failedTask.id, expectedRevision: failedTask.revision, action: 'claim',
    })

    await endedHandle.dispose()
    await waitNoAgent(first.ctx, ended.id)

    failed.followup(createUserMessage({ content: [{ type: 'text', text: 'fail' }], source: { kind: 'user' } }))
    await failed.whenIdle()

    await vi.waitFor(() => {
      expect(first.ctx.agentTeams.getTask(lead, endedTask.id).status).toBe('pending')
      expect(first.ctx.agentTeams.getTask(lead, failedTask.id).status).toBe('pending')
    }, { timeout: 5_000 })

    // Teardown drains any in-flight automatic release flushes before closing persistence.
    await first.dispose()

    const second = await createStack(storageRoot, [])
    const resumedHandle = await second.ctx.agents.resume({
      resumeSessionId: rootId,
      agentOptions: { provider: 'mock', model: 'mock' },
    })
    const resumedLead = resumedHandle.agent

    const replayedEnded = second.ctx.agentTeams.getTask(resumedLead, endedTask.id)
    const replayedFailed = second.ctx.agentTeams.getTask(resumedLead, failedTask.id)
    const replayedDone = second.ctx.agentTeams.getTask(resumedLead, doneTask.id)

    expect(replayedEnded).toMatchObject({ id: endedTask.id, revision: 3, status: 'pending', ready: true })
    expect('ownerId' in replayedEnded).toBe(false)
    expect('ownerName' in replayedEnded).toBe(false)
    expect(replayedFailed).toMatchObject({ id: failedTask.id, revision: 3, status: 'pending', ready: true })
    expect('ownerId' in replayedFailed).toBe(false)
    expect('ownerName' in replayedFailed).toBe(false)
    expect(replayedDone).toEqual(doneCompleted)

    expect(releaseEvents(resumedLead)).toEqual([
      { taskId: endedTask.id, revision: 3, release: { ownerId: ended.id, reason: 'member-ended' } },
      { taskId: failedTask.id, revision: 3, release: { ownerId: failed.id, reason: 'member-failed' } },
    ])

    const projection = second.ctx.sessionProjections.getProjections(resumedLead.session).values.agentTeam
    expect(projection).toMatchObject({
      enabled: true,
      tasks: [replayedEnded, replayedFailed, replayedDone],
    })

    // Released tasks are immediately claimable after restart.
    const nextWorker = (await createResident(second.ctx, resumedLead, 'fresh-worker')).agent
    const claimedAfterRestart = await second.ctx.agentTeams.updateTask(nextWorker, {
      taskId: failedTask.id, expectedRevision: replayedFailed.revision, action: 'claim',
    })
    expect(claimedAfterRestart).toMatchObject({ status: 'in_progress', ownerId: nextWorker.id, revision: 4 })

    await resumedHandle.dispose()
    await second.dispose()
  })

  it('validates explicit releaseMemberTasks authority, arguments, and disabled mode', async () => {
    const { ctx, lead } = await setup()
    const workerHandle = await createResident(ctx, lead, 'explicit-worker')
    const worker = workerHandle.agent
    const task = await ctx.agentTeams.createTask(lead, { subject: 'explicit', description: 'released via API' })
    await ctx.agentTeams.updateTask(worker, {
      taskId: task.id, expectedRevision: task.revision, action: 'claim',
    })

    await expect(ctx.agentTeams.releaseMemberTasks(worker, worker.id))
      .rejects.toMatchObject({ name: 'TeamError', code: 'TEAM_LEAD_REQUIRED' })
    await expect(ctx.agentTeams.releaseMemberTasks(lead, lead.id))
      .rejects.toMatchObject({ name: 'TeamError', code: 'TEAM_INVALID_ARGUMENT' })
    await expect(ctx.agentTeams.releaseMemberTasks(lead, worker.id, 'bad-reason' as TeamTaskReleaseReason))
      .rejects.toMatchObject({ name: 'TeamError', code: 'TEAM_INVALID_ARGUMENT' })

    await ctx.agentTeams.setEnabled(lead, false)
    await expect(ctx.agentTeams.releaseMemberTasks(lead, worker.id))
      .rejects.toMatchObject({ name: 'TeamError', code: 'TEAM_DISABLED' })
    await ctx.agentTeams.setEnabled(lead, true)

    const released = await ctx.agentTeams.releaseMemberTasks(lead, worker.id, 'member-released')
    expect(released).toHaveLength(1)
    expect(released[0]).toMatchObject({ id: task.id, status: 'pending', ready: true, revision: 3 })
    expect(releaseEvents(lead)).toEqual([
      { taskId: task.id, revision: 3, release: { ownerId: worker.id, reason: 'member-released' } },
    ])

    // Calling again when nothing remains owned is a no-op with no new journal event.
    expect(await ctx.agentTeams.releaseMemberTasks(lead, worker.id, 'member-released')).toEqual([])
    expect(releaseEvents(lead)).toHaveLength(1)
  })

  it('contains flush errors during automatic release without breaking member disposal', async () => {
    const { ctx, lead } = await setup()
    const workerHandle = await createResident(ctx, lead, 'flush-error-worker')
    const worker = workerHandle.agent
    const task = await ctx.agentTeams.createTask(lead, { subject: 'flush-fail', description: 'flush rejects' })
    await ctx.agentTeams.updateTask(worker, {
      taskId: task.id, expectedRevision: task.revision, action: 'claim',
    })

    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
    vi.spyOn(ctx.sessions, 'flush').mockRejectedValueOnce(new Error('disk full'))

    await workerHandle.dispose()
    await waitNoAgent(ctx, worker.id)

    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('automatic ownership release (member-ended)'))
    }, { timeout: 5_000 })
    expect(ctx.agentTeams.getTask(lead, task.id)).toMatchObject({ status: 'pending', revision: 3 })
  })
})
