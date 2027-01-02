/** One serial Whisper worker with request-owned cancellation and idle reclamation. */
import { randomBytes } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import type { Context } from '@hackdevcode/cordis'
import type { SubprocessHandle } from '@hackdevcode/dsh-subprocess'
import type {
  SpeechInput,
  SpeechPreparationOptions,
  SpeechPreparationState,
  SpeechPreparationStep,
  SpeechPreparationStepKind,
  Transcript,
} from '@hackdevcode/dsh-experimental-speech-to-text/types'
import { deadline } from '@hackdevcode/dsh-timeout'
import { z } from 'zod'
import type { Config } from './config.ts'
import { SpeechDownloadError } from './download-error.ts'
import { SpeechWhisperError } from './error.ts'
import type { WhisperTranscript } from './inference.ts'
import { boundWhisperPrompt, SpeechInputError } from './input.ts'
import { INITIAL_PROMPT_HEADER } from './process-server.ts'
import { inspectRuntime, prepareIndic, indicBegun, prepareRouter, prepareRuntime, prepareTiny, usesTiny, type RuntimeLock, type RuntimePaths } from './runtime.ts'

const transcriptSchema = z.object({
  text: z.string(),
  audioSeconds: z.number().nonnegative(),
  inferenceSeconds: z.number().nonnegative(),
  language: z.string().min(1).optional(),
  promptRejected: z.literal(true).optional(),
}).strict()

interface Worker {
  readonly handle: SubprocessHandle
  readonly url: string
  readonly token: string
  closed: boolean
}

/** Optional deterministic test hooks accepted by {@link WhisperWorker}. */
export interface WhisperWorkerInternals {
  readonly lockOverride?: RuntimeLock
  readonly workerEntry?: string
}

/** Wait for a cancellable operation without losing ownership of its eventual settlement. */
function waitFor<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const abort = (): void => {
      reject(
        signal.reason instanceof Error
          ? signal.reason
          : /* plain-error: AbortSignal fallback cancellation error when signal.reason is not an Error. */ new Error(
            'Speech operation cancelled',
          ),
      )
    }
    signal.addEventListener('abort', abort, { once: true })
    void pending.then(resolve, reject).finally(() => { signal.removeEventListener('abort', abort) })
  })
}

/** Recordings up to 30 seconds of 16 kHz 16-bit audio finish within a moment, so a cancelled one keeps the worker. */
const FINISH_CANCELLED_BYTES = 30 * 32_000 + 44

/**
 * Read one bounded worker readiness frame and reject exit before readiness.
 * @param handle - newly spawned worker with piped stdout.
 * @param limit - maximum readiness bytes.
 * @param signal - startup deadline or caller cancellation.
 * @returns dynamically allocated loopback port.
 */
export async function readReady(handle: SubprocessHandle, limit: number, signal: AbortSignal): Promise<number> {
  if (!handle.stdout) {
    throw new SpeechWhisperError('Speech worker stdout is unavailable', 'SPEECH_WHISPER_WORKER_FAILED')
  }
  signal.throwIfAborted()
  const stdout = handle.stdout
  let text = ''
  const pending = Promise.withResolvers<number>()
  const data = (chunk: Buffer): void => {
    text += chunk.toString('utf8')
    if (Buffer.byteLength(text) > limit) {
      pending.reject(new SpeechWhisperError('Speech worker readiness exceeded its byte limit', 'SPEECH_WHISPER_WORKER_FAILED'))
      return
    }
    const end = text.indexOf('\n')
    if (end < 0) return
    try {
      const value = z.object({ port: z.number().int().min(1).max(65535) }).strict().parse(JSON.parse(text.slice(0, end)))
      pending.resolve(value.port)
    } catch (error) {
      pending.reject(new SpeechWhisperError('Invalid speech worker readiness', 'SPEECH_WHISPER_WORKER_FAILED', { cause: error }))
    }
  }
  stdout.on('data', data)
  stdout.on('error', pending.reject)
  void handle.done.then(() => {
    const stderr = handle.collected.stderr?.readFrom(0).text ?? ''
    pending.reject(new SpeechWhisperError(`Speech worker exited before readiness: ${stderr}`, 'SPEECH_WHISPER_WORKER_FAILED'))
  }, pending.reject)
  try {
    return await waitFor(pending.promise, signal)
  } finally {
    stdout.off('data', data)
    stdout.off('error', pending.reject)
    stdout.resume()
  }
}

