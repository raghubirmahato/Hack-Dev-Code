import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import type { Agent } from '@hackdevcode/dsh-agent'
import AgentLoop from '@hackdevcode/dsh-agent-loop'
import { mountAgentLoopTestDependencies, provideWorkingDirectoryFixture } from '@hackdevcode/dsh-agent-loop-testkit'
import { brandString } from '@hackdevcode/dsh-brand'
import LocalFileSystem from '@hackdevcode/dsh-fs-local'
import { createUserMessage } from '@hackdevcode/dsh-llm'
import type { GenerateOptions, StreamChunk } from '@hackdevcode/dsh-llm'
import MemoryStoreService from '@hackdevcode/dsh-memory-store'
import type { SessionId } from '@hackdevcode/dsh-session'
import BrainService, { DIGEST_SECTION, studiedDigest } from '../src/index.ts'
import { createAgentMessage, withResultDeliveryGuidance } from '../../../subagent/subagent/src/continuation-messages.ts'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'

const BOOK = `# Couplings
The Marn coupling needs the tessel lock to be held before it is opened. Otherwise the pump answers with code 88 and refuses commands for ten minutes. The lock is released by itself when the program ends or after one hour.
# Loops
Repetition is written with the word furrow. To leave a furrow before its end, write lift. To skip to the next round, write hop. A furrow without a condition runs until it is left by hand.`

/** Answers note requests by itself and everything else from the script. */
class StudyAdapter extends MockAdapter {
  readonly notes: GenerateOptions[] = []
  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    if (String(options.purpose) !== 'study-notes') {
      yield* super.stream(options)
      return
    }
    this.notes.push(options)
    yield { type: 'text-delta', index: 0, text: '{"0": ["How do I quit repeating?"], "1": ["How do I quit repeating?"]}' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

async function harness(script: StreamChunk[][]) {
  const folder = await mkdtemp(join(tmpdir(), 'dsh-brain-service-'))
  const ctx = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    await rm(folder, { recursive: true, force: true })
  })
  await writeFile(join(folder, 'handbook.md'), BOOK)
  await mountAgentLoopTestDependencies(ctx)
  if (ctx.get('workingDirectory') === undefined) provideWorkingDirectoryFixture(ctx, folder)
  await ctx.use(LocalFileSystem, { cwd: folder })
  await ctx.use(AgentLoop, {})
  const adapter = new StudyAdapter(script)
  ctx.llm.registerAdapter(['mock'], adapter)
  await ctx.use(MemoryStoreService, { dbPath: ':memory:', tidyIntervalHours: 0, learnFromTasks: false, learnPreferences: false })
  await ctx.use(BrainService, { dbPath: ':memory:', sleepHours: 0 })
  let made = 0
  const open = async (): Promise<Agent> => (await ctx.agents.create({
    sessionId: brandString<SessionId>(`brain-${String(++made)}`), agentOptions: { provider: 'mock', model: 'mock' },
  })).agent
  return { ctx, adapter, folder, open }
}

async function ask(agent: Agent, text: string): Promise<void> {
  agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
  await agent.whenIdle()
}

const sent = (request: GenerateOptions | undefined): string => JSON.stringify([request?.system, request?.messages])

it('studies a file with notes, then remembers it unasked in a later Session and strengthens what was used', async () => {
  const { ctx, adapter, open } = await harness([
    toolCallResponse('c1', 'study', { source: 'handbook.md', title: 'handbook.md', deep: true }), textResponse('Learned it.'),
    textResponse('Hold the tessel lock before you open the Marn coupling, or the pump answers with code 88 and refuses commands for ten minutes.'),
    textResponse('ok'),
  ])
  const first = await open()
  // Nothing was studied yet, so there is nothing to look into.
  expect(ctx.tools.get('knowledge')).toBeUndefined()
  await ask(first, 'Study the handbook')
  expect(ctx.tools.get('knowledge')).toBeDefined()
  expect(sent(adapter.requests[1])).toContain('Learned \\"handbook\\"')
  await ctx.brain.finishNotes(5_000)
  expect(adapter.notes).toHaveLength(1)
  // The notes join everyday words to the passage.
  expect((await ctx.brain.recall(['quit repeating'], 2)).length).toBe(2)

  const strength = async (): Promise<number> => (await ctx.brain.store.recall('Marn coupling', 1))[0]?.score ?? 0
  const before = await strength()
  const later = await open()
  await ask(later, 'What must be held before the Marn coupling is opened? My grandma asks.')
  const request = sent(adapter.requests[2])
  expect(request).toContain('## What you studied')
  expect(request).toContain('brought to mind')
  expect(request).toContain('tessel lock')
  await expect.poll(strength).toBeGreaterThan(before)
  // The person's own words lead to the passage from now on.
  await expect.poll(async () => (await ctx.brain.store.recall('opened beforehand grandma', 1)).length).toBeGreaterThan(0)
  // What was shown once in a Session is not repeated.
  await ask(later, 'Tell me again what must be held before the Marn coupling is opened.')
  expect(sent(adapter.requests[3]).split('brought to mind').length).toBe(2)
})

