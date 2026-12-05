import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import type { AttachmentId, ImageAttachmentRef } from '@hackdevcode/dsh-attachment/types'
import { brandString } from '@hackdevcode/dsh-brand'
import type { GenerateOptions, StreamChunk } from '@hackdevcode/dsh-llm'
import { OCR_EMPTY, OCR_INTRO, VisionDescriber, type DescriberSettings, type LocalReader } from '../src/describer.ts'
import { formatPage, MAX_OCR_CHARS, parseTesseractTsv, recognizeText, WINDOWS_OCR_SCRIPT, type RunProgram } from '../src/ocr.ts'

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

  it('reads with tesseract elsewhere, with the image size and where each line is, and treats a missing tesseract as no OCR', async () => {
    const seen: string[] = []
    const run: RunProgram = (file, args) => { seen.push([file, ...args].join(' ')); return Promise.resolve(DIALOG_TSV) }
    expect(await recognizeText('/tmp/a.png', undefined, 'linux', run)).toBe(
      '900x600 px; each line with the part of the image it is in and its centre (x, y) in pixels:\n'
        + '[top-left @(105,35)] Save changes? (words: Save@(60,35) changes?@(150,35))\n'
        + '[bottom-right @(785,555)] Yes No (words: Yes@(740,555) No@(830,555))',
    )
    expect(seen).toEqual(['tesseract /tmp/a.png - tsv'])
    const missing: RunProgram = () => Promise.reject(Object.assign(new Error('spawn tesseract ENOENT'), { code: 'ENOENT' }))
    expect(await recognizeText('/tmp/a.png', undefined, 'linux', missing)).toBeUndefined()
  })

  it('reports an OCR failure and keeps the text within its bound', async () => {
    const failing: RunProgram = () => Promise.reject(new Error('Windows has no text recognition language'))
    await expect(recognizeText('C:\\a.png', undefined, 'win32', failing)).rejects.toThrow('no text recognition language')
    const long: RunProgram = () => Promise.resolve(tsv(900, 600, [[1, 10, 10, 'x'.repeat(MAX_OCR_CHARS + 50)]]))
    expect(await recognizeText('/a.png', undefined, 'linux', long)).toHaveLength(MAX_OCR_CHARS)
    const empty: RunProgram = () => Promise.resolve(tsv(900, 600, []))
    expect(await recognizeText('/a.png', undefined, 'linux', empty)).toBe('')
  })
})

/** Tesseract TSV for a page and its words: `[line, left, top, text]`, each word 80x30 px. */
function tsv(width: number, height: number, words: readonly (readonly [number, number, number, string])[]): string {
  const header = 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext'
  const page = `1\t1\t0\t0\t0\t0\t0\t0\t${String(width)}\t${String(height)}\t-1\t`
  const rows = words.map(([line, left, top, text], index) =>
    `5\t1\t1\t1\t${String(line)}\t${String(index + 1)}\t${String(left)}\t${String(top)}\t80\t30\t95\t${text}`)
  return [header, page, ...rows, ''].join('\n')
}

const DIALOG_TSV = tsv(900, 600, [[1, 20, 20, 'Save'], [1, 110, 20, 'changes?'], [2, 700, 540, 'Yes'], [2, 790, 540, 'No']])

describe('formatPage', () => {
  it('names the part of the image each line is in, with the image size first', () => {
    const line = (text: string, x: number, y: number) => ({ text, x, y, width: 60, height: 20 })
    expect(formatPage({
      width: 300, height: 300,
      lines: [line('Title', 120, 10), line('Body', 120, 140), line('Menu', 10, 140), line('  ', 0, 0), line('OK', 230, 270)],
    })).toBe('300x300 px; each line with the part of the image it is in and its centre (x, y) in pixels:\n'
      + '[top @(150,20)] Title\n[centre @(150,150)] Body\n[left @(40,150)] Menu\n[bottom-right @(260,280)] OK')
    expect(formatPage({ width: 300, height: 300, lines: [] })).toBe('')
  })

  it('lists word centres only for lines of two to eight words', () => {
    const words = (count: number) => Array.from({ length: count }, (_, index) => ({ text: `w${String(index)}`, x: index * 10, y: 0, width: 8, height: 10 }))
    const line = (count: number) => ({ text: words(count).map(word => word.text).join(' '), x: 0, y: 0, width: count * 10, height: 10, words: words(count) })
    const page = (count: number) => formatPage({ width: 200, height: 200, lines: [line(count)] })
    expect(page(1)).not.toContain('words:')
    expect(page(2)).toContain('(words: w0@(4,5) w1@(14,5))')
    expect(page(8)).toContain('w7@(74,5))')
    expect(page(9)).not.toContain('words:')
  })

  it('groups tesseract words into lines whose box covers their words', () => {
    expect(parseTesseractTsv(DIALOG_TSV)).toEqual({
      width: 900, height: 600,
      lines: [
        {
          text: 'Save changes?', x: 20, y: 20, width: 170, height: 30,
          words: [{ text: 'Save', x: 20, y: 20, width: 80, height: 30 }, { text: 'changes?', x: 110, y: 20, width: 80, height: 30 }],
        },
        {
          text: 'Yes No', x: 700, y: 540, width: 170, height: 30,
          words: [{ text: 'Yes', x: 700, y: 540, width: 80, height: 30 }, { text: 'No', x: 790, y: 540, width: 80, height: 30 }],
        },
      ],
    })
  })
})

describe('the OCR fallback', () => {
  const noVision = {
    listProviders: () => [],
    listModels: () => Promise.resolve([]),
    // No vision route is ever asked in these cases.
    async * stream(_options: GenerateOptions): AsyncIterable<StreamChunk> { throw new Error('unexpected vision call') },
  } as unknown as ConstructorParameters<typeof VisionDescriber>[0]
  const config = (ocr: boolean): DescriberSettings => ({ autoSelect: true, maxTokens: 900, ocr })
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