/**
 * Decode a bounded worker HTTP response; malformed worker output fails the request.
 * @param response - private authenticated worker response.
 * @param limit - maximum bytes retained before JSON parsing.
 * @returns validated final transcript; marked input rejections throw {@link SpeechInputError}.
 */
export async function readTranscript(response: Response, limit: number): Promise<WhisperTranscript> {
  if (!response.body) {
    throw new SpeechWhisperError('Speech worker returned no response', 'SPEECH_WHISPER_WORKER_FAILED')
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.length
      if (length > limit) {
        throw new SpeechWhisperError('Speech transcript exceeded its byte limit', 'SPEECH_WHISPER_RESPONSE_TOO_LARGE')
      }
      chunks.push(value)
    }
  } finally {
    await reader.cancel()
    reader.releaseLock()
  }
  const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (!response.ok) {
    const failure = z.object({ error: z.string(), code: z.literal('invalid-input').optional() }).parse(value)
    if ((response.status === 400 || response.status === 413) && failure.code === 'invalid-input') {
      throw new SpeechInputError(failure.error)
    }
    throw new SpeechWhisperError(failure.error, 'SPEECH_WHISPER_WORKER_FAILED')
  }
  const parsed = transcriptSchema.parse(value)
  return {
    text: parsed.text,
    audioSeconds: parsed.audioSeconds,
    inferenceSeconds: parsed.inferenceSeconds,
    ...parsed.language === undefined ? {} : { language: parsed.language },
    ...parsed.promptRejected === true ? { promptRejected: true } : {},
  }
}

/** Own one local Whisper worker across recordings, and join every accepted job on disposal. */
export class WhisperWorker {
  private worker: Worker | undefined
  /** Whether a refused vocabulary prompt has already been reported for this worker's lifetime. */
  private promptRejectionReported = false
  private tail: Promise<void> = Promise.resolve()
  private pending = 0
  private readonly lifetime = new AbortController()
  private idle: ReturnType<typeof setTimeout> | undefined
  /** The background Whisper tiny download in flight, so a second inspection reuses it. */
  private routerFetch: Promise<void> | undefined
  private indicFetch: Promise<void> | undefined
  private tinyFetch: Promise<void> | undefined
  private runtime: RuntimePaths | undefined
  private state: SpeechPreparationState & { readonly steps: readonly SpeechPreparationStep[] }
  private readonly listeners = new Set<() => void>()
  private lastProgressAt = 0
  /** Configured origins available for explicit downloads; offline deployments expose no choices. */
  readonly downloadSources: readonly string[]
  private preparing: {
    kind: 'inspect' | 'prepare'
    abort: AbortController
    settled: Promise<void>
    completed: boolean
    downloadSource: string | undefined
  } | undefined

  /**
   * @param ctx - Host context owning subprocess spawning and logging.
   * @param config - validated local Whisper runtime configuration.
   * @param internals - optional deterministic test hooks.
   */
  constructor(
    private readonly ctx: Context,
    private readonly config: Config,
    private readonly internals: WhisperWorkerInternals = {},
  ) {
    if (config.modelDirectory !== undefined && config.vadModelPath !== undefined) {
      this.downloadSources = []
    } else {
      const configuredOrigins = config.modelOrigin === undefined ? config.modelOrigins : [config.modelOrigin]
      this.downloadSources = [...new Set(configuredOrigins.map(origin => new URL(origin).origin))]
    }
    const kinds: SpeechPreparationStepKind[] = ['check']
    if (config.modelDirectory === undefined) kinds.push('model')
    if (config.vadModelPath === undefined) kinds.push('vad')
    kinds.push('verify', 'load')
    this.state = { phase: 'unprepared', steps: kinds.map(kind => ({ kind, status: 'pending' })) }
  }

