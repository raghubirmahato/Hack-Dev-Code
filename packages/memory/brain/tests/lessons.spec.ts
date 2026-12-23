import { tmpdir } from 'node:os'
import { Context } from '@hackdevcode/cordis'
import { provideWorkingDirectoryFixture } from '@hackdevcode/dsh-agent-loop-testkit'
import LocalFileSystem from '@hackdevcode/dsh-fs-local'
import MemoryStoreService from '@hackdevcode/dsh-memory-store'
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
