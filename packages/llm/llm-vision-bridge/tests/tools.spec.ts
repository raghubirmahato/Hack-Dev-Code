/**
 * REAL-composition proof for `inspect_image` and `compare_images`: the shipped rows boot through the Loader, an agent
 * on a text-only model asks about an image file with a focus and a region, then compares a second file with the first
 * by its `sha256:` handle; a vision route answers and the measured colours and scores come from the pixels.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import sharp from 'sharp'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import Loader from '@hackdevcode/cordis-plugin-loader'
import Include from '@hackdevcode/cordis-plugin-include'
import AgentRegistry from '@hackdevcode/dsh-agent'
import AgentLoop from '@hackdevcode/dsh-agent-loop'
import LocalAttachmentStore from '@hackdevcode/dsh-attachment-local'
import { brandString } from '@hackdevcode/dsh-brand'
import LocalFileSystem from '@hackdevcode/dsh-fs-local'
import LlmRuntime, { createUserMessage, LlmAdapter, type ToolCallId } from '@hackdevcode/dsh-llm'
import type { GenerateOptions, LlmModelInfo, LlmResolvedModelInfo, StreamChunk } from '@hackdevcode/dsh-llm'
import { type SessionId } from '@hackdevcode/dsh-session'
import SessionStore from '@hackdevcode/dsh-session-store'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import SkillRegistry from '@hackdevcode/dsh-skill'
import SystemPrompt from '@hackdevcode/dsh-system-prompt'
import * as NativeToolRegistry from '@hackdevcode/dsh-tool-registry-native'
import ToolRuntime from '@hackdevcode/dsh-tools'
import * as WorkingDirectory from '@hackdevcode/dsh-working-directory'
import * as VisionBridge from '../src/index.ts'
import { FOCUS_PROMPTS } from '../src/tools.ts'
import { MemorySessionDataService, moduleTableLoader } from '@hackdevcode/dsh-agent-loop-testkit'

let root: string | undefined
let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

const reply = (text: string): StreamChunk[] => [
  { type: 'block-start', index: 0, blockType: 'text' },
  { type: 'text-delta', index: 0, text },
  { type: 'block-end', index: 0, block: { type: 'text', text } },
  { type: 'finish', reason: { kind: 'stop' } },
]

const toolCall = (id: string, name: string, args: unknown): StreamChunk[] => {
  const call = { type: 'tool-call' as const, id: brandString<ToolCallId>(id), name, arguments: JSON.stringify(args) }
  return [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'block-end', index: 0, block: call },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ]
}

/** All text a request carries. */
function texts(options: GenerateOptions | undefined): string[] {
  return (options?.messages ?? []).flatMap(message => message.content).flatMap(block => block.type === 'text' ? [block.text] : [])
}

/** A text-only `chat` that inspects, then compares, then answers; a vision `vl` that answers each question. */
class ScriptedRoutes extends LlmAdapter {
  readonly chatRequests: GenerateOptions[] = []
  readonly visionRequests: GenerateOptions[] = []

  constructor(private readonly files: { reference: string; render: string }, private readonly visionDown = false) { super() }

  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve([
      { provider, id: 'chat', name: 'chat', inputModalities: ['text'] },
      { provider, id: 'vl', name: 'vl', inputModalities: ['text', 'image'] },
    ])
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, inputModalities: model === 'vl' ? ['text', 'image'] : ['text'] })
  }

  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    if (options.model === 'vl') {
      this.visionRequests.push(options)
      if (this.visionDown) {
        yield { type: 'finish', reason: { kind: 'error', failure: { code: 'SERVER', message: 'vision route down' } } }
        return
      }
      yield * reply(`Vision answer ${this.visionRequests.length}.`)
      return
    }
    this.chatRequests.push(options)
    if (this.chatRequests.length === 1) {
      yield * toolCall('inspect-1', 'inspect_image', { images: [this.files.reference], focus: '3d', region: [0, 0, 50, 40], question: 'What is on the left?' })
      return
    }
    if (this.chatRequests.length === 2) {
      // The second call names the first file by the handle the first result gave it.
      const handle = /Zoomed into [^\n]* of (sha256:[0-9a-f]{16}) /u.exec(texts(options).join('\n'))?.[1] ?? 'missing'
      yield * toolCall('compare-1', 'compare_images', { reference: this.files.render, candidate: handle, focus: '3d' })
      return
    }
    yield * reply('Done.')
  }
}

