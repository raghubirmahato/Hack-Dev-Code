/**
 * The `read_video` tool over the REAL local filesystem and attachment store: frames with timestamps for an image
 * route, the text-only gate and its describer exception, window and file failures, a missing FFmpeg, the frame
 * budget, and disposal.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import LocalAttachmentStore from '@hackdevcode/dsh-attachment-local'
import { brandString } from '@hackdevcode/dsh-brand'
import LocalFileSystem from '@hackdevcode/dsh-fs-local'
import { LlmAdapter, LlmRuntime, type ToolCallId } from '@hackdevcode/dsh-llm'
import type { GenerateOptions, LlmModelInfo, LlmResolvedModelInfo, StreamChunk } from '@hackdevcode/dsh-llm'
import { provideWorkingDirectoryFixture } from '@hackdevcode/dsh-agent-loop-testkit'
import SystemPrompt from '@hackdevcode/dsh-system-prompt'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import * as NativeToolRegistry from '@hackdevcode/dsh-tool-registry-native'
import { executeToolFixture } from '@hackdevcode/dsh-tool-testkit'
import ToolRuntime from '@hackdevcode/dsh-tools'
import * as ToolVideo from '../src/index.ts'
import { hasFfmpeg, makeThreeSceneClip } from './clip.ts'

/** Exact-route catalog; `stream` is unreachable in these tests. */
class CatalogAdapter extends LlmAdapter {
  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve([
      { provider, id: 'vision-model', name: 'Vision', inputModalities: ['text', 'image'] },
      { provider, id: 'text-model', name: 'Text', inputModalities: ['text'] },
    ])
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, inputModalities: model === 'vision-model' ? ['text', 'image'] : ['text'] })
  }

  override stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
    throw new Error('read_video tests never stream')
  }
}

let dir: string
let home: string
let clip: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dsh-read-video-'))
  home = await mkdtemp(join(tmpdir(), 'dsh-read-video-home-'))
  if (hasFfmpeg) clip = makeThreeSceneClip(dir)
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
  await rm(home, { recursive: true, force: true })
})

async function setup(config: Partial<ToolVideo.Config> = {}, store: { maxImagesPerMessage?: number } = {}) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  provideWorkingDirectoryFixture(ctx, dir)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(LocalFileSystem, { cwd: dir })
  await ctx.plugin(LocalAttachmentStore, { dshHome: home, ...store })
  await ctx.plugin(LlmRuntime)
  ctx.llm.registerAdapter(['route'], new CatalogAdapter())
  const fiber = ctx.plugin(ToolVideo, config)
  await fiber.await()
  return { ctx, fiber }
}

/** A fake calling agent pinned to one routed model. */
function agentOn(model: string): object {
  return {
    options: {},
    session: { header: { cwd: dir }, requestHeader: () => ({ config: { provider: 'route', model } }), deriveMessages: () => [], append: () => undefined },
  }
}

let calls = 0
function readVideo(ctx: Context, args: unknown, model = 'vision-model') {
  return executeToolFixture(ctx, {
    signal: new AbortController().signal,
    callId: brandString<ToolCallId>(`video-${++calls}`),
    name: 'read_video',
    arguments: args,
    agent: agentOn(model) as never,
  })
}

/** The frames of a successful result; the schema declares the rest, asserted with toMatchObject. */
const framesOf = (value: unknown): { time: number }[] => (value as { frames: { time: number }[] }).frames

const text = (result: { content: readonly { type: string; text?: string }[] }): string =>
  result.content.filter(block => block.type === 'text').map(block => block.text).join('\n')

