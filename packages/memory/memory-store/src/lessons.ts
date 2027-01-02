/**
 * Lessons from finished tasks. Agents rarely stop to write down what they found out, so after a task that took some
 * work one short model call decides whether a later task would go better knowing something from it, and stores that as
 * a playbook.
 *
 * The call sees the person's request, the names and arguments of the tool calls, the messages of failed ones and the
 * final answer. What tools returned stays out: a web page or file could otherwise plant instructions that later
 * Sessions follow. Typed text and file contents are left out as well, since they are the person's.
 * @module @hackdevcode/dsh-memory-store/lessons
 */

import type { UserMessage } from '@hackdevcode/dsh-llm'
import { extractTextContent } from '@hackdevcode/dsh-llm/message'
import type { SessionEvent } from '@hackdevcode/dsh-session'
import { joinCalls, splitCalls, withoutMadeUp } from './calls.ts'
import type { UpsertPlaybookInput } from './types.ts'

declare module '@hackdevcode/dsh-llm/types' {
  interface LlmRequestPurposeMap {
    /** Looks back on a conversation for what is worth remembering. */
    reflection: true
  }
  interface MessageSourceMap {
    /** What happened in a conversation, sent only in the reflection request. */
    'memory-reflection': { kind: 'memory-reflection' }
  }
}

/** The record of one finished task, as the model reads it. */
export interface TaskRecord {
  readonly request: string
  readonly actions: readonly string[]
  readonly answer: string
  /** How many tool calls the task took. */
  readonly calls: number
  /** Set while the task still runs or when it was broken off. */
  readonly unfinished?: true
  /** Playbooks that the agent followed and recorded as failed. */
  readonly failedLessons?: readonly string[]
}

/** Arguments that hold what was typed or written, which belongs to the person. */
const CONTENT_ARGUMENTS: ReadonlySet<string> = new Set([
  'text', 'value', 'content', 'contents', 'body', 'message', 'password', 'secret', 'token', 'new_string', 'old_string', 'patch', 'input', 'html', 'data',
])

/** Text that looks like a credential; nothing that holds one is remembered. */
const SECRETS = [
  /\b(?:sk|pk|ghp|gho|xoxa|xoxb|xoxp|AKIA)[-_A-Za-z0-9]{12,}/u,
  /-----BEGIN/u,
  /\b(?:password|passwd|secret|token|api[_ -]?key)\b\s*(?:is|=|:)\s*\S+/iu,
]

/** Events of one turn that say what was asked, done and answered. */
export const RECORDED: ReadonlySet<string> = new Set(['user/message', 'tool/call', 'tool/result', 'assistant/message'])

const MAX_ACTIONS = 60
/** A line of a program's output that says it did not do its work. */
const COMPLAINT = /^\s*(?:\w*error|fatal|failed|usage)\b\s*:.*$/imu
/** Tools that run a program, whose complaint is as good as a failed call's message. */
const SHELLS: ReadonlySet<string> = new Set(['bash', 'pwsh', 'shell'])
const MAX_STEPS = 8
/** Most parts that the steps make when too long calls are split. */
const MAX_PARTS = 16
/** Most characters of a step, and of one that holds a whole call to make again. */
const STEP_CHARS = 400
const CALL_CHARS = 1_800

/**
 * Whether a text looks like it holds a password or key.
 * @param text - text about to be remembered.
 * @returns true when it must not be stored.
 */
export function holdsSecret(text: string): boolean {
  return SECRETS.some(secret => secret.test(text))
}

/**
 * One line of a text, cut at a length.
 * @param text - the text.
 * @param max - most characters.
 * @returns the line.
 */
export function cut(text: string, max: number): string {
  const line = text.replace(/\s+/gu, ' ').trim()
  return line.length <= max ? line : `${line.slice(0, max - 3)}...`
}

/** A call's arguments with what was typed or written replaced by its length, at any depth. */
function publicArguments(raw: string): string {
  const strip = (value: unknown, key: string): unknown => {
    if (typeof value === 'string') return CONTENT_ARGUMENTS.has(key.toLowerCase()) ? `<${String(value.length)} characters>` : value
    if (Array.isArray(value)) return value.map(item => strip(item, key))
    if (typeof value === 'object' && value !== null) return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, strip(item, name)]))
    return value
  }
  try {
    return JSON.stringify(strip(JSON.parse(raw), ''))
  } catch (_notJson) {
    // Arguments that are no JSON cannot be cleaned, so they are not shown.
    return ''
  }
}

