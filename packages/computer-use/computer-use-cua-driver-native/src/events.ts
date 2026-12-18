/**
 * Hook-free Computer Use action events. Observers (metrics, learning and the desktop overlay) listen through Cordis
 * without this package depending on them.
 * @module @hackdevcode/dsh-computer-use-cua-driver-native/events
 */

import type { Context } from '@hackdevcode/cordis'

/** Bounds or identity of one desktop action target, when the tool arguments name it. */
export interface CuaActionTarget {
  readonly x?: number | undefined
  readonly y?: number | undefined
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly windowHandle?: number | undefined
  readonly windowTitle?: string | undefined
}

/** One Computer Use action start or finish, safe to hand to observers. */
export interface CuaActionEvent {
  readonly tool: string
  readonly phase: 'start' | 'finish'
  readonly at: number
  readonly sessionId?: string | undefined
  readonly durationMs?: number | undefined
  readonly ok?: boolean | undefined
  readonly error?: string | undefined
  readonly action?: string | undefined
  readonly target?: CuaActionTarget | undefined
}

/** Gate payload checked before a Computer Use action reaches the desktop. */
export interface CuaBeforeActionEvent {
  readonly tool: string
  readonly action: string
  readonly at: number
  readonly sessionId?: string | undefined
  readonly target?: CuaActionTarget | undefined
}

declare module '@hackdevcode/cordis' {
  interface Events {
    /**
     * A Computer Use desktop action started or finished.
     * @param event - Tool identity, timing, outcome and optional target bounds.
     * @mode emit
     */
    'cua/action'(event: CuaActionEvent): void
    /**
     * Gate before a Computer Use action is dispatched. A listener may throw to refuse the action (for example while
     * the person has taken over, paused live collaboration or pressed the emergency stop); listeners that allow it
     * call `next()`.
     * @param event - Tool identity, action label and optional target.
     * @param next - Continue to the next gate listener or the action.
     * @mode waterfall
     */
    'cua/before-action'(event: CuaBeforeActionEvent, next: () => Promise<void>): Promise<void>
  }
}

/** Maximum length of an error summary carried to observers. */
const MAX_ERROR_CHARS = 240

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function numberArg(args: Record<string, unknown>, names: readonly string[]): number | undefined {
  for (const name of names) {
    const value = args[name]
    if (typeof value === 'number' && Number.isFinite(value)) return value
  }
  return undefined
}

function actionLabel(tool: string, args: Record<string, unknown>): string {
  if (tool === 'desktop_window' && typeof args['action'] === 'string') return args['action']
  if (tool === 'desktop_element' && typeof args['element_action'] === 'string') return args['element_action']
  if (tool === 'desktop_sequence' || tool === 'desktop_playbook') return tool
  if (tool === 'desktop_pointer') {
    if (typeof args['press'] === 'string') return `press_${args['press']}`
    if (typeof args['button'] === 'string') return `pointer_${args['button']}`
    return 'pointer'
  }
  if (tool.startsWith('cua_driver_native__')) return tool.slice('cua_driver_native__'.length)
  return tool.replace(/^desktop_/u, '')
}

/**
 * Describe the target and action named by tool arguments.
 * @param tool - Registered tool name.
 * @param args - Parsed tool arguments.
 * @returns A short action label and any target coordinates or window identity.
 */
