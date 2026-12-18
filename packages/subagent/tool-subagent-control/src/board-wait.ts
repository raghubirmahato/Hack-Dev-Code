/**
 * `board_wait`: park the calling agent until the team board has something for it, at no token cost. The call is one
 * pending tool call, so the model takes no step and spends nothing while it waits. It ends when a post addressed to the
 * agent (or to everyone) is added, when a ready task is waiting for it, when other input reaches the agent, or when
 * the time is up.
 */

import type { Context } from '@hackdevcode/cordis'
import type { Agent } from '@hackdevcode/dsh-agent'
import { HarnessError } from '@hackdevcode/dsh-llm'
import { defineTool } from '@hackdevcode/dsh-tools'
import type {} from '@hackdevcode/dsh-agent-team'
import type { BoardAccess } from './index.ts'

/** Wait failures retain a stable machine-readable reason through tool execution. */
class BoardWaitError extends HarnessError {
  constructor(message: string, code: 'BOARD_WAIT_INVALID_TIMEOUT' | 'BOARD_WAIT_UNAVAILABLE') {
    super(message, code)
    this.name = 'BoardWaitError'
  }
}

/** Shortest, longest and default time a wait lasts. */
const MIN_WAIT_MS = 10_000
const MAX_WAIT_MS = 3_600_000
const DEFAULT_WAIT_MS = 120_000

/** Why a wait ended, with what the agent should read. */
type WaitOutcome =
  | { readonly kind: 'board'; readonly text: string }
  | { readonly kind: 'input' }
  | { readonly kind: 'timeout' }

/**
 * The text of what is waiting for an agent on the board: unread posts for it, and tasks it can start now. A task is
 * reported once per revision, so a task the agent has seen and left alone does not end every later wait.
 */
async function collect(
  ctx: Context, board: BoardAccess, agent: Agent, reported: WeakMap<Agent, Map<string, number>>,
): Promise<string | undefined> {
  const parts: string[] = []
  const posts = await board.takeUnread(agent)
  if (posts !== undefined) parts.push(`New on the team board for you:\n${posts}`)
  const team = ctx.get('agentTeams')
  if (team?.isEnabled(agent) === true) {
    const seen = reported.get(agent) ?? new Map<string, number>()
    const ready = team.listTasks(agent).filter(task => task.status === 'pending' && task.ready
      && (task.ownerId === undefined || task.ownerId === agent.id) && seen.get(String(task.id)) !== task.revision)
    if (ready.length > 0) {
      for (const task of ready) seen.set(String(task.id), task.revision)
      reported.set(agent, seen)
      parts.push(`Ready tasks you can start (claim one with the task tools):\n${ready.map(task => `- ${String(task.id)}: ${task.subject}`).join('\n')}`)
    }
  }
  return parts.length === 0 ? undefined : parts.join('\n\n')
}

/**
 * Wait for something on the board for one agent. Listeners are subscribed before the first read, so an arrival cannot
 * fall between the two, and every settlement removes them.
 */
