/**
 * Persistent newline-delimited JSON helper process runner for App Control UI backends.
 * Keeps one helper process alive per platform, serializes requests in FIFO order, enforces per-call timeouts,
 * and restarts the worker automatically when a call times out or the helper dies.
 * @module @hackdevcode/dsh-mcp-directory/app-ui-helper
 */

import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createInterface } from 'node:readline'
import { HarnessError } from '@hackdevcode/dsh-error'

/** Configuration for {@link PersistentJsonLinesHelper}. */
export interface PersistentHelperOptions {
  /** Command and arguments used to launch the persistent helper process. */
  readonly argv: readonly string[]
  /** Extra environment variables merged into the child process environment. */
  readonly env?: Readonly<Record<string, string | undefined>>
  /** Default per-call timeout in milliseconds (default 45_000). */
  readonly defaultTimeoutMs?: number
  /** Maximum stderr buffer retained for error diagnostics (default 8192 bytes). */
  readonly maxStderrChars?: number
}

interface QueuedCall {
  readonly id: number
  readonly payload: Record<string, unknown>
  readonly timeoutMs: number
  readonly resolve: (value: Record<string, unknown>) => void
  readonly reject: (error: Error) => void
  readonly cleanupSignal?: () => void
  timer?: ReturnType<typeof setTimeout>
}

function stopChildTree(child: ChildProcess, sync = false): void {
  try {
    child.stdin?.end()
  } catch (error) {
    void error // Child stdin may already be destroyed.
  }
  const pid = child.pid
  if (pid === undefined) {
    child.kill()
    return
  }
  if (process.platform === 'win32') {
    if (sync) {
      const res = spawnSync('taskkill', ['/T', '/F', '/PID', String(pid)], { windowsHide: true, stdio: 'ignore', timeout: 3_000 })
      if (res.error !== undefined) {
        try {
          child.kill('SIGKILL')
        } catch (error) {
          void error // Child already exited before fallback kill.
        }
      }
      return
    }
    const killer = spawn('taskkill', ['/T', '/F', '/PID', String(pid)], { windowsHide: true, stdio: 'ignore' })
    killer.on('error', () => {
      try {
        child.kill('SIGKILL')
      } catch (error) {
        void error // Child already exited before fallback kill.
      }
    })
    return
  }
  try {
    process.kill(-pid, 'SIGKILL')
  } catch (error) {
    void error // Fall back to direct kill when process group is already gone.
    try {
      child.kill('SIGKILL')
    } catch (inner) {
      void inner // Child already exited.
    }
  }
}

/**
 * One persistent JSON-lines worker process shared across sequential UI requests.
 * Requests are strictly ordered (FIFO), each carries a monotonic `id`, hung calls time out and restart the worker,
 * and unexpected worker exits transparently spawn a fresh worker on the next request.
 */
export class PersistentJsonLinesHelper {
  private readonly argv: readonly string[]
  private readonly env: Readonly<Record<string, string | undefined>> | undefined
  private readonly defaultTimeoutMs: number
  private readonly maxStderrChars: number
  private child: ChildProcess | undefined
  private childRl: ReturnType<typeof createInterface> | undefined
  private stderr = ''
  private closed = false
  private nextId = 1
  private spawns = 0
  private current: QueuedCall | undefined
  private readonly queue: QueuedCall[] = []

  /**
   * Create a persistent JSON-lines helper manager.
   * @param options - worker command, environment, and timeout defaults.
   */
  constructor(options: PersistentHelperOptions) {
    if (options.argv.length === 0) {
      throw new HarnessError('Persistent helper requires at least one command argument', 'APP_UI_HELPER_INVALID_ARGV')
    }
    this.argv = [...options.argv]
    this.env = options.env
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 45_000
    this.maxStderrChars = options.maxStderrChars ?? 8192
  }

  /**
   * Current live helper process PID, or undefined if not running.
   * @returns OS process id or undefined.
   */
  get pid(): number | undefined {
    return this.child?.exitCode === null ? this.child.pid : undefined
  }

  /**
   * Total number of helper processes spawned over this instance's lifetime.
   * @returns spawn count.
   */
  get spawnCount(): number {
    return this.spawns
  }

