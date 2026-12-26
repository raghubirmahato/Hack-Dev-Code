import { createServer } from 'node:http'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocket, WebSocketServer } from 'ws'
import type { RawData } from 'ws'
import { CdpRelay, chromeUserDataDir, readChromeEndpoint, textOf, type ChromeRefusal } from '../src/relay.ts'
import { holdRelay } from '../src/shared-relay.ts'

/** A fake Chrome browser endpoint: answers every command with its own id and records what it received. */
async function fakeChrome() {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await new Promise<void>((resolve) => { server.once('listening', resolve) })
  const received: Array<{ id?: number; method?: string; params?: Record<string, unknown> }> = []
  let connections = 0
  let socket: WebSocket | undefined
  const muted = new Set<string>()
  server.on('connection', (connection) => {
    connections++
    socket = connection
    connection.on('message', (data: RawData) => {
      const message = JSON.parse(textOf(data)) as { id?: number; method?: string; sessionId?: string; params?: Record<string, unknown> }
      received.push(message)
      if (message.sessionId !== undefined && muted.has(message.sessionId)) return
      if (message.method === 'Target.attachToTarget') {
        connection.send(JSON.stringify({ id: message.id, result: { sessionId: `S${String(message.id)}` } }))
      } else if (message.method === 'Target.createBrowserContext') {
        connection.send(JSON.stringify({ id: message.id, result: { browserContextId: 'CTX' } }))
      } else {
        connection.send(JSON.stringify({ id: message.id, result: { echo: message.method } }))
      }
    })
  })
  const address = server.address() as { port: number }
  return {
    url: `ws://127.0.0.1:${String(address.port)}/devtools/browser/fake`,
    received,
    connections: () => connections,
    event: (message: object) => { socket?.send(JSON.stringify(message)) },
    /** A page that hangs answers nothing. */
    mute: (sessionId: string) => { muted.add(sessionId) },
    drop: () => { socket?.close() },
    close: () => new Promise<void>((resolve) => { server.close(() => { resolve() }) }),
  }
}

/** Open a client to the relay and send/receive CDP messages. */
async function client(url: string) {
  const socket = new WebSocket(url)
  const inbox: Array<Record<string, unknown>> = []
  socket.on('message', (data: RawData) => { inbox.push(JSON.parse(textOf(data)) as Record<string, unknown>) })
  await new Promise<void>((resolve, reject) => { socket.once('open', () => { resolve() }); socket.once('error', reject) })
  const until = async (test: () => boolean): Promise<void> => {
    for (let i = 0; i < 200 && !test(); i++) await new Promise(resolve => setTimeout(resolve, 10))
    expect(test()).toBe(true)
  }
  return {
    socket,
    inbox,
    until,
    send: (message: object) => { socket.send(JSON.stringify(message)) },
    close: () => new Promise<void>((resolve) => { socket.once('close', () => { resolve() }); socket.close() }),
  }
}

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

