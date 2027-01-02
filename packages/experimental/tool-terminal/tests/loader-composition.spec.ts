import { executeToolFixture } from '@hackdevcode/dsh-tool-testkit'
import * as NativeToolRegistry from '@hackdevcode/dsh-tool-registry-native'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createDetachedSession, unsupportedModel, provideWorkingDirectoryFixture, unsupportedInbox, registerTestAgent } from '@hackdevcode/dsh-agent-loop-testkit'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import Loader from '@hackdevcode/cordis-plugin-loader'
import Include from '@hackdevcode/cordis-plugin-include'
import { brandString } from '@hackdevcode/dsh-brand'
import type { ToolCallId } from '@hackdevcode/dsh-llm'
import { type SessionId } from '@hackdevcode/dsh-session'
import AgentRegistry from '@hackdevcode/dsh-agent'
import type { Agent } from '@hackdevcode/dsh-agent'
import SystemPrompt from '@hackdevcode/dsh-system-prompt'
import ToolRuntime from '@hackdevcode/dsh-tools'
import TerminalSessionService from '@hackdevcode/dsh-terminal'
import SandboxProvider from '@hackdevcode/dsh-sandbox'
import type { ConfinedArgv, SandboxPolicy } from '@hackdevcode/dsh-sandbox'
import SandboxPolicyService from '@hackdevcode/dsh-sandbox-policy'
import PersistedSessionDataService from '@hackdevcode/dsh-session-data-persisted'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import LocalSubprocessRuntime from '@hackdevcode/dsh-subprocess-local'
import * as TerminalLocal from '@hackdevcode/dsh-terminal-bash'
import * as ToolPty from '@hackdevcode/dsh-tool-terminal'

let root: string | undefined
let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

class PassthroughSandbox extends SandboxProvider {
  async confine(argv: readonly string[], _policy: SandboxPolicy): Promise<ConfinedArgv> {
    return { argv: [...argv], enforcement: 'full', denialSignatures: [], runnerFailureRules: [] }
  }
}

async function agent(ctx: Context): Promise<Agent> {
  const scope = ctx.use(() => {})
  const id = brandString<SessionId>('pty-loader-agent')
  const session = await createDetachedSession(ctx, { id })
  const value: Agent = {
    id, options: {}, session, model: unsupportedModel(),
    inbox: unsupportedInbox(),
    status: 'idle',
    ctx: scope.ctx,
    send: () => {},
    followup: () => {}, steer: () => {}, inject: () => {}, wake: () => {}, cancel() {},
    runMaintenance: job => job(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
  }
  await registerTestAgent(ctx, value)
  return value
}

function resultText(result: { content: { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text).join('')
}

const suite = process.platform === 'linux' || process.platform === 'darwin' ? describe : describe.skip

suite('terminal real Loader composition through cordis.yml', () => {
  it('boots cordis.yml and preserves shell state across real tool calls', async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-pty-loader-'))
    const configPath = join(root, 'cordis.yml')
    await writeFile(configPath, [
      "- name: '@hackdevcode/dsh-agent'",
      "- name: '@hackdevcode/dsh-system-prompt'",
      "- name: '@hackdevcode/dsh-tools'",
      "- name: '@hackdevcode/dsh-tool-registry-native'",
      "- name: '@hackdevcode/dsh-terminal'",
      "- name: '@hackdevcode/dsh-test-sandbox'",
      "- name: '@hackdevcode/dsh-session-data-persisted'",
      "- name: '@hackdevcode/dsh-session-projection'",
      "- name: '@hackdevcode/dsh-sandbox-policy'",
      '  config:',
      '    mode: danger-full-access',
      `    workspaceRoot: ${JSON.stringify(root)}`,
      "- name: '@hackdevcode/dsh-subprocess-local'",
      "- name: '@hackdevcode/dsh-terminal-bash'",
      '  config:',
      '    pollIntervalMs: 10',
      '    exactProbeAfterMs: 20',
      '    idleSilenceMs: 250',
      '    handoffGraceMs: 250',
      '    timeoutMs: 2000',
      '    disposeGraceMs: 500',
      "- name: '@hackdevcode/dsh-tool-terminal'",
      '',
    ].join('\n'))

    context = new Context()

    provideWorkingDirectoryFixture(context)
    context.baseUrl = pathToFileURL(root).href + '/'
    await context.use(Loader)
    context.loader.builtins.include = Include
    const modules = new Map<string, unknown>([
      ['@hackdevcode/dsh-agent', AgentRegistry],
      ['@hackdevcode/dsh-system-prompt', SystemPrompt],
      ['@hackdevcode/dsh-tools', ToolRuntime],
      ['@hackdevcode/dsh-tool-registry-native', NativeToolRegistry],
      ['@hackdevcode/dsh-terminal', TerminalSessionService],
      ['@hackdevcode/dsh-test-sandbox', PassthroughSandbox],
      ['@hackdevcode/dsh-session-data-persisted', PersistedSessionDataService],
      ['@hackdevcode/dsh-session-projection', SessionProjectionRegistry],
      ['@hackdevcode/dsh-sandbox-policy', SandboxPolicyService],
      ['@hackdevcode/dsh-subprocess-local', LocalSubprocessRuntime],
      ['@hackdevcode/dsh-terminal-bash', TerminalLocal],
      ['@hackdevcode/dsh-tool-terminal', ToolPty],
    ])
    context.loader.internal = {
      version: 'v2',
      async import(specifier: string) {
        if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
        return modules.get(specifier)
      },
    } as unknown as NonNullable<typeof context.loader.internal>
    await context.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
    await context.loader.await()

    const owner = await agent(context)
    const signal = new AbortController().signal
    const spawn = await executeToolFixture(context, {
      signal, callId: brandString<ToolCallId>('spawn'), name: 'terminal_open', arguments: { type: 'shell', name: 'main', cwd: root }, agent: owner,
    })
    expect(resultText(spawn)).toContain('started terminal session pty-1 (main)')

    await executeToolFixture(context, {
      signal, callId: brandString<ToolCallId>('state'), name: 'terminal_send', arguments: { sessionId: 'pty-1', text: 'export KEEP=loader; cd /' }, agent: owner,
    })
    const read = await executeToolFixture(context, {
      signal, callId: brandString<ToolCallId>('read'), name: 'terminal_send', arguments: { sessionId: 'pty-1', text: 'printf "cwd=%s keep=%s\\n" "$PWD" "$KEEP"' }, agent: owner,
    })
    expect(resultText(read)).toContain('cwd=/ keep=loader')
    expect(context.terminals.list(owner)).toHaveLength(1)
  }, 15_000)
})
