import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import AuditLogService, { hashArguments } from '@hackdevcode/dsh-audit-log'
import { parseDshArgs } from '../src/args.ts'
import { runAudit } from '../src/audit.ts'

const cliBin = fileURLToPath(new URL('../lib/bin.js', import.meta.url))
const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
  vi.restoreAllMocks()
})

describe('hackdev audit verify', () => {
  it('parses `hackdev audit verify` with and without --file', () => {
    expect(parseDshArgs(['audit', 'verify'], '0.2.3')).toEqual({ mode: 'audit', action: 'verify' })
    expect(parseDshArgs(['audit', 'verify', '--file', '/tmp/custom.jsonl'], '0.2.3')).toEqual({
      mode: 'audit',
      action: 'verify',
      file: '/tmp/custom.jsonl',
    })
  })

  it('exits 0 on an intact log and 1 naming the first broken row on tampering', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hackdev-cli-audit-'))
    roots.push(dir)
    const filePath = join(dir, 'audit.jsonl')
    const ctx = new Context()
    await ctx.plugin(AuditLogService, { filePath })
    await ctx.auditLog.recordToolCall({
      tool: 'read_file',
      argumentHash: hashArguments({ path: 'README.md' }),
      decision: 'allow',
      approver: 'policy',
      resultStatus: 'ok',
    })
    await ctx.auditLog.recordTrustDecision({
      scope: 'permission_preset',
      subject: 'unattended-safe',
      decision: 'set',
      approver: 'daemon',
    })
    await ctx.fiber.dispose()

    const stdout: string[] = []
    const stderr: string[] = []
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => { stdout.push(chunk); return true }) as never)
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => { stderr.push(chunk); return true }) as never)

    expect(await runAudit({ mode: 'audit', action: 'verify', file: filePath })).toBe(0)
    expect(stdout.join('')).toContain('Audit log OK: 2 row(s) verified')

    // Tamper with row 2 and re-verify.
    const lines = (await readFile(filePath, 'utf8')).trim().split('\n')
    await writeFile(filePath, `${lines[0]!}\n${lines[1]!.replace('unattended-safe', 'danger-full-access')}\n`, 'utf8')

    expect(await runAudit({ mode: 'audit', action: 'verify', file: filePath })).toBe(1)
    expect(stderr.join('')).toContain('BROKEN at row 2 (hash_mismatch)')
  })

  it.skipIf(!existsSync(cliBin))('runs the built CLI against valid, modified, deleted, reordered, junk, missing, and empty logs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hackdev-cli-audit-bin-'))
    roots.push(dir)
    const validPath = join(dir, 'valid.jsonl')
    const ctx = new Context()
    await ctx.plugin(AuditLogService, { filePath: validPath })
    await ctx.auditLog.recordToolCall({
      tool: 'read_file', argumentHash: hashArguments({ path: 'a.ts' }), decision: 'allow', approver: 'policy', resultStatus: 'ok',
    })
    await ctx.auditLog.recordTrustDecision({
      scope: 'permission_preset', subject: 'unattended-safe', decision: 'set', approver: 'daemon',
    })
    await ctx.auditLog.recordToolCall({
      tool: 'bash', argumentHash: hashArguments({ command: 'git push --force' }), decision: 'deny', approver: 'guard', resultStatus: 'denied',
    })
    await ctx.fiber.dispose()

    const raw = await readFile(validPath, 'utf8')
    const lines = raw.trimEnd().split('\n')

    const runBin = (target: string): { code: number; stdout: string; stderr: string } => {
      try {
        const stdout = execFileSync(process.execPath, [cliBin, 'audit', 'verify', '--file', target], {
          encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
        })
        return { code: 0, stdout, stderr: '' }
      } catch (error) {
        const failure = error as { status?: number; stdout?: string; stderr?: string }
        return { code: failure.status ?? -1, stdout: failure.stdout ?? '', stderr: failure.stderr ?? '' }
      }
    }

    const ok = runBin(validPath)
    expect(ok.code).toBe(0)
    expect(ok.stdout).toContain('Audit log OK: 3 row(s) verified')

    const modPath = join(dir, 'modified.jsonl')
    await writeFile(modPath, [lines[0]!, lines[1]!.replace('unattended-safe', 'danger-full-access'), lines[2]!].join('\n') + '\n')
    const mod = runBin(modPath)
    expect(mod.code).toBe(1)
    expect(mod.stderr).toContain('BROKEN at row 2 (hash_mismatch)')

    const delPath = join(dir, 'deleted.jsonl')
    await writeFile(delPath, [lines[0]!, lines[2]!].join('\n') + '\n')
    const del = runBin(delPath)
    expect(del.code).toBe(1)
    expect(del.stderr).toContain('BROKEN at row 2 (seq_mismatch)')

    const reordPath = join(dir, 'reordered.jsonl')
    await writeFile(reordPath, [lines[0]!, lines[2]!, lines[1]!].join('\n') + '\n')
    const reord = runBin(reordPath)
    expect(reord.code).toBe(1)
    expect(reord.stderr).toContain('BROKEN at row 2 (seq_mismatch)')

    const junkPath = join(dir, 'junk.jsonl')
    await writeFile(junkPath, `${raw}NOT_JSON_JUNK\n`)
    const junk = runBin(junkPath)
    expect(junk.code).toBe(1)
    expect(junk.stderr).toContain('BROKEN at row 4 (invalid_json)')

    const missing = runBin(join(dir, 'missing.jsonl'))
    expect(missing.code).toBe(1)
    expect(missing.stderr).toContain('BROKEN at row 1 (file_missing)')

    const emptyPath = join(dir, 'empty.jsonl')
    await writeFile(emptyPath, '')
    const empty = runBin(emptyPath)
    expect(empty.code).toBe(0)
    expect(empty.stdout).toContain('Audit log OK: 0 row(s) verified')
  })
})