describe('Chrome relay', () => {
  it('connects to Chrome once and serves one Session after another on that connection', async () => {
    const chrome = await fakeChrome()
    cleanups.push(chrome.close)
    const relay = new CdpRelay(async () => chrome.url)
    const url = await relay.start()
    cleanups.push(() => relay.close())

    const first = await client(url)
    first.send({ id: 1, method: 'Target.getTargets' })
    first.send({ id: 2, method: 'Target.attachToTarget', params: { targetId: 'T1', flatten: true } })
    await first.until(() => first.inbox.length === 2)
    expect(first.inbox).toEqual([{ id: 1, result: { echo: 'Target.getTargets' } }, { id: 2, result: { sessionId: 'S2' } }])
    chrome.event({ method: 'Target.attachedToTarget', params: { sessionId: 'AUTO' } })
    await first.until(() => first.inbox.length === 3)
    await first.close()

    // The Session's targets are detached and automatic attachment is turned off; the Chrome connection stays.
    const cleanupMethods = (): Array<string | undefined> => chrome.received.slice(2).map(message => message.method)
    await first.until(() => cleanupMethods().length >= 4)
    expect(cleanupMethods()).toEqual(['Target.setAutoAttach', 'Target.setDiscoverTargets', 'Target.detachFromTarget', 'Target.detachFromTarget'])
    expect(chrome.received.slice(4).map(message => message.params?.['sessionId'])).toEqual(['S2', 'AUTO'])

    // The next Session reuses the connection: Chrome is not asked again, and its ids start over without clashing.
    const second = await client(url)
    second.send({ id: 1, method: 'Browser.getVersion' })
    await second.until(() => second.inbox.length === 1)
    expect(second.inbox[0]).toEqual({ id: 1, result: { echo: 'Browser.getVersion' } })
    expect(chrome.connections()).toBe(1)
    expect(relay.connections).toBe(1)
    await second.close()
  })

  it('leaves out a tab that hangs, so that the work in all others goes on', async () => {
    const chrome = await fakeChrome()
    cleanups.push(chrome.close)
    const relay = new CdpRelay(async () => chrome.url, undefined, { isolateContexts: false, patience: { tab: 60, page: 120 } })
    const url = await relay.start()
    cleanups.push(() => relay.close())
    const one = await client(url)
    cleanups.push(one.close)
    one.send({ id: 1, method: 'Target.setAutoAttach', params: { autoAttach: true, flatten: true } })
    await one.until(() => one.inbox.length === 1)
    const attach = (sessionId: string, targetId: string, type: string, parent?: string) => {
      chrome.event({ method: 'Target.attachedToTarget', params: { sessionId, targetInfo: { targetId, type }, waitingForDebugger: false }, ...parent === undefined ? {} : { sessionId: parent } })
    }
    attach('TAB-OK', 'T1', 'tab')
    attach('TAB-HUNG', 'T2', 'tab')
    await one.until(() => one.inbox.length === 3)
    attach('PAGE-OK', 'P1', 'page', 'TAB-OK')
    for (const [id, sessionId] of [[2, 'TAB-OK'], [3, 'TAB-HUNG']] as const) one.send({ id, method: 'Target.setAutoAttach', sessionId, params: { autoAttach: true, flatten: true } })
    const gone = () => one.inbox.filter(message => message['method'] === 'Target.targetDestroyed').map(message => message['params'])
    await one.until(() => gone().length === 1)
    expect(gone()).toEqual([{ targetId: 'T2' }])
    expect(one.inbox).toContainEqual({ method: 'Target.detachedFromTarget', params: { sessionId: 'TAB-HUNG', targetId: 'T2' } })
    expect(chrome.received).toContainEqual(expect.objectContaining({ method: 'Target.detachFromTarget', params: { sessionId: 'TAB-HUNG' } }))
    // A page that answers stays, and one that does not is taken from its tab.
    attach('PAGE-HUNG', 'P3', 'page', 'TAB-OK')
    one.send({ id: 4, method: 'Runtime.enable', sessionId: 'PAGE-OK' })
    chrome.mute('PAGE-HUNG')
    one.send({ id: 5, method: 'Runtime.enable', sessionId: 'PAGE-HUNG' })
    await one.until(() => gone().length === 2)
    expect(gone()[1]).toEqual({ targetId: 'P3' })
    expect(one.inbox).toContainEqual({ method: 'Target.detachedFromTarget', params: { sessionId: 'PAGE-HUNG', targetId: 'P3' }, sessionId: 'TAB-OK' })
    expect(one.inbox.some(message => message['id'] === 4)).toBe(true)
  })

  it('reconnects after Chrome closes the connection, and reports a Chrome that is not reachable', async () => {
    const chrome = await fakeChrome()
    cleanups.push(chrome.close)
    const relay = new CdpRelay(async () => chrome.url)
    const url = await relay.start()
    cleanups.push(() => relay.close())
    const first = await client(url)
    first.send({ id: 1, method: 'Browser.getVersion' })
    await first.until(() => first.inbox.length === 1)
    const closed = new Promise<void>((resolve) => { first.socket.once('close', () => { resolve() }) })
    chrome.drop()
    await closed
    const second = await client(url)
    second.send({ id: 7, method: 'Browser.getVersion' })
    await second.until(() => second.inbox.length === 1)
    expect(chrome.connections()).toBe(2)
    await second.close()

    const unreachable = new CdpRelay(async () => { throw new Error('Chrome is not running with remote debugging allowed') })
    const lonely = await unreachable.start()
    cleanups.push(() => unreachable.close())
    const refused = await client(lonely)
    const reason = await new Promise<string>((resolve) => { refused.socket.once('close', (_code, why) => { resolve(why.toString()) }) })
    expect(reason).toContain('remote debugging')
  })

  it('does not ask a person who refused again until Chrome starts anew', async () => {
    let asked = 0
    const refusing = createServer()
    refusing.on('upgrade', (_request, socket) => {
      asked++
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
    })
    await new Promise<void>((resolve) => { refusing.listen(0, '127.0.0.1', resolve) })
    cleanups.push(() => new Promise<void>((resolve) => { refusing.close(() => { resolve() }) }))
    const chrome = await fakeChrome()
    cleanups.push(chrome.close)
    let endpoint = `ws://127.0.0.1:${String((refusing.address() as { port: number }).port)}/devtools/browser/first`
    const relay = new CdpRelay(async () => endpoint)
    const url = await relay.start()
    cleanups.push(() => relay.close())
    const closing = async (): Promise<string> => {
      const one = await client(url)
      return new Promise<string>((resolve) => { one.socket.once('close', (_code, why) => { resolve(why.toString()) }) })
    }
    expect(await relay.refused()).toBe(false)
    expect(await closing()).toContain('did not allow')
    expect(await closing()).toContain('did not allow')
    expect(asked).toBe(1)
    expect(relay.failure).toContain('the person did not allow the connection')
    expect(await relay.refused()).toBe(true)
    // Chrome started anew.
    endpoint = chrome.url
    expect(await relay.refused()).toBe(false)
    const later = await client(url)
    later.send({ id: 1, method: 'Browser.getVersion' })
    await later.until(() => later.inbox.length === 1)
    expect(relay.failure).toBeUndefined()
    await later.close()
  })

  it('remembers a refusal when the provider is loaded again', async () => {
    const refusing = createServer()
    refusing.on('upgrade', (_request, socket) => { socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n') })
    await new Promise<void>((resolve) => { refusing.listen(0, '127.0.0.1', resolve) })
    cleanups.push(() => new Promise<void>((resolve) => { refusing.close(() => { resolve() }) }))
    const endpoint = `ws://127.0.0.1:${String((refusing.address() as { port: number }).port)}/devtools/browser/one`
    const create = (refusal: ChromeRefusal): CdpRelay => new CdpRelay(async () => endpoint, undefined, {}, refusal)
    const first = holdRelay('/refusing', create, 20)
    const one = await client(await first.endpoint)
    await new Promise<void>((resolve) => { one.socket.once('close', () => { resolve() }) })
    first.release()
    const second = holdRelay('/refusing', create, 20)
    expect(second.relay).not.toBe(first.relay)
    expect(await second.relay.refused()).toBe(true)
    second.release()
  })

  it('keeps an allowed connection for a provider that is loaded again', async () => {
    const chrome = await fakeChrome()
    cleanups.push(chrome.close)
    const create = (): CdpRelay => new CdpRelay(async () => chrome.url)
    const first = holdRelay('/profile', create, 60)
    const one = await client(await first.endpoint)
    one.send({ id: 1, method: 'Browser.getVersion' })
    await one.until(() => one.inbox.length === 1)
    await one.close()
    first.release()
    const second = holdRelay('/profile', create, 60)
    expect(second.relay).toBe(first.relay)
    const two = await client(await second.endpoint)
    two.send({ id: 1, method: 'Browser.getVersion' })
    await two.until(() => two.inbox.length === 1)
    expect(chrome.connections()).toBe(1)
    await two.close()
    second.release()
    await expect.poll(() => second.relay.connected).toBe(false)
    const third = holdRelay('/profile', create, 60)
    expect(third.relay).not.toBe(first.relay)
    third.release()
  })

  it('reads Chrome\'s published endpoint and knows where each channel keeps it', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'dsh-chrome-port-'))
    cleanups.push(() => { rmSync(directory, { recursive: true, force: true }) })
    await expect(readChromeEndpoint(directory)).rejects.toThrow('chrome://inspect/#remote-debugging')
    writeFileSync(join(directory, 'DevToolsActivePort'), '9333\n/devtools/browser/abc\n')
    expect(await readChromeEndpoint(directory)).toBe('ws://127.0.0.1:9333/devtools/browser/abc')
    writeFileSync(join(directory, 'DevToolsActivePort'), 'nonsense')
    await expect(readChromeEndpoint(directory)).rejects.toThrow('invalid')
    expect(chromeUserDataDir('stable', 'win32', { LOCALAPPDATA: 'C:\\L' }, 'C:\\H')).toBe(join('C:\\L', 'Google', 'Chrome', 'User Data'))
    expect(chromeUserDataDir('canary', 'win32', {}, 'C:\\H')).toBe(join('C:\\H', 'AppData', 'Local', 'Google', 'Chrome SxS', 'User Data'))
    expect(chromeUserDataDir('beta', 'darwin', {}, '/Users/a')).toBe(join('/Users/a', 'Library', 'Application Support', 'Google', 'Chrome Beta'))
    expect(chromeUserDataDir('stable', 'linux', {}, '/home/a')).toBe(join('/home/a', '.config', 'google-chrome'))
    expect(chromeUserDataDir('dev', 'linux', { XDG_CONFIG_HOME: '/x' }, '/home/a')).toBe(join('/x', 'google-chrome-unstable'))
  })
})

