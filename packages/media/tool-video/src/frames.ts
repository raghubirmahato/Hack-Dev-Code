/**
 * Keyframe sampling through FFmpeg: probe a video, select frames at scene changes plus regular samples, and thin
 * the selection to a frame budget while keeping it spread over the window.
 * @module @hackdevcode/dsh-tool-video/frames
 */

import { execFile } from 'node:child_process'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { VideoError } from './error.ts'

const execFileAsync = promisify(execFile)

/** Largest width and height of a returned frame; larger video is scaled down with its aspect ratio kept. */
export const MAX_FRAME_DIMENSION = 1280

/** Regular sample interval when the video does not report its duration (common for recorded WebM). */
const UNKNOWN_DURATION_INTERVAL_SECONDS = 5

/** Most candidate frames sampled per returned frame before thinning. */
const CANDIDATES_PER_FRAME = 8

/** FFmpeg scene score above which a frame counts as a scene change (0 = identical, 1 = completely different). */
const SCENE_THRESHOLD = 0.3

/** Runs a program and resolves with its output; rejects like `execFile` (an `ENOENT` code for a missing program). */
export type RunProgram = (
  file: string, args: readonly string[], options: { signal?: AbortSignal; timeoutMs: number },
) => Promise<{ stdout: string; stderr: string }>

/**
 * Run a program hidden from the desktop with a bounded time and output.
 * @param file - the program.
 * @param args - its arguments.
 * @param options - cancellation and the time bound.
 * @returns the program's standard output and error.
 */
export const runProgram: RunProgram = async (file, args, options) => {
  const { stdout, stderr } = await execFileAsync(file, args, {
    encoding: 'utf8', timeout: options.timeoutMs, windowsHide: true, maxBuffer: 8 * 1024 * 1024,
    ...options.signal === undefined ? {} : { signal: options.signal },
  })
  return { stdout, stderr }
}

/** The FFmpeg programs and how to run them. */
export interface Decoder {
  /** The `ffmpeg` executable. */
  readonly ffmpeg: string
  /** The `ffprobe` executable. */
  readonly ffprobe: string
  /** Most milliseconds one probe or extraction may take. */
  readonly timeoutMs: number
  /** Runs the programs; tests replace it. */
  readonly run: RunProgram
}

/** What a probe learns about a video. */
export interface VideoProbe {
  /** Length in seconds, or undefined when the container does not record it. */
  readonly durationSeconds?: number
  readonly width: number
  readonly height: number
}

/** One sampled frame. */
export interface SampledFrame {
  /** Seconds from the start of the video. */
  readonly timeSeconds: number
  /** JPEG bytes. */
  readonly data: Uint8Array
}

/** The part of the video to sample, in seconds from its start. */
export interface VideoWindow {
  readonly start: number
  readonly end?: number
}

/** The platform's install hint for FFmpeg. */
function installHint(platform: NodeJS.Platform): string {
  if (platform === 'win32') return 'ask the user to install it (for example `winget install Gyan.FFmpeg`) and restart Hack Dev Code'
  if (platform === 'darwin') return 'ask the user to install it (for example `brew install ffmpeg`)'
  return 'ask the user to install it (for example `sudo apt install ffmpeg`)'
}

/** Translate a program failure into a classified video failure. */
function decoderFailure(displayPath: string, program: string, error: unknown, platform: NodeJS.Platform): unknown {
  if (typeof error !== 'object' || error === null) return error
  const failure = error as NodeJS.ErrnoException & { killed?: boolean; signal?: string; stderr?: string }
  if (failure.name === 'AbortError') return error
  if (failure.code === 'ENOENT') {
    return new VideoError(`cannot read "${displayPath}": ${program} (FFmpeg) is not installed; ${installHint(platform)}`, 'VIDEO_DECODER_UNAVAILABLE', { cause: error })
  }
  if (failure.killed === true || failure.signal === 'SIGTERM') {
    return new VideoError(`cannot read "${displayPath}": decoding took too long; read a shorter window with start and end`, 'VIDEO_TIMED_OUT', { cause: error })
  }
  const detail = (failure.stderr ?? '').trim().split(/\r?\n/u).filter(line => line.trim() !== '').slice(-2).join(' ')
  return new VideoError(`cannot read "${displayPath}": the file could not be decoded as video${detail === '' ? '' : ` (${detail})`}`, 'VIDEO_UNREADABLE', { cause: error })
}