  /**
   * Read preparation readiness.
   * @returns the current Host-owned state.
   */
  snapshot(): SpeechPreparationState {
    return this.state
  }

  /**
   * Observe readiness.
   * @param listener - invalidation callback.
   * @returns subscription disposer.
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private publish(state: SpeechPreparationState): void {
    if (this.preparing && ['ready', 'standby', 'unprepared', 'failed', 'cancelled'].includes(state.phase)) {
      this.preparing.completed = true
    }
    const previous = this.state
    const steps = state.steps ?? previous.steps.map((item): SpeechPreparationStep => {
      if (state.phase === 'ready') return { ...item, status: 'complete' }
      if (state.step === 'check' && item.kind !== 'check') return { kind: item.kind, status: 'pending' }
      if (state.step === item.kind) {
        return item.status === 'running' ? item : { kind: item.kind, status: 'running', startedAt: Date.now() }
      }
      if (item.status !== 'running') return item
      if (state.phase === 'standby') return { ...item, status: 'cancelled' }
      if (state.phase === 'failed' || state.phase === 'cancelled') return { ...item, status: state.phase }
      return state.step === undefined ? item : { ...item, status: 'complete' }
    })
    this.state = { ...state, steps }
    const now = performance.now()
    if (
      state.phase === 'downloading'
      && previous.phase === 'downloading'
      && state.resource === previous.resource
      && state.completedBytes !== state.totalBytes
      && now - this.lastProgressAt < this.config.progressIntervalMs
    ) {
      return
    }
    this.lastProgressAt = now
    for (const listener of this.listeners) listener()
  }

  /**
   * Download the fast English route in the background for an install prepared before it existed; the next worker
   * start uses it. Recognition keeps using the main model meanwhile, and a failure only leaves the route off.
   */
  private fetchRouter(): void {
    // One download at a time: each inspection would otherwise start another 104 MB fetch of the same files.
    if (this.routerFetch !== undefined) return
    this.routerFetch = prepareRouter(this.config, this.lifetime.signal, this.internals.lockOverride).then((router) => {
      if (router === undefined || this.runtime === undefined || this.lifetime.signal.aborted) return
      this.runtime = { ...this.runtime, ...router }
    }, (error: unknown) => {
      this.ctx.logger.warn('Speech fast English route could not be downloaded; the main model transcribes everything', error)
    }).finally(() => { this.routerFetch = undefined })
  }

  /**
   * Download the Hindi and Nepali models once somebody has spoken one of these languages, so that nobody else pays for
   * 276 MB. Whisper keeps transcribing meanwhile; the worker is then restarted between two recordings to load them.
   */
  private fetchIndic(): void {
    if (this.indicFetch !== undefined || this.runtime === undefined || this.runtime.indicNeModel !== undefined) return
    this.indicFetch = prepareIndic(this.config, this.lifetime.signal, this.internals.lockOverride).then(async (indic) => {
      if (indic === undefined || this.runtime === undefined || this.lifetime.signal.aborted) return
      this.runtime = { ...this.runtime, ...indic }
      await this.reload()
    }).catch((error: unknown) => {
      if (this.lifetime.signal.aborted) return
      this.ctx.logger.warn('Speech models for Hindi and Nepali could not be downloaded; Whisper transcribes these languages', error)
    }).finally(() => { this.indicFetch = undefined })
  }

  /** Download tinyasr for an install that predates it, and use it from the next recording on. */
  private fetchTiny(): void {
    if (this.tinyFetch !== undefined || this.runtime === undefined || this.runtime.tinyEnglish !== undefined) return
    this.tinyFetch = prepareTiny(this.config, this.lifetime.signal, this.internals.lockOverride).then(async (tiny) => {
      if (tiny === undefined || this.runtime === undefined || this.lifetime.signal.aborted) return
      const before = this.runtime
      const { routerEncoder: _encoder, routerDecoder: _decoder, routerTokens: _tokens, ...rest } = before
      this.runtime = { ...rest, ...tiny }
      try {
        await this.reload()
      } catch (error) {
        this.lifetime.signal.throwIfAborted()
        // What worked before goes on working.
        this.runtime = before
        this.ctx.logger.warn('The speech worker could not start with tinyasr; Whisper transcribes everything', error)
      }
    }).catch((error: unknown) => {
      if (this.lifetime.signal.aborted) return
      this.ctx.logger.warn('The tinyasr speech models could not be downloaded; Whisper transcribes everything', error)
      if (this.runtime?.routerEncoder === undefined && this.config.fastEnglish) this.fetchRouter()
    }).finally(() => { this.tinyFetch = undefined })
  }