describe('Chrome relay when Chrome is gone', () => {
  it('says that a browser is starting, and only a dialled Chrome is said to ask the person', async () => {
    const never = new Promise<string>(() => {})
    const starting = new CdpRelay(() => never, undefined, { asksPerson: () => false })
    await expect(starting.ready(20)).rejects.toThrow('still starting')
    await starting.close()
    const choosing = new CdpRelay(() => never)
    await expect(choosing.ready(20)).rejects.toThrow('still starting')
    await choosing.close()
  })

  it('lets go of a hanging browser at once, so that the next call connects anew', async () => {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    await new Promise<void>((resolve) => { server.once('listening', resolve) })
    const { port } = server.address() as { port: number }
    // A paused socket takes no part in closing, like a browser that hangs.
    server.on('connection', (socket) => { socket.pause() })
    const relay = new CdpRelay(async () => `ws://127.0.0.1:${String(port)}`, undefined, { asksPerson: () => false })
    try {
      await relay.ready()
      relay.drop()
      await expect.poll(() => relay.connected).toBe(false)
      await relay.ready()
      expect(relay.connections).toBe(2)
    } finally {
      for (const socket of server.clients) socket.terminate()
      await relay.close()
      server.close()
    }
  })

  it('does not send anybody to the person\'s Chrome when a browser of its own is gone', async () => {
    const relay = new CdpRelay(async () => 'ws://127.0.0.1:1/devtools/browser/stale', undefined, { asksPerson: () => false })
    await expect(relay.ready()).rejects.toThrow('the separate browser of these tools did not answer')
    await relay.close()
  })

  it('reports a port file left by a Chrome that has quit', async () => {
    const relay = new CdpRelay(async () => 'ws://127.0.0.1:1/devtools/browser/stale')
    const url = await relay.start()
    try {
      const socket = new WebSocket(url)
      const reason = await new Promise<string>((resolve) => { socket.once('close', (_code, why) => { resolve(why.toString()) }) })
      expect(reason).toContain('Chrome is not running or remote debugging is off')
      expect(relay.connections).toBe(0)
    } finally {
      await relay.close()
    }
  })
})

describe('Chrome relay protections', () => {
  it('refuses a client without the token and any web page, and cleans up private contexts and orphan attaches', async () => {
    const chrome = await fakeChrome()
    cleanups.push(chrome.close)
    const relay = new CdpRelay(async () => chrome.url)
    const url = await relay.start()
    cleanups.push(() => relay.close())
    const refused = async (target: string, headers?: Record<string, string>): Promise<boolean> => {
      const socket = new WebSocket(target, headers === undefined ? {} : { headers })
      return new Promise<boolean>((resolve) => {
        socket.once('open', () => { socket.close(); resolve(false) })
        socket.once('error', () => { resolve(true) })
      })
    }
    expect(await refused(url.replace(/[0-9a-f]{48}$/u, 'guess'))).toBe(true)
    expect(await refused(url, { Origin: 'https://evil.example' })).toBe(true)
    expect(chrome.connections()).toBe(0)

    const session = await client(url)
    session.send({ id: 1, method: 'Target.createBrowserContext' })
    await session.until(() => session.inbox.length === 1)
    await session.close()
    await session.until(() => chrome.received.some(message => message.method === 'Target.disposeBrowserContext'))

    // An attach that arrives with nobody connected is resumed and released at once.
    const before = chrome.received.length
    chrome.event({ method: 'Target.attachedToTarget', params: { sessionId: 'LATE', waitingForDebugger: true } })
    await session.until(() => chrome.received.length >= before + 2)
    expect(chrome.received.slice(before).map(message => message.method)).toEqual(['Runtime.runIfWaitingForDebugger', 'Target.detachFromTarget'])
  })
})

/** Fake Chrome endpoint simulating multiple browser contexts, targets, sessions, and optional context-creation errors. */
async function fakeMultiContextChrome(options: { failCreateContext?: boolean } = {}) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await new Promise<void>((resolve) => { server.once('listening', resolve) })
  const received: Array<{ id?: number; method?: string; sessionId?: string; params?: Record<string, unknown> }> = []
  let connections = 0
  let nextContext = 1
  let nextTarget = 1
  let nextSession = 1
  const contexts = new Set<string>()
  const targets = new Map<string, { targetId: string; type: string; url: string; browserContextId?: string }>([
    ['T-USER', { targetId: 'T-USER', type: 'page', url: 'https://user.example' }],
  ])
  let socket: WebSocket | undefined
  server.on('connection', (connection) => {
    connections++
    socket = connection
    connection.on('message', (data: RawData) => {
      const message = JSON.parse(textOf(data)) as { id?: number; method?: string; sessionId?: string; params?: Record<string, unknown> }
      received.push(message)
      if (message.method === 'Target.createBrowserContext') {
        if (options.failCreateContext === true) {
          connection.send(JSON.stringify({ id: message.id, error: { code: -32000, message: 'context creation failed' } }))
          return
        }
        const browserContextId = `CTX-${String(nextContext++)}`
        contexts.add(browserContextId)
        connection.send(JSON.stringify({ id: message.id, result: { browserContextId } }))
      } else if (message.method === 'Target.disposeBrowserContext') {
        const ctxId = message.params?.['browserContextId']
        if (typeof ctxId === 'string') contexts.delete(ctxId)
        connection.send(JSON.stringify({ id: message.id, result: {} }))
      } else if (message.method === 'Target.getBrowserContexts') {
        connection.send(JSON.stringify({ id: message.id, result: { browserContextIds: [...contexts] } }))
      } else if (message.method === 'Target.createTarget') {
        const targetId = `T-${String(nextTarget++)}`
        const url = typeof message.params?.['url'] === 'string' ? message.params['url'] : 'about:blank'
        const browserContextId = typeof message.params?.['browserContextId'] === 'string' ? message.params['browserContextId'] : undefined
        targets.set(targetId, { targetId, type: 'page', url, ...browserContextId === undefined ? {} : { browserContextId } })
        connection.send(JSON.stringify({ id: message.id, result: { targetId } }))
      } else if (message.method === 'Target.getTargets') {
        connection.send(JSON.stringify({ id: message.id, result: { targetInfos: [...targets.values()] } }))
      } else if (message.method === 'Target.attachToTarget') {
        const sessionId = `S-${String(nextSession++)}`
        connection.send(JSON.stringify({ id: message.id, result: { sessionId } }))
      } else {
        connection.send(JSON.stringify({
          id: message.id,
          result: { echo: message.method, ...message.sessionId === undefined ? {} : { sessionId: message.sessionId } },
        }))
      }
    })
  })
  const address = server.address() as { port: number }
  return {
    url: `ws://127.0.0.1:${String(address.port)}/devtools/browser/multi`,
    received,
    connections: () => connections,
    event: (message: object) => { socket?.send(JSON.stringify(message)) },
    drop: () => { socket?.close() },
    close: () => new Promise<void>((resolve) => { server.close(() => { resolve() }) }),
  }
}