/** A positive finite number from an FFprobe field, or undefined. */
function positive(value: unknown): number | undefined {
  const number = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN
  return Number.isFinite(number) && number > 0 ? number : undefined
}

/**
 * Read the length and frame size of a video.
 * @param path - the video file on this computer.
 * @param displayPath - the path named in failures.
 * @param decoder - the FFmpeg programs.
 * @param signal - cancellation of the tool call.
 * @param platform - the operating system, for the install hint.
 * @returns the probe result.
 * @throws VideoError when FFmpeg is missing or the file has no video stream.
 */
export async function probeVideo(
  path: string, displayPath: string, decoder: Decoder, signal?: AbortSignal, platform: NodeJS.Platform = process.platform,
): Promise<VideoProbe> {
  let stdout: string
  try {
    ({ stdout } = await decoder.run(decoder.ffprobe, [
      '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'format=duration:stream=width,height,duration', '-of', 'json', path,
    ], { timeoutMs: decoder.timeoutMs, ...signal === undefined ? {} : { signal } }))
  } catch (error) {
    throw decoderFailure(displayPath, 'ffprobe', error, platform)
  }
  let parsed: { streams?: { width?: unknown; height?: unknown; duration?: unknown }[]; format?: { duration?: unknown } }
  try {
    parsed = JSON.parse(stdout) as typeof parsed
  } catch (error) {
    throw new VideoError(`cannot read "${displayPath}": ffprobe returned output that is not JSON`, 'VIDEO_UNREADABLE', { cause: error })
  }
  const stream = parsed.streams?.[0]
  const width = positive(stream?.width)
  const height = positive(stream?.height)
  if (stream === undefined || width === undefined || height === undefined) {
    throw new VideoError(`cannot read "${displayPath}": the file has no video stream`, 'VIDEO_UNREADABLE')
  }
  const durationSeconds = positive(parsed.format?.duration) ?? positive(stream.duration)
  return { width, height, ...durationSeconds === undefined ? {} : { durationSeconds } }
}

/**
 * The FFmpeg `select` expression: the first frame, scene changes at least `minGap` apart, and a regular sample
 * whenever `interval` passes without one. Commas are escaped for the filter graph.
 * @param windowSeconds - length of the sampled window, or undefined when unknown.
 * @param maxFrames - the frame budget the selection is later thinned to.
 * @returns the select expression.
 */
export function selectExpression(windowSeconds: number | undefined, maxFrames: number): string {
  // Regular samples spend about half the budget. Scene changes are spaced only enough to bound the candidates to
  // CANDIDATES_PER_FRAME per frame: FFmpeg flags a change on one frame only, so a wide gap would lose it for good.
  const interval = windowSeconds === undefined ? UNKNOWN_DURATION_INTERVAL_SECONDS : Math.max(windowSeconds * 2 / maxFrames, 0.5)
  const minGap = windowSeconds === undefined ? 0.5 : Math.max(windowSeconds / (maxFrames * CANDIDATES_PER_FRAME), 0.1)
  const round = (value: number): string => String(Math.round(value * 1000) / 1000)
  return `isnan(prev_selected_t)+gt(scene\\,${SCENE_THRESHOLD})*gte(t-prev_selected_t\\,${round(minGap)})`
    + `+gte(t-prev_selected_t\\,${round(interval)})`
}

/**
 * Thin frames to a budget, keeping the first frame and the spread over time: the frame closest to its predecessor
 * goes first, the later of two equally close frames before the earlier.
 * @param frames - frames in time order.
 * @param maxFrames - the most frames kept.
 * @returns at most `maxFrames` frames in time order.
 */
