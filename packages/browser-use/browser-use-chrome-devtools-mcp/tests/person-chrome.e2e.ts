/** A question nobody answers and one answered late, with two own headless Chromiums: one of them stands for the person's. */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer as createSite } from 'node:http'
import { connect, createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { BrowserChoice } from '../src/choice.ts'
import { CdpRelay } from '../src/relay.ts'
import { Tools } from './server-tools.ts'

const executable = process.env['DSH_BROWSER_EXECUTABLE']

it.skipIf(executable === undefined)('goes on in its own browser, and takes the allowed one for later work without a second question', { timeout: 120_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'hackdev-247-'))
  const seen: string[] = []
  const site = createSite((request, response) => {
    seen.push(request.url ?? '')
    response.setHeader('Content-Type', 'text/html')
    response.end('<title>Site</title>')
  })
  await new Promise<void>((resolve) => { site.listen(0, '127.0.0.1', resolve) })
  const address = `http://127.0.0.1:${String((site.address() as { port: number }).port)}`
  const browser = (name: string) => {
    mkdirSync(join(root, name))
    return new BrowserChoice({
      userDataDir: join(root, 'nobody'), unattended: true, site: async () => undefined,
      fallback: { headless: true, executablePath: executable!, isolated: false, userDataDir: join(root, name) },
    })
  }
  const persons = browser('persons'), started = browser('started')
  const real = new URL(await persons.other())
  // A gate before the person's browser holds every connection back until they allow it, as Chrome's question does.
  const held: Array<() => void> = []
  const gate = createServer((socket: Socket) => {
    socket.on('error', () => {})
    held.push(() => {
      const onward = connect(Number(real.port), '127.0.0.1')
      onward.on('error', () => { socket.destroy() })
      socket.pipe(onward).pipe(socket)
    })
  })
  await new Promise<void>((resolve) => { gate.listen(0, '127.0.0.1', resolve) })
  const own = `ws://127.0.0.1:${String((gate.address() as { port: number }).port)}${real.pathname}`
  const relay = new CdpRelay(() => started.other(), undefined, {
    isolateContexts: false, own: async () => own, askMs: 1_000, closesTabs: () => true, tabRestMs: 100, onClose: () => started.close(),
  })
  const endpoint = await relay.start()
  const first = await Tools.start(`${endpoint}?client=a1`, root)
  try {
    await relay.ready()
    expect(relay.inOwn).toBe(false)
    expect((await first.call('new_page', { url: `${address}/job` })).failed).toBe(false)
    // Twenty Sessions one after another leave no tabs behind.
    for (let session = 0; session < 20; session++) {
      const short = await Tools.start(`${endpoint}?client=s${String(session)}`, root)
      await short.call('new_page', { url: `${address}/short` })
      await short.stop()
      relay.retire(`s${String(session)}`)
    }
    await expect.poll(async () => (await first.call('list_pages')).text.match(/\/short/gu)?.length ?? 0, { timeout: 10_000, interval: 300 }).toBe(0)
    expect((await first.call('list_pages')).text).toContain('/job')

    expect(held).toHaveLength(1)
    held[0]!()
    await expect.poll(() => relay.questionState).toBe('allowed')
    expect((await first.call('new_page', { url: `${address}/still` })).failed).toBe(false)
    expect(relay.inOwn).toBe(false)
    expect(await relay.moveToOwn()).toBe(true)
    await new Promise(resolve => setTimeout(resolve, 150))
    const moved = await first.call('new_page', { url: `${address}/own` })
    expect(moved.failed, moved.text).toBe(false)
    expect(relay.inOwn).toBe(true)
    expect(moved.text).not.toContain('/job')
    expect(relay.takeLost('a1')).toEqual(expect.arrayContaining([`${address}/job`, `${address}/still`]))
    expect(held).toHaveLength(1)
    expect(seen).toContain('/own')
  } finally {
    await first.stop()
    await relay.close()
    await persons.close()
    gate.close()
    await new Promise<void>((resolve) => { site.close(() => { resolve() }); site.closeAllConnections() })
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 })
  }
})
