/** The person's Chrome beside another browser: asked once, never waited for long, and taken when nobody is interrupted. */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CdpRelay, type RelayOptions } from '../src/relay.ts'
import { testBrowser, testClient, type TestBrowser } from './asking-chrome.ts'

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

/** A relay between the person's Chrome, which asks, and another browser, which does not. */
async function twoBrowsers(options: RelayOptions = {}) {
  const own = await testBrowser(true, 'own')
  const other = await testBrowser(false, 'other')
  const state: { own: string | undefined } = { own: own.url }
  const relay = new CdpRelay(async () => other.url, undefined, {
    isolateContexts: false, own: async () => state.own, askMs: 80, ...options,
  })
  const url = await relay.start()
  cleanups.push(own.close, other.close, () => relay.close())
  return { own, other, state, relay, url }
}
const until = (test: () => boolean): Promise<void> => expect.poll(test).toBe(true)
const page = (targetId: string, url: string, more: object = {}) => ({ targetId, type: 'page', url, browserContextId: 'DEFAULT', ...more })
/** Let the browser open pages when a client asks for one. */
function opensPages(browser: TestBrowser): void {
  let next = 0
  browser.reply = ({ method, params }) => {
    if (method === 'Target.createTarget') {
      const targetId = `P${String(++next)}`
      browser.event({ method: 'Target.targetCreated', params: { targetInfo: page(targetId, String(params?.['url'])) } })
      return { targetId }
    }
    return {}
  }
}

describe('a question nobody answers', () => {
  it('lets the same call go on in the other browser, and is put once', async () => {
    const { own, other, relay } = await twoBrowsers()
    const before = Date.now()
    await relay.ready()
    expect(Date.now() - before).toBeGreaterThanOrEqual(75)
    expect(relay.connected).toBe(true)
    expect(relay.inOwn).toBe(false)
    expect(relay.questionState).toBe('open')
    expect(other.asked()).toBe(1)
    for (let call = 0; call < 5; call++) {
      await relay.askPerson()
      expect(await relay.moveToOwn()).toBe(false)
      await relay.ready()
    }
    // When the other browser is lost the question is neither repeated nor waited for again.
    relay.disconnect()
    await relay.ready()
    expect(own.asked()).toBe(1)
    expect(relay.inOwn).toBe(false)
    expect(other.asked()).toBe(2)
  })

  it('is waited for while the person answers in time', async () => {
    const { own, other, relay } = await twoBrowsers({ askMs: 5_000 })
    const ready = relay.ready()
    await until(() => own.asked() === 1)
    own.allow()
    await ready
    expect(relay.inOwn).toBe(true)
    expect(other.asked()).toBe(0)
  })

  it('takes the other browser in the same call when the person declines, when Chrome ends it, or when its port is stale', async () => {
    for (const answer of ['refuse', 'hangUp'] as const) {
      const { own, relay } = await twoBrowsers({ askMs: 5_000 })
      const ready = relay.ready()
      await until(() => own.asked() === 1)
      own[answer]()
      await ready
      expect(relay.inOwn).toBe(false)
      expect(relay.questionState).toBe(answer === 'refuse' ? 'refused' : 'unusable')
      await relay.askPerson()
      expect(own.asked()).toBe(1)
      expect(await relay.refused()).toBe(answer === 'refuse')
    }
    const { state, relay } = await twoBrowsers({ askMs: 5_000 })
    state.own = 'ws://127.0.0.1:1/devtools/browser/stale'
    await relay.ready()
    expect(relay.inOwn).toBe(false)
  })

  it('is put again only for a Chrome that was started anew', async () => {
    const { own, state, relay } = await twoBrowsers({ askMs: 5_000 })
    const ready = relay.ready()
    await until(() => own.asked() === 1)
    own.refuse()
    await ready
    const anew = await testBrowser(true, 'anew')
    cleanups.push(anew.close)
    state.own = anew.url
    await relay.askPerson()
    await until(() => anew.asked() === 1)
    expect(relay.questionState).toBe('open')
  })
})

