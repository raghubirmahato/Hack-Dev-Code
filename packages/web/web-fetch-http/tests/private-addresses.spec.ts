import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { HttpFetchProvider } from '@hackdevcode/dsh-web-fetch-http'
import * as fetchPlugin from '@hackdevcode/dsh-web-fetch-http'
import { isNonPublicAddress } from '../src/policy.ts'

const limits = {
  maxResponseBytes: 1_000_000,
  maxBodyChars: 100_000,
  timeoutMs: 10_000,
  maxRedirects: 5,
  userAgent: 'test-agent/1.0',
}

let server: Server
let port: number
let requests: number

beforeEach(async () => {
  requests = 0
  server = createServer((_req, res) => {
    requests++
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end('internal')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as AddressInfo).port
})

/** Await a fetch that must fail and return its code and message. */
async function failure(promise: Promise<unknown>): Promise<{ code: unknown; message: string }> {
  const error: unknown = await promise.then(() => undefined, (reason: unknown) => reason)
  if (!(error instanceof Error)) throw new Error('expected the fetch to fail')
  return { code: (error as Error & { code?: unknown }).code, message: error.message }
}

afterEach(async () => {
  await new Promise<void>(resolve => server.close(() => { resolve() }))
})

describe('isNonPublicAddress', () => {
  it.each([
    '127.0.0.1', '127.255.0.9', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254',
    '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '198.18.0.1', '192.0.0.8',
    '::', '::1', '[::1]', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'fe80::1%eth0', 'ff02::1',
    '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:169.254.169.254', '::10.0.0.1', '64:ff9b::a9fe:a9fe', '2002:0a00:0001::1',
  ])('refuses %s', (address) => {
    expect(isNonPublicAddress(address)).toBe(true)
  })

  it.each([
    '8.8.8.8', '93.184.216.34', '172.32.0.1', '172.15.255.255', '100.128.0.1', '11.0.0.1', '169.255.0.1',
    '2606:4700::1111', '::ffff:8.8.8.8', '64:ff9b::808:808', '2002:0808:0808::1', '2001:db8::1',
  ])('allows %s', (address) => {
    expect(isNonPublicAddress(address)).toBe(false)
  })

  it.each(['example.com', '1.2.3', '1.2.3.256', '1::2::3', 'g::1', '1:2:3:4:5:6:7:8:9', '::1.2.3.999', ''])(
    'treats %s as not an address',
    (text) => {
      expect(isNonPublicAddress(text)).toBe(false)
    },
  )
})

describe('blockPrivateAddresses', () => {
  it('is off by default, so local servers stay reachable', async () => {
    expect(fetchPlugin.Config({})).toMatchObject({ blockPrivateAddresses: false })
    const result = await new HttpFetchProvider(limits).fetch({ url: `http://127.0.0.1:${port}/` })
    expect(result.statusCode).toBe(200)
    expect(requests).toBe(1)
  })

  it('refuses a loopback address literal before sending anything', async () => {
    const provider = new HttpFetchProvider({ ...limits, blockPrivateAddresses: true })
    const literal = await failure(provider.fetch({ url: `http://127.0.0.1:${port}/` }))
    expect(literal.code).toBe('WEB_BLOCKED_URL')
    expect(literal.message).toContain('fetching non-public addresses is turned off here')
    await expect(provider.fetch({ url: `http://[::1]:${port}/` })).rejects.toMatchObject({ code: 'WEB_BLOCKED_URL' })
    await expect(provider.fetch({ url: 'http://169.254.169.254/latest/meta-data/' })).rejects.toMatchObject({ code: 'WEB_BLOCKED_URL' })
    expect(requests).toBe(0)
  })

  it('refuses a host name that resolves to a loopback address and names the address', async () => {
    const provider = new HttpFetchProvider({ ...limits, blockPrivateAddresses: true })
    const named = await failure(provider.fetch({ url: `http://localhost:${port}/` }))
    expect(named.code).toBe('WEB_BLOCKED_URL')
    expect(named.message).toMatch(/\(localhost resolves to (127\.0\.0\.1|::1)\)/)
    expect(requests).toBe(0)
  })

  it('reports a name that does not resolve as a DNS failure', async () => {
    const provider = new HttpFetchProvider({ ...limits, blockPrivateAddresses: true })
    const unresolved = await failure(provider.fetch({ url: 'http://no-such-host.invalid/' }))
    expect(String(unresolved.code)).toMatch(/^WEB_FETCH_/)
  })
})
