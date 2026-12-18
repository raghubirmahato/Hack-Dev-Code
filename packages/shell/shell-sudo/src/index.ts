/**
 * Linux sudo for agent shells. The person saves their sudo password in Settings; it is checked with sudo itself, kept
 * in the credential store, and handed only to `sudo`, through an askpass helper that asks this Host for it. It never
 * enters a prompt, a command line, an environment variable or a file, so the model never sees it.
 *
 * Every model shell call gets a private directory first on its `PATH` holding a `sudo` that runs the real one with
 * `-A`, and `SUDO_ASKPASS` naming the helper. The helper connects to a socket in that directory, which answers only
 * when the asking process's parent is a root `sudo` started by this user. A password sudo refuses is not offered
 * again until the person saves one that works, so a changed password cannot lock the account with repeated failures.
 * @module @hackdevcode/dsh-shell-sudo
 */

import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { access, constants, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir, userInfo } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import { Service, type Context } from '@hackdevcode/cordis'
import s from '@hackdevcode/schemastery'
import { credentialRef, type CredentialRef } from '@hackdevcode/dsh-credentials'
import { Remote, TypertRemoteService } from '@hackdevcode/dsh-typert-protocol'
import type {} from '@hackdevcode/dsh-system-prompt'
import type { SudoCheckFailure, SudoCheckResult, SudoState, SudoStatus } from './types.ts'

export type * from './types.ts'

declare module '@hackdevcode/cordis' {
  interface Context {
    /** Linux sudo for agent shells. */
    shellSudo: ShellSudo
  }
}

/** Credential reference the password is stored under unless configured otherwise. */
export const SUDO_PASSWORD_REF = 'HACKDEV_SUDO_PASSWORD'

/** Longest password accepted. */
const MAX_PASSWORD_LENGTH = 1024

/** Longest request line the askpass socket reads. */
const MAX_REQUEST_BYTES = 4096

/** sudo invocations remembered as already answered, to tell a retry (a refused password) from a new invocation. */
const MAX_ANSWERED = 512

/** Longest a password check may take: sudo waits a few seconds after a wrong password. */
const CHECK_TIMEOUT_MS = 30_000

/** Plugin configuration. */
export interface ShellSudoConfig {
  /** Credential reference holding the password. */
  passwordEnv?: string
  /** Test seam: the sudo program; defaults to the first `sudo` on `PATH`. */
  sudoPath?: string
  /** Test seam: the folder the private runtime directory is made in; defaults to the system temporary folder. */
  runtimeRoot?: string
  /** Test seam: the `/proc` folder parent processes are read from. */
  procRoot?: string
}

/** The private directory with the `sudo` wrapper, the askpass helper and the socket. */
interface Runtime {
  readonly dir: string
  readonly askpass: string
  readonly server: Server
}

/** A request the askpass helper sends. */
interface AskpassRequest {
  readonly ppid: number
  readonly check?: string
}

/**
 * Quote a value for a POSIX shell script.
 * @param value - the text to quote.
 * @returns the value inside single quotes.
 */
function shellQuote(value: string): string {
  return `'${value.replaceAll('\'', '\'\\\'\'')}'`
}

/**
 * The `sudo` wrapper agent shells find first on `PATH`.
 * @param sudo - absolute path of the real sudo.
 * @returns the script text.
 */
export function wrapperScript(sudo: string): string {
  const real = shellQuote(sudo)
  return [
    '#!/bin/sh',
    '# Hack Dev Code: sudo for agent shells. The password saved in Settings reaches sudo through the askpass helper',
    '# beside this file; options that choose another way of reading a password pass through unchanged.',
    'for arg do',
    '  case $arg in',
    `    -A|--askpass|-S|--stdin|-n|--non-interactive|-V|--version|-h|--help|-K|--remove-timestamp) exec ${real} "$@" ;;`,
    '    --) break ;;',
    '    -*) ;;',
    '    *) break ;;',
    '  esac',
    'done',
    `exec ${real} -A "$@"`,
    '',
  ].join('\n')
}

/**
 * The askpass helper sudo runs: a shell script that starts the Node client with this Host's runtime.
 * @param node - the executable running this Host.
 * @param client - the client script.
 * @returns the script text.
 */