describe('moving to the person\'s Chrome', () => {
  it('uses the connection they allowed without a second question, and sends the clients there', async () => {
    const { own, other, relay, url } = await twoBrowsers()
    await relay.ready()
    const client = await testClient(url)
    await client.ask('Browser.getVersion')
    own.allow()
    await until(() => relay.questionState === 'allowed')
    // Allowed alone changes nothing: the work goes on where it is.
    expect(relay.inOwn).toBe(false)
    expect((await client.ask('Browser.getVersion')).result).toEqual({ echo: 'Browser.getVersion' })
    expect(await relay.moveToOwn()).toBe(true)
    await client.closed
    expect(relay.inOwn).toBe(true)
    expect(relay.connections).toBe(2)
    const next = await testClient(url)
    await next.ask('Target.getTargets')
    expect(own.received.some(({ method }) => method === 'Target.getTargets')).toBe(true)
    expect(own.asked()).toBe(1)
    expect(other.received.some(({ method }) => method === 'Target.getTargets')).toBe(false)
    await next.close()
  })

  it('keeps the other browser when the allowed Chrome has quit or does not answer', async () => {
    const quit = await twoBrowsers()
    await quit.relay.ready()
    quit.own.allow()
    await until(() => quit.relay.questionState === 'allowed')
    quit.own.drop()
    await until(() => quit.relay.questionState === undefined)
    expect(await quit.relay.moveToOwn()).toBe(false)
    expect(quit.relay.connected).toBe(true)

    const stuck = await twoBrowsers({ requestMs: 60 })
    await stuck.relay.ready()
    stuck.own.allow()
    await until(() => stuck.relay.questionState === 'allowed')
    stuck.own.hang(true)
    expect(await stuck.relay.moveToOwn()).toBe(false)
    expect(stuck.relay.connected).toBe(true)
  })

  it('sets a hanging Chrome of the person aside without losing what they allowed', async () => {
    const { own, relay } = await twoBrowsers({ askMs: 5_000, requestMs: 60 })
    const ready = relay.ready()
    await until(() => own.asked() === 1)
    own.allow()
    await ready
    expect(await relay.alive()).toBe(true)
    own.hang(true)
    expect(await relay.alive()).toBe(false)
    relay.setAside()
    await relay.ready()
    expect(relay.inOwn).toBe(false)
    expect(relay.allowed).toBe(true)
    expect(own.asked()).toBe(1)
  })

  it('does not drop the new browser for a check that began in the one before', async () => {
    const { own, other, relay } = await twoBrowsers()
    await relay.ready()
    own.allow()
    await until(() => relay.questionState === 'allowed')
    // One Session asks whether the browser works while another one moves everybody on.
    other.hang(true)
    const checked = relay.alive()
    expect(await relay.moveToOwn()).toBe(true)
    expect(await checked).toBe(true)
    expect(relay.inOwn).toBe(true)
  })

  it('stays when somebody began to work while the person\'s Chrome was being tried', async () => {
    const { own, relay } = await twoBrowsers()
    await relay.ready()
    own.allow()
    await until(() => relay.questionState === 'allowed')
    let free = true
    const moving = relay.moveToOwn(() => free)
    free = false
    expect(await moving).toBe(false)
    expect(relay.inOwn).toBe(false)
    free = true
    expect(await relay.moveToOwn(() => free)).toBe(true)
  })

  it('tells a Session which pages it had open, also after its server was started again', async () => {
    const { other, relay, url } = await twoBrowsers()
    opensPages(other)
    await relay.ready()
    const first = await testClient(`${url}?client=a1`)
    await first.ask('Target.createTarget', { url: 'about:blank' })
    other.event({ method: 'Target.targetInfoChanged', params: { targetInfo: page('P1', 'https://shop.example/cart') } })
    await first.ask('Target.createTarget', { url: 'about:blank' })
    expect(relay.openPages('a1')).toBe(2)
    await first.close()
    const again = await testClient(`${url}?client=a1`)
    await again.ask('Browser.getVersion')
    expect(relay.openPages('a1')).toBe(2)
    expect(relay.openPages('a2')).toBe(0)
    relay.disconnect()
    await again.closed
    expect(relay.takeLost('a1')).toEqual(['https://shop.example/cart'])
    expect(relay.takeLost('a1')).toEqual([])
  })
})

