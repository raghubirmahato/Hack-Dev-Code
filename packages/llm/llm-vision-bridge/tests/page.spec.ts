/** `view_page`: what a page looks like on a computer and a phone, and what is wrong with it. */
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Context } from '@hackdevcode/cordis'
import type { ToolExecution } from '@hackdevcode/dsh-tools'
import { browserPaths, DEFAULT_SCREENS, viewPage, type PageView } from '../src/page.ts'
import { applyPageTool, describeView, localAddress, screensFor } from '../src/page-tool.ts'

const phone = DEFAULT_SCREENS.slice(1)
let folder = ''
beforeEach(async () => { folder = await mkdtemp(join(tmpdir(), 'dsh-page-')) })
afterEach(async () => { await rm(folder, { recursive: true, force: true }) })

const view = (over: Partial<PageView> = {}): PageView => ({
  screen: { name: 'phone', width: 390, height: 844 }, pageHeight: 900, shown: 1_600, pictures: [Buffer.from('png')], tooWide: [], problems: [], ...over,
})

describe('view_page arguments', () => {
  it('opens files and pages of this computer only', () => {
    expect(localAddress('site/index.html')).toBeUndefined()
    expect(localAddress('http://localhost:3000/a')).toBe('http://localhost:3000/a')
    expect(localAddress('http://127.0.0.1:8080')).toBe('http://127.0.0.1:8080/')
    for (const page of ['https://example.com', 'http://localhost.example.com', 'http://[']) expect(() => localAddress(page)).toThrow('this computer')
  })

  it('looks at a computer and a phone unless widths are named', () => {
    expect(screensFor(undefined).map(screen => screen.width)).toEqual([1280, 390])
    expect(screensFor([768])).toEqual([{ name: '768 px', width: 768, height: 800 }])
    expect(() => screensFor([1, 2])).toThrow('from 240 to 2560')
    expect(() => screensFor([400, 500, 600, 700])).toThrow('1 to 3 widths')
  })

  it('knows where browsers are installed', () => {
    expect(browserPaths('win32', { ProgramFiles: 'P', LOCALAPPDATA: 'L' })).toHaveLength(4)
    expect(browserPaths('linux')[0]).toBe('/usr/bin/google-chrome')
    expect(browserPaths('darwin')[0]).toContain('Google Chrome.app')
  })
})

describe('describeView', () => {
  it('says that all is well, or what is not', () => {
    expect(describeView(view())).toBe('phone (390x844): the page is 900 px high.\nNothing sticks out, and there were no errors.')
    const text = describeView(view({ pageHeight: 9_000, shown: 6_400, tooWide: ['<div> ends at 900 px'], problems: ['script error: x'], result: '3' }))
    expect(text).toContain('the picture ends at 6400 px')
    expect(text).toContain('Script result: 3\nWider than the screen: <div> ends at 900 px\nProblem: script error: x')
    expect(describeView(view({ result: '3' }), view({ result: '3' }))).toContain('Script result: the same.')
  })
})

