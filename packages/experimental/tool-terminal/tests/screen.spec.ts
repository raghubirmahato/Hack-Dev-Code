import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import {
  createInboxStub, createUnpublishedSession, MemorySessionDataService, provideWorkingDirectoryFixture, registerTestAgent, unsupportedModel,
} from '@hackdevcode/dsh-agent-loop-testkit'
import AgentRegistry from '@hackdevcode/dsh-agent'
import type { Agent } from '@hackdevcode/dsh-agent'
import { brandString } from '@hackdevcode/dsh-brand'
import LocalJobRegistry from '@hackdevcode/dsh-jobs-local'
import type { ToolCallId } from '@hackdevcode/dsh-llm'
import type { SessionId } from '@hackdevcode/dsh-session'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import SystemPrompt from '@hackdevcode/dsh-system-prompt'
import TerminalSessionService from '@hackdevcode/dsh-terminal'
import type {
  TerminalBackend,
  TerminalBackendSession,
  TerminalSendOperation,
  TerminalSendRequest,
  TerminalSessionStatus,
  TerminalSignal,
} from '@hackdevcode/dsh-terminal'
import * as ToolJobs from '@hackdevcode/dsh-tool-jobs'
import * as NativeToolRegistry from '@hackdevcode/dsh-tool-registry-native'
import { executeToolFixture } from '@hackdevcode/dsh-tool-testkit'
import ToolRuntime, { ToolArgsError } from '@hackdevcode/dsh-tools'
import * as ToolPty from '@hackdevcode/dsh-tool-terminal'
import { encodeTerminalKey, encodeTerminalKeys } from '../src/keys.ts'
import { renderScreen, TerminalScreen, TerminalScreenTracker } from '../src/screen.ts'

const FULLSCREEN_MENU_SCRIPT = [
  'const items = ["Alpha", "Beta", "Gamma"];',
  'let selected = 0;',
  'let banner = "";',
  'function draw() {',
  '  const frame = [',
  '    "\\x1b[2J",',
  '    "\\x1b[1;1H=== FULLSCREEN MENU ===",',
  '    ...items.map((item, i) => `\\x1b[${i + 3};3H${i === selected ? ">" : " "} ${item}`),',
  '    `\\x1b[7;1H${banner}`,',
  '    `\\x1b[${selected + 3};3H`,',
  '  ].join("");',
  '  process.stdout.write(frame);',
  '}',
  'process.stdout.write("\\x1b[?1049h");',
  'draw();',
  'process.stdin.on("data", (chunk) => {',
  '  const input = chunk.toString("utf8");',
  '  if (input.includes("\\x03")) {',
  '    process.stdout.write("\\x1b[?1049lExited cleanly\\r\\n");',
  '    process.exit(0);',
  '  }',
  '  let i = 0;',
  '  while (i < input.length) {',
  '    if (input.startsWith("\\x1b[A", i)) {',
  '      selected = (selected + items.length - 1) % items.length;',
  '      i += 3;',
  '    } else if (input.startsWith("\\x1b[B", i)) {',
  '      selected = (selected + 1) % items.length;',
  '      i += 3;',
  '    } else if (input.startsWith("\\x1b[21~", i)) {',
  '      banner = `STATUS: F10 pressed on ${items[selected]}`;',
  '      i += 5;',
  '    } else if (input[i] === "\\r") {',
  '      banner = `SELECTED: ${items[selected]}`;',
  '      i += 1;',
  '    } else {',
  '      i += 1;',
  '    }',
  '  }',
  '  draw();',
  '});',
].join('\n')

