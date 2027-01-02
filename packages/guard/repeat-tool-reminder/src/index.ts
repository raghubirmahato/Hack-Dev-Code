/**
 * Advisory per-agent detector for model-direct repeat calls. It enriches post-execute decisions
 * with logged model context without vetoing or rewriting calls. Configuration
 * and chain semantics live in the package README; rationale lives in the
 * repeat-tool-reminder Agent Note.
 * @module @hackdevcode/dsh-repeat-tool-reminder
 */

import type { Context } from '@hackdevcode/cordis'
import z from '@hackdevcode/schemastery'
import type { Agent, PreStepDecision } from '@hackdevcode/dsh-agent'
import { createUserMessage } from '@hackdevcode/dsh-llm'
import type { ContextFormed } from '@hackdevcode/dsh-llm'
declare module '@hackdevcode/dsh-llm/types' {
  interface MessageSourceMap {
    'repeat-tool-reminder': { kind: 'repeat-tool-reminder' } & ContextFormed
  }
}

import type { MessageSource } from '@hackdevcode/dsh-llm'
import type { UserMessage } from '@hackdevcode/dsh-session'
import type { PostToolDecision, ToolExecution, ToolExecutionResult } from '@hackdevcode/dsh-tools'

export const name = 'repeat-tool-reminder'

/**
 * Plugin config, validated by the same-named schemastery schema plus the
 * load-time checks in `apply` (misconfiguration fails loud: an empty
 * `thresholds` list, a non-integer, a value below 2, or a duplicate throws at
 * plugin load, never a silent fall-back). `include`/`exclude`/`restartCountAfter` entries are
 * `*`-wildcard predicates over tool names at call time, not references to
 * registry entries — a pattern matching no currently registered tool is valid
 * (`exclude: [mcp_*]` must stay legal in a deployment that loads no MCP tools).
 */
export interface Config {
  /** Consecutive-repeat counts that trigger a reminder (default `[3, 5, 8]`). */
  thresholds?: number[]
  /** Tool-name patterns to track; empty means every tool is tracked. */
  include?: string[]
  /** Tool-name patterns transparent to the chain (neither count nor reset). */
  exclude?: string[]
  /**
   * Tool-name patterns whose successful calls end the chain without counting,
   * such as waits and job reads that observe changing state, so repeating them
   * or repeating a call between them is not reported. Matched before
   * `include`/`exclude`; a failed call is counted like any other call.
   */
  restartCountAfter?: string[]
  /**
   * Maximum characters of canonical arguments quoted in the DETAILED reminder
   * (default 500). Large payloads (a `write` body, a long command) would
   * otherwise ride into the next request unbounded — precisely in a loop
   * scenario; the cap bounds the reminder, never the detection (the chain key
   * always compares the FULL canonical string).
   */
  argumentsPreviewChars?: number
  /**
   * Consecutive identical calls at which the turn stops, after the reminder that says so; `0` (default) never stops.
   * Must exceed the first threshold when set.
   */
  stopAt?: number
  /**
   * Edit-revert cycles on one file: an `edit` that undoes an earlier edit (its old and new text swapped), or a `write`
   * that brings back content the file had before a different write. `remind` cycles add a reminder; `stop` cycles stop
   * the turn (`0` never stops). Defaults `{ remind: 2, stop: 0 }`.
   */
  editRevert?: LoopLimits
  /**
   * The same tool failing with the same error, whatever its arguments, consecutive across tracked calls; a success
   * ends the run. Defaults `{ remind: 3, stop: 0 }`.
   */
  repeatedErrors?: LoopLimits
  /**
   * Permission presets in which the stops above apply, such as `unattended-safe` for runs nobody watches; empty
   * (default) applies them everywhere. Reminders are given in every preset.
   */
  stopPresets?: string[]
}

/** When a detected loop is reported, and when it stops the turn. */
export interface LoopLimits {
  /** Count that adds a reminder. */
  remind: number
  /** Count that stops the turn at its next step; `0` never stops. */
  stop: number
}

