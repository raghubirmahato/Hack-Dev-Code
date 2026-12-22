/**
 * Local text recognition, the vision bridge's fallback when no vision model can describe an image: Windows' built-in
 * OCR engine on Windows, `tesseract` elsewhere.
 * @module @hackdevcode/dsh-llm-vision-bridge/ocr
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/** Longest one recognition may take. */
const OCR_TIMEOUT_MS = 30_000

/** Most characters of recognized text kept for the model. */
export const MAX_OCR_CHARS = 8000

/** Runs a program and resolves with its standard output. */
export type RunProgram = (
  file: string, args: readonly string[], options: { env?: NodeJS.ProcessEnv; signal?: AbortSignal },
) => Promise<string>

/** PowerShell that loads the Windows Runtime OCR types once and creates the engine (`$engine`, null without a language). */
export const WINDOWS_OCR_SETUP = [
  String.raw`$ErrorActionPreference = 'Stop'`,
  String.raw`Add-Type -AssemblyName System.Runtime.WindowsRuntime`,
  String.raw`$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]`,
  String.raw`$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]`,
  String.raw`$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]`,
  String.raw`$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation*' })[0]`,
  String.raw`$await = { param($op, [Type]$type) $task = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); if (-not $task.Wait(25000)) { throw 'text recognition timed out' }; $task.Result }`,
  String.raw`$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()`,
].join('\n')

/** PowerShell that recognizes the image at `$path` into `$result` with the engine {@link WINDOWS_OCR_SETUP} made. */
export const WINDOWS_OCR_RECOGNIZE = [
  String.raw`if ($null -eq $engine) { throw 'Windows has no text recognition language' }`,
  String.raw`$file = & $await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($path)) ([Windows.Storage.StorageFile])`,
  String.raw`$stream = & $await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])`,
  String.raw`try {`,
  String.raw`  $decoder = & $await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])`,
  String.raw`  $bitmap = & $await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])`,
  String.raw`  $result = & $await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])`,
  String.raw`} finally { $stream.Dispose() }`,
].join('\n')

/**
 * PowerShell that reads the image named by `HACKDEV_OCR_IMAGE` with the OCR engine built into Windows 10 and 11 and
 * prints one recognized line per output line. The path arrives in the environment, never in the script text.
 */
export const WINDOWS_OCR_SCRIPT = [
  WINDOWS_OCR_SETUP,
  String.raw`$path = $env:HACKDEV_OCR_IMAGE`,
  WINDOWS_OCR_RECOGNIZE,
  String.raw`[Console]::OutputEncoding = [Text.Encoding]::UTF8`,
  String.raw`foreach ($line in $result.Lines) { $line.Text }`,
].join('\n')

/** One recognized line and its box in image pixels. */
export interface OcrLine {
  readonly text: string
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  /** The line's words with their own boxes, when the OCR engine reports them. */
  readonly words?: readonly OcrWord[]
}

/** One recognized word and its box in image pixels. */
export interface OcrWord {
  readonly text: string
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** Fewest and most words a line may have for {@link formatPage} to list each word's centre point. */
const LISTED_WORDS = [2, 8] as const

/** What OCR found in one image: its size and its lines in reading order. */
export interface OcrPage {
  readonly width: number
  readonly height: number
  readonly lines: readonly OcrLine[]
}

/** Recognizes the text lines of an image through a reused process. */
export interface LineRecognizer {
  recognize(path: string, signal?: AbortSignal): Promise<OcrPage>
}

/** Where a box's centre falls in a three-by-three grid over the image. */
function region(line: OcrLine, page: OcrPage): string {
  const column = ['left', '', 'right'][Math.min(2, Math.floor((line.x + line.width / 2) * 3 / Math.max(page.width, 1)))] ?? ''
  const row = ['top', '', 'bottom'][Math.min(2, Math.floor((line.y + line.height / 2) * 3 / Math.max(page.height, 1)))] ?? ''
  return row === '' && column === '' ? 'centre' : [row, column].filter(part => part !== '').join('-')
}

/** The centre of a box, as `@(x,y)`. */
function centre(box: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }): string {
  return `@(${String(Math.round(box.x + box.width / 2))},${String(Math.round(box.y + box.height / 2))})`
}

/**
 * Render a recognized page for the model: the image size, then each line with the part of the image it is in and its
 * centre point in pixels, so a text-only model can tell a title from a button in a corner and say where it is. A short
 * line of two to eight words, such as a menu bar, also lists each word's centre.
 * @param page - what OCR found.
 * @returns the text, empty when no line has text.
 */
export function formatPage(page: OcrPage): string {
  const lines = page.lines
    .map(line => ({ ...line, text: line.text.replace(/\s+/gu, ' ').trim() }))
    .filter(line => line.text !== '')
  if (lines.length === 0) return ''
  const body = lines.map((line) => {
    const words = line.words !== undefined && line.words.length >= LISTED_WORDS[0] && line.words.length <= LISTED_WORDS[1]
      ? ` (words: ${line.words.map(word => `${word.text}${centre(word)}`).join(' ')})`
      : ''
    return `[${region(line, page)} ${centre(line)}] ${line.text}${words}`
  }).join('\n')
  return `${String(page.width)}x${String(page.height)} px; each line with the part of the image it is in and its centre (x, y) in pixels:\n${body}`
}

