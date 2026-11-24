/**
 * Service reads through the Cordis context proxy create their diagnostic error only when something can use it, so
 * the reads UI renders make on every frame do not capture a stack each time; failures still carry it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context, Service } from '@hackdevcode/cordis'

class Counter extends Service {
  value = 1
  constructor(ctx: Context) { super(ctx, 'counter') }
}

declare module '@hackdevcode/cordis' {
  interface Context {
    counter: Counter
  }
}

/** A context that injects `counter`, once the service is up. */
async function injected(): Promise<{ root: Context; child: Context }> {
  const root = new Context()
  await root.plugin(Counter)
  let child: Context | undefined
  await root.plugin({ inject: ['counter'], apply(ctx: Context) { child = ctx } })
  if (child === undefined) throw new Error('the injecting plugin did not start')
  return { root, child }
}

/** Count `Error` constructions while `run` runs. */
function countErrors(run: () => void): number {
  let created = 0
  const Original = globalThis.Error
  const Counting = new Proxy(Original, {
    construct(target, args, newTarget): object {
      created += 1
      return Reflect.construct(target, args, newTarget) as object
    },
  })
  vi.stubGlobal('Error', Counting)
  try {
    run()
  } finally {
    vi.unstubAllGlobals()
  }
  return created
}

afterEach(() => { vi.unstubAllGlobals() })

describe('Cordis service reads', () => {
  it('read services and mixins without creating an error', async () => {
    const { root, child } = await injected()
    const created = countErrors(() => {
      for (let i = 0; i < 100; i += 1) {
        expect(child.counter.value).toBe(1)
        expect(typeof child.on).toBe('function')
      }
    })
    expect(created).toBe(0)
    await root.fiber.dispose()
  })

  it('still throw the error with the reader\'s stack when a service is not injected', async () => {
    const { root } = await injected()
    let caught: unknown
    await root.plugin({
      apply(ctx: Context) {
        try {
          void ctx.counter
        } catch (error) {
          caught = error
        }
      },
    })
    expect(caught).toBeInstanceOf(Error)
    expect((caught as Error).message).toContain('cannot get property "counter" without inject')
    expect((caught as Error).stack).toContain('cordis-service-read.spec.ts')
    await root.fiber.dispose()
  })

  it('give the error to an accessor that declares it and to internal/get listeners', async () => {
    const { root, child } = await injected()
    const seen: unknown[] = []
    root.reflect.accessor('probe', { get(_receiver, error) { seen.push(error); return 'probe value' } })
    expect((child as unknown as { probe: string }).probe).toBe('probe value')
    expect(seen[0]).toBeInstanceOf(Error)
    const names: string[] = []
    root.on('internal/get', (_ctx, name, error, next) => {
      expect(error).toBeInstanceOf(Error)
      names.push(name)
      const value: unknown = next()
      return value
    })
    expect(child.counter.value).toBe(1)
    expect(names).toContain('counter')
    await root.fiber.dispose()
  })
})