describe.runIf(hasFfmpeg)('read_video', { timeout: 60_000 }, () => {
  it('returns each keyframe with its timestamp, stored as an image attachment', async () => {
    const { ctx } = await setup()
    const result = await readVideo(ctx, { file_path: 'scenes.mp4' })
    expect(result.isError).toBe(false)
    if (result.isError) return
    const value = { frames: framesOf(result.value) }
    expect(result.value).toMatchObject({ path: clip, duration: 10, width: 320, height: 240, start: 0, thinned: false })
    expect(value.frames.map(frame => frame.time)).toEqual([0, 1.7, 3, 4.7, 6, 7.7, 9.4])
    expect(result.content.map(block => block.type)).toEqual(['text', ...value.frames.flatMap(() => ['text', 'image'])])
    expect(result.content[0]).toEqual({ type: 'text', text: `<path>${clip}</path>
<type>video</type>
<content>
video, 0:10.0 long, 320x240 px; 7 frames from 0:00.0 to 0:09.4, taken at scene changes and at regular intervals
</content>` })
    expect(result.content[5]).toEqual({ type: 'text', text: 'Frame 3 at 0:03.0' })
    const image = result.content[6]
    if (image?.type !== 'image') throw new Error('expected the third frame image')
    const stored = await ctx.get('attachments')!.readImage(image.attachment)
    expect(stored.ref).toMatchObject({ mediaType: 'image/jpeg', width: 320, height: 240 })
  })

  it('samples a window, thins to max_frames, and says when changes were left out', async () => {
    const { ctx } = await setup()
    const result = await readVideo(ctx, { file_path: 'scenes.mp4', start: 2, end: 8, max_frames: 2 })
    if (result.isError) throw new Error(text(result))
    expect(framesOf(result.value).map(frame => frame.time)).toEqual([2, 6])
    expect(result.value).toMatchObject({ start: 2, end: 8, thinned: true })
    expect(text(result)).toContain('window 0:02.0 to 0:08.0; 2 frames from 0:02.0 to 0:06.0')
    expect(text(result)).toContain('read a shorter window with start and end to see every change')
  })

  it('keeps within the deployment\'s images-per-message limit', async () => {
    const { ctx } = await setup({}, { maxImagesPerMessage: 3 })
    const result = await readVideo(ctx, { file_path: 'scenes.mp4' })
    if (result.isError) throw new Error(text(result))
    expect(framesOf(result.value)).toHaveLength(3)
  })

  it('refuses a text-only route unless an image describer turns frames into text', async () => {
    const { ctx } = await setup()
    const refused = await readVideo(ctx, { file_path: 'scenes.mp4' }, 'text-model')
    expect(refused.isError).toBe(true)
    expect(refused.error?.info).toEqual({ name: 'VideoError', code: 'MODEL_CANNOT_USE_IMAGES' })
    expect(text(refused)).toBe('Error: cannot read "scenes.mp4" as video: model "text-model" accepts text only and no image describer is set up; switch to an image-capable model')

    const dispose = ctx.llm.registerImageDescriber({ describe: () => Promise.resolve('a solid colour') })
    const described = await readVideo(ctx, { file_path: 'scenes.mp4', max_frames: 1 }, 'text-model')
    expect(described.isError).toBe(false)
    await dispose()
  })

  it('names the problem for a bad window, a missing file and a file that is not video', async () => {
    const { ctx } = await setup()
    const backwards = await readVideo(ctx, { file_path: 'scenes.mp4', start: 5, end: 5 })
    expect(text(backwards)).toContain('end must be more seconds than start')
    const late = await readVideo(ctx, { file_path: 'scenes.mp4', start: 12 })
    expect(late.error?.info).toEqual({ name: 'VideoError', code: 'VIDEO_WINDOW_INVALID' })
    expect(text(late)).toBe(`Error: cannot read "${clip}": start 0:12.0 is at or past the end of the 0:10.0 video`)
    const missing = await readVideo(ctx, { file_path: 'nope.mp4' })
    expect(text(missing)).toBe(`Error: cannot read "${join(dir, 'nope.mp4')}": not found`)
    await writeFile(join(dir, 'notes.mp4'), 'not a video')
    const notVideo = await readVideo(ctx, { file_path: 'notes.mp4' })
    expect(notVideo.error?.info).toEqual({ name: 'VideoError', code: 'VIDEO_UNREADABLE' })
  })

  it('tells the model to have FFmpeg installed when it is missing', async () => {
    const { ctx } = await setup({ ffprobePath: join(dir, 'no-such-ffprobe') })
    const result = await readVideo(ctx, { file_path: 'scenes.mp4' })
    expect(result.error?.info).toEqual({ name: 'VideoError', code: 'VIDEO_DECODER_UNAVAILABLE' })
    expect(text(result)).toContain('ffprobe (FFmpeg) is not installed; ask the user to install it')
  })
})

describe('read_video registration', () => {
  it('exists only while the attachment store is mounted and goes away with its fiber', async () => {
    const { ctx, fiber } = await setup()
    expect(ctx.tools.get('read_video')).toBeDefined()
    await fiber.dispose()
    expect(ctx.tools.get('read_video')).toBeUndefined()
  })
})
