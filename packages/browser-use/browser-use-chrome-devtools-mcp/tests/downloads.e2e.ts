/** Downloads with the patched server, the relay and an own headless Chromium with a temporary profile. */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { BrowserChoice } from '../src/choice.ts'
import { CdpRelay } from '../src/relay.ts'
import { Tools } from './server-tools.ts'

const executable = process.env['DSH_BROWSER_EXECUTABLE']
/** A PDF of one empty page. */
const PDF = '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj '
  + '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 99 99]>>endobj\ntrailer<</Root 1 0 R>>'

describe.skipIf(executable === undefined).each([false, true])('downloads in an own Chromium that asks where to save: %s', { timeout: 90_000 }, (asks) => {
  let root = '', saved = '', work = '', site = ''
  let server: Server, choice: BrowserChoice, relay: CdpRelay, tools: Tools, foreign: Tools

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'hackdev-download-'))
    const profile = join(root, 'profile')
    saved = join(root, 'saved')
    work = join(root, 'work')
    for (const folder of [saved, work, join(profile, 'Default')]) mkdirSync(folder, { recursive: true })
    writeFileSync(join(profile, 'Default', 'Preferences'), JSON.stringify({ download: { default_directory: saved, prompt_for_download: asks } }))
    const attachment = (name: string) => ({ 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${name}"` })
    server = createServer((request, response) => {
      const path = request.url ?? ''
      if (path === '/') {
        response.writeHead(200, { 'Content-Type': 'text/html', 'Set-Cookie': 'sid=1' }).end(`<title>Files</title><h1>Files</h1>
          <a href="/file.bin">plain</a> <a href="/tab.bin" target="_blank">tab</a> <a href="/far.bin" target="_blank" rel="noopener">noopener</a>
          <a href="/slow.bin">slow</a> <a href="/broken.bin">broken</a>
          <form method="post" action="/post.bin"><button>post</button></form>
          <button onclick="const a=document.createElement('a');a.href=window.URL.createObjectURL(new Blob(['blob text']));a.download='blob.txt';a.click()">blob</button>
          <button onclick="for(const n of [1,2,3,4]){const a=document.createElement('a');a.href='/many'+n+'.bin';a.download='';document.body.append(a);a.click()}">many</button>`)
      } else if (path === '/secret.bin' && request.headers.cookie !== 'sid=1') {
        response.writeHead(403, { 'Content-Type': 'text/html' }).end('<title>Sign in</title><input type=password>')
      } else if (path === '/slow.bin' || path === '/broken.bin') {
        response.writeHead(200, { ...attachment(path.slice(1)), 'Content-Length': '200000' })
        response.write(Buffer.alloc(100_000))
        setTimeout(() => {
          if (path === '/broken.bin') response.destroy()
          else response.end(Buffer.alloc(100_000))
        }, path === '/broken.bin' ? 300 : 6_000).unref()
      } else if (path.endsWith('.bin')) response.writeHead(200, attachment(path.slice(1))).end(`content of ${path}`)
      else if (path === '/paper.pdf') response.writeHead(200, { 'Content-Type': 'application/pdf' }).end(PDF)
      else if (path === '/boxed.txt') response.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Security-Policy': 'sandbox' }).end('boxed text')
      else if (path === '/export') setTimeout(() => { response.writeHead(200, attachment('export.bin')).end('made late') }, 22_000).unref()
      else if (path === '/missing') response.writeHead(404, attachment('missing')).end()
      else if (path === '/empty') response.writeHead(204).end()
      else response.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>A page</title>')
    })
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    site = `http://127.0.0.1:${String((server.address() as { port: number }).port)}`
    choice = new BrowserChoice({
      // A folder nothing ever runs on stands for the person's Chrome, so this test cannot reach the real one.
      userDataDir: join(root, 'nobody'), unattended: true, site: async () => undefined,
      fallback: { headless: process.env['DSH_BROWSER_HEADED'] === undefined, executablePath: executable!, isolated: false, userDataDir: profile },
    })
    relay = new CdpRelay(() => choice.other(), undefined, {
      isolateContexts: false, own: async () => undefined, onClose: () => choice.close(), saveFolder: own => choice.saveFolder(own),
    })
    const endpoint = await relay.start()
    await relay.ready()
    tools = await Tools.start(`${endpoint}?client=a1`, work)
    foreign = await Tools.start(`${endpoint}?client=a2`, work)
    await foreign.call('new_page', { url: `${site}/other` })
    tools.page = Number(/(\d+): Files /u.exec((await tools.call('new_page', { url: `${site}/` })).text)?.[1])
  }, 90_000)

  afterAll(async () => {
    await tools.stop()
    await foreign.stop()
    await relay.close()
    server.closeAllConnections()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 })
  }, 60_000)

  it('names the file after a click, soon, and says nothing of an unchanged page', async () => {
    for (const [link, name] of [['plain', 'file.bin'], ['tab', 'tab.bin'], ['noopener', 'far.bin'], ['post', 'post.bin'], ['blob', 'blob.txt']] as const) {
      const clicked = await tools.call('click', { uid: await tools.uid(link) })
      const answer = clicked.text.includes('finished') ? clicked : await tools.call('downloads', { wait_ms: 5_000 })
      expect(answer.text, link).toContain(`saved as ${join(saved, name)}`)
      expect(clicked.text, link).not.toContain('Nothing on the page has changed yet')
      expect(clicked.ms, link).toBeLessThan(3_000)
      expect(existsSync(join(saved, name))).toBe(true)
    }
  })

  it('fetches with the sign-ins of the browser, leaves no empty tab, and puts a file where the work wants it without overwriting', async () => {
    writeFileSync(join(work, 'secret.bin'), 'mine')
    const answer = await tools.call('download_file', { url: `${site}/secret.bin`, saveAs: work })
    expect(answer.text).toContain(`saved as ${join(work, 'secret (1).bin')}`)
    expect(readFileSync(join(work, 'secret.bin'), 'utf8')).toBe('mine')
    expect(readFileSync(join(work, 'secret (1).bin'), 'utf8')).toBe('content of /secret.bin')
    // Nothing is left in the download folder, and a folder elsewhere is made.
    expect(readdirSync(saved).some(name => name.startsWith('secret'))).toBe(false)
    const elsewhere = join(root, 'Project files', 'in')
    const moved = await tools.call('download_file', { url: `${site}/secret.bin`, saveAs: `${elsewhere}/` })
    expect(moved.text).toContain(`saved as ${join(elsewhere, 'secret.bin')}`)
    // One that is still on its way goes there when it is finished.
    const slow = await tools.call('download_file', { url: `${site}/slow.bin`, saveAs: join(elsewhere, 'named.bin'), wait_ms: 500 })
    expect(slow.text).toContain(`When it is finished it goes to ${join(elsewhere, 'named.bin')}`)
    const id = /Download (d\d+)/u.exec(slow.text)![1]!
    expect((await tools.call('downloads', { id, wait_ms: 20_000 })).text).toContain(`saved as ${join(elsewhere, 'named.bin')}`)
    expect(statSync(join(elsewhere, 'named.bin')).size).toBe(200_000)
    // Same names get a number from Chrome, never the place of the file before.
    await tools.call('download_file', { url: `${site}/file.bin` })
    expect(existsSync(join(saved, 'file (1).bin'))).toBe(true)
    const pages = await tools.call('list_pages')
    expect(pages.text.match(/about:blank/gu)?.length ?? 0).toBeLessThanOrEqual(1)
    expect(pages.text).toMatch(/127\.0\.0\.1:\d+\/\)? \[selected\]/u)
  })

  it('saves what a tab shows: a PDF in the viewer, a text that may not save itself, and data', async () => {
    const paper = await tools.call('download_file', { url: `${site}/paper.pdf` })
    expect(paper.text).toContain(join(saved, 'paper.pdf'))
    expect(readFileSync(join(saved, 'paper.pdf'), 'latin1')).toBe(PDF)
    const boxed = await tools.call('download_file', { url: `${site}/boxed.txt` })
    expect(boxed.text).toContain(join(saved, 'boxed.txt'))
    expect(readFileSync(join(saved, 'boxed.txt'), 'utf8')).toBe('boxed text')
    const data = await tools.call('download_file', { url: 'data:text/plain,hello' })
    expect(data.text).toContain('finished, 5 bytes')
    await tools.call('new_page', { url: `${site}/paper.pdf` })
    expect((await tools.call('download_file')).text).toContain(join(saved, 'paper (1).pdf'))
    const open = await tools.call('list_pages')
    await tools.call('close_page', { pageId: Number(/(\d+): [^\n]*paper\.pdf/u.exec(open.text)?.[1]) })
    await tools.call('select_page', { pageId: tools.page })
  })

  it('opens a file address as a download at once, and explains one that gives nothing', async () => {
    const file = await tools.call('new_page', { url: `${site}/direct.bin` })
    expect(file.text).toContain(join(saved, 'direct.bin'))
    expect(file.text).toContain('its empty tab was closed')
    expect(file.ms).toBeLessThan(5_000)
    const went = await tools.call('navigate_page', { url: `${site}/went.bin` })
    expect(went.text).toContain(join(saved, 'went.bin'))
    expect(went.text).toContain('the tab stays where it was')
    const missing = await tools.call('download_file', { url: `${site}/missing` })
    expect(missing).toMatchObject({ failed: true, text: expect.stringContaining('404') as unknown })
    const empty = await tools.call('download_file', { url: `${site}/empty` })
    expect(empty).toMatchObject({ failed: true, text: expect.stringContaining('started no download') as unknown })
    const html = await tools.call('download_file', { url: `${site}/other` })
    expect(html).toMatchObject({ failed: true, text: expect.stringContaining('web page ("A page") and not a file') as unknown })
  })

  it('waits for a file the site takes long to make, and still answers before the caller gives up', async () => {
    const made = await tools.call('download_file', { url: `${site}/export`, wait_ms: 45_000 })
    expect(made.text).toContain(join(saved, 'export.bin'))
    expect(made.ms).toBeLessThan(55_000)
  })

  it('follows a slow one, cancels one, and tells of one that broke', async () => {
    const slow = await tools.call('click', { uid: await tools.uid('slow') })
    expect(slow.text).toContain('is running, 50% of 200 KB')
    const id = /Download (d\d+): slow/u.exec(slow.text)?.[1]
    expect((await tools.call('downloads', { id, wait_ms: 500 })).text).toContain('is running')
    expect((await tools.call('downloads', { id, wait_ms: 20_000 })).text).toContain('finished, 200 KB')
    expect(statSync(join(saved, 'slow.bin')).size).toBe(200_000)
    const again = /Download (d\d+): slow/u.exec((await tools.call('click', { uid: await tools.uid('slow') })).text)?.[1]
    expect((await tools.call('downloads', { id: again, cancel: true })).text).toContain('was cancelled')
    const broken = await tools.call('download_file', { uid: await tools.uid('broken') })
    expect(broken.text).toMatch(/failed|nothing came/u)
  })

  it('keeps four at once apart, and never shows them to another Session', async () => {
    await tools.call('click', { uid: await tools.uid('many') })
    await tools.call('downloads', { wait_ms: 10_000 })
    for (const number of [1, 2, 3, 4]) expect(existsSync(join(saved, `many${String(number)}.bin`)), String(number)).toBe(true)
    expect((await foreign.call('downloads')).text).toContain('Nothing was downloaded')
    expect(readdirSync(work).sort()).toEqual(['secret (1).bin', 'secret.bin'])
  })
})

