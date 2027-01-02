/** tinyasr (Apache-2.0) as WebAssembly: recognition of one language at a time, and spoken language identification. */
import { readFileSync } from 'node:fs'
import { Worker } from 'node:worker_threads'
import { gunzipSync } from 'node:zlib'
import { SpeechWhisperError } from './error.ts'

/** Languages transcribed here. Nepali is only identified: there is no tinyasr model for it. */
export type TinyLanguage = 'en' | 'hi'

/** Verified model files, gzipped as they are published, and the module that ships with this package. */
export interface TinyPaths {
  readonly wasm: string
  readonly englishModel: string
  readonly hindiModel: string
  readonly languageModel: string
  readonly vadModel: string
}

/** What was heard, and how sure the identification is, from 0 to 1. */
export interface HeardLanguage {
  readonly language: 'en' | 'hi' | 'ne'
  readonly probability: number
}

/** Recognition on 16 kHz mono samples; every call runs to its end on the calling thread and its helpers. */
export interface TinyEngine {
  /**
   * Tell English, Hindi and Nepali apart.
   * @param samples - one recording.
   * @returns the likeliest language, or undefined when there is no speech.
   */
  identify(samples: Float32Array): HeardLanguage | undefined
  /**
   * Transcribe one recording.
   * @param samples - one recording.
   * @param language - language to recognize.
   * @returns the text, empty when nothing was understood.
   */
  transcribe(samples: Float32Array, language: TinyLanguage): string
}

/** The functions used here; pointers and sizes are numbers. */
interface TinyExports {
  readonly __tls_size: WebAssembly.Global<'i32'>
  tinyasr_alloc(bytes: number): number
  tinyasr_dealloc(pointer: number, bytes: number): void
  tinyasr_load(model: number, modelBytes: number, vad: number, vadBytes: number, error: number, errorBytes: number): number
  tinyasr_web_parallel_for(): number
  tinyasr_web_task(task: number, context: number, index: number): void
  tinyasr_set_parallel_for(models: number, run: number, user: number, threads: number): void
  tinyasr_file_new(models: number, language: number, beam: number, error: number, errorBytes: number): number
  tinyasr_file_push(file: number, samples: number, count: number): void
  tinyasr_file_finish(file: number): void
  tinyasr_file_next(file: number): number
  tinyasr_file_free(file: number): void
  tinylid_load(model: number, bytes: number): number
  tinylid_set_vad(model: number, vad: number, bytes: number): number
  tinylid_set_parallel_for(model: number, run: number, user: number, threads: number): void
  tinylid_detect(model: number, samples: number, count: number, candidates: number,
    language: number, languageBytes: number, probability: number): number
}

/** Shared counters of one parallel step: step number, tasks, next task, helpers done, task, context, helpers started, failures. */
const STEP = 0
const COUNT = 1
const NEXT = 2
const DONE = 3
const TASK = 4
const CONTEXT = 5
const STARTED = 6
const FAILED = 7
/** Checks before a thread sleeps; the next step usually comes within microseconds. */
const SPIN = 2000
const HELPER_STACK_BYTES = 1 << 20
const HELPER_START_MS = 5_000
const ERROR_BYTES = 512

/** A helper thread: the same module on the shared memory with its own stack, running its share of every step. */
const HELPER_SOURCE = `
const { workerData: w } = require('node:worker_threads')
const env = { memory: w.memory, now: () => performance.now() / 1000, parallel_for() { throw new Error('nested parallel step') } }
const e = new WebAssembly.Instance(w.module, { env }).exports
e.__stack_pointer.value = w.stackTop
e.__wasm_init_tls(w.threadStorage)
const c = w.control
let seen = 0
Atomics.add(c, ${STARTED}, 1)
for (;;) {
  for (let k = 0; Atomics.load(c, ${STEP}) === seen; k++) if (k > ${SPIN}) Atomics.wait(c, ${STEP}, seen)
  seen = Atomics.load(c, ${STEP})
  const count = c[${COUNT}], task = c[${TASK}], context = c[${CONTEXT}]
  try {
    for (;;) { const i = Atomics.add(c, ${NEXT}, 1); if (i >= count) break; e.tinyasr_web_task(task, context, i) }
  } catch { Atomics.add(c, ${FAILED}, 1) }
  Atomics.add(c, ${DONE}, 1)
  Atomics.notify(c, ${DONE})
}`