describe('Chrome relay multi-client isolation', () => {
  it('serves two clients concurrently over one Chrome connection with isolated browser contexts, sessions, and events', async () => {
    const chrome = await fakeMultiContextChrome()
    cleanups.push(chrome.close)
    const relay = new CdpRelay(async () => chrome.url)
    const url = await relay.start()
    cleanups.push(() => relay.close())

    // Connect both clients concurrently on a cold relay; Chrome should still see only one upstream connection.
    const [clientA, clientB] = await Promise.all([client(url), client(url)])
    expect(relay.clientCount).toBe(2)

    // Both clients use identical local CDP ids and create targets without specifying browserContextId.
    clientA.send({ id: 1, method: 'Target.createTarget', params: { url: 'https://a.example' } })
    clientB.send({ id: 1, method: 'Target.createTarget', params: { url: 'https://b.example' } })
    await clientA.until(() => clientA.inbox.length === 1)
    await clientB.until(() => clientB.inbox.length === 1)

    expect(chrome.connections()).toBe(1)
    expect(relay.connections).toBe(1)

    const targetA = (clientA.inbox[0]?.['result'] as { targetId: string }).targetId
    const targetB = (clientB.inbox[0]?.['result'] as { targetId: string }).targetId
    expect(targetA).not.toBe(targetB)

    // Each client received its own lazily created isolated browserContextId on upstream Target.createTarget.
    const createTargets = chrome.received.filter(message => message.method === 'Target.createTarget')
    expect(createTargets).toHaveLength(2)
    const ctxA = createTargets.find(message => message.params?.['url'] === 'https://a.example')?.params?.['browserContextId'] as string
    const ctxB = createTargets.find(message => message.params?.['url'] === 'https://b.example')?.params?.['browserContextId'] as string
    expect(ctxA).toMatch(/^CTX-\d+$/u)
    expect(ctxB).toMatch(/^CTX-\d+$/u)
    expect(ctxA).not.toBe(ctxB)

    // A second Target.createTarget from clientA reuses its isolated browserContextId without creating another context.
    const contextCountBefore = chrome.received.filter(message => message.method === 'Target.createBrowserContext').length
    clientA.send({ id: 2, method: 'Target.createTarget', params: { url: 'https://a2.example' } })
    await clientA.until(() => clientA.inbox.length === 2)
    expect(chrome.received.filter(message => message.method === 'Target.createBrowserContext')).toHaveLength(contextCountBefore)
    const secondTargetA = chrome.received.find(message => message.params?.['url'] === 'https://a2.example')
    expect(secondTargetA?.params?.['browserContextId']).toBe(ctxA)

    // Target.getTargets and Target.getBrowserContexts are scoped to each client's own browser context.
    clientA.send({ id: 3, method: 'Target.getTargets' })
    clientB.send({ id: 2, method: 'Target.getTargets' })
    clientA.send({ id: 4, method: 'Target.getBrowserContexts' })
    clientB.send({ id: 3, method: 'Target.getBrowserContexts' })
    await clientA.until(() => clientA.inbox.length === 4)
    await clientB.until(() => clientB.inbox.length === 3)

    const targetsSeenByA = (clientA.inbox[2]?.['result'] as { targetInfos: Array<{ targetId: string }> }).targetInfos.map(info => info.targetId)
    const targetsSeenByB = (clientB.inbox[1]?.['result'] as { targetInfos: Array<{ targetId: string }> }).targetInfos.map(info => info.targetId)
    expect(targetsSeenByA).toContain(targetA)
    expect(targetsSeenByA).not.toContain(targetB)
    expect(targetsSeenByA).not.toContain('T-USER')
    expect(targetsSeenByB).toEqual([targetB])
    expect(clientA.inbox[3]).toEqual({ id: 4, result: { browserContextIds: [ctxA] } })
    expect(clientB.inbox[2]).toEqual({ id: 3, result: { browserContextIds: [ctxB] } })

    // Attach sessions for each client and verify session-scoped events and target lifecycle events stay isolated.
    clientA.send({ id: 5, method: 'Target.attachToTarget', params: { targetId: targetA, flatten: true } })
    clientB.send({ id: 4, method: 'Target.attachToTarget', params: { targetId: targetB, flatten: true } })
    await clientA.until(() => clientA.inbox.length === 5)
    await clientB.until(() => clientB.inbox.length === 4)
    const sessionA = (clientA.inbox[4]?.['result'] as { sessionId: string }).sessionId
    const sessionB = (clientB.inbox[3]?.['result'] as { sessionId: string }).sessionId

    chrome.event({ method: 'Page.loadEventFired', sessionId: sessionA, params: { timestamp: 1 } })
    chrome.event({ method: 'Page.loadEventFired', sessionId: sessionB, params: { timestamp: 2 } })
    chrome.event({ method: 'Target.targetCreated', params: { targetInfo: { targetId: 'T-A-POPUP', browserContextId: ctxA } } })
    chrome.event({ method: 'Target.attachedToTarget', params: { sessionId: 'S-A-POPUP', targetInfo: { targetId: 'T-A-POPUP', browserContextId: ctxA } } })
    chrome.event({ method: 'Target.targetCreated', params: { targetInfo: { targetId: 'T-USER-NEW' } } })
    await clientA.until(() => clientA.inbox.length === 8)
    await clientB.until(() => clientB.inbox.length === 5)

    expect(clientA.inbox.slice(5)).toEqual([
      { method: 'Page.loadEventFired', sessionId: sessionA, params: { timestamp: 1 } },
      { method: 'Target.targetCreated', params: { targetInfo: { targetId: 'T-A-POPUP', browserContextId: ctxA } } },
      { method: 'Target.attachedToTarget', params: { sessionId: 'S-A-POPUP', targetInfo: { targetId: 'T-A-POPUP', browserContextId: ctxA } } },
    ])
    expect(clientB.inbox.slice(4)).toEqual([
      { method: 'Page.loadEventFired', sessionId: sessionB, params: { timestamp: 2 } },
    ])

    // Cross-client session/target/context commands are rejected locally and never forwarded to Chrome.
    const receivedBeforeBlocked = chrome.received.length
    clientA.send({ id: 6, method: 'Runtime.evaluate', sessionId: sessionB, params: { expression: '1' } })
    clientA.send({ id: 7, method: 'Target.disposeBrowserContext', params: { browserContextId: ctxB } })
    clientA.send({ id: 8, method: 'Target.closeTarget', params: { targetId: targetB } })
    await clientA.until(() => clientA.inbox.length === 11)
    expect(clientA.inbox.slice(8).every(message => (message['error'] as { code: number } | undefined)?.code === -32001)).toBe(true)
    expect(chrome.received).toHaveLength(receivedBeforeBlocked)

    // ClientA creates an extra context, then disconnects: only clientA's sessions and contexts are cleaned up.
    clientA.send({ id: 9, method: 'Target.createBrowserContext' })
    await clientA.until(() => clientA.inbox.length === 12)
    const extraCtxA = (clientA.inbox[11]?.['result'] as { browserContextId: string }).browserContextId

    const beforeCloseA = chrome.received.length
    await clientA.close()
    await clientB.until(() => chrome.received.length >= beforeCloseA + 4)

    const cleanupA = chrome.received.slice(beforeCloseA)
    expect(cleanupA.map(message => message.method)).toEqual([
      'Target.detachFromTarget',
      'Target.detachFromTarget',
      'Target.disposeBrowserContext',
      'Target.disposeBrowserContext',
    ])
    expect(cleanupA.slice(0, 2).map(message => message.params?.['sessionId'])).toEqual([sessionA, 'S-A-POPUP'])
    expect(cleanupA.slice(2).map(message => message.params?.['browserContextId'])).toEqual([ctxA, extraCtxA])
    // Global auto-attach and target discovery stay untouched while clientB is still connected.
    expect(cleanupA.some(message => message.method === 'Target.setAutoAttach' || message.method === 'Target.setDiscoverTargets')).toBe(false)
    expect(relay.clientCount).toBe(1)

    // A late attach for clientA's disposed context is resumed and detached rather than leaked to clientB.
    const beforeLateAttach = chrome.received.length
    chrome.event({
      method: 'Target.attachedToTarget',
      params: { sessionId: 'S-A-LATE', targetInfo: { targetId: 'T-A-LATE', browserContextId: ctxA }, waitingForDebugger: true },
    })
    await clientB.until(() => chrome.received.length >= beforeLateAttach + 2)
    expect(chrome.received.slice(beforeLateAttach).map(message => message.method)).toEqual([
      'Runtime.runIfWaitingForDebugger',
      'Target.detachFromTarget',
    ])

    // ClientB continues operating cleanly on the same upstream Chrome connection.
    clientB.send({ id: 5, method: 'Runtime.evaluate', sessionId: sessionB, params: { expression: '2 + 2' } })
    await clientB.until(() => clientB.inbox.length === 6)
    expect(clientB.inbox[5]).toEqual({ id: 5, result: { echo: 'Runtime.evaluate', sessionId: sessionB } })

    // Closing the last client disables global auto-attach/discovery and disposes clientB's session and context.
    const beforeCloseB = chrome.received.length
    await clientB.close()
    await clientB.until(() => chrome.received.length >= beforeCloseB + 4)

    const cleanupB = chrome.received.slice(beforeCloseB)
    expect(cleanupB.map(message => message.method)).toEqual([
      'Target.setAutoAttach',
      'Target.setDiscoverTargets',
      'Target.detachFromTarget',
      'Target.disposeBrowserContext',
    ])
    expect(cleanupB[2]?.params?.['sessionId']).toBe(sessionB)
    expect(cleanupB[3]?.params?.['browserContextId']).toBe(ctxB)
    expect(relay.clientCount).toBe(0)
    expect(chrome.connections()).toBe(1)
    expect(relay.connections).toBe(1)
  })

  it('keeps global auto-attach and discovery enabled when one of two clients turns them off, and closes all clients if Chrome drops', async () => {
    const chrome = await fakeMultiContextChrome()
    cleanups.push(chrome.close)
    const relay = new CdpRelay(async () => chrome.url)
    const url = await relay.start()
    cleanups.push(() => relay.close())

    const clientA = await client(url)
    const clientB = await client(url)
    clientA.send({ id: 1, method: 'Target.setAutoAttach', params: { autoAttach: true, waitForDebuggerOnStart: false, flatten: true } })
    clientB.send({ id: 1, method: 'Target.setAutoAttach', params: { autoAttach: true, waitForDebuggerOnStart: false, flatten: true } })
    clientA.send({ id: 2, method: 'Target.setDiscoverTargets', params: { discover: true } })
    clientB.send({ id: 2, method: 'Target.setDiscoverTargets', params: { discover: true } })
    await clientA.until(() => clientA.inbox.length === 2)
    await clientB.until(() => clientB.inbox.length === 2)

    // ClientA turning off auto-attach/discovery is acknowledged locally without turning them off for clientB on Chrome.
    const beforeDisable = chrome.received.length
    clientA.send({ id: 3, method: 'Target.setAutoAttach', params: { autoAttach: false, waitForDebuggerOnStart: false, flatten: true } })
    clientA.send({ id: 4, method: 'Target.setDiscoverTargets', params: { discover: false } })
    await clientA.until(() => clientA.inbox.length === 4)
    expect(clientA.inbox.slice(2)).toEqual([{ id: 3, result: {} }, { id: 4, result: {} }])
    expect(chrome.received).toHaveLength(beforeDisable)

    // Dropping upstream Chrome closes every connected client cleanly.
    const closedA = new Promise<void>((resolve) => { clientA.socket.once('close', () => { resolve() }) })
    const closedB = new Promise<void>((resolve) => { clientB.socket.once('close', () => { resolve() }) })
    chrome.drop()
    await Promise.all([closedA, closedB])
    expect(relay.clientCount).toBe(0)
  })

  it('returns a CDP error to Target.createTarget when isolated browser context creation fails upstream', async () => {
    const chrome = await fakeMultiContextChrome({ failCreateContext: true })
    cleanups.push(chrome.close)
    const relay = new CdpRelay(async () => chrome.url)
    const url = await relay.start()
    cleanups.push(() => relay.close())

    const session = await client(url)
    session.send({ id: 1, method: 'Target.createTarget', params: { url: 'https://fail.example' } })
    await session.until(() => session.inbox.length === 1)
    expect(session.inbox[0]).toEqual({ id: 1, error: { code: -32000, message: 'context creation failed' } })
    expect(chrome.received.some(message => message.method === 'Target.createTarget')).toBe(false)
    await session.close()
  })

  it('handles two clients connecting before upstream opens, blocks cross-client target/session commands, and refcounts autoAttach on disconnect', async () => {
    const chrome = await fakeMultiContextChrome()
    cleanups.push(chrome.close)
    let resolveEndpoint: ((value: string) => void) | undefined
    const relay = new CdpRelay(() => new Promise<string>((resolve) => { resolveEndpoint = resolve }))
    const url = await relay.start()
    cleanups.push(() => relay.close())

    // Connect both clients while upstream Chrome handshake has not resolved yet, and queue messages immediately.
    const [clientA, clientB] = await Promise.all([client(url), client(url)])
    clientA.send({ id: 1, method: 'Target.setAutoAttach', params: { autoAttach: true, waitForDebuggerOnStart: false, flatten: true } })
    clientB.send({ id: 1, method: 'Target.createTarget', params: { url: 'https://b-race.example' } })
    resolveEndpoint?.(chrome.url)

    await clientA.until(() => clientA.inbox.length === 1)
    await clientB.until(() => clientB.inbox.length === 1)
    expect(chrome.connections()).toBe(1)

    const targetB = (clientB.inbox[0]?.['result'] as { targetId: string }).targetId
    clientB.send({ id: 2, method: 'Target.attachToTarget', params: { targetId: targetB, flatten: true } })
    await clientB.until(() => clientB.inbox.length === 2)
    const sessionB = (clientB.inbox[1]?.['result'] as { sessionId: string }).sessionId

    // Verify activateTarget, getTargetInfo, and sendMessageToTarget are blocked across clients.
    const beforeBlocked = chrome.received.length
    clientA.send({ id: 2, method: 'Target.activateTarget', params: { targetId: targetB } })
    clientA.send({ id: 3, method: 'Target.getTargetInfo', params: { targetId: targetB } })
    clientA.send({ id: 4, method: 'Target.sendMessageToTarget', params: { sessionId: sessionB, message: '{}' } })
    await clientA.until(() => clientA.inbox.length === 4)
    expect(clientA.inbox.slice(1).every(m => (m['error'] as { code: number } | undefined)?.code === -32001)).toBe(true)
    expect(chrome.received).toHaveLength(beforeBlocked)

    // ClientA was the only client with autoAttach=true: disconnecting clientA disables autoAttach even while clientB stays connected.
    const beforeCloseA = chrome.received.length
    await clientA.close()
    await clientB.until(() => chrome.received.slice(beforeCloseA).some(m => m.method === 'Target.setAutoAttach' && m.params?.['autoAttach'] === false))
    expect(relay.clientCount).toBe(1)
    await clientB.close()
  })

  it('does not leak an upstream Chrome connection if closed while upstream open is in flight', async () => {
    const chrome = await fakeMultiContextChrome()
    cleanups.push(chrome.close)
    let resolveEndpoint: ((value: string) => void) | undefined
    const relay = new CdpRelay(() => new Promise<string>((resolve) => { resolveEndpoint = resolve }))
    const url = await relay.start()

    const c = await client(url)
    const closed = new Promise<void>((resolve) => { c.socket.once('close', () => { resolve() }) })
    const closeRelay = relay.close()
    resolveEndpoint?.(chrome.url)
    await Promise.all([closeRelay, closed])
    expect(chrome.connections()).toBe(0)
    expect(relay.connections).toBe(0)
  })

  it('stress-tests 3 concurrent live WebSocket clients over one upstream Chrome with full isolation, arbitrary disconnect order, and reconnect', async () => {
    const chrome = await fakeMultiContextChrome()
    cleanups.push(chrome.close)
    const relay = new CdpRelay(async () => chrome.url)
    const url = await relay.start()
    cleanups.push(() => relay.close())

    // Connect 3 clients simultaneously; upstream Chrome must see exactly 1 connection.
    const [clientA, clientB, clientC] = await Promise.all([client(url), client(url), client(url)])
    expect(relay.clientCount).toBe(3)

    // Interleaved commands with colliding local ids (1, 2, 3) across all 3 clients.
    clientA.send({ id: 1, method: 'Target.createTarget', params: { url: 'https://a.example' } })
    clientB.send({ id: 1, method: 'Target.createTarget', params: { url: 'https://b.example' } })
    clientC.send({ id: 1, method: 'Target.createTarget', params: { url: 'https://c.example' } })
    await Promise.all([
      clientA.until(() => clientA.inbox.length === 1),
      clientB.until(() => clientB.inbox.length === 1),
      clientC.until(() => clientC.inbox.length === 1),
    ])
    expect(chrome.connections()).toBe(1)

    const targetA = (clientA.inbox[0]?.['result'] as { targetId: string }).targetId
    const targetB = (clientB.inbox[0]?.['result'] as { targetId: string }).targetId
    const targetC = (clientC.inbox[0]?.['result'] as { targetId: string }).targetId
    expect(new Set([targetA, targetB, targetC]).size).toBe(3)

    const createCalls = chrome.received.filter(m => m.method === 'Target.createTarget')
    const ctxA = createCalls.find(m => m.params?.['url'] === 'https://a.example')?.params?.['browserContextId'] as string
    const ctxB = createCalls.find(m => m.params?.['url'] === 'https://b.example')?.params?.['browserContextId'] as string
    const ctxC = createCalls.find(m => m.params?.['url'] === 'https://c.example')?.params?.['browserContextId'] as string
    expect(new Set([ctxA, ctxB, ctxC]).size).toBe(3)

    // Attach all 3 clients to their own targets and verify scoped Target.getTargets / Target.getBrowserContexts.
    clientA.send({ id: 2, method: 'Target.attachToTarget', params: { targetId: targetA, flatten: true } })
    clientB.send({ id: 2, method: 'Target.attachToTarget', params: { targetId: targetB, flatten: true } })
    clientC.send({ id: 2, method: 'Target.attachToTarget', params: { targetId: targetC, flatten: true } })
    clientA.send({ id: 3, method: 'Target.getTargets' })
    clientB.send({ id: 3, method: 'Target.getTargets' })
    clientC.send({ id: 3, method: 'Target.getTargets' })
    clientA.send({ id: 4, method: 'Target.getBrowserContexts' })
    clientB.send({ id: 4, method: 'Target.getBrowserContexts' })
    clientC.send({ id: 4, method: 'Target.getBrowserContexts' })
    await Promise.all([
      clientA.until(() => clientA.inbox.length === 4),
      clientB.until(() => clientB.inbox.length === 4),
      clientC.until(() => clientC.inbox.length === 4),
    ])

    const sessionA = (clientA.inbox[1]?.['result'] as { sessionId: string }).sessionId
    const sessionB = (clientB.inbox[1]?.['result'] as { sessionId: string }).sessionId
    const sessionC = (clientC.inbox[1]?.['result'] as { sessionId: string }).sessionId
    expect((clientA.inbox[2]?.['result'] as { targetInfos: Array<{ targetId: string }> }).targetInfos.map(t => t.targetId)).toEqual([targetA])
    expect((clientB.inbox[2]?.['result'] as { targetInfos: Array<{ targetId: string }> }).targetInfos.map(t => t.targetId)).toEqual([targetB])
    expect((clientC.inbox[2]?.['result'] as { targetInfos: Array<{ targetId: string }> }).targetInfos.map(t => t.targetId)).toEqual([targetC])
    expect(clientA.inbox[3]).toEqual({ id: 4, result: { browserContextIds: [ctxA] } })
    expect(clientB.inbox[3]).toEqual({ id: 4, result: { browserContextIds: [ctxB] } })
    expect(clientC.inbox[3]).toEqual({ id: 4, result: { browserContextIds: [ctxC] } })

    // Cross-client isolation across ALL sensitive Target.* operations (none may reach Chrome).
    const beforeBlocked = chrome.received.length
    clientA.send({ id: 10, method: 'Target.activateTarget', params: { targetId: targetB } })
    clientA.send({ id: 11, method: 'Target.attachToTarget', params: { targetId: targetC, flatten: true } })
    clientA.send({ id: 12, method: 'Target.sendMessageToTarget', params: { sessionId: sessionB, message: '{}' } })
    clientA.send({ id: 13, method: 'Target.sendMessageToTarget', params: { targetId: targetC, message: '{}' } })
    clientA.send({ id: 14, method: 'Target.closeTarget', params: { targetId: targetB } })
    clientA.send({ id: 15, method: 'Target.detachFromTarget', params: { sessionId: sessionC } })
    clientA.send({ id: 16, method: 'Target.detachFromTarget', params: { targetId: targetB } })
    clientA.send({ id: 17, method: 'Target.disposeBrowserContext', params: { browserContextId: ctxC } })
    clientA.send({ id: 18, method: 'Target.createTarget', params: { url: 'https://hijack.example', browserContextId: ctxB } })
    await clientA.until(() => clientA.inbox.length === 13)
    expect(clientA.inbox.slice(4).every(m => (m['error'] as { code: number } | undefined)?.code === -32001)).toBe(true)
    expect(chrome.received).toHaveLength(beforeBlocked)

    // Disconnect middle client (clientB) first: only clientB's session/context are cleaned up.
    const beforeDropB = chrome.received.length
    await clientB.close()
    await clientA.until(() => chrome.received.length >= beforeDropB + 2)
    expect(chrome.received.slice(beforeDropB).map(m => [m.method, m.params?.['sessionId'] ?? m.params?.['browserContextId']])).toEqual([
      ['Target.detachFromTarget', sessionB],
      ['Target.disposeBrowserContext', ctxB],
    ])
    expect(relay.clientCount).toBe(2)

    // Remaining clients A & C keep running interleaved commands cleanly.
    clientA.send({ id: 20, method: 'Runtime.evaluate', sessionId: sessionA, params: { expression: '1+1' } })
    clientC.send({ id: 20, method: 'Runtime.evaluate', sessionId: sessionC, params: { expression: '2+2' } })
    await Promise.all([
      clientA.until(() => clientA.inbox.length === 14),
      clientC.until(() => clientC.inbox.length === 5),
    ])
    expect(clientA.inbox[13]).toEqual({ id: 20, result: { echo: 'Runtime.evaluate', sessionId: sessionA } })
    expect(clientC.inbox[4]).toEqual({ id: 20, result: { echo: 'Runtime.evaluate', sessionId: sessionC } })

    // Disconnect clientA next, leaving only clientC.
    const beforeDropA = chrome.received.length
    await clientA.close()
    await clientC.until(() => chrome.received.length >= beforeDropA + 2)
    expect(chrome.received.slice(beforeDropA).map(m => [m.method, m.params?.['sessionId'] ?? m.params?.['browserContextId']])).toEqual([
      ['Target.detachFromTarget', sessionA],
      ['Target.disposeBrowserContext', ctxA],
    ])
    expect(relay.clientCount).toBe(1)

    // Drop upstream Chrome while clientC is active -> clientC closes, then a fresh client reconnects seamlessly.
    const closedC = new Promise<void>((resolve) => { clientC.socket.once('close', () => { resolve() }) })
    chrome.drop()
    await closedC
    expect(relay.clientCount).toBe(0)

    const clientD = await client(url)
    clientD.send({ id: 1, method: 'Target.createTarget', params: { url: 'https://reconnected.example' } })
    await clientD.until(() => clientD.inbox.length === 1)
    expect(chrome.connections()).toBe(2)
    expect(relay.connections).toBe(2)
    await clientD.close()
  })
})