const CURSOR_FRAME_END = /\x1b\[\d+;3H$/u

/** Real Node child-process backend driving an ANSI full-screen program over stdio. */
class NodeFullScreenSession implements TerminalBackendSession {
  readonly pid: number
  private statusValue: TerminalSessionStatus = { kind: 'running' }
  private history = ''

  constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    readonly motd: string,
  ) {
    this.pid = child.pid ?? 0
    this.history = motd
    child.once('exit', (code, signal) => {
      this.statusValue = { kind: 'exited', exitCode: code, signal }
    })
  }

  startSend(request: TerminalSendRequest): TerminalSendOperation {
    let buffer = ''
    let unread = ''
    let settled = false
    const deferred = Promise.withResolvers<Awaited<TerminalSendOperation['done']>>()

    const finish = (waitReason: 'stdin_read' | 'session_exit'): void => {
      if (settled) return
      settled = true
      this.child.stdout.off('data', onData)
      this.child.off('exit', onExit)
      const viewport = unread
      unread = ''
      deferred.resolve({
        viewport,
        waitReason,
        sessionStatus: this.statusValue,
        truncated: false,
      })
    }

    const onData = (chunk: Buffer): void => {
      const text = chunk.toString('utf8')
      this.history += text
      buffer += text
      unread += text
      if (CURSOR_FRAME_END.test(buffer)) {
        finish('stdin_read')
      }
    }

    const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
      this.statusValue = { kind: 'exited', exitCode: code, signal }
      finish('session_exit')
    }

    this.child.stdout.on('data', onData)
    this.child.once('exit', onExit)

    const payload = `${request.text}${request.submit ? '\r' : ''}`
    this.child.stdin.write(payload)

    return {
      done: deferred.promise,
      readOutput: () => {
        const delta = unread
        unread = ''
        return { delta, truncated: false }
      },
      cancel: () => {
        if (settled) return false
        this.child.stdin.write('\x03')
        return true
      },
    }
  }

  read() {
    const lines = this.history.length === 0 ? [] : this.history.split(/\r?\n/u)
    return {
      text: this.history,
      totalLines: lines.length,
      lineBegin: 0,
      lineEnd: lines.length,
      truncated: false,
    }
  }

  async signal(signal: TerminalSignal) {
    if (signal === 'SIGINT') this.child.stdin.write('\x03')
    return { delivered: true as const, targetPgid: this.pid }
  }

  status(): TerminalSessionStatus {
    return this.statusValue
  }

  async close(): Promise<void> {
    if (this.statusValue.kind === 'exited') return
    const closed = new Promise<void>((resolve) => {
      this.child.once('exit', () => { resolve() })
    })
    this.child.kill()
    await closed
  }
}

