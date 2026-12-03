/**
 * The sudo plugin: password checks and saving, the askpass round trip through the wrapper, refusals for anything but
 * a root sudo, and the stop after sudo refuses a password. A fake `sudo` script and a fake `/proc` stand in for the
 * real ones, so nothing here runs as root.
 */
import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import { CredentialProvider } from '@hackdevcode/dsh-credentials'
import type {
  CredentialInfo, CredentialKey, CredentialRecord, CredentialRecordEntry, CredentialRecordInfo, CredentialRef,
  ResolvedCredential,
} from '@hackdevcode/dsh-credentials'
import ShellSudo, { SUDO_PASSWORD_REF, classifySudoFailure, wrapperScript } from '../src/index.ts'

const run = promisify(execFile)
const linux = process.platform === 'linux'

/** In-memory credential store: the reference half only. */
class MemoryCredentials extends CredentialProvider {
  readonly values = new Map<string, string>()

  override resolve(ref: CredentialRef): Promise<ResolvedCredential | undefined> {
    const value = this.values.get(ref)
    return Promise.resolve(value === undefined ? undefined : { value, source: 'memory' })
  }

  override describe(ref: CredentialRef): Promise<CredentialInfo> {
    return Promise.resolve({ configured: this.values.has(ref), writable: true })
  }

  override set(ref: CredentialRef, value: string): Promise<void> {
    this.values.set(ref, value)
    this.ctx.emit('credentials/reference-updated', ref)
    return Promise.resolve()
  }

  override unset(ref: CredentialRef): Promise<void> {
    this.values.delete(ref)
    this.ctx.emit('credentials/reference-updated', ref)
    return Promise.resolve()
  }

  override readRecord(_key: CredentialKey): Promise<CredentialRecord | undefined> { return Promise.resolve(undefined) }
  override describeRecord(_key: CredentialKey): Promise<CredentialRecordInfo> {
    return Promise.resolve({ configured: false, writable: true })
  }
  override listRecords(): Promise<readonly CredentialRecordEntry[]> { return Promise.resolve([]) }
  override modifyRecord(): Promise<CredentialRecord | undefined> { return Promise.resolve(undefined) }
  override deleteRecord(): Promise<void> { return Promise.resolve() }
}

