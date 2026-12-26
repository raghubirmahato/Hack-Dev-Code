import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import { brandString } from '@hackdevcode/dsh-brand'
import { HarnessError } from '@hackdevcode/dsh-error'
import type { ToolCallId } from '@hackdevcode/dsh-llm'
import type { Session, SessionId } from '@hackdevcode/dsh-session'
import SessionStore from '@hackdevcode/dsh-session-store'
import { createLiveSession, MemorySessionDataService } from '@hackdevcode/dsh-agent-loop-testkit'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import SystemPrompt from '@hackdevcode/dsh-system-prompt'
import ToolRuntime, { defineTool } from '@hackdevcode/dsh-tools'
import * as NativeToolRegistryPlugin from '@hackdevcode/dsh-tool-registry-native'
import type { Agent } from '@hackdevcode/dsh-agent'
import FeedbackMinerService, { describeFix, FeedbackMinerError, liveTalkFailureSignal, normalizeErrorSignature, PITFALLS_SECTION } from '../src/index.ts'
import { copyDaily, replaceDamaged } from '../src/safekeeping.ts'
import type { Config } from '../src/index.ts'

const tempDirs: string[] = []

async function makeTempDbPath(filename = 'feedback-miner.sqlite'): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-feedback-miner-'))
  tempDirs.push(dir)
  return join(dir, filename)
}

async function createMinerHost(dbPath: string, extraConfig: Config = {}): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SessionStore)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistryPlugin)
  await ctx.plugin(FeedbackMinerService, { dbPath, ...extraConfig })
  return ctx
}

let minerTestSessionSeq = 0
function nextTestSession(ctx: Context): Promise<Session> {
  minerTestSessionSeq += 1
  return createLiveSession(ctx, { id: brandString<SessionId>(`miner-test-${minerTestSessionSeq}`) })
}

function stubAgent(session: Session): Agent {
  const holder: object = { session }
  return holder as Agent
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) await rm(dir, { recursive: true, force: true })
  }
})