describe('tabs that nobody needs any more', () => {
  it('forgets a page that closed while its Session had no server', async () => {
    const { other, relay, url } = await twoBrowsers()
    opensPages(other)
    await relay.ready()
    const stays = await testClient(`${url}?client=a2`)
    await stays.ask('Target.setDiscoverTargets', { discover: true })
    const first = await testClient(`${url}?client=a1`)
    await first.ask('Target.createTarget', { url: 'https://a.example' })
    await first.close()
    await until(() => relay.clientCount === 1)
    expect(relay.openPages('a1')).toBe(1)
    other.event({ method: 'Target.targetDestroyed', params: { targetId: 'P1' } })
    await until(() => relay.openPages('a1') === 0)
    await stays.close()
  })

  const pages = (count: number) => Array.from({ length: count }, (_none, index) => page(`P${String(index + 1)}`, 'https://a.example'))

  it('closes those of a Session that ended in a browser started here, but never the last tab', async () => {
    const { other, relay, url } = await twoBrowsers({ closesTabs: () => true, tabRestMs: 40 })
    opensPages(other)
    const open = other.reply
    other.reply = command => command.method === 'Target.getTargets' ? { targetInfos: pages(2) } : open(command)
    await relay.ready()
    const client = await testClient(`${url}?client=a1`)
    await client.ask('Target.createTarget', { url: 'https://a.example' })
    await client.ask('Target.createTarget', { url: 'https://b.example' })
    await client.close()
    relay.retire('a1')
    await until(() => other.received.some(({ method }) => method === 'Target.closeTarget'))
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(other.received.filter(({ method }) => method === 'Target.closeTarget').map(({ params }) => params)).toEqual([{ targetId: 'P2' }])
  })

  it('leaves a tab alone that another Session works in, and every tab in a browser of somebody else', async () => {
    for (const closes of [true, false]) {
      const { other, relay, url } = await twoBrowsers({ closesTabs: () => closes, tabRestMs: 400 })
      opensPages(other)
      const open = other.reply
      other.reply = command => command.method === 'Target.getTargets' ? { targetInfos: [...pages(1), page('P9', 'about:blank')] } : open(command)
      await relay.ready()
      const client = await testClient(`${url}?client=a1`)
      await client.ask('Target.createTarget', { url: 'https://a.example' })
      await client.close()
      relay.retire('a1')
      const parent = await testClient(`${url}?client=a2`)
      await parent.ask('Target.setAutoAttach', { autoAttach: true, flatten: true })
      if (closes) {
        other.event({ method: 'Target.attachedToTarget', params: { sessionId: 'S1', targetInfo: page('P1', 'https://a.example'), waitingForDebugger: false } })
        await until(() => parent.inbox.some(({ method }) => method === 'Target.attachedToTarget'))
        await parent.ask('Page.captureScreenshot', {}, 'S1')
      }
      await new Promise(resolve => setTimeout(resolve, 500))
      expect(other.received.some(({ method }) => method === 'Target.closeTarget')).toBe(false)
      await parent.close()
    }
  })

  it('does not wait for a tab that never lets a second client attach', async () => {
    const { other, relay, url } = await twoBrowsers({ requestMs: 80 })
    const attach = (targetId: string) => {
      other.event({ method: 'Target.attachedToTarget', params: { sessionId: `S-${targetId}`, waitingForDebugger: false, targetInfo: { targetId, type: 'tab', url: '' } } })
    }
    other.reply = ({ method, params }) => {
      if (method === 'Target.getTargets') return { targetInfos: ['STUCK', 'FINE'].map(targetId => ({ targetId, type: 'tab' })) }
      if (method !== 'Target.attachToTarget') return {}
      if (params?.['targetId'] === 'STUCK') return undefined
      attach('FINE')
      return { sessionId: 'S-FINE' }
    }
    await relay.ready()
    const first = await testClient(url)
    await first.ask('Target.setAutoAttach', { autoAttach: true, flatten: true })
    const second = await testClient(url)
    await second.ask('Target.setAutoAttach', { autoAttach: true, flatten: true })
    const attached = () => second.inbox.filter(({ method }) => method === 'Target.attachedToTarget').map(({ params }) => params?.['sessionId'])
    expect(attached()).toEqual(['S-FINE'])
    // When it attaches after all, nobody gets a session they did not ask for.
    attach('STUCK')
    await until(() => other.received.some(({ method, params }) => method === 'Target.detachFromTarget' && params?.['sessionId'] === 'S-STUCK'))
    expect(attached()).toEqual(['S-FINE'])
    expect(first.inbox.some(({ method }) => method === 'Target.attachedToTarget')).toBe(false)
    await first.close()
    await second.close()
  })
})

