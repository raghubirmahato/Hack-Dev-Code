/** A real Loader and AgentLoop exercise independently configured browser inference and durable screenshots. */

import { createTestAgent } from '@hackdevcode/dsh-agent-loop-testkit'
import * as NativeToolRegistry from '@hackdevcode/dsh-tool-registry-native'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import Loader from '@hackdevcode/cordis-plugin-loader'
import Include from '@hackdevcode/cordis-plugin-include'
import AgentRegistry from '@hackdevcode/dsh-agent'
import AgentLoop from '@hackdevcode/dsh-agent-loop'
import BrowserUseRegistry from '@hackdevcode/dsh-browser-use'
import LocalAttachmentStore from '@hackdevcode/dsh-attachment-local'
import { brandString } from '@hackdevcode/dsh-brand'
import LlmRuntime, { LlmAdapter, type ToolCallId, createUserMessage } from '@hackdevcode/dsh-llm'
import type { GenerateOptions, LlmResolvedModelInfo, StreamChunk } from '@hackdevcode/dsh-llm'
import { type SessionId } from '@hackdevcode/dsh-session'
import SessionStore from '@hackdevcode/dsh-session-store'
import PersistedSessionDataService from '@hackdevcode/dsh-session-data-persisted'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import SystemPrompt from '@hackdevcode/dsh-system-prompt'
import ToolRuntime from '@hackdevcode/dsh-tools'
import * as Provider from '../src/index.ts'
import { resetFixture, screenshotBase64 } from './fixtures/stagehand.ts'

vi.mock('@browserbasehq/stagehand', async importActual => ({
  ...await import('./fixtures/stagehand.ts'),
  StagehandClientCreateConfigSchema: (await importActual<typeof import('@browserbasehq/stagehand')>()).StagehandClientCreateConfigSchema,
}))
vi.mock('@puppeteer/browsers', async () => import('./fixtures/chromium.ts'))
vi.mock('node:worker_threads', async (importActual) => {
  const actual = await importActual<typeof import('node:worker_threads')>()
  return {
    ...actual,
    Worker: class extends actual.Worker {
      constructor(entry: string | URL, options: import('node:worker_threads').WorkerOptions) {
        const hooks = new URL('../../../../snapshots/session/browser-use-stagehand-native/native-fixture.mjs', import.meta.url)
        const bootstrap = `import { installExternalBrowserHooks } from ${JSON.stringify(hooks.href)}; installExternalBrowserHooks(); await import(${JSON.stringify(String(entry))});`
        super(new URL(`data:text/javascript,${encodeURIComponent(bootstrap)}`), options)
      }
    },
  }
})

class BrowserModel extends LlmAdapter {
  mainRequests: GenerateOptions[] = []
  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, inputModalities: ['text', 'image'] })
  }
  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.mainRequests.push(options)
    if (this.mainRequests.length <= 2) {
      const first = this.mainRequests.length === 1
      yield { type: 'block-end', index: 0, block: {
        type: 'tool-call', id: brandString<ToolCallId>(first ? 'extract-heading' : 'screenshot'),
        name: first ? 'stagehand_extract' : 'stagehand_screenshot',
        arguments: first ? '{"instruction":"Extract the heading"}' : '{}',
      } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Observed the fixture heading.' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

let ctx: Context | undefined
let root: string | undefined
afterEach(async () => {
  await ctx?.fiber.dispose()
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  ctx = undefined
  root = undefined
})

it('loads browser tools from cordis.yml, logs browser results, and admits the screenshot', async () => {
  resetFixture()
  root = await mkdtemp(join(tmpdir(), 'dsh-stagehand-composition-'))
  const modules = new Map<string, unknown>([
    ['@hackdevcode/dsh-llm', LlmRuntime],
    ['@hackdevcode/dsh-session-store', SessionStore],
    ['@hackdevcode/dsh-session-data-persisted', PersistedSessionDataService],
    ['@hackdevcode/dsh-session-projection', SessionProjectionRegistry],

    ['@hackdevcode/dsh-system-prompt', SystemPrompt],
    ['@hackdevcode/dsh-tools', ToolRuntime],
    ['@hackdevcode/dsh-tool-registry-native', NativeToolRegistry],
    ['@hackdevcode/dsh-agent', AgentRegistry],
    ['@hackdevcode/dsh-agent-loop', AgentLoop],
    ['@hackdevcode/dsh-attachment-local', LocalAttachmentStore],
    ['@hackdevcode/dsh-browser-use', BrowserUseRegistry],
    ['@hackdevcode/dsh-experimental-browser-use-stagehand-native', Provider],
  ])
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, [...modules.keys()].flatMap(name => [
    `- name: '${name}'`,
    ...name === '@hackdevcode/dsh-attachment-local' ? ['  config:', `    dshHome: ${JSON.stringify(root)}`] : [],
    ...name === '@hackdevcode/dsh-experimental-browser-use-stagehand-native' ? ['  config:', '    mode: launch', '    model:', '      modelName: openai/gpt-5.4-mini', '      apiKey: fixture-model-key'] : [],
  ]).join('\n') + '\n')
  const context = ctx = new Context()
  context.baseUrl = pathToFileURL(root).href + '/'
  await context.use(Loader)
  context.loader.builtins.include = Include
  context.loader.internal = {
    version: 'v2',
    async import(specifier: string) {
      if (!modules.has(specifier)) throw new Error(`Unexpected fixture module: ${specifier}`)
      return modules.get(specifier)
    },
  } as unknown as NonNullable<typeof context.loader.internal>
  await context.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await context.loader.await()
  for (const entry of context.loader.entries()) await entry.fiber
  const model = new BrowserModel()
  context.llm.registerAdapter(['fixture'], model)
  const agent = await createTestAgent(context, brandString<SessionId>('stagehand-loader'), { provider: 'fixture', model: 'vision' })
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Extract the heading and take a screenshot.' }], source: { kind: 'user' } }))
  await agent.whenIdle()
  expect(model.mainRequests).toHaveLength(3)
  const events = agent.session.snapshotEvents()
  expect(events.some(event => event.type.startsWith('browser-use/'))).toBe(false)
  expect(JSON.stringify(model.mainRequests)).not.toContain('fixture-model-key')
  const extraction = events.find(event => event.type === 'tool/result' && event.data.message.source.callId === 'extract-heading')
  expect(JSON.stringify(extraction)).toContain('Fixture heading')
  const result = events.find(event => event.type === 'tool/result' && event.data.message.source.callId === 'screenshot')
  if (result?.type !== 'tool/result') throw new Error('Missing screenshot result')
  const image = result.data.message.content.find(block => block.type === 'image')
  if (image?.type !== 'image') throw new Error('Missing durable screenshot')
  const stored = await context.attachments.readImage(image.attachment)
  expect(Buffer.from(stored.data).toString('base64')).toBe(screenshotBase64)
  expect(JSON.stringify(model.mainRequests.at(-1)?.messages)).toContain(JSON.stringify(image.attachment))
  expect(JSON.stringify(model.mainRequests.at(-1)?.messages)).not.toContain(screenshotBase64)
})