it('stays quiet on requests that have nothing to do with what was studied, and recalls stored facts that do', async () => {
  const { ctx, adapter, folder, open } = await harness([textResponse('ok'), textResponse('ok')])
  await ctx.brain.store.add({ id: 'x', kind: 'text', title: 'T', location: folder }, [{ heading: '', locator: '', text: BOOK, seq: 0 }])
  await ctx.memoryStore.storeEpisode({ content: 'Invoices for the bakery go to the folder Ledger.', importance: 0.2 })
  const agent = await open()
  await ask(agent, 'Please play some quiet music')
  expect(sent(adapter.requests[0])).not.toContain('brought to mind')
  await ask(agent, 'File the bakery invoices')
  expect(sent(adapter.requests[1])).toContain('You remember from earlier work')
})

it('gives a subagent the lessons that fit its task, once, and no facts', async () => {
  const { ctx, adapter, folder, open } = await harness(Array.from({ length: 4 }, () => textResponse('ok')))
  await ctx.memoryStore.upsertPlaybook({
    name: 'courier-letter', domain: `folder:${folder}`, trigger: 'When a letter goes out',
    steps: ['Set COURIER_MODE=signed and run: node courier.js letter.txt'],
  })
  // Shares its words only with what the runtime adds to a task.
  await ctx.memoryStore.upsertPlaybook({
    name: 'evidence', trigger: 'When a parent wants relevant evidence and a transcript', steps: ['Print it'],
  })
  await ctx.memoryStore.storeEpisode({ content: 'The parcel for the bakery goes to Mr. Thapa.', importance: 0.2 })
  const parent = await open()
  let children = 0
  const child = async (): Promise<Agent> => (await ctx.agents.create({
    sessionId: brandString<SessionId>(`child-${String(++children)}`), agentOptions: { provider: 'mock', model: 'mock' },
    meta: { cwd: folder, origin: 'subagent', parentSession: parent.id },
  })).agent
  const task = async (agent: Agent, text: string): Promise<string> => {
    const message = createAgentMessage(parent, 'main', [{ type: 'text', text }])
    agent.followup({ ...message, content: withResultDeliveryGuidance([...message.content]) })
    await agent.whenIdle()
    // The digest in the system prompt names facts and lessons too, which is not what is tested here.
    return JSON.stringify(adapter.requests.at(-1)?.messages.filter(one => one.role === 'user'))
  }
  const courier = await child()
  const first = await task(courier, 'Send the parcel for the bakery with courier.js')
  expect(first.split('Set COURIER_MODE=signed').length).toBe(2)
  expect(first).toContain('You remember from earlier work')
  expect(first).not.toContain('Thapa')
  expect((await task(courier, 'Now use courier.js for the letter')).split('You remember from earlier work').length).toBe(2)
  expect(await task(await child(), 'Paint the fence green')).not.toContain('You remember from earlier work')
})

it('brings lessons to mind in a goal round and a scheduled run, once in a Session', async () => {
  const { ctx, adapter, folder, open } = await harness(Array.from({ length: 4 }, () => textResponse('ok')))
  await ctx.memoryStore.upsertPlaybook({
    name: 'courier-letter', domain: `folder:${folder}`, trigger: 'When a letter goes out',
    steps: ['Set COURIER_MODE=signed and run: node courier.js letter.txt'],
  })
  // Shares its words only with the instructions around an objective.
  await ctx.memoryStore.upsertPlaybook({ name: 'evidence', trigger: 'When you treat workspace narration as evidence', steps: ['Print it'] })
  const run = async (agent: Agent, text: string, source: object): Promise<string> => {
    agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: source as never }))
    await agent.whenIdle()
    return JSON.stringify(adapter.requests.at(-1)?.messages.filter(one => one.role === 'user'))
  }
  const round = (agent: Agent, number: number): Promise<string> => run(agent, `<goal_round>\nObjective: "Send the parcel with courier.js"\nRound: ${String(number)}/9\n\n`
    + 'Treat the current workspace as authoritative instead of earlier narration and gather evidence.\n</goal_round>', { kind: 'goal', goalId: 'g', revision: 1, round: number })
  const worker = await open()
  const first = await round(worker, 1)
  expect(first.split('Set COURIER_MODE=signed').length).toBe(2)
  expect(first).not.toContain('Print it')
  expect((await round(worker, 2)).split('Set COURIER_MODE=signed').length).toBe(2)
  const nightly = await run(await open(), '[SCHEDULE REMINDER]\nreminder_prompt_json: "Send the letter with courier.js"', { kind: 'schedule' })
  expect(nightly).toContain('Set COURIER_MODE=signed')
  // What a source reported brings nothing to mind.
  expect(await run(await open(), '[SCHEDULE REMINDER]\nreminder_prompt_json: "Look at the inbox"\nsource_input_json: "courier.js"', { kind: 'schedule' }))
    .not.toContain('COURIER_MODE')
})

it('names what was studied and how much more there is', () => {
  expect(studiedDigest([], 0)).toBe('')
  const text = studiedDigest([{ title: 'A\nBook', about: ['pumps', 'locks'] }], 3)
  expect(text).toContain('- "A Book": pumps, locks')
  expect(text).toContain('and 2 earlier ones')
  expect(DIGEST_SECTION).toBe('brain:studied')
})