export function actionFromArguments(
  tool: string,
  args: unknown,
): { readonly action: string; readonly target?: CuaActionTarget | undefined } {
  if (!isRecord(args)) return { action: tool }
  const action = actionLabel(tool, args)
  const fromX = numberArg(args, ['from_x'])
  const fromY = numberArg(args, ['from_y'])
  const toX = numberArg(args, ['to_x'])
  const toY = numberArg(args, ['to_y'])
  const x = fromX ?? numberArg(args, ['x', 'image_x'])
  const y = fromY ?? numberArg(args, ['y', 'image_y'])
  const dragWidth = fromX === undefined || toX === undefined ? undefined : Math.abs(toX - fromX)
  const dragHeight = fromY === undefined || toY === undefined ? undefined : Math.abs(toY - fromY)
  const width = dragWidth ?? numberArg(args, ['width'])
  const height = dragHeight ?? numberArg(args, ['height'])
  const handle = numberArg(args, ['handle', 'window_id'])
  const title = typeof args['title'] === 'string' ? args['title'] : undefined
  const target: CuaActionTarget = {
    ...(x === undefined ? {} : { x }),
    ...(y === undefined ? {} : { y }),
    ...(width === undefined ? {} : { width }),
    ...(height === undefined ? {} : { height }),
    ...(handle === undefined ? {} : { windowHandle: handle }),
    ...(title === undefined ? {} : { windowTitle: title }),
  }
  return Object.keys(target).length === 0 ? { action } : { action, target }
}

/**
 * Cap and flatten an error message for observer transport.
 * @param error - Thrown value.
 * @returns A single-line description at most {@link MAX_ERROR_CHARS} characters.
 */
export function describeActionError(error: unknown): string {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : 'Computer Use action failed'
  const flat = message.replace(/\s+/gu, ' ').trim()
  return flat.length > MAX_ERROR_CHARS ? `${flat.slice(0, MAX_ERROR_CHARS - 1)}…` : flat
}

/**
 * Emit one action event without letting a failing observer break the action.
 * @param ctx - Acting plugin context.
 * @param event - Event to broadcast.
 */
export function emitCuaAction(ctx: Context, event: CuaActionEvent): void {
  try {
    ctx.emit('cua/action', event)
  } catch (error) {
    ctx.logger.warn('cua action observer failed: %s', error)
  }
}

/**
 * Run the pre-action gates and reject when a listener refuses the action.
 * @param ctx - Acting plugin context.
 * @param event - Tool identity, action label and optional target.
 * @returns Resolves when every listener allowed the action.
 */
export async function gateCuaAction(ctx: Context, event: CuaBeforeActionEvent): Promise<void> {
  await ctx.waterfall('cua/before-action', event, () => Promise.resolve())
}

/**
 * Subscribe one execution hook that broadcasts start and finish events for selected tools.
 * @param ctx - Context carrying `tools/execute`.
 * @param tools - Registered tool names to observe.
 * @param argsOf - Reads the arguments from the dispatch execution.
 * @returns Nothing; the listener is disposed with the context.
 */
export function observeToolActions(
  ctx: Context,
  tools: ReadonlySet<string>,
  argsOf: (execution: { readonly arguments?: unknown }) => unknown,
): void {
  ctx.on('tools/execute', async (exec, next) => {
    if (!tools.has(exec.name)) return next()
    const described = actionFromArguments(exec.name, argsOf(exec))
    const sessionId = exec.agent?.session.id
    emitCuaAction(ctx, {
      tool: exec.name,
      phase: 'start',
      at: Date.now(),
      ...(sessionId === undefined ? {} : { sessionId }),
      action: described.action,
      ...(described.target === undefined ? {} : { target: described.target }),
    })
    const started = Date.now()
    try {
      await gateCuaAction(ctx, {
        tool: exec.name,
        action: described.action,
        at: started,
        ...(sessionId === undefined ? {} : { sessionId }),
        ...(described.target === undefined ? {} : { target: described.target }),
      })
      const result = await next()
      emitCuaAction(ctx, {
        tool: exec.name,
        phase: 'finish',
        at: Date.now(),
        ...(sessionId === undefined ? {} : { sessionId }),
        durationMs: Date.now() - started,
        ok: true,
        action: described.action,
        ...(described.target === undefined ? {} : { target: described.target }),
      })
      return result
    } catch (error) {
      emitCuaAction(ctx, {
        tool: exec.name,
        phase: 'finish',
        at: Date.now(),
        ...(sessionId === undefined ? {} : { sessionId }),
        durationMs: Date.now() - started,
        ok: false,
        error: describeActionError(error),
        action: described.action,
        ...(described.target === undefined ? {} : { target: described.target }),
      })
      throw error
    }
  })
}