async function waitForBoard(
  ctx: Context, board: BoardAccess, agent: Agent, timeoutMs: number, signal: AbortSignal, lifetime: AbortSignal,
  reported: WeakMap<Agent, Map<string, number>>,
): Promise<WaitOutcome> {
  lifetime.throwIfAborted()
  if (ctx.agents.get(agent.id) !== agent) {
    throw new BoardWaitError('board_wait requires the exact live calling agent', 'BOARD_WAIT_UNAVAILABLE')
  }
  const root = await board.rootOf(agent)
  lifetime.throwIfAborted()
  if (ctx.agents.get(agent.id) !== agent) {
    throw new BoardWaitError('board_wait requires the exact live calling agent', 'BOARD_WAIT_UNAVAILABLE')
  }
  return new Promise((resolve, reject) => {
    let settled = false
    let checking = false
    let again = false
    const finish = (settle: () => void): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      offPost()
      offTask()
      offInbox()
      offDisposed()
      signal.removeEventListener('abort', onAbort)
      lifetime.removeEventListener('abort', onUnload)
      settle()
    }
    const check = (): void => {
      if (settled) return
      if (checking) {
        again = true
        return
      }
      checking = true
      void collect(ctx, board, agent, reported).then((text) => {
        checking = false
        if (text !== undefined) finish(() => { resolve({ kind: 'board', text }) })
        else if (again) {
          again = false
          check()
        }
      }, (error: unknown) => {
        checking = false
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- A failed read rejects with its own error.
        finish(() => { reject(error) })
      })
    }
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Cancellation preserves the caller's exact AbortSignal reason.
    const onAbort = (): void => { finish(() => { reject(signal.reason) }) }
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- This plugin aborts its lifetime only with BoardWaitError.
    const onUnload = (): void => { finish(() => { reject(lifetime.reason) }) }
    const offPost = board.onPost(root, check)
    // A task change is an event on the lead's session; the lead's agent id is that session's id.
    const offTask = ctx.on('session/event', (session, event) => {
      if (event.type === 'team/task' && session.id === root) check()
    })
    const offInbox = ctx.on('agent/inbox/inserted', ({ agent: recipient }) => {
      if (recipient === agent) finish(() => { resolve({ kind: 'input' }) })
    })
    const offDisposed = ctx.on('agent/disposed', ({ agent: disposed }) => {
      if (disposed === agent) {
        finish(() => {
          reject(new BoardWaitError('board_wait ended because the calling agent was disposed', 'BOARD_WAIT_UNAVAILABLE'))
        })
      }
    })
    signal.addEventListener('abort', onAbort, { once: true })
    lifetime.addEventListener('abort', onUnload, { once: true })
    const timer = setTimeout(() => { finish(() => { resolve({ kind: 'timeout' }) }) }, timeoutMs)
    if (signal.aborted) onAbort()
    else if (agent.inbox.nextStep.length > 0) finish(() => { resolve({ kind: 'input' }) })
    else check()
  })
}

/**
 * Register `board_wait` and cancel its waits when the plugin unloads.
 * @param ctx - plugin context owning the tool, event listeners, and wait lifetime.
 * @param board - the team board the tool waits on.
 */
export function registerBoardWait(ctx: Context, board: BoardAccess): void {
  const lifetime = new AbortController()
  const reported = new WeakMap<Agent, Map<string, number>>()
  ctx.effect(() => () => {
    lifetime.abort(new BoardWaitError('board_wait ended because its plugin was unloaded', 'BOARD_WAIT_UNAVAILABLE'))
  }, 'subagent-control.boardWaits()')
  ctx.tools.register(defineTool({
    name: 'board_wait',
    description:
      'Wait, without spending any tokens, until the team board has something for you: a post addressed to you or to everyone, or '
      + 'a ready task you can start. Returns at once when something is already waiting. Use it when your work is done or blocked '
      + 'and you only need to hear from the others; do not poll with team_board read. Also ends when other input reaches you, '
      + 'which is delivered at your next step, or when the time is up.',
    parameters: {
      timeout_ms: {
        type: 'integer',
        description: `How long to wait in milliseconds, from ${String(MIN_WAIT_MS)} through ${String(MAX_WAIT_MS)}. Defaults to ${String(DEFAULT_WAIT_MS)}.`,
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          reason: { type: 'string', required: true, enum: ['board', 'input', 'timeout'] },
          text: { type: 'string' },
        },
      },
      render: (_args, value) => {
        let text: string
        if (value.reason === 'board') {
          text = value.text ?? ''
        } else if (value.reason === 'input') {
          text = 'Other input arrived for you; it reaches you at your next step.'
        } else {
          text = 'Nothing new on the board before the time was up.'
        }
        return [{ type: 'text', text }]
      },
    },
    async execute(args, exec) {
      const timeoutMs = args.timeout_ms ?? DEFAULT_WAIT_MS
      if (!Number.isSafeInteger(timeoutMs) || timeoutMs < MIN_WAIT_MS || timeoutMs > MAX_WAIT_MS) {
        throw new BoardWaitError(`timeout_ms must be an integer from ${String(MIN_WAIT_MS)} through ${String(MAX_WAIT_MS)}`, 'BOARD_WAIT_INVALID_TIMEOUT')
      }
      if (exec.agent === undefined) throw new BoardWaitError('board_wait requires a calling agent', 'BOARD_WAIT_UNAVAILABLE')
      const outcome = await waitForBoard(ctx, board, exec.agent, timeoutMs, exec.signal, lifetime.signal, reported)
      return outcome.kind === 'board' ? { reason: outcome.kind, text: outcome.text } : { reason: outcome.kind }
    },
  }))
}