  /** Start a running worker afresh between two recordings, so that it loads what has been added. */
  private async reload(): Promise<void> {
    await this.enqueue(async (signal) => {
      // Looked at in the queue: a worker that was just starting has the old files and is restarted as well.
      if (this.worker === undefined) return
      await this.stop()
      try {
        await this.start(signal)
      } catch (error) {
        // The next recording tries again.
        this.publish({ phase: 'standby' })
        throw error
      }
    }, this.lifetime.signal)
  }

  /** Inspect disk caches on activation; valid resources enter standby without starting a worker. */
  inspect(): void {
    this.runPreparation('inspect', async (signal) => {
      using inspection = deadline(signal, this.config.prepareTimeoutMs, 'SPEECH_PREPARE_TIMEOUT')
      this.publish({ phase: 'checking', step: 'check', startedAt: Date.now() })
      const runtime = await inspectRuntime(this.config, inspection.signal, this.internals.lockOverride)
      inspection.signal.throwIfAborted()
      this.runtime = runtime
      if (runtime !== undefined && runtime.tinyEnglish === undefined) {
        if (usesTiny(this.config, this.internals.lockOverride)) this.fetchTiny()
        else if (runtime.routerEncoder === undefined && this.config.fastEnglish) this.fetchRouter()
      }
      if (runtime !== undefined && await indicBegun(this.config)) this.fetchIndic()
      this.publish({
        phase: runtime ? 'standby' : 'unprepared',
        steps: this.state.steps.map(({ kind }) => ({
          kind,
          status: kind === 'check' || (runtime !== undefined && kind !== 'load') ? 'complete' : 'pending',
        })),
      })
    })
  }

  /**
   * Start or join one Host-owned preparation task with a fixed download source.
   * @param options - omitted source uses deployment policy; a manual source must be advertised and disables fallback.
   */
  prepare(options: SpeechPreparationOptions = {}): void {
    const source = options.downloadSource
    if (source !== undefined && !this.downloadSources.includes(source)) {
      throw new SpeechWhisperError('Speech download source is unavailable', 'SPEECH_WHISPER_INVALID_SOURCE')
    }
    const config = source === undefined ? this.config : Object.assign({}, this.config, { modelOrigin: source })
    this.runPreparation('prepare', async (signal) => { await this.start(signal, config) }, source)
  }

  private runPreparation(
    kind: 'inspect' | 'prepare',
    run: (signal: AbortSignal) => Promise<void>,
    downloadSource?: string,
  ): void {
    if (this.preparing?.kind === 'prepare' && this.preparing.downloadSource !== downloadSource) {
      throw new SpeechWhisperError('Cancel preparation before changing its download source', 'SPEECH_WHISPER_CONFLICT')
    }
    if (this.worker) return
    if (this.preparing && (kind === 'inspect' || this.preparing.kind === 'prepare')) return
    this.lifetime.signal.throwIfAborted()
    const abort = new AbortController()
    const task = { kind, abort, settled: Promise.resolve(), completed: false, downloadSource }
    this.preparing = task
    task.settled = this.enqueue(run, abort.signal)
      .catch((error: unknown) => {
        if (this.lifetime.signal.aborted) return
        if (abort.signal.aborted) {
          this.publish({ phase: 'cancelled' })
          return
        }
        this.publish({
          phase: 'failed',
          message: error instanceof Error ? error.message : String(error),
          ...error instanceof SpeechDownloadError ? { download: error.download } : {},
        })
      }).finally(() => { if (this.preparing === task) this.preparing = undefined })
  }