async function loadYaml(lines: readonly string[]): Promise<Context> {
  const configPath = join(root as string, 'cordis.yml')
  await writeFile(configPath, [...lines, ''].join('\n'))
  context = new Context()
  context.baseUrl = pathToFileURL(root as string).href + '/'
  await context.use(Loader)
  context.loader.builtins.include = Include
  const modules = new Map<string, unknown>([
    ['@hackdevcode/dsh-llm', LlmRuntime],
    ['@hackdevcode/dsh-session-store', SessionStore],
    ['@hackdevcode/dsh-session-data', MemorySessionDataService],
    ['@hackdevcode/dsh-session-projection', SessionProjectionRegistry],
    ['@hackdevcode/dsh-system-prompt', SystemPrompt],
    ['@hackdevcode/dsh-tools', ToolRuntime],
    ['@hackdevcode/dsh-tool-registry-native', NativeToolRegistry],
    ['@hackdevcode/dsh-agent', AgentRegistry],
    ['@hackdevcode/dsh-agent-loop', AgentLoop],
    ['@hackdevcode/dsh-working-directory', WorkingDirectory],
    ['@hackdevcode/dsh-fs-local', LocalFileSystem],
    ['@hackdevcode/dsh-attachment-local', LocalAttachmentStore],
    ['@hackdevcode/dsh-skill', SkillRegistry],
    ['@hackdevcode/dsh-llm-vision-bridge', VisionBridge],
  ])
  context.loader.internal = moduleTableLoader(modules)
  await context.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await context.loader.await()
  return context
}

/** A 120x80 image: red on the left half, blue on the right. */
async function halves(path: string, left: string, right: string): Promise<string> {
  const half = (colour: string) => sharp({ create: { width: 60, height: 80, channels: 3, background: colour } }).png().toBuffer()
  await sharp({ create: { width: 120, height: 80, channels: 3, background: '#000000' } })
    .composite([{ input: await half(left), left: 0, top: 0 }, { input: await half(right), left: 60, top: 0 }])
    .png().toFile(path)
  return path
}

async function boot(visionDown = false) {
  root = await mkdtemp(join(tmpdir(), 'dsh-vision-tools-'))
  const reference = await halves(join(root, 'reference.png'), '#ff0000', '#0000ff')
  const render = await halves(join(root, 'render.png'), '#c00000', '#0000ff')
  const loaded = await loadYaml([
    "- name: '@hackdevcode/dsh-llm'",
    "- name: '@hackdevcode/dsh-session-store'",
    "- name: '@hackdevcode/dsh-session-data'",
    "- name: '@hackdevcode/dsh-session-projection'",
    "- name: '@hackdevcode/dsh-system-prompt'",
    "- name: '@hackdevcode/dsh-tools'",
    "- name: '@hackdevcode/dsh-tool-registry-native'",
    "- name: '@hackdevcode/dsh-agent'",
    "- name: '@hackdevcode/dsh-working-directory'",
    "- name: '@hackdevcode/dsh-fs-local'",
    "- name: '@hackdevcode/dsh-attachment-local'",
    '  config:',
    `    dshHome: ${JSON.stringify(join(root, 'home'))}`,
    "- name: '@hackdevcode/dsh-skill'",
    "- name: '@hackdevcode/dsh-llm-vision-bridge'",
    '  config:',
    '    ocr: false',
    '    descriptionDir: off',
    "- name: '@hackdevcode/dsh-agent-loop'",
  ])
  const routes = new ScriptedRoutes({ reference, render }, visionDown)
  loaded.llm.registerAdapter(['mixed'], routes)
  const agent = (await loaded.agents.create({ sessionId: brandString<SessionId>('vision-tools'), agentOptions: { provider: 'mixed', model: 'chat' } })).agent
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Rebuild reference.png in 3D.' }], source: { kind: 'user' } }))
  await agent.whenIdle()
  return { loaded, routes }
}

