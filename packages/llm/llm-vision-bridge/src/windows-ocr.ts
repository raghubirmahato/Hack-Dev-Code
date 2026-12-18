/**
 * A long-lived Windows OCR process: one PowerShell loads the Windows Runtime OCR engine once and then reads image
 * paths from its standard input, so each image after the first costs the recognition alone instead of a new process.
 * @module @hackdevcode/dsh-llm-vision-bridge/windows-ocr
 */
import { spawn } from 'node:child_process'
import type { Readable, Writable } from 'node:stream'
import { WINDOWS_OCR_SETUP, WINDOWS_OCR_RECOGNIZE, type OcrLine, type OcrPage, type OcrWord } from './ocr.ts'

/** Longest one recognition may take before the worker is replaced. */
const REQUEST_TIMEOUT_MS = 30_000

/** An idle worker is stopped after this long, so no process stays behind once images stop arriving. */
const IDLE_MS = 120_000

/**
 * The loop the worker runs: each input line is a request number and a base64 UTF-8 path; the answer is the image size
 * as `S <width> <height>`, each recognized line as `L <x> <y> <width> <height> <text>`, then `E <number> ok` or
 * `E <number> fail <reason>`. Paths are decoded as data and never become script text.
 */
export const WINDOWS_OCR_WORKER_SCRIPT = [
  WINDOWS_OCR_SETUP,
  String.raw`[Console]::OutputEncoding = [Text.Encoding]::UTF8`,
  String.raw`while ($true) {`,
  String.raw`  $request = [Console]::In.ReadLine()`,
  String.raw`  if ($null -eq $request) { break }`,
  String.raw`  $parts = $request.Split(' ')`,
  String.raw`  $id = $parts[0]`,
  String.raw`  try {`,
  String.raw`    $path = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($parts[1]))`,
  WINDOWS_OCR_RECOGNIZE,
  String.raw`    [Console]::Out.WriteLine('S ' + $bitmap.PixelWidth + ' ' + $bitmap.PixelHeight)`,
  String.raw`    foreach ($line in $result.Lines) {`,
  String.raw`      if ($line.Words.Count -eq 0) { continue }`,
  String.raw`      $x1 = [double]::MaxValue; $y1 = [double]::MaxValue; $x2 = 0.0; $y2 = 0.0`,
  String.raw`      foreach ($word in $line.Words) {`,
  String.raw`        $box = $word.BoundingRect`,
  String.raw`        $x1 = [Math]::Min($x1, $box.X); $y1 = [Math]::Min($y1, $box.Y)`,
  String.raw`        $x2 = [Math]::Max($x2, $box.X + $box.Width); $y2 = [Math]::Max($y2, $box.Y + $box.Height)`,
  String.raw`      }`,
  String.raw`      [Console]::Out.WriteLine('L ' + [int]$x1 + ' ' + [int]$y1 + ' ' + [int]($x2 - $x1) + ' ' + [int]($y2 - $y1) + ' ' + $line.Text)`,
  String.raw`      foreach ($word in $line.Words) { $box = $word.BoundingRect; [Console]::Out.WriteLine('W ' + [int]$box.X + ' ' + [int]$box.Y + ' ' + [int]$box.Width + ' ' + [int]$box.Height + ' ' + $word.Text) }`,
  String.raw`    }`,
  String.raw`    [Console]::Out.WriteLine('E ' + $id + ' ok')`,
  String.raw`  } catch {`,
  String.raw`    [Console]::Out.WriteLine('E ' + $id + ' fail ' + ($_.Exception.Message -replace '[\r\n]+', ' '))`,
  String.raw`  }`,
  String.raw`  [Console]::Out.Flush()`,
  String.raw`}`,
].join('\n')

/** The parts of a child process the worker uses; tests supply their own. */
export interface WorkerProcess {
  readonly stdin: Writable
  readonly stdout: Readable
  readonly stderr: Readable
  kill(): boolean
  on(event: 'exit', listener: (code: number | null) => void): this
  on(event: 'error', listener: (error: Error) => void): this
}

/** Starts the worker process. */
export type StartWorker = () => WorkerProcess

/** Start the real worker: Windows PowerShell, hidden, running {@link WINDOWS_OCR_WORKER_SCRIPT}. */
const startPowerShell: StartWorker = () => spawn('powershell.exe', [
  '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', WINDOWS_OCR_WORKER_SCRIPT,
], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })

/** One recognition waiting for its answer. */
interface Pending {
  readonly id: number
  readonly lines: Array<OcrLine & { words: OcrWord[] }>
  width: number
  height: number
  resolve(page: OcrPage): void
  reject(error: Error): void
}

/** One running worker and the requests it owes an answer. */
interface Running {
  readonly process: WorkerProcess
  readonly queue: Pending[]
  buffer: string
  stderr: string
  /** Set once the worker is stopped; its exit then changes nothing. */
  stopped: boolean
}

/**
 * Recognizes text in image files through one reused PowerShell process. Requests are answered in order; a request
 * that times out stops the worker, and the next request starts a fresh one.
 */
export class WindowsOcrWorker {
  private running: Running | undefined
  private nextId = 1
  private idle: NodeJS.Timeout | undefined
  private disposed = false

  /**
   * @param start - starts the worker process; tests replace it.
   * @param timeoutMs - longest one recognition may take.
   * @param idleMs - how long an idle worker is kept.
   */
  constructor(
    private readonly start: StartWorker = startPowerShell,
    private readonly timeoutMs = REQUEST_TIMEOUT_MS,
    private readonly idleMs = IDLE_MS,
  ) {}

