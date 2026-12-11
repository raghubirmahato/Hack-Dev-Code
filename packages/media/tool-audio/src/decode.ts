/**
 * FFmpeg decoding to 16 kHz mono 16-bit PCM WAV plus pure-JS WAV parsing and encoding.
 * @module @hackdevcode/dsh-tool-audio/decode
 */

import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { AudioError } from './error.ts'

const execFileAsync = promisify(execFile)

/** Target sample rate expected by Silero VAD and Whisper ONNX models. */
export const TARGET_SAMPLE_RATE = 16_000

/** Runs an external decoder command; injectable for tests. */
export type RunAudioProgram = (
  file: string,
  args: readonly string[],
  options: { signal?: AbortSignal; timeoutMs: number },
) => Promise<{ stdout: string; stderr: string }>

/**
 * Run a subprocess hidden from the desktop with bounded output and timeout.
 * @param file - executable name or absolute path.
 * @param args - command-line arguments.
 * @param options - timeout and optional cancellation signal.
 * @returns captured stdout and stderr.
 */
export const runAudioProgram: RunAudioProgram = async (file, args, options) => {
  const { stdout, stderr } = await execFileAsync(file, args, {
    encoding: 'utf8',
    timeout: options.timeoutMs,
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
    ...options.signal === undefined ? {} : { signal: options.signal },
  })
  return { stdout, stderr }
}

/** Decoded mono floating-point audio samples. */
export interface DecodedPcmAudio {
  readonly sampleRate: number
  readonly samples: Float32Array
  readonly durationSeconds: number
}

/** Options for {@link decodeToPcm16kMono}. */
export interface AudioDecodeOptions {
  readonly ffmpegPath?: string
  readonly timeoutMs?: number
  readonly startSeconds?: number
  readonly endSeconds?: number
  readonly signal?: AbortSignal
  readonly run?: RunAudioProgram
  readonly platform?: NodeJS.Platform
}

function installHint(platform: NodeJS.Platform): string {
  if (platform === 'win32') return 'ask the user to install it (for example `winget install Gyan.FFmpeg`) and restart Hack Dev Code'
  if (platform === 'darwin') return 'ask the user to install it (for example `brew install ffmpeg`)'
  return 'ask the user to install it (for example `sudo apt install ffmpeg`)'
}

function classifyDecodeError(
  displayPath: string,
  error: unknown,
  platform: NodeJS.Platform,
  signal?: AbortSignal,
): unknown {
  if (signal?.aborted) return error
  if (typeof error !== 'object' || error === null) return error
  const failure = error as NodeJS.ErrnoException & { killed?: boolean; signal?: string; stderr?: string }
  if (failure.name === 'AbortError' || failure.code === 'ABORT_ERR') return error
  if (failure.code === 'ENOENT') {
    return new AudioError(
      `cannot read "${displayPath}": ffmpeg is not installed; ${installHint(platform)}`,
      'AUDIO_DECODER_UNAVAILABLE',
      { cause: error },
    )
  }
  if (failure.killed === true || failure.signal === 'SIGTERM') {
    return new AudioError(
      `cannot read "${displayPath}": audio decoding timed out; try a shorter start/end window`,
      'AUDIO_TIMED_OUT',
      { cause: error },
    )
  }
  const detail = (failure.stderr ?? '').trim().split(/\r?\n/u).filter(line => line.trim() !== '').slice(-2).join(' ')
  return new AudioError(
    `cannot read "${displayPath}": the file could not be decoded as audio${detail === '' ? '' : ` (${detail})`}`,
    'AUDIO_UNREADABLE',
    { cause: error },
  )
}

/**
 * Parse a 16-bit PCM mono WAV buffer into normalized `[-1, 1]` Float32 samples.
 * Walks RIFF chunks cleanly so non-minimal headers (`LIST`, `JUNK`, etc.) are supported.
 * @param bytes - raw WAV file contents.
 * @param displayPath - file path included in error diagnostics.
 * @returns sample rate, normalized samples, and duration in seconds.
 */
