/**
 * Host-side secret redaction. Before a request leaves for a cloud model provider, every secret in it (API keys, tokens,
 * private keys, and the values of secret-named environment variables) is replaced with a stable placeholder such as
 * `[secret:github-token:1a2b3c4d]`; the session log keeps the original. A tool call whose arguments carry a placeholder
 * gets the real value back before it runs, since tools run on the Host. Telemetry records are redacted the same way.
 * Providers named in `localProviders` receive requests unchanged.
 * @module @hackdevcode/dsh-secret-redaction
 */

import { createHash } from 'node:crypto'
import type { Context } from '@hackdevcode/cordis'
import z from '@hackdevcode/schemastery'
import { replaceUnknownKeys, SECRET_PATTERNS, type GenerateOptions, type UserMessage } from '@hackdevcode/dsh-llm'
import type { PreToolDecision, ToolDispatchExecution, ToolExecutionResult } from '@hackdevcode/dsh-tools'
import type { JsonValue } from '@hackdevcode/dsh-util-values'
import type {} from '@hackdevcode/dsh-session-telemetry'

export const name = 'secret-redaction'
export const inject = ['llm', 'tools']

/** Redaction options. */
export interface Config {
  /** Providers on this machine (such as a local Ollama provider id) whose requests are sent unredacted. */
  localProviders?: string[]
  /**
   * Environment variable name patterns (`*` wildcards) whose values are secrets wherever they appear. Defaults to
   * `*_API_KEY`, `*_TOKEN`, `*_SECRET`, `*_PASSWORD`; values shorter than 12 characters are ignored.
   */
  envNames?: string[]
  /** Fill placeholders in tool call arguments back in before the tool runs. Defaults to true. */
  fillToolArguments?: boolean
}

export const Config: z<Config> = z.object({
  localProviders: z.array(z.string()).default([]),
  envNames: z.array(z.string()).default(['*_API_KEY', '*_TOKEN', '*_SECRET', '*_PASSWORD']),
  fillToolArguments: z.boolean().default(true),
})

/** Fields whose strings were written by a person or a program; identifiers, signatures and image data are in others. */
const WRITTEN: ReadonlySet<string> = new Set([
  'text', 'content', 'contents', 'arguments', 'value', 'output', 'stdout', 'stderr', 'message', 'done', 'result', 'command', 'title', 'summary',
])

const PLACEHOLDER = /\[secret:[a-z-]+:[0-9a-f]{8}\]/gu