  /**
   * Recognize the text lines of one image.
   * @param path - the image file on this machine.
   * @param signal - stops waiting for this image; the worker finishes it in the background.
   * @returns the image size and the recognized lines in reading order, each with its box.
   * @throws when the image cannot be read, Windows has no OCR language, the worker fails, or the time runs out.
   */
  recognize(path: string, signal?: AbortSignal): Promise<OcrPage> {
    if (this.disposed) {
      return Promise.reject(/* plain-error: OS OCR worker subprocess lifecycle error. */ new Error(
        'local OCR has stopped',
      ))
    }
    signal?.throwIfAborted()
    const running = this.running ?? this.launch()
    if (this.idle !== undefined) clearTimeout(this.idle)
    const id = this.nextId++
    return new Promise<OcrPage>((resolve, reject) => {
      let settled = false
      const finish = (action: () => void): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        action()
      }
      const timer = setTimeout(() => {
        finish(() => {
          reject(/* plain-error: OS OCR worker request timeout. */ new Error(
            `text recognition took longer than ${String(this.timeoutMs / 1000)} seconds`,
          ))
        })
        // A stuck worker would hold every later request, so it is replaced.
        this.stop(running, /* plain-error: OS OCR worker reset after request timeout. */ new Error(
          'the OCR worker was replaced after a request timed out',
        ))
      }, this.timeoutMs)
      const onAbort = (): void => {
        finish(() => {
          reject(signal?.reason instanceof Error
            ? signal.reason
            : /* plain-error: Normalizes non-Error AbortSignal.reason in OCR worker. */ new Error('aborted'))
        })
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      running.queue.push({
        id, lines: [], width: 0, height: 0,
        resolve: (page) => { finish(() => { resolve(page) }); this.armIdle(running) },
        reject: (error) => { finish(() => { reject(error) }); this.armIdle(running) },
      })
      running.process.stdin.write(`${String(id)} ${Buffer.from(path, 'utf8').toString('base64')}\n`)
    })
  }

  /** Stop the worker and fail what it still owes. */
  dispose(): void {
    this.disposed = true
    if (this.running !== undefined) {
      this.stop(this.running, /* plain-error: OS OCR worker disposal error. */ new Error('local OCR has stopped'))
    }
  }

  private launch(): Running {
    const process = this.start()
    const running: Running = { process, queue: [], buffer: '', stderr: '', stopped: false }
    this.running = running
    process.stdout.setEncoding('utf8')
    process.stderr.setEncoding('utf8')
    process.stdout.on('data', (chunk: string) => { this.read(running, chunk) })
    process.stderr.on('data', (chunk: string) => { running.stderr = (running.stderr + chunk).slice(-2000) })
    process.on('error', (error) => { this.stop(running, error) })
    process.on('exit', (code) => {
      const detail = running.stderr.trim().split(/\r?\n/u).slice(-2).join(' ')
      const exitSuffix = code === null ? '' : ` with code ${String(code)}`
      const detailSuffix = detail === '' ? '' : `: ${detail}`
      this.stop(running, /* plain-error: OS OCR subprocess unexpected exit. */ new Error(
        `the OCR worker exited${exitSuffix}${detailSuffix}`,
      ))
    })
    // Writing to a worker that already exited is reported through its exit, not as an unhandled stream error.
    process.stdin.on('error', () => undefined)
    return running
  }

  /** Split the worker's output into lines and answer requests as their end markers arrive. */
  private read(running: Running, chunk: string): void {
    running.buffer += chunk
    let newline = running.buffer.indexOf('\n')
    while (newline >= 0) {
      const line = running.buffer.slice(0, newline).replace(/\r$/u, '')
      running.buffer = running.buffer.slice(newline + 1)
      newline = running.buffer.indexOf('\n')
      const current = running.queue[0]
      if (current === undefined) continue
      const size = /^S (\d+) (\d+)$/u.exec(line)
      if (size !== null) {
        current.width = Number(size[1])
        current.height = Number(size[2])
        continue
      }
      const text = /^L (-?\d+) (-?\d+) (\d+) (\d+) (.*)$/u.exec(line)
      if (text !== null) {
        current.lines.push({
          x: Number(text[1]), y: Number(text[2]), width: Number(text[3]), height: Number(text[4]), text: text[5] ?? '', words: [],
        })
        continue
      }
      // A word belongs to the line printed just before it.
      const word = /^W (-?\d+) (-?\d+) (\d+) (\d+) (.*)$/u.exec(line)
      const owner = current.lines.at(-1)
      if (word !== null && owner !== undefined) {
        owner.words.push({ x: Number(word[1]), y: Number(word[2]), width: Number(word[3]), height: Number(word[4]), text: word[5] ?? '' })
        continue
      }
      const end = /^E (\d+) (ok|fail)(?: (.*))?$/u.exec(line)
      if (end === null || Number(end[1]) !== current.id) continue
      running.queue.shift()
      if (end[2] === 'ok') current.resolve({ width: current.width, height: current.height, lines: current.lines })
      else {
        current.reject(/* plain-error: OS OCR worker reported recognition failure. */ new Error(
          end[3] ?? 'text recognition failed',
        ))
      }
    }
  }

  /** Stop a worker once: fail its queue and forget it. */
  private stop(running: Running, reason: Error): void {
    if (running.stopped) return
    running.stopped = true
    if (this.running === running) this.running = undefined
    for (const pending of running.queue.splice(0)) pending.reject(reason)
    running.process.kill()
  }

  /** Stop the worker after a quiet spell; the timer never keeps the host alive. */
  private armIdle(running: Running): void {
    if (this.idle !== undefined) clearTimeout(this.idle)
    if (running.queue.length > 0 || this.running !== running) return
    this.idle = setTimeout(() => {
      this.stop(running, /* plain-error: OS OCR worker idle shutdown. */ new Error(
        'the OCR worker stopped after being idle',
      ))
    }, this.idleMs)
    this.idle.unref()
  }
}
