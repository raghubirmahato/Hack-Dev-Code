import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import { brandString } from '@hackdevcode/dsh-brand'
import { createLiveSession, MemorySessionDataService } from '@hackdevcode/dsh-agent-loop-testkit'
import LlmRuntime, { createUserMessage, LlmAdapter } from '@hackdevcode/dsh-llm'
import type { GenerateOptions, LlmResolvedModelInfo, StreamChunk } from '@hackdevcode/dsh-llm'
import type { SessionId } from '@hackdevcode/dsh-session'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import SessionStore from '@hackdevcode/dsh-session-store'
import MemoryStoreService, { backUp, listBackups, oweForgetting, repairDatabase, type Config } from '../src/index.ts'
import type { KeptLook, LookStore } from '../src/looks.ts'
import { mayHoldPreference, tellingPart } from '../src/preferences.ts'
import { Reflector } from '../src/reflection.ts'

const DAY = 86_400_000

async function folder(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-memory-lasting-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))
  return dir
}

async function store(dbPath: string, config: Config = {}): Promise<{ memory: MemoryStoreService; warnings: string[]; ctx: Context }> {
  const ctx = new Context()
  const warnings: string[] = []
  ctx.logger.warn = ((message: string) => void warnings.push(message)) as typeof ctx.logger.warn
  await ctx.plugin(MemoryStoreService, { dbPath, tidyIntervalHours: 0, learnFromTasks: false, learnPreferences: false, ...config })
  onTestFinished(() => ctx.fiber.dispose())
  return { memory: ctx.memoryStore, warnings, ctx }
}
const contents = (list: readonly { readonly content: string }[]): string[] => list.map(({ content }) => content).sort()

