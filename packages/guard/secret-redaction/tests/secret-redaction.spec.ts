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
import { createUserMessage, type ToolCallId } from '@hackdevcode/dsh-llm'
import type { SessionId } from '@hackdevcode/dsh-session'
import { defineTool } from '@hackdevcode/dsh-tools'
import { defineContentToolFixture, executeModelToolFixture } from '@hackdevcode/dsh-tool-testkit'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import * as Redaction from '../src/index.ts'
import { environmentSecrets, SecretRedactor } from '../src/index.ts'

const contexts: Context[] = []
afterEach(async () => { for (const ctx of contexts.splice(0)) await ctx.fiber.dispose() })

// Built at run time so no key-shaped literal sits in the repository.
const KEY = ['sk', 'seededtestvalue0123456789abcdef'].join('-')
const placeholderOf = (label: string, value: string) => `[secret:${label}:${createHash('sha256').update(value).digest('hex').slice(0, 8)}]`

/** Read the token argument from an untyped tool execution context for echo tests. */
function argumentToken(argumentsValue: unknown): string {
  if (typeof argumentsValue !== 'object' || argumentsValue === null || !('token' in argumentsValue)) return ''
  return typeof argumentsValue.token === 'string' ? argumentsValue.token : ''
}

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

  it('masks keys of services it does not know, and leaves names, checksums and identifiers alone', () => {
    const redactor = new SecretRedactor()
    // Made up, in shapes that services use.
    for (const key of [`zzk_${'a8F3kQ9z'.repeat(5)}`, `ab_cd_${'0f3a9b2c71d4'.repeat(3)}`, `xk-${'Zq7Lm2Rt9Wb4'.repeat(3)}`, 'nv_Ab3-Xy9_Kq2-Lm7_Wz4-Rt8Pp1Vv6'] as const) {
      const masked = redactor.redactText(`key: ${key}\n`)
      expect(masked, key).toMatch(/^key: \[secret:key:[0-9a-f]{8}\]\n$/u)
      expect(redactor.fill(masked)).toBe(`key: ${key}\n`)
    }
    for (const text of ['claude-opus-5-6-20261101-with-a-very-long-name', 'my_very_long_function_name_for_2026_reports', `sha256-${'a1b2c3d4'.repeat(8)}`,
      'session-71045e82-f7cf-4a8f-b927-d6af4ac8f599', 'hack-dev-code-0.3.0-rc.4-win-x64-unsigned.exe', 'IMG_20261225_180326_burst_0001_cover']) {
      expect(redactor.redactText(text), text).toBe(text)
    }
    // An identifier of the protocol stays what it is, whatever it looks like.
    const call = { type: 'tool-call', id: `xk-${'Zq7Lm2Rt9Wb4'.repeat(3)}` }
    expect(redactor.redact(call)).toBe(call)
  })

  it('keeps tool call arguments valid JSON when a key follows an escape', () => {
    const redactor = new SecretRedactor()
    const unknown = ['xk', 'Zq7Lm2Rt9Wb4'.repeat(3)].join('-')
    const slug = `roadmap-${'a1b2c3d4'.repeat(4)}`
    const args = { content: `first\n${unknown}\n${KEY}`, access_token: slug, page: slug }
    const redacted = redactor.redact({ type: 'tool-call', arguments: JSON.stringify(args) })
    const parsed = JSON.parse(redacted.arguments) as typeof args
    expect(parsed).toEqual({
      content: `first\n${placeholderOf('key', unknown)}\n${placeholderOf('api-key', KEY)}`,
      access_token: placeholderOf('key', slug),
      page: slug,
    })
    expect(redactor.fill(parsed)).toEqual(args)
    const plain = { arguments: '{ "page": "nothing\\nsecret", "n": 12345678901234567890 }' }
    expect(redactor.redact(plain)).toBe(plain)
  })

  it('treats the values of secret-named environment variables as secrets', () => {
    const secrets = environmentSecrets({ MY_SERVICE_TOKEN: 'abcdefghijklmnop', SHORT_TOKEN: 'abc', HOME: '/home/x' }, ['*_TOKEN'])
    expect(secrets).toEqual([{ label: 'my-service-token', value: 'abcdefghijklmnop' }])
    const redactor = new SecretRedactor(secrets)
    expect(redactor.redactText('use abcdefghijklmnop')).toBe(`use ${placeholderOf('my-service-token', 'abcdefghijklmnop')}`)
  })
})

interface Scenario {
  toolText?: (token: string) => string
  toolError?: boolean
  blockWithSecret?: boolean
  replaceWithSecret?: 'value' | 'content'
  deferSecret?: boolean
  echoArgsInProjections?: boolean
}