function askpassScript(node: string, client: string): string {
  return [
    '#!/bin/sh',
    '# Hack Dev Code: hands sudo the password saved in Settings, asked from the running Hack Dev Code.',
    'unset NODE_OPTIONS',
    'export ELECTRON_RUN_AS_NODE=1',
    `exec ${shellQuote(node)} ${shellQuote(client)}`,
    '',
  ].join('\n')
}

/**
 * The Node client of the askpass helper. Its parent is the sudo that asks, which the Host checks.
 * @param socket - the Host's socket path.
 * @returns the CommonJS source.
 */
function askpassClient(socket: string): string {
  return [
    '\'use strict\'',
    '// Hack Dev Code: asks the running Hack Dev Code for the sudo password saved in Settings.',
    'const { connect } = require(\'node:net\')',
    `const socket = connect(${JSON.stringify(socket)})`,
    'let reply = \'\'',
    'socket.setEncoding(\'utf8\')',
    'socket.on(\'connect\', () => {',
    '  const check = process.env.HDC_SUDO_CHECK',
    '  socket.write(JSON.stringify({ ppid: process.ppid, ...(check ? { check } : {}) }) + \'\\n\')',
    '})',
    'socket.on(\'data\', (chunk) => { reply += chunk; if (reply.length > 8192) socket.destroy() })',
    'socket.on(\'error\', () => { process.exitCode = 1 })',
    'socket.on(\'close\', () => {',
    '  if (!reply.startsWith(\'ok\\n\')) { process.exitCode = 1; return }',
    '  process.stdout.write(reply.slice(3) + \'\\n\')',
    '})',
    '',
  ].join('\n')
}

/**
 * Sort sudo's complaint into a reason the Settings page explains.
 * @param stderr - what sudo printed.
 * @param user - the login name sudo authenticated.
 * @returns the failure.
 */
export function classifySudoFailure(stderr: string, user: string): { reason: SudoCheckFailure; message: string } {
  if (/not in the sudoers|is not allowed to (?:run|execute)|may not run sudo|not allowed to use sudo/iu.test(stderr)) {
    return { reason: 'not-allowed', message: `${user} is not allowed to use sudo on this machine.` }
  }
  if (/incorrect password|sorry, try again|no password was provided|authentication fail/iu.test(stderr)) {
    return { reason: 'wrong-password', message: 'sudo did not accept this password.' }
  }
  const last = stderr.trim().split('\n').filter(line => line.trim().length > 0).at(-1)
  return { reason: 'failed', message: last === undefined ? 'sudo failed without saying why.' : `sudo failed: ${last.trim()}` }
}

/**
 * Run a program to completion, collecting what it prints on stderr.
 * @param command - absolute program path.
 * @param args - its arguments.
 * @param env - its whole environment.
 * @returns the exit code (null when it was killed) and stderr.
 */
function runProgram(command: string, args: readonly string[], env: NodeJS.ProcessEnv): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { env, stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { if (stderr.length < 16_384) stderr += chunk })
    const timer = setTimeout(() => { child.kill('SIGKILL') }, CHECK_TIMEOUT_MS)
    child.on('error', (error) => { clearTimeout(timer); resolve({ code: null, stderr: `${stderr}${error.message}` }) })
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stderr }) })
  })
}

/** Linux sudo for agent shells; see the module comment. */
export class ShellSudo extends TypertRemoteService {
  static inject = ['credentials']

  /** Loader validation. */
  static Config: s<ShellSudoConfig> = s.object({
    passwordEnv: s.string().role('credential-ref').default(SUDO_PASSWORD_REF),
    sudoPath: s.string(),
    runtimeRoot: s.string(),
    procRoot: s.string(),
  })

  private readonly ref: CredentialRef
  private readonly user: string
  private state: SudoState = 'unconfigured'
  private refreshed: Promise<void> = Promise.resolve()
  private runtime: Promise<Runtime> | undefined
  private closed = false
  /** Passwords being checked, by the one-time id the check's own sudo passes to the helper. */
  private readonly checks = new Map<string, { password: string; answered: boolean }>()
  /** sudo invocations (pid and start time) that were given the saved password. */
  private readonly answered = new Set<string>()