describe('copies of the memory', () => {
  it('are made once a day and thinned out to the latest days and one for each earlier week', async () => {
    const dbPath = join(await folder(), 'memory.sqlite')
    const db = new DatabaseSync(dbPath)
    onTestFinished(() => { db.close() })
    db.exec('CREATE TABLE facts (text TEXT)')
    const start = Date.UTC(2026, 0, 5, 9)
    for (let day = 0; day < 60; day += 1) expect(await backUp(db, dbPath, start + day * DAY)).toBeDefined()
    expect(await backUp(db, dbPath, start + 59 * DAY + 1_000)).toBeUndefined()
    const days = (await listBackups(dbPath)).map(({ day }) => Math.round((day - Date.UTC(2026, 0, 5)) / DAY))
    expect(days.slice(0, 3)).toEqual([59, 58, 57])
    expect(days).toHaveLength(7)
    expect(days.at(-1)).toBeGreaterThan(25)
    expect((await readdir(join(dbPath, '..', 'backups'))).filter(name => name.endsWith('.tmp'))).toEqual([])
  })

  it('take the place of a damaged file, which is kept', async () => {
    const dir = await folder(), dbPath = join(dir, 'memory.sqlite')
    const first = await store(dbPath)
    await first.memory.storeEpisode({ content: 'The person lives in Lalitpur.', importance: 0.9 })
    await first.memory.backUp()
    await first.ctx.fiber.dispose()
    await writeFile(dbPath, 'this is no database at all, only some text that is long enough to be read as a header')
    await rm(`${dbPath}-wal`, { force: true })
    const second = await store(dbPath)
    expect(contents(await second.memory.preferences())).toEqual(['The person lives in Lalitpur.'])
    expect(second.warnings.join()).toContain('was damaged')
    expect((await readdir(dir)).some(name => name.includes('.damaged-'))).toBe(true)
  })

  /** A memory with many facts, one page of which a power cut spoiled. */
  async function spoiled(copyFirst: boolean) {
    const dbPath = join(await folder(), 'memory.sqlite')
    const first = await store(dbPath)
    for (let index = 0; index < 400; index += 1) await first.memory.storeEpisode({ content: `Fact ${String(index)}: ${'words '.repeat(60)}`, importance: 0.9 })
    await first.memory.storeEpisode({ content: 'The person likes tea.', importance: 0.9 })
    if (copyFirst) await first.memory.backUp()
    await first.memory.storeEpisode({ content: 'The person moved to Pokhara today.', importance: 0.9 })
    await first.ctx.fiber.dispose()
    const bytes = await readFile(dbPath)
    const middle = Math.floor(bytes.length / 4096 / 2) * 4096
    bytes.fill(0xff, middle, middle + 4096)
    await writeFile(dbPath, bytes)
    return dbPath
  }

  it('are not needed for a file with a bad page: what it still gives goes into a new one, and learning goes on', async () => {
    const dbPath = await spoiled(false)
    const { memory, warnings } = await store(dbPath)
    expect(await memory.backUp()).toBeDefined()
    expect(warnings.join()).toContain('were carried into a new one')
    const kept = contents(await memory.preferences())
    expect(kept.length).toBeGreaterThan(370)
    expect(kept).toContain('The person moved to Pokhara today.')
    expect((await memory.storeEpisode({ content: 'Still learning.' })).content).toBe('Still learning.')
    expect(await memory.recallEpisodes('Pokhara')).toHaveLength(1)
  }, 30_000)

  it('fill the gaps a bad page left, and bring nothing back that is being forgotten', async () => {
    const dbPath = await spoiled(true)
    const { memory } = await store(dbPath)
    const tea = (await memory.preferences()).find(({ content }) => content === 'The person likes tea.')!
    expect((await memory.forget([tea.id])).removed).toEqual([tea.id])
    const kept = contents(await memory.preferences())
    // All 400, the one told after the copy, and not the forgotten one.
    expect(kept).toHaveLength(401)
    expect(kept).toContain('The person moved to Pokhara today.')
    expect(kept).not.toContain('The person likes tea.')
    const copies = await listBackups(dbPath)
    expect(copies).toHaveLength(1)
    expect((await readFile(copies[0]!.path)).includes('likes tea')).toBe(false)
  }, 30_000)

  it('stay when only the copying shows the damage, and reading ends on a page that leads back', async () => {
    const dbPath = join(await folder(), 'memory.sqlite')
    const db = new DatabaseSync(dbPath)
    db.exec('PRAGMA page_size = 4096; CREATE TABLE facts (id INTEGER PRIMARY KEY, text TEXT)')
    const add = db.prepare('INSERT INTO facts (text) VALUES (?)')
    for (let index = 0; index < 300; index += 1) add.run(`fact ${String(index)} ${'words '.repeat(40)}`)
    db.close()
    const bytes = await readFile(dbPath)
    // A lost write: a later page holds what an earlier one holds. SQLite reads on without an error.
    bytes.copy(bytes, 12 * 4096, 5 * 4096, 6 * 4096)
    await writeFile(dbPath, bytes)
    const done = await repairDatabase(dbPath, { prepare: (fresh) => { fresh.exec('CREATE TABLE facts (id INTEGER PRIMARY KEY, text TEXT)') }, tables: ['facts'], fromCopy: false })
    if (done.kind === 'rescued') expect(done.rows).toBeGreaterThan(250)
    else expect(done.kind).toBe('whole')
  })

  it('are not needed when damage also made a number too large to read', async () => {
    const dbPath = await spoiled(true)
    const db = new DatabaseSync(dbPath)
    db.exec('UPDATE episodic_memories SET access_count = 9223372036854775807 WHERE rowid = 3')
    db.close()
    const { memory } = await store(dbPath)
    expect(await memory.backUp(true)).toBeDefined()
    const kept = contents(await memory.preferences())
    expect(kept.length).toBeGreaterThanOrEqual(400)
    expect(kept).toContain('The person moved to Pokhara today.')
  }, 30_000)

  it('do not bring back what was forgotten while they could not be removed', async () => {
    const dbPath = join(await folder(), 'memory.sqlite')
    const first = await store(dbPath)
    const gone = await first.memory.storeEpisode({ content: 'The person met Zanzibarquokka.', importance: 0.9 })
    await first.memory.storeEpisode({ content: 'The person likes tea.', importance: 0.9 })
    await first.memory.backUp()
    await first.ctx.fiber.dispose()
    // As after a scanner held the copy while the fact was forgotten, and a crash that spoiled the file later.
    await oweForgetting(dbPath, [gone.id])
    await writeFile(dbPath, 'x'.repeat(5_000))
    await rm(`${dbPath}-wal`, { force: true })
    const { memory } = await store(dbPath)
    expect(contents(await memory.preferences())).toEqual(['The person likes tea.'])
  })

  it('are used once when two find the file damaged at the same moment', async () => {
    const dbPath = join(await folder(), 'memory.sqlite')
    const first = await store(dbPath)
    await first.memory.storeEpisode({ content: 'The person lives in Lalitpur.', importance: 0.9 })
    await first.memory.backUp()
    await first.ctx.fiber.dispose()
    await writeFile(dbPath, 'x'.repeat(5_000))
    await rm(`${dbPath}-wal`, { force: true })
    const both = await Promise.all([repairDatabase(dbPath), repairDatabase(dbPath)])
    expect(both.map(({ kind }) => kind).sort()).toEqual(['copy', 'whole'])
    expect(contents(await (await store(dbPath)).memory.preferences())).toEqual(['The person lives in Lalitpur.'])
  })

  it('begin anew without a copy instead of leaving the agent without a memory', async () => {
    const dbPath = join(await folder(), 'memory.sqlite')
    await writeFile(dbPath, 'x'.repeat(5_000))
    const { memory, warnings } = await store(dbPath)
    await memory.storeEpisode({ content: 'A new beginning.' })
    expect(warnings.join()).toContain('no copy exists')
  })

  it('hold nothing that was to be forgotten for good', async () => {
    const dbPath = join(await folder(), 'memory.sqlite')
    const { memory } = await store(dbPath)
    const secret = await memory.storeEpisode({ content: 'The person met Zanzibarquokka.', importance: 0.9 })
    await memory.storeEpisode({ content: 'The person likes tea.', importance: 0.9 })
    await memory.backUp()
    // Left by an earlier repair and by a copy that was cut short.
    const leftovers = [`${dbPath}.damaged-1`, join(dbPath, '..', 'backups', 'memory-2026-01-01.sqlite.7.tmp')]
    for (const file of leftovers) await writeFile(file, 'Zanzibarquokka')
    await memory.forget([secret.id])
    for (const file of leftovers) await expect(readFile(file)).rejects.toThrow()
    const copies = await listBackups(dbPath)
    expect(copies).toHaveLength(1)
    const bytes = await readFile(copies[0]!.path)
    expect(bytes.includes('Zanzibarquokka')).toBe(false)
    expect(bytes.includes('likes tea')).toBe(true)
  })
})

