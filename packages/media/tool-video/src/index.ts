/**
 * The model-facing `read_video` tool samples a video file into keyframes (at scene changes, plus a regular sample
 * whenever the picture stays still) and returns each with its timestamp. A model that accepts images sees the
 * frames; a text-only model receives each frame as text through the registered image describer, so it reads the
 * video as a timeline. Decoding uses FFmpeg on this computer.
 * @module @hackdevcode/dsh-tool-video
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import type { Context } from '@hackdevcode/cordis'
import z from '@hackdevcode/schemastery'
import { AttachmentError, type ImageAttachmentRef } from '@hackdevcode/dsh-attachment'
import { FsError } from '@hackdevcode/dsh-fs'
import type {} from '@hackdevcode/dsh-llm'
import { defineTool, ToolArgsError, ToolContextUnavailableError, type GenericCallView, type ToolExecution } from '@hackdevcode/dsh-tools'
import type {} from '@hackdevcode/dsh-working-directory'
import { FRAME_SCHEMA, videoReadContent, type VideoReadValue } from './content.ts'
import { VideoError } from './error.ts'
import { formatTimestamp, probeVideo, runProgram, sampleFrames, type Decoder, type VideoProbe } from './frames.ts'

/** Cordis plugin name used by Loader diagnostics. */
export const name = 'tool-video'

/** Required services; `attachments` and `llm` are read at each call. */
export const inject = ['tools', 'fs', 'workingDirectory']

/** FFmpeg location and the frame budget. */
export interface Config {
  /** The `ffmpeg` executable, a name on the search path or an absolute path. */
  ffmpegPath: string
  /** The `ffprobe` executable, a name on the search path or an absolute path. */
  ffprobePath: string
  /** Most frames one call returns; the deployment's per-message image limit applies too. */
  maxFrames: number
  /** Most seconds one probe or decoding pass may take. */
  timeoutSeconds: number
}

/** Validated FFmpeg location and frame budget. */
export const Config: z<Partial<Config>, Config> = z.object({
  ffmpegPath: z.string().min(1).default('ffmpeg').description('The ffmpeg executable, on the search path or absolute.'),
  ffprobePath: z.string().min(1).default('ffprobe').description('The ffprobe executable, on the search path or absolute.'),
  maxFrames: z.natural().min(1).max(32).default(12).description('Most frames one read_video call returns.'),
  timeoutSeconds: z.natural().min(5).max(3600).default(300).description('Most seconds one decoding pass may take.'),
})

/**
 * Require that the calling route can use the frames: it accepts images, or an image describer turns them into text.
 * @throws ToolContextUnavailableError when the route or the `llm` service is unavailable.
 * @throws VideoError `MODEL_CANNOT_USE_IMAGES` when the route is text-only and nothing describes images.
 */
async function assertRouteCanUseFrames(ctx: Context, exec: ToolExecution, requestedPath: string): Promise<void> {
  const routed = exec.agent?.session.requestHeader()?.config
  const provider = routed?.provider ?? exec.agent?.options.provider
  const model = routed?.model ?? exec.agent?.options.model
  const llm = ctx.get('llm')
  if (provider === undefined || model === undefined || llm === undefined) {
    throw new ToolContextUnavailableError(`cannot read "${requestedPath}" as video: the current model route could not be resolved`)
  }
  if (llm.describesImages()) return
  const { inputModalities = [] } = await llm.resolveModelInfo(provider, model, exec.signal)
  if (!inputModalities.includes('image')) {
    throw new VideoError(
      `cannot read "${requestedPath}" as video: model "${model}" accepts text only and no image describer is set up; switch to an image-capable model`,
      'MODEL_CANNOT_USE_IMAGES',
    )
  }
}

/** Check the optional window arguments against each other. */
function windowArguments(
  args: { start?: number; end?: number; max_frames?: number }, budget: number,
): { start: number; end?: number; maxFrames: number } {
  const problems: string[] = []
  const start = args.start ?? 0
  if (!Number.isFinite(start) || start < 0) problems.push('start must be zero or more seconds')
  if (args.end !== undefined && (!Number.isFinite(args.end) || args.end <= start)) problems.push('end must be more seconds than start')
  const maxFrames = args.max_frames ?? budget
  if (!Number.isInteger(maxFrames) || maxFrames < 1) problems.push('max_frames must be a positive integer')
  if (problems.length > 0) throw new ToolArgsError(problems)
  return { start, ...args.end === undefined ? {} : { end: args.end }, maxFrames: Math.min(maxFrames, budget) }
}

/** Refuse a window that starts at or past the end of the video. */
function assertWindowInside(probe: VideoProbe, start: number, displayPath: string): void {
  if (probe.durationSeconds !== undefined && start >= probe.durationSeconds) {
    throw new VideoError(
      `cannot read "${displayPath}": start ${formatTimestamp(start)} is at or past the end of the ${formatTimestamp(probe.durationSeconds)} video`,
      'VIDEO_WINDOW_INVALID',
    )
  }
}

/**
 * Register `read_video` while an attachment store is mounted.
 * @param ctx - registration scope; disposing it removes the tool.
 * @param config - validated FFmpeg location and frame budget.
 */
