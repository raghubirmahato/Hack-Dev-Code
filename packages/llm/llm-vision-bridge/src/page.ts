/**
 * Open a web page in an invisible browser of this computer and see it at several screen widths. The browser is started
 * with a throwaway profile and driven through a private pipe: no port is opened, nothing is installed, and nothing
 * stays behind in the person's folders or in their own browser.
 * @module @hackdevcode/dsh-llm-vision-bridge/page
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import type sharp from 'sharp'
import { createLazyRequire } from '@hackdevcode/dsh-lazy-require'

/** Load Sharp with the first picture. */
const requireSharp = createLazyRequire<typeof sharp>('sharp', import.meta.url)

/** One screen to look at. */
export interface PageScreen {
  readonly name: string
  readonly width: number
  readonly height: number
}

/** The screens looked at unless the caller names widths. */
export const DEFAULT_SCREENS: readonly PageScreen[] = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844 },
]

/** Height of one column in page pixels; a longer page is cut into several columns, so its text stays readable. */
export const TILE_HEIGHT = 1_600

/** Most columns of one screen; the rest of a longer page is named but not shown. */
export const MAX_TILES = 4

/** Wide screens are drawn at this scale, and two columns share a picture; phone columns all share one. */
const WIDE_SCALE = 0.7

/** How much of the page to picture: all of it, the part on the screen, or nothing. */
export type PagePictures = 'page' | 'screen' | 'none'

/** Longest wait for one answer of the browser. */
const ANSWER_MS = 20_000

/** Most problems reported per kind. */
const MAX_PROBLEMS = 8

/** What one screen showed. */
export interface PageView {
  readonly screen: PageScreen
  /** Whole height of the page in pixels. */
  readonly pageHeight: number
  /** PNG pictures; on each, the page goes on from column to column, left to right. */
  readonly pictures: readonly Buffer[]
  /** Page pixels covered by the pictures, from the top; the height of the screen when only that is shown. */
  readonly shown: number
  /** Elements that stick out to the right of the screen. */
  readonly tooWide: readonly string[]
  /** Script errors, console errors and files that did not load. */
  readonly problems: readonly string[]
  /** What the caller's script returned, as JSON or an error; absent without a script. */
  readonly result?: string
}

/**
 * Where Chromium browsers are installed, best first.
 * @param platform - `process.platform`.
 * @param env - the environment, for the Windows program folders.
 * @returns paths that may or may not exist.
 */
export function browserPaths(
  platform: string = process.platform, env: Readonly<Record<string, string | undefined>> = process.env,
): string[] {
  if (platform === 'win32') {
    const roots = [env['ProgramFiles'], env['ProgramFiles(x86)'], env['LOCALAPPDATA']].filter(root => root !== undefined && root !== '')
    return [['Google', 'Chrome', 'Application', 'chrome.exe'], ['Microsoft', 'Edge', 'Application', 'msedge.exe']]
      .flatMap(parts => roots.map(root => join(root as string, ...parts)))
  }
  if (platform === 'darwin') {
    return ['Google Chrome', 'Microsoft Edge', 'Chromium'].map(name => `/Applications/${name}.app/Contents/MacOS/${name}`)
  }
  const names = ['google-chrome', 'google-chrome-stable', 'microsoft-edge', 'chromium', 'chromium-browser']
  return [...names.map(name => `/usr/bin/${name}`), '/snap/bin/chromium']
}

/** An answer or event of the browser. */
interface Message {
  readonly id?: number
  readonly method?: string
  readonly params?: Record<string, unknown>
  readonly result?: Record<string, unknown>
  readonly error?: { readonly message: string }
}

/** The browser's own protocol over the pipe: JSON messages that end with a zero byte. */
class Pipe {
  private next = 0
  private rest = Buffer.alloc(0)
  private readonly waiting = new Map<number, PromiseWithResolvers<Record<string, unknown>>>()
  private ended: Error | undefined
  /** Receives every event; replaced for each page. */
  onEvent: (method: string, params: Record<string, unknown>) => void = () => {}