describe('facts that are set aside', () => {
  it('no longer come up by themselves, are found when asked for, and are back when told again', async () => {
    const { memory } = await store(':memory:')
    const old = await memory.storeEpisode({ content: 'The person works at Himal Bank.', importance: 0.9 })
    expect(await memory.archiveEpisodes([old.id, 'unknown'])).toBe(1)
    expect(await memory.preferences()).toEqual([])
    expect(await memory.aboutPerson(5, new Set())).toEqual([])
    expect(await memory.getSessionDigest('s1')).not.toContain('Himal Bank')
    expect(await memory.recallEpisodes('Himal Bank')).toEqual([])
    expect((await memory.recallEpisodes('Himal Bank', { archived: true }))[0]?.memory.archivedAt).toBeGreaterThan(0)
    const again = await memory.storeEpisode({ content: 'The person works at Himal Bank.' })
    expect(again).toMatchObject({ id: old.id, importance: 0.9 })
    expect(again.archivedAt).toBeUndefined()
    expect(contents(await memory.preferences())).toEqual(['The person works at Himal Bank.'])
  })

  it('are what the tidy makes of unused ones, so nothing is lost', async () => {
    const { memory } = await store(':memory:', { maxEpisodes: 2, staleDays: 1 })
    for (const [content, importance] of [['One.', 0.9], ['Two.', 0.8], ['Three.', 0.6]] as const) await memory.storeEpisode({ content, importance })
    expect(await memory.tidyMemory()).toEqual({ mergedDuplicates: 0, droppedStale: 1, remaining: 2 })
    expect(await memory.tidyMemory()).toEqual({ mergedDuplicates: 0, droppedStale: 0, remaining: 2 })
    expect(await memory.recallEpisodes('three', { archived: true })).toHaveLength(1)
  })
})

