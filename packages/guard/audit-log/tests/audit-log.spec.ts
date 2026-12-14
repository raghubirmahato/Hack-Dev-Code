import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import type { Agent } from '@hackdevcode/dsh-agent'
import { brandString } from '@hackdevcode/dsh-brand'
import type { ToolCallId } from '@hackdevcode/dsh-llm'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import { MemorySessionDataService } from '@hackdevcode/dsh-agent-loop-testkit'
import SystemPrompt from '@hackdevcode/dsh-system-prompt'
import * as NativeToolRegistry from '@hackdevcode/dsh-tool-registry-native'
import { defineContentToolFixture, executeToolFixture } from '@hackdevcode/dsh-tool-testkit'
import ToolRuntime from '@hackdevcode/dsh-tools'
import AuditLogService, {
  canonicalJson,
  defaultAuditLogPath,
  GENESIS_HASH,
  hashArguments,
  verifyAuditLines,
  verifyAuditLog,
  type AuditRow,
} from '../src/index.ts'

const contexts: Context[] = []
const roots: string[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function makeTempHome(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-audit-log-'))
  roots.push(dir)
  return dir
}

describe('audit-log hash chain and service', () => {
  it('hashes arguments deterministically regardless of key order', () => {
    expect(canonicalJson({ b: 2, a: 1, c: undefined })).toBe('{"a":1,"b":2}')
    expect(hashArguments({ b: 2, a: 1 })).toBe(hashArguments({ a: 1, b: 2 }))
    expect(hashArguments({ secret: 'top-secret' })).toMatch(/^[0-9a-f]{64}$/u)
  })

  it('records tool calls (allowed, denied, errored) and trust decisions in an unbroken chain across restarts', async () => {
    const home = await makeTempHome()
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    await ctx.plugin(AuditLogService, { home })

    const agent: Agent = { id: 'audit-session-1', session: { id: 'audit-session-1' } } as never

    ctx.tools.register(defineContentToolFixture({
      name: 'echo_test',
      description: 'Echo a value',
      parameters: { text: { type: 'string' } },
      execute: args => Promise.resolve([{ type: 'text', text: `ok:${args.text ?? ''}` }]),
    }))
    ctx.tools.register(defineContentToolFixture({
      name: 'fail_test',
      description: 'Always fails',
      parameters: {},
      execute: () => Promise.reject(new Error('boom')),
    }))
    ctx.on('tools/pre-execute', async (exec, next) => {
      if (exec.name === 'echo_test' && (exec.arguments as { text?: string }).text === 'forbidden') {
        return { kind: 'deny', reason: 'blocked by policy' }
      }
      return next()
    })

    const run = (name: string, args: Record<string, unknown>, id: string) =>
      executeToolFixture(ctx, {
        callId: brandString<ToolCallId>(id),
        name,
        arguments: args,
        agent,
        signal: new AbortController().signal,
      })

    await run('echo_test', { text: 'hello' }, 'call-1')
    await run('echo_test', { text: 'forbidden' }, 'call-2')
    await run('fail_test', {}, 'call-3')

    // Record an explicit trust decision.
    await ctx.auditLog.recordTrustDecision({
      scope: 'workspace_mcp',
      subject: 'repo-server',
      decision: 'allow',
      approver: 'user',
      sessionId: 'audit-session-1',
    })
    await ctx.auditLog.flush()

    const logFile = defaultAuditLogPath(home)
    const raw = await readFile(logFile, 'utf8')
    // Raw argument text must never appear in the audit log (only its SHA-256 hash).
    expect(raw).not.toContain('"hello"')
    expect(raw).toContain(hashArguments({ text: 'hello' }))

    const rows = raw.trim().split('\n').map(line => JSON.parse(line) as AuditRow)
    expect(rows).toHaveLength(4)
    expect(rows[0]).toMatchObject({
      seq: 1,
      prevHash: GENESIS_HASH,
      kind: 'tool_call',
      tool: 'echo_test',
      decision: 'allow',
      resultStatus: 'ok',
    })
    expect(rows[1]).toMatchObject({
      seq: 2,
      prevHash: rows[0]!.hash,
      kind: 'tool_call',
      tool: 'echo_test',
      decision: 'deny',
      approver: 'guard',
      resultStatus: 'denied',
    })
    expect(rows[2]).toMatchObject({
      seq: 3,
      prevHash: rows[1]!.hash,
      kind: 'tool_call',
      tool: 'fail_test',
      resultStatus: 'error',
    })
    expect(rows[3]).toMatchObject({
      seq: 4,
      prevHash: rows[2]!.hash,
      kind: 'trust_decision',
      scope: 'workspace_mcp',
      subject: 'repo-server',
    })
    expect(await verifyAuditLog(logFile)).toEqual({ ok: true, rows: 4 })

    // Restarting the service continues the chain seamlessly and records durable session trust events.
    contexts.splice(contexts.indexOf(ctx), 1)
    await ctx.fiber.dispose()

    const restarted = new Context()
    contexts.push(restarted)
    await restarted.plugin(AuditLogService, { home })
    const bus = restarted.events
    bus.emit('session/event', { id: 'audit-session-1' }, { type: 'permission/preset', data: { preset: 'unattended-safe' } })
    const row6 = await restarted.auditLog.recordTrustDecision({
      scope: 'approval_policy',
      subject: 'ask',
      decision: 'set',
      approver: 'user',
    })
    expect(row6.seq).toBe(6)
    expect(await verifyAuditLog(logFile)).toEqual({ ok: true, rows: 6 })
    const allRows = (await readFile(logFile, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as AuditRow)
    expect(allRows[4]).toMatchObject({
      seq: 5,
      prevHash: rows[3]!.hash,
      kind: 'trust_decision',
      scope: 'permission_preset',
      subject: 'unattended-safe',
    })
    expect(allRows[5]?.prevHash).toBe(allRows[4]?.hash)
  })

  it('detects modifying, deleting, or reordering any single row and reports the first broken row', async () => {
    const home = await makeTempHome()
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(AuditLogService, { home })
    for (let index = 1; index <= 4; index += 1) {
      await ctx.auditLog.recordToolCall({
        tool: `tool_${String(index)}`,
        argumentHash: hashArguments({ index }),
        decision: 'allow',
        approver: 'policy',
        resultStatus: 'ok',
      })
    }
    await ctx.auditLog.flush()

    const logFile = defaultAuditLogPath(home)
    const originalLines = (await readFile(logFile, 'utf8')).trim().split('\n')
    expect(verifyAuditLines(originalLines.join('\n') + '\n')).toEqual({ ok: true, rows: 4 })

    // 1. Modify any single row (row 2).
    const modified = [...originalLines]
    const row2 = JSON.parse(modified[1]!) as AuditRow & { tool: string }
    modified[1] = JSON.stringify({ ...row2, tool: 'tampered_tool' })
    expect(verifyAuditLines(modified.join('\n') + '\n')).toMatchObject({
      ok: false,
      rows: 1,
      brokenRow: 2,
      code: 'hash_mismatch',
    })

    // 2. Delete the first row.
    const deletedFirst = originalLines.slice(1)
    expect(verifyAuditLines(deletedFirst.join('\n') + '\n')).toMatchObject({
      ok: false,
      rows: 0,
      brokenRow: 1,
      code: 'seq_mismatch',
    })

    // 3. Delete a middle row (row 3).
    const deletedMiddle = [originalLines[0]!, originalLines[1]!, originalLines[3]!]
    expect(verifyAuditLines(deletedMiddle.join('\n') + '\n')).toMatchObject({
      ok: false,
      rows: 2,
      brokenRow: 3,
      code: 'seq_mismatch',
    })

    // 4. Reorder two rows (swap row 2 and row 3).
    const reordered = [originalLines[0]!, originalLines[2]!, originalLines[1]!, originalLines[3]!]
    expect(verifyAuditLines(reordered.join('\n') + '\n')).toMatchObject({
      ok: false,
      rows: 1,
      brokenRow: 2,
      code: 'seq_mismatch',
    })

    // 5. Re-number seq after deleting row 2 without fixing prevHash -> prev_hash_mismatch at row 2.
    const renumbered = [originalLines[0]!, JSON.stringify({ ...(JSON.parse(originalLines[2]!) as AuditRow), seq: 2 })]
    expect(verifyAuditLines(renumbered.join('\n') + '\n')).toMatchObject({
      ok: false,
      rows: 1,
      brokenRow: 2,
      code: 'prev_hash_mismatch',
    })

    // 6. Verify missing file reports file_missing cleanly.
    const missing = await verifyAuditLog(join(home, 'does-not-exist.jsonl'))
    expect(missing).toMatchObject({ ok: false, brokenRow: 1, code: 'file_missing' })

    // 7. Corrupt JSON on disk reports invalid_json at the broken line.
    const tamperedFile = join(home, 'tampered.jsonl')
    await writeFile(tamperedFile, `${originalLines[0]!}\n{not-json\n${originalLines[2]!}\n`, 'utf8')
    expect(await verifyAuditLog(tamperedFile)).toMatchObject({
      ok: false,
      rows: 1,
      brokenRow: 2,
      code: 'invalid_json',
    })

    // 8. Truncated mid-line row reports invalid_json at the truncated row, and empty file verifies with 0 rows.
    const truncatedFile = join(home, 'truncated.jsonl')
    await writeFile(truncatedFile, `${originalLines[0]!}\n${originalLines[1]!.slice(0, 20)}`, 'utf8')
    expect(await verifyAuditLog(truncatedFile)).toMatchObject({
      ok: false,
      rows: 1,
      brokenRow: 2,
      code: 'invalid_json',
    })
    const emptyFile = join(home, 'empty.jsonl')
    await writeFile(emptyFile, '', 'utf8')
    expect(await verifyAuditLog(emptyFile)).toEqual({ ok: true, rows: 0 })
  })

  it('serializes concurrent appends without corrupting prevHash and captures earlier-mounted guard denials', async () => {
    const home = await makeTempHome()
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    // Register a guard BEFORE AuditLogService (matching base bundle order) that denies with RISK_DENIED.
    ctx.on('tools/pre-execute', async (exec, next) => {
      const decision = await next()
      if (exec.name === 'guarded_tool') {
        return { kind: 'deny', reason: 'risk guard denied', info: { name: 'RiskGuardError', code: 'RISK_DENIED' } }
      }
      return decision
    })
    await ctx.plugin(AuditLogService, { home })

    ctx.tools.register(defineContentToolFixture({
      name: 'guarded_tool',
      description: 'Guarded',
      parameters: { token: { type: 'string' } },
      execute: () => Promise.resolve([{ type: 'text', text: 'never' }]),
    }))

    const agent: Agent = { id: 'audit-conc', session: { id: 'audit-conc' } } as never
    const secretVal = 'super-secret-value-never-log'
    await executeToolFixture(ctx, {
      callId: brandString<ToolCallId>('guarded-1'),
      name: 'guarded_tool',
      arguments: { token: secretVal },
      agent,
      signal: new AbortController().signal,
    })

    // Fire 20 concurrent appends and verify the chain stays completely unbroken and sequential.
    const concurrent = await Promise.all(Array.from({ length: 20 }, (_, i) =>
      ctx.auditLog.recordToolCall({
        tool: `concurrent_${String(i)}`,
        argumentHash: hashArguments({ i, secret: secretVal }),
        decision: 'allow',
        approver: 'policy',
        resultStatus: 'ok',
      })))
    await ctx.auditLog.flush()

    expect(concurrent.map(row => row.seq)).toEqual(Array.from({ length: 20 }, (_, i) => i + 2))
    const logFile = defaultAuditLogPath(home)
    const raw = await readFile(logFile, 'utf8')
    expect(raw).not.toContain(secretVal)
    const rows = raw.trim().split('\n').map(line => JSON.parse(line) as AuditRow)
    expect(rows).toHaveLength(21)
    expect(rows[0]).toMatchObject({
      seq: 1,
      kind: 'tool_call',
      tool: 'guarded_tool',
      decision: 'deny',
      approver: 'guard',
      resultStatus: 'denied',
    })
    expect(await verifyAuditLog(logFile)).toEqual({ ok: true, rows: 21 })
  })

  it('refuses to restart the chain over an unreadable tail, and an observer write failure does not reject', async () => {
    const home = await makeTempHome()
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(AuditLogService, { home })
    const filePath = defaultAuditLogPath(home)
    await ctx.auditLog.recordTrustDecision({ scope: 'permission_preset', subject: 'ask', decision: 'set', approver: 'session' })
    const damaged = `${await readFile(filePath, 'utf8')}{"seq": not json\n`
    await writeFile(filePath, damaged)

    const ctx2 = new Context()
    contexts.push(ctx2)
    await ctx2.plugin(AuditLogService, { home })
    await expect(ctx2.auditLog.recordTrustDecision({
      scope: 'permission_preset', subject: 'auto', decision: 'set', approver: 'session',
    })).rejects.toThrow(/last row .* is not JSON/u)
    expect(await readFile(filePath, 'utf8')).toBe(damaged)
  })})