  /**
   * @param ctx - Host context with a credential store.
   * @param config - credential reference and test seams.
   */
  constructor(ctx: Context, private readonly config: ShellSudoConfig = {}) {
    super(ctx, 'shellSudo')
    this.ref = credentialRef(config.passwordEnv ?? SUDO_PASSWORD_REF)
    this.user = userInfo().username
  }

  protected [Service.init](): void {
    this.refreshed = this.refresh()
    this.ctx.on('credentials/reference-updated', (ref) => {
      if (ref === this.ref) this.refreshed = this.refresh()
    })
    this.ctx.inject(['systemPrompt'], (scope) => {
      scope.systemPrompt.section({
        name: 'policy:shell-sudo',
        order: scope.systemPrompt.getSectionOrder('TOOL_BASH') + 5,
        interpolate: false,
        text: () => this.promptText(),
      })
    })
    this.ctx.effect(() => () => this.shutdown(), 'shellSudo.runtime')
  }

  /**
   * Variables a model shell call needs so `sudo` gets the saved password: the wrapper's folder first on `PATH`, and
   * `SUDO_ASKPASS`. Empty while no working password is saved.
   * @returns the variables to merge into the shell's environment.
   */
  async environment(): Promise<Readonly<Record<string, string>>> {
    await this.refreshed
    if (this.state !== 'ready') return {}
    let runtime: Runtime
    try {
      runtime = await this.ensureRuntime()
    } catch (error) {
      this.ctx.logger.warn('shell-sudo: the askpass helper could not start, so sudo will ask for a password: %s', error)
      return {}
    }
    const path = process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin'
    return { PATH: `${runtime.dir}${delimiter}${path}`, SUDO_ASKPASS: runtime.askpass }
  }

  /**
   * Where sudo stands, for the Settings row.
   * @returns the state and the login name sudo authenticates.
   */
  @Remote
  async status(): Promise<SudoStatus> {
    await this.refreshed
    return { state: this.state, user: this.user }
  }

  /**
   * Check a password with sudo and save it when sudo accepts it.
   * @param password - the password the person typed.
   * @returns whether sudo accepted it, and why not.
   */
  @Remote
  async save(password: string): Promise<SudoCheckResult> {
    if (password.length === 0 || password.length > MAX_PASSWORD_LENGTH || /[\r\n\0]/u.test(password)) {
      return { ok: false, reason: 'failed', message: 'Enter the password on one line.' }
    }
    const result = await this.verify(password)
    if (!result.ok) return result
    await this.ctx.credentials.set(this.ref, password)
    this.answered.clear()
    this.state = 'ready'
    return result
  }

  /** Forget the saved password. */
  @Remote
  async forget(): Promise<void> {
    await this.ctx.credentials.unset(this.ref)
    this.answered.clear()
    this.refreshed = this.refresh()
    await this.refreshed
  }

  /**
   * Check the saved password with sudo again, for example after changing it on the machine.
   * @returns whether sudo accepted it.
   */
  @Remote
  async check(): Promise<SudoCheckResult> {
    const stored = await this.ctx.credentials.resolve(this.ref)
    if (stored === undefined) return { ok: false, reason: 'failed', message: 'No sudo password is saved.' }
    const result = await this.verify(stored.value)
    if (result.ok) {
      this.answered.clear()
      this.state = 'ready'
    } else if (result.reason === 'wrong-password') {
      this.state = 'rejected'
    }
    return result
  }

  /** Read the saved password's presence and whether sudo exists. */
  private async refresh(): Promise<void> {
    const sudo = await this.sudoProgram()
    if (sudo === undefined) {
      this.state = 'no-sudo'
      return
    }
    const stored = await this.ctx.credentials.resolve(this.ref)
    if (stored === undefined) this.state = 'unconfigured'
    // A refused password stays refused until `save` or `check` shows sudo accepts what is stored.
    else if (this.state !== 'rejected') this.state = 'ready'
  }