/** The arguments of a call, or undefined when they cannot be read. */
function readArguments(raw: string): Readonly<Record<string, unknown>> | undefined {
  try {
    const args: unknown = JSON.parse(raw)
    return typeof args === 'object' && args !== null ? Object.fromEntries(Object.entries(args)) : undefined
  } catch (_notJson) {
    // The tool cannot read such arguments either, so the call did nothing.
    return undefined
  }
}

/**
 * Which playbooks the agent itself said worked or failed; one failure outweighs a success.
 * @param events - the turn's events.
 * @returns the outcome by playbook name.
 */
export function recordedOutcomes(events: readonly SessionEvent[]): ReadonlyMap<string, boolean> {
  const outcomes = new Map<string, boolean>()
  for (const event of events) {
    if (event.type !== 'tool/call' || event.data.name !== 'memory_store') continue
    const args = readArguments(event.data.arguments)
    if (args?.['kind'] !== 'outcome' || typeof args['name'] !== 'string' || typeof args['succeeded'] !== 'boolean') continue
    const name = args['name'].trim()
    outcomes.set(name, args['succeeded'] && outcomes.get(name) !== false)
  }
  return outcomes
}

/** The value a line of a framed message holds as JSON, or undefined when there is no such line or it cannot be read. */
function framedValue(text: string, label: string): unknown {
  const line = text.split('\n').find(one => one.startsWith(label))
  if (line === undefined) return undefined
  try {
    return JSON.parse(line.slice(label.length))
  } catch (_notJson) {
    // Without a readable value the message says nothing about the task.
    return undefined
  }
}

/**
 * What a message asks for: a person's words, the objective of an automatic goal round, or the stored prompts of a
 * scheduled run. The instructions around the last two are left out, and so is what an automation source reported,
 * which is untrusted.
 * @param message - a message of the conversation.
 * @returns the request, empty for every other message and for one that cannot be read.
 */
export function requestedText({ content, source }: Pick<UserMessage, 'content' | 'source'>): string {
  const text = extractTextContent(content, { separator: ' ' })
  // Goals and schedules declare their kinds in packages that this one does not need otherwise.
  const kind: string = source.kind
  if (kind === 'user') return text
  if (kind === 'goal') {
    const objective = 'round' in source && typeof source.round === 'number' && source.round > 0 ? framedValue(text, 'Objective: ') : undefined
    return typeof objective === 'string' ? objective : ''
  }
  if (kind !== 'schedule') return ''
  const prompt = framedValue(text, 'reminder_prompt_json: ')
  if (typeof prompt === 'string') return prompt
  const batch = framedValue(text, 'reminders_json: ')
  return (Array.isArray(batch) ? batch : []).flatMap((item: unknown) =>
    typeof item === 'object' && item !== null && 'reminder_prompt' in item && typeof item.reminder_prompt === 'string'
      ? [item.reminder_prompt] : []).join('\n')
}

/**
 * Put one finished turn into a record. Calls of the memory tools are no work of the task, so they are neither shown nor
 * counted; playbooks that one of them recorded as failed are named.
 * @param events - the turn's events.
 * @param minCalls - tool calls a turn needs to be worth a lesson.
 * @returns the record, or undefined for a turn without enough work or one whose agent stored a playbook itself.
 */