/** One loaded module with its memory. */
class TinyModule implements TinyEngine {
  private readonly memory = new WebAssembly.Memory({ initial: 1024, maximum: 16_384, shared: true })
  private readonly control = new Int32Array(new SharedArrayBuffer(64))
  private readonly module: WebAssembly.Module
  private readonly exports: TinyExports
  private readonly helpers: Worker[] = []
  private readonly errorText: number
  private models: Readonly<Record<TinyLanguage, number>> = { en: 0, hi: 0 }
  private identifier = 0

  constructor(paths: TinyPaths) {
    this.module = new WebAssembly.Module(readFileSync(paths.wasm))
    const env = {
      memory: this.memory,
      now: () => performance.now() / 1000,
      parallel_for: (count: number, task: number, context: number) => { this.parallel(count, task, context) },
    }
    this.exports = new WebAssembly.Instance(this.module, { env }).exports as unknown as TinyExports
    this.errorText = this.exports.tinyasr_alloc(ERROR_BYTES)
  }

  /** Start the helper threads; without them everything runs on the calling thread, with the same results. */
  async startHelpers(threads: number): Promise<void> {
    const wanted = Math.max(0, threads - 1)
    let failed = false
    for (let index = 0; index < wanted; index += 1) {
      const helper = new Worker(HELPER_SOURCE, {
        eval: true,
        workerData: {
          module: this.module, memory: this.memory, control: this.control,
          stackTop: this.exports.tinyasr_alloc(HELPER_STACK_BYTES) + HELPER_STACK_BYTES,
          threadStorage: this.exports.tinyasr_alloc(this.exports.__tls_size.value),
        },
      })
      // Without a listener, a helper that cannot start would end the whole process.
      helper.on('error', () => {
        failed = true
        Atomics.add(this.control, FAILED, 1)
      })
      helper.unref()
      this.helpers.push(helper)
    }
    const deadline = Date.now() + HELPER_START_MS
    const starting = (): boolean => !failed && Atomics.load(this.control, STARTED) < wanted && Date.now() < deadline
    while (starting()) {
      await new Promise<void>((resolve) => { setTimeout(resolve, 2) })
    }
    if (Atomics.load(this.control, STARTED) < wanted) {
      await Promise.all(this.helpers.splice(0).map(helper => helper.terminate()))
      Atomics.store(this.control, FAILED, 0)
    }
  }

  load(paths: TinyPaths): void {
    const vad = gunzipSync(readFileSync(paths.vadModel))
    const vadPointer = this.put(vad)
    const model = (path: string): number => {
      const bytes = gunzipSync(readFileSync(path))
      const pointer = this.put(bytes)
      const models = this.exports.tinyasr_load(pointer, bytes.length, vadPointer, vad.length, this.errorText, ERROR_BYTES)
      this.exports.tinyasr_dealloc(pointer, bytes.length)
      if (models === 0) throw this.failure('model')
      if (this.helpers.length > 0) {
        this.exports.tinyasr_set_parallel_for(models, this.exports.tinyasr_web_parallel_for(), 0, this.helpers.length + 1)
      }
      return models
    }
    this.models = { en: model(paths.englishModel), hi: model(paths.hindiModel) }
    const language = gunzipSync(readFileSync(paths.languageModel))
    const pointer = this.put(language)
    this.identifier = this.exports.tinylid_load(pointer, language.length)
    this.exports.tinyasr_dealloc(pointer, language.length)
    if (this.identifier === 0 || this.exports.tinylid_set_vad(this.identifier, vadPointer, vad.length) !== 0) {
      throw new SpeechWhisperError('tinyasr could not load its language model', 'SPEECH_WHISPER_WORKER_FAILED')
    }
    if (this.helpers.length > 0) {
      this.exports.tinylid_set_parallel_for(this.identifier, this.exports.tinyasr_web_parallel_for(), 0, this.helpers.length + 1)
    }
    this.exports.tinyasr_dealloc(vadPointer, vad.length)
  }