  /**
   * Cancel unfinished preparation; completed readiness is retained.
   * @returns after its queued or active work settles.
   */
  async cancel(): Promise<void> {
    const task = this.preparing
    if (!task) return
    if (!task.completed) {
      this.publish({ phase: 'cancelling', startedAt: Date.now() })
      task.abort.abort(
        /* plain-error: AbortSignal cancellation reason for cancelling Whisper preparation. */ new Error(
          'Speech preparation cancelled',
        ),
      )
    }
    await task.settled
  }

  /**
   * Queue one bounded recording. Cancelling settles the caller at once. A short recording whose inference has begun is
   * finished in the background and its text dropped, because ending the worker would make the next recording wait
   * for the model to load again; a long one ends the worker.
   * Verified resources accept recordings while the worker wakes; other preparation states reject without downloading.
   * @param input - complete WAV, language hint, and optional vocabulary prompt.
   * @param signal - caller cancellation.
   * @returns recognized text and optional detected language; cancelled waiting jobs never acquire the worker.
   */
  async transcribe(input: SpeechInput, signal: AbortSignal): Promise<Transcript> {
    if (input.audio.byteLength > FINISH_CANCELLED_BYTES) {
      return await this.enqueue(async combined => await this.execute(input, combined), signal)
    }
    return await waitFor(this.enqueue(async () => await this.execute(input, this.lifetime.signal), signal), signal)
  }

  private async enqueue<T>(run: (signal: AbortSignal) => Promise<T>, signal: AbortSignal): Promise<T> {
    const combined = AbortSignal.any([signal, this.lifetime.signal])
    combined.throwIfAborted()
    if (this.pending >= this.config.maxPending) {
      throw new SpeechWhisperError('Speech transcription queue is full', 'SPEECH_WHISPER_QUEUE_FULL')
    }
    clearTimeout(this.idle)
    this.pending++
    // A cancelled recording frees its place at once, although a running one is still finished in the background.
    let counted = true
    const release = (): void => {
      if (counted) this.pending--
      counted = false
    }
    combined.addEventListener('abort', release, { once: true })
    const job = this.tail.then(async () => {
      combined.throwIfAborted()
      return await run(combined)
    })
    this.tail = job.then(() => undefined, () => undefined).finally(() => {
      combined.removeEventListener('abort', release)
      release()
      if (this.pending === 0 && !this.lifetime.signal.aborted && this.config.idleTimeoutMs > 0) {
        this.idle = setTimeout(() => {
          this.tail = this.tail.then(async () => { await this.stop() })
          void this.tail.catch((error: unknown) => { this.ctx.logger.warn('Speech worker idle cleanup failed', error) })
        }, this.config.idleTimeoutMs)
      }
    })
    return await job
  }

  private async start(signal: AbortSignal, preparationConfig: Config = this.config): Promise<Worker> {
    if (this.worker?.closed) await this.stop()
    if (this.worker) return this.worker
    using setup = deadline(signal, this.config.prepareTimeoutMs, 'SPEECH_PREPARE_TIMEOUT')
    const cached = this.runtime !== undefined
    if (!cached) this.publish({ phase: 'checking', step: 'check', startedAt: Date.now() })
    const runtime = this.runtime ?? await prepareRuntime(
      this.ctx,
      preparationConfig,
      setup.signal,
      (state) => { this.publish(state) },
      this.internals.lockOverride,
    )
    this.runtime = runtime
    setup.signal.throwIfAborted()
    this.publish({ phase: cached ? 'waking' : 'loading', step: 'load', startedAt: Date.now() })
    await mkdir(this.config.dataRoot, { recursive: true })
    const token = randomBytes(32).toString('hex')
    const workerEntry = this.internals.workerEntry ?? runtime.worker
    let tsxLoader: string | undefined
    if (workerEntry.endsWith('.ts')) {
      tsxLoader = typeof import.meta.resolve === 'function'
        ? import.meta.resolve('tsx/esm')
        : pathToFileURL(createRequire(import.meta.url).resolve('tsx/esm')).href
    }
    const handle = this.ctx.subprocess.spawn({
      argv: [
        process.execPath,
        ...tsxLoader === undefined ? [] : ['--import', tsxLoader],
        workerEntry,
        JSON.stringify(Object.assign({}, this.config, runtime)),
      ],
      cwd: this.config.dataRoot,
      graceMs: this.config.graceMs,
      env: { DSH_SPEECH_TOKEN: token, ELECTRON_RUN_AS_NODE: '1' },
      stdio: { stdin: 'ignore', stdout: 'pipe', stderr: { maxBytes: this.config.maxLogBytes } },
    })
    try {
      const port = await readReady(handle, this.config.maxLogBytes, setup.signal)
      const worker: Worker = { handle, url: `http://127.0.0.1:${port}`, token, closed: false }
      this.worker = worker
      this.publish({ phase: 'ready' })
      const exited = (): void => {
        if (!worker.closed) {
          worker.closed = true
          this.publish({ phase: 'standby' })
        }
      }
      void handle.done.then(exited, exited)
      return worker
    } catch (error) {
      handle.terminate()
      await handle.waitForExit()
      throw error
    }
  }