describe('inspect_image and compare_images', () => {
  it('answer a text-only model through a vision route, with a zoomed region, handles and measured colours', { timeout: 120_000 }, async () => {
    const { loaded, routes } = await boot()
    expect(routes.chatRequests).toHaveLength(3)
    expect((await loaded.skills.get('visual-reproduction'))?.content).toContain('compare_images')

    // inspect_image: the vision route gets the 3d brief, the question and the zoomed region, enlarged.
    const [inspect, compare] = routes.visionRequests
    const inspectText = inspect?.messages[0]?.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n') ?? ''
    expect(inspectText).toContain(FOCUS_PROMPTS['3d'].slice(0, 60))
    expect(inspectText).toContain('Question to answer first: What is on the left?')
    const zoomed = inspect?.messages[0]?.content.find(block => block.type === 'image')
    expect(zoomed?.type === 'image' ? zoomed.attachment.width : 0).toBe(1280)
    const first = texts(routes.chatRequests[1]).join('\n')
    expect(first).toMatch(/Zoomed into 0,0 50x40 of sha256:[0-9a-f]{16} \S*reference\.png \(120x80\), enlarged to 1280x1024/u)
    expect(first).toContain('Answer from mixed/vl (focus 3d):\nVision answer 1.')
    // The zoomed corner is all red, and the colours are measured, not described.
    expect(first).toMatch(/main colours #ff0000 100%/u)

    // compare_images: the candidate is found by its handle; scores and regions come from the pixels.
    const compareImages = compare?.messages[0]?.content.filter(block => block.type === 'image') ?? []
    expect(compareImages).toHaveLength(2)
    const second = texts(routes.chatRequests[2]).join('\n')
    expect(second).toMatch(/Measured match: overall \d+\.\d\/100/u)
    expect(second).toMatch(/- (top-left|left|bottom-left): differs \d+% \(reference #c00000, candidate #ff0000\)\n/u)
    expect(second).not.toMatch(/- (top-right|right|bottom-right):/u)
    expect(second).toContain('Differences from mixed/vl (focus 3d):\nVision answer 2.')
    // The difference picture is stored and named by a handle the model can open; the vision model is not sent it.
    expect(second).toMatch(/Compared at 96x96\. Difference image: sha256:[0-9a-f]{16} \(\d+x\d+, the reference in grey with /u)
    expect(second).toMatch(/differing pixels in red; \d+\.\d% of pixels differ\)\. Open it with inspect_image/u)

    // Unloading the vision bridge removes both tools and the skill.
    expect(loaded.tools.get('inspect_image')).toBeDefined()
    const bridge = [...loaded.loader.entries()].find(entry => entry.options.name === '@hackdevcode/dsh-llm-vision-bridge')
    await bridge?.fiber?.dispose()
    expect(loaded.tools.get('inspect_image')).toBeUndefined()
    expect(loaded.tools.get('compare_images')).toBeUndefined()
    expect(await loaded.skills.get('visual-reproduction')).toBeUndefined()
  })

  it('still reports the measurements when no vision route answers', { timeout: 120_000 }, async () => {
    const { routes } = await boot(true)
    const first = texts(routes.chatRequests[1]).join('\n')
    expect(first).toContain('No vision model could look at the images')
    expect(first).toContain('Measured on this computer from the pixels (exact):')
    const second = texts(routes.chatRequests[2]).join('\n')
    expect(second).toContain('No vision model could look at the images; only the measured scores and regions above are known.')
    expect(second).toMatch(/Measured match: overall/u)
  })
})
