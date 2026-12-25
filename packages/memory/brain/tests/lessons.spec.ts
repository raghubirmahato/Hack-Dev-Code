import { tmpdir } from 'node:os'
import { Context } from '@hackdevcode/cordis'
import { provideWorkingDirectoryFixture } from '@hackdevcode/dsh-agent-loop-testkit'
import LocalFileSystem from '@hackdevcode/dsh-fs-local'
import MemoryStoreService from '@hackdevcode/dsh-memory-store'
import type { Session } from '@hackdevcode/dsh-session'
import { expect, it } from 'vitest'
import BrainService from '../src/index.ts'

it('finds a lesson that a later task words differently, and nothing for an unrelated one', async () => {
  const ctx = new Context()
  provideWorkingDirectoryFixture(ctx, tmpdir())
  await ctx.plugin(LocalFileSystem, { cwd: tmpdir() })
  await ctx.plugin(MemoryStoreService, { dbPath: ':memory:' })
  await ctx.plugin(BrainService, { dbPath: ':memory:' })
  for (const content of [
    'The heating controller restarts if two people change the temperature at the same moment.',
    'Video exports with H.265 do not play on the old television; use H.264.',
    'Send the weekly report on Friday before noon to the whole team.',
  ]) await ctx.memoryStore.storeEpisode({ content, tags: ['lesson'] })
  const first = async (query: string): Promise<string | undefined> =>
    (await ctx.memoryStore.recallEpisodes(query, { limit: 1 }))[0]?.memory.content
  await expect.poll(() => first('thermostat reboots when several users adjust it')).toContain('heating controller')
  expect(await first('when should colleagues receive the summary mail')).toContain('weekly report')
  expect(await first('tune a guitar by ear')).toBeUndefined()
  await ctx.fiber.dispose()
})

it('remembers a lesson by the program both name, however the request is worded', async () => {
  const ctx = new Context()
  provideWorkingDirectoryFixture(ctx, tmpdir())
  await ctx.plugin(LocalFileSystem, { cwd: tmpdir() })
  await ctx.plugin(MemoryStoreService, { dbPath: ':memory:' })
  await ctx.plugin(BrainService, { dbPath: ':memory:' })
  await ctx.memoryStore.upsertPlaybook({
    name: 'courier-letter', domain: 'folder:/elsewhere', trigger: 'When a letter goes out from this workspace',
    steps: ['Set COURIER_MODE=signed and run: node courier.js letter.txt --to KT-210 --weight 150'],
  })
  await ctx.memoryStore.upsertPlaybook({ name: 'tests', domain: 'general', trigger: 'When tests start', steps: ['Run the script in package.json'] })
  const session = (cwd: string): Session => ({ header: { cwd } }) as unknown as Session
  const far = await ctx.brain.bringToMind(session('/here'), 'Bring parcel.txt to PK 305 with bin/courier.js; it weighs 330 grams.')
  expect(far).toContain('COURIER_MODE=signed')
  expect(far).toContain('learned in another folder')
  expect(await ctx.brain.bringToMind(session('/elsewhere'), 'courier.js again, please')).not.toContain('another folder')
  // A name every project has says nothing.
  expect(await ctx.brain.bringToMind(session('/here'), 'Look at package.json')).toBe('')
  await ctx.fiber.dispose()
})

it('shows a lesson that holds a long call whole', async () => {
  const ctx = new Context()
  provideWorkingDirectoryFixture(ctx, tmpdir())
  await ctx.plugin(LocalFileSystem, { cwd: tmpdir() })
  await ctx.plugin(MemoryStoreService, { dbPath: ':memory:' })
  await ctx.plugin(BrainService, { dbPath: ':memory:' })
  const call = `desktop_sequence ${JSON.stringify({ steps: Array.from({ length: 24 }, (_, i) => ({ action: 'element', element_action: 'click', name: `Control ${String(i)}` })) })}`
  await ctx.memoryStore.upsertPlaybook({ name: 'shop-ledger', domain: 'general', trigger: 'When adding an entry to the Shop ledger window', steps: [call, call] })
  const session = { header: { cwd: '/here' } } as unknown as Session
  const text = await ctx.brain.bringToMind(session, 'Add an entry to the Shop ledger window')
  expect(call.length).toBeGreaterThan(1_500)
  expect(text).toContain(`${call}; ${call}`)
  await ctx.fiber.dispose()
})