  constructor(private readonly input: Writable, output: Readable) {
    output.on('data', (data: Buffer) => { this.read(data) })
    // A browser that goes away closes the pipe; the waiting calls then fail through `end`.
    input.on('error', (error) => { this.end(error) })
    output.on('error', (error) => { this.end(error) })
  }

  /** Fail everything that waits, because no answer can come any more. */
  end(error: Error): void {
    this.ended ??= error
    for (const call of this.waiting.values()) call.reject(this.ended)
    this.waiting.clear()
  }

  async send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<Record<string, unknown>> {
    if (this.ended !== undefined) throw this.ended
    const id = ++this.next
    const call = Promise.withResolvers<Record<string, unknown>>()
    this.waiting.set(id, call)
    const late = setTimeout(() => {
      this.waiting.delete(id)
      call.reject(new Error(`the browser did not answer ${method} within ${String(ANSWER_MS / 1000)} s`))
    }, ANSWER_MS)
    try {
      this.input.write(`${JSON.stringify({ id, method, params, ...sessionId === undefined ? {} : { sessionId } })}\0`)
      return await call.promise
    } finally {
      clearTimeout(late)
    }
  }

  private read(data: Buffer): void {
    this.rest = Buffer.concat([this.rest, data])
    let end = this.rest.indexOf(0)
    while (end >= 0) {
      const message = JSON.parse(this.rest.subarray(0, end).toString('utf8')) as Message
      this.rest = this.rest.subarray(end + 1)
      end = this.rest.indexOf(0)
      if (message.id === undefined) {
        this.onEvent(message.method ?? '', message.params ?? {})
        continue
      }
      const call = this.waiting.get(message.id)
      this.waiting.delete(message.id)
      if (message.error === undefined) call?.resolve(message.result ?? {})
      else call?.reject(new Error(message.error.message))
    }
  }
}

/** Scrolls through the page, so that parts which appear on scrolling are there, and measures it. */
const MEASURE = `(async () => {
  const wait = ms => new Promise(done => setTimeout(done, ms))
  await Promise.race([document.fonts.ready, wait(3000)])
  const at = scrollY
  for (let y = 0; y < Math.min(document.documentElement.scrollHeight, 12000); y += innerHeight * .8) { scrollTo(0, y); await wait(40) }
  scrollTo(0, at)
  await wait(250)
  const wide = []
  for (const el of document.body?.querySelectorAll('*') ?? []) {
    const box = el.getBoundingClientRect()
    if (box.width === 0 || box.right <= innerWidth + 1 || wide.length >= ${String(MAX_PROBLEMS)}) continue
    let clipped = false
    for (let up = el.parentElement; up && up !== document.body; up = up.parentElement) {
      if (getComputedStyle(up).overflowX !== 'visible') { clipped = true; break }
    }
    if (!clipped) wide.push('<' + el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\\s+/).join('.') : '') + '> ends at ' + Math.round(box.right) + ' px')
  }
  return { tiny: innerWidth < 600 && !document.querySelector('meta[name=viewport]'), height: Math.max(document.documentElement.scrollHeight, innerHeight), wide: document.documentElement.scrollWidth > innerWidth + 1 ? wide : [] }
})()`

/** The readable part of a protocol value. */
function textOf(value: unknown): string {
  if (typeof value === 'string') return value
  return value === undefined ? 'undefined' : JSON.stringify(value)
}

