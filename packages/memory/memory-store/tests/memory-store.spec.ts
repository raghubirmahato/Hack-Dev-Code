import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import { brandString } from '@hackdevcode/dsh-brand'
import type { ToolCallId } from '@hackdevcode/dsh-llm'
import type { Session, SessionId } from '@hackdevcode/dsh-session'
import SessionStore from '@hackdevcode/dsh-session-store'
import { createLiveSession, MemorySessionDataService } from '@hackdevcode/dsh-agent-loop-testkit'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import SystemPrompt from '@hackdevcode/dsh-system-prompt'
import ToolRuntime from '@hackdevcode/dsh-tools'
import type { ToolExecutionResult } from '@hackdevcode/dsh-tools'
import * as NativeToolRegistryPlugin from '@hackdevcode/dsh-tool-registry-native'
import type { Agent } from '@hackdevcode/dsh-agent'
import MemoryStoreService, {
  buildFts5Query,
  formatMemoryDigest,
  formatPlaybookCandidateOffer,
  MEMORY_DIGEST_SECTION,
  MEMORY_GUIDANCE_SECTION,
  MemoryStoreError,
  normalizedCosineSimilarity,
  PLAYBOOK_OFFER_PREFIX,
} from '../src/index.ts'
import type { Config } from '../src/index.ts'

const tempDirs: string[] = []

async function makeTempDbPath(filename = 'memory-store.sqlite'): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-memory-store-'))
  tempDirs.push(dir)
  return join(dir, filename)
}

async function createRuntimeHost(dbPath: string, extraConfig: Config = {}): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SessionStore)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistryPlugin)
  await ctx.plugin(MemoryStoreService, { dbPath, ...extraConfig })
  return ctx
}

let memoryTestSessionSeq = 0
function nextTestSession(ctx: Context): Promise<Session> {
  memoryTestSessionSeq += 1
  return createLiveSession(ctx, { id: brandString<SessionId>(`memory-test-${memoryTestSessionSeq}`) })
}

function stubAgent(session: Session): Agent {
  const holder: object = { session }
  return holder as Agent
}

async function executeToolCall(
  ctx: Context,
  callId: string,
  name: string,
  args: Record<string, unknown>,
  agent?: Agent,
): Promise<ToolExecutionResult> {
  const batch = await ctx.tools.execute({
    calls: [{
      type: 'tool-call',
      id: brandString<ToolCallId>(callId),
      name,
      arguments: JSON.stringify(args),
    }],
    signal: new AbortController().signal,
    ...agent === undefined ? {} : { agent },
  })
  const first = batch.results[0]
  if (first === undefined) throw new Error(`Missing tool execution result for ${name}`)
  return first.result
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) await rm(dir, { recursive: true, force: true })
  }
})