describe('the tool', () => {
  interface Registered {
    execute: (args: { page: string; script?: string }, exec: ToolExecution) => Promise<{ screens: { text: string; images: unknown[] }[] }>
    output: { render: (args: unknown, value: unknown) => { type: string }[] }
  }
  function mount(files: Record<string, 'file' | 'directory'>, asked: unknown[] = []): Registered {
    let tool: Registered | undefined
    const saved = { attachmentId: 'sha256:a', mediaType: 'image/png', width: 390, height: 900 }
    const attachments = { saveImage: ({ data }: { data: Buffer }) => Promise.resolve({ ...saved, bytes: data.length }) }
    const ctx = {
      get: (name: string) => name === 'attachments' ? attachments : undefined,
      fs: {
        resolve: (path: string) => Promise.resolve({ displayPath: path }),
        stat: (target: { displayPath: string }) => {
          const type = files[target.displayPath]
          return Promise.resolve(type === undefined ? undefined : { type })
        },
        processPath: (target: { displayPath: string }) => join(folder, target.displayPath),
      },
      tools: { register: (one: Registered) => { tool = one } },
    }
    applyPageTool(ctx as unknown as Context, { remember: () => {} }, (url, screens, options) => {
      asked.push({ url, widths: screens.map(screen => screen.width), script: options?.script, pictures: options?.pictures })
      return Promise.resolve([view({ result: 'done' })])
    })
    return tool as Registered
  }
  const exec = { signal: new AbortController().signal } as unknown as ToolExecution

  it('shows words, then pictures', async () => {
    const asked: unknown[] = []
    const tool = mount({ 'index.html': 'file' }, asked)
    const value = await tool.execute({ page: ' index.html ', script: 'go()' }, exec)
    expect(asked).toEqual([{ url: pathToFileURL(join(folder, 'index.html')).href, widths: [1280, 390], script: 'go()', pictures: 'screen' }])
    expect(tool.output.render({}, value).map(block => block.type)).toEqual(['text', 'image'])
  })

  it('says when there is nothing to open', async () => {
    const tool = mount({ docs: 'directory' })
    await expect(tool.execute({ page: 'gone.html' }, exec)).rejects.toMatchObject({ code: 'FS_NOT_FOUND' })
    await expect(tool.execute({ page: 'docs' }, exec)).rejects.toMatchObject({ code: 'FS_NOT_REGULAR_FILE' })
    await expect(tool.execute({ page: ' ' }, exec)).rejects.toThrow('must name')
  })
})

describe.skipIf(!browserPaths().some(path => existsSync(path)))('a real browser', () => {
  it('shows the page after the script, with its faults, and leaves nothing behind', async () => {
    const file = join(folder, 'page.html')
    await writeFile(file, `<meta name="viewport" content="width=device-width"><body style="margin:0;height:2000px">
      <img src="gone.png"><div id="wide" style="width:900px;height:20px"></div><input id="q">
      <script>console.error('oops', 3); alert('hello'); missing()</script>`)
    const before = (await readdir(tmpdir())).filter(name => name.startsWith('hackdev-page-'))
    const [seen] = await viewPage(pathToFileURL(file).href, phone, { script: 'const q = document.querySelector("#q"); q.value = "tea"; await 1; q.value' })
    expect(seen?.result).toBe('tea')
    expect(seen?.pageHeight).toBeGreaterThanOrEqual(2_000)
    expect(seen?.tooWide).toEqual(['<div#wide> ends at 900 px'])
    expect(seen?.problems.join('\n')).toMatch(/console error: oops 3[\s\S]*missing is not defined/u)
    expect(seen?.problems.join('\n')).toContain('gone.png')
    expect(seen?.problems).toContain('opened a dialog: hello')
    const size = async (picture: Buffer | undefined): Promise<number[]> => {
      const { width, height } = await sharp(picture).metadata()
      return [width, height]
    }
    expect(seen?.pictures).toHaveLength(1)
    expect(await size(seen?.pictures[0])).toEqual([390 * 2 + 12, 1_600])
    const [visible] = await viewPage(pathToFileURL(file).href, phone, { pictures: 'screen' })
    expect(await size(visible?.pictures[0])).toEqual([390, 844])
    const [returned] = await viewPage(pathToFileURL(file).href, phone, { pictures: 'none', script: 'const a = await 2 // two\nreturn a + 1' })
    expect(returned).toMatchObject({ result: '3', pictures: [] })
    expect((await readdir(tmpdir())).filter(name => name.startsWith('hackdev-page-'))).toEqual(before)
  }, 60_000)

  it('notices a page that phones show tiny, and one that does not open', async () => {
    const file = join(folder, 'old.html')
    await writeFile(file, '<p>hello')
    const [seen] = await viewPage(pathToFileURL(file).href, phone)
    expect(seen?.problems).toEqual([expect.stringContaining('viewport')])
    await expect(viewPage(pathToFileURL(join(folder, 'none.html')).href, phone)).rejects.toThrow('did not open')
  }, 60_000)

  it('stops when the caller stops', async () => {
    await expect(viewPage('about:blank', phone, { signal: AbortSignal.abort(new Error('enough')) })).rejects.toThrow('enough')
    await expect(viewPage('about:blank', phone, { browser: join(folder, 'no-browser') })).rejects.toThrow('ENOENT')
  }, 60_000)
})
