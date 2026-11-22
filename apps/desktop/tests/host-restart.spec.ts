import { describe, expect, it } from 'vitest'
import { HostRestartBudget } from '../src/host-restart.ts'

describe('Host restart budget', () => {
  it('allows a bounded number of restarts within the window, then again once the window has passed', () => {
    let now = 0
    const budget = new HostRestartBudget(2, 1_000, () => now)
    expect(budget.take()).toBe(true)
    now = 400
    expect(budget.take()).toBe(true)
    now = 900
    // A Host that keeps failing ends in the recovery dialog instead of a restart loop.
    expect(budget.take()).toBe(false)
    now = 1_000
    // The first restart has left the window, so one more is allowed.
    expect(budget.take()).toBe(true)
    expect(budget.take()).toBe(false)
    now = 2_500
    expect(budget.take()).toBe(true)
  })

  it('allows two restarts in ten minutes by default', () => {
    let now = 0
    const budget = new HostRestartBudget(undefined, undefined, () => now)
    expect([budget.take(), budget.take(), budget.take()]).toEqual([true, true, false])
    now = 10 * 60_000
    expect(budget.take()).toBe(true)
  })
})