const LoopLimits = (remind: number): z<LoopLimits> => z.object({
  remind: z.number().default(remind),
  stop: z.number().default(0),
})

export const Config: z<Config> = z.object({
  thresholds: z.array(z.number()).default([3, 5, 8]),
  include: z.array(z.string()).default([]),
  exclude: z.array(z.string()).default([]),
  restartCountAfter: z.array(z.string()).default([]),
  argumentsPreviewChars: z.number().default(500),
  stopAt: z.number().default(0),
  editRevert: LoopLimits(2).default({ remind: 2, stop: 0 }),
  repeatedErrors: LoopLimits(3).default({ remind: 3, stop: 0 }),
  stopPresets: z.array(z.string()).default([]),
})

/**
 * The `{kind:'repeat-tool-reminder'}` producer source stamped on every reminder
 * this guard injects — the label is load-bearing (an unlabeled context would
 * render as a user prompt in derived history).
 */
const REMINDER_SOURCE: MessageSource = { kind: 'repeat-tool-reminder' }

/**
 * The gentle first-threshold reminder. Keyed to `thresholds[0]`, not a literal
 * count, so a custom first threshold keeps the gentle-then-detailed escalation.
 */
const GENTLE_REMINDER =
  'You are repeating the exact same tool call with identical arguments. '
  + 'Carefully analyze the previous result before calling again: if the task is '
  + 'not complete, try a different approach or different arguments instead of '
  + 'repeating the call.'

/** The detailed later-threshold reminder naming the tool, the run length, and the canonical arguments. */
function detailedReminder(toolName: string, count: number, canonicalArguments: string): string {
  return 'Repeated tool call detected:\n'
    + `- tool: ${toolName}\n`
    + `- consecutive_calls: ${count}\n`
    + `- arguments: ${canonicalArguments}\n`
    + 'The repeated calls are not making progress. Do not call this tool with '
    + 'these exact arguments again. Inspect the latest result and choose a '
    + 'different action, different arguments, or finish the task if enough '
    + 'evidence has been gathered.'
}

/**
 * Deep key-sort of a parsed-JSON value so two argument objects that differ
 * only in property order canonicalize identically. Arguments reach the guard
 * as the loop's `JSON.parse` output (or its raw-string fallback for malformed
 * argument JSON), so JSON's value domain is the whole input domain — no
 * bigint, cycle, or `undefined` handling exists because no input path can
 * produce them.
 */
function sortJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJsonValue)
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const sorted: Record<string, unknown> = {}
    for (const key of Object.keys(record).sort()) {
      sorted[key] = sortJsonValue(record[key])
    }
    return sorted
  }
  return value
}

/** Canonical string form of a call's arguments: deep key-sort, then stringify. */
function canonicalize(argumentsValue: unknown): string {
  return JSON.stringify(sortJsonValue(argumentsValue))
}

/** Compile one `*`-wildcard pattern to an anchored RegExp (every other regex metacharacter is matched literally). */
function wildcardToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[|\\{}()[\]^$+?.]/g, String.raw`\$&`)
  return new RegExp(`^${escaped.replaceAll('*', '.*')}$`)
}

/**
 * Head-truncate the canonical arguments for quoting in the detailed reminder,
 * marking how much was omitted. Bounds only the model-visible text — the
 * chain key always uses the full canonical string.
 */
function previewArguments(canonical: string, cap: number): string {
  if (canonical.length <= cap) return canonical
  return `${canonical.slice(0, cap)}… (+${canonical.length - cap} more chars)`
}

/**
 * Validate `thresholds` per the fail-loud contract and return them sorted
 * ascending (the escalation rule reads `thresholds[0]` as the gentle tier, so
 * order is normalized here, once).
 */
function validateThresholds(values: number[]): number[] {
  if (values.length === 0) {
    throw new Error('repeat-tool-reminder: `thresholds` must not be empty')
  }
  for (const value of values) {
    if (!Number.isInteger(value) || value < 2) {
      throw new Error(`repeat-tool-reminder: invalid threshold ${value} — every threshold must be an integer >= 2`)
    }
  }
  if (new Set(values).size !== values.length) {
    throw new Error('repeat-tool-reminder: `thresholds` must not contain duplicates')
  }
  return [...values].sort((a, b) => a - b)
}