export function apply(ctx: Context, config: Config): void {
  const decoder: Decoder = {
    ffmpeg: config.ffmpegPath, ffprobe: config.ffprobePath, timeoutMs: config.timeoutSeconds * 1000, run: runProgram,
  }
  ctx.inject(['attachments'], (scope) => {
    scope.tools.register(defineTool({
      name: 'read_video',
      description: 'Read a video file (MP4, WebM, MOV, MKV, AVI, GIF and other formats FFmpeg decodes) as keyframes with '
        + 'timestamps: taken where the picture changes, plus regular samples. Use start and end to look closer at one part.',
      parameters: {
        file_path: { type: 'string', required: true, description: 'Path to the video file, resolved by the filesystem backend.' },
        start: { type: 'number', description: 'Seconds from the start of the video where sampling begins; default 0.' },
        end: { type: 'number', description: 'Seconds from the start of the video where sampling ends; default the end.' },
        max_frames: { type: 'integer', description: `Most frames returned, from 1 to ${config.maxFrames}; default ${config.maxFrames}.` },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            path: { type: 'string', required: true, description: 'Canonical absolute path in the filesystem execution world.' },
            duration: { type: 'number' },
            width: { type: 'integer', required: true },
            height: { type: 'integer', required: true },
            start: { type: 'number', required: true },
            end: { type: 'number' },
            thinned: { type: 'boolean', required: true },
            frames: { type: 'array', required: true, items: FRAME_SCHEMA },
          },
        },
        render: (_args, value) => videoReadContent(value),
        presentationMeta: (_args, value) => ({ path: value.path }),
      },
      // Frames are content-addressed attachments and each call decodes into its own directory.
      isConcurrencySafe: () => true,
      async execute(args, exec) {
        if (args.file_path.trim().length === 0) throw new ToolArgsError(['file_path must be a non-empty string'])
        const attachments = scope.get('attachments')
        if (attachments === undefined) {
          throw new ToolContextUnavailableError(`cannot read "${args.file_path}" as video: no attachment service is mounted`)
        }
        const limits = attachments.imageLimits
        const window = windowArguments(args, Math.min(config.maxFrames, limits.maxImagesPerMessage))
        await assertRouteCanUseFrames(scope, exec, args.file_path)

        const cwd = exec.agent === undefined ? undefined : await scope.workingDirectory.ensure(exec.agent, exec.signal)
        const target = await scope.fs.resolve(args.file_path, { ...cwd === undefined ? {} : { cwd }, signal: exec.signal })
        const info = await scope.fs.stat(target, exec.signal)
        if (info === undefined) {
          scope.emit('fs/observed', target, { kind: 'absent' }, exec)
          throw new FsError(`cannot read "${target.displayPath}": not found`, 'FS_NOT_FOUND')
        }
        if (info.type !== 'file') throw new FsError(`cannot read "${target.displayPath}": not a regular file`, 'FS_NOT_REGULAR_FILE')
        // FFmpeg opens the file itself, so it must be the same file on this computer; one byte read through the
        // filesystem backend confirms this call may read it at all.
        const path = scope.fs.processPath(target)
        if (scope.fs.processPathFromHostPath(path) !== path) {
          throw new VideoError(`cannot read "${target.displayPath}": the file is not on this computer; copy it into a local folder first`, 'VIDEO_NOT_LOCAL')
        }
        await scope.fs.readByteRange(target, { offset: 0, length: 1 }, exec.signal)

        const probe = await probeVideo(path, target.displayPath, decoder, exec.signal)
        assertWindowInside(probe, window.start, target.displayPath)
        const workDirectory = await mkdtemp(join(tmpdir(), 'dsh-read-video-'))
        let sampled
        try {
          sampled = await sampleFrames(path, target.displayPath, window, probe, window.maxFrames, decoder, workDirectory, exec.signal)
        } finally {
          await rm(workDirectory, { recursive: true, force: true })
        }
        if (sampled.frames.length === 0) {
          throw new VideoError(`cannot read "${target.displayPath}": no frame could be decoded in the selected window`, 'VIDEO_UNREADABLE')
        }
        const stem = basename(target.displayPath)
        let refs: readonly ImageAttachmentRef[]
        try {
          refs = await attachments.saveImages(sampled.frames.map(frame => ({
            data: frame.data, mediaType: 'image/jpeg' as const, name: `${stem}@${formatTimestamp(frame.timeSeconds)}.jpg`,
          })))
        } catch (error) {
          if (!(error instanceof AttachmentError)) throw error
          throw new AttachmentError(`cannot read "${target.displayPath}": ${error.message} Read fewer frames with max_frames, or a shorter window.`, error.code, { cause: error })
        }
        scope.emit('fs/observed', target, { kind: 'present', version: info.version }, exec)
        return {
          path,
          ...probe.durationSeconds === undefined ? {} : { duration: probe.durationSeconds },
          width: probe.width,
          height: probe.height,
          start: window.start,
          ...window.end === undefined ? {} : { end: window.end },
          thinned: sampled.sampled > sampled.frames.length,
          frames: sampled.frames.map((frame, index) => {
            // saveImages returns one reference per input, in input order.
            const ref = refs[index] as ImageAttachmentRef
            if (ref.mediaType === 'image/gif') {
              throw new Error(`cannot read "${target.displayPath}": the attachment service stored a JPEG frame as GIF`)
            }
            const { attachmentId, mediaType, bytes, width, height } = ref
            return { time: frame.timeSeconds, attachmentId, mediaType, bytes, width, height }
          }),
        } satisfies VideoReadValue
      },
      presentCall(args): GenericCallView {
        return { card: 'generic', title: `Read video ${args.file_path}`, kind: 'read', locations: [{ path: args.file_path }] }
      },
    }))
  })
}
