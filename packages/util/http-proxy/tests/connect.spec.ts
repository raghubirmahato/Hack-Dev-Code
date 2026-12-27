import { createServer } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import * as undici from 'undici'
import type { buildConnector } from 'undici'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { persistentConnector, rememberingLookup, steadyConnections } from '../src/connect.ts'

const failed = (code: string): Error => Object.assign(new Error(code), { code })
const target: buildConnector.Options = { hostname: 'model.example', protocol: 'https:', port: '443' }

/** Plays one outcome per attempt: a name to connect with, or an error, after some milliseconds. */
function line(...plays: readonly [afterMs: number, outcome: string | Error][]) {
  const used: string[] = [], destroyed: string[] = []
  const attempt = (kind: string): buildConnector.connector => (_options, done) => {
    const [afterMs, outcome] = plays[used.length] ?? [0, failed('ETIMEDOUT')]
    used.push(kind)
    setTimeout(() => {
      if (typeof outcome === 'string') done(null, { name: outcome, destroy: () => { destroyed.push(outcome) } } as unknown as Socket)
      else done(outcome, null)
    }, afterMs)
  }
  const connect = persistentConnector({ any: attempt('any'), ipv4: attempt('ipv4') }, [
    { afterMs: 0, ipv4: false }, { afterMs: 40, ipv4: true }, { afterMs: 90, ipv4: false },
  ])
  const run = () => new Promise<string>((resolve, reject) => {
    connect(target, (error, socket) => { if (error === null) resolve((socket as unknown as { name: string }).name); else reject(error) })
  })
  return { run, used, destroyed }
}

describe('persistent connections', () => {
  it('connects at once over a line that works, with one attempt', async () => {
    const { run, used } = line([5, 'first'])
    expect(await run()).toBe('first')
    await new Promise(resolve => setTimeout(resolve, 120))
    expect(used).toEqual(['any'])
  })

  it('goes on over IPv4 while the first attempt hangs, and closes the slower one when it comes', async () => {
    const { run, used, destroyed } = line([110, 'slow'], [5, 'second'])
    expect(await run()).toBe('second')
    expect(used).toEqual(['any', 'ipv4'])
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(destroyed).toEqual(['slow'])
  })

  it('tries once more after passing failures, also when the server has no IPv4 address', async () => {
    const { run, used } = line([5, failed('ETIMEDOUT')], [5, failed('ENOTFOUND')], [5, 'third'])
    expect(await run()).toBe('third')
    expect(used).toEqual(['any', 'ipv4', 'any'])
  })

  it('tells at once that a server refuses, and the real reason when nothing works', async () => {
    const refused = line([5, failed('ECONNREFUSED')])
    await expect(refused.run()).rejects.toThrow('ECONNREFUSED')
    expect(refused.used).toEqual(['any'])
    const dead = line([5, failed('EAI_AGAIN')], [5, failed('ENOTFOUND')], [5, failed('UND_ERR_CONNECT_TIMEOUT')])
    await expect(dead.run()).rejects.toThrow('UND_ERR_CONNECT_TIMEOUT')
  })
})

const SOON = [{ afterMs: 0, ipv4: false }, { afterMs: 10, ipv4: true }]

describe('attempts that lose', () => {
  it('ends the ones that still hang as soon as one connects', async () => {
    let ended = 0
    const hangs = () => ({ destroy: () => { ended++ } })
    const works: buildConnector.connector = (_options, done) => { done(null, { destroy: () => undefined } as unknown as Socket) }
    await new Promise<void>((resolve) => {
      persistentConnector({ any: hangs, ipv4: works }, SOON)(target, () => { resolve() })
    })
    expect(ended).toBe(1)
  })

  it('reports a connector that throws once, and tries nothing more', async () => {
    let calls = 0
    const answers: (Error | null)[] = []
    const throws: buildConnector.connector = () => { calls++; throw new Error('no such cipher') }
    persistentConnector({ any: throws, ipv4: throws }, SOON)(target, (...answer) => { answers.push(answer[0]) })
    await new Promise(resolve => setTimeout(resolve, 40))
    expect([calls, answers.map(String)]).toEqual([1, ['Error: no such cipher']])
  })
})

describe('remembering lookup', () => {
  it('uses the last address when the name server is silent or fails, and a new one when it answers', async () => {
    let play: 'answer' | 'silent' | 'fail' | 'gone' = 'answer', address = '192.0.2.1'
    const lookup = rememberingLookup((_name, _options, done) => {
      if (play === 'answer') done(null, address, 4)
      else if (play !== 'silent') done(failed(play === 'fail' ? 'EAI_AGAIN' : 'ENOTFOUND'), '', 0)
    }, 20)
    const ask = () => new Promise((resolve, reject) => {
      lookup('model.example', {}, (error, found) => { if (error === null) resolve(found); else reject(error) })
    })
    play = 'fail'
    await expect(ask()).rejects.toThrow('EAI_AGAIN')
    play = 'answer'
    expect(await ask()).toBe('192.0.2.1')
    play = 'silent'
    expect(await ask()).toBe('192.0.2.1')
    play = 'fail'
    expect(await ask()).toBe('192.0.2.1')
    play = 'answer'
    address = '192.0.2.2'
    expect(await ask()).toBe('192.0.2.2')
    // A name that is gone, or that was asked for long ago, may be another machine's address by now.
    play = 'gone'
    await expect(ask()).rejects.toThrow('ENOTFOUND')
    play = 'fail'
    await expect(ask()).rejects.toThrow('EAI_AGAIN')
    play = 'answer'
    await ask()
    vi.useFakeTimers({ now: Date.now() + 6 * 60_000, toFake: ['Date'] })
    onTestFinished(() => { vi.useRealTimers() })
    play = 'fail'
    await expect(ask()).rejects.toThrow('EAI_AGAIN')
  })
})

describe('kept connections', () => {
  it('uses one connection for steps that are more than four seconds apart', async () => {
    let connections = 0
    const server = createServer((_request, response) => { response.end('ok') })
    server.keepAliveTimeout = 60_000
    server.on('connection', () => { connections++ })
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    const agent = new undici.Agent({ allowH2: false, ...steadyConnections(undici, false) })
    onTestFinished(async () => { await agent.close(); server.close() })
    const url = `http://localhost:${String((server.address() as AddressInfo).port)}`
    const ask = async () => (await undici.fetch(url, { dispatcher: agent })).text()
    expect(await ask()).toBe('ok')
    await new Promise(resolve => setTimeout(resolve, 5_500))
    expect(await ask()).toBe('ok')
    expect(connections).toBe(1)
  }, 15_000)
})
