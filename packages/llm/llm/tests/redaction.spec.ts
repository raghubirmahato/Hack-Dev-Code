import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import LlmRuntime, {
  createUserMessage,
  errorChain,
  LlmAdapter,
  LlmError,
  redactErrorCause,
  redactSecrets,
  replaceUnknownKeys,
  secretHeaderValues,
  type GenerateOptions,
  type StreamChunk,
} from '../src/index.ts'
import { normalizeLlmFailure } from '../src/adapter-failure.ts'

const contexts: Context[] = []
afterEach(async () => { for (const ctx of contexts.splice(0)) await ctx.fiber.dispose() })

const key = () => ['sk', 'fixturevalue0123456789abcdef'].join('-')

describe('keys of unknown services', () => {
  const mask = (text: string, context?: string): string => replaceUnknownKeys(text, () => '[key]', context)
  const unknown = ['xk', 'Zq7Lm2Rt9Wb4'.repeat(3)].join('-')

  it('leaves the escape before a key in JSON text whole', () => {
    for (const before of ['one\\n', 'caf\\u00e9', 'tab\\t', 'C:\\\\']) expect(mask(`"${before}${unknown}"`)).toBe(`"${before}[key]"`)
    // A backslash that starts no escape hides no key.
    expect(mask(`C:\\${unknown}`)).toBe('C:\\[key]')
  })

  it('leaves names that end in a checksum alone unless the context speaks of a key', () => {
    const digest = 'a1b2c3d4'.repeat(4)
    const link = `https://notes.example/Key-plans/roadmap-${digest}`
    const names = [link, `page-${digest}.html`, `cache_${digest}`, `the img_${digest}.png file`]
    for (const text of names) {
      expect(mask(text), text).toBe(text)
    }
    const [slug, short] = [`roadmap-${digest}`, `zzk_${digest}`]
    expect(mask(`API key: ${slug}`)).toBe('API key: [key]')
    expect(mask(`https://a.example/?token=${slug}`)).toBe('https://a.example/?token=[key]')
    expect(mask(slug, '{"access_token":')).toBe('[key]')
    expect(mask(slug, '{"access_token":"x","page":')).toBe(slug)
    expect(mask(`see ${short}`)).toBe('see [key]')
  })
})