/** The reminder that a loop stopped the turn, naming why. */
function stoppedReminder(what: string): string {
  return `Stopped: ${what}. This turn ends here so the loop does not continue unattended. `
    + 'When the user replies, explain what you tried, why it kept failing or undoing itself, and what you need from them.'
}

/** Validate one loop limit pair. */
function validateLimits(name: string, limits: LoopLimits): LoopLimits {
  if (!Number.isInteger(limits.remind) || limits.remind < 1) {
    throw /* plain-error: Plugin load-time config validation invariant. */ new Error(
      `repeat-tool-reminder: invalid ${name}.remind ${limits.remind} — must be an integer >= 1`,
    )
  }
  if (!Number.isInteger(limits.stop) || limits.stop < 0 || (limits.stop > 0 && limits.stop < limits.remind)) {
    throw /* plain-error: Plugin load-time config validation invariant. */ new Error(
      `repeat-tool-reminder: invalid ${name}.stop ${limits.stop} — must be 0 or an integer >= remind`,
    )
  }
  return limits
}

/** The path a file tool call names, when it names one. */
function filePath(args: unknown): string | undefined {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return undefined
  const record = args as Record<string, unknown>
  const path = record.file_path ?? record.path
  return typeof path === 'string' && path !== '' ? path : undefined
}

/** One agent's edit history of one file, for revert detection. */
interface FileHistory {
  /** `old\u0000new` of each edit not yet undone. */
  edits: string[]
  /** Contents of recent writes, newest last. */
  writes: string[]
  /** Cycles detected so far. */
  reverts: number
}

/** Most edits and writes remembered per file. */
const HISTORY_LIMIT = 16

/** What one detector reports for a call: nothing, a reminder, or a stop with its note. */
type LoopReport = UserMessage | { readonly stop: string } | undefined

/** One agent's consecutive-repeat chain: the last tracked call's identity key and its run length. */
interface Chain {
  key: string
  count: number
}

/**
 * Install the guard's listeners.
 * @param ctx - plugin context; listeners are scoped to it and disposed with it.
 * @param config - validated {@link Config}; `thresholds` is re-checked fail-loud here.
 */
