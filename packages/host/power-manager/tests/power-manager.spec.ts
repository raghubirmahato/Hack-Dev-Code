/**
 * Power manager: one wake lock process while any agent runs, stopped with the last, a lock command per platform that
 * ends with the Host, and `power/resumed` after a long gap between wake checks.
 */
import { EventEmitter } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import * as Power from '../src/index.ts'
import { WakeLock, wakeLockCommand } from '../src/index.ts'

afterEach(() => { vi.useRealTimers() })

function fakeChild() {
  const child = Object.assign(new EventEmitter(), { kill: vi.fn(() => true) })
  const typed: ChildProcess & { kill: ReturnType<typeof vi.fn> } = child as never
  return typed
}

describe('wakeLockCommand', () => {
  it('ends the lock with the Host on every platform', () => {
    expect(wakeLockCommand('win32', 42)?.args.at(-1)).toContain('Get-Process -Id 42')
    expect(wakeLockCommand('win32', 42)?.args.at(-1)).toContain('SetThreadExecutionState([uint32]2147483649)')
    expect(wakeLockCommand('linux', 42)).toMatchObject({ command: 'systemd-inhibit' })
    expect(wakeLockCommand('linux', 42)?.args.at(-1)).toContain('kill -0 42')
    expect(wakeLockCommand('darwin', 42)).toEqual({ command: 'caffeinate', args: ['-i', '-w', '42'] })
    expect(wakeLockCommand('aix', 42)).toBeUndefined()
  })
})

describe('WakeLock', () => {
  it('starts one process for any number of holders and stops it with the last', () => {
    const child = fakeChild()
    const start = vi.fn(() => child)
    const lock = new WakeLock(start, () => {})
    const a = {}
    const b = {}
    lock.acquire(a)
    lock.acquire(b)
    expect(start).toHaveBeenCalledTimes(1)
    lock.release(a)
    expect(child.kill).not.toHaveBeenCalled()
    lock.release(b)
    expect(child.kill).toHaveBeenCalledTimes(1)
    expect(lock.held).toBe(false)
  })

  it('reports a lock that cannot start, and starts again after the process exits', () => {
    const report = vi.fn()
    const first = fakeChild()
    const second = fakeChild()
    const start = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second)
    const lock = new WakeLock(start, report)
    lock.acquire({})
    first.emit('error', new Error('not found'))
    expect(report).toHaveBeenCalledWith('power-manager: could not hold a wake lock: not found')
    lock.acquire({})
    expect(start).toHaveBeenCalledTimes(2)
  })
})

describe('the plugin', () => {
  it('emits power/resumed after a gap longer than a sleep allows', async () => {
    vi.useFakeTimers()
    const ctx = new Context()
    ctx.provide('agents', {} as never)
    await ctx.plugin(Power, { keepAwake: false, wakeCheckSeconds: 30 })
    const resumed = vi.fn()
    ctx.on('power/resumed', resumed)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(resumed).not.toHaveBeenCalled()
    // A sleep stops timers while the clock moves on.
    vi.setSystemTime(Date.now() + 10 * 60_000)
    await vi.advanceTimersByTimeAsync(30_000)
    expect((resumed.mock.calls[0]?.[0] as { sleptMs: number }).sleptMs).toBeGreaterThanOrEqual(10 * 60_000)
    await ctx.fiber.dispose()
  })
})