/** A string of JSON text, or a number long enough to be a secret. */
const JSON_SCALAR = /"[^"\\]*(?:\\.[^"\\]*)*"|-?\d[\d.eE+-]{10,}/gu
/** Characters before a JSON string that tell which field holds it. */
const FIELD_CHARS = 80

/** Whether a text is a JSON object, array or string. */
function isJsonText(text: string): boolean {
  if (!/^\s*[[{"]/u.test(text)) return false
  try {
    JSON.parse(text)
  } catch (_notJson) {
    // Text that only starts like JSON is redacted as plain text.
    return false
  }
  return true
}

/** Escape a literal for use in a RegExp. */
function literal(text: string): string {
  return text.replace(/[|\\{}()[\]^$+*?.]/gu, String.raw`\$&`)
}

/** Replaces secrets with placeholders and remembers each, so a placeholder can be filled back in. */
export class SecretRedactor {
  private readonly known = new Map<string, string>()
  private readonly literals: { label: string; value: string }[] = []

  /**
   * @param secrets - exact secret values to redact wherever they appear, with their labels.
   */
  constructor(secrets: readonly { readonly label: string; readonly value: string }[] = []) {
    // Longer values first, so one secret containing another is replaced whole.
    this.literals = [...secrets].sort((a, b) => b.value.length - a.value.length)
  }

  /** The placeholder of one secret: its label and the start of its SHA-256, the same every time. */
  private placeholder(label: string, value: string): string {
    const token = `[secret:${label}:${createHash('sha256').update(value).digest('hex').slice(0, 8)}]`
    this.known.set(token, value)
    return token
  }

  /** Replace every secret in the strings of JSON text, read without their escapes, so that the text stays JSON. */
  private redactJson(text: string, written: boolean): string {
    const redacted = text.replace(JSON_SCALAR, (scalar, at: number) => {
      const plain = scalar.startsWith('"') ? JSON.parse(scalar) as string : scalar
      const safe = this.redactText(plain, written, text.slice(Math.max(0, at - FIELD_CHARS), at))
      return safe === plain ? scalar : JSON.stringify(safe)
    })
    // A private key split over several strings shows only in the whole; hiding it matters more than valid JSON.
    return this.redactKnown(redacted)
  }

  /** Replace the exact values this redactor was given and the shapes of known services. */
  private redactKnown(text: string): string {
    let result = text
    for (const { label, value } of this.literals) {
      if (result.includes(value)) result = result.replace(new RegExp(literal(value), 'gu'), () => this.placeholder(label, value))
    }
    for (const { label, pattern } of SECRET_PATTERNS) result = result.replace(pattern, match => this.placeholder(label, match))
    return result
  }

  /**
   * Replace every secret in a text. JSON text stays JSON.
   * @param text - any text.
   * @param written - whether a person or program wrote it; then words that look like a key of an unknown service count too.
   * @param context - what stood before the text, such as the name of the field that holds it.
   * @returns the text with placeholders, or the same string when it holds no secret.
   */
  redactText(text: string, written: boolean = true, context: string = ''): string {
    if (isJsonText(text)) return this.redactJson(text, written)
    const result = this.redactKnown(text)
    return written ? replaceUnknownKeys(result, key => this.placeholder('key', key), context) : result
  }

  /**
   * Replace every secret in the strings of a JSON-like value, copying only what changes.
   * @param value - the value.
   * @param written - whether a plain string in it is something written, not an identifier or signature of the protocol.
   * @returns the same value when nothing changed, otherwise a redacted copy.
   */
  redact<T>(value: T, written: boolean = true): T {
    if (typeof value === 'string') return this.redactText(value, written) as T
    if (Array.isArray(value)) {
      const items: unknown[] = value.map(item => this.redact<unknown>(item, written))
      return items.some((item, index) => item !== value[index]) ? items as T : value
    }
    if (value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
      const entries = Object.entries(value).map(([key, item]) => [key, this.redact(item, WRITTEN.has(key))] as const)
      const record = value as Record<string, unknown>
      return entries.some(([key, item]) => item !== record[key]) ? Object.fromEntries(entries) as T : value
    }
    return value
  }

  /**
   * Put the real values back for every placeholder this redactor made.
   * @param value - a JSON value, such as tool call arguments.
   * @returns the same value when it holds no known placeholder, otherwise a filled copy.
   */
  fill(value: JsonValue): JsonValue {
    if (typeof value === 'string') {
      return value.includes('[secret:') ? value.replace(PLACEHOLDER, token => this.known.get(token) ?? token) : value
    }
    if (Array.isArray(value)) {
      const items = value.map(item => this.fill(item))
      return items.some((item, index) => item !== value[index]) ? items : value
    }
    if (value !== null && typeof value === 'object') {
      const entries = Object.entries(value).map(([key, item]) => [key, this.fill(item)] as const)
      return entries.some(([key, item]) => item !== value[key]) ? Object.fromEntries(entries) : value
    }
    return value
  }
}

/**
 * The values of environment variables whose names match the patterns, as labelled secrets.
 * @param env - the environment.
 * @param names - name patterns with `*` wildcards.
 * @returns each matching value of at least 12 characters, labelled by its variable name.
 */
export function environmentSecrets(env: NodeJS.ProcessEnv, names: readonly string[]): { label: string; value: string }[] {
  const patterns = names.map(pattern => new RegExp(`^${pattern.split('*').map(literal).join('.*')}$`, 'u'))
  return Object.entries(env).flatMap(([key, value]) =>
    value !== undefined && value.length >= 12 && patterns.some(pattern => pattern.test(key))
      ? [{ label: key.toLowerCase().replaceAll('_', '-'), value }] : [])
}

/**
 * Redact outbound model requests and telemetry, and fill tool arguments back in.
 * @param ctx - plugin context.
 * @param config - redaction options.
 */
export function apply(ctx: Context, config: Config): void {
  const redactor = new SecretRedactor(environmentSecrets(process.env, config.envNames ?? []))
  const local = new Set(config.localProviders ?? [])

  ctx.on('llm/outbound', (_options, next): GenerateOptions => {
    const outbound = next()
    if (local.has(outbound.provider)) return outbound
    const messages = redactor.redact(outbound.messages)
    const system = outbound.system === undefined ? undefined : redactor.redact(outbound.system)
    if (messages === outbound.messages && system === outbound.system) return outbound
    return { ...outbound, messages, ...system === undefined ? {} : { system } }
  })

  if (config.fillToolArguments !== false) {
    ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
      const decision = await next()
      if (decision.kind !== 'allow' && decision.kind !== 'ask') return decision
      const base = (decision.updatedArguments ?? exec.arguments) as JsonValue
      const filled = redactor.fill(base)
      if (filled === base || typeof filled !== 'object' || filled === null || Array.isArray(filled)) return decision
      return { ...decision, updatedArguments: filled }
    })
  }

  const redactResult = (result: ToolExecutionResult): ToolExecutionResult => {
    const content = redactor.redact(result.content)
    const meta = result.meta === undefined ? undefined : redactor.redact(result.meta)
    const additionalContexts = result.additionalContexts === undefined
      ? undefined
      : redactor.redact(result.additionalContexts)
    if (result.isError) {
      const error = redactor.redact(result.error)
      if (content === result.content && meta === result.meta
        && additionalContexts === result.additionalContexts && error === result.error) return result
      return {
        ...result,
        content,
        error,
        ...meta === undefined ? {} : { meta },
        ...additionalContexts === undefined ? {} : { additionalContexts },
      }
    }
    const value = redactor.redact(result.value)
    if (value === result.value && content === result.content && meta === result.meta
      && additionalContexts === result.additionalContexts) return result
    return {
      ...result,
      value,
      content,
      ...meta === undefined ? {} : { meta },
      ...additionalContexts === undefined ? {} : { additionalContexts },
    }
  }

  // Rehydration hands a tool the real secret, so deferred context is redacted
  // as it is attached; the final result is scrubbed once all tool and policy
  // projections finish.
  ctx.on('tools/execute', async (exec, next): Promise<ToolExecutionResult> => {
    const deferring = exec as ToolDispatchExecution & { deferContext?: (context: UserMessage) => void }
    if (deferring.deferContext !== undefined) {
      const deferContext = deferring.deferContext.bind(exec)
      deferring.deferContext = (context: UserMessage): void => { deferContext(redactor.redact(context)) }
    }
    return next()
  })

  // Scrub the complete final outcome after post-execute policy and content
  // finalization. Sanitizing here does not trigger the output renderer again
  // with rehydrated arguments, which could otherwise reintroduce the secret.
  ctx.on('tools/sanitize-result', async (_exec, _result, next): Promise<ToolExecutionResult> =>
    redactResult(await next()))

  ctx.on('session-telemetry/record', (_record, next) => redactor.redact(next()))
}