describe('downloads through the shared connection', () => {
  it('never lets a client change where files go for everybody', async () => {
    const { other, relay, url } = await twoBrowsers()
    await relay.ready()
    const client = await testClient(url)
    for (const method of ['Browser.setDownloadBehavior', 'Page.setDownloadBehavior']) {
      for (const behavior of ['allow', 'allowAndName', 'deny']) {
        expect((await client.ask(method, { behavior, downloadPath: '/tmp' })).error?.message).toContain('belongs to the person')
      }
    }
    expect(other.received.some(({ method }) => method.endsWith('setDownloadBehavior'))).toBe(false)
    expect((await client.ask('Browser.setDownloadBehavior', { behavior: 'default', eventsEnabled: true })).error).toBeUndefined()
    await client.close()
    await until(() => other.received.some(({ method, params }) => method === 'Browser.setDownloadBehavior' && params?.['eventsEnabled'] === false))
  })

  it('saves files without a window only while a client works, when the browser would ask where', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'hackdev-direct-'))
    cleanups.push(() => rm(folder, { recursive: true, force: true }))
    let asks = false
    const { other, relay, url } = await twoBrowsers({
      saveFolder: own => Promise.resolve(asks && !own ? folder : undefined), directMs: 150,
    })
    opensPages(other)
    const behaviors = () => other.received.filter(({ method }) => method === 'Browser.setDownloadBehavior').map(({ params }) => params?.['behavior'])
    await relay.ready()
    const client = await testClient(url)
    await client.ask('Browser.setDownloadBehavior', { behavior: 'default', eventsEnabled: true })
    await client.ask('Target.createTarget', { url: 'https://a.example' })
    // This browser saves by itself, so its setting is left alone.
    expect(behaviors()).toEqual(['default'])
    relay.disconnect()
    asks = true
    await relay.ready()
    const next = await testClient(url)
    await next.ask('Browser.setDownloadBehavior', { behavior: 'default', eventsEnabled: true })
    await next.ask('Target.createTarget', { url: 'https://a.example' })
    await next.ask('Target.createTarget', { url: 'https://b.example' })
    expect(behaviors()).toEqual(['default', 'default', 'allowAndName'])
    // A second client that comes now must not bring the window back, also not by naming the profile.
    for (const more of [{}, { browserContextId: 'DEFAULT' }]) {
      expect((await next.ask('Browser.setDownloadBehavior', { behavior: 'default', eventsEnabled: true, ...more })).error).toBeUndefined()
    }
    expect(behaviors()).toHaveLength(3)
    await writeFile(join(folder, 'report.pdf'), 'old')
    await writeFile(join(folder, 'G9'), 'new')
    const params = { guid: 'G9', frameId: 'P2', url: 'https://a.example/f', suggestedFilename: 'report.pdf' }
    other.event({ method: 'Browser.downloadWillBegin', params })
    other.event({ method: 'Browser.downloadProgress', params: { guid: 'G9', state: 'completed', filePath: join(folder, 'G9') } })
    await until(() => next.inbox.some(({ params }) => params?.['state'] === 'completed'))
    expect(next.inbox.find(({ params }) => params?.['state'] === 'completed')?.params?.['filePath']).toBe(join(folder, 'report (1).pdf'))
    expect(await readFile(join(folder, 'report.pdf'), 'utf8')).toBe('old')
    // The person's own setting is back soon after the work.
    await until(() => behaviors().at(-1) === 'default' && behaviors().length === 4)
    await next.close()
  })

  it('tells of a download only the client whose page it came from, also through a tab that closed at once', async () => {
    const { other, relay, url } = await twoBrowsers()
    opensPages(other)
    await relay.ready()
    const mine = await testClient(`${url}?client=a1`)
    const foreign = await testClient(`${url}?client=a2`)
    await mine.ask('Target.createTarget', { url: 'https://a.example' })
    const begin = (guid: string, frameId: string) => { other.event({ method: 'Browser.downloadWillBegin', params: { guid, frameId, url: 'https://a.example/f', suggestedFilename: 'f' } }) }
    const progress = (guid: string, state: string) => { other.event({ method: 'Browser.downloadProgress', params: { guid, state, totalBytes: 2, receivedBytes: 1 } }) }
    const told = (client: typeof mine) => client.inbox.filter(({ method }) => method?.startsWith('Browser.download') === true).map(({ params }) => params?.['guid'])
    begin('G1', 'P1')
    progress('G1', 'inProgress')
    other.event({ method: 'Target.targetCreated', params: { targetInfo: page('NEW', '', { openerId: 'P1' }) } })
    other.event({ method: 'Target.targetDestroyed', params: { targetId: 'NEW' } })
    begin('G2', 'NEW')
    await until(() => told(mine).length === 3)
    expect(relay.downloading).toBe(2)
    progress('G1', 'completed')
    progress('G2', 'canceled')
    await until(() => told(mine).length === 5)
    expect(relay.downloading).toBe(0)
    expect(told(foreign)).toEqual([])
    // A frame Chrome does not name goes to both; each server knows its own pages.
    begin('G3', 'FRAME')
    await until(() => told(mine).length === 6 && told(foreign).length === 1)
    await mine.close()
    await foreign.close()
  })
})