describe('what another computer learned', () => {
  it('tells which facts no longer hold, and which hold again', async () => {
    const { memory } = await store(':memory:')
    await memory.storeEpisode({ content: 'The person lives in Kathmandu.', importance: 0.9 })
    const old = await memory.storeEpisode({ content: 'The person drinks tea.', importance: 0.5 })
    await memory.archiveEpisodes([old.id])
    const later = Date.now() + 60_000
    const fact = { tags: ['home'], scope: 'global', importance: 0.7, createdAt: 1 }
    const from = { lessons: [], facts: [
      { ...fact, content: 'The person lives in Kathmandu.', updatedAt: 2, archivedAt: later },
      { ...fact, content: 'The person lives in Pokhara.', updatedAt: later },
      { ...fact, content: 'The person drinks tea.', updatedAt: later },
    ] }
    expect(await memory.importLearned(from)).toMatchObject({ facts: 3 })
    const holding = contents(await memory.aboutPerson(10, new Set()))
    expect(holding.toSorted()).toEqual(['The person drinks tea.', 'The person lives in Pokhara.'])
    // One that was only set aside there for not being used stays here, where it came up since.
    await memory.recallEpisodes('Pokhara')
    const unused = { lessons: [], facts: [{ ...fact, content: 'The person lives in Pokhara.', updatedAt: 3, archivedAt: Date.now() - 1_000 }] }
    expect(await memory.importLearned(unused)).toMatchObject({ facts: 0 })
    // The same file once more changes nothing.
    expect(await memory.importLearned(from)).toMatchObject({ facts: 0 })
  })

  it('never takes the place of the lesson of another folder, and keeps the better record', async () => {
    const { memory } = await store(':memory:')
    await memory.upsertPlaybook({ name: 'run-tests', trigger: 'tests', domain: 'folder:D:\\shop', steps: ['pnpm test'] })
    for (let run = 0; run < 3; run += 1) await memory.recordPlaybookOutcome('run-tests', true)
    const later = Date.now() + 60_000
    const lesson = { name: 'run-tests', trigger: 'tests', successCount: 1, failureCount: 0, createdAt: 1, updatedAt: later }
    await memory.importLearned({ facts: [], lessons: [{ ...lesson, domain: 'folder:/home/me/blog', steps: ['make check'] }] })
    expect(await memory.getPlaybook('run-tests')).toMatchObject({ steps: ['pnpm test'], successCount: 3 })
    expect(await memory.getPlaybook('run-tests-blog')).toMatchObject({ steps: ['make check'], successCount: 1 })
    await memory.importLearned({ facts: [], lessons: [{ ...lesson, domain: 'folder:D:\\shop', steps: ['pnpm vitest run'] }] })
    expect(await memory.getPlaybook('run-tests')).toMatchObject({ steps: ['pnpm vitest run'], successCount: 3 })
  })
})

describe('lessons', () => {
  const steps = (command: string): string[] => [`Run ${command} in the project folder and read the last lines`]

  it('of two folders keep their own steps under the same name', async () => {
    const { memory } = await store(':memory:')
    const a = { name: 'run-tests', trigger: 'When tests are to be run', domain: 'folder:D:\\work\\Shop A' }
    await memory.upsertPlaybook({ ...a, steps: steps('pnpm vitest run --silent') })
    await memory.recordPlaybookOutcome('run-tests', true)
    const other = await memory.upsertPlaybook({ ...a, domain: 'folder:/srv/blog', steps: steps('make check JOBS=4') })
    expect(other).toMatchObject({ name: 'run-tests-blog', successCount: 0 })
    expect(await memory.getPlaybook('run-tests')).toMatchObject({ successCount: 1, steps: steps('pnpm vitest run --silent') })
    // Written again, each one finds its own.
    expect((await memory.upsertPlaybook({ ...a, domain: 'folder:/srv/blog', steps: steps('make check JOBS=8') })).name).toBe('run-tests-blog')
    // A third folder of the same name as the second one.
    expect((await memory.upsertPlaybook({ ...a, domain: 'folder:/home/blog', steps: steps('tox') })).name).toMatch(/^run-tests-[0-9a-f]{8}$/u)
    // From one folder to everywhere is a move, not another lesson.
    expect(await memory.upsertPlaybook({ ...a, domain: 'general', steps: steps('pnpm vitest run --silent') })).toMatchObject({ name: 'run-tests', domain: 'general' })
  })

  it('come back once they are corrected, and not for another wording', async () => {
    const { memory } = await store(':memory:')
    const lesson = { name: 'deploy', trigger: 'When the shop goes online' }
    await memory.upsertPlaybook({ ...lesson, steps: steps('scp dist server:/var/www') })
    for (const worked of [true, false, false, false]) await memory.recordPlaybookOutcome('deploy', worked)
    expect((await memory.upsertPlaybook({ ...lesson, steps: [...steps('scp dist server:/var/www')] })).failureCount).toBe(3)
    expect(await memory.upsertPlaybook({ ...lesson, steps: ['Build with vite, then rsync --delete build/ himal:/srv/shop and reload nginx'] }))
      .toMatchObject({ successCount: 1, failureCount: 1 })
  })

  it('are found by what they mean when no word is shared', async () => {
    const { memory } = await store(':memory:')
    await memory.upsertPlaybook({ name: 'resize-photos', trigger: 'When pictures must be smaller', steps: ['Use magick mogrify'] })
    await memory.upsertPlaybook({ name: 'bake-bread', trigger: 'When bread is wanted', steps: ['Heat the oven'] })
    expect(await memory.listPlaybooks({ query: 'shrink images' })).toEqual([])
    memory.setMeaning({ nearness: (_question, texts) => texts.map(text => text.startsWith('resize photos') ? 0.6 : 0.1) })
    expect((await memory.listPlaybooks({ query: 'shrink images' })).map(({ name, nearness }) => [name, nearness])).toEqual([['resize-photos', 0.6]])
  })
})

