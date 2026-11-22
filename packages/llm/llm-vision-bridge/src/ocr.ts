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

/** Recognizes the text lines of an image through a reused process. */
export interface LineRecognizer {
  recognize(path: string, signal?: AbortSignal): Promise<string[]>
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
 * Read the text in an image file locally.
 * @param path - the image file on this machine.
 * @param signal - cancellation of the request the text is for.
 * @param platform - the operating system, for tests.
 * @param run - runs the OCR program, for tests.
 * @param windows - a reused Windows OCR process; without it each Windows recognition starts its own PowerShell.
 * @returns the recognized lines (an empty string when there is no text), or undefined when this machine has no OCR.
 * @throws when the OCR program fails for another reason than being absent.
 */
export async function recognizeText(
  path: string, signal?: AbortSignal, platform: NodeJS.Platform = process.platform, run: RunProgram = runProgram,
  windows?: LineRecognizer,
): Promise<string | undefined> {
  let output: string
  try {
    if (platform === 'win32' && windows !== undefined) output = (await windows.recognize(path, signal)).join('\n')
    else if (platform === 'win32') {
      output = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', WINDOWS_OCR_SCRIPT], {
        env: { ...process.env, HACKDEV_OCR_IMAGE: path }, ...signal === undefined ? {} : { signal },
      })
    } else output = await run('tesseract', [path, '-'], signal === undefined ? {} : { signal })
  } catch (error) {
    // tesseract is optional on Linux and macOS: its absence means no local OCR, not a failure.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  const lines = output.split(/\r?\n/u).map(line => line.replace(/\s+/gu, ' ').trim()).filter(line => line !== '')
  return lines.join('\n').slice(0, MAX_OCR_CHARS)
}