function fullScreenBackend(): TerminalBackend {
  return {
    type: 'tui',
    async spawn() {
      const child = spawn(process.execPath, ['-e', FULLSCREEN_MENU_SCRIPT], {
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      const motd = await new Promise<string>((resolve, reject) => {
        let initial = ''
        const onData = (chunk: Buffer): void => {
          initial += chunk.toString('utf8')
          if (CURSOR_FRAME_END.test(initial)) {
            cleanup()
            resolve(initial)
          }
        }
        const onError = (error: Error): void => {
          cleanup()
          reject(error)
        }
        const onExit = (code: number | null): void => {
          cleanup()
          reject(new Error(`TUI child exited during startup with code ${String(code)}`))
        }
        const cleanup = (): void => {
          child.stdout.off('data', onData)
          child.off('error', onError)
          child.off('exit', onExit)
        }
        child.stdout.on('data', onData)
        child.once('error', onError)
        child.once('exit', onExit)
      })
      return new NodeFullScreenSession(child, motd)
    },
  }
}

class RecordingSession implements TerminalBackendSession {
  readonly motd = 'Welcome\r\n$ '
  readonly pid = 101
  readonly requests: TerminalSendRequest[] = []
  viewport = ''
  delta = ''

  startSend(request: TerminalSendRequest): TerminalSendOperation {
    this.requests.push(request)
    let emitted = false
    const done = Promise.resolve().then(() => ({
      viewport: this.viewport,
      waitReason: 'stdin_read' as const,
      sessionStatus: { kind: 'running' as const },
      truncated: false,
    }))
    return {
      done,
      readOutput: () => {
        if (emitted) return { delta: '', truncated: false }
        emitted = true
        return { delta: this.delta, truncated: false }
      },
      cancel: () => false,
    }
  }

  read() {
    return { text: this.motd, totalLines: 2, lineBegin: 0, lineEnd: 2, truncated: false }
  }

  async signal() {
    return { delivered: true as const, targetPgid: 101 }
  }

  status(): TerminalSessionStatus {
    return { kind: 'running' }
  }

  async close(): Promise<void> {}
}

async function createAgent(ctx: Context, rawId: string): Promise<Agent> {
  const scope = ctx.plugin(() => {})
  const id = brandString<SessionId>(rawId)
  const session = await createUnpublishedSession(ctx, { id })
  const agent: Agent = {
    id,
    options: {},
    session,
    model: unsupportedModel(),
    inbox: createInboxStub(),
    status: 'idle',
    ctx: scope.ctx,
    send: () => {},
    followup: () => {},
    steer: () => {},
    inject: () => {},
    cancel() {},
    runMaintenance: job => job(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
  }
  registerTestAgent(ctx, agent)
  return agent
}

let nextCall = 0
const testSignal = new AbortController().signal
function callTool(ctx: Context, name: string, args: unknown, agent?: Agent) {
  return executeToolFixture(ctx, {
    signal: testSignal,
    callId: brandString<ToolCallId>(`screen-call-${++nextCall}`),
    name,
    arguments: args,
    ...agent ? { agent } : {},
  })
}

function resultText(result: { content: { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text).join('')
}

async function setupHarness(options: { jobs?: boolean; config?: ToolPty.Config } = {}) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  provideWorkingDirectoryFixture(ctx)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(TerminalSessionService)
  const recorded: RecordingSession[] = []
  ctx.terminals.registerBackend(fullScreenBackend())
  ctx.terminals.registerBackend({
    type: 'record',
    async spawn() {
      const session = new RecordingSession()
      recorded.push(session)
      return session
    },
  })
  if (options.jobs === true) {
    await ctx.plugin(LocalJobRegistry)
    await ctx.plugin(ToolJobs)
  }
  await ctx.plugin(ToolPty, options.config)
  const agent = await createAgent(ctx, 'screen-agent')
  return { ctx, agent, recorded }
}

describe('encodeTerminalKey / encodeTerminalKeys', () => {
  it('encodes arrows, navigation, editing, and whitespace keys case-insensitively', () => {
    expect(encodeTerminalKey('Up')).toBe('\x1b[A')
    expect(encodeTerminalKey('down')).toBe('\x1b[B')
    expect(encodeTerminalKey('RIGHT')).toBe('\x1b[C')
    expect(encodeTerminalKey('Left')).toBe('\x1b[D')
    expect(encodeTerminalKey('Home')).toBe('\x1b[H')
    expect(encodeTerminalKey('End')).toBe('\x1b[F')
    expect(encodeTerminalKey('PageUp')).toBe('\x1b[5~')
    expect(encodeTerminalKey('PgUp')).toBe('\x1b[5~')
    expect(encodeTerminalKey('PageDown')).toBe('\x1b[6~')
    expect(encodeTerminalKey('PgDn')).toBe('\x1b[6~')
    expect(encodeTerminalKey('Insert')).toBe('\x1b[2~')
    expect(encodeTerminalKey('Delete')).toBe('\x1b[3~')
    expect(encodeTerminalKey('Del')).toBe('\x1b[3~')
    expect(encodeTerminalKey('Enter')).toBe('\r')
    expect(encodeTerminalKey('Return')).toBe('\r')
    expect(encodeTerminalKey('Tab')).toBe('\t')
    expect(encodeTerminalKey('Shift+Tab')).toBe('\x1b[Z')
    expect(encodeTerminalKey('BackTab')).toBe('\x1b[Z')
    expect(encodeTerminalKey('Backspace')).toBe('\x7f')
    expect(encodeTerminalKey('Escape')).toBe('\x1b')
    expect(encodeTerminalKey('Esc')).toBe('\x1b')
    expect(encodeTerminalKey('Space')).toBe(' ')
  })

  it('encodes function keys F1 through F12', () => {
    expect(encodeTerminalKey('F1')).toBe('\x1bOP')
    expect(encodeTerminalKey('F2')).toBe('\x1bOQ')
    expect(encodeTerminalKey('F3')).toBe('\x1bOR')
    expect(encodeTerminalKey('F4')).toBe('\x1bOS')
    expect(encodeTerminalKey('F5')).toBe('\x1b[15~')
    expect(encodeTerminalKey('F6')).toBe('\x1b[17~')
    expect(encodeTerminalKey('F7')).toBe('\x1b[18~')
    expect(encodeTerminalKey('F8')).toBe('\x1b[19~')
    expect(encodeTerminalKey('F9')).toBe('\x1b[20~')
    expect(encodeTerminalKey('F10')).toBe('\x1b[21~')
    expect(encodeTerminalKey('F11')).toBe('\x1b[23~')
    expect(encodeTerminalKey('F12')).toBe('\x1b[24~')
  })

  it('encodes Ctrl chords, Alt chords, plain printable characters, and key lists', () => {
    expect(encodeTerminalKey('Ctrl+A')).toBe('\x01')
    expect(encodeTerminalKey('Ctrl+C')).toBe('\x03')
    expect(encodeTerminalKey('ctrl+d')).toBe('\x04')
    expect(encodeTerminalKey('Control+Z')).toBe('\x1a')
    expect(encodeTerminalKey('Ctrl+[')).toBe('\x1b')
    expect(encodeTerminalKey('Ctrl+\\')).toBe('\x1c')
    expect(encodeTerminalKey('Ctrl+]')).toBe('\x1d')
    expect(encodeTerminalKey('Alt+x')).toBe('\x1bx')
    expect(encodeTerminalKey('Alt+Enter')).toBe('\x1b\r')
    expect(encodeTerminalKey('a')).toBe('a')
    expect(encodeTerminalKey('/')).toBe('/')
    expect(encodeTerminalKeys(['Down', 'Up', 'F10', 'Ctrl+C'])).toBe('\x1b[B\x1b[A\x1b[21~\x03')
  })

  it('throws ToolArgsError on unknown or malformed key names', () => {
    for (const invalid of ['', 'UnknownKey', 'F13', 'Ctrl+', 'Ctrl+1', 'Alt+', 'Alt+Alt+x', '\x07', '\u009b']) {
      let caught: unknown
      try {
        encodeTerminalKey(invalid)
      } catch (error: unknown) {
        caught = error
      }
      expect(caught).toBeInstanceOf(ToolArgsError)
      expect((caught as ToolArgsError).code).toBe('INVALID_ARGS')
    }
  })
})

describe('TerminalScreen and TerminalScreenTracker', () => {
  it('tracks 2D cells, cursor coordinates, alternate screen transitions, resize, and rendering', async () => {
    const screen = new TerminalScreen({ cols: 30, rows: 5 })
    onTestFinished(() => { screen.dispose() })

    await screen.write('\x1b[1;1HNormal line')
    const normal = screen.snapshot()
    expect(normal).toEqual({
      cols: 30,
      rows: 5,
      cursor: { row: 0, col: 11 },
      altScreen: false,
      lines: ['Normal line', '', '', '', ''],
    })
    expect(renderScreen(normal)).toBe('[screen: 30x5 cursor=(0,11)]\nNormal line\n\n\n\n')

    await screen.write('\x1b[?1049h\x1b[2J\x1b[2;4HAlt cell\x1b[4;2H')
    const alt = screen.snapshot()
    expect(alt).toEqual({
      cols: 30,
      rows: 5,
      cursor: { row: 3, col: 1 },
      altScreen: true,
      lines: ['', '   Alt cell', '', '', ''],
    })
    expect(renderScreen(alt)).toContain('[screen: 30x5 cursor=(3,1)] [alt]')

    await screen.write('\x1b[?1049l')
    expect(screen.snapshot().altScreen).toBe(false)
    expect(screen.snapshot().lines[0]).toBe('Normal line')

    screen.resize(40, 8)
    expect(screen.cols).toBe(40)
    expect(screen.rows).toBe(8)
    expect(screen.snapshot().lines).toHaveLength(8)
  })

  it('validates screen dimensions and tracks sessions via TerminalScreenTracker', async () => {
    expect(() => new TerminalScreen({ cols: 1, rows: 24 })).toThrow(ToolArgsError)
    expect(() => new TerminalScreen({ cols: 80, rows: 0 })).toThrow(ToolArgsError)

    const tracker = new TerminalScreenTracker()
    onTestFinished(() => { tracker.disposeAll() })
    await tracker.feed('s1', 'hello')
    const snap = await tracker.snapshot('s1')
    expect(snap?.lines[0]).toBe('hello')
    tracker.close('s1')
    expect(await tracker.snapshot('s1')).toBeUndefined()
  })

  it('preserves queued async write order across flush(), resolves writes on dispose(), and clamps cursor bounds', async () => {
    const screen = new TerminalScreen({ cols: 5, rows: 3 })
    onTestFinished(() => { screen.dispose() })

    // Queue multiple writes without awaiting individually, then flush() once.
    const w1 = screen.write('ab')
    const w2 = screen.write('cde')
    await screen.flush()
    await Promise.all([w1, w2])
    const fullRow = screen.snapshot()
    expect(fullRow.lines[0]).toBe('abcde')
    expect(fullRow.cursor.row).toBe(0)
    expect(fullRow.cursor.col).toBeLessThanOrEqual(5)

    // Calling dispose() while a write is pending must settle the write rather than hang, and snapshot() stays safe.
    const inflight = screen.write('after-dispose')
    screen.dispose()
    screen.dispose()
    await inflight
    const disposedSnap = screen.snapshot()
    expect(disposedSnap.cols).toBe(5)
    expect(disposedSnap.rows).toBe(3)
    expect(disposedSnap.lines).toEqual(['', '', ''])
  })
})

describe('tool-terminal full-screen program and screen tool integration', () => {
  it('drives a real Node ANSI full-screen menu program with Up, Down, F10, and Ctrl+C', async () => {
    const { ctx, agent } = await setupHarness()

    const opened = await callTool(ctx, 'terminal_open', { type: 'tui', name: 'menu', cols: 50, rows: 10 }, agent)
    expect(opened.isError).toBe(false)
    const sessionId = (opened as { value: { sessionId: string } }).value.sessionId

    const initialScreen = await callTool(ctx, 'terminal_screen', { sessionId }, agent)
    expect(initialScreen).toMatchObject({
      isError: false,
      value: {
        cols: 50,
        rows: 10,
        cursor: { row: 2, col: 2 },
        altScreen: true,
        lines: [
          '=== FULLSCREEN MENU ===',
          '',
          '  > Alpha',
          '    Beta',
          '    Gamma',
          '',
          '',
          '',
          '',
          '',
        ],
      },
    })
    expect(resultText(initialScreen)).toContain('[screen: 50x10 cursor=(2,2)]')
    expect(resultText(initialScreen)).toContain('  > Alpha')

    // Move selection down twice to Gamma, then back up once to Beta.
    const down1 = await callTool(ctx, 'terminal_send', { sessionId, keys: ['Down'] }, agent)
    expect(down1.isError).toBe(false)
    const afterDown1 = await callTool(ctx, 'terminal_screen', { sessionId }, agent)
    expect(afterDown1).toMatchObject({
      isError: false,
      value: {
        cursor: { row: 3, col: 2 },
        altScreen: true,
        lines: [
          '=== FULLSCREEN MENU ===',
          '',
          '    Alpha',
          '  > Beta',
          '    Gamma',
          '',
          '',
          '',
          '',
          '',
        ],
      },
    })

    const down2 = await callTool(ctx, 'terminal_send', { sessionId, keys: ['Down'] }, agent)
    expect(down2.isError).toBe(false)
    const afterDown2 = await callTool(ctx, 'terminal_screen', { sessionId }, agent)
    expect(afterDown2).toMatchObject({
      isError: false,
      value: {
        cursor: { row: 4, col: 2 },
        lines: [
          '=== FULLSCREEN MENU ===',
          '',
          '    Alpha',
          '    Beta',
          '  > Gamma',
          '',
          '',
          '',
          '',
          '',
        ],
      },
    })

    const up1 = await callTool(ctx, 'terminal_send', { sessionId, keys: ['Up'] }, agent)
    expect(up1.isError).toBe(false)
    const afterUp1 = await callTool(ctx, 'terminal_screen', { sessionId }, agent)
    expect(afterUp1).toMatchObject({
      isError: false,
      value: {
        cursor: { row: 3, col: 2 },
        lines: [
          '=== FULLSCREEN MENU ===',
          '',
          '    Alpha',
          '  > Beta',
          '    Gamma',
          '',
          '',
          '',
          '',
          '',
        ],
      },
    })

    // Trigger F10 action banner on Beta.
    const f10 = await callTool(ctx, 'terminal_send', { sessionId, keys: ['F10'] }, agent)
    expect(f10.isError).toBe(false)
    const afterF10 = await callTool(ctx, 'terminal_screen', { sessionId }, agent)
    expect(afterF10).toMatchObject({
      isError: false,
      value: {
        cursor: { row: 3, col: 2 },
        altScreen: true,
        lines: [
          '=== FULLSCREEN MENU ===',
          '',
          '    Alpha',
          '  > Beta',
          '    Gamma',
          '',
          'STATUS: F10 pressed on Beta',
          '',
          '',
          '',
        ],
      },
    })
    expect(resultText(afterF10)).toContain('[screen: 50x10 cursor=(3,2)]')
    expect(resultText(afterF10)).toContain('STATUS: F10 pressed on Beta')

    // Exit the full-screen app cleanly with Ctrl+C and verify alternate screen exit.
    const exitSend = await callTool(ctx, 'terminal_send', { sessionId, keys: ['Ctrl+C'] }, agent)
    expect(exitSend).toMatchObject({
      isError: false,
      value: {
        kind: 'foreground',
        waitReason: 'session_exit',
        sessionStatus: { kind: 'exited', exitCode: 0, signal: null },
      },
    })
    const afterExit = await callTool(ctx, 'terminal_screen', { sessionId }, agent)
    expect(afterExit).toMatchObject({
      isError: false,
      value: {
        altScreen: false,
      },
    })
    expect((afterExit as { value: { lines: string[] } }).value.lines[0]).toBe('Exited cleanly')

    const closed = await callTool(ctx, 'terminal_close', { sessionId }, agent)
    expect(closed.isError).toBe(false)
    const missing = await callTool(ctx, 'terminal_screen', { sessionId }, agent)
    expect(missing.isError).toBe(true)
    expect(missing.error?.info).toEqual({ name: 'TerminalError', code: 'NO_SESSION' })
  })

  it('handles terminal_send key defaults, submit overrides, validation errors, and presentation', async () => {
    const { ctx, agent, recorded } = await setupHarness()
    await callTool(ctx, 'terminal_open', { type: 'record', cols: 40, rows: 6 }, agent)
    const session = recorded[0]!

    // Missing both text and keys fails with ToolArgsError.
    const missingInput = await callTool(ctx, 'terminal_send', { sessionId: 'pty-1' }, agent)
    expect(missingInput.error?.info).toEqual({ name: 'ToolArgsError', code: 'INVALID_ARGS' })

    // Empty keys without text fails with ToolArgsError.
    const emptyKeys = await callTool(ctx, 'terminal_send', { sessionId: 'pty-1', keys: [] }, agent)
    expect(emptyKeys.error?.info).toEqual({ name: 'ToolArgsError', code: 'INVALID_ARGS' })

    // Unknown key fails with ToolArgsError before touching the session.
    const badKey = await callTool(ctx, 'terminal_send', { sessionId: 'pty-1', keys: ['NotAKey'] }, agent)
    expect(badKey.error?.info).toEqual({ name: 'ToolArgsError', code: 'INVALID_ARGS' })
    expect(session.requests).toHaveLength(0)

    // Invalid open dimensions fail with ToolArgsError.
    const badDims = await callTool(ctx, 'terminal_open', { type: 'record', cols: 1, rows: 10 }, agent)
    expect(badDims.error?.info).toEqual({ name: 'ToolArgsError', code: 'INVALID_ARGS' })

    // Keys-only send defaults submit to false.
    await callTool(ctx, 'terminal_send', { sessionId: 'pty-1', keys: ['Up', 'F10'] }, agent)
    expect(session.requests.at(-1)).toMatchObject({ text: '\x1b[A\x1b[21~', submit: false })

    // Explicit submit: true overrides default for keys.
    await callTool(ctx, 'terminal_send', { sessionId: 'pty-1', text: 'ls', keys: ['Tab'], submit: true }, agent)
    expect(session.requests.at(-1)).toMatchObject({ text: 'ls\t', submit: true })

    // Presentation summarizes keys cleanly.
    const sendDef = ctx.tools.get('terminal_send')
    expect(sendDef?.presentCall?.({ sessionId: 'pty-1', keys: ['Up', 'Enter'] })).toMatchObject({
      card: 'terminal',
      title: 'Up Enter',
    })
    expect(ctx.tools.get('terminal_screen')?.presentCall?.({ sessionId: 'pty-1' })).toMatchObject({
      card: 'generic',
      title: 'Read screen of terminal pty-1',
      kind: 'read',
    })
  })

  it('enforces exact-agent isolation on terminal_screen and feeds background deltas into the 2D screen', async () => {
    const { ctx, agent, recorded } = await setupHarness({ jobs: true })
    const otherAgent = await createAgent(ctx, 'other-agent')
    await callTool(ctx, 'terminal_open', { type: 'record', cols: 40, rows: 6 }, agent)

    // Unauthenticated call fails with ToolContextUnavailableError.
    const noAgent = await callTool(ctx, 'terminal_screen', { sessionId: 'pty-1' })
    expect(noAgent.error?.info).toEqual({ name: 'ToolContextUnavailableError', code: 'TOOL_CONTEXT_UNAVAILABLE' })

    // Foreign agent cannot read another agent's 2D screen.
    const foreign = await callTool(ctx, 'terminal_screen', { sessionId: 'pty-1' }, otherAgent)
    expect(foreign.error?.info).toEqual({ name: 'TerminalError', code: 'FOREIGN_SESSION' })

    // Background send delta updates the tracked 2D screen without duplicating when viewport also carries text.
    recorded[0]!.delta = '\x1b[2J\x1b[2;3HBg Delta'
    recorded[0]!.viewport = '\x1b[2J\x1b[2;3HBg Delta'
    const started = await callTool(ctx, 'terminal_send', {
      sessionId: 'pty-1',
      keys: ['F5'],
      run_in_background: true,
    }, agent)
    const jobId = (started as { value: { jobId: string } }).value.jobId
    await callTool(ctx, 'job_output', { job_id: jobId, wait: true }, agent)

    const screen = await callTool(ctx, 'terminal_screen', { sessionId: 'pty-1' }, agent)
    expect(screen).toMatchObject({
      isError: false,
      value: {
        cols: 40,
        rows: 6,
        cursor: { row: 1, col: 10 },
        lines: ['', '  Bg Delta', '', '', '', ''],
      },
    })
  })

  it('drives a live full-screen ANSI Node TUI covering all arrows, Home/End/PageUp/PageDown, Tab/Shift+Tab, F1-F12, Alt+x, Ctrl+C, alt-screen enter/exit, cursor (row,col), and teardown', async () => {
    const FULL_TUI_SCRIPT = [
      'let row = 4, col = 10, page = 1, focus = 0, lastEvent = "INIT";',
      'const tokens = [',
      '  ["\\x1b[A", "Up"], ["\\x1b[B", "Down"], ["\\x1b[C", "Right"], ["\\x1b[D", "Left"],',
      '  ["\\x1b[H", "Home"], ["\\x1b[F", "End"], ["\\x1b[5~", "PageUp"], ["\\x1b[6~", "PageDown"],',
      '  ["\\x1b[Z", "Shift+Tab"], ["\\t", "Tab"],',
      '  ["\\x1bOP", "F1"], ["\\x1bOQ", "F2"], ["\\x1bOR", "F3"], ["\\x1bOS", "F4"],',
      '  ["\\x1b[15~", "F5"], ["\\x1b[17~", "F6"], ["\\x1b[18~", "F7"], ["\\x1b[19~", "F8"],',
      '  ["\\x1b[20~", "F9"], ["\\x1b[21~", "F10"], ["\\x1b[23~", "F11"], ["\\x1b[24~", "F12"],',
      '  ["\\x1bx", "Alt+x"],',
      '];',
      'function draw() {',
      '  const frame = [',
      '    "\\x1b[2J",',
      '    `\\x1b[1;1HTUI PAGE=${page} FOCUS=${focus} EVENT=${lastEvent}`,',
      '    `\\x1b[2;1HPOS=(${row},${col})`,',
      '    `\\x1b[${row + 1};${col + 1}H`,',
      '  ].join("");',
      '  process.stdout.write(frame);',
      '}',
      'process.stdout.write("PRIMARY_BEFORE\\r\\n\\x1b[?1049h");',
      'draw();',
      'process.stdin.on("data", (chunk) => {',
      '  const input = chunk.toString("utf8");',
      '  if (input.includes("\\x03")) {',
      '    process.stdout.write("\\x1b[?1049lPRIMARY_AFTER_EXIT\\r\\n");',
      '    process.exit(0);',
      '  }',
      '  let i = 0;',
      '  while (i < input.length) {',
      '    let matched = false;',
      '    for (const [seq, name] of tokens) {',
      '      if (input.startsWith(seq, i)) {',
      '        lastEvent = name;',
      '        if (name === "Up") row = Math.max(2, row - 1);',
      '        else if (name === "Down") row = Math.min(9, row + 1);',
      '        else if (name === "Left") col = Math.max(0, col - 1);',
      '        else if (name === "Right") col = Math.min(59, col + 1);',
      '        else if (name === "Home") col = 0;',
      '        else if (name === "End") col = 50;',
      '        else if (name === "PageUp") page = Math.max(1, page - 1);',
      '        else if (name === "PageDown") page += 1;',
      '        else if (name === "Tab") focus = (focus + 1) % 4;',
      '        else if (name === "Shift+Tab") focus = (focus + 3) % 4;',
      '        i += seq.length;',
      '        matched = true;',
      '        break;',
      '      }',
      '    }',
      '    if (!matched) i += 1;',
      '  }',
      '  draw();',
      '});',
    ].join('\n')

    const frameEnd = /\x1b\[\d+;\d+H$/u
    const { ctx, agent } = await setupHarness()
    let childPid = 0
    ctx.terminals.registerBackend({
      type: 'full-tui',
      async spawn() {
        const child = spawn(process.execPath, ['-e', FULL_TUI_SCRIPT], { stdio: ['pipe', 'pipe', 'pipe'] })
        childPid = child.pid ?? 0
        const motd = await new Promise<string>((resolve, reject) => {
          let buf = ''
          const onData = (chunk: Buffer): void => {
            buf += chunk.toString('utf8')
            if (frameEnd.test(buf)) { cleanup(); resolve(buf) }
          }
          const onErr = (err: Error): void => { cleanup(); reject(err) }
          const onExit = (code: number | null): void => { cleanup(); reject(new Error(`exit ${String(code)}`)) }
          const cleanup = (): void => {
            child.stdout.off('data', onData)
            child.off('error', onErr)
            child.off('exit', onExit)
          }
          child.stdout.on('data', onData)
          child.once('error', onErr)
          child.once('exit', onExit)
        })
        let status: TerminalSessionStatus = { kind: 'running' }
        child.once('exit', (code, signal) => { status = { kind: 'exited', exitCode: code, signal } })
        let history = motd
        return {
          pid: childPid,
          motd,
          startSend(request: TerminalSendRequest): TerminalSendOperation {
            let buf = ''
            let unread = ''
            let doneFlag = false
            const deferred = Promise.withResolvers<Awaited<TerminalSendOperation['done']>>()
            const finish = (waitReason: 'stdin_read' | 'session_exit'): void => {
              if (doneFlag) return
              doneFlag = true
              child.stdout.off('data', onData)
              child.off('exit', onExit)
              const viewport = unread
              unread = ''
              deferred.resolve({ viewport, waitReason, sessionStatus: status, truncated: false })
            }
            const onData = (chunk: Buffer): void => {
              const str = chunk.toString('utf8')
              history += str
              buf += str
              unread += str
              if (frameEnd.test(buf)) finish('stdin_read')
            }
            const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
              status = { kind: 'exited', exitCode: code, signal }
              finish('session_exit')
            }
            child.stdout.on('data', onData)
            child.once('exit', onExit)
            child.stdin.write(`${request.text}${request.submit ? '\r' : ''}`)
            return {
              done: deferred.promise,
              readOutput: () => { const d = unread; unread = ''; return { delta: d, truncated: false } },
              cancel: () => { child.stdin.write('\x03'); return true },
            }
          },
          read: () => ({ text: history, totalLines: 1, lineBegin: 0, lineEnd: 1, truncated: false }),
          signal: async () => ({ delivered: true as const, targetPgid: childPid }),
          status: () => status,
          close: async () => {
            if (status.kind === 'exited') return
            await new Promise<void>((resolve) => { child.once('exit', () => { resolve() }); child.kill() })
          },
        }
      },
    })

    const opened = await callTool(ctx, 'terminal_open', { type: 'full-tui', cols: 60, rows: 10 }, agent)
    expect(opened.isError).toBe(false)
    const sessionId = (opened as { value: { sessionId: string } }).value.sessionId
    const readSnap = async () => (await callTool(ctx, 'terminal_screen', { sessionId }, agent) as {
      isError: boolean
      value: { altScreen: boolean; cursor: { row: number; col: number }; lines: string[] }
    }).value

    // Initial alternate screen + cursor at (4, 10).
    let snap = await readSnap()
    expect(snap.altScreen).toBe(true)
    expect(snap.cursor).toEqual({ row: 4, col: 10 })
    expect(snap.lines[0]).toBe('TUI PAGE=1 FOCUS=0 EVENT=INIT')

    // Arrows: Up, Down, Left, Right.
    await callTool(ctx, 'terminal_send', { sessionId, keys: ['Up', 'Right', 'Right'] }, agent)
    snap = await readSnap()
    expect(snap.cursor).toEqual({ row: 3, col: 12 })
    expect(snap.lines[0]).toContain('EVENT=Right')

    await callTool(ctx, 'terminal_send', { sessionId, keys: ['Down', 'Left'] }, agent)
    snap = await readSnap()
    expect(snap.cursor).toEqual({ row: 4, col: 11 })
    expect(snap.lines[0]).toContain('EVENT=Left')

    // Home, End, PageDown, PageUp.
    await callTool(ctx, 'terminal_send', { sessionId, keys: ['Home'] }, agent)
    snap = await readSnap()
    expect(snap.cursor).toEqual({ row: 4, col: 0 })
    expect(snap.lines[0]).toContain('EVENT=Home')

    await callTool(ctx, 'terminal_send', { sessionId, keys: ['End'] }, agent)
    snap = await readSnap()
    expect(snap.cursor).toEqual({ row: 4, col: 50 })
    expect(snap.lines[0]).toContain('EVENT=End')

    await callTool(ctx, 'terminal_send', { sessionId, keys: ['PageDown', 'PageDown'] }, agent)
    snap = await readSnap()
    expect(snap.lines[0]).toContain('PAGE=3')
    expect(snap.lines[0]).toContain('EVENT=PageDown')

    await callTool(ctx, 'terminal_send', { sessionId, keys: ['PageUp'] }, agent)
    snap = await readSnap()
    expect(snap.lines[0]).toContain('PAGE=2')
    expect(snap.lines[0]).toContain('EVENT=PageUp')

    // Tab and Shift+Tab.
    await callTool(ctx, 'terminal_send', { sessionId, keys: ['Tab', 'Tab'] }, agent)
    snap = await readSnap()
    expect(snap.lines[0]).toContain('FOCUS=2')
    expect(snap.lines[0]).toContain('EVENT=Tab')

    await callTool(ctx, 'terminal_send', { sessionId, keys: ['Shift+Tab'] }, agent)
    snap = await readSnap()
    expect(snap.lines[0]).toContain('FOCUS=1')
    expect(snap.lines[0]).toContain('EVENT=Shift+Tab')

    // All 12 function keys F1..F12.
    for (let n = 1; n <= 12; n++) {
      const key = `F${String(n)}`
      const sent = await callTool(ctx, 'terminal_send', { sessionId, keys: [key] }, agent)
      expect(sent.isError).toBe(false)
      snap = await readSnap()
      expect(snap.lines[0]).toContain(`EVENT=${key}`)
    }

    // Alt+x chord.
    await callTool(ctx, 'terminal_send', { sessionId, keys: ['Alt+x'] }, agent)
    snap = await readSnap()
    expect(snap.lines[0]).toContain('EVENT=Alt+x')

    // Ctrl+C exits alternate screen and restores primary buffer cleanly.
    const exited = await callTool(ctx, 'terminal_send', { sessionId, keys: ['Ctrl+C'] }, agent)
    expect(exited).toMatchObject({
      isError: false,
      value: { waitReason: 'session_exit', sessionStatus: { kind: 'exited', exitCode: 0, signal: null } },
    })
    snap = await readSnap()
    expect(snap.altScreen).toBe(false)
    expect(snap.lines.join('\n')).toContain('PRIMARY_BEFORE')
    expect(snap.lines.join('\n')).toContain('PRIMARY_AFTER_EXIT')

    // Clean teardown via terminal_close.
    const closed = await callTool(ctx, 'terminal_close', { sessionId }, agent)
    expect(closed.isError).toBe(false)
    expect((await callTool(ctx, 'terminal_screen', { sessionId }, agent)).error?.info).toEqual({
      name: 'TerminalError',
      code: 'NO_SESSION',
    })
    expect(() => process.kill(childPid, 0)).toThrow()
  })
})