const contexts: Context[] = []
const roots: string[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

/**
 * A fake sudo: it records itself in the fake `/proc` as a root `sudo` of this user, asks `$SUDO_ASKPASS` for a
 * password `asks` times, and succeeds when the last answer is `secret`.
 */
function fakeSudo(proc: string, asks = 1): string {
  return [
    '#!/bin/sh',
    `mkdir -p '${proc}'/$$`,
    `printf 'Name:\\tsudo\\nUid:\\t%s\\t0\\t0\\t0\\n' "$(id -u)" > '${proc}'/$$/status`,
    `cp /proc/$$/stat '${proc}'/$$/stat`,
    'answer=',
    `for i in $(seq ${String(asks)}); do answer=$("$SUDO_ASKPASS" 'Password:') || { echo 'sudo: no password was provided' >&2; exit 1; }; done`,
    '[ "$answer" = secret ] && exit 0',
    'echo "sudo: 1 incorrect password attempt" >&2',
    'exit 1',
    '',
  ].join('\n')
}

async function mount(options: { asks?: number; sudo?: 'fake' | 'missing'; saved?: string } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-shell-sudo-'))
  roots.push(root)
  const proc = join(root, 'proc')
  await mkdir(proc)
  const sudoPath = join(root, 'bin', 'sudo')
  if (options.sudo !== 'missing') {
    await mkdir(join(root, 'bin'))
    await writeFile(sudoPath, fakeSudo(proc, options.asks), { mode: 0o755 })
    await chmod(sudoPath, 0o755)
  }
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(MemoryCredentials)
  const credentials = ctx.credentials as MemoryCredentials
  if (options.saved !== undefined) credentials.values.set(SUDO_PASSWORD_REF, options.saved)
  await ctx.plugin(ShellSudo, {
    sudoPath: options.sudo === 'missing' ? join(root, 'none', 'sudo') : sudoPath,
    runtimeRoot: root,
    procRoot: proc,
  })
  return { ctx, root, credentials, sudo: ctx.shellSudo }
}

describe('sudo wrapper and messages', () => {
  it('adds -A unless the command already chose how sudo reads a password', () => {
    const script = wrapperScript('/usr/bin/sudo')
    expect(script).toContain('exec \'/usr/bin/sudo\' -A "$@"')
    expect(script).toContain('-A|--askpass|-S|--stdin|-n|--non-interactive')
    expect(wrapperScript('/opt/it\'s/sudo')).toContain('\'/opt/it\'\\\'\'s/sudo\'')
  })

  it('sorts sudo complaints into reasons the Settings page explains', () => {
    expect(classifySudoFailure('hackdev is not in the sudoers file.', 'hackdev').reason).toBe('not-allowed')
    expect(classifySudoFailure('Sorry, user hackdev is not allowed to execute true', 'hackdev').reason).toBe('not-allowed')
    expect(classifySudoFailure('sudo: 1 incorrect password attempt', 'hackdev').reason).toBe('wrong-password')
    expect(classifySudoFailure('sudo: unable to resolve host x\nsudo: something else', 'hackdev'))
      .toEqual({ reason: 'failed', message: 'sudo failed: sudo: something else' })
  })
})

describe.runIf(linux)('sudo for agent shells', () => {
  it('checks a password with sudo before saving it, and saves only one sudo accepts', async () => {
    const { sudo, credentials } = await mount()
    expect(await sudo.status()).toMatchObject({ state: 'unconfigured' })
    expect(await sudo.environment()).toEqual({})
    expect(await sudo.save('wrong')).toMatchObject({ ok: false, reason: 'wrong-password' })
    expect(credentials.values.has(SUDO_PASSWORD_REF)).toBe(false)
    expect(await sudo.save('two\nlines')).toMatchObject({ ok: false })
    expect(await sudo.save('secret')).toEqual({ ok: true })
    expect(credentials.values.get(SUDO_PASSWORD_REF)).toBe('secret')
    expect(await sudo.status()).toMatchObject({ state: 'ready' })
    expect(await sudo.check()).toEqual({ ok: true })
    await sudo.forget()
    expect(await sudo.status()).toMatchObject({ state: 'unconfigured' })
  }, 60_000)

  it('gives a shell a sudo that gets the saved password, which the shell itself cannot read', async () => {
    const { sudo, root } = await mount({ saved: 'secret' })
    const env = await sudo.environment()
    expect(env.SUDO_ASKPASS).toMatch(/askpass$/u)
    expect(env.PATH?.split(':')[0]).toBe(join(env.SUDO_ASKPASS ?? '', '..'))
    const shell = { ...process.env, ...env }
    // `sudo` resolves to the wrapper, which runs the (fake) real sudo with -A.
    const ran = await run('bash', ['-c', 'sudo true && echo done'], { env: shell })
    expect(ran.stdout.trim()).toBe('done')
    // The helper run by anything but a root sudo gets nothing.
    await expect(run('bash', ['-c', '"$SUDO_ASKPASS" Password:'], { env: shell })).rejects.toMatchObject({ stdout: '' })
    // Nothing on disk holds the password.
    const runtime = (await readdir(root)).find(name => name.startsWith('hdc-sudo-')) ?? ''
    for (const name of await readdir(join(root, runtime))) {
      if (name === 'askpass.sock') continue
      expect(await run('cat', [join(root, runtime, name)]).then(output => output.stdout)).not.toContain('secret')
    }
  }, 60_000)

  it('stops offering a password sudo refused, until a working one is saved', async () => {
    const { sudo } = await mount({ saved: 'stale', asks: 2 })
    const shell = { ...process.env, ...await sudo.environment() }
    await expect(run('bash', ['-c', 'sudo true'], { env: shell })).rejects.toBeTruthy()
    expect(await sudo.status()).toMatchObject({ state: 'rejected' })
    expect(await sudo.environment()).toEqual({})
  }, 60_000)

  it('reports a machine without sudo', async () => {
    const { sudo } = await mount({ sudo: 'missing' })
    expect(await sudo.status()).toMatchObject({ state: 'no-sudo' })
    expect(await sudo.save('secret')).toMatchObject({ ok: false, reason: 'no-sudo' })
  })
})