  /** The system prompt section for the current state. */
  private promptText(): string {
    const settings = 'Settings → General → Linux sudo password'
    switch (this.state) {
      case 'ready':
        return [
          '# sudo',
          '',
          'The person saved their sudo password in Hack Dev Code, so `sudo` in the shell gets it without a prompt. Run a command that needs root with plain `sudo` (not `/usr/bin/sudo`, `sudo -S` or a piped password). You never see the password: do not ask for it, print it or store it. Use sudo only for steps that need root, and say which commands you ran with it. A sandboxed command cannot use sudo; run it with full access.',
        ].join('\n')
      case 'unconfigured':
        return [
          '# sudo',
          '',
          `No sudo password is saved, so a command that needs one fails (\`a terminal is required\` or \`a password is required\`). Then give the person the exact command to run themselves, or tell them they can save their sudo password in ${settings}. Never ask them to type a password into the chat.`,
        ].join('\n')
      case 'rejected':
        return [
          '# sudo',
          '',
          `sudo refused the saved sudo password, so \`sudo\` commands fail until the person saves the right one in ${settings}. Tell them, and give the exact command if they would rather run it themselves. Never ask them to type a password into the chat.`,
        ].join('\n')
      case 'no-sudo':
        return ''
    }
  }

  /**
   * The real sudo: the configured one, or the first executable `sudo` on `PATH` outside the wrapper's folder.
   * @returns its absolute path, or undefined when there is none.
   */
  private async sudoProgram(): Promise<string | undefined> {
    const own = this.runtime === undefined ? undefined : await this.runtime.then(runtime => runtime.dir, () => undefined)
    const candidates = this.config.sudoPath !== undefined
      ? [this.config.sudoPath]
      : (process.env.PATH ?? '/usr/bin:/bin').split(delimiter)
        .filter(dir => isAbsolute(dir) && dir !== own)
        .map(dir => join(dir, 'sudo'))
    for (const candidate of candidates) {
      try {
        await access(candidate, constants.X_OK)
        return candidate
      } catch (error) {
        // ENOENT or EACCES: no usable sudo here; try the next candidate.
        void error
      }
    }
    return undefined
  }

  /**
   * Ask sudo whether a password works, forgetting any cached sudo ticket first so the password is really checked.
   * @param password - the password to check.
   * @returns the outcome.
   */
  private async verify(password: string): Promise<SudoCheckResult> {
    const sudo = await this.sudoProgram()
    if (sudo === undefined) return { ok: false, reason: 'no-sudo', message: 'sudo is not installed on this machine.' }
    let runtime: Runtime
    try {
      runtime = await this.ensureRuntime()
    } catch (error) {
      return { ok: false, reason: 'unavailable', message: `The askpass helper could not start: ${String(error)}` }
    }
    const id = randomBytes(16).toString('hex')
    this.checks.set(id, { password, answered: false })
    try {
      const result = await runProgram(sudo, ['-k', '-A', '--', 'true'], {
        ...process.env, SUDO_ASKPASS: runtime.askpass, HDC_SUDO_CHECK: id, LC_ALL: 'C', LANG: 'C',
      })
      if (result.code === 0) return { ok: true }
      return { ok: false, ...classifySudoFailure(result.stderr, this.user) }
    } finally {
      this.checks.delete(id)
    }
  }

  /**
   * The asking process's parent, when it is a root `sudo` this user started.
   * @param pid - the parent process id the helper reported.
   * @returns a key naming that sudo invocation (pid and start time), or undefined.
   */
  private async sudoParent(pid: number): Promise<string | undefined> {
    if (!Number.isInteger(pid) || pid <= 1) return undefined
    const proc = join(this.config.procRoot ?? '/proc', String(pid))
    try {
      const status = await readFile(join(proc, 'status'), 'utf8')
      const name = /^Name:\s*(\S+)/mu.exec(status)?.[1]
      const uids = /^Uid:\s*(\d+)\s+(\d+)/mu.exec(status)
      const ownUid = typeof process.getuid === 'function' ? String(process.getuid()) : undefined
      if (name !== 'sudo' || uids?.[2] !== '0' || uids[1] !== ownUid) return undefined
      // The start time (field 22) tells a new sudo apart from an earlier one that had the same pid.
      const stat = await readFile(join(proc, 'stat'), 'utf8')
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
      return `${String(pid)}:${fields[19] ?? ''}`
    } catch (error) {
      // The process ended, or /proc refused the read: treat it as not a sudo of ours.
      void error
      return undefined
    }
  }