export function apply(ctx: Context, config: Config): void {
  // schemastery's .default() guarantees the fields are set after validation.
  const thresholds = validateThresholds(config.thresholds as number[])
  const thresholdSet = new Set(thresholds)
  const includePatterns = (config.include as string[]).map(wildcardToRegExp)
  const excludePatterns = (config.exclude as string[]).map(wildcardToRegExp)
  const restartPatterns = (config.restartCountAfter as string[]).map(wildcardToRegExp)
  const argumentsPreviewChars = config.argumentsPreviewChars as number
  if (!Number.isInteger(argumentsPreviewChars) || argumentsPreviewChars < 1) {
    throw new Error(`repeat-tool-reminder: invalid argumentsPreviewChars ${argumentsPreviewChars} — must be an integer >= 1`)
  }

  const stopAt = config.stopAt as number
  if (!Number.isInteger(stopAt) || stopAt < 0 || (stopAt > 0 && stopAt <= (thresholds[0] ?? 0))) {
    throw /* plain-error: Plugin load-time config validation invariant. */ new Error(
      `repeat-tool-reminder: invalid stopAt ${stopAt} — must be 0 or an integer above the first threshold`,
    )
  }
  const editRevert = validateLimits('editRevert', config.editRevert as LoopLimits)
  const repeatedErrors = validateLimits('repeatedErrors', config.repeatedErrors as LoopLimits)

  const chains = new WeakMap<Agent, Chain>()
  const files = new WeakMap<Agent, Map<string, FileHistory>>()
  const errors = new WeakMap<Agent, Chain>()
  /** Agents whose next step a detected loop stops. */
  const stopping = new WeakSet<Agent>()
  const stopPresets = new Set(config.stopPresets as string[])
  /** Whether a loop may stop this agent's turn: always, or only in the listed permission presets. */
  function mayStop(agent: Agent): boolean {
    if (stopPresets.size === 0) return true
    const presets: unknown = ctx.get('permissionPresets')
    const current = isPresetReader(presets) ? presets.current(agent.session) : undefined
    return current !== undefined && stopPresets.has(current)
  }

  const notice = (text: string, summary: string): UserMessage => createUserMessage({
    content: [{ type: 'text', text }],
    source: { ...REMINDER_SOURCE, form: 'notice', summary },
  })

  /** Count an edit-revert cycle for a successful `edit` or `write`; returns the cycle count when this call made one. */
  function revertCount(agent: Agent, exec: ToolExecution): number | undefined {
    const path = filePath(exec.arguments)
    if (path === undefined) return undefined
    const args = exec.arguments as Record<string, unknown>
    const byPath = files.get(agent) ?? new Map<string, FileHistory>()
    files.set(agent, byPath)
    const history = byPath.get(path) ?? { edits: [], writes: [], reverts: 0 }
    byPath.set(path, history)
    let reverted = false
    if (exec.name === 'edit' && typeof args.old_string === 'string' && typeof args.new_string === 'string') {
      const undo = history.edits.indexOf(`${args.new_string}\u0000${args.old_string}`)
      if (undo >= 0) {
        history.edits.splice(undo, 1)
        reverted = true
      } else {
        history.edits.push(`${args.old_string}\u0000${args.new_string}`)
        if (history.edits.length > HISTORY_LIMIT) history.edits.shift()
      }
    } else if (exec.name === 'write' && typeof args.content === 'string') {
      const content = args.content
      reverted = history.writes.length > 0 && history.writes.at(-1) !== content && history.writes.includes(content)
      history.writes.push(content)
      if (history.writes.length > HISTORY_LIMIT) history.writes.shift()
    } else {
      return undefined
    }
    if (!reverted) return undefined
    history.reverts += 1
    return history.reverts
  }

  /** Detect edit-revert cycles and repeated errors for one model-direct call; returns a reminder at a limit. */
  function observeLoops(exec: ToolExecution, result: Readonly<ToolExecutionResult>): LoopReport {
    const agent = exec.agent
    if (agent === undefined || exec.parent !== undefined || !tracked(exec.name)) return undefined
    if (result.isError) {
      const message = result.error.message.slice(0, 300)
      const key = JSON.stringify([exec.name, message])
      const chain = errors.get(agent)
      const count = chain?.key === key ? chain.count + 1 : 1
      errors.set(agent, { key, count })
      const what = `${exec.name} failed ${String(count)} times in a row with the same error: ${message}`
      if (repeatedErrors.stop > 0 && count >= repeatedErrors.stop && mayStop(agent)) {
        stopping.add(agent)
        return { stop: stoppedReminder(what) }
      }
      if (count !== repeatedErrors.remind) return undefined
      return notice(`${what}. Repeating it will fail again: read the error, change the approach, or report what blocks you.`,
        `${exec.name} error × ${String(count)}`)
    }
    errors.delete(agent)
    const reverts = revertCount(agent, exec)
    if (reverts === undefined) return undefined
    const path = filePath(exec.arguments) ?? ''
    const what = `${path} has been changed back to an earlier state ${String(reverts)} times (an edit-revert cycle)`
    if (editRevert.stop > 0 && reverts >= editRevert.stop && mayStop(agent)) {
      stopping.add(agent)
      return { stop: stoppedReminder(what) }
    }
    if (reverts !== editRevert.remind) return undefined
    return notice(`${what}. You are undoing your own changes: decide which version is right and why before editing this file again.`,
      `revert × ${String(reverts)}`)
  }

  /** Whether a tool participates in the chain (untracked calls are transparent: they neither count nor reset). */
  function tracked(toolName: string): boolean {
    if (includePatterns.length > 0 && !includePatterns.some(pattern => pattern.test(toolName))) return false
    return !excludePatterns.some(pattern => pattern.test(toolName))
  }

  /**
   * Advance the calling agent's chain for one model-direct attempt and return
   * the reminder at a configured threshold. Nested executions neither count nor reset.
   * Counting happens here — in post-execute — because denied calls also flow
   * through this waterfall (`ToolRuntime.execute` routes a deny through the
   * same pipeline), and a model hammering a denied call is exactly the loop
   * worth breaking.
   */
  function observe(exec: ToolExecution, result: Readonly<ToolExecutionResult>): LoopReport {
    if (!exec.agent || exec.parent !== undefined) return undefined
    if (!result.isError && restartPatterns.some(pattern => pattern.test(exec.name))) {
      chains.delete(exec.agent)
      return undefined
    }
    if (!tracked(exec.name)) return undefined
    const canonical = canonicalize(exec.arguments)
    const key = JSON.stringify([exec.name, canonical])
    const chain = chains.get(exec.agent)
    const count = chain !== undefined && chain.key === key ? chain.count + 1 : 1
    chains.set(exec.agent, { key, count })
    if (stopAt > 0 && count >= stopAt && mayStop(exec.agent)) {
      stopping.add(exec.agent)
      return { stop: stoppedReminder(`${exec.name} was called ${String(count)} times in a row with identical arguments`) }
    }
    if (!thresholdSet.has(count)) return undefined
    const text = count === thresholds[0]
      ? GENTLE_REMINDER
      : detailedReminder(exec.name, count, previewArguments(canonical, argumentsPreviewChars))
    return notice(text, `${exec.name} × ${String(count)}`)
  }

  // Observe-and-enrich, never veto: count first (state advances regardless of
  // the downstream outcome), DELEGATE so a later listener can still block or
  // replace, then fold the reminder onto whatever came back — additionalContexts
  // rides both decision variants, so a blocked call still gets the nudge.
  ctx.on('tools/post-execute', async (exec, result, next): Promise<PostToolDecision> => {
    // An identical-call report covers a repeated error of the same call, so only one of the two speaks.
    const repeat = observe(exec, result)
    const loop = observeLoops(exec, result)
    const reports = [repeat, repeat === undefined || (loop !== undefined && 'stop' in loop) ? loop : undefined]
    const stop = reports.find((report): report is { stop: string } => report !== undefined && 'stop' in report)
    const reminders = reports.filter((report): report is UserMessage => report !== undefined && !('stop' in report))
    const downstream = await next()
    const withReminders = reminders.length === 0 ? downstream
      : { ...downstream, additionalContexts: [...reminders, ...downstream.additionalContexts ?? []] }
    if (stop === undefined) return withReminders
    // The stop note rides in the result itself: the next step, which would carry added context, is the one refused.
    const block = { type: 'text' as const, text: stop.stop }
    if (withReminders.kind === 'block') return { ...withReminders, feedback: [...withReminders.feedback, block] }
    if (withReminders.value !== undefined) return { ...withReminders, additionalContexts: [notice(stop.stop, 'stopped'), ...withReminders.additionalContexts ?? []] }
    return { ...withReminders, content: [...withReminders.content ?? result.content, block] }
  })

  // A user interjection changes the context; repetition across it is not a
  // loop. Pure reset hook: always delegates (attaching nothing, vetoing
  // nothing).
  // A stop takes effect at the step after the reminder, so the reminder is in the log the user reads.
  ctx.on('agent/pre-step', ({ agent, messages }, next): Promise<PreStepDecision> => {
    if (messages.some(message => message.source.kind === 'user')) {
      chains.delete(agent)
      errors.delete(agent)
      files.delete(agent)
      stopping.delete(agent)
      return next()
    }
    if (stopping.has(agent)) {
      stopping.delete(agent)
      return Promise.resolve({ kind: 'reject' })
    }
    return next()
  })
}

/** Whether an optional service names the permission preset of a Session. */
function isPresetReader(value: unknown): value is { current(session: Agent['session']): string | undefined } {
  return typeof value === 'object' && value !== null && 'current' in value && typeof value.current === 'function'
}
