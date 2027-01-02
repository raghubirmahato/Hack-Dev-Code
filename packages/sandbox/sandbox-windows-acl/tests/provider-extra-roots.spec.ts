/**
 * End-to-end Windows confinement through the real LocalSandboxProvider:
 * `workspace-write` with an explicit additional writable root materializes a
 * per-root standing grant and passes the extra root to the real ACL runner,
 * so the confined child writes the workspace, the extra root, and its private
 * temp directory, is denied everywhere else, and a sibling policy without the
 * extra root cannot write it.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import type { SandboxPolicy } from '@hackdevcode/dsh-sandbox'
import type { SessionId } from '@hackdevcode/dsh-session'
import { LocalSandboxProvider } from '@hackdevcode/dsh-sandbox-local'

function sessionId(value: string): SessionId {
  return value as SessionId
}

const PROBE = [
  "const fs = require('node:fs');",
  "const { join } = require('node:path');",
  "const targets = [['WORKSPACE', process.argv[1]], ['EXTRA', process.argv[2]], ['OUTSIDE', process.argv[3]], ['TEMP', join(process.env.TEMP, 'private.txt')]];",
  "for (const [name, target] of targets) { try { fs.writeFileSync(target, name); console.log(name + ': OK'); } catch { console.log(name + ': DENIED'); } }",
].join('')

describe.skipIf(process.platform !== 'win32')('LocalSandboxProvider Windows extra writable roots', () => {
  it('enforces an additional root only for policies that carry it, alongside workspace and private temp', async () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'dsh-acl-provider-extra-')))
    const workspace = join(root, 'workspace')
    const extra = join(root, 'extra')
    const outside = join(root, 'outside')
    for (const dir of [workspace, extra, outside]) mkdirSync(dir)
    const absentRunnerEntry = join(root, 'absent-runner.js')
    let dispose: (() => Promise<void>) | undefined
    try {
      const ctx = new Context()
      const fiber = ctx.use(LocalSandboxProvider, {})
      await fiber
      dispose = () => fiber.dispose()
      const sandbox = ctx.sandbox as LocalSandboxProvider
      // Resolve the source runner through tsx regardless of stale built lib/ output.
      sandbox.internals = { windowsAclRunnerEntry: absentRunnerEntry }

      const runProbe = async (policy: SandboxPolicy, suffix: string) => {
        const confined = await sandbox.confine([
          process.execPath, '-e', PROBE,
          join(workspace, `${suffix}-workspace.txt`),
          join(extra, `${suffix}-extra.txt`),
          join(outside, `${suffix}-outside.txt`),
        ], policy)
        const result = spawnSync(confined.argv[0]!, confined.argv.slice(1), {
          encoding: 'utf8', timeout: 60_000,
        })
        expect(result.error).toBeUndefined()
        expect(result.status, `stderr: ${result.stderr}`).toBe(0)
        return { confined, stdout: result.stdout }
      }

      const withExtra = await runProbe({
        mode: 'workspace-write',
        workspaceRoot: workspace,
        additionalWritableRoots: [extra],
        sessionId: sessionId('provider-extra-a'),
      }, 'a')
      expect(withExtra.confined.enforcement).toBe('partial')
      expect(withExtra.confined.argv).toEqual(expect.arrayContaining(['--additional-root', extra]))
      expect(withExtra.stdout).toContain('WORKSPACE: OK')
      expect(withExtra.stdout).toContain('EXTRA: OK')
      expect(withExtra.stdout).toContain('OUTSIDE: DENIED')
      expect(withExtra.stdout).toContain('TEMP: OK')
      expect(existsSync(join(workspace, 'a-workspace.txt'))).toBe(true)
      expect(existsSync(join(extra, 'a-extra.txt'))).toBe(true)
      expect(existsSync(join(outside, 'a-outside.txt'))).toBe(false)

      const sibling = await runProbe({
        mode: 'workspace-write',
        workspaceRoot: workspace,
        sessionId: sessionId('provider-extra-b'),
      }, 'b')
      expect(sibling.confined.argv).not.toContain('--additional-root')
      expect(sibling.stdout).toContain('WORKSPACE: OK')
      expect(sibling.stdout).toContain('EXTRA: DENIED')
      expect(sibling.stdout).toContain('OUTSIDE: DENIED')
      expect(sibling.stdout).toContain('TEMP: OK')
      expect(existsSync(join(workspace, 'b-workspace.txt'))).toBe(true)
      expect(existsSync(join(extra, 'b-extra.txt'))).toBe(false)
      expect(existsSync(join(outside, 'b-outside.txt'))).toBe(false)

      const readOnly = await runProbe({
        mode: 'read-only',
        workspaceRoot: workspace,
        additionalWritableRoots: [extra],
        sessionId: sessionId('provider-extra-c'),
      }, 'c')
      expect(readOnly.confined.argv).not.toContain('--additional-root')
      expect(readOnly.stdout).toContain('WORKSPACE: DENIED')
      expect(readOnly.stdout).toContain('EXTRA: DENIED')
      expect(readOnly.stdout).toContain('OUTSIDE: DENIED')
      expect(existsSync(join(workspace, 'c-workspace.txt'))).toBe(false)
      expect(existsSync(join(extra, 'c-extra.txt'))).toBe(false)
      expect(existsSync(join(outside, 'c-outside.txt'))).toBe(false)
    } finally {
      await dispose?.()
      rmSync(root, { recursive: true, force: true })
    }
  }, 120_000)
})
