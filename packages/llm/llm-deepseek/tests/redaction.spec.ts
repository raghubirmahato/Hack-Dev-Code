import { afterEach, describe, expect, it, vi } from 'vitest'
import { errorChain } from '@hackdevcode/dsh-llm'
import { adapter, chunks, options, server } from './helpers.ts'
import { DeepSeekFilesClient, DeepSeekFilesError } from '../src/files-api.ts'
import { requestModelListing } from '../src/listing.ts'

afterEach(() => { vi.unstubAllGlobals() })

const fakeSecret = () => ['sk', 'fixturevalue0123456789abcdef'].join('-')

describe('DeepSeek diagnostics redaction', () => {
  it('redacts an API key echoed by an HTTP provider error', async () => {
    const secret = fakeSecret()
    const http = await server((response) => {
      response.statusCode = 401
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({
        error: { type: 'authentication_error', message: `Invalid API key provided: ${secret}` },
      }))
    })
    try {
      const llm = adapter({ baseURL: http.url }, {
        resolveAuth: () => Promise.resolve({ headers: { 'x-api-key': secret } }),
      })
      const failure = await chunks(llm.stream(options())).catch((error: unknown) => error)
      expect(failure).toMatchObject({ code: 'AUTH' })
      if (!(failure instanceof Error)) throw new Error('expected an authentication error')
      expect(failure.message).not.toContain(secret)
      expect(failure.message).toContain('[redacted]')
      expect(errorChain(failure)).not.toContain(secret)
      expect(String(failure.cause)).not.toContain(secret)
    } finally {
      await http.close()
    }
  })

  it('redacts a credential echoed by a non-JSON gateway body from the error cause', async () => {
    const secret = fakeSecret()
    const http = await server((response) => {
      response.statusCode = 502
      response.setHeader('content-type', 'text/plain')
      response.end(`bad gateway while using ${secret}`)
    })
    try {
      const llm = adapter({ baseURL: http.url }, {
        resolveAuth: () => Promise.resolve({ headers: { 'x-api-key': secret } }),
      })
      const failure = await chunks(llm.stream(options())).catch((error: unknown) => error)
      expect(failure).toMatchObject({ code: 'SERVER' })
      if (!(failure instanceof Error)) throw new Error('expected a server error')
      expect(String(failure.cause)).not.toContain(secret)
      expect(errorChain(failure)).not.toContain(secret)
    } finally {
      await http.close()
    }
  })

  it('redacts model listing URLs, causes, and status errors', async () => {
    const secret = fakeSecret()
    const url = `https://gateway.example/v1?api_key=${secret}`
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => {
      throw new Error(`connect failed for https://user:password12345@gateway.example/v1?api_key=${secret} with ${secret}`)
    }))
    const transport = await requestModelListing(url, { 'x-api-key': secret }, new AbortController().signal)
      .catch((error: unknown) => error)
    expect(transport).toMatchObject({ code: 'TRANSPORT' })
    if (!(transport instanceof Error)) throw new Error('expected a transport failure')
    expect(transport.message).not.toContain(secret)
    expect(String(transport.cause)).not.toContain(secret)
    expect(String(transport.cause)).not.toContain('password12345')
    expect(errorChain(transport)).not.toContain(secret)

    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => new Response('{}', { status: 500 })))
    const status = await requestModelListing(url, { 'x-api-key': secret }, new AbortController().signal)
      .catch((error: unknown) => error)
    expect(status).toMatchObject({ code: 'HTTP_500' })
    if (!(status instanceof Error)) throw new Error('expected an HTTP failure')
    expect(status.message).not.toContain(secret)
  })

  it('redacts a credential echoed by a Files API failure message and detail', async () => {
    const secret = fakeSecret()
    const client = new DeepSeekFilesClient({
      baseURL: 'https://api.deepseek.com',
      headers: { 'x-api-key': secret },
      fetch: async () => Response.json({
        error: { type: 'invalid_request_error', message: `files rejected ${secret}` },
      }, { status: 400 }),
    })
    const failure = await client.upload({
      data: Uint8Array.of(1), mediaType: 'image/png', filename: 'a.png', expiresAfterSeconds: 3_600,
    }).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(DeepSeekFilesError)
    if (!(failure instanceof DeepSeekFilesError)) throw new Error('expected a Files API error')
    expect(failure.message).not.toContain(secret)
    expect(failure.detail).not.toContain(secret)
    expect(errorChain(failure)).not.toContain(secret)
  })
})