describe('Chrome relay in the person\'s own profile', () => {
  it('opens new tabs without a private context, so they get the profile\'s sign-ins, and keeps each tab with its client', async () => {
    const chrome = await fakeMultiContextChrome({})
    cleanups.push(chrome.close)
    const relay = new CdpRelay(async () => chrome.url, undefined, { isolateContexts: false })
    const url = await relay.start()
    cleanups.push(() => relay.close())

    const first = await client(url)
    const second = await client(url)
    first.send({ id: 1, method: 'Target.createTarget', params: { url: 'https://mail.example' } })
    await first.until(() => first.inbox.some(message => message['id'] === 1))
    const created = chrome.received.find(message => message.method === 'Target.createTarget')
    expect(created?.params?.['browserContextId']).toBeUndefined()
    expect(chrome.received.some(message => message.method === 'Target.createBrowserContext')).toBe(false)
    const targetId = (first.inbox.find(message => message['id'] === 1)?.['result'] as { targetId?: string } | undefined)?.targetId
    expect(typeof targetId).toBe('string')
    // The other client cannot take over the first client's tab.
    second.send({ id: 7, method: 'Target.attachToTarget', params: { targetId, flatten: true } })
    await second.until(() => second.inbox.some(message => message['id'] === 7))
    expect(second.inbox.find(message => message['id'] === 7)?.['error']).toBeDefined()
    await first.close()
    await second.close()
  })

  /** A Chrome that answers `Target.createTarget` only when the test says so, and two clients on one relay to it. */
  async function twoClients(openTabs: readonly string[] = []) {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    await new Promise<void>((resolve) => { server.once('listening', resolve) })
    cleanups.push(() => new Promise<void>((resolve) => { server.close(() => { resolve() }) }))
    const received: Array<{ id: number; method: string; params?: Record<string, unknown> }> = []
    let chrome: WebSocket | undefined
    server.on('connection', (connection) => {
      chrome = connection
      connection.on('message', (data: RawData) => {
        const message = JSON.parse(textOf(data)) as { id: number; method: string; params?: Record<string, unknown> }
        received.push(message)
        if (message.method === 'Target.createTarget') return
        const targetId = message.params?.['targetId']
        if (message.method === 'Target.attachToTarget' && typeof targetId === 'string') {
          const sessionId = `OFFERED-${targetId}`
          connection.send(JSON.stringify({ method: 'Target.attachedToTarget', params: {
            sessionId, waitingForDebugger: false, targetInfo: { targetId, type: 'tab', url: 'https://person.example', browserContextId: 'DEFAULT' },
          } }))
          connection.send(JSON.stringify({ id: message.id, result: { sessionId } }))
          return
        }
        const result = message.method === 'Target.createBrowserContext' ? { browserContextId: 'PRIVATE' }
          : message.method === 'Target.getTargets' ? { targetInfos: openTabs.map(id => ({ targetId: id, type: 'tab', browserContextId: 'DEFAULT' })) } : {}
        connection.send(JSON.stringify({ id: message.id, result }))
      })
    })
    const port = (server.address() as { port: number }).port
    const relay = new CdpRelay(async () => `ws://127.0.0.1:${String(port)}/devtools/browser/fake`, undefined, { isolateContexts: false })
    const url = await relay.start()
    cleanups.push(() => relay.close())
    const first = await client(url)
    const second = await client(url)
    const creations = () => received.filter(message => message.method === 'Target.createTarget')
    const attachedTo = (inbox: Array<Record<string, unknown>>) => inbox.filter(message => message['method'] === 'Target.attachedToTarget')
      .map(message => (message['params'] as { sessionId: string }).sessionId)
    return {
      first, second, received, creations, attachedTo,
      detached: () => received.filter(message => message.method === 'Target.detachFromTarget')
        .map(message => message.params?.['sessionId']),
      create: async (from: typeof first, id: number, params: Record<string, unknown> = {}) => {
        const before = creations().length
        from.send({ id, method: 'Target.createTarget', params: { url: 'about:blank', ...params } })
        await from.until(() => creations().length === before + 1)
      },
      attach: (sessionId: string, targetId: string, info: Record<string, unknown> = {}) => {
        chrome?.send(JSON.stringify({ method: 'Target.attachedToTarget', params: {
          sessionId, waitingForDebugger: true,
          targetInfo: { targetId, type: 'tab', url: 'about:blank', browserContextId: 'DEFAULT', ...info },
        } }))
      },
      answer: (index: number, targetId: string) => {
        chrome?.send(JSON.stringify({ id: creations()[index]?.id, result: { targetId } }))
      },
    }
  }

  it.each(['first', 'second'] as const)('hands a new tab to the %s of two clients when that one asked for it', async (asking) => {
    const { create, attach, answer, attachedTo, detached, ...clients } = await twoClients()
    const asker = clients[asking]
    const other = clients[asking === 'first' ? 'second' : 'first']
    await create(asker, 1)
    attach('S1', 'TAB-1')
    answer(0, 'PAGE-1')
    await asker.until(() => asker.inbox.length === 2)
    expect(attachedTo(asker.inbox)).toEqual(['S1'])
    expect(asker.inbox[1]).toEqual({ id: 1, result: { targetId: 'PAGE-1' } })
    // A popup of that page belongs to the same client.
    attach('S2', 'TAB-2', { openerId: 'PAGE-1', url: 'https://popup.example' })
    await asker.until(() => attachedTo(asker.inbox).length === 2)
    expect(other.inbox).toEqual([])
    expect(detached()).toEqual([])
  })

  it('gives two clients that open tabs together each their own, and leaves the person\'s own tab alone', async () => {
    const { first, second, create, attach, answer, attachedTo, detached } = await twoClients()
    await create(first, 1)
    await create(second, 1)
    // The person opens a page at the same moment.
    attach('S-OWN', 'TAB-OWN', { url: 'https://person.example' })
    attach('S1', 'TAB-1')
    // Chrome may also answer before it reports the tab.
    answer(0, 'PAGE-1')
    answer(1, 'PAGE-2')
    attach('S2', 'TAB-2')
    await second.until(() => second.inbox.length === 2)
    await first.until(() => first.inbox.length === 2)
    expect(attachedTo(first.inbox)).toEqual(['S1'])
    expect(attachedTo(second.inbox)).toEqual(['S2'])
    expect(detached()).toEqual(['S-OWN'])
    // Every request has its tab now, so the next blank tab is the person's.
    attach('S3', 'TAB-3')
    await first.until(() => detached().includes('S3'))
    expect(attachedTo(first.inbox)).toEqual(['S1'])
    expect(attachedTo(second.inbox)).toEqual(['S2'])
  })

  it('lets every client use the tabs the person opened, before and after it came', async () => {
    const { first, second, received, create, attach, answer, attachedTo, detached } = await twoClients(['TAB-OLD', 'TAB-1'])
    const watch = { method: 'Target.setAutoAttach', params: { autoAttach: true, waitForDebuggerOnStart: true, flatten: true } }
    first.send({ id: 1, ...watch })
    await first.until(() => first.inbox.length === 1)
    // Chrome attaches the tab that was open to the connection once, which serves the first client.
    attach('S-OLD', 'TAB-OLD', { url: 'https://person.example' })
    await create(first, 2)
    attach('S1', 'TAB-1')
    answer(0, 'PAGE-1')
    await first.until(() => first.inbox.some(message => message['id'] === 2) && attachedTo(first.inbox).length === 2)
    second.send({ id: 1, ...watch })
    await second.until(() => second.inbox.some(message => message['id'] === 1))
    // The second client gets the person's tab, and not the one the first client opened.
    expect(attachedTo(second.inbox)).toEqual(['OFFERED-TAB-OLD'])
    attach('S-NEW', 'TAB-NEW', { url: 'https://person.example/new' })
    await second.until(() => attachedTo(second.inbox).length === 2)
    expect(attachedTo(first.inbox)).toEqual(['S-OLD', 'S1', 'S-NEW'])
    expect(attachedTo(second.inbox)).toEqual(['OFFERED-TAB-OLD', 'OFFERED-TAB-NEW'])
    expect(detached()).toEqual([])
    // Each works in its own session of the tab.
    second.send({ id: 3, method: 'Page.enable', sessionId: 'OFFERED-TAB-NEW' })
    await second.until(() => second.inbox.some(message => message['id'] === 3))
    second.send({ id: 4, method: 'Page.enable', sessionId: 'S-NEW' })
    await second.until(() => second.inbox.some(message => message['id'] === 4))
    expect(second.inbox.find(message => message['id'] === 4)?.['error']).toBeDefined()
    expect(received.filter(message => message.method === 'Page.enable')).toHaveLength(1)
  })

  it('says that the person has not answered yet, and takes another browser once they decline', async () => {
    const waiting = new WebSocketServer({ noServer: true })
    const asked: Array<{ end: (text: string) => void }> = []
    const http = createServer()
    http.on('upgrade', (_request, socket) => { asked.push(socket) })
    await new Promise<void>((resolve) => { http.listen(0, '127.0.0.1', resolve) })
    const own = `ws://127.0.0.1:${String((http.address() as { port: number }).port)}/devtools/browser/own`
    const other = await fakeChrome()
    cleanups.push(other.close, () => { waiting.close(); http.close() })
    const refusal: ChromeRefusal = { by: undefined }
    const closed: string[] = []
    const relay = new CdpRelay(async () => refusal.by === own ? other.url : own, undefined, {
      isolateContexts: false, afterRefusal: 'ask-again', onClose: () => { closed.push('closed') },
    }, refusal)
    await relay.start()
    cleanups.push(() => relay.close())
    await expect(relay.ready(80)).rejects.toThrow('they have not answered yet')
    expect(asked).toHaveLength(1)
    const next = relay.ready(5_000)
    asked[0]?.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
    await next
    // The question was put once, and the other browser serves from now on.
    expect(asked).toHaveLength(1)
    expect(relay.connected).toBe(true)
    expect(refusal.by).toBe(own)
    await relay.ready()
    expect(other.connections()).toBe(1)
    relay.disconnect()
    await expect.poll(() => relay.connected).toBe(false)
    await relay.close()
    expect(closed).toEqual(['closed'])
  })

  it('does not take a service worker for a requested tab', async () => {
    const { first, second, create, attach, attachedTo, detached } = await twoClients()
    await create(second, 1)
    attach('S-WORKER', 'WORKER', { type: 'service_worker', url: '' })
    attach('S1', 'TAB-1', { url: '' })
    await second.until(() => attachedTo(second.inbox).length === 1)
    expect(attachedTo(second.inbox)).toEqual(['S1'])
    expect(first.inbox).toEqual([])
    await second.until(() => detached().includes('S-WORKER'))
  })

  it('does not keep the person\'s blank tab for a request in a private context', async () => {
    const { first, second, create, attach, attachedTo, detached } = await twoClients()
    first.send({ id: 1, method: 'Target.createBrowserContext', params: {} })
    await first.until(() => first.inbox.length === 1)
    await create(first, 2, { browserContextId: 'PRIVATE' })
    attach('S1', 'TAB-1', { browserContextId: 'PRIVATE' })
    attach('S-OWN', 'TAB-OWN')
    await first.until(() => detached().includes('S-OWN'))
    await first.until(() => attachedTo(first.inbox).length === 1)
    expect(attachedTo(first.inbox)).toEqual(['S1'])
    expect(second.inbox).toEqual([])
  })
})
