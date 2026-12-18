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

  async function mount() {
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
      value: {
        proposals: [],
        playbooks: [],
        feedbackAvailable: true,
        memoryAvailable: true,
        metrics: [],
        voicePreferences: [],
        websiteProposals: [],
        websitePlaybooksAvailable: false,
        errors: [],
      },
    }))
    new TestRemote(ctx, { learning: { list } })
    const remoteSvc = ctx.get('remote')
    if (remoteSvc !== undefined) {
      Reflect.set(remoteSvc, '$mount', vi.fn(async () => () => undefined))
    }

    const fiber = ctx.plugin({ inject: [...inject], apply })
    await fiber.await()

    await vi.waitFor(() => { expect(slots.entries('settings.section')).toHaveLength(1) })
    return { ctx, slots, list, fiber }
  }

  it('registers the Learning settings section and tears down cleanly on dispose', async () => {
    const { slots, list, fiber } = await mount()
    const entry = slots.entries('settings.section')[0]!
    expect(entry.options).toMatchObject({ id: 'learning', order: 45 })
    expect(resolveSlotLabel(entry.options.label)).toBe('Learning')
    expect(entry.locale).toBe(NS)
    expect(entry.component).toBe(LearningSection)
    expect(list).not.toHaveBeenCalled()

    await fiber.dispose()
    expect(slots.entries('settings.section')).toEqual([])
  })

  it('loads lazily on first section open, dedupes in-flight loads, and reloads on reset only after opening', async () => {
    const { ctx, slots, list, fiber } = await mount()
    expect(list).not.toHaveBeenCalled()

    // A boot-time reset before Settings -> Learning opens sends no request.
    ctx.emit('connection/reset' as never)
    await Promise.resolve()
    expect(list).not.toHaveBeenCalled()

    const entry = slots.entries('settings.section')[0]!
    const injected = entry.inject!()
    if (typeof injected.ensure !== 'function') throw new TypeError('Learning section did not inject ensure')
    const ensure = injected.ensure as () => void
    ensure()
    ensure()
    await vi.waitFor(() => { expect(list).toHaveBeenCalledTimes(1) })
    await Promise.resolve()

    // Mounting again after data loaded does not issue another request.
    ensure()
    await Promise.resolve()
    expect(list).toHaveBeenCalledTimes(1)

    // Once opened, a connection reset refreshes the loaded page.
    ctx.emit('connection/reset' as never)
    await vi.waitFor(() => { expect(list).toHaveBeenCalledTimes(2) })

    await fiber.dispose()
  })
})