/**
 * Read tesseract's TSV output into lines: words are grouped by block, paragraph and line, and each line's box covers
 * its words. The page row gives the image size.
 * @param tsv - the output of `tesseract <image> - tsv`.
 * @returns the page.
 */
export function parseTesseractTsv(tsv: string): OcrPage {
  let width = 0
  let height = 0
  const lines = new Map<string, { words: string[]; boxes: OcrWord[]; x1: number; y1: number; x2: number; y2: number }>()
  for (const row of tsv.split(/\r?\n/u).slice(1)) {
    const cells = row.split('\t')
    if (cells.length < 12) continue
    const [level, , block, paragraph, line, , left, top, w, h, , ...rest] = cells
    const numbers = [left, top, w, h].map(Number)
    const [x, y, boxWidth, boxHeight] = numbers as [number, number, number, number]
    if (numbers.some(value => !Number.isFinite(value))) continue
    if (level === '1') {
      width = boxWidth
      height = boxHeight
      continue
    }
    const text = rest.join('\t').trim()
    if (level !== '5' || text === '') continue
    const key = `${String(block)}.${String(paragraph)}.${String(line)}`
    const entry = lines.get(key)
    const box: OcrWord = { text, x, y, width: boxWidth, height: boxHeight }
    if (entry === undefined) {
      lines.set(key, { words: [text], boxes: [box], x1: x, y1: y, x2: x + boxWidth, y2: y + boxHeight })
      continue
    }
    entry.words.push(text)
    entry.boxes.push(box)
    entry.x1 = Math.min(entry.x1, x)
    entry.y1 = Math.min(entry.y1, y)
    entry.x2 = Math.max(entry.x2, x + boxWidth)
    entry.y2 = Math.max(entry.y2, y + boxHeight)
  }
  return {
    width, height,
    lines: [...lines.values()].map(entry => ({
      text: entry.words.join(' '), x: entry.x1, y: entry.y1, width: entry.x2 - entry.x1, height: entry.y2 - entry.y1, words: entry.boxes,
    })),
  }
}

/** Run a program with a bound on its time, hidden from the desktop. */
const runProgram: RunProgram = async (file, args, options) => {
  const { stdout } = await execFileAsync(file, args, {
    encoding: 'utf8', timeout: OCR_TIMEOUT_MS, windowsHide: true, maxBuffer: 4 * 1024 * 1024,
    ...options.env === undefined ? {} : { env: options.env },
    ...options.signal === undefined ? {} : { signal: options.signal },
  })
  return stdout
}

/**
 * Read the lines of an image file with their boxes.
 * @param path - the image file on this machine.
 * @param signal - cancellation.
 * @param platform - the operating system, for tests.
 * @param run - runs the OCR program, for tests.
 * @param windows - the reused Windows OCR process.
 * @returns the page, or undefined when this machine cannot say where text stands.
 */
export async function recognizePage(
  path: string, signal?: AbortSignal, platform: NodeJS.Platform = process.platform, run: RunProgram = runProgram,
  windows?: LineRecognizer,
): Promise<OcrPage | undefined> {
  if (platform === 'win32') return await windows?.recognize(path.replaceAll('/', '\\'), signal)
  try {
    return parseTesseractTsv(await run('tesseract', [path, '-', 'tsv'], signal === undefined ? {} : { signal }))
  } catch (error) {
    // Without tesseract there is no text to find shapes around.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

/**
 * Read the text in an image file locally.
 * @param path - the image file on this machine.
 * @param signal - cancellation of the request the text is for.
 * @param platform - the operating system, for tests.
 * @param run - runs the OCR program, for tests.
 * @param windows - a reused Windows OCR process; without it each Windows recognition starts its own PowerShell.
 * @returns the recognized text (with the image size and where each line is, when the engine reports positions; an
 *   empty string when there is no text), or undefined when this machine has no OCR.
 * @throws when the OCR program fails for another reason than being absent.
 */
export async function recognizeText(
  path: string, signal?: AbortSignal, platform: NodeJS.Platform = process.platform, run: RunProgram = runProgram,
  windows?: LineRecognizer,
): Promise<string | undefined> {
  let text: string
  // Windows' own file API takes no forward slashes.
  if (platform === 'win32') path = path.replaceAll('/', '\\')
  try {
    if (platform === 'win32' && windows !== undefined) text = formatPage(await windows.recognize(path, signal))
    else if (platform === 'win32') {
      const output = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', WINDOWS_OCR_SCRIPT], {
        env: { ...process.env, HACKDEV_OCR_IMAGE: path }, ...signal === undefined ? {} : { signal },
      })
      text = output.split(/\r?\n/u).map(line => line.replace(/\s+/gu, ' ').trim()).filter(line => line !== '').join('\n')
    } else text = formatPage(parseTesseractTsv(await run('tesseract', [path, '-', 'tsv'], signal === undefined ? {} : { signal })))
  } catch (error) {
    // tesseract is optional on Linux and macOS: its absence means no local OCR, not a failure.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  return text.slice(0, MAX_OCR_CHARS)
}