describe('what sounds as if it should last', () => {
  it.each([
    'My daughter starts school in spring', 'we moved to Pokhara', 'I am allergic to peanuts', 'I don\'t eat pork', 'my dog is called Bruno', 'We have two kids',
  ])('notices "%s"', (text) => { expect(mayHoldPreference(text)).toBe(true) })

  it.each(['I have a bug in the parser', 'open my file and fix the test', 'the parent process moved the file'])('leaves "%s" alone', (text) => {
    expect(mayHoldPreference(text)).toBe(false)
  })

  it('keeps the telling sentences of a long message', () => {
    const long = `${'Look at line 14 of the log. '.repeat(60)}By the way, my wife is called Sunita. ${'And check line 15 too. '.repeat(40)}`
    const kept = tellingPart(long, 300)
    expect(kept.length).toBeLessThanOrEqual(300)
    expect(kept).toContain('my wife is called Sunita')
    expect(tellingPart('Short.', 300)).toBe('Short.')
    expect(tellingPart('x'.repeat(500), 300)).toHaveLength(300)
  })
})

describe('looking back', () => {
  class Scripted extends LlmAdapter {
    answers: string[] = []
    readonly requests: GenerateOptions[] = []
    override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
      return Promise.resolve({ provider, id: model, name: model })
    }

    override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
      this.requests.push(options)
      yield { type: 'text-delta', index: 0, text: this.answers.shift() ?? '{}' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }

  it('is tried again with more room after an answer that cannot be used, and sets aside or forgets what it is told to', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(SessionStore)
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    const model = new Scripted()
    ctx.llm.registerAdapter(['fixture'], model)
    await ctx.plugin(MemoryStoreService, { dbPath: ':memory:', tidyIntervalHours: 0, learnFromTasks: false, learnPreferences: false })
    const memory = ctx.memoryStore
    const job = await memory.storeEpisode({ content: 'The person works at Himal Bank.', importance: 0.9 })
    const cat = await memory.storeEpisode({ content: 'The person has a cat.', importance: 0.9 })
    const kept = new Map<string, KeptLook>()
    let tries = 0
    const looks: LookStore = {
      keep: async (id, one) => { kept.set(id, one) },
      drop: async (id) => { kept.delete(id) },
      claim: async () => [...kept].map(([id, look]) => ({ id, look, tries: tries++ })),
    }
    const reflector = new Reflector(ctx, memory, { lessons: false, preferences: true, minCalls: 3, restMs: 0 }, looks)
    onTestFinished(() => { reflector.close() })
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('look') })
    ctx.on('session/event', (from, event) => { if (from === session) reflector.observe(from, event) })
    model.answers = ['I think the person changed jobs.', JSON.stringify({
      remember: [{ fact: 'The person works at Everest Bank.', topic: 'job' }], outdated: [job.id.slice(0, 8)], forget: [cat.id.slice(0, 8)],
    })]
    session.append('turn/start', { turn: 1 })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'I work at Everest Bank now. And forget my cat please.' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('request/header', { reason: 'initial', header: { config: { provider: 'fixture', model: 'small' } } })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await reflector.settle(5_000)
    expect(kept.size).toBe(1)
    tries = 1
    await reflector.takeUpLeftBehind()
    expect(kept.size).toBe(0)
    expect(model.requests.map(({ maxTokens }) => maxTokens)).toEqual([5_000, 10_000])
    expect(contents(await memory.preferences())).toEqual(['The person works at Everest Bank.'])
    const all = (await memory.recallEpisodes('person works cat bank', { archived: true })).map(({ memory: fact }) => fact)
    expect(contents(all)).toEqual(['The person works at Everest Bank.', 'The person works at Himal Bank.'])
  })
})