describe('FeedbackMinerService', () => {
  it('goes on with its last copy, or a new file, when its database is damaged', async () => {
    const dbPath = await makeTempDbPath()
    const db = new DatabaseSync(dbPath)
    db.exec('CREATE TABLE kept (word TEXT); INSERT INTO kept VALUES (1)')
    await copyDaily(db, dbPath)
    db.close()
    await writeFile(dbPath, 'no database at all '.repeat(300))
    const ctx = await createMinerHost(dbPath)
    expect(await ctx.feedbackMiner.listProposals()).toEqual([])
    const again = new DatabaseSync(dbPath, { readOnly: true })
    expect(again.prepare('SELECT COUNT(*) AS n FROM kept').get()).toEqual({ n: 1 })
    again.close()
    expect((await readdir(dirname(dbPath))).filter(name => name.includes('.damaged-'))).toHaveLength(1)
    await ctx.fiber.dispose()
    const other = await makeTempDbPath()
    await writeFile(other, 'no database at all '.repeat(300))
    // A copy that is damaged as well is no help.
    await writeFile(`${other}.copy`, 'no database either '.repeat(300))
    const fresh = await createMinerHost(other)
    expect(await fresh.feedbackMiner.listProposals()).toEqual([])
    await fresh.fiber.dispose()
    // Another process that saw the damage too leaves the mended file alone.
    expect(await replaceDamaged(other)).toBe('mended')
  })

  it('turns seeded thumbs-down feedback into a persisted proposal card that can be approved or rejected across reopen', async () => {
    const dbPath = await makeTempDbPath()

    let approveId = ''
    let rejectId = ''

    const ctx1 = await createMinerHost(dbPath)
    try {
      const first = await ctx1.feedbackMiner.ingestThumbsDown({
        sessionId: 'session-1',
        messageId: 'msg-101',
        category: 'accuracy',
        comment: 'Skipped running the lint check before finishing.',
      })
      expect(first.created).toBe(true)
      const firstProposal = first.proposal
      expect(firstProposal).toBeDefined()
      if (firstProposal === undefined) throw new Error('expected proposal from thumbs-down')
      expect(firstProposal.status).toBe('pending')
      expect(firstProposal.kind).toBe('prompt-tweak')
      expect(firstProposal.evidence).toHaveLength(1)
      expect(firstProposal.evidence[0]?.sessionId).toBe('session-1')
      expect(firstProposal.evidence[0]?.excerpt).toContain('Skipped running the lint check')
      approveId = firstProposal.id

      // A second similar thumbs-down deduplicates onto the same pending card.
      const dup = await ctx1.feedbackMiner.ingestThumbsDown({
        sessionId: 'session-2',
        messageId: 'msg-202',
        category: 'accuracy',
        comment: 'Skipped running the lint check before finishing!',
      })
      expect(dup.created).toBe(false)
      expect(dup.proposal?.id).toBe(approveId)
      expect(dup.proposal?.evidence).toHaveLength(2)

      // A distinct thumbs-down creates a separate proposal card.
      const second = await ctx1.feedbackMiner.ingestThumbsDown({
        sessionId: 'session-3',
        messageId: 'msg-303',
        category: 'formatting',
        comment: 'Used raw file paths instead of clickable markdown links.',
      })
      expect(second.created).toBe(true)
      const secondProposal = second.proposal
      if (secondProposal === undefined) throw new Error('expected second proposal')
      rejectId = secondProposal.id
      expect(rejectId).not.toBe(approveId)

      const approved = await ctx1.feedbackMiner.approveProposal(approveId, 'Add lint reminder to checklist.')
      expect(approved.status).toBe('approved')
      expect(approved.decisionNote).toBe('Add lint reminder to checklist.')
      expect(approved.decidedAt).toBeTypeOf('number')

      const rejected = await ctx1.feedbackMiner.rejectProposal(rejectId, 'Already covered by workspace rules.')
      expect(rejected.status).toBe('rejected')
      expect(rejected.decisionNote).toBe('Already covered by workspace rules.')

      // Re-deciding an already decided card throws typed FeedbackMinerError.
      await expect(ctx1.feedbackMiner.approveProposal(approveId))
        .rejects.toMatchObject({ name: 'FeedbackMinerError', code: 'FEEDBACK_PROPOSAL_ALREADY_DECIDED' })
    } finally {
      await ctx1.fiber.dispose()
    }

    // Reopen the same SQLite database and verify approved/rejected cards persisted cleanly.
    const ctx2 = await createMinerHost(dbPath)
    try {
      const reloadedApproved = await ctx2.feedbackMiner.getProposal(approveId)
      expect(reloadedApproved).toBeDefined()
      expect(reloadedApproved?.status).toBe('approved')
      expect(reloadedApproved?.decisionNote).toBe('Add lint reminder to checklist.')
      expect(reloadedApproved?.evidence).toHaveLength(2)

      const reloadedRejected = await ctx2.feedbackMiner.getProposal(rejectId)
      expect(reloadedRejected).toBeDefined()
      expect(reloadedRejected?.status).toBe('rejected')
      expect(reloadedRejected?.decisionNote).toBe('Already covered by workspace rules.')

      const approvedList = await ctx2.feedbackMiner.listProposals({ status: 'approved' })
      expect(approvedList.map(p => p.id)).toEqual([approveId])
    } finally {
      await ctx2.fiber.dispose()
    }
  })

  it('turns a seeded undo-fork signal into a proposal card with evidence', async () => {
    const dbPath = await makeTempDbPath()
    const ctx = await createMinerHost(dbPath)
    try {
      const result = await ctx.feedbackMiner.ingestUndoFork({
        sessionId: 'session-undo-1',
        turnId: '4',
        reason: 'Edited production config instead of staging config',
        revertedTools: ['edit_file', 'write_file'],
      })
      expect(result.created).toBe(true)
      const proposal = result.proposal
      expect(proposal).toBeDefined()
      if (proposal === undefined) throw new Error('expected proposal from undo-fork')
      expect(proposal.kind).toBe('workflow-fix')
      expect(proposal.status).toBe('pending')
      expect(proposal.proposedChange.target).toBe('edit_file, write_file')
      expect(proposal.evidence).toHaveLength(1)
      expect(proposal.evidence[0]?.signalKind).toBe('undo-fork')
      expect(proposal.evidence[0]?.sessionId).toBe('session-undo-1')
      expect(proposal.evidence[0]?.excerpt).toContain('staging config')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('clusters repeated tool errors into one deduplicated proposal card while ignoring a single isolated error', async () => {
    const dbPath = await makeTempDbPath()
    const ctx = await createMinerHost(dbPath)
    try {
      // Verify signature normalization strips volatile UUIDs, paths, and numbers.
      expect(normalizeErrorSignature('FS_NOT_FOUND', 'File C:\\tmp\\run-123\\a.txt missing at line 42'))
        .toBe(normalizeErrorSignature('FS_NOT_FOUND', 'File C:\\tmp\\run-999\\b.txt missing at line 88'))

      // First isolated tool error: below default cluster size (2), so NO proposal card yet.
      const err1 = await ctx.feedbackMiner.ingestToolError({
        sessionId: 'sess-a',
        tool: 'browser_click',
        errorCode: 'ELEMENT_NOT_FOUND',
        errorMessage: 'Selector #submit-101 timed out after 5000ms',
        argsSummary: '{"selector":"#submit-101"}',
        domain: 'checkout.example.com',
      })
      expect(err1.created).toBe(false)
      expect(err1.proposal).toBeUndefined()
      expect(await ctx.feedbackMiner.listProposals()).toEqual([])

      // Second matching error (different volatile numbers) crosses threshold and creates ONE card with BOTH evidences.
      const err2 = await ctx.feedbackMiner.ingestToolError({
        sessionId: 'sess-b',
        tool: 'browser_click',
        errorCode: 'ELEMENT_NOT_FOUND',
        errorMessage: 'Selector #submit-205 timed out after 8000ms',
        argsSummary: '{"selector":"#submit-205"}',
        domain: 'checkout.example.com',
      })
      expect(err2.created).toBe(true)
      const clusterProposal = err2.proposal
      expect(clusterProposal).toBeDefined()
      if (clusterProposal === undefined) throw new Error('expected clustered proposal card')
      expect(clusterProposal.kind).toBe('tool-guard')
      expect(clusterProposal.domain).toBe('checkout.example.com')
      expect(clusterProposal.evidence).toHaveLength(2)
      expect(clusterProposal.evidence.map(e => e.sessionId)).toEqual(['sess-a', 'sess-b'])

      // Third matching error collapses into the SAME pending card, carrying all 3 evidences.
      const err3 = await ctx.feedbackMiner.ingestToolError({
        sessionId: 'sess-c',
        tool: 'browser_click',
        errorCode: 'ELEMENT_NOT_FOUND',
        errorMessage: 'Selector #submit-399 timed out after 9500ms',
        domain: 'checkout.example.com',
      })
      expect(err3.created).toBe(false)
      expect(err3.proposal?.id).toBe(clusterProposal.id)
      expect(err3.proposal?.evidence).toHaveLength(3)

      const allPending = await ctx.feedbackMiner.listProposals({ status: 'pending' })
      expect(allPending).toHaveLength(1)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('automatically mines recurring tool errors emitted via tools/result events', async () => {
    const dbPath = await makeTempDbPath()
    const ctx = await createMinerHost(dbPath)
    try {
      ctx.tools.register(defineTool({
        name: 'flaky_lookup',
        description: 'Test tool that fails with a stable error code.',
        parameters: {
          id: { type: 'string', required: true, description: 'Lookup target id.' },
        },
        output: {
          schema: { type: 'string' },
          render: (_args, value) => [{ type: 'text', text: value }],
        },
        execute(args) {
          return Promise.reject(new HarnessError(`Upstream lookup failed for item ${args.id}`, 'UPSTREAM_TIMEOUT'))
        },
      }))

      const session = await nextTestSession(ctx)
      const agent = stubAgent(session)

      await ctx.tools.execute({
        calls: [{
          type: 'tool-call',
          id: brandString<ToolCallId>('c1'),
          name: 'flaky_lookup',
          arguments: JSON.stringify({ id: '41' }),
        }],
        signal: new AbortController().signal,
        agent,
      })
      await ctx.feedbackMiner.flush()
      expect(await ctx.feedbackMiner.listProposals()).toHaveLength(0)

      await ctx.tools.execute({
        calls: [{
          type: 'tool-call',
          id: brandString<ToolCallId>('c2'),
          name: 'flaky_lookup',
          arguments: JSON.stringify({ id: '99' }),
        }],
        signal: new AbortController().signal,
        agent,
      })
      await ctx.feedbackMiner.flush()

      const proposals = await ctx.feedbackMiner.listProposals({ status: 'pending' })
      expect(proposals).toHaveLength(1)
      expect(proposals[0]?.kind).toBe('tool-guard')
      expect(proposals[0]?.proposedChange.target).toBe('flaky_lookup')
      expect(proposals[0]?.evidence).toHaveLength(2)
      expect(proposals[0]?.evidence[0]?.sessionId).toBe(session.id)

      // Missing proposal lookup on approve throws typed FeedbackMinerError.
      try {
        await ctx.feedbackMiner.approveProposal('missing-id')
        expect.unreachable('should reject unknown proposal id')
      } catch (error) {
        expect(error).toBeInstanceOf(FeedbackMinerError)
        expect((error as FeedbackMinerError).code).toBe('FEEDBACK_PROPOSAL_NOT_FOUND')
      }
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('uses lazy node:sqlite import and normalizes UUIDs, ISO timestamps, hex addresses, Windows/UNC/POSIX temp paths', async () => {
    const indexSource = await readFile(join(import.meta.dirname, '..', 'src', 'index.ts'), 'utf8')
    expect(indexSource).not.toMatch(/^\s*import\s+(?!type\b)[^;\n]*['"]node:sqlite['"]/mu)
    expect(indexSource).toMatch(/await\s+import\(['"]node:sqlite['"]\)/u)

    // UUIDs + ISO-8601 timestamps (both Z and numeric offset) + hex addresses collapse identically.
    const sigA = normalizeErrorSignature(
      'IO_ERR',
      'At 2026-12-06T18:47:46.123Z req 550e8400-e29b-41d4-a716-446655440000 failed at 0x7fff001a',
    )
    const sigB = normalizeErrorSignature(
      'IO_ERR',
      'At 2026-12-07T01:02:03+05:30 req 123e4567-e89b-12d3-a456-426614174000 failed at 0xdeadbeef',
    )
    expect(sigA).toBe(sigB)

    // Windows backslash, Windows forward-slash, UNC, and POSIX temp paths (including paths with UUIDs) collapse to <path>.
    const winBackslash = normalizeErrorSignature('FS_ERR', 'Cannot read C:\\Users\\Alice\\Temp\\run-1\\a.log')
    const winForward = normalizeErrorSignature('FS_ERR', 'Cannot read C:/Users/Bob/Temp/run-2/b.log')
    const uncPath = normalizeErrorSignature('FS_ERR', 'Cannot read \\\\fileserver\\share\\tmp\\c.log')
    const posixPath = normalizeErrorSignature('FS_ERR', 'Cannot read /tmp/dsh-99/d.log')
    const posixUuidPath = normalizeErrorSignature('FS_ERR', 'Cannot read /tmp/550e8400-e29b-41d4-a716-446655440000/e.log')
    expect(winBackslash).toBe(winForward)
    expect(winBackslash).toBe(uncPath)
    expect(winBackslash).toBe(posixPath)
    expect(winBackslash).toBe(posixUuidPath)
  })

  it('handles concurrent ingests safely, bounds evidence, enforces decision transitions, and re-clusters after approval', async () => {
    const dbPath = await makeTempDbPath()
    const ctx = await createMinerHost(dbPath, { minErrorClusterSize: 2, maxEvidencePerProposal: 3 })
    try {
      // Fire 6 concurrent matching tool errors simultaneously: must serialize into ONE pending proposal bounded to 3 evidence records.
      const results = await Promise.all(
        Array.from({ length: 6 }, (_, i) => ctx.feedbackMiner.ingestToolError({
          sessionId: `sess-conc-${i}`,
          tool: 'shell_exec',
          errorCode: 'EXIT_1',
          errorMessage: `Command failed at /tmp/run-${i}/script.sh line ${i + 1}`,
          timestamp: 1_700_000_000_000 + i,
        })),
      )
      expect(results.filter(r => r.created)).toHaveLength(1)

      const pending = await ctx.feedbackMiner.listProposals({ status: 'pending' })
      expect(pending).toHaveLength(1)
      const card = pending[0]
      if (card === undefined) throw new Error('expected single pending proposal')
      expect(card.evidence).toHaveLength(3)
      // Bounded list retains the 3 most recent signals.
      expect(card.evidence.map(e => e.sessionId)).toEqual(['sess-conc-3', 'sess-conc-4', 'sess-conc-5'])

      // Concurrent double-approve: exactly one succeeds, the second rejects with FEEDBACK_PROPOSAL_ALREADY_DECIDED.
      const settled = await Promise.allSettled([
        ctx.feedbackMiner.approveProposal(card.id, 'First reviewer'),
        ctx.feedbackMiner.approveProposal(card.id, 'Second reviewer'),
      ])
      expect(settled.filter(s => s.status === 'fulfilled')).toHaveLength(1)
      const rejectedAttempt = settled.find(s => s.status === 'rejected')
      expect(rejectedAttempt?.status).toBe('rejected')
      if (rejectedAttempt?.status === 'rejected') {
        expect(rejectedAttempt.reason).toMatchObject({
          name: 'FeedbackMinerError',
          code: 'FEEDBACK_PROPOSAL_ALREADY_DECIDED',
        })
      }

      // Reject-after-approve also fails with FEEDBACK_PROPOSAL_ALREADY_DECIDED.
      await expect(ctx.feedbackMiner.rejectProposal(card.id))
        .rejects.toMatchObject({ name: 'FeedbackMinerError', code: 'FEEDBACK_PROPOSAL_ALREADY_DECIDED' })

      // Immediately ingesting 2 more matching errors (even within the same millisecond) creates a brand-new pending cluster!
      const post1 = await ctx.feedbackMiner.ingestToolError({
        sessionId: 'sess-post-1',
        tool: 'shell_exec',
        errorCode: 'EXIT_1',
        errorMessage: 'Command failed at /tmp/run-100/script.sh line 10',
      })
      expect(post1.created).toBe(false)
      const post2 = await ctx.feedbackMiner.ingestToolError({
        sessionId: 'sess-post-2',
        tool: 'shell_exec',
        errorCode: 'EXIT_1',
        errorMessage: 'Command failed at /tmp/run-101/script.sh line 11',
      })
      expect(post2.created).toBe(true)
      expect(post2.proposal?.id).not.toBe(card.id)
      expect(post2.proposal?.evidence).toHaveLength(2)

      // Approve-after-reject also fails with FEEDBACK_PROPOSAL_ALREADY_DECIDED.
      const secondId = post2.proposal?.id ?? ''
      await ctx.feedbackMiner.rejectProposal(secondId, 'Not needed')
      await expect(ctx.feedbackMiner.approveProposal(secondId))
        .rejects.toMatchObject({ name: 'FeedbackMinerError', code: 'FEEDBACK_PROPOSAL_ALREADY_DECIDED' })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('never crashes tool execution if the feedback-miner SQLite database fails to open', async () => {
    // Point dbPath to an existing directory so SQLite fails to open it.
    const dirPath = await makeTempDbPath('not-a-file-dir')
    await mkdir(dirPath, { recursive: true })
    const ctx = await createMinerHost(dirPath)
    try {
      ctx.tools.register(defineTool({
        name: 'failing_tool_db_down',
        description: 'Tool that emits an error while feedback-miner DB is broken.',
        parameters: {},
        output: {
          schema: { type: 'string' },
          render: (_args, value) => [{ type: 'text', text: value }],
        },
        execute() {
          return Promise.reject(new HarnessError('Expected tool failure', 'TOOL_BROKEN'))
        },
      }))

      // Tool execution must return the normal tool error result without crashing even though feedback-miner DB fails.
      const batch = await ctx.tools.execute({
        calls: [{
          type: 'tool-call',
          id: brandString<ToolCallId>('c-db-down'),
          name: 'failing_tool_db_down',
          arguments: '{}',
        }],
        signal: new AbortController().signal,
      })
      expect(batch.results).toHaveLength(1)
      expect(batch.results[0]?.result.isError).toBe(true)
      await ctx.feedbackMiner.flush()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('mines real Cordis feedback/committed and session/event (feedback/message-put + forked turn/end) while ignoring positive ratings and aborted tools', async () => {
    const dbPath = await makeTempDbPath('events.sqlite')
    const ctx = await createMinerHost(dbPath)
    try {
      const session = await nextTestSession(ctx)
      const emit = ctx.emit.bind(ctx)
      const rawEmit = (event: string, ...args: unknown[]): void => {
        Reflect.apply(emit, undefined, [event, ...args])
      }
      const updatedAt = 1_700_000_123_456

      // 1. Real feedback/committed negative rating creates a pending proposal card.
      const feedbackPayload = {
        sessionId: session.id,
        item: {
          messageId: 'msg-neg-1',
          rating: 'negative',
          category: 'accuracy',
          note: 'Forgot to run type check before replying.',
          updatedAt,
        },
      }
      rawEmit('feedback/committed', {
        meta: { id: session.id },
        inheritedEventCount: 0,
        events: [{ type: 'feedback/message-put', data: feedbackPayload }],
      })
      await ctx.feedbackMiner.flush()

      // Duplicate delivery via real Session.append('feedback/message-put', ...) is deduplicated cleanly.
      const appendCustom = session.append.bind(session) as (type: string, data: unknown) => void
      appendCustom('feedback/message-put', feedbackPayload)
      await ctx.feedbackMiner.flush()

      // Positive feedback MUST NOT create a proposal card.
      rawEmit('feedback/committed', {
        meta: { id: session.id },
        inheritedEventCount: 0,
        events: [{
          type: 'feedback/message-put',
          data: {
            sessionId: session.id,
            item: {
              messageId: 'msg-pos-1',
              rating: 'positive',
              note: 'Great answer!',
              updatedAt: updatedAt + 1,
            },
          },
        }],
      })
      await ctx.feedbackMiner.flush()

      const afterFeedback = await ctx.feedbackMiner.listProposals({ status: 'pending' })
      expect(afterFeedback).toHaveLength(1)
      expect(afterFeedback[0]?.evidence).toHaveLength(1)
      expect(afterFeedback[0]?.evidence[0]?.excerpt).toContain('Forgot to run type check')

      // 2. Real Session turn/end event with TurnEndReason `{ kind: 'forked' }` creates an undo-fork proposal card!
      session.append('turn/start', { turn: 1 })
      session.append('turn/end', { turn: 1, reason: { kind: 'forked' } })
      await ctx.feedbackMiner.flush()

      const afterFork = await ctx.feedbackMiner.listProposals({ status: 'pending' })
      expect(afterFork).toHaveLength(2)
      const forkCard = afterFork.find(p => p.kind === 'workflow-fix')
      expect(forkCard).toBeDefined()
      expect(forkCard?.evidence[0]?.signalKind).toBe('undo-fork')
      expect(forkCard?.evidence[0]?.sessionId).toBe(session.id)

      // 3. Aborted tool executions (ABORTED code) are ignored and never form a tool-guard proposal.
      ctx.tools.register(defineTool({
        name: 'abortable_tool',
        description: 'Tool that rejects with ABORTED.',
        parameters: {},
        output: {
          schema: { type: 'string' },
          render: (_args, value) => [{ type: 'text', text: value }],
        },
        execute() {
          return Promise.reject(new HarnessError('User cancelled tool', 'ABORTED'))
        },
      }))

      for (let i = 0; i < 3; i += 1) {
        await ctx.tools.execute({
          calls: [{
            type: 'tool-call',
            id: brandString<ToolCallId>(`abort-${i}`),
            name: 'abortable_tool',
            arguments: '{}',
          }],
          signal: new AbortController().signal,
          agent: stubAgent(session),
        })
      }
      await ctx.feedbackMiner.flush()
      expect(await ctx.feedbackMiner.listProposals({ kind: 'tool-guard' })).toEqual([])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('preserves monotonic timestamps across DB reopen so post-decision re-clustering triggers cleanly', async () => {
    const dbPath = await makeTempDbPath('reopen-recluster.sqlite')
    let firstId = ''

    const ctx1 = await createMinerHost(dbPath, { minErrorClusterSize: 2 })
    try {
      await ctx1.feedbackMiner.ingestToolError({
        sessionId: 's1',
        tool: 'net_fetch',
        errorCode: 'ETIMEDOUT',
        errorMessage: 'Request timed out after 5000ms',
      })
      const second = await ctx1.feedbackMiner.ingestToolError({
        sessionId: 's2',
        tool: 'net_fetch',
        errorCode: 'ETIMEDOUT',
        errorMessage: 'Request timed out after 6000ms',
      })
      firstId = second.proposal?.id ?? ''
      expect(firstId.length).toBeGreaterThan(0)
      await ctx1.feedbackMiner.approveProposal(firstId, 'Added retry policy')
    } finally {
      await ctx1.fiber.dispose()
    }

    // Reopen immediately in the same millisecond and ingest 2 fresh matching failures.
    const ctx2 = await createMinerHost(dbPath, { minErrorClusterSize: 2 })
    try {
      const post1 = await ctx2.feedbackMiner.ingestToolError({
        sessionId: 's3',
        tool: 'net_fetch',
        errorCode: 'ETIMEDOUT',
        errorMessage: 'Request timed out after 7000ms',
      })
      expect(post1.created).toBe(false)
      expect(post1.proposal).toBeUndefined()

      const post2 = await ctx2.feedbackMiner.ingestToolError({
        sessionId: 's4',
        tool: 'net_fetch',
        errorCode: 'ETIMEDOUT',
        errorMessage: 'Request timed out after 8000ms',
      })
      expect(post2.created).toBe(true)
      expect(post2.proposal?.id).not.toBe(firstId)
      expect(post2.proposal?.evidence).toHaveLength(2)
    } finally {
      await ctx2.fiber.dispose()
    }
  })
})

describe('feedback-miner known pitfalls', () => {
  it('shows each new Session the recurring open failures, fixed for that Session', async () => {
    const dbPath = await makeTempDbPath()
    const ctx = await createMinerHost(dbPath)
    try {
      const quiet = await ctx.systemPrompt.assemble({ session: await nextTestSession(ctx) })
      expect(quiet.sections.some(section => section.name === PITFALLS_SECTION)).toBe(false)

      for (const [session, port] of [['s1', 5101], ['s2', 5207], ['s3', 5333]] as const) {
        await ctx.feedbackMiner.ingestToolError({
          sessionId: session, tool: 'bash', errorCode: 'EADDRINUSE', errorMessage: `listen EADDRINUSE: address already in use :::${String(port)}`,
        })
      }
      const session = await nextTestSession(ctx)
      const first = await ctx.systemPrompt.assemble({ session })
      const pitfalls = first.sections.find(section => section.name === PITFALLS_SECTION)
      expect(pitfalls?.text).toContain('# Known pitfalls')
      expect(pitfalls?.text).toContain('seen 3 times')

      // Later failures do not change this Session's prompt.
      await ctx.feedbackMiner.ingestToolError({ sessionId: 's4', tool: 'bash', errorCode: 'EADDRINUSE', errorMessage: 'listen EADDRINUSE :::5400' })
      const second = await ctx.systemPrompt.assemble({ session })
      expect(second.sections.find(section => section.name === PITFALLS_SECTION)?.text).toBe(pitfalls?.text)
    } finally {
      await ctx.fiber.dispose()
    }
  })
})

describe('learned fixes', () => {
  it('names a change of arguments without repeating typed text', () => {
    expect(describeFix({ pid: 4, window_id: 7, x: 1 }, { target: 'w7', x: 1 })).toBe('leave out "pid", "window_id"; add "target"')
    expect(describeFix({ action: 'click', name: 'Save' }, { action: 'invoke', name: 'Save as' })).toBe('use "action": invoke instead of click')
    expect(describeFix({ text: 'a' }, { text: 'a', password: 'hunter2', paste: true })).toBe('add "password", "paste": true')
    expect(describeFix({ a: 1 }, { a: 1 })).toContain('once more')
    expect(describeFix({ app: 'Calculator' }, { app: 'gnome-calculator' })).toBe('use "app": gnome-calculator instead of Calculator')
    expect(describeFix({ app: 'mousepad /home/ada/diary.txt' }, { app: 'mousepad' })).toBeUndefined()
    expect(describeFix({ path: 'one' }, { path: 'two' })).toBeUndefined()
    expect(describeFix({}, { a: 1, b: 2, c: 3, d: 4, e: 5 })).toBeUndefined()
  })

  it('shows what ended a failure twice with the same failure later, and stops when it no longer helps', async () => {
    const dbPath = await makeTempDbPath()
    const ctx = await createMinerHost(dbPath)
    try {
      ctx.tools.register(defineTool({
        name: 'press', description: 'Press.', parameters: { target: { type: 'string' }, pid: { type: 'number' } },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        execute: async (args) => {
          if (args.pid !== undefined) throw new HarnessError('target cannot be combined with pid', 'BAD_TARGET')
          return 'pressed'
        },
      }))
      const press = async (session: Session, args: Record<string, unknown>): Promise<string> => {
        const batch = await ctx.tools.execute({
          calls: [{ type: 'tool-call', id: brandString<ToolCallId>(`c-${String(Math.random())}`), name: 'press', arguments: JSON.stringify(args) }],
          agent: stubAgent(session), signal: new AbortController().signal,
        })
        return JSON.stringify(batch.results[0]?.result)
      }
      for (let round = 0; round < 2; round++) {
        const session = await nextTestSession(ctx)
        expect(await press(session, { target: 'secret-window', pid: 4 })).not.toContain('earlier Sessions')
        expect(await press(session, { target: 'secret-window' })).toContain('pressed')
      }
      const later = await press(await nextTestSession(ctx), { target: 'x', pid: 9 })
      expect(later).toContain('What ended this failure in earlier Sessions: leave out')
      expect(later).not.toContain('secret-window')
      const prompt = await ctx.systemPrompt.assemble({ session: await nextTestSession(ctx) })
      expect(prompt.sections.find(section => section.name === PITFALLS_SECTION)?.text).toContain('What ended it before: leave out "pid"')

      const signal = { sessionId: 'worse', tool: 'press', errorCode: 'BAD_TARGET', errorMessage: 'target cannot be combined with pid' }
      for (let round = 0; round < 3; round++) {
        await ctx.feedbackMiner.noteFailure({ ...signal, sessionId: `worse-${String(round)}` }, { pid: 1, target: 'a' })
        await ctx.feedbackMiner.noteFailure({ ...signal, sessionId: `worse-${String(round)}` }, { target: 'a' })
      }
      expect(await press(await nextTestSession(ctx), { target: 'x', pid: 9 })).not.toContain('earlier Sessions')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('asks once for a playbook when a tool works after several failures', async () => {
    const ctx = await createMinerHost(await makeTempDbPath())
    try {
      const output = { schema: { type: 'string' as const }, render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }] }
      ctx.tools.register(defineTool({
        name: 'open', description: 'Open.', parameters: { path: { type: 'string', required: true } }, output,
        execute: async (args) => { if (args.path !== 'c') throw new Error('no such thing'); return 'opened' },
      }))
      const session = await nextTestSession(ctx)
      const open = async (path: string): Promise<string> => {
        const batch = await ctx.tools.execute({
          calls: [{ type: 'tool-call', id: brandString<ToolCallId>(`c-${String(Math.random())}`), name: 'open', arguments: JSON.stringify({ path }) }],
          agent: stubAgent(session), signal: new AbortController().signal,
        })
        return JSON.stringify(batch.results[0]?.result)
      }
      // Without the memory tool there is nothing to ask for.
      for (const path of ['a', 'b']) await open(path)
      expect(await open('c')).not.toContain('memory_store')
      ctx.tools.register(defineTool({ name: 'memory_store', description: 'Store.', parameters: {}, output, execute: async () => 'stored' }))
      await open('a')
      expect(await open('c')).not.toContain('memory_store')
      for (const path of ['a', 'b']) await open(path)
      expect(await open('c')).toContain('This worked after 2 failed calls of open')
      for (const path of ['a', 'b']) await open(path)
      expect(await open('c')).not.toContain('memory_store')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('shows the earlier fix of a failure that came back', async () => {
    const dbPath = await makeTempDbPath()
    const ctx = await createMinerHost(dbPath)
    try {
      const fail = async (): Promise<void> => {
        for (const sessionId of ['s1', 's2']) await ctx.feedbackMiner.ingestToolError({ sessionId, tool: 'bash', errorCode: 'ENOSPC', errorMessage: 'no space left' })
      }
      await fail()
      const [open] = await ctx.feedbackMiner.listProposals({ status: 'pending' })
      await ctx.feedbackMiner.approveProposal(open!.id, 'cleared the temp folder')
      await fail()
      expect(await ctx.feedbackMiner.getSessionPitfalls('new')).toContain('It came back after this fix: cleared the temp folder')
    } finally {
      await ctx.fiber.dispose()
    }
  })
})

describe('feedback_proposals tool', () => {
  it('lists recurring failures and closes one, which then leaves the pitfalls of later Sessions', async () => {
    const dbPath = await makeTempDbPath()
    const ctx = await createMinerHost(dbPath)
    try {
      for (const session of ['s1', 's2']) {
        await ctx.feedbackMiner.ingestToolError({
          sessionId: session, tool: 'bash', errorCode: 'ENOSPC', errorMessage: 'no space left on device',
        })
      }
      const call = async (args: Record<string, unknown>): Promise<string> => {
        const batch = await ctx.tools.execute({
          calls: [{
            type: 'tool-call', id: brandString<ToolCallId>(`c-${String(Math.random())}`), name: 'feedback_proposals',
            arguments: JSON.stringify(args),
          }],
          signal: new AbortController().signal,
        })
        return JSON.stringify(batch.results[0]?.result)
      }
      const listed = await call({ action: 'list' })
      expect(listed).toContain('seen 2 times')
      const [open] = await ctx.feedbackMiner.listProposals({ status: 'pending' })
      const audited: unknown[] = []
      ctx.provide('auditLog' as never, { recordTrustDecision: (payload: unknown) => { audited.push(payload); return Promise.resolve() } } as never)
      expect(await call({ action: 'resolve', id: open!.id })).toContain('say what fixed it')
      expect(await call({ action: 'resolve', id: open!.id, note: 'cleaned the temp folder; playbook disk-full' })).toContain('approved')
      expect(audited).toEqual([expect.objectContaining({ scope: 'feedback_proposal', subject: open!.id, decision: 'approved' })])
      expect(await call({ action: 'resolve' })).toContain('is required for action')
      const later = await ctx.systemPrompt.assemble({ session: await nextTestSession(ctx) })
      expect(later.sections.some(section => section.name === PITFALLS_SECTION)).toBe(false)
    } finally {
      await ctx.fiber.dispose()
    }
  })
})

describe('Live talk failures', () => {
  it('reads a failed turn as voice feedback keyed by the spoken request', () => {
    const signal = liveTalkFailureSignal({
      sessionId: 'voice-session', kind: 'failed', utterance: 'open YouTube and play a song', reason: 'user-correction',
      detail: 'opened Spotify instead', toolNames: ['desktop_open'],
    })
    expect(signal).toMatchObject({
      sessionId: 'voice-session',
      category: 'voice-user-correction',
      comment: 'Live talk request "open YouTube and play a song" went wrong: the person said it was wrong (opened Spotify instead)',
      context: 'Tools used: desktop_open',
      domain: 'voice',
    })
    expect(signal?.messageId).toMatch(/^live-talk:[0-9a-f]{16}$/u)
    expect(liveTalkFailureSignal({ sessionId: 'voice-session' })).toBeUndefined()
    expect(liveTalkFailureSignal('not an outcome')).toBeUndefined()
  })

  it('turns the same failing spoken request into one proposal with both reports as evidence', async () => {
    const ctx = await createMinerHost(await makeTempDbPath())
    try {
      const outcome = { sessionId: 'voice-session', kind: 'failed', utterance: 'play the next song', reason: 'repeated-request' }
      ctx.events.emit('live-talk/turn-failed', outcome)
      ctx.events.emit('live-talk/turn-failed', outcome)
      await ctx.feedbackMiner.flush()
      const proposals = await ctx.feedbackMiner.listProposals({ status: 'pending' })
      const voice = proposals.filter(card => card.domain === 'voice')
      expect(voice).toHaveLength(1)
      expect(voice[0]?.evidence).toHaveLength(2)
      expect(voice[0]?.summary).toContain('play the next song')
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