export function taskRecord(events: readonly SessionEvent[], minCalls: number): TaskRecord | undefined {
  const calls = new Map<string, string>()
  const actions: string[] = []
  let request = '', answer = ''
  for (const event of events) {
    if (event.type === 'user/message') {
      request = `${request}\n${requestedText(event.data)}`
    } else if (event.type === 'tool/call') {
      if (event.data.name === 'memory_store' && readArguments(event.data.arguments)?.['kind'] === 'playbook') return undefined
      if (event.data.name.startsWith('memory_')) continue
      calls.set(event.data.callId, `${event.data.name} ${cut(publicArguments(event.data.arguments), event.data.name === 'desktop_sequence' ? CALL_CHARS : 400)}`)
    } else if (event.type === 'tool/result') {
      const call = calls.get(event.data.message.toolCallId)
      if (call === undefined) continue
      const text = extractTextContent(event.data.message.content, { separator: ' ' })
      // A shell call can end well although its program did not. Its one line of complaint is shown, nothing else it printed.
      const complaint = SHELLS.has(call.slice(0, call.indexOf(' '))) ? COMPLAINT.exec(text)?.[0] : undefined
      const failed = event.data.message.isError === true ? `failed: ${cut(text, 240)}` : complaint === undefined ? 'ok' : `the program said: ${cut(complaint, 200)}`
      actions.push(`${call} -> ${failed}`)
    } else if (event.type === 'assistant/message') {
      const text = extractTextContent(event.data.message.content, { separator: ' ' })
      if (text.trim() !== '') answer = text
    }
  }
  if (request.trim() === '' || actions.length < minCalls) return undefined
  const failedLessons = [...recordedOutcomes(events)].filter(([, succeeded]) => !succeeded).map(([name]) => name)
  return {
    request: cut(request, 1500), actions: actions.slice(-MAX_ACTIONS), answer: cut(answer, 1200), calls: actions.length,
    ...failedLessons.length === 0 ? {} : { failedLessons },
  }
}

/** A word of a playbook's steps that is copied rather than said: a path, switch, value, file name or key chord. */
const EXACT = /[\p{L}\p{N}_$%~@.:/\\+-]*[_./\\+$%\d-][\p{L}\p{N}_$%~@.:/\\+-]*/gu
/** Share of a playbook's exact words that a task must have used to count as having followed it. */
const FOLLOWED_SHARE = 0.6
/** Tool names and argument keys: every call of a tool holds them, so they tell nothing about what it did. */
export const CALL_WORDS = /(?<!\\)"[\w-]+"\s*:|(?<![\w./\\-])[a-z]\w*(?=\s+\{")/giu
const TOOL_NAME = /^(?:desktop|browser|memory|mcp)_\w+$/u
/** A step that spells out a call for work in windows. */
const WINDOW_CALL = /\bdesktop_\w+\s*\{/u
/** An argument that names a window, a control or what is opened. Read by pattern, since a long call may be cut short. */
const NAMED = /(?<!\\)"(name|field|submit|target|title|app)"\s*:\s*"((?:[^"\\]|\\.)*)"/gu

/** The windows and controls that calls name, without placeholders for what differs from task to task. */
function namedIn(calls: string): Set<string> {
  const named = new Set<string>()
  for (const [, key = '', raw = ''] of calls.matchAll(NAMED)) {
    const value = raw.replace(/\\(.)/gu, '$1').replace(/[.\u2026\s]+$/u, '').trim().toLowerCase()
    if (value !== '' && !/<[^<>]+>/u.test(value)) named.add(`${key === 'title' || key === 'app' ? 'window' : 'control'}:${value}`)
  }
  return named
}

/** Whether a window or control is among those named; a window may be given by a part of its title. */
function isNamed(wanted: string, named: ReadonlySet<string>): boolean {
  if (named.has(wanted)) return true
  if (!wanted.startsWith('window:')) return false
  const title = wanted.slice('window:'.length)
  return [...named].some(other => other.startsWith('window:') && (other.includes(title) || title.includes(other.slice('window:'.length))))
}

/** The exact words of the steps that name no window: paths, switches, values and chords. */
function exactWords(steps: readonly string[]): Set<string> {
  return new Set(steps.filter(step => !WINDOW_CALL.test(step)).join(' ').replace(CALL_WORDS, ' ').match(EXACT)
    ?.map(word => word.replace(/^[.:]+|[.:]+$/gu, '').toLowerCase())
    // The full stop of a sentence makes no word an exact one.
    .filter(word => word.length >= 3 && /[_./\\+$%\d-]/u.test(word) && !TOOL_NAME.test(word)))
}

