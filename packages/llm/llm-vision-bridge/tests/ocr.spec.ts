import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import type { AttachmentId, ImageAttachmentRef } from '@hackdevcode/dsh-attachment/types'
import { brandString } from '@hackdevcode/dsh-brand'
import type { GenerateOptions, StreamChunk } from '@hackdevcode/dsh-llm'
import type { Config } from '../src/index.ts'
import { OCR_EMPTY, OCR_INTRO, VisionDescriber, type LocalReader } from '../src/describer.ts'
import { MAX_OCR_CHARS, recognizeText, WINDOWS_OCR_SCRIPT, type RunProgram } from '../src/ocr.ts'

const image: ImageAttachmentRef = {
  attachmentId: brandString<AttachmentId>(`sha256:${'d'.repeat(64)}`),
  mediaType: 'image/png',
  bytes: 3,
  width: 400,
  height: 200,
}

describe('recognizeText', () => {
  it('reads with Windows OCR, passing the path in the environment rather than the script', async () => {
    const calls: { file: string; args: readonly string[]; path?: string }[] = []
    const run: RunProgram = (file, args, options) => {
      calls.push({ file, args, ...options.env?.HACKDEV_OCR_IMAGE === undefined ? {} : { path: options.env.HACKDEV_OCR_IMAGE } })
      return Promise.resolve('  Save   changes?  \r\n\r\nYes\tNo\r\n')
    }
    expect(await recognizeText('C:\\pics\\dialog.png', undefined, 'win32', run)).toBe('Save changes?\nYes No')
    expect(calls).toEqual([{ file: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', WINDOWS_OCR_SCRIPT], path: 'C:\\pics\\dialog.png' }])
    expect(WINDOWS_OCR_SCRIPT).not.toContain('dialog.png')
  })

  it('reads with tesseract elsewhere, and treats a missing tesseract as no OCR', async () => {
    const seen: string[] = []
    const run: RunProgram = (file, args) => { seen.push([file, ...args].join(' ')); return Promise.resolve('Hello\n') }
    expect(await recognizeText('/tmp/a.png', undefined, 'linux', run)).toBe('Hello')
    expect(seen).toEqual(['tesseract /tmp/a.png -'])
    const missing: RunProgram = () => Promise.reject(Object.assign(new Error('spawn tesseract ENOENT'), { code: 'ENOENT' }))
    expect(await recognizeText('/tmp/a.png', undefined, 'linux', missing)).toBeUndefined()
  })

  it('reports an OCR failure and keeps the text within its bound', async () => {
    const failing: RunProgram = () => Promise.reject(new Error('Windows has no text recognition language'))
    await expect(recognizeText('C:\\a.png', undefined, 'win32', failing)).rejects.toThrow('no text recognition language')
    const long: RunProgram = () => Promise.resolve('x'.repeat(MAX_OCR_CHARS + 50))
    expect(await recognizeText('/a.png', undefined, 'linux', long)).toHaveLength(MAX_OCR_CHARS)
    const empty: RunProgram = () => Promise.resolve('\n \n')
    expect(await recognizeText('/a.png', undefined, 'linux', empty)).toBe('')
  })
})

describe('the OCR fallback', () => {
  const noVision = {
    listProviders: () => [],
    listModels: () => Promise.resolve([]),
    // No vision route is ever asked in these cases.
    async * stream(_options: GenerateOptions): AsyncIterable<StreamChunk> { throw new Error('unexpected vision call') },
  } as unknown as ConstructorParameters<typeof VisionDescriber>[0]
  const config = (ocr: boolean): Config => ({ autoSelect: true, maxTokens: 900, ocr })
  const reader = (text: string | undefined | Error): LocalReader => ({
    imagePath: () => 'C:\\attachments\\d.png',
    readText: () => text instanceof Error ? Promise.reject(text) : Promise.resolve(text),
  })
  const request = { provider: 'deepseek', model: 'deepseek-chat' }

  it('gives the text-only model the text read locally, labelled as OCR', async () => {
    const describer = new VisionDescriber(noVision, config(true), undefined, reader('Error: disk full\nRetry'))
    expect(await describer.describe(image, request)).toBe(`${OCR_INTRO}\nError: disk full\nRetry`)
  })

  it('says when OCR found no text, so the model does not wait for it', async () => {
    const describer = new VisionDescriber(noVision, config(true), undefined, reader(''))
    expect(await describer.describe(image, request)).toBe(OCR_EMPTY)
  })

  it('leaves the placeholder when OCR is off, absent or failing', async () => {
    expect(await new VisionDescriber(noVision, config(false), undefined, reader('text')).describe(image, request)).toBeUndefined()
    expect(await new VisionDescriber(noVision, config(true), undefined, reader(undefined)).describe(image, request)).toBeUndefined()
    expect(await new VisionDescriber(noVision, config(true)).describe(image, request)).toBeUndefined()
    const warnings: string[] = []
    const failing = new VisionDescriber(noVision, config(true), (message) => { warnings.push(message) }, reader(new Error('engine missing')))
    expect(await failing.describe(image, request)).toBeUndefined()
    expect(warnings).toEqual(['vision bridge: local OCR could not read an image: engine missing'])
  })
})

describe.runIf(process.platform === 'win32')('Windows OCR on this machine', () => {
  it('reads the text of a real image', { timeout: 60_000 }, async () => {
    const directory = mkdtempSync(join(tmpdir(), 'vision-ocr-'))
    onTestFinished(() => { rmSync(directory, { recursive: true, force: true }) })
    const file = join(directory, 'sample.png')
    // Draw known text into a PNG with GDI+, the way a screenshot of a dialog would look.
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', [
      'Add-Type -AssemblyName System.Drawing',
      '$bmp = New-Object System.Drawing.Bitmap 900, 220',
      '$g = [System.Drawing.Graphics]::FromImage($bmp)',
      '$g.Clear([System.Drawing.Color]::White)',
      '$g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAlias',
      "$font = New-Object System.Drawing.Font('Segoe UI', 36)",
      "$g.DrawString('Invoice 4821 is overdue', $font, [System.Drawing.Brushes]::Black, 20, 60)",
      '$g.Dispose()',
      '$bmp.Save($env:SAMPLE_PATH, [System.Drawing.Imaging.ImageFormat]::Png)',
    ].join('; ')], { env: { ...process.env, SAMPLE_PATH: file }, windowsHide: true })
    const text = await recognizeText(file)
    expect(text).toMatch(/Invoice 4821 is overdue/u)
  })
})

const hasTesseract = process.platform !== 'win32'
  && spawnSync('tesseract', ['--version']).status === 0 && spawnSync('ffmpeg', ['-version']).status === 0

describe.runIf(hasTesseract)('tesseract on this machine', () => {
  it('reads the text of a real image', { timeout: 60_000 }, async () => {
    const directory = mkdtempSync(join(tmpdir(), 'vision-ocr-'))
    onTestFinished(() => { rmSync(directory, { recursive: true, force: true }) })
    const file = join(directory, 'sample.png')
    // FFmpeg draws the text with the system's default font, standing in for a screenshot of a dialog.
    execFileSync('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=white:s=900x220',
      '-vf', 'drawtext=text=\'Invoice 4821 is overdue\':fontsize=56:fontcolor=black:x=20:y=80', '-frames:v', '1', file,
    ])
    expect(await recognizeText(file)).toMatch(/Invoice 4821 is overdue/u)
  })
})
