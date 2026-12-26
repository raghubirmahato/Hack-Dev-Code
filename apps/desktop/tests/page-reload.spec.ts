import { describe, expect, it } from 'vitest'
import { PageReloads } from '../src/page-reload.ts'

describe('page reloads', () => {
  it('keeps loading a page that stops now and then, without its cached code from the second time on', () => {
    let now = 0
    const reloads = new PageReloads(() => now)
    // The moments of a real afternoon on a computer with a hardware fault: 0 s, 19 s, 110 s, 126 s and 535 s.
    const steps = [0, 19_000, 110_000, 126_000, 535_000].map((at) => { now = at; return reloads.failed() })
    expect(steps).toEqual(['reload', 'reload-clean', 'reload-clean', 'reload-clean', 'reload-clean'])
    now = 2_000_000
    expect(reloads.failed()).toBe('reload')
  })

  it('asks when the page cannot start', () => {
    let now = 0
    const reloads = new PageReloads(() => now)
    const steps = Array.from({ length: 5 }, () => { now += 2_000; return reloads.failed() })
    expect(steps).toEqual(['reload', 'reload-clean', 'reload-clean', 'reload-clean', 'ask'])
  })

  it('asks when the page keeps stopping all the time', () => {
    let now = 0
    const reloads = new PageReloads(() => now)
    const steps = Array.from({ length: 31 }, () => { now += 15_000; return reloads.failed() })
    expect(steps.slice(0, 30)).not.toContain('ask')
    expect(steps[30]).toBe('ask')
  })
})