/** Turn a browser event into a problem, if it is one. */
function problemOf(method: string, params: Record<string, unknown>, files: Map<string, string>): string | undefined {
  if (method === 'Runtime.exceptionThrown') {
    const details = params['exceptionDetails'] as { text: string; lineNumber: number; exception?: { description?: string } }
    return `script error: ${details.exception?.description?.split('\n')[0] ?? details.text} (line ${String(details.lineNumber + 1)})`
  }
  if (method === 'Runtime.consoleAPICalled' && params['type'] === 'error') {
    const args = params['args'] as { value?: unknown; description?: string }[]
    return `console error: ${args.map(arg => arg.description ?? textOf(arg.value)).join(' ').slice(0, 300)}`
  }
  if (method === 'Network.requestWillBeSent') {
    files.set(String(params['requestId']), (params['request'] as { url: string }).url)
    return undefined
  }
  if (method === 'Network.loadingFailed' && params['canceled'] !== true) {
    const url = files.get(String(params['requestId'])) ?? 'a file'
    return `did not load: ${url.slice(0, 200)} (${String(params['errorText'])})`
  }
  if (method === 'Network.responseReceived') {
    const response = params['response'] as { url: string; status: number }
    // The browser asks every site for this icon by itself; a page without one is not at fault.
    if (response.status >= 400 && !response.url.endsWith('/favicon.ico')) return `did not load: ${response.url.slice(0, 200)} (HTTP ${String(response.status)})`
  }
  return undefined
}

/** Put page columns next to each other on as few pictures as stay readable. */
async function sheets(columns: readonly Buffer[], perSheet: number): Promise<Buffer[]> {
  const open = requireSharp()
  const out: Buffer[] = []
  for (let first = 0; first < columns.length; first += perSheet) {
    const group = columns.slice(first, first + perSheet)
    const sizes = await Promise.all(group.map(async column => await open(column).metadata()))
    let left = 0
    const placed = group.map((input, index) => {
      const at = { input, left, top: 0 }
      left += (sizes[index]?.width ?? 0) + 12
      return at
    })
    if (group.length === 1) out.push(...group)
    else {
      const height = Math.max(...sizes.map(size => size.height))
      out.push(await open({ create: { width: left - 12, height, channels: 3, background: '#808080' } }).composite(placed).png().toBuffer())
    }
  }
  return out
}

/** Look at a page on one screen. */
async function viewScreen(
  pipe: Pipe, url: string, screen: PageScreen, script: string | undefined, wanted: PagePictures,
): Promise<PageView> {
  const { targetId } = await pipe.send('Target.createTarget', { url: 'about:blank' })
  const { sessionId } = await pipe.send('Target.attachToTarget', { targetId, flatten: true })
  const send = (method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> =>
    pipe.send(method, params, String(sessionId))
  const problems = new Set<string>()
  const files = new Map<string, string>()
  const loaded = Promise.withResolvers<undefined>()
  pipe.onEvent = (method, params) => {
    if (method === 'Page.loadEventFired') loaded.resolve(undefined)
    // A dialog would hold the page still; the script that opened it goes on as if the person had agreed.
    if (method === 'Page.javascriptDialogOpening') {
      problems.add(`opened a dialog: ${textOf(params['message']).slice(0, 200)}`)
      void send('Page.handleJavaScriptDialog', { accept: true }).catch((_pageClosed: unknown) => {})
    }
    const problem = problemOf(method, params, files)
    if (problem !== undefined && problems.size < MAX_PROBLEMS) problems.add(problem)
  }
  const evaluate = async (expression: string, statements = false): Promise<{ value?: unknown; error?: string }> => {
    const answer = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true, replMode: statements })
    const failure = answer['exceptionDetails'] as { text: string; exception?: { description?: string } } | undefined
    if (failure !== undefined) return { error: failure.exception?.description ?? failure.text }
    return { value: (answer['result'] as { value?: unknown }).value }
  }
  await Promise.all([send('Page.enable'), send('Runtime.enable'), send('Network.enable')])
  // Not as a mobile device: that widens the page to whatever sticks out, and so hides it.
  await send('Emulation.setDeviceMetricsOverride', { width: screen.width, height: screen.height, deviceScaleFactor: 1, mobile: false })
  const { errorText } = await send('Page.navigate', { url })
  if (typeof errorText === 'string') throw new Error(`the page did not open: ${errorText}`)
  // A page that keeps loading, for example a stream, is looked at as it is.
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([loaded.promise, new Promise((done) => { timer = setTimeout(done, 10_000) })])
  clearTimeout(timer)
  let result: string | undefined
  if (script !== undefined) {
    let answer = await evaluate(script, true)
    // Written like the body of a function, which is as clear.
    if (answer.error?.includes('Illegal return') === true) answer = await evaluate(`(async () => {${script}\n})()`)
    result = answer.error === undefined ? textOf(answer.value) : `error: ${answer.error}`
  }
  const measuring = await evaluate(MEASURE)
  if (measuring.error !== undefined) problems.add(`could not be measured: ${measuring.error.slice(0, 200)}`)
  const measured = measuring.value as { tiny: boolean; height: number; wide: string[] } | undefined
  if (measured?.tiny === true) {
    problems.add('phones show it tiny: add <meta name="viewport" content="width=device-width, initial-scale=1">')
  }
  const pageHeight = measured?.height ?? screen.height
  const scale = screen.width < 900 ? 1 : WIDE_SCALE
  const shoot = async (params: Record<string, unknown>): Promise<Buffer> =>
    Buffer.from(String((await send('Page.captureScreenshot', { format: 'png', ...params }))['data']), 'base64')
  let pictures: Buffer[] = []
  let shown = 0
  if (wanted === 'screen') {
    pictures = [await shoot({})]
    shown = screen.height
  } else if (wanted === 'page') {
    const columns: Buffer[] = []
    for (; shown < pageHeight && columns.length < MAX_TILES; shown += TILE_HEIGHT) {
      const clip = { x: 0, y: shown, width: screen.width, height: Math.min(TILE_HEIGHT, pageHeight - shown), scale }
      columns.push(await shoot({ clip, captureBeyondViewport: true }))
    }
    pictures = await sheets(columns, scale === 1 ? MAX_TILES : 2)
  }
  pipe.onEvent = () => {}
  await pipe.send('Target.closeTarget', { targetId })
  const seen = { screen, pageHeight, pictures, shown, tooWide: measured?.wide ?? [], problems: [...problems] }
  return result === undefined ? seen : { ...seen, result }
}

