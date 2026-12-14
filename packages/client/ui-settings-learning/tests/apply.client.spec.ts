/** Verifies the Learning settings plugin mounts its Remote and registers the Learning settings.section entry. */
import { Context } from '@hackdevcode/cordis'
import { describe, expect, it, vi } from 'vitest'
import { LocaleRuntime } from '@hackdevcode/dsh-client-locale/client'
import { TestRemote } from '@hackdevcode/dsh-client-test-runtime'
import { SlotRegistry } from '@hackdevcode/dsh-client-ui-renderer/client'
import { resolveSlotLabel } from '@hackdevcode/dsh-client-ui-slots/client'
import { apply, inject, LearningSection, NS } from '../src/client/index.ts'

describe('ui-settings-learning apply', () => {
  it('declares its required client services', () => {
    expect(inject).toEqual(['remote', 'slots', 'locale'])
  })

  it('registers the Learning settings section and tears down cleanly on dispose', async () => {
    const ctx = new Context()
    await ctx.plugin(SlotRegistry).await()
    const slots = ctx.get('slots') as SlotRegistry
    slots.register({
      name: 'root',
      children: { 'settings.section': { kind: 'list', scope: 'root' } },
    } as never, () => null)

    const locale = new LocaleRuntime(ctx)
    ctx.provide('locale', locale)
    const list = vi.fn(async () => ({
      ok: true as const,
      value: { proposals: [], playbooks: [], feedbackAvailable: true, memoryAvailable: true },
    }))
    new TestRemote(ctx, { learning: { list } })
    const remoteSvc = ctx.get('remote')
    if (remoteSvc !== undefined) {
      Reflect.set(remoteSvc, '$mount', vi.fn(async () => () => undefined))
    }

    const fiber = ctx.plugin({ inject: [...inject], apply })
    await fiber.await()

    await vi.waitFor(() => { expect(slots.entries('settings.section')).toHaveLength(1) })
    const entry = slots.entries('settings.section')[0]!
    expect(entry.options).toMatchObject({ id: 'learning', order: 45 })
    expect(resolveSlotLabel(entry.options.label)).toBe('Learning')
    expect(entry.locale).toBe(NS)
    expect(entry.component).toBe(LearningSection)
    expect(list).toHaveBeenCalledTimes(1)

    await fiber.dispose()
    expect(slots.entries('settings.section')).toEqual([])
  })
})
