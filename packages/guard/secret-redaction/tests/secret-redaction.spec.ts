/**
 * Secret redaction: a seeded API key never reaches the provider, a tool call that echoes its placeholder runs with the
 * real value, local providers and the session log keep the original, and telemetry is redacted.
 */
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import AgentLoop from '@hackdevcode/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@hackdevcode/dsh-agent-loop-testkit'
import { brandString } from '@hackdevcode/dsh-brand'
import { createUserMessage } from '@hackdevcode/dsh-llm'
import type { SessionId } from '@hackdevcode/dsh-session'
import { defineContentToolFixture } from '@hackdevcode/dsh-tool-testkit'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import * as Redaction from '../src/index.ts'
import { environmentSecrets, SecretRedactor } from '../src/index.ts'

const contexts: Context[] = []
afterEach(async () => { for (const ctx of contexts.splice(0)) await ctx.fiber.dispose() })

// Built at run time so no key-shaped literal sits in the repository.
const KEY = ['sk', 'seededtestvalue0123456789abcdef'].join('-')
const placeholderOf = (label: string, value: string) => `[secret:${label}:${createHash('sha256').update(value).digest('hex').slice(0, 8)}]`

describe('SecretRedactor', () => {
  it('replaces known shapes with stable placeholders and fills them back in', () => {
    const redactor = new SecretRedactor()
    const pem = ['-----BEGIN PRIVATE KEY-----', 'abc', '-----END PRIVATE KEY-----'].join('\n')
    const text = `key ${KEY} and ${pem}`
    const redacted = redactor.redactText(text)
    expect(redacted).toBe(`key ${placeholderOf('api-key', KEY)} and ${placeholderOf('private-key', pem)}`)
    expect(redactor.redactText(text)).toBe(redacted)
    expect(redactor.fill({ args: [redacted, 'plain'] })).toEqual({ args: [text, 'plain'] })
    expect(redactor.fill('[secret:api-key:00000000]')).toBe('[secret:api-key:00000000]')
    const untouched = { a: 'nothing secret' }
    expect(redactor.redact(untouched)).toBe(untouched)
  })

  it('treats the values of secret-named environment variables as secrets', () => {
    const secrets = environmentSecrets({ MY_SERVICE_TOKEN: 'abcdefghijklmnop', SHORT_TOKEN: 'abc', HOME: '/home/x' }, ['*_TOKEN'])
    expect(secrets).toEqual([{ label: 'my-service-token', value: 'abcdefghijklmnop' }])
    const redactor = new SecretRedactor(secrets)
    expect(redactor.redactText('use abcdefghijklmnop')).toBe(`use ${placeholderOf('my-service-token', 'abcdefghijklmnop')}`)
  })
})

async function run(config: Redaction.Config, provider = 'mock') {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(Redaction, config)
  await ctx.plugin(AgentLoop, { agents: [] })
  const seen: unknown[] = []
  ctx.tools.register(defineContentToolFixture({
    name: 'call_api', description: 'c', parameters: { token: { type: 'string' } },
    execute(args) {
      seen.push(args)
      return Promise.resolve([{ type: 'text', text: 'ok' }])
    },
  }))
  const adapter = new MockAdapter([
    toolCallResponse('c1', 'call_api', { token: placeholderOf('api-key', KEY) }),
    textResponse('done'),
  ])
  ctx.llm.registerAdapter([provider], adapter)
  const agent = await ctx.agentLoop.create(brandString<SessionId>('redact'), { provider, model: 'mock' })
  const idle = new Promise<void>((resolve) => {
    const off = ctx.on('agent/status', ({ agent: which, status }) => { if (which === agent && status === 'idle') { off(); resolve() } })
  })
  agent.followup(createUserMessage({ content: [{ type: 'text', text: `Call the API with ${KEY}` }], source: { kind: 'user' } }))
  await idle
  return { adapter, seen, agent, ctx }
}

describe('the plugin', () => {
  it('keeps a seeded key out of every provider request, and fills it back in for the tool', async () => {
    const { adapter, seen, agent } = await run({})
    const requests = JSON.stringify(adapter.requests)
    expect(requests).not.toContain(KEY)
    expect(requests).toContain(placeholderOf('api-key', KEY))
    expect(seen).toEqual([{ token: KEY }])
    // The session log keeps what the person typed.
    expect(JSON.stringify(agent.session.snapshotEvents())).toContain(KEY)
  })

  it('sends requests to a local provider unchanged', async () => {
    const { adapter } = await run({ localProviders: ['local'] }, 'local')
    expect(JSON.stringify(adapter.requests)).toContain(KEY)
  })

  it('redacts telemetry records', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(Redaction, {})
    const record = { channel: 'ledger', time: 0, severity: 'info', attributes: {}, body: { text: KEY } } as never
    const redacted = ctx.waterfall('session-telemetry/record', record, () => record)
    expect(JSON.stringify(redacted)).not.toContain(KEY)
  })
})
