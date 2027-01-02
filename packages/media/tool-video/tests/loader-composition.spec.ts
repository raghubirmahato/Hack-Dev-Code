/**
 * REAL-composition proof: the shipped rows boot through the Loader, an agent on a text-only model calls
 * `read_video`, and its next request carries each frame's timestamp and the vision bridge's description of it.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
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
import * as VisionBridge from '@hackdevcode/dsh-llm-vision-bridge'
import { type SessionId } from '@hackdevcode/dsh-session'
import SessionStore from '@hackdevcode/dsh-session-store'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import SystemPrompt from '@hackdevcode/dsh-system-prompt'
import * as NativeToolRegistry from '@hackdevcode/dsh-tool-registry-native'
import ToolRuntime from '@hackdevcode/dsh-tools'
import * as WorkingDirectory from '@hackdevcode/dsh-working-directory'
import * as ToolVideo from '../src/index.ts'
import { hasFfmpeg, makeThreeSceneClip } from './clip.ts'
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

/** A text-only `chat` that reads the clip and then answers, and a vision `vl` that describes each frame it is shown. */
class ScriptedRoutes extends LlmAdapter {
  readonly chatRequests: GenerateOptions[] = []
  private described = 0

  constructor(private readonly clip: string) { super() }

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
      yield * reply(`A solid colour fills the frame (description ${++this.described}).`)
      return
    }
    this.chatRequests.push(options)
    if (this.chatRequests.length > 1) {
      yield * reply('The video shows three colours.')
      return
    }
    const call = { type: 'tool-call' as const, id: brandString<ToolCallId>('video-1'), name: 'read_video', arguments: JSON.stringify({ file_path: this.clip, max_frames: 3 }) }
    yield { type: 'block-start', index: 0, blockType: 'tool-call' }
    yield { type: 'block-end', index: 0, block: call }
    yield { type: 'finish', reason: { kind: 'tool-calls' } }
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
    ['@hackdevcode/dsh-llm-vision-bridge', VisionBridge],
    ['@hackdevcode/dsh-tool-video', ToolVideo],
  ])
  context.loader.internal = moduleTableLoader(modules)
  await context.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await context.loader.await()
  return context
}

describe.runIf(hasFfmpeg)('real Loader composition', () => {
  it('gives a text-only model the video as a timeline of described frames', { timeout: 120_000 }, async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-tool-video-loader-'))
    const clip = makeThreeSceneClip(root)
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
      "- name: '@hackdevcode/dsh-llm-vision-bridge'",
      '  config:',
      '    ocr: false',
      '    descriptionDir: off',
      "- name: '@hackdevcode/dsh-tool-video'",
      "- name: '@hackdevcode/dsh-agent-loop'",
    ])
    const unloaded = [...loaded.loader.entries()]
      .filter(entry => entry.fiber === undefined && !entry.disabled)
      .map(entry => entry.options.name)
    expect(unloaded).toEqual([])

    const routes = new ScriptedRoutes(clip)
    loaded.llm.registerAdapter(['mixed'], routes)
    const agent = (await loaded.agents.create({ sessionId: brandString<SessionId>('video-loader'), agentOptions: { provider: 'mixed', model: 'chat' } })).agent
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'What happens in scenes.mp4?' }], source: { kind: 'user' } }))
    await agent.whenIdle()

    expect(routes.chatRequests).toHaveLength(2)
    const second = routes.chatRequests[1]?.messages ?? []
    const blocks = second.flatMap(message => message.content)
    expect(blocks.some(block => block.type === 'image')).toBe(false)
    const texts = blocks.flatMap(block => block.type === 'text' ? [block.text] : [])
    expect(texts.find(text => text.startsWith('<path>'))).toContain('3 frames from 0:00.0 to 0:06.0')
    const frameLabels = texts.filter(text => text.startsWith('Frame '))
    expect(frameLabels).toEqual(['Frame 1 at 0:00.0', 'Frame 2 at 0:03.0', 'Frame 3 at 0:06.0'])
    const described = texts.filter(text => text.includes('described for this text-only model'))
    expect(described).toHaveLength(3)
    const [header, description, colours, footer] = described[0]?.split('\n') ?? []
    // The vision bridge adds the colours it measured from the frame's pixels.
    expect(colours).toMatch(/^Measured main colours: #[0-9a-f]{6} \d+%/u)
    expect(header).toMatch(/^\[image sha256:[0-9a-f]{16}, 320x240, described for this text-only model\]$/u)
    expect(description).toMatch(/^A solid colour fills the frame \(description \d\)\.$/u)
    expect(footer).toBe('[end of image description]')
    expect(agent.session.deriveMessages().at(-1)).toMatchObject({
      role: 'assistant', content: [{ type: 'text', text: 'The video shows three colours.' }],
    })
  })
})