/**
 * Open a page and look at it on every screen.
 * @param url - a `file:`, `http:` or `https:` address.
 * @param screens - the screens, one after the other, each with a fresh load.
 * @param options - `script` runs in the loaded page before the pictures; `pictures` says how much to show;
 *   `browser` replaces the installed one in tests.
 * @returns one view per screen.
 */
export async function viewPage(
  url: string, screens: readonly PageScreen[],
  options: { script?: string; pictures?: PagePictures; signal?: AbortSignal; browser?: string } = {},
): Promise<PageView[]> {
  options.signal?.throwIfAborted()
  const browser = options.browser ?? browserPaths().find(path => existsSync(path))
  if (browser === undefined) throw new Error('no Chrome, Edge or Chromium was found on this computer')
  const profile = await mkdtemp(join(tmpdir(), 'hackdev-page-'))
  const child = spawn(browser, [
    '--headless=new', '--remote-debugging-pipe', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-background-networking', '--disable-sync', '--mute-audio', '--hide-scrollbars', 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], windowsHide: true })
  const pipe = new Pipe(child.stdio[3] as Writable, child.stdio[4] as Readable)
  const gone = Promise.withResolvers<undefined>()
  child.once('error', (error) => { pipe.end(error); gone.resolve(undefined) })
  child.once('exit', () => { pipe.end(new Error('the browser closed')); gone.resolve(undefined) })
  const stop = (): void => {
    pipe.end(new Error('stopped'))
    child.kill()
  }
  options.signal?.addEventListener('abort', stop, { once: true })
  try {
    const views: PageView[] = []
    for (const screen of screens) views.push(await viewScreen(pipe, url, screen, options.script, options.pictures ?? 'page'))
    await pipe.send('Browser.close').catch((_alreadyClosing: unknown) => {})
    return views
  } catch (error) {
    options.signal?.throwIfAborted()
    throw error
  } finally {
    options.signal?.removeEventListener('abort', stop)
    const late = setTimeout(() => { child.kill() }, 3_000)
    await gone.promise
    clearTimeout(late)
    // The browser's helpers let go of the profile a moment after it closed. It lies in the temporary folder either way.
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch((_stillInUse: unknown) => {})
  }
}