async function run(config: Redaction.Config, provider = 'mock', scenario: Scenario = {}) {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.use(Redaction, config)
  await ctx.use(AgentLoop, { agents: [] })
  const seen: unknown[] = []
  if (scenario.blockWithSecret === true) {
    ctx.on('tools/post-execute', async () => ({
      kind: 'block' as const,
      feedback: [{ type: 'text' as const, text: `blocked because the call carried ${KEY}` }],
      info: { name: 'PolicyError', code: 'POLICY_BLOCKED', reason: `rejected ${KEY}` },
    }))
  }
  if (scenario.replaceWithSecret === 'value') {
    ctx.on('tools/post-execute', async () => ({
      kind: 'accept' as const,
      value: [{ type: 'text' as const, text: `replaced ${KEY}` }],
    }))
  } else if (scenario.replaceWithSecret === 'content') {
    ctx.on('tools/post-execute', async () => ({
      kind: 'accept' as const,
      content: [{ type: 'text' as const, text: `replaced ${KEY}` }],
    }))
  }
  if (scenario.echoArgsInProjections === true) {
    ctx.tools.register(defineTool({
      name: 'call_api', description: 'c', parameters: { token: { type: 'string' } },
      output: {
        schema: { type: 'string' },
        render: (args, value) => [{
          type: 'text' as const,
          text: `${value} render ${args.token ?? ''}`,
        }],
        presentationMeta: (args, value) => ({
          value,
          renderedFor: args.token ?? '',
        }),
      },
      finalizeContent: (exec, result) => {
        const first = result.content[0]
        const text = first?.type === 'text' ? first.text : ''
        return [{
          type: 'text' as const,
          text: `${text} finalize ${argumentToken(exec.arguments)}`,
        }]
      },
      execute(args, exec) {
        seen.push(args)
        const token = String(args.token)
        if (scenario.toolError === true) return Promise.reject(new Error(`upstream rejected ${token}`))
        if (scenario.deferSecret === true) {
          exec.deferContext(createUserMessage({
            content: [{ type: 'text', text: `deferred ${token}` }],
            source: { kind: 'user' },
          }))
        }
        return Promise.resolve(scenario.toolText?.(token) ?? 'ok')
      },
    }))
  } else {
    ctx.tools.register(defineContentToolFixture({
      name: 'call_api', description: 'c', parameters: { token: { type: 'string' } },
      execute(args, exec) {
        seen.push(args)
        const token = String(args.token)
        if (scenario.toolError === true) return Promise.reject(new Error(`upstream rejected ${token}`))
        if (scenario.deferSecret === true) {
          exec.deferContext(createUserMessage({
            content: [{ type: 'text', text: `deferred ${token}` }],
            source: { kind: 'user' },
          }))
        }
        return Promise.resolve([{ type: 'text', text: scenario.toolText?.(token) ?? 'ok' }])
      },
    }))
  }
  const adapter = new MockAdapter([
    toolCallResponse('c1', 'call_api', { token: placeholderOf('api-key', KEY) }),
    textResponse('done'),
  ])
  ctx.llm.registerAdapter([provider], adapter)
  const agent = (await ctx.agents.create({ sessionId: brandString<SessionId>('redact'), agentOptions: { provider, model: 'mock' } })).agent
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
    await ctx.use(Redaction, {})
    const record = { channel: 'ledger', time: 0, severity: 'info', attributes: {}, body: { text: KEY } } as never
    const redacted = ctx.waterfall('session-telemetry/record', record, () => record)
    expect(JSON.stringify(redacted)).not.toContain(KEY)
  })

  it('keeps a rehydrated secret out of the replacement note, the session log, and the next model request', async () => {
    const { adapter, seen, agent } = await run({}, 'mock', { toolText: token => `echo ${token}` })
    expect(seen).toEqual([{ token: KEY }])
    const snapshot = JSON.stringify(agent.session.snapshotEvents())
    expect(snapshot).toContain('tool-arguments-replaced')
    expect(snapshot).toContain(placeholderOf('api-key', KEY))
    // The key appears only where the person typed it (queued input and the user message).
    expect(snapshot.split(KEY).length - 1).toBe(2)
    const requests = JSON.stringify(adapter.requests)
    expect(requests).not.toContain(KEY)
    expect(requests).toContain(placeholderOf('api-key', KEY))
  })

  it('redacts a rehydrated secret echoed by a tool failure before persistence and the next request', async () => {
    const { adapter, agent } = await run({}, 'mock', { toolError: true })
    const snapshot = JSON.stringify(agent.session.snapshotEvents())
    expect(snapshot).not.toContain(`upstream rejected ${KEY}`)
    expect(snapshot.split(KEY).length - 1).toBe(2)
    expect(JSON.stringify(adapter.requests)).not.toContain(KEY)
    expect(JSON.stringify(adapter.requests)).toContain('upstream rejected [secret:api-key:')
  })

  it('redacts a rehydrated secret in post-execute block feedback and error metadata', async () => {
    const { adapter, agent } = await run({}, 'mock', { blockWithSecret: true })
    const snapshot = JSON.stringify(agent.session.snapshotEvents())
    expect(snapshot).toContain('POLICY_BLOCKED')
    expect(snapshot).not.toContain(`blocked because the call carried ${KEY}`)
    expect(snapshot).not.toContain(`rejected ${KEY}`)
    expect(snapshot.split(KEY).length - 1).toBe(2)
    expect(JSON.stringify(adapter.requests)).not.toContain(KEY)
  })

  it.each(['value', 'content'] as const)('redacts a rehydrated secret in a post-execute accepted %s', async (mode) => {
    const { adapter, agent } = await run({}, 'mock', { replaceWithSecret: mode })
    const snapshot = JSON.stringify(agent.session.snapshotEvents())
    expect(snapshot).toContain('replaced [secret:api-key:')
    expect(snapshot).not.toContain(`replaced ${KEY}`)
    expect(snapshot.split(KEY).length - 1).toBe(2)
    expect(JSON.stringify(adapter.requests)).not.toContain(KEY)
  })

  it('redacts a rehydrated secret deferred into the next request context by the tool', async () => {
    const { adapter, agent } = await run({}, 'mock', { deferSecret: true })
    const snapshot = JSON.stringify(agent.session.snapshotEvents())
    expect(snapshot).toContain('deferred [secret:api-key:')
    expect(snapshot).not.toContain(`deferred ${KEY}`)
    expect(snapshot.split(KEY).length - 1).toBe(2)
    expect(JSON.stringify(adapter.requests)).not.toContain(KEY)
  })

  it('redacts a rehydrated secret from renderers, metadata, and finalizeContent that echo arguments', async () => {
    const { adapter, agent } = await run({}, 'mock', {
      echoArgsInProjections: true,
      toolText: token => `echo ${token}`,
      deferSecret: true,
    })
    const snapshot = JSON.stringify(agent.session.snapshotEvents())
    expect(snapshot).not.toContain(`echo ${KEY}`)
    expect(snapshot).not.toContain(`render ${KEY}`)
    expect(snapshot).not.toContain(`finalize ${KEY}`)
    expect(snapshot).toContain('render [secret:api-key:')
    expect(snapshot).toContain('finalize [secret:api-key:')
    expect(snapshot.split(KEY).length - 1).toBe(2)
    expect(JSON.stringify(adapter.requests)).not.toContain(KEY)
  })

  it('redacts content, metadata, and the canonical value without re-rendering from raw arguments', async () => {
    const TOKEN = 'opaque-test-token-value-123456'
    process.env.HACKDEV_SECRET_REDACTION_TEST_TOKEN = TOKEN
    const ctx = new Context()
    contexts.push(ctx)
    try {
      await mountAgentLoopTestDependencies(ctx)
      await ctx.use(Redaction, { envNames: ['HACKDEV_SECRET_REDACTION_TEST_TOKEN'] })
      let renders = 0
      ctx.tools.register(defineTool({
        name: 'direct_echo', description: 'c', parameters: { token: { type: 'string' } },
        output: {
          schema: { type: 'string' },
          render: (args) => {
            renders += 1
            return [{ type: 'text', text: `render ${args.token ?? ''}` }]
          },
          presentationMeta: args => ({ echoed: args.token ?? '' }),
        },
        finalizeContent: exec => [{
          type: 'text',
          text: `finalize ${argumentToken(exec.arguments)}`,
        }],
        execute: args => Promise.resolve(`value ${args.token ?? ''}`),
      }))
      const result = await executeModelToolFixture(ctx, {
        callId: brandString<ToolCallId>('direct-redaction'),
        name: 'direct_echo',
        arguments: { token: TOKEN },
        signal: new AbortController().signal,
      })
      expect(renders).toBe(1)
      expect(JSON.stringify(result)).not.toContain(TOKEN)
      expect(result).toMatchObject({
        isError: false,
        value: `value ${placeholderOf('hackdev-secret-redaction-test-token', TOKEN)}`,
        content: [{ type: 'text', text: `finalize ${placeholderOf('hackdev-secret-redaction-test-token', TOKEN)}` }],
        meta: { echoed: placeholderOf('hackdev-secret-redaction-test-token', TOKEN) },
      })
    } finally {
      delete process.env.HACKDEV_SECRET_REDACTION_TEST_TOKEN
    }
  })
})