  private async execute(input: SpeechInput, signal: AbortSignal): Promise<Transcript> {
    const phase = this.state.phase
    if (phase !== 'ready' && phase !== 'standby') {
      if (phase === 'failed' && this.state.message) {
        throw new SpeechWhisperError(`Local Whisper preparation failed: ${this.state.message}`, 'SPEECH_WHISPER_NOT_READY')
      }
      throw new SpeechWhisperError('Prepare the local Whisper speech provider before recording', 'SPEECH_WHISPER_NOT_READY')
    }
    try {
      const worker = await this.start(signal)
      using call = deadline(signal, this.config.inferenceTimeoutMs, 'SPEECH_INFERENCE_TIMEOUT')
      const headers: Record<string, string> = {
        authorization: `Bearer ${worker.token}`,
        'content-type': 'audio/wav',
      }
      const trimmedPrompt = boundWhisperPrompt(input.initialPrompt)
      if (trimmedPrompt) {
        headers[INITIAL_PROMPT_HEADER] = Buffer.from(trimmedPrompt, 'utf8').toString('base64')
      }
      const response = await fetch(`${worker.url}/transcribe?language=${encodeURIComponent(input.language)}`, {
        method: 'POST',
        headers,
        body: Buffer.from(input.audio),
        signal: call.signal,
      })
      const { promptRejected, ...result } = await readTranscript(response, this.config.maxResponseBytes).catch((error: unknown) => {
        call.signal.throwIfAborted()
        throw error
      })
      call.signal.throwIfAborted()
      if (promptRejected === true && !this.promptRejectionReported) {
        // Without the prompt, names such as "Hack Dev Code" are not biased into recognition; say so once per worker.
        this.promptRejectionReported = true
        this.ctx.logger.warn('Speech recognition engine refused the vocabulary prompt (initial_prompt); personal vocabulary is not applied to recognition')
      }
      if (result.language === 'ne' || (result.language === 'hi' && this.runtime?.tinyEnglish === undefined)) this.fetchIndic()
      return result
    } catch (error) {
      if (error instanceof SpeechInputError) throw error
      await this.stop()
      this.publish({ phase: 'standby' })
      throw error
    }
  }

  private async stop(): Promise<void> {
    const worker = this.worker
    if (!worker) return
    worker.closed = true
    worker.handle.terminate()
    await worker.handle.waitForExit()
    this.worker = undefined
    this.publish({ phase: 'standby' })
  }

  /**
   * Stop the local recognizer.
   * @returns after admission closes, queued jobs settle, and the managed worker exits.
   */
  async dispose(): Promise<void> {
    this.listeners.clear()
    this.lifetime.abort(
      /* plain-error: AbortSignal cancellation reason for disposing the Whisper provider. */ new Error(
        'Whisper provider disposed',
      ),
    )
    clearTimeout(this.idle)
    try {
      await this.tail
    } finally {
      await this.stop()
    }
    await this.preparing?.settled
  }
}