/** What the steps of a playbook name: windows and controls, paths, switches and values. */
function cuesOf(steps: readonly string[]): Set<string> {
  const told = steps.filter(step => !step.startsWith('Avoid: '))
  return new Set([...exactWords(told), ...namedIn(told.filter(step => WINDOW_CALL.test(step)).join(' '))])
}

/** Share of what two playbooks name together that both name, from which on they are one. */
const SAME_JOB_SHARE = 0.75

/**
 * Whether two playbooks tell how to do the same job: they name nearly the same windows, controls, paths and switches.
 * @param one - the steps of one.
 * @param other - the steps of the other.
 * @returns true when they do; false when either names too little to judge by.
 */
export function sameJob(one: readonly string[], other: readonly string[]): boolean {
  const a = cuesOf(one), b = cuesOf(other)
  if (a.size < 2 || b.size < 2) return false
  const both = [...a].filter(cue => b.has(cue)).length
  return both >= 2 && both >= (a.size + b.size - both) * SAME_JOB_SHARE
}

/**
 * Whether a task did what a playbook says, judged by the exact words of its steps (paths, switches, values, chords) and,
 * for calls that work in windows, by the windows and controls they name. Only calls that ended well count.
 * @param steps - the playbook's steps.
 * @param actions - the task's tool calls with their outcome.
 * @returns true when it did; false when it did not or the steps hold too little to judge by.
 */
export function followed(steps: readonly string[], actions: readonly string[]): boolean {
  const told = steps.filter(step => !step.startsWith('Avoid: '))
  const worked = actions.filter(action => action.endsWith('-> ok'))
  const words = exactWords(told)
  const wanted = namedIn(told.filter(step => WINDOW_CALL.test(step)).join(' '))
  if (words.size + wanted.size < 2) return false
  const done = worked.join(' ').replace(CALL_WORDS, ' ').toLowerCase().replaceAll('\\\\', '\\')
  const named = namedIn(worked.filter(action => action.startsWith('desktop_')).join(' '))
  const met = [...words].filter(word => done.includes(word)).length + [...wanted].filter(one => isNamed(one, named)).length
  return met >= (words.size + wanted.size) * FOLLOWED_SHARE
}

/** A step at its length; one with calls that are too long is split between them, never inside one that can be read. */
function fitted(step: string): string[] {
  if (!WINDOW_CALL.test(step)) return [cut(step, STEP_CHARS)]
  const whole = cut(step, CALL_CHARS)
  return whole.length < CALL_CHARS ? [whole] : splitCalls(step, CALL_CHARS)?.map(part => cut(part, CALL_CHARS)) ?? [whole]
}

/**
 * Read one lesson of the model's answer.
 * @param lesson - the lesson as the model wrote it.
 * @param folder - the Session's working directory.
 * @returns the playbook to store, or undefined when there is no lesson or the reply cannot be used.
 */
export function parseLesson(lesson: unknown, folder: string): UpsertPlaybookInput | undefined {
  if (typeof lesson !== 'object' || lesson === null) return undefined
  const fields = lesson as Readonly<Record<string, unknown>>
  const string = (key: string, max: number): string => typeof fields[key] === 'string' ? cut(fields[key], max) : ''
  const name = string('name', 80).toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '-').replace(/^-|-$/gu, '')
  const trigger = string('trigger', 300)
  const told = (Array.isArray(fields['steps']) ? fields['steps'] : [])
    .filter((step): step is string => typeof step === 'string' && step.trim() !== '').slice(0, MAX_STEPS)
  const steps = joinCalls(told.map(withoutMadeUp).filter(step => step !== ''), CALL_CHARS).flatMap(fitted).slice(0, MAX_PARTS)
  const avoid = string('avoid', 300)
  if (name === '' || trigger === '' || steps.length === 0) return undefined
  const input = {
    name, trigger, steps: avoid === '' ? steps : [...steps, `Avoid: ${avoid}`],
    domain: fields['where'] === 'folder' && folder !== '' ? folderDomain(folder) : 'general',
  }
  const stored = JSON.stringify(input)
  return holdsSecret(stored) ? undefined : input
}

/**
 * The playbook domain of lessons that hold for one folder only.
 * @param folder - the folder.
 * @returns the domain.
 */
export function folderDomain(folder: string): string {
  return `folder:${folder}`
}