  /**
   * Answer one helper request.
   * @param request - what the helper sent.
   * @returns the password to hand sudo, or undefined to refuse.
   */
  private async answer(request: AskpassRequest): Promise<string | undefined> {
    const invocation = await this.sudoParent(request.ppid)
    if (invocation === undefined) return undefined
    if (request.check !== undefined) {
      const check = this.checks.get(request.check)
      // A check offers its password once, so a wrong one costs one failed attempt.
      if (check === undefined || check.answered) return undefined
      check.answered = true
      return check.password
    }
    await this.refreshed
    if (this.state !== 'ready') return undefined
    if (this.answered.has(invocation)) {
      // The same sudo asking again means it refused the password: stop offering it before the account is locked.
      this.answered.delete(invocation)
      this.state = 'rejected'
      this.ctx.logger.warn('shell-sudo: sudo refused the saved password; agents get no password until a working one is saved')
      return undefined
    }
    const stored = await this.ctx.credentials.resolve(this.ref)
    if (stored === undefined) {
      this.state = 'unconfigured'
      return undefined
    }
    this.answered.add(invocation)
    if (this.answered.size > MAX_ANSWERED) this.answered.delete(this.answered.values().next().value as string)
    return stored.value
  }

  /**
   * Serve one helper connection: read one request line, answer `ok` and the password, or `no`.
   * @param socket - the connection.
   */
  private serve(socket: Socket): void {
    let buffer = ''
    let handled = false
    socket.setEncoding('utf8')
    socket.on('error', (error) => { this.ctx.logger.debug('shell-sudo: askpass connection failed: %s', error) })
    socket.on('data', (chunk: string) => {
      if (handled) return
      buffer += chunk
      if (buffer.length > MAX_REQUEST_BYTES) {
        handled = true
        socket.destroy()
        return
      }
      const end = buffer.indexOf('\n')
      if (end < 0) return
      handled = true
      let request: AskpassRequest | undefined
      try {
        const parsed = JSON.parse(buffer.slice(0, end)) as { ppid?: unknown; check?: unknown }
        if (typeof parsed.ppid === 'number') {
          request = { ppid: parsed.ppid, ...typeof parsed.check === 'string' ? { check: parsed.check } : {} }
        }
      } catch (error) {
        // Not a request from our helper: refuse it below.
        void error
      }
      const reply = request === undefined ? Promise.resolve(undefined) : this.answer(request)
      void reply.then(
        (password) => { socket.end(password === undefined ? 'no\n' : `ok\n${password}`) },
        (error: unknown) => {
          this.ctx.logger.warn('shell-sudo: could not answer sudo: %s', error)
          socket.end('no\n')
        },
      )
    })
  }

  /**
   * Make the private directory, its scripts and the socket, once.
   * @returns the runtime.
   */
  private ensureRuntime(): Promise<Runtime> {
    this.runtime ??= (async (): Promise<Runtime> => {
      if (this.closed) {
        throw /* plain-error: Private ensureRuntime() failure is caught internally by environment() and verify(). */ new Error(
          'shell-sudo is stopping',
        )
      }
      const sudo = await this.sudoProgram()
      if (sudo === undefined) {
        throw /* plain-error: Private ensureRuntime() failure is caught internally by environment() and verify(). */ new Error(
          'sudo is not installed',
        )
      }
      // mkdtemp makes the folder readable only by this user, so no other user can reach the socket.
      const dir = await mkdtemp(join(this.config.runtimeRoot ?? tmpdir(), 'hdc-sudo-'))
      const socketPath = join(dir, 'askpass.sock')
      const client = join(dir, 'askpass.cjs')
      const askpass = join(dir, 'askpass')
      await writeFile(client, askpassClient(socketPath), { mode: 0o600 })
      await writeFile(askpass, askpassScript(process.execPath, client), { mode: 0o700 })
      await writeFile(join(dir, 'sudo'), wrapperScript(sudo), { mode: 0o700 })
      const server = createServer((socket) => { this.serve(socket) })
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(socketPath, () => { server.off('error', reject); resolve() })
      })
      return { dir, askpass, server }
    })()
    this.runtime.catch(() => { this.runtime = undefined })
    return this.runtime
  }

  /** Close the socket and delete the private directory. */
  private async shutdown(): Promise<void> {
    this.closed = true
    const runtime = await this.runtime?.catch(() => undefined)
    this.runtime = undefined
    if (runtime === undefined) return
    await new Promise<void>((resolve) => { runtime.server.close(() => { resolve() }) })
    await rm(runtime.dir, { recursive: true, force: true })
  }
}

export default ShellSudo