  /**
   * Enqueue one JSON request to the persistent helper and wait for its matching JSON-line response.
   * Requests run strictly in submission order (FIFO). If the worker is not running or previously died,
   * it is started automatically.
   * @param payload - JSON-serializable request object.
   * @param timeoutMs - optional per-call timeout override in milliseconds.
   * @param signal - optional abort signal (queued calls cancel immediately; mid-flight calls restart the worker).
   * @returns parsed response object.
   */
  call(payload: Record<string, unknown>, timeoutMs?: number, signal?: AbortSignal): Promise<Record<string, unknown>> {
    if (this.closed) {
      return Promise.reject(new HarnessError('App Control UI helper has been closed', 'APP_UI_HELPER_CLOSED'))
    }
    if (signal?.aborted === true) {
      return Promise.reject(new HarnessError('App Control UI helper request cancelled', 'APP_UI_HELPER_CANCELLED'))
    }
    const effectiveTimeout = timeoutMs ?? this.defaultTimeoutMs
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const entry: QueuedCall = {
        id: this.nextId++,
        payload,
        timeoutMs: effectiveTimeout,
        resolve,
        reject,
        ...(signal === undefined ? {} : { cleanupSignal: () => { signal.removeEventListener('abort', onAbort) } }),
      }
      const onAbort = (): void => {
        const queuedIndex = this.queue.indexOf(entry)
        if (queuedIndex >= 0) {
          this.queue.splice(queuedIndex, 1)
          entry.cleanupSignal?.()
          entry.reject(new HarnessError('App Control UI helper request cancelled', 'APP_UI_HELPER_CANCELLED'))
          return
        }
        if (this.current === entry) {
          this.current = undefined
          if (entry.timer !== undefined) clearTimeout(entry.timer)
          entry.cleanupSignal?.()
          this.terminateChild()
          entry.reject(new HarnessError('App Control UI helper request cancelled', 'APP_UI_HELPER_CANCELLED'))
          this.pump()
        }
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      this.queue.push(entry)
      this.pump()
    })
  }

  /**
   * Force-stop the active helper process without closing the manager; any in-flight call is rejected
   * and the next call spawns a fresh worker.
   */
  kill(): void {
    const active = this.current
    this.current = undefined
    if (active !== undefined) {
      if (active.timer !== undefined) clearTimeout(active.timer)
      active.cleanupSignal?.()
    }
    this.terminateChild()
    if (active !== undefined) {
      active.reject(new HarnessError('App Control UI helper was killed', 'APP_UI_HELPER_EXITED'))
      this.pump()
    }
  }

  /**
   * Permanently close the helper manager, stopping any live worker and rejecting pending calls.
   */
  close(): void {
    this.closed = true
    const error = new HarnessError('App Control UI helper closed', 'APP_UI_HELPER_CLOSED')
    const active = this.current
    this.current = undefined
    if (active !== undefined) {
      if (active.timer !== undefined) clearTimeout(active.timer)
      active.cleanupSignal?.()
      active.reject(error)
    }
    while (this.queue.length > 0) {
      const queued = this.queue.shift()
      queued?.cleanupSignal?.()
      queued?.reject(error)
    }
    this.terminateChild(true)
  }

  private terminateChild(sync = false): void {
    const rl = this.childRl
    this.childRl = undefined
    rl?.close()
    const proc = this.child
    this.child = undefined
    if (proc !== undefined) stopChildTree(proc, sync)
  }

  private ensureChild(): ChildProcess {
    if (this.child !== undefined && this.child.exitCode === null && !this.child.killed) {
      return this.child
    }
    const [command, ...args] = this.argv
    if (command === undefined) {
      throw new HarnessError('Persistent helper command is missing', 'APP_UI_HELPER_INVALID_ARGV')
    }
    const mergedEnv: NodeJS.ProcessEnv = {}
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined) mergedEnv[key] = value
    }
    mergedEnv['HDC_PERSISTENT'] = '1'
    if (this.env !== undefined) {
      for (const [key, value] of Object.entries(this.env)) {
        if (value !== undefined) mergedEnv[key] = value
      }
      for (const [key, value] of Object.entries(this.env)) {
        if (value === undefined) Reflect.deleteProperty(mergedEnv, key)
      }
    }
    this.stderr = ''
    const proc = spawn(command, args, {
      env: mergedEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
    })
    this.child = proc
    this.spawns += 1

    proc.stderr.setEncoding('utf8')
    proc.stderr.on('data', (chunk: string) => {
      if (this.stderr.length < this.maxStderrChars) {
        this.stderr += chunk.slice(0, this.maxStderrChars - this.stderr.length)
      }
    })

    const rl = createInterface({ input: proc.stdout })
    this.childRl = rl
    rl.on('line', (line) => {
      if (this.child !== proc) return
      const trimmed = line.trim()
      if (!trimmed.startsWith('{')) return
      let parsed: Record<string, unknown>
      try {
        parsed = JSON.parse(trimmed) as Record<string, unknown>
      } catch (error) {
        void error // Ignore non-JSON diagnostic lines emitted on stdout.
        return
      }
      const active = this.current
      if (active === undefined) return
      const hasId = typeof parsed['id'] === 'number'
      if (hasId && parsed['id'] !== active.id) return
      this.current = undefined
      if (active.timer !== undefined) clearTimeout(active.timer)
      active.cleanupSignal?.()
      const rawError = parsed['error']
      let errorText = ''
      if (typeof rawError === 'string') errorText = rawError
      else if (rawError !== undefined && rawError !== null) errorText = JSON.stringify(rawError)
      if (errorText.length > 0) {
        active.reject(new HarnessError(errorText, 'APP_UI_HELPER_REQUEST_FAILED'))
      } else if (hasId && typeof parsed['result'] === 'object' && parsed['result'] !== null) {
        active.resolve(parsed['result'] as Record<string, unknown>)
      } else {
        active.resolve(parsed)
      }
      this.pump()
    })

    const onDead = (reason: string): void => {
      if (this.child !== proc) return
      this.child = undefined
      if (this.childRl === rl) this.childRl = undefined
      rl.close()
      const active = this.current
      if (active !== undefined) {
        this.current = undefined
        if (active.timer !== undefined) clearTimeout(active.timer)
        active.cleanupSignal?.()
        const details = this.stderr.trim()
        active.reject(new HarnessError(
          details.length > 0 ? `${reason}: ${details}` : reason,
          'APP_UI_HELPER_EXITED',
        ))
        this.pump()
      }
    }

    proc.on('error', (error) => {
      onDead(`App Control UI helper failed to start (${error.message})`)
    })
    proc.on('close', (code) => {
      onDead(`App Control UI helper exited unexpectedly (code ${String(code)})`)
    })
    proc.stdin.on('error', (error) => {
      void error // Broken pipe is handled by the child close listener.
    })

    return proc
  }

  private pump(): void {
    if (this.closed || this.current !== undefined || this.queue.length === 0) return
    const next = this.queue.shift()
    if (next === undefined) return
    this.current = next
    let proc: ChildProcess
    try {
      proc = this.ensureChild()
    } catch (error) {
      this.current = undefined
      next.cleanupSignal?.()
      next.reject(error instanceof Error ? error : new HarnessError(String(error), 'APP_UI_HELPER_START_FAILED'))
      this.pump()
      return
    }
    next.timer = setTimeout(() => {
      if (this.current !== next) return
      this.current = undefined
      next.cleanupSignal?.()
      this.terminateChild()
      next.reject(new HarnessError(
        `App Control UI helper timed out after ${String(next.timeoutMs)} ms`,
        'APP_UI_HELPER_TIMEOUT',
      ))
      this.pump()
    }, next.timeoutMs)
    if (proc.stdin === null) {
      clearTimeout(next.timer)
      this.current = undefined
      next.cleanupSignal?.()
      this.terminateChild()
      next.reject(new HarnessError('App Control UI helper stdin is unavailable', 'APP_UI_HELPER_EXITED'))
      this.pump()
      return
    }
    const line = `${JSON.stringify({ id: next.id, req: next.payload })}\n`
    proc.stdin.write(line, (error) => {
      if (error !== null && error !== undefined && this.current === next) {
        if (next.timer !== undefined) clearTimeout(next.timer)
        this.current = undefined
        next.cleanupSignal?.()
        this.terminateChild()
        next.reject(new HarnessError(`Failed writing to App Control UI helper: ${error.message}`, 'APP_UI_HELPER_EXITED', { cause: error }))
        this.pump()
      }
    })
  }
}