describe.skipIf(executable === undefined)('the browser started here', { timeout: 60_000 }, () => {
  it('keeps a sign-in that was made just before it closes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'hackdev-signin-'))
    const seen: Array<string | undefined> = []
    const site = createServer((request, response) => {
      if (request.url === '/in') response.setHeader('Set-Cookie', 'sid=42; Max-Age=86400')
      if (request.url === '/see') seen.push(request.headers.cookie)
      response.setHeader('Content-Type', 'text/html')
      response.end('<title>Site</title>')
    })
    await new Promise<void>((resolve) => { site.listen(0, '127.0.0.1', resolve) })
    const address = `http://127.0.0.1:${String((site.address() as { port: number }).port)}`
    try {
      for (const path of ['/in', '/see']) {
        const choice = new BrowserChoice({
          userDataDir: join(root, 'nobody'), unattended: true, site: async () => undefined,
          fallback: { headless: true, executablePath: executable!, isolated: false, userDataDir: join(root, 'profile') },
        })
        const relay = new CdpRelay(() => choice.other(), undefined, {
          isolateContexts: false, own: async () => undefined, onClose: () => choice.close(), saveFolder: own => choice.saveFolder(own),
        })
        const tools = await Tools.start(await relay.start(), root)
        await relay.ready()
        expect((await tools.call('new_page', { url: `${address}${path}` })).failed).toBe(false)
        await tools.stop()
        await relay.close()
      }
      expect(seen).toEqual(['sid=42'])
    } finally {
      await new Promise<void>((resolve) => { site.close(() => { resolve() }); site.closeAllConnections() })
      rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 })
    }
  })
})