export function parsePcm16Wav(bytes: Uint8Array, displayPath = 'audio.wav'): DecodedPcmAudio {
  if (bytes.byteLength < 44) {
    throw new AudioError(`cannot read "${displayPath}": WAV buffer is too small`, 'AUDIO_UNREADABLE')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const tag = (offset: number): string =>
    String.fromCharCode(bytes[offset] ?? 0, bytes[offset + 1] ?? 0, bytes[offset + 2] ?? 0, bytes[offset + 3] ?? 0)
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') {
    throw new AudioError(`cannot read "${displayPath}": missing RIFF/WAVE header`, 'AUDIO_UNREADABLE')
  }
  let audioFormat: number | undefined
  let channels: number | undefined
  let sampleRate: number | undefined
  let bitsPerSample: number | undefined
  let dataOffset: number | undefined
  let dataSize = 0
  let offset = 12
  while (offset + 8 <= bytes.byteLength) {
    const id = tag(offset)
    const size = view.getUint32(offset + 4, true)
    const bodyStart = offset + 8
    const bodyEnd = Math.min(bytes.byteLength, bodyStart + size)
    if (id === 'fmt ' && bodyStart + 16 <= bodyEnd) {
      audioFormat = view.getUint16(bodyStart, true)
      channels = view.getUint16(bodyStart + 2, true)
      sampleRate = view.getUint32(bodyStart + 4, true)
      bitsPerSample = view.getUint16(bodyStart + 14, true)
    } else if (id === 'data') {
      dataOffset = bodyStart
      dataSize = bodyEnd - bodyStart
      if (audioFormat !== undefined) break
    }
    offset = bodyStart + size + (size % 2)
  }
  if (audioFormat !== 1 || bitsPerSample !== 16 || channels === undefined || channels < 1
    || sampleRate === undefined || sampleRate <= 0 || dataOffset === undefined) {
    throw new AudioError(
      `cannot read "${displayPath}": expected 16-bit PCM WAV audio`,
      'AUDIO_UNREADABLE',
    )
  }
  const totalFrames = Math.floor(dataSize / (2 * channels))
  const samples = new Float32Array(totalFrames)
  for (let frame = 0; frame < totalFrames; frame += 1) {
    let sum = 0
    for (let ch = 0; ch < channels; ch += 1) {
      sum += view.getInt16(dataOffset + (frame * channels + ch) * 2, true) / 32_768
    }
    samples[frame] = sum / channels
  }
  return { sampleRate, samples, durationSeconds: totalFrames / sampleRate }
}

/**
 * Encode normalized `[-1, 1]` mono Float32 samples into a standard 16-bit PCM WAV buffer.
 * @param samples - mono samples in `[-1, 1]`.
 * @param sampleRate - sample rate in Hz (default 16000).
 * @returns complete RIFF/WAVE bytes.
 */
export function encodePcm16Wav(samples: Float32Array, sampleRate = TARGET_SAMPLE_RATE): Uint8Array {
  const dataBytes = samples.length * 2
  const out = new Uint8Array(44 + dataBytes)
  const view = new DataView(out.buffer)
  const writeAscii = (offset: number, value: string): void => {
    for (let i = 0; i < value.length; i += 1) out[offset + i] = value.charCodeAt(i)
  }
  writeAscii(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  writeAscii(8, 'WAVE')
  writeAscii(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeAscii(36, 'data')
  view.setUint32(40, dataBytes, true)
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i] ?? 0))
    view.setInt16(44 + i * 2, clamped < 0 ? Math.round(clamped * 32_768) : Math.round(clamped * 32_767), true)
  }
  return out
}

/**
 * Decode any audio or video file on disk to 16 kHz mono PCM using FFmpeg.
 * @param filePath - absolute host path to the media file.
 * @param displayPath - path reported in failure messages.
 * @param options - FFmpeg path, time window, timeout, cancellation, and test seam.
 * @returns decoded 16 kHz mono samples and duration.
 */
export async function decodeToPcm16kMono(
  filePath: string,
  displayPath: string,
  options: AudioDecodeOptions = {},
): Promise<DecodedPcmAudio> {
  options.signal?.throwIfAborted()
  const startSeconds = options.startSeconds ?? 0
  if (!Number.isFinite(startSeconds) || startSeconds < 0) {
    throw new AudioError(`cannot read "${displayPath}": start must be zero or more seconds`, 'AUDIO_WINDOW_INVALID')
  }
  let span: number | undefined
  if (options.endSeconds !== undefined) {
    if (!Number.isFinite(options.endSeconds) || options.endSeconds <= startSeconds) {
      throw new AudioError(`cannot read "${displayPath}": end must be greater than start`, 'AUDIO_WINDOW_INVALID')
    }
    span = options.endSeconds - startSeconds
  }

  const ffmpeg = options.ffmpegPath ?? 'ffmpeg'
  const timeoutMs = options.timeoutMs ?? 300_000
  const run = options.run ?? runAudioProgram
  const platform = options.platform ?? process.platform
  const workDir = await mkdtemp(join(tmpdir(), 'dsh-tool-audio-'))
  const wavPath = join(workDir, 'decoded.wav')
  const args: string[] = ['-hide_banner', '-nostdin', '-v', 'error']
  if (startSeconds > 0) {
    args.push('-ss', String(startSeconds))
  }
  args.push('-i', filePath)
  if (span !== undefined) {
    args.push('-t', String(span))
  }
  args.push('-vn', '-sn', '-dn', '-ac', '1', '-ar', String(TARGET_SAMPLE_RATE), '-acodec', 'pcm_s16le', '-f', 'wav', '-y', wavPath)
  try {
    try {
      await run(ffmpeg, args, { timeoutMs, ...options.signal === undefined ? {} : { signal: options.signal } })
    } catch (error: unknown) {
      throw classifyDecodeError(displayPath, error, platform, options.signal)
    }
    options.signal?.throwIfAborted()
    const bytes = await readFile(wavPath)
    return parsePcm16Wav(bytes, displayPath)
  } finally {
    await rm(workDir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {
      // Temporary decode directory cleanup is best-effort after decoding completes or fails.
    })
  }
}
