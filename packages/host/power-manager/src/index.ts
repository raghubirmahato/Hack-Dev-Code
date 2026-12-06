/**
 * Power manager: while any agent runs, hold a wake lock so the machine does not sleep under an unattended run, and
 * report waking from sleep so time-driven services catch up. The lock is a small child process that the platform's
 * own tool keeps awake (`SetThreadExecutionState` through PowerShell on Windows, `systemd-inhibit` on Linux,
 * `caffeinate` on macOS), and that exits by itself when the Host process is gone, so a crash never leaves the machine
 * awake.
 * @module @hackdevcode/dsh-power-manager
 */

import { spawn, type ChildProcess } from 'node:child_process'
import type { Context } from '@hackdevcode/cordis'
import z from '@hackdevcode/schemastery'
import type { Agent } from '@hackdevcode/dsh-agent'

export const name = 'power-manager'
export const inject = ['agents']

declare module '@hackdevcode/cordis' {
  interface Events {
    /**
     * The machine woke after the Host's timers were held for `sleptMs` milliseconds, such as from sleep or hibernation.
     * Time-driven services listen to catch up at once.
     * @param payload - how long the Host's timers were held.
     * @mode emit
     */
    'power/resumed'(payload: { readonly sleptMs: number }): void
  }
}

/** Power manager options. */
export interface Config {
  /** Hold a wake lock while any agent runs. Defaults to true. */
  keepAwake?: boolean
  /** Seconds between wake checks; a gap of more than twice this plus 60 seconds counts as a sleep. Defaults to 30. */
  wakeCheckSeconds?: number
}

export const Config: z<Config> = z.object({
  keepAwake: z.boolean().default(true),
  wakeCheckSeconds: z.number().min(1).max(3_600).default(30),
})

/**
 * The command that holds a wake lock until the process with `pid` exits.
 * @param platform - the operating system.
 * @param pid - the Host process the lock outlives by at most a few seconds.
 * @returns the command and arguments, or undefined where no lock is known.
 */
export function wakeLockCommand(platform: NodeJS.Platform, pid: number): { command: string; args: string[] } | undefined {
  const why = 'Hack Dev Code agents are running'
  if (platform === 'win32') {
    // ES_CONTINUOUS | ES_SYSTEM_REQUIRED holds while this thread lives; the loop ends with the Host.
    const script = [
      'Add-Type -Namespace HackDev -Name Power -MemberDefinition \'[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);\'',
      '[HackDev.Power]::SetThreadExecutionState([uint32]2147483649) | Out-Null',
      `while (Get-Process -Id ${String(pid)} -ErrorAction SilentlyContinue) { Start-Sleep -Seconds 15 }`,
    ].join('; ')
    return { command: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', script] }
  }
  if (platform === 'linux') {
    return {
      command: 'systemd-inhibit',
      args: ['--what=sleep:idle', `--why=${why}`, '--who=Hack Dev Code', '--mode=block',
        'sh', '-c', `while kill -0 ${String(pid)} 2>/dev/null; do sleep 15; done`],
    }
  }
  if (platform === 'darwin') return { command: 'caffeinate', args: ['-i', '-w', String(pid)] }
  return undefined
}

/** A reference-counted wake lock: the first holder starts the lock process, the last one stops it. */
export class WakeLock {
  private readonly holders = new Set<object>()
  private child: ChildProcess | undefined

  /**
   * @param start - starts the lock process, or returns undefined where locking is not possible.
   * @param report - reports a lock process that could not start.
   */
  constructor(
    private readonly start: () => ChildProcess | undefined,
    private readonly report: (message: string) => void,
  ) {}

  /** Whether the lock process is running. */
  get held(): boolean {
    return this.child !== undefined
  }

  /**
   * Add a holder, starting the lock with the first.
   * @param holder - any object that wants the machine awake, such as a running agent.
   */
  acquire(holder: object): void {
    this.holders.add(holder)
    if (this.child !== undefined) return
    try {
      const child = this.start()
      if (child === undefined) return
      this.child = child
      child.once('error', (error) => {
        this.report(`power-manager: could not hold a wake lock: ${error.message}`)
        if (this.child === child) this.child = undefined
      })
      child.once('exit', () => { if (this.child === child) this.child = undefined })
    } catch (error: unknown) {
      this.report(`power-manager: could not hold a wake lock: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /**
   * Remove a holder, stopping the lock with the last.
   * @param holder - an object given to {@link WakeLock.acquire}.
   */
  release(holder: object): void {
    this.holders.delete(holder)
    if (this.holders.size === 0) this.stop()
  }

  /** Stop the lock process whatever holds it. */
  stop(): void {
    const child = this.child
    this.child = undefined
    child?.kill()
  }
}

/**
 * Hold the wake lock while agents run, and emit `power/resumed` after a sleep.
 * @param ctx - plugin context.
 * @param config - power options.
 */
export function apply(ctx: Context, config: Config): void {
  if (config.keepAwake !== false) {
    const lock = new WakeLock(() => {
      const command = wakeLockCommand(process.platform, process.pid)
      return command === undefined ? undefined : spawn(command.command, command.args, { stdio: 'ignore', windowsHide: true })
    }, (message) => { ctx.logger.warn(message) })
    ctx.effect(() => () => { lock.stop() }, 'power-manager wake lock')
    ctx.on('agent/status', ({ agent, status }: { agent: Agent; status: string }) => {
      if (status === 'running') lock.acquire(agent)
      else lock.release(agent)
    })
    ctx.on('agent/disposed', ({ agent }: { agent: Agent }) => { lock.release(agent) })
  }

  const periodMs = (config.wakeCheckSeconds ?? 30) * 1_000
  let last = Date.now()
  const timer = setInterval(() => {
    const now = Date.now()
    const gap = now - last
    last = now
    if (gap > periodMs * 2 + 60_000) ctx.emit('power/resumed', { sleptMs: gap - periodMs })
  }, periodMs)
  timer.unref()
  ctx.effect(() => () => { clearInterval(timer) }, 'power-manager wake check')
}