export function thinFrames<T extends { readonly timeSeconds: number }>(frames: readonly T[], maxFrames: number): T[] {
  const kept = [...frames]
  while (kept.length > maxFrames && kept.length > 1) {
    let drop = 1
    let smallest = Number.POSITIVE_INFINITY
    for (let index = 1; index < kept.length; index += 1) {
      const gap = (kept[index] as T).timeSeconds - (kept[index - 1] as T).timeSeconds
      if (gap <= smallest) {
        smallest = gap
        drop = index
      }
    }
    kept.splice(drop, 1)
  }
  return kept
}

/**
 * Sample frames of one window of a video into `workDirectory` and read them back.
 * @param path - the video file on this computer.
 * @param displayPath - the path named in failures.
 * @param window - the part of the video to sample.
 * @param probe - the video's probe result.
 * @param maxFrames - the frame budget.
 * @param decoder - the FFmpeg programs.
 * @param workDirectory - an empty directory the frames are written to; the caller removes it.
 * @param signal - cancellation of the tool call.
 * @param platform - the operating system, for the install hint.
 * @returns the frames in time order, and how many were sampled before thinning.
 * @throws VideoError when decoding fails or takes too long.
 */
export async function sampleFrames(
  path: string, displayPath: string, window: VideoWindow, probe: VideoProbe, maxFrames: number, decoder: Decoder,
  workDirectory: string, signal?: AbortSignal, platform: NodeJS.Platform = process.platform,
): Promise<{ frames: SampledFrame[]; sampled: number }> {
  const end = window.end ?? probe.durationSeconds
  const windowSeconds = end === undefined ? undefined : end - window.start
  const scale = `scale=w='min(${MAX_FRAME_DIMENSION},iw)':h='min(${MAX_FRAME_DIMENSION},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2`
  const args = [
    '-hide_banner', '-nostdin', '-nostats',
    ...window.start > 0 ? ['-ss', String(window.start)] : [],
    ...window.end === undefined ? [] : ['-t', String(window.end - window.start)],
    '-i', path, '-an', '-sn', '-dn',
    '-vf', `select='${selectExpression(windowSeconds, maxFrames)}',showinfo,${scale}`,
    '-fps_mode', 'vfr', '-frames:v', String(maxFrames * CANDIDATES_PER_FRAME + 2), '-q:v', '3', '-f', 'image2',
    join(workDirectory, 'frame-%05d.jpg'),
  ]
  let stderr: string
  try {
    ({ stderr } = await decoder.run(decoder.ffmpeg, args, { timeoutMs: decoder.timeoutMs, ...signal === undefined ? {} : { signal } }))
  } catch (error) {
    throw decoderFailure(displayPath, 'ffmpeg', error, platform)
  }
  // `showinfo` logs one line per selected frame; input seeking restarts timestamps at zero.
  const times = [...stderr.matchAll(/\bn:\s*\d+\s+pts:\s*-?\d+\s+pts_time:(-?[\d.]+)/gu)]
    .map(match => window.start + Math.max(Number(match[1]), 0))
  const files = (await readdir(workDirectory)).filter(file => /^frame-\d{5}\.jpg$/u.test(file)).sort()
  const count = Math.min(times.length, files.length)
  const frames: SampledFrame[] = []
  for (let index = 0; index < count; index += 1) {
    frames.push({ timeSeconds: times[index] as number, data: await readFile(join(workDirectory, files[index] as string)) })
  }
  return { frames: thinFrames(frames, maxFrames), sampled: count }
}

/**
 * Format seconds as `m:ss.s`, or `h:mm:ss.s` from one hour.
 * @param seconds - non-negative seconds.
 * @returns the timestamp text.
 */
export function formatTimestamp(seconds: number): string {
  const tenths = Math.round(seconds * 10)
  const hours = Math.floor(tenths / 36_000)
  const minutes = Math.floor((tenths % 36_000) / 600)
  const rest = ((tenths % 600) / 10).toFixed(1).padStart(4, '0')
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`
}