describe('MemoryStoreService', () => {
  it('adds other facts about the person to a recall, for a question that needs a leap', async () => {
    const ctx = await createRuntimeHost(await makeTempDbPath())
    try {
      const agent = stubAgent(await nextTestSession(ctx))
      await ctx.memoryStore.storeEpisode({ content: "The user's landlord is Mr. Thapa, phone 9800000017." })
      await ctx.memoryStore.storeEpisode({ content: 'Superuser rights are needed on Karnali.' })
      const recall = async (args: object): Promise<string> => (await executeToolCall(ctx, 'call-leap', 'memory_recall', args as never, agent))
        .content.map(block => block.type === 'text' ? block.text : '').join('')
      const leap = await recall({ query: 'leaking pipe plumber' })
      expect(leap).toContain('Also known about the person')
      expect(leap).toContain('Mr. Thapa')
      expect(leap).not.toContain('Karnali')
      // What was found is not listed twice.
      expect((await recall({ query: 'landlord Thapa' })).match(/Mr\. Thapa/gu)).toHaveLength(1)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('keeps what always holds for the person in the digest, however many notes rank higher', async () => {
    const ctx = await createRuntimeHost(await makeTempDbPath())
    try {
      await ctx.memoryStore.storeEpisode({ content: 'The user cannot eat gluten.', importance: 0.6 })
      for (let index = 0; index < 60; index++) await ctx.memoryStore.storeEpisode({ content: `Colleague ${String(index)} sits on floor ${String(index % 5)}.`, importance: 0.95 })
      const digest = await ctx.memoryStore.getSessionDigest('digest-of-many')
      expect(digest).toContain('cannot eat gluten')
      expect(digest.match(/Colleague/gu)).toHaveLength(10)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('keeps coming dates out of what always holds, and passed ones out of the prompt', async () => {
    const ctx = await createRuntimeHost(await makeTempDbPath())
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2027, 2, 1, 12) })
    try {
      const agent = stubAgent(await nextTestSession(ctx))
      const call = (name: string, args: Record<string, unknown>) => executeToolCall(ctx, 'call-until', name, args, agent)
      const text = (result: ToolExecutionResult): string => result.content.map(block => block.type === 'text' ? block.text : '').join('')
      await ctx.memoryStore.storeEpisode({ content: 'The person is allergic to peanuts.', tags: ['preference'], importance: 0.9 })
      for (let day = 1; day <= 29; day++) {
        vi.setSystemTime(new Date(2027, 2, 1, 12, day))
        await call('memory_store', {
          kind: 'episode', content: `The person has a visit number ${String(day)} in February.`, importance: 0.9, until: '2027-02-28',
        })
      }
      await call('memory_store', {
        kind: 'episode', content: 'The person has a dentist appointment today.', importance: 0.9, until: '2027-03-01',
      })
      const digest = await ctx.memoryStore.getSessionDigest('dated')
      const [person = '', others = ''] = digest.split('### Key Facts')
      expect(person).toContain('allergic to peanuts')
      expect(person).not.toContain('dentist')
      expect(others).toContain('dentist appointment today')
      expect(digest).not.toContain('visit number')
      expect((await ctx.memoryStore.aboutPerson(12, new Set())).map(fact => fact.content).toSorted())
        .toEqual(['The person has a dentist appointment today.', 'The person is allergic to peanuts.'])
      // When the last visit was can still be asked.
      expect((await ctx.memoryStore.recallEpisodes('visit number 7'))[0]?.memory.content).toContain('visit number 7 ')
      expect(text(await call('memory_store', { kind: 'episode', content: 'An exam.', until: '5 March' }))).toContain('YYYY-MM-DD')
      expect(text(await call('memory_store', { kind: 'episode', content: 'A cat.', until: '' }))).toContain('Stored')
    } finally {
      vi.useRealTimers()
      await ctx.fiber.dispose()
    }
  })

  it('finds playbooks by telling whole words, and shows only the first with their steps', async () => {
    const ctx = await createRuntimeHost(await makeTempDbPath())
    try {
      const agent = stubAgent(await nextTestSession(ctx))
      const sequence = `desktop_sequence ${JSON.stringify({ steps: Array.from({ length: 20 }, () => (
        { action: 'element', element_action: 'click', name: 'Entry' })) })}`
      for (let index = 0; index < 200; index++) {
        const id = String(index)
        await ctx.memoryStore.upsertPlaybook(index < 40
          ? { name: `window-${id}`, trigger: `When filling the ledger form ${id}`, steps: [sequence, sequence] }
          : {
            name: `chore-${id}`, trigger: `When it is about the chore ${id} and what to do for it`,
            steps: ['Rename the thing', `tool${id}.js --mode-${id}`],
          })
      }
      await ctx.memoryStore.upsertPlaybook({ name: 'print-invoices', trigger: 'When printing invoices', steps: ['Use tray 2'] })
      const names = async (query: string, limit = 10): Promise<string[]> =>
        (await ctx.memoryStore.listPlaybooks({ query, limit })).map(playbook => playbook.name)
      // Neither the argument key "name" nor a part of "rename" is the word asked for.
      expect(await names('landlord name')).toEqual([])
      expect(await names('what is it that I should do about the invoice')).toEqual(['print-invoices'])
      // What a task did finds the lesson whose steps hold it.
      expect((await names('Tidy up bash {"command":"node tool77.js --mode-77"} -> ok', 40))[0]).toBe('chore-77')
      expect((await names('window-7'))[0]).toBe('window-7')

      const recall = async (query: string): Promise<string> => (await executeToolCall(ctx, 'call-books', 'memory_recall', { query }, agent))
        .content.map(block => block.type === 'text' ? block.text : '').join('')
      const many = await recall('ledger form')
      expect(many.match(/- \*\*window-/gu)).toHaveLength(10)
      expect(many.match(/desktop_sequence/gu)).toHaveLength(6)
      expect(many.length).toBeLessThan(6 * sequence.length + 1_500)
      expect(many).toContain('recall it by its name')
      const one = await recall('window-39')
      expect(one.indexOf('**window-39**')).toBeLessThan(one.indexOf('desktop_sequence'))
      expect(one.indexOf('desktop_sequence')).toBeGreaterThan(0)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('keeps room in a full digest for playbooks and other facts', async () => {
    const ctx = await createRuntimeHost(await makeTempDbPath())
    try {
      for (let index = 0; index < 40; index++) {
        await ctx.memoryStore.storeEpisode({
          content: `The user prefers way ${String(index)} ${'of doing it '.repeat(14)}`, tags: ['preference'], importance: 0.9,
        })
      }
      await ctx.memoryStore.storeEpisode({ content: 'The build server is called Karnali.', importance: 0.8 })
      for (let index = 0; index < 8; index++) {
        const name = `general-${String(index)}`
        await ctx.memoryStore.upsertPlaybook({ name, trigger: 'When something happens '.repeat(6), steps: ['do it'] })
        await ctx.memoryStore.recordPlaybookOutcome(name, true)
      }
      await ctx.memoryStore.upsertPlaybook({
        name: 'shop-deploy', domain: 'folder:/work/shop', trigger: 'When deploying the shop', steps: ['./deploy.sh --two-phase'],
      })
      const digest = await ctx.memoryStore.getSessionDigest('full-digest', '/work/shop')
      expect(digest.length).toBeLessThanOrEqual(3_600)
      const places = ['### The person', 'The user prefers way', 'Karnali', 'shop-deploy', 'Steps: ./deploy.sh --two-phase', 'general-']
        .map(text => digest.indexOf(text))
      expect(places).not.toContain(-1)
      expect(places).toEqual(places.toSorted((a, b) => a - b))
      // What always holds still takes the most room.
      expect(digest.match(/The user prefers way/gu)?.length).toBeGreaterThanOrEqual(7)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('keeps the tags and importance of a fact that is stored again without them', async () => {
    const ctx = await createRuntimeHost(await makeTempDbPath())
    try {
      const content = 'Two spaces of indentation'
      const first = await ctx.memoryStore.storeEpisode({ content, tags: ['preference'], importance: 0.9 })
      expect(await ctx.memoryStore.storeEpisode({ content })).toMatchObject({ id: first.id, tags: ['preference'], importance: 0.9 })
      expect(await ctx.memoryStore.storeEpisode({ content, tags: ['code'], importance: 0.95 }))
        .toMatchObject({ tags: ['code', 'preference'], importance: 0.95 })
      expect(await ctx.memoryStore.preferences()).toHaveLength(1)
      // Naming the fact by its id still replaces it.
      expect(await ctx.memoryStore.storeEpisode({ id: first.id, content, tags: ['code'], importance: 0.2 }))
        .toMatchObject({ tags: ['code'], importance: 0.2 })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('keeps one copy of a fact and names the older one that a new fact may replace', async () => {
    const ctx = await createRuntimeHost(await makeTempDbPath())
    try {
      const agent = stubAgent(await nextTestSession(ctx))
      const store = async (content: string): Promise<string> => {
        const result = await executeToolCall(ctx, 'call-alike', 'memory_store', { kind: 'episode', content }, agent)
        return result.content.map(block => block.type === 'text' ? block.text : '').join('')
      }
      const old = await ctx.memoryStore.storeEpisode({ content: 'The chemistry exam is on 5 March 2027.' })
      await ctx.memoryStore.storeEpisode({ content: 'The chemistry teacher is called Bina.' })
      const first = await store('The chemistry exam is on 19 March 2027.')
      expect(first).toContain(`- ${old.id}: The chemistry exam is on 5 March 2027.`)
      expect(first).not.toContain('Bina')
      expect(await store('The chemistry exam is on 19 March 2027.')).toBe(first)
      expect(await ctx.memoryStore.recallEpisodes('chemistry exam March')).toHaveLength(3)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('forgets a fact for good and lets a new fact take the place of the one it corrects', async () => {
    const dbPath = await makeTempDbPath()
    const ctx = await createRuntimeHost(dbPath)
    try {
      const agent = stubAgent(await nextTestSession(ctx))
      const call = async (args: Record<string, unknown>): Promise<string> => {
        const result = await executeToolCall(ctx, 'call-forget', 'memory_store', args, agent)
        return result.content.map(block => block.type === 'text' ? block.text : '').join('')
      }
      const sister = await ctx.memoryStore.storeEpisode({ content: 'The sister is called Sunita-Quillfeather.', tags: ['family'] })
      const exam = await ctx.memoryStore.storeEpisode({ content: 'The exam is on 5 March.' })
      await ctx.memoryStore.upsertPlaybook({ name: 'old-way', trigger: 'when deploying', steps: ['push'] })

      expect(await call({ kind: 'forget', ids: [sister.id, 'old-way', 'nothing'] })).toBe(`Removed for good: ${sister.id}, old-way. Not stored: nothing.`)
      expect(await ctx.memoryStore.recallEpisodes('sister Sunita-Quillfeather')).toEqual([])
      expect(await ctx.memoryStore.getPlaybook('old-way')).toBeUndefined()
      for (const file of [dbPath, `${dbPath}-wal`]) expect((await readFile(file)).toString('latin1').toLowerCase()).not.toContain('quillfeather')

      expect(await call({ kind: 'episode', content: 'The exam is on 19 March.', ids: [exam.id] })).toContain(`Removed for good: ${exam.id}.`)
      expect((await ctx.memoryStore.recallEpisodes('exam March')).map(hit => hit.memory.content)).toEqual(['The exam is on 19 March.'])
      expect(await call({ kind: 'forget' })).toContain('ids is required')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('stores a fact via memory_store in Session A and recalls it via memory_recall (FTS5) in Session B', async () => {
    const dbPath = await makeTempDbPath()
    const ctx = await createRuntimeHost(dbPath)
    try {
      const sessionA = await nextTestSession(ctx)
      const sessionB = await nextTestSession(ctx)
      const agentA = stubAgent(sessionA)
      const agentB = stubAgent(sessionB)

      const storeResult = await executeToolCall(
        ctx,
        'call-store-a',
        'memory_store',
        {
          kind: 'episode',
          content: 'Staging deploys must target port 8443 with TLS enabled.',
          tags: ['deploy', 'staging'],
          importance: 0.9,
        },
        agentA,
      )

      expect(storeResult.isError).toBe(false)
      if (storeResult.isError) throw new Error('expected successful memory_store')
      if (typeof storeResult.value !== 'object' || storeResult.value === null || Array.isArray(storeResult.value)) {
        throw new Error('expected JSON object from memory_store')
      }
      expect(storeResult.value['kind']).toBe('episode')
      const storedId = storeResult.value['id']
      expect(typeof storedId).toBe('string')
      if (typeof storedId !== 'string') throw new Error('expected string episode id')
      expect(storedId.length).toBeGreaterThan(0)

      const recallResult = await executeToolCall(
        ctx,
        'call-recall-b',
        'memory_recall',
        {
          query: 'staging port 8443',
          kind: 'episode',
        },
        agentB,
      )

      expect(recallResult.isError).toBe(false)
      if (recallResult.isError) throw new Error('expected successful memory_recall')
      if (typeof recallResult.value !== 'object' || recallResult.value === null || Array.isArray(recallResult.value)) {
        throw new Error('expected JSON object from memory_recall')
      }
      const episodes = recallResult.value['episodes']
      const playbooks = recallResult.value['playbooks']
      if (!Array.isArray(episodes) || !Array.isArray(playbooks)) {
        throw new Error('expected episodes and playbooks arrays')
      }
      expect(episodes).toHaveLength(1)
      const hit = episodes[0]
      if (typeof hit !== 'object' || hit === null || Array.isArray(hit)) {
        throw new Error('expected recalled episode object')
      }
      expect(hit['id']).toBe(storedId)
      expect(hit['content']).toContain('port 8443')
      expect(hit['tags']).toEqual(['deploy', 'staging'])
      expect(typeof hit['score']).toBe('number')
      expect(Number(hit['score'])).toBeGreaterThan(0)
      expect(playbooks).toEqual([])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('keeps Session B fixed digest stable across mid-session writes while Session C sees new facts', async () => {
    const dbPath = await makeTempDbPath()
    const ctx = await createRuntimeHost(dbPath)
    try {
      const sessionA = await nextTestSession(ctx)
      const sessionB = await nextTestSession(ctx)
      const sessionC = await nextTestSession(ctx)

      await ctx.memoryStore.storeEpisode({
        content: 'Repository uses pnpm workspaces and Node 24.',
        tags: ['tooling'],
        sessionId: sessionA.id,
        importance: 0.85,
      })

      // Turn 1 of Session B assembles the prompt and commits system updates.
      const assemblyB1 = await ctx.systemPrompt.assemble({ session: sessionB })
      const digestSectionB1 = assemblyB1.sections.find(section => section.name === MEMORY_DIGEST_SECTION)
      expect(digestSectionB1).toBeDefined()
      if (digestSectionB1 === undefined) throw new Error('expected digest section in Session B turn 1')
      expect(digestSectionB1.text).toContain('pnpm workspaces and Node 24')
      expect(digestSectionB1.interpolate).toBe(false)

      const updatesB1 = assemblyB1.systemUpdates(false)
      expect(updatesB1.length).toBeGreaterThan(0)
      for (const update of updatesB1) {
        sessionB.append('system/message', { turn: 1, step: 1, message: update.message }, update.intent)
      }

      // Mid-Session B: store a brand new fact (including template-like braces to verify interpolate: false).
      await ctx.memoryStore.storeEpisode({
        content: 'Release branch hotfix tag format is {{release_tag}}.',
        tags: ['release'],
        sessionId: sessionB.id,
        importance: 0.95,
      })

      // Turn 2 of Session B: digest MUST stay byte-identical and produce zero system prompt updates.
      const assemblyB2 = await ctx.systemPrompt.assemble({ session: sessionB })
      const digestSectionB2 = assemblyB2.sections.find(section => section.name === MEMORY_DIGEST_SECTION)
      expect(digestSectionB2).toBeDefined()
      if (digestSectionB2 === undefined) throw new Error('expected digest section in Session B turn 2')
      expect(digestSectionB2.text).toBe(digestSectionB1.text)
      expect(digestSectionB2.text).not.toContain('hotfix tag format')
      expect(assemblyB2.systemUpdates(false)).toEqual([])

      // Session C starts fresh and sees BOTH facts in its initial digest.
      const assemblyC = await ctx.systemPrompt.assemble({ session: sessionC })
      const digestSectionC = assemblyC.sections.find(section => section.name === MEMORY_DIGEST_SECTION)
      expect(digestSectionC).toBeDefined()
      if (digestSectionC === undefined) throw new Error('expected digest section in Session C')
      expect(digestSectionC.text).toContain('pnpm workspaces and Node 24')
      expect(digestSectionC.text).toContain('{{release_tag}}')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('persists procedural playbooks and outcome counts across SQLite restarts', async () => {
    const dbPath = await makeTempDbPath()

    const ctx1 = await createRuntimeHost(dbPath)
    try {
      const created = await ctx1.memoryStore.upsertPlaybook({
        name: 'clean-windows-temp',
        domain: 'testing',
        trigger: 'When Vitest fails with EPERM on Windows temp paths',
        steps: ['Set TEMP and TMP to a user-owned directory', 'Re-run targeted vitest suite'],
      })
      expect(created.successCount).toBe(0)
      expect(created.failureCount).toBe(0)

      await ctx1.memoryStore.recordPlaybookOutcome('clean-windows-temp', true)
      await ctx1.memoryStore.recordPlaybookOutcome('clean-windows-temp', true)
      const afterFail = await ctx1.memoryStore.recordPlaybookOutcome('clean-windows-temp', false)
      expect(afterFail.successCount).toBe(2)
      expect(afterFail.failureCount).toBe(1)
      expect(afterFail.lastUsedAt).toBeTypeOf('number')

      // Updating playbook content must preserve historical outcome counts.
      const updated = await ctx1.memoryStore.upsertPlaybook({
        name: 'clean-windows-temp',
        domain: 'testing',
        trigger: 'When Vitest fails with EPERM on Windows temp directories',
        steps: ['Create user-writable temp folder', 'Export TEMP and TMP', 'Re-run vitest'],
      })
      expect(updated.successCount).toBe(2)
      expect(updated.failureCount).toBe(1)
    } finally {
      await ctx1.fiber.dispose()
    }

    // Re-open the same SQLite database in a fresh Cordis host.
    const ctx2 = await createRuntimeHost(dbPath)
    try {
      const reloaded = await ctx2.memoryStore.getPlaybook('clean-windows-temp')
      expect(reloaded).toBeDefined()
      if (reloaded === undefined) throw new Error('expected persisted playbook')
      expect(reloaded.successCount).toBe(2)
      expect(reloaded.failureCount).toBe(1)
      expect(reloaded.steps).toHaveLength(3)

      // Increment outcome via the model-facing memory_store tool.
      const outcomeRes = await executeToolCall(
        ctx2,
        'call-outcome-1',
        'memory_store',
        { kind: 'outcome', name: 'clean-windows-temp', succeeded: true },
      )
      expect(outcomeRes.isError).toBe(false)
      if (!outcomeRes.isError) {
        expect((outcomeRes.value as { successCount: number }).successCount).toBe(3)
      }

      const listed = await ctx2.memoryStore.listPlaybooks({ domain: 'testing', query: 'Vitest EPERM' })
      expect(listed).toHaveLength(1)
      expect(listed[0]?.successCount).toBe(3)
    } finally {
      await ctx2.fiber.dispose()
    }
  })

  it('keeps vector mode off by default and blends cosine similarity when enabled with an embedder', async () => {
    const dbPathDefault = await makeTempDbPath('default-vec.sqlite')
    const ctxDefault = await createRuntimeHost(dbPathDefault)
    try {
      expect(ctxDefault.memoryStore.vectorsEnabled).toBe(false)
      const spyEmbedder = vi.fn(() => [1, 0, 0])
      ctxDefault.memoryStore.setEmbedder(spyEmbedder)

      await ctxDefault.memoryStore.storeEpisode({
        content: 'Database migrations run before server boot.',
        tags: ['db'],
      })
      const hits = await ctxDefault.memoryStore.recallEpisodes('database migrations')
      expect(spyEmbedder).not.toHaveBeenCalled()
      expect(hits).toHaveLength(1)
      expect(hits[0]?.vectorScore).toBeUndefined()
    } finally {
      await ctxDefault.fiber.dispose()
    }

    const dbPathVec = await makeTempDbPath('enabled-vec.sqlite')
    const ctxVec = await createRuntimeHost(dbPathVec, { vectors: true, vectorWeight: 0.7 })
    try {
      expect(ctxVec.memoryStore.vectorsEnabled).toBe(true)
      const embedder = vi.fn((text: string): number[] => {
        const lower = text.toLowerCase()
        if (lower.includes('canine') || lower.includes('dog')) return [1, 0, 0]
        if (lower.includes('feline') || lower.includes('cat')) return [0, 1, 0]
        return [0, 0, 1]
      })
      ctxVec.memoryStore.setEmbedder(embedder)

      await ctxVec.memoryStore.storeEpisode({
        content: 'The office canine loves peanut butter treats.',
        tags: ['pets'],
      })
      await ctxVec.memoryStore.storeEpisode({
        content: 'The office feline naps on the warm router.',
        tags: ['pets'],
      })

      // Query has zero lexical overlap with "canine", so vector recall must surface it first.
      const hits = await ctxVec.memoryStore.recallEpisodes('dog')
      expect(embedder).toHaveBeenCalled()
      expect(hits.length).toBeGreaterThanOrEqual(2)
      expect(hits[0]?.memory.content).toContain('canine')
      expect(hits[0]?.vectorScore).toBeCloseTo(1, 5)
      expect(hits[0]?.score ?? 0).toBeGreaterThan(hits[1]?.score ?? 1)
    } finally {
      await ctxVec.fiber.dispose()
    }
  })

  it('handles FTS5 punctuation safely, compacts low-importance rows, and emits typed errors', async () => {
    const dbPath = await makeTempDbPath()
    const ctx = await createRuntimeHost(dbPath)
    try {
      const ep1 = await ctx.memoryStore.storeEpisode({ content: 'Keep high-priority SLA: 99.95%', importance: 0.9 })
      const ep2 = await ctx.memoryStore.storeEpisode({ content: 'Temporary scratch note "foo-bar/baz"', importance: 0.1 })
      await ctx.memoryStore.storeEpisode({ content: 'Another low-priority note', importance: 0.2 })

      // Punctuation / FTS5 operators in query must not throw syntax errors.
      const hits = await ctx.memoryStore.recallEpisodes('"foo-bar/baz": (test*) ^ 99.95%')
      expect(hits.length).toBeGreaterThanOrEqual(1)

      const compacted = await ctx.memoryStore.compactEpisodes({ maxEntries: 1 })
      expect(compacted.deletedCount).toBe(2)
      expect(compacted.remainingCount).toBe(1)

      // Highest importance entry survives compaction; deleted entry is gone from FTS5 too.
      const remaining = await ctx.memoryStore.recallEpisodes('SLA')
      expect(remaining.map(h => h.memory.id)).toEqual([ep1.id])
      const gone = await ctx.memoryStore.recallEpisodes('scratch')
      expect(gone).toEqual([])
      expect(await ctx.memoryStore.deleteEpisode(ep2.id)).toBe(false)

      // Missing playbook throws typed MemoryStoreError with MEMORY_NOT_FOUND.
      await expect(ctx.memoryStore.recordPlaybookOutcome('nonexistent', true))
        .rejects.toMatchObject({ name: 'MemoryStoreError', code: 'MEMORY_NOT_FOUND' })
      try {
        await ctx.memoryStore.storeEpisode({ content: '   ' })
        expect.unreachable('should reject blank content')
      } catch (error) {
        expect(error).toBeInstanceOf(MemoryStoreError)
        expect((error as MemoryStoreError).code).toBe('MEMORY_INVALID_ARGUMENT')
      }

      // Invalid tool args fail with ToolArgsError (INVALID_ARGS).
      const badTool = await executeToolCall(
        ctx,
        'call-bad-args',
        'memory_store',
        { kind: 'episode' },
      )
      expect(badTool.isError).toBe(true)
      if (badTool.isError) {
        const info = badTool.error.info as { readonly name?: string; readonly code?: string } | undefined
        expect(info?.name).toBe('ToolArgsError')
        expect(info?.code).toBe('INVALID_ARGS')
      }
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('uses lazy node:sqlite import with zero top-level runtime import and handles FTS5 edge-case queries', async () => {
    // Verify no top-level runtime import of node:sqlite in src/index.ts.
    const indexSource = await readFile(join(import.meta.dirname, '..', 'src', 'index.ts'), 'utf8')
    expect(indexSource).not.toMatch(/^\s*import\s+(?!type\b)[^;\n]*['"]node:sqlite['"]/mu)
    expect(indexSource).toMatch(/await\s+import\(['"]node:sqlite['"]\)/u)

    const dbPath = await makeTempDbPath()
    const ctx = await createRuntimeHost(dbPath)
    try {
      await ctx.memoryStore.storeEpisode({
        content: 'Caf\u00e9 deployment guide AND NOT OR NEAR (v2): alpha-beta* "quoted"',
        tags: ['unicode', 'ops'],
        importance: 0.8,
      })
      await ctx.memoryStore.storeEpisode({
        content: 'Cjk note \u6d4b\u8bd5\u8bb0\u5fc6 for regional failover',
        tags: ['failover'],
        importance: 0.7,
      })

      // Special characters, FTS5 boolean keywords, empty/whitespace, punctuation-only, unicode NFD, and huge queries.
      const specialQueries = [
        'AND OR NOT NEAR',
        '"unterminated quote',
        'col:value (a) -b *c ^d',
        '',
        '   \t\n  ',
        '--- *** ::: () ""',
        'cafe\u0301 deployment',
        '\u6d4b\u8bd5\u8bb0\u5fc6',
        Array.from({ length: 150 }, (_, i) => `token${i}`).join(' '),
      ]
      for (const query of specialQueries) {
        const hits = await ctx.memoryStore.recallEpisodes(query)
        expect(Array.isArray(hits)).toBe(true)
      }

      // NFD "cafe\u0301" normalizes to NFC and matches stored NFC "caf\u00e9".
      const nfdHits = await ctx.memoryStore.recallEpisodes('caf\u0065\u0301')
      expect(nfdHits).toHaveLength(1)
      expect(nfdHits[0]?.memory.content).toContain('Caf\u00e9')

      // Excessively long queries are bounded in buildFts5Query to protect FTS5 expression depth.
      const hugeFts = buildFts5Query(Array.from({ length: 120 }, (_, i) => `term${i}`).join(' '))
      expect(hugeFts).toBeDefined()
      expect((hugeFts ?? '').split(' OR ').length).toBeLessThanOrEqual(64)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('keeps FTS5 triggers synchronized across episode update, delete, and compaction', async () => {
    const dbPath = await makeTempDbPath()
    const ctx = await createRuntimeHost(dbPath)
    try {
      const created = await ctx.memoryStore.storeEpisode({
        id: 'ep-sync-1',
        content: 'Legacy alpha token must be rotated',
        tags: ['legacy'],
        importance: 0.6,
      })
      expect((await ctx.memoryStore.recallEpisodes('legacy alpha')).map(h => h.memory.id)).toEqual([created.id])

      // Upsert with same id replaces content and tags; FTS5 trigger must remove old terms and index new terms.
      await ctx.memoryStore.storeEpisode({
        id: 'ep-sync-1',
        content: 'Modern omega credential rotation policy',
        tags: ['modern'],
        importance: 0.9,
      })
      expect(await ctx.memoryStore.recallEpisodes('legacy alpha')).toEqual([])
      expect((await ctx.memoryStore.recallEpisodes('modern omega')).map(h => h.memory.id)).toEqual([created.id])

      // Delete removes from both base table and FTS5.
      expect(await ctx.memoryStore.deleteEpisode(created.id)).toBe(true)
      expect(await ctx.memoryStore.recallEpisodes('modern omega')).toEqual([])

      // Scoped compaction removes only matching scope and syncs FTS5.
      await ctx.memoryStore.storeEpisode({ content: 'Scope A low note zebra', scope: 'scope-a', importance: 0.1 })
      await ctx.memoryStore.storeEpisode({ content: 'Scope A high note lion', scope: 'scope-a', importance: 0.9 })
      await ctx.memoryStore.storeEpisode({ content: 'Scope B low note giraffe', scope: 'scope-b', importance: 0.1 })
      const compactRes = await ctx.memoryStore.compactEpisodes({ maxEntries: 1, scope: 'scope-a' })
      expect(compactRes).toEqual({ deletedCount: 1, remainingCount: 1 })
      expect(await ctx.memoryStore.recallEpisodes('zebra')).toEqual([])
      expect(await ctx.memoryStore.recallEpisodes('lion')).toHaveLength(1)
      expect(await ctx.memoryStore.recallEpisodes('giraffe')).toHaveLength(1)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('handles vector cosine edge cases (zero magnitude, NaN/Infinity, overflow, dimension mismatch)', async () => {
    expect(normalizedCosineSimilarity([0, 0, 0], [1, 0, 0])).toBeUndefined()
    expect(normalizedCosineSimilarity([1, 0], [1, 0, 0])).toBeUndefined()
    expect(normalizedCosineSimilarity([], [])).toBeUndefined()
    expect(normalizedCosineSimilarity([Number.NaN, 1], [1, 0])).toBeUndefined()
    expect(normalizedCosineSimilarity([Number.POSITIVE_INFINITY, 0], [1, 0])).toBeUndefined()
    expect(normalizedCosineSimilarity([1e200, 1e200], [1e200, 1e200])).toBeUndefined()
    expect(normalizedCosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1, 6)
    expect(normalizedCosineSimilarity([1, 0], [-1, 0])).toBeCloseTo(0, 6)

    const dbPath = await makeTempDbPath()
    const ctx = await createRuntimeHost(dbPath, { vectors: true })
    try {
      // Zero-magnitude and mismatched-dimension stored vectors must never break recall or produce NaN.
      await ctx.memoryStore.storeEpisode({ content: 'Zero vector episode', embedding: [0, 0, 0] })
      await ctx.memoryStore.storeEpisode({ content: 'Wrong dim episode', embedding: [1, 0] })
      await ctx.memoryStore.storeEpisode({ content: 'Valid vector episode', embedding: [1, 0, 0] })

      const hits = await ctx.memoryStore.recallEpisodes('episode', { embedding: [1, 0, 0] })
      expect(hits).toHaveLength(3)
      for (const hit of hits) {
        expect(Number.isFinite(hit.score)).toBe(true)
      }
      expect(hits[0]?.memory.content).toBe('Valid vector episode')
      expect(hits[0]?.vectorScore).toBeCloseTo(1, 5)

      await expect(ctx.memoryStore.storeEpisode({ content: 'Bad NaN', embedding: [Number.NaN, 1] }))
        .rejects.toMatchObject({ name: 'MemoryStoreError', code: 'MEMORY_VECTOR_INVALID' })
      await expect(ctx.memoryStore.storeEpisode({ content: 'Bad Inf', embedding: [Number.POSITIVE_INFINITY] }))
        .rejects.toMatchObject({ name: 'MemoryStoreError', code: 'MEMORY_VECTOR_INVALID' })
      await expect(ctx.memoryStore.recallEpisodes('test', { minImportance: Number.NaN }))
        .rejects.toMatchObject({ name: 'MemoryStoreError', code: 'MEMORY_INVALID_ARGUMENT' })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('keeps Session digest stable across concurrent calls, mid-session tool writes, and enforces tight char budgets', async () => {
    const dbPath = await makeTempDbPath()
    const ctx = await createRuntimeHost(dbPath, { digestMaxChars: 300 })
    try {
      await ctx.memoryStore.storeEpisode({ content: 'Initial stable fact for cache test', importance: 0.9 })
      const session = await nextTestSession(ctx)
      const agent = stubAgent(session)

      // Concurrent initial digest calls return the exact same string.
      const [d1, d2] = await Promise.all([
        ctx.memoryStore.getSessionDigest(session.id),
        ctx.memoryStore.getSessionDigest(session.id),
      ])
      expect(d1).toBe(d2)
      expect(d1).toContain('Initial stable fact')

      // Mid-session memory_store tool call must NOT alter the cached Session digest.
      const storeRes = await executeToolCall(
        ctx,
        'call-mid-session',
        'memory_store',
        { kind: 'episode', content: 'Mid-session fact should not mutate prompt', importance: 1.0 },
        agent,
      )
      expect(storeRes.isError).toBe(false)

      const d3 = await ctx.memoryStore.getSessionDigest(session.id)
      expect(d3).toBe(d1)
      expect(d3).not.toContain('Mid-session fact')

      // Whitespace-only steps in memory_store playbook fail with ToolArgsError (INVALID_ARGS).
      const blankSteps = await executeToolCall(
        ctx,
        'call-blank-steps',
        'memory_store',
        { kind: 'playbook', name: 'bad-pb', trigger: 'when bad', steps: ['   ', ''] },
      )
      expect(blankSteps.isError).toBe(true)
      if (blankSteps.isError) {
        const info = blankSteps.error.info as { readonly name?: string; readonly code?: string } | undefined
        expect(info?.name).toBe('ToolArgsError')
        expect(info?.code).toBe('INVALID_ARGS')
      }

      // Hard character limit respected even for tiny maxChars values.
      const ep = await ctx.memoryStore.storeEpisode({ content: 'Long content for truncation check' })
      expect(formatMemoryDigest([ep], [], 0)).toBe('')
      expect(formatMemoryDigest([ep], [], 20).length).toBeLessThanOrEqual(20)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('persists Session A facts and playbooks across two separate Host instances with fixed Session B digest and Session C pickup', async () => {
    const dbPath = await makeTempDbPath('cross-host.sqlite')
    const embedder = (text: string): number[] => {
      const lower = text.toLowerCase()
      if (lower.includes('kubernetes') || lower.includes('k8s') || lower.includes('pod')) return [1, 0, 0]
      if (lower.includes('postgres') || lower.includes('database')) return [0, 1, 0]
      return [0, 0, 1]
    }

    // Host 1: Session A stores episodic fact + procedural playbook via model tools.
    const host1 = await createRuntimeHost(dbPath, { vectors: true, vectorWeight: 0.6 })
    try {
      host1.memoryStore.setEmbedder(embedder)
      const sessionA = await nextTestSession(host1)
      const agentA = stubAgent(sessionA)

      const storeEp = await executeToolCall(
        host1,
        'host1-ep',
        'memory_store',
        {
          kind: 'episode',
          content: 'Production kubernetes pods require readinessProbe timeoutSeconds >= 10.',
          tags: ['infra', 'k8s'],
          importance: 0.95,
        },
        agentA,
      )
      expect(storeEp.isError).toBe(false)

      const storePb = await executeToolCall(
        host1,
        'host1-pb',
        'memory_store',
        {
          kind: 'playbook',
          name: 'rollout-restart',
          domain: 'ops',
          trigger: 'When canary pod readiness checks stall',
          steps: ['Inspect pod events', 'Verify readinessProbe timeout', 'Roll out restart'],
        },
        agentA,
      )
      expect(storePb.isError).toBe(false)
    } finally {
      await host1.fiber.dispose()
    }

    // Host 2: fresh Cordis host opened on the exact same on-disk SQLite DB.
    const host2 = await createRuntimeHost(dbPath, { vectors: true, vectorWeight: 0.6 })
    try {
      host2.memoryStore.setEmbedder(embedder)
      const sessionB = await nextTestSession(host2)
      const sessionC = await nextTestSession(host2)
      const agentB = stubAgent(sessionB)

      // Session B recalls via memory_recall (FTS5 + vector blend) across Host restart.
      const recallB = await executeToolCall(
        host2,
        'host2-recall-b',
        'memory_recall',
        { query: 'k8s readinessProbe' },
        agentB,
      )
      expect(recallB.isError).toBe(false)
      if (!recallB.isError) {
        const val = recallB.value as { episodes: Array<{ content: string }>; playbooks: Array<{ name: string }> }
        expect(val.episodes.some(e => e.content.includes('timeoutSeconds >= 10'))).toBe(true)
        expect(val.playbooks.some(p => p.name === 'rollout-restart')).toBe(true)
      }

      // Session B receives fixed prompt digest containing Session A's fact AND playbook.
      const asmB1 = await host2.systemPrompt.assemble({ session: sessionB })
      const digestB1 = asmB1.sections.find(s => s.name === MEMORY_DIGEST_SECTION)
      expect(digestB1).toBeDefined()
      expect(digestB1?.text).toContain('timeoutSeconds >= 10')
      expect(digestB1?.text).toContain('rollout-restart')
      for (const update of asmB1.systemUpdates(false)) {
        sessionB.append('system/message', { turn: 1, step: 1, message: update.message }, update.intent)
      }

      // Write new memory mid-Session B -> Session B digest MUST remain byte-identical (KV cache valid).
      const midStore = await executeToolCall(
        host2,
        'host2-mid-b',
        'memory_store',
        {
          kind: 'episode',
          content: 'Postgres connection pool max is 32 per worker.',
          tags: ['db'],
          importance: 0.99,
        },
        agentB,
      )
      expect(midStore.isError).toBe(false)

      const asmB2 = await host2.systemPrompt.assemble({ session: sessionB })
      const digestB2 = asmB2.sections.find(s => s.name === MEMORY_DIGEST_SECTION)
      expect(digestB2?.text).toBe(digestB1?.text)
      expect(digestB2?.text).not.toContain('Postgres connection pool')
      expect(asmB2.systemUpdates(false)).toEqual([])

      // Session C starts fresh on Host 2 and picks up the newly written memory.
      const asmC = await host2.systemPrompt.assemble({ session: sessionC })
      const digestC = asmC.sections.find(s => s.name === MEMORY_DIGEST_SECTION)
      expect(digestC?.text).toContain('timeoutSeconds >= 10')
      expect(digestC?.text).toContain('Postgres connection pool max is 32')
    } finally {
      await host2.fiber.dispose()
    }
  })

  it('handles 200-word queries, symmetric NFD/NFC unicode, SQL tag filtering beyond 40 rows, stale embedding invalidation, and access counts', async () => {
    const dbPath = await makeTempDbPath('edge-cases.sqlite')
    const ctx = await createRuntimeHost(dbPath)
    try {
      // Store NFD text and recall with NFC query (symmetric Unicode normalization).
      await ctx.memoryStore.storeEpisode({
        id: 'nfd-ep',
        content: 'Re\u0301sume\u0301 parsing pipeline for cafe\u0301 menus',
        tags: ['cafe\u0301'],
        importance: 0.8,
      })
      const nfcHits = await ctx.memoryStore.recallEpisodes('r\u00e9sum\u00e9 caf\u00e9', { tags: ['caf\u00e9'] })
      expect(nfcHits).toHaveLength(1)
      expect(nfcHits[0]?.memory.id).toBe('nfd-ep')
      expect(nfcHits[0]?.memory.accessCount).toBe(1)

      // 200-word query + nasty FTS5 syntax strings never throw.
      const twoHundredWords = Array.from({ length: 200 }, (_, i) => `word${i}`).join(' ')
      for (const nasty of ['"unclosed', 'a:b', 'NOT OR AND', '***', '---', '(foo)', twoHundredWords]) {
        const res = await ctx.memoryStore.recallEpisodes(nasty)
        expect(Array.isArray(res)).toBe(true)
      }

      // SQL tag filtering finds a low-importance tagged row even behind 50 higher-importance untagged matches.
      for (let i = 0; i < 50; i += 1) {
        await ctx.memoryStore.storeEpisode({
          content: `Common needle event number ${i}`,
          tags: ['noise'],
          importance: 0.9,
        })
      }
      const target = await ctx.memoryStore.storeEpisode({
        content: 'Common needle rare tagged row',
        tags: ['needle-special'],
        importance: 0.1,
      })
      const taggedHits = await ctx.memoryStore.recallEpisodes('common needle', {
        tags: ['needle-special'],
        limit: 5,
      })
      expect(taggedHits.map(h => h.memory.id)).toEqual([target.id])

      // Updating content without a new embedding clears the stale embedding from the previous text.
      await ctx.memoryStore.storeEpisode({
        id: 'vec-stale',
        content: 'Old topic alpha',
        embedding: [1, 0, 0],
      })
      const updated = await ctx.memoryStore.storeEpisode({
        id: 'vec-stale',
        content: 'Completely different topic beta',
      })
      expect(updated.embedding).toBeUndefined()
    } finally {
      await ctx.fiber.dispose()
    }
  })
})

describe('memory-store learning loop', () => {
  it('tidies memory: merges duplicates and keeps the cap', async () => {
    const dbPath = await makeTempDbPath()
    const ctx = await createRuntimeHost(dbPath, { tidyIntervalHours: 0, maxEpisodes: 2 })
    try {
      await ctx.memoryStore.storeEpisode({ content: 'The user prefers  Firefox.', tags: ['preference'], importance: 0.9 })
      await ctx.memoryStore.storeEpisode({ content: 'the user prefers firefox.', tags: ['preference'], importance: 0.4 })
      await ctx.memoryStore.storeEpisode({ content: 'Builds use pnpm.', tags: ['tooling'], importance: 0.8 })
      await ctx.memoryStore.storeEpisode({ content: 'A one-off note.', tags: ['misc'], importance: 0.1 })
      const result = await ctx.memoryStore.tidyMemory()
      expect(result).toEqual({ mergedDuplicates: 1, droppedStale: 1, remaining: 2 })
      const left = (await ctx.memoryStore.recallEpisodes('prefers firefox pnpm')).map(hit => hit.memory.content)
      expect(left).toContain('The user prefers  Firefox.')
      expect(left).not.toContain('the user prefers firefox.')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('tells every agent when to recall, store and score, retires failing playbooks, and keeps a released Session digest', async () => {
    const dbPath = await makeTempDbPath()
    const ctx = await createRuntimeHost(dbPath)
    try {
      const empty = await ctx.systemPrompt.assemble({ session: await nextTestSession(ctx) })
      const guidance = empty.sections.find(section => section.name === MEMORY_GUIDANCE_SECTION)
      expect(guidance?.text).toContain('# Learning from experience')
      expect(guidance?.text).toContain('memory_recall')

      await ctx.memoryStore.upsertPlaybook({
        name: 'pnpm-lock-conflict', trigger: 'pnpm install fails on a lock conflict', steps: ['pnpm install --no-frozen-lockfile'],
      })
      await ctx.memoryStore.upsertPlaybook({ name: 'flaky-retry', trigger: 'retry flaky network calls three times', steps: ['retry'] })
      await ctx.memoryStore.recordPlaybookOutcome('pnpm-lock-conflict', true)
      await ctx.memoryStore.recordPlaybookOutcome('flaky-retry', false)
      await ctx.memoryStore.recordPlaybookOutcome('flaky-retry', false)

      const session = await nextTestSession(ctx)
      const digest = await ctx.memoryStore.getSessionDigest(session.id)
      expect(digest).toContain('pnpm-lock-conflict')
      // Failed twice more than it worked: retired from the digest, still recallable.
      expect(digest).not.toContain('flaky-retry')
      expect(JSON.stringify(await ctx.memoryStore.recall('flaky network'))).toContain('flaky-retry')

      // A Session released for idleness and resumed reads the same digest, even after new memories.
      ctx.emit('session/disposed' as never, session as never)
      await ctx.memoryStore.storeEpisode({ content: 'A new fact stored after release.', sessionId: session.id })
      expect(await ctx.memoryStore.getSessionDigest(session.id)).toBe(digest)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('offers successful multi-step Live talk tasks as playbook candidates without duplicating stored ones', async () => {
    const dbPath = await makeTempDbPath()
    const ctx = await createRuntimeHost(dbPath)
    try {
      const injected: Array<{ sessionId: string; message: unknown }> = []
      ctx.provide('agents' as never, {
        get: (sessionId: string) => ({
          inject: (message: unknown) => { injected.push({ sessionId, message }) },
        }),
      } as never)

      // Invalid payloads are ignored safely.
      expect(formatPlaybookCandidateOffer(null)).toBeUndefined()
      expect(formatPlaybookCandidateOffer({ sessionId: 's-1', utterance: '   ' })).toBeUndefined()
      const recovered = formatPlaybookCandidateOffer({
        sessionId: 's-2',
        utterance: 'open Calculator',
        toolNames: ['desktop_open'],
        signals: ['recovered-after-error'],
        detail: 'Recovered after desktop_element failed: no window',
      })
      expect(recovered?.message).toContain('recovered after a failed step (Recovered after desktop_element failed: no window)')
      expect(recovered?.message).toContain("record that failure and its fix as the playbook's pitfall")
      expect(formatPlaybookCandidateOffer({ sessionId: 's-3', utterance: 'open Notepad' })?.message).not.toContain('recovered')

      // Emitting `live-talk/task-completed` stages a playbook candidate offer via `agent.inject`.
      ctx.emit('live-talk/task-completed' as never, {
        sessionId: 'live-session-1',
        kind: 'completed-multi-step',
        utterance: 'open YouTube and play a song',
        toolNames: ['chrome_navigate', 'desktop_click'],
      } as never)
      await vi.waitFor(() => { expect(injected).toHaveLength(1) })
      const firstText = (injected[0]?.message as { content: Array<{ text: string }> }).content[0]?.text ?? ''
      expect(injected[0]?.sessionId).toBe('live-session-1')
      expect(firstText).toContain(PLAYBOOK_OFFER_PREFIX)
      expect(firstText).toContain('open YouTube and play a song')
      expect(firstText).toContain('chrome_navigate, desktop_click')
      expect(firstText).toContain('memory_store')

      // Repeating the same task in the same Session does not nag again.
      const duplicate = await ctx.memoryStore.offerPlaybookCandidate({
        sessionId: 'live-session-1',
        utterance: 'open YouTube and play a song',
        toolNames: ['chrome_navigate', 'desktop_click'],
      })
      expect(duplicate).toBeUndefined()
      expect(injected).toHaveLength(1)

      // Once a matching playbook is stored, a new Session skips offering the same trigger.
      await ctx.memoryStore.upsertPlaybook({
        name: 'youtube-play-song',
        domain: 'voice',
        trigger: 'open YouTube and play a song',
        steps: ['Open YouTube', 'Search for the song', 'Click play'],
      })
      const alreadyKnown = await ctx.memoryStore.offerPlaybookCandidate({
        sessionId: 'live-session-2',
        utterance: 'open YouTube and play a song',
        toolNames: ['chrome_navigate', 'desktop_click'],
      })
      expect(alreadyKnown).toBeUndefined()
      expect(injected).toHaveLength(1)
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
