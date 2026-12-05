import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, expect, it, onTestFinished } from 'vitest'
import { recognizeText } from '../src/ocr.ts'
import { WindowsOcrWorker, WINDOWS_OCR_WORKER_SCRIPT, type WorkerProcess } from '../src/windows-ocr.ts'

/** A scripted stand-in for the PowerShell worker: it answers each request line through `answer`. */
class FakeWorker extends EventEmitter {
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly requests: { id: string; path: string }[] = []
  killed = false

  constructor(answer: (worker: FakeWorker, id: string, path: string) => void) {
    super()
    let buffer = ''
    this.stdin.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8')
      let newline = buffer.indexOf('\n')
      while (newline >= 0) {
        const [id = '', encoded = ''] = buffer.slice(0, newline).split(' ')
        buffer = buffer.slice(newline + 1)
        newline = buffer.indexOf('\n')
        const path = Buffer.from(encoded, 'base64').toString('utf8')
        this.requests.push({ id, path })
        answer(this, id, path)
      }
    })
  }

  kill(): boolean {
    this.killed = true
    this.emit('exit', null)
    return true
  }
}

function fakeStarter(answer: (worker: FakeWorker, id: string, path: string) => void) {
  const started: FakeWorker[] = []
  return {
    started,
    start: (): WorkerProcess => {
      const worker = new FakeWorker(answer)
      started.push(worker)
      return worker
    },
  }
}

describe('WindowsOcrWorker', () => {
  it('reuses one process, passes each path as data and answers in order', async () => {
    const { started, start } = fakeStarter((worker, id, path) => {
      // A recognized line that looks like an end marker stays text, because every text line is prefixed.
      // Each W line is a word of the line printed before it.
      worker.stdout.write(`S 800 600\r\nL 10 20 300 24 text of ${path}\r\nW 10 20 40 24 text\r\nL 500 560 60 20 E 9 ok\r\nE ${id} ok\r\n`)
    })
    const ocr = new WindowsOcrWorker(start, 5_000, 60_000)
    onTestFinished(() => { ocr.dispose() })
    const tricky = 'C:\\pics\\a b\'; Remove-Item x.png'
    const page = (path: string) => ({
      width: 800, height: 600,
      lines: [
        { x: 10, y: 20, width: 300, height: 24, text: `text of ${path}`, words: [{ x: 10, y: 20, width: 40, height: 24, text: 'text' }] },
        { x: 500, y: 560, width: 60, height: 20, text: 'E 9 ok', words: [] },
      ],
    })
    expect(await ocr.recognize(tricky)).toEqual(page(tricky))
    expect(await ocr.recognize('C:\\pics\\second.png')).toEqual(page('C:\\pics\\second.png'))
    expect(started).toHaveLength(1)
    expect(started[0]?.requests.map(request => request.path)).toEqual([tricky, 'C:\\pics\\second.png'])
    expect(WINDOWS_OCR_WORKER_SCRIPT).not.toContain('second.png')
  })

  it('reports a failed image without stopping the worker', async () => {
    const { started, start } = fakeStarter((worker, id, path) => {
      worker.stdout.write(path.endsWith('bad.png') ? `E ${id} fail The image format is not supported.\n` : `S 10 10\nL 0 0 5 5 ok\nE ${id} ok\n`)
    })
    const ocr = new WindowsOcrWorker(start, 5_000, 60_000)
    onTestFinished(() => { ocr.dispose() })
    await expect(ocr.recognize('bad.png')).rejects.toThrow('The image format is not supported.')
    expect(await ocr.recognize('good.png')).toEqual({ width: 10, height: 10, lines: [{ x: 0, y: 0, width: 5, height: 5, text: 'ok', words: [] }] })
    expect(started).toHaveLength(1)
  })

  it('replaces a worker that stops answering, and one that exits', async () => {
    let calls = 0
    const { started, start } = fakeStarter((worker, id) => {
      calls += 1
      if (calls === 1) return
      if (calls === 2) {
        worker.stderr.write('PowerShell crashed\n')
        setTimeout(() => { worker.kill() }, 5)
        return
      }
      worker.stdout.write(`S 10 10\nL 0 0 5 5 back\nE ${id} ok\n`)
    })
    const ocr = new WindowsOcrWorker(start, 50, 60_000)
    onTestFinished(() => { ocr.dispose() })
    await expect(ocr.recognize('slow.png')).rejects.toThrow('took longer than')
    expect(started[0]?.killed).toBe(true)
    await expect(ocr.recognize('crash.png')).rejects.toThrow('the OCR worker exited')
    expect((await ocr.recognize('again.png')).lines.map(line => line.text)).toEqual(['back'])
    expect(started).toHaveLength(3)
  })

  it('stops waiting on abort, stops when idle, and refuses work once disposed', async () => {
    const release: (() => void)[] = []
    const { started, start } = fakeStarter((worker, id) => { release.push(() => { worker.stdout.write(`S 10 10\nL 0 0 5 5 late\nE ${id} ok\n`) }) })
    const ocr = new WindowsOcrWorker(start, 5_000, 20)
    const controller = new AbortController()
    const waiting = ocr.recognize('a.png', controller.signal)
    controller.abort(new Error('the request was canceled'))
    await expect(waiting).rejects.toThrow('the request was canceled')
    release.shift()?.()
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(started[0]?.killed).toBe(true)
    ocr.dispose()
    await expect(ocr.recognize('b.png')).rejects.toThrow('local OCR has stopped')
  })
})

describe.runIf(process.platform === 'win32')('Windows OCR worker on this machine', () => {
  it('reads two real images through one process, the second much faster', { timeout: 120_000 }, async () => {
    const directory = mkdtempSync(join(tmpdir(), 'vision-ocr-worker-'))
    const ocr = new WindowsOcrWorker()
    onTestFinished(() => {
      ocr.dispose()
      rmSync(directory, { recursive: true, force: true })
    })
    const draw = (file: string, text: string): void => {
      execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', [
        'Add-Type -AssemblyName System.Drawing',
        '$bmp = New-Object System.Drawing.Bitmap 900, 220',
        '$g = [System.Drawing.Graphics]::FromImage($bmp)',
        '$g.Clear([System.Drawing.Color]::White)',
        "$font = New-Object System.Drawing.Font('Segoe UI', 36)",
        '$g.DrawString($env:SAMPLE_TEXT, $font, [System.Drawing.Brushes]::Black, 20, 60)',
        '$g.Dispose()',
        '$bmp.Save($env:SAMPLE_PATH, [System.Drawing.Imaging.ImageFormat]::Png)',
      ].join('; ')], { env: { ...process.env, SAMPLE_PATH: file, SAMPLE_TEXT: text }, windowsHide: true })
    }
    draw(join(directory, 'one.png'), 'Invoice 4821 is overdue')
    draw(join(directory, 'two.png'), 'Backup finished at noon')
    const first = await recognizeText(join(directory, 'one.png'), undefined, 'win32', undefined, ocr)
    const startedAt = performance.now()
    const second = await recognizeText(join(directory, 'two.png'), undefined, 'win32', undefined, ocr)
    const secondMs = performance.now() - startedAt
    expect(first).toMatch(/Invoice 4821 is overdue/u)
    expect(second).toMatch(/Backup finished at noon/u)
    // The first call pays for starting PowerShell and loading the engine; the second pays for recognition only.
    expect(secondMs).toBeLessThan(1_000)
  })
})