  identify(samples: Float32Array): HeardLanguage | undefined {
    return this.withSamples(samples, pointer => this.withText('en,hi,ne', (candidates) => {
      const answer = this.exports.tinyasr_alloc(36)
      try {
        // The probability follows the 32 bytes of the code.
        const found = this.exports.tinylid_detect(this.identifier, pointer, samples.length, candidates, answer, 32, answer + 32)
        if (found !== 1) return undefined
        const language = this.text(answer)
        if (language !== 'en' && language !== 'hi' && language !== 'ne') return undefined
        return { language, probability: new DataView(this.memory.buffer).getFloat32(answer + 32, true) }
      } finally {
        this.exports.tinyasr_dealloc(answer, 36)
      }
    }))
  }

  transcribe(samples: Float32Array, language: TinyLanguage): string {
    return this.withSamples(samples, pointer => this.withText(language, (code) => {
      const file = this.exports.tinyasr_file_new(this.models[language], code, 0, this.errorText, ERROR_BYTES)
      if (file === 0) throw this.failure('recognition')
      try {
        this.exports.tinyasr_file_push(file, pointer, samples.length)
        this.exports.tinyasr_file_finish(file)
        let text = ''
        for (let piece = this.exports.tinyasr_file_next(file); piece !== 0; piece = this.exports.tinyasr_file_next(file)) {
          for (const word of JSON.parse(this.text(piece)) as { readonly text: string; readonly join?: boolean }[]) {
            text += word.join === true || text.length === 0 ? word.text : ` ${word.text}`
          }
        }
        return text.trim()
      } finally {
        this.exports.tinyasr_file_free(file)
      }
    }))
  }

  /** Run one step of the module on this thread and the helpers; returns when every helper is done with it. */
  private parallel(count: number, task: number, context: number): void {
    const control = this.control
    control[COUNT] = count
    control[TASK] = task
    control[CONTEXT] = context
    Atomics.store(control, NEXT, 0)
    Atomics.store(control, DONE, 0)
    Atomics.add(control, STEP, 1)
    Atomics.notify(control, STEP)
    for (;;) {
      const index = Atomics.add(control, NEXT, 1)
      if (index >= count) break
      this.exports.tinyasr_web_task(task, context, index)
    }
    for (let round = 0; ; round += 1) {
      const done = Atomics.load(control, DONE)
      if (done >= this.helpers.length) break
      if (round > SPIN) Atomics.wait(control, DONE, done, 1)
    }
    // Part of the step is missing, so the result would be wrong; the Host starts a new process after this.
    if (Atomics.load(control, FAILED) > 0) {
      throw new SpeechWhisperError('A tinyasr helper thread failed', 'SPEECH_WHISPER_WORKER_FAILED')
    }
  }

  private put(bytes: Uint8Array): number {
    const pointer = this.exports.tinyasr_alloc(bytes.length)
    new Uint8Array(this.memory.buffer).set(bytes, pointer)
    return pointer
  }

  private withSamples<T>(samples: Float32Array, use: (pointer: number) => T): T {
    const bytes = samples.length * 4
    const pointer = this.exports.tinyasr_alloc(bytes)
    try {
      new Float32Array(this.memory.buffer, pointer, samples.length).set(samples)
      return use(pointer)
    } finally {
      this.exports.tinyasr_dealloc(pointer, bytes)
    }
  }

  private withText<T>(text: string, use: (pointer: number) => T): T {
    const bytes = new TextEncoder().encode(`${text}\0`)
    const pointer = this.put(bytes)
    try {
      return use(pointer)
    } finally {
      this.exports.tinyasr_dealloc(pointer, bytes.length)
    }
  }

  /** A zero-terminated string; the decoder does not read shared memory, so the bytes are copied. */
  private text(pointer: number): string {
    const memory = new Uint8Array(this.memory.buffer)
    return new TextDecoder().decode(memory.slice(pointer, memory.indexOf(0, pointer)))
  }

  private failure(what: string): SpeechWhisperError {
    return new SpeechWhisperError(`tinyasr could not start its ${what}: ${this.text(this.errorText)}`, 'SPEECH_WHISPER_WORKER_FAILED')
  }
}

/**
 * Load both recognition models and the language identification.
 * @param paths - verified files.
 * @param threads - CPU threads to use.
 * @returns the engine, whose helper threads do not keep the process alive.
 */
export async function createTinyEngine(paths: TinyPaths, threads: number): Promise<TinyEngine> {
  const engine = new TinyModule(paths)
  await engine.startHelpers(threads)
  engine.load(paths)
  return engine
}