describe('diagnostic redaction', () => {
  it('redacts recognized secret shapes, URL credentials, and known values', () => {
    const secret = key()
    expect(redactSecrets(`upstream said ${secret}`)).toBe('upstream said [redacted]')
    const url = 'https://user:pass12345678@gateway.example/v1?api_key=' + secret + '&other=1'
    const redactedUrl = redactSecrets(url)
    expect(redactedUrl).not.toContain('pass12345678')
    expect(redactedUrl).not.toContain(secret)
    expect(redactedUrl).toContain('[redacted]')
    expect(redactedUrl).toContain('other=1')
    expect(redactSecrets('https://TOKEN123@gateway.example/v1')).toBe('https://[redacted]@gateway.example/v1')
    expect(redactSecrets('https://TOKEN123:@gateway.example/v1')).toBe('https://[redacted]@gateway.example/v1')
    expect(redactSecrets('https://gateway.example/path?email=user@example.com')).toBe('https://gateway.example/path?email=user@example.com')
    expect(redactSecrets('rejected Authorization: Bearer abcdefghijklmnop')).toBe('rejected Authorization: Bearer [redacted]')
    expect(redactSecrets('no credentials in this message')).toBe('no credentials in this message')
  })

  it('redacts exact caller-known secrets while leaving short prose alone', () => {
    expect(redactSecrets('provider echoed OpaqueCredentialValue-123', ['OpaqueCredentialValue-123']))
      .toBe('provider echoed [redacted]')
    expect(redactSecrets('check the API key', ['key'])).toBe('check the API key')
  })

  it('extracts credential header values without any bearer scheme', () => {
    expect(secretHeaderValues({
      Authorization: 'Bearer token-value',
      'x-api-key': 'opaque-api-key',
      'x-dsh-auth-token': 'account-token',
      'content-type': 'application/json',
      'x-request-id': 'request-id',
    })).toEqual(['token-value', 'opaque-api-key', 'account-token'])
  })

  it('redacts LlmError messages, normalized failures, causes, and rendered chains', () => {
    const secret = key()
    const error = new LlmError(`upstream rejected ${secret}`, 'AUTH')
    expect(error.message).toBe('upstream rejected [redacted]')
    expect(error.failure.message).toBe('upstream rejected [redacted]')
    expect(errorChain(new Error(`raw failure ${secret}`))).toBe('raw failure [redacted]')
    expect(normalizeLlmFailure(new Error(`normalized ${secret}`)).message).not.toContain(secret)
    const foreign = redactErrorCause(new Error(`cause ${secret}`))
    expect(foreign).toBeInstanceOf(Error)
    expect((foreign as Error).message).toBe('cause [redacted]')
    const syntax = redactErrorCause(new SyntaxError(`invalid json ${secret}`))
    expect(syntax).toBeInstanceOf(SyntaxError)
    expect((syntax as Error).message).toBe('invalid json [redacted]')
    expect(redactErrorCause(new Error('unchanged'))).toBeInstanceOf(Error)
    const cleanOuter = new Error('outer clean', { cause: new Error(`nested ${secret}`) })
    const nested = redactErrorCause(cleanOuter)
    expect(nested).not.toBe(cleanOuter)
    expect((nested as Error).message).toBe('outer clean')
    expect(((nested as Error).cause as Error).message).toBe('nested [redacted]')
    const nestedString = redactErrorCause(new Error('outer clean', { cause: `nested string ${secret}` }))
    expect(nestedString).not.toBe(cleanOuter)
    expect((nestedString as Error).cause).toBe('nested string [redacted]')
  })

  it('redacts a raw adapter finish chunk at the adapter boundary', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(LlmRuntime)
    const secret = key()
    ctx.llm.registerAdapter(['leaky'], new (class extends LlmAdapter {
      override async * stream(_options: GenerateOptions): AsyncGenerator<StreamChunk> {
        yield {
          type: 'finish',
          reason: { kind: 'error', failure: { message: `provider failed with ${secret}`, code: 'SERVER' } },
        }
      }
    })())
    const chunks: StreamChunk[] = []
    for await (const chunk of ctx.llm.stream({
      provider: 'leaky',
      model: 'm-1',
      messages: [createUserMessage({ content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } })],
    })) chunks.push(chunk)
    expect(chunks.at(-1)).toMatchObject({
      type: 'finish',
      reason: { kind: 'error', failure: { message: 'provider failed with [redacted]', code: 'SERVER' } },
    })
  })

  it('redacts remote discovery failures and their endpoint details', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(LlmRuntime)
    const secret = key()
    ctx.llm.registerModelDiscovery('llm-example', () => Promise.reject(
      new Error(`endpoint failed at https://gateway.example/v1?api_key=${secret} using ${secret}`),
    ))
    const failure = await ctx.llm.remoteDiscoverModels(
      'llm-example',
      { baseURL: `https://gateway.example/v1?api_key=${secret}`, apiKey: secret },
      new AbortController().signal,
    ).catch((error: unknown) => error)
    expect(failure).toMatchObject({ code: 'llm/model-discovery-rejected' })
    if (!(failure instanceof Error)) throw new Error('expected a RemoteError')
    expect(failure.message).not.toContain(secret)
    expect(errorChain(failure)).not.toContain(secret)
    expect(JSON.stringify(failure)).not.toContain(secret)

    const opaque = 'OpaqueDiscoveryCredential-123'
    ctx.llm.registerModelDiscovery('llm-opaque', () => Promise.reject(new Error(`refused ${opaque}`)))
    const opaqueFailure = await ctx.llm.remoteDiscoverModels(
      'llm-opaque', { baseURL: 'https://gateway.example/v1', apiKey: opaque }, new AbortController().signal,
    ).catch((error: unknown) => error)
    expect(opaqueFailure).toMatchObject({ message: 'refused [redacted]' })
    expect(errorChain(opaqueFailure)).not.toContain(opaque)
  })
})
