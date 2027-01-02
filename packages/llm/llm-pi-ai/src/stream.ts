/**
 * pi-ai assistant event translation into the Harness streaming protocol.
 *
 * pi-ai tool-call arguments are parsed objects while the Harness keeps their
 * raw JSON representation. pi-ai also reports failures as terminal stream
 * events, which this module maps into Harness finish chunks.
 *
 * @module dsh-llm-pi-ai/stream
 */

import { brandString } from '@hackdevcode/dsh-brand'
import { CONTEXT_WINDOW_EXCEEDED_CODE, EMPTY_RESPONSE_CODE, isContextWindowExceededError, isQuotaExceededError, LlmError, QUOTA_EXCEEDED_CODE, redactSecrets } from '@hackdevcode/dsh-llm'
import type { BuiltinLlmFailureCode, FinishReason, LlmFailure, ProviderRequestId, StreamChunk, TokenUsage, ToolCallId } from '@hackdevcode/dsh-llm'
import { isContextOverflow } from '@earendil-works/pi-ai/utils/overflow'
import type { AssistantMessage, AssistantMessageEvent, ProviderResponse, Usage as PiUsage } from '@earendil-works/pi-ai'
import { toPiReplayState } from './replay.ts'

/**
 * Map pi-ai usage (reasoning folded into output by pi-ai).
 * @param usage - cumulative usage from the terminal pi-ai event.
 * @returns harness counts with pi-ai's exact total; cache fields appear only
 *   when non-zero (pi-ai reports zeros, not absence).
 */
export function mapUsage(usage: PiUsage): TokenUsage {
  return {
    inputTokens: usage.input,
    outputTokens: usage.output,
    totalTokens: usage.totalTokens,
    ...usage.cacheRead > 0 ? { cacheReadTokens: usage.cacheRead } : {},
    ...usage.cacheWrite > 0 ? { cacheWriteTokens: usage.cacheWrite } : {},
  }
}

// pi-ai's SDK-backed providers render an HTTP failure as `<status> <body>`
// (Anthropic and OpenAI SDK `APIError`, pi-messages `<status> <statusText>: …`).
// The body can quote another hop's status, such as a gateway 500 that embeds its
// upstream's 401, so when a message leads with a status the status rules read
// only that status; other wordings scan the whole message.
const LEADING_HTTP_STATUS = /^[45]\d\d\b/

/**
 * Read a failure that never produced an HTTP status from its wording.
 * pi-ai flattens the caught error to text (`withCauseDetail(error)` appends the
 * `cause` message and code), so a dropped connection or an expired deadline
 * reaches this module only as words.
 * @param message - pi-ai's rendered error text.
 * @returns the transport-level code the wording names, when it names one.
 */
function transportCode(message: string): Extract<BuiltinLlmFailureCode, 'TIMEOUT' | 'TRANSPORT'> | undefined {
  // The provider was never reached, for example because a big upload fills the line: that is an outage to wait out,
  // not a slow answer, although the wording says timeout.
  if (/connect timeout|connection timed? ?out|\b(?:UND_ERR_CONNECT_TIMEOUT|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|ENOTFOUND|EAI_AGAIN)\b/i.test(message)) return 'TRANSPORT'
  if (/\btime(?:d)?\s*out\b|timeout/i.test(message)) return 'TIMEOUT'
  // A stream truncated before the provider's terminal event: each pi-ai provider
  // throws its own wording when the wire closes mid-response without a terminal
  // event (`… stream ended before message_stop`, `… before a terminal response
  // event`, `… ended without a terminal event`, `Stream ended without
  // finish_reason`). The connection dropped mid-response, so this is a transport
  // truncation, not a model-level error.
  if (/stream ended (?:before|without)\b/i.test(message)) return 'TRANSPORT'
  if (/\b(?:network|connection|socket|fetch)\b|\bECONN[A-Z]+\b/i.test(message)
    || /\b(?:other side closed|HTTP2 request did not get a response|WebSocket closed unexpectedly)\b/i.test(message)
    // undici renders a mid-stream socket drop as `terminated`; Node's stream
    // layer says `Premature close`.
    || /\bterminated\b|premature close/i.test(message)) {
    return 'TRANSPORT'
  }
  return undefined
}

/**
 * Classify one pi-ai failure.
 * @param message - pi-ai's rendered error text.
 * @param status - the HTTP status of the response that failed the call, when
 *   pi-ai reported one; without it the status rules read the text.
 * @param rawStopReason - the provider's terminal stream reason, when available.
 * @returns the harness failure code.
 */
function classifyPiAiError(message: string, status?: number, rawStopReason?: string): BuiltinLlmFailureCode {
  // Not every protocol leads its text with the status: `openai-responses`
  // renders `<provider> API error (<status>): <body>` and Gemini renders the
  // JSON body alone, so a reported status replaces the scan of quoted bodies.
  const statusSource = status === undefined ? LEADING_HTTP_STATUS.exec(message)?.[0] ?? message : String(status)
  if (/\b(?:401|403)\b/.test(statusSource)) return 'AUTH'
  // Some providers answer a bad key with HTTP 400 and wording only (Gemini: "API key not valid").
  if (/api[ _]?key (?:not valid|is invalid)|invalid api[ _]?key|API_KEY_INVALID/i.test(message)) return 'AUTH'
  if (isQuotaExceededError(message)) return QUOTA_EXCEEDED_CODE
  if (/\b429\b/.test(statusSource) || /rate.?limit/i.test(message)) return 'RATE_LIMIT'
  // A rejected request body (gateway or provider size cap): resending the
  // same request cannot succeed, so it is invalid, not transient.
  if (/\b413\b/.test(statusSource) || /failed to buffer the request body:\s*length limit exceeded|payload too large|request body too large/i.test(message)) return 'INVALID_REQUEST'
  if (/\b400\b/.test(statusSource) || /invalid.?request/i.test(message)) return 'INVALID_REQUEST'
  if (/\b5\d\d\b/.test(statusSource)) return 'SERVER'
  // pi-ai renders this gateway wording with or without its error code, depending on the stream event that carried it.
  if (status === undefined && /upstream.?sse.?stream.?failed/i.test(message)) return 'TRANSPORT'
  // Gemini ends a generation with this stop for a transient failure on its side, which pi-ai
  // retries. `MALFORMED_FUNCTION_CALL` reports invalid model output and keeps `PI_AI_ERROR`.
  if (status === undefined && rawStopReason === 'MALFORMED_RESPONSE') return 'SERVER'
  // pi-ai gives the same Gemini stop this wording when OpenRouter relays it as a completed turn without visible output.
  if (status === undefined && /returned an empty response/i.test(message)) return EMPTY_RESPONSE_CODE
  if (status === undefined && /^Throttling error:/i.test(message)) return 'RATE_LIMIT'
  // Claude 5.6 and later end a generation that cannot match a strict schema with this stop; the request is valid.
  if (status === undefined && /schema_enforcement_failed/i.test(message)) return 'SERVER'
  return transportCode(message) ?? 'PI_AI_ERROR'
}

/**
 * The error response that failed the call, when the last reported response is one.
 *
 * pi-ai reports a response before it may send the request again inside the same
 * call (the Anthropic thread and strict-tool fallbacks). A resend that then
 * fails without any response leaves the earlier status as the last one
 * reported, so a transport or timeout wording that does not name that status
 * is read as the later failure.
 * @param message - pi-ai's rendered error text.
 * @param response - the last response pi-ai reported for the call.
 * @returns the response to classify by, or `undefined` to classify by text.
 */
function failedResponse(message: string, response: ProviderResponse | undefined): ProviderResponse | undefined {
  if (response === undefined || !(response.status >= 400)) return undefined
  if (transportCode(message) !== undefined && !new RegExp(`\\b${String(response.status)}\\b`).test(message)) return undefined
  return response
}

/**
 * Read the provider-requested retry delay the way pi-ai's own retry does:
 * `retry-after-ms` in milliseconds, then `retry-after` in seconds or as an HTTP date.
 * @param headers - response headers with lowercase names.
 * @returns a positive finite delay in milliseconds, when the response names one.
 */
function retryAfterMs(headers: Readonly<Record<string, string>>): number | undefined {
  const milliseconds = Number.parseFloat(headers['retry-after-ms'] ?? '')
  if (Number.isFinite(milliseconds)) return milliseconds > 0 ? milliseconds : undefined
  const retryAfter = headers['retry-after']
  if (retryAfter === undefined) return undefined
  const seconds = Number.parseFloat(retryAfter)
  const delay = Number.isNaN(seconds) ? Date.parse(retryAfter) - Date.now() : seconds * 1000
  return Number.isFinite(delay) && delay > 0 ? delay : undefined
}

/**
 * The HTTP facts of a failure, taken from the last response pi-ai reported.
 * A successful response whose stream then failed contributes its request
 * identifier only; an error response contributes its status and retry delay too.
 * @param message - pi-ai's rendered error text.
 * @param response - the last response pi-ai reported for the call.
 * @returns the `LlmFailure` fields the response supports.
 */
function responseFacts(
  message: string,
  response: ProviderResponse | undefined,
): Pick<LlmFailure, 'status' | 'providerRetryAfterMs' | 'requestId'> {
  if (response === undefined) return {}
  const failed = failedResponse(message, response)
  // An error response the text contradicts belongs to an earlier request of this call.
  if (failed === undefined && response.status >= 400) return {}
  const headers = Object.fromEntries(Object.entries(response.headers).map(([name, value]) => [name.toLowerCase(), value]))
  // Anthropic names the request `request-id`, OpenAI-compatible endpoints `x-request-id`, Bedrock `x-amzn-requestid`.
  const requestId = headers['request-id'] ?? headers['x-request-id'] ?? headers['x-amzn-requestid']
  const delay = failed === undefined ? undefined : retryAfterMs(headers)
  return {
    ...failed === undefined ? {} : { status: failed.status },
    ...delay === undefined ? {} : { providerRetryAfterMs: delay },
    ...requestId === undefined || requestId.length === 0 ? {} : { requestId: brandString<ProviderRequestId>(requestId) },
  }
}

/** A status, alone or as `<provider> API error (<status>)`, followed by nothing but a JSON body. */
const STATUS_AND_JSON = /^(?:[^{]{0,80}\(([45]\d\d)\)|([45]\d\d))?:?\s*(\{[\s\S]*\})\s*$/u

/** Wordings for a model that no retry brings back. */
const MODEL_GONE = /\bmodel\b[\s\S]*\b(?:deprecated|retired|isn't included|is not included|no longer (?:available|supported))\b/iu

/**
 * Say plainly that a model is retired or not in the person's plan, and what to do; no retry helps with that. Other
 * errors keep their whole body, which names the upstream and helps to find the cause.
 * @param raw - pi-ai's rendered error text.
 * @returns the sentence inside the JSON body with its status and the next step, or the text unchanged for other errors.
 */
export function modelGoneError(raw: string): string {
  const match = STATUS_AND_JSON.exec(raw)
  if (match === null) return raw
  let body: unknown
  try {
    body = JSON.parse(match[3] ?? '')
  } catch (_notJsonAfterAll) {
    return raw
  }
  const field = (value: unknown, key: string): unknown => typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined
  const error = field(body, 'error')
  const said = [field(error, 'message'), field(body, 'message'), error].find(value => typeof value === 'string' && value.trim() !== '')
  if (typeof said !== 'string') return raw
  if (!MODEL_GONE.test(said)) return raw
  const status = match[1] ?? match[2]
  return `${said.trim()}${status === undefined ? '' : ` (HTTP ${status})`} Choose another model in the model menu.`
}

/**
 * Map a terminal pi-ai event to the harness finish reason.
 * @param message - the assistant message carried by the `done` or `error` event.
 * @param contextWindow - resolved catalog capacity for usage-based overflow detection.
 * @param response - the last HTTP response pi-ai reported for the call. An error
 *   response supplies the status the failure is classified by, with its retry
 *   delay and request identifier; without one the error text is classified.
 * @param secrets - credential values to scrub from provider-echoed error text.
 * @returns the mapped harness reason. Recognized error text, `stop` usage above
 *   `contextWindow`, and zero-output `length` usage that fills the window map
 *   to `CONTEXT_WINDOW_EXCEEDED`; a `stop` with no content blocks maps to an
 *   `EMPTY_RESPONSE` error, while terminal `pending` and `deferred` states map
 *   to non-retryable `PI_AI_ERROR` failures.
 */
export function mapStopReason(
  message: AssistantMessage,
  contextWindow?: number,
  response?: ProviderResponse,
  secrets: readonly string[] = [],
): FinishReason {
  const piAiOverflow = isContextOverflow(message, contextWindow)
  const harnessOverflow = message.stopReason === 'error'
    && message.errorMessage !== undefined
    && isContextWindowExceededError(message.errorMessage)
  if (piAiOverflow || harnessOverflow) {
    return {
      kind: 'error',
      failure: {
        message: redactSecrets(message.errorMessage ?? `pi-ai detected context overflow for model "${message.model}"`, secrets),
        code: CONTEXT_WINDOW_EXCEEDED_CODE,
        ...message.errorMessage === undefined ? {} : responseFacts(message.errorMessage, response),
      },
    }
  }

  switch (message.stopReason) {
    case 'stop':
      // A terminal stop that produced no content blocks is a degenerate
      // provider completion, not a successful (empty) assistant message.
      if (message.content.length === 0) {
        return {
          kind: 'error',
          failure: {
            message: `model "${message.model}" returned a completed response with no content`,
            code: EMPTY_RESPONSE_CODE,
          },
        }
      }
      return { kind: 'stop' }
    case 'length': return { kind: 'max-tokens' }
    case 'toolUse': return { kind: 'tool-calls' }
    case 'pending': return {
      kind: 'error',
      failure: { message: `pi-ai stream for model "${message.model}" ended pending`, code: 'PI_AI_ERROR' satisfies BuiltinLlmFailureCode },
    }
    case 'deferred': return {
      kind: 'error',
      failure: { message: `pi-ai deferred response for model "${message.model}" is not supported`, code: 'PI_AI_ERROR' satisfies BuiltinLlmFailureCode },
    }
    case 'aborted': return {
      kind: 'aborted',
      failure: { message: redactSecrets(message.errorMessage ?? 'pi-ai stream aborted', secrets), code: 'ABORTED' satisfies BuiltinLlmFailureCode },
    }
    case 'error': {
      const raw = message.errorMessage ?? 'pi-ai stream error'
      // Ollama's wording names the registry path, not what to do about it.
      const text = NO_TOOL_SUPPORT.test(raw)
        ? `${raw}. Hack Dev Code needs a model that can call tools: choose one whose Ollama page lists "tools" (for example qwen3, llama3.1, mistral-nemo or gpt-oss) in Settings, Models.`
        : modelGoneError(raw)
      return {
        kind: 'error',
        failure: {
          message: redactSecrets(text, secrets),
          code: classifyPiAiError(raw, failedResponse(raw, response)?.status, message.rawStopReason),
          ...responseFacts(raw, response),
        },
      }
    }
  }
}

/**
 * Remove reasoning that a model wrote into its answer as a leading `<think>...</think>` section, which R1-style and
 * Qwen3 models do when served through Ollama, LM Studio, vLLM or Together without a separate reasoning field. Left
 * in, it is shown as the answer and sent back on every later request.
 * @param text - the completed text block.
 * @returns the text after the reasoning section, or the text unchanged when it has none.
 */
export function withoutInlineThinking(text: string): string {
  const match = /^\s*<think>[\s\S]*?<\/think>\s*/u.exec(text)
  return match === null ? text : text.slice(match[0].length)
}

/** A tool call a model wrote into its answer as text. */
export interface InlineToolCall {
  name: string
  /** The arguments as JSON text. */
  arguments: string
}

/** One JSON value that may be a tool call: `{"name": ..., "arguments"|"parameters": {...}}`, or an OpenAI-style `{"function": {...}}`. */
function asInlineCall(value: unknown, tools: ReadonlySet<string>): InlineToolCall | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  const inner = typeof record['function'] === 'object' && record['function'] !== null ? record['function'] as Record<string, unknown> : record
  const name = inner['name']
  if (typeof name !== 'string' || !tools.has(name)) return undefined
  let args: unknown = inner['arguments'] ?? inner['parameters'] ?? {}
  if (typeof args === 'string') {
    try { args = JSON.parse(args) } catch { return undefined }
  }
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return undefined
  return { name, arguments: JSON.stringify(args) }
}

/** Every tool call in one JSON text: an object, or an array of them. All entries must be calls, or none counts. */
function parseInlineCalls(json: string, tools: ReadonlySet<string>): InlineToolCall[] | undefined {
  let value: unknown
  try { value = JSON.parse(json) } catch { return undefined }
  const entries = Array.isArray(value) ? value as unknown[] : [value]
  if (entries.length === 0) return undefined
  const calls = entries.map(entry => asInlineCall(entry, tools))
  return calls.every((call): call is InlineToolCall => call !== undefined) ? calls : undefined
}

/** Gemma's string delimiter in its own tool-call syntax. */
const GEMMA_QUOTE = '<|"|>'

/** Read one standard JSON string literal (`"..."`) starting at `start`, supporting escapes. */
function readJsonString(src: string, start: number): { value: string; end: number } | undefined {
  if (src[start] !== '"') return undefined
  for (let i = start + 1; i < src.length; i += 1) {
    const ch = src[i]
    if (ch === '\\') {
      i += 1
      continue
    }
    if (ch === '"') {
      let parsed: unknown
      try { parsed = JSON.parse(src.slice(start, i + 1)) } catch { return undefined }
      return typeof parsed === 'string' ? { value: parsed, end: i + 1 } : undefined
    }
  }
  return undefined
}

/**
 * Read one value of Gemma's tool-call syntax: a `<|"|>`-delimited string, a standard JSON `"..."` string, an object
 * with bare keys, a list, or a bare number, `true`, `false` or `null`.
 * @param src - the text.
 * @param start - where the value begins.
 * @returns the value and the index after it, or undefined when the text is not that syntax.
 */
function readGemmaValue(src: string, start: number): { value: unknown; end: number } | undefined {
  let i = start
  while (/\s/u.test(src[i] ?? '')) i += 1
  if (src.startsWith(GEMMA_QUOTE, i)) {
    const close = src.indexOf(GEMMA_QUOTE, i + GEMMA_QUOTE.length)
    return close < 0 ? undefined : { value: src.slice(i + GEMMA_QUOTE.length, close), end: close + GEMMA_QUOTE.length }
  }
  if (src[i] === '"') return readJsonString(src, i)
  if (src[i] === '{' || src[i] === '[') {
    const isObject = src[i] === '{'
    const closer = isObject ? '}' : ']'
    const record: Record<string, unknown> = {}
    const list: unknown[] = []
    i += 1
    for (;;) {
      while (/[\s,]/u.test(src[i] ?? '')) i += 1
      if (src[i] === closer) return { value: isObject ? record : list, end: i + 1 }
      if (i >= src.length) return undefined
      if (isObject) {
        const key = /^([A-Za-z_][\w-]*)\s*:/u.exec(src.slice(i))
        if (key === null) return undefined
        const item = readGemmaValue(src, i + key[0].length)
        if (item === undefined) return undefined
        record[key[1] ?? ''] = item.value
        i = item.end
      } else {
        const item = readGemmaValue(src, i)
        if (item === undefined) return undefined
        list.push(item.value)
        i = item.end
      }
    }
  }
  const bare = /^(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)(?=[\s,}\]]|$)/u.exec(src.slice(i))
  if (bare === null) return undefined
  const value: unknown = JSON.parse(bare[1] ?? 'null')
  return { value, end: i + (bare[1] ?? '').length }
}

/**
 * Tool calls written in Gemma's own syntax, `call:name{key:<|"|>text<|"|>,count:2}`, with or without the `call:`
 * prefix and the `<|tool_call>` … `<tool_call|>` wrapper, which Gemma models served through Ollama leave in their
 * answer when the server does not parse them.
 * @param text - the answer text.
 * @param tools - names of the offered tools.
 * @returns the text without the calls and the calls, or undefined when it holds none.
 */
export function recoverGemmaToolCalls(text: string, tools: ReadonlySet<string>): { text: string; calls: InlineToolCall[] } | undefined {
  const calls: InlineToolCall[] = []
  let rest = ''
  let from = 0
  const opener = /(?:<\|tool_call>\s*)?(?:call:)?([A-Za-z_][\w.-]*)\{/gu
  for (let match = opener.exec(text); match !== null; match = opener.exec(text)) {
    const name = match[1] ?? ''
    if (!tools.has(name)) continue
    const args = readGemmaValue(text, match.index + match[0].length - 1)
    if (args === undefined || typeof args.value !== 'object' || args.value === null || Array.isArray(args.value)) continue
    calls.push({ name, arguments: JSON.stringify(args.value) })
    const closing = /^\s*<tool_call\|>/u.exec(text.slice(args.end))
    rest += text.slice(from, match.index)
    from = args.end + (closing?.[0].length ?? 0)
    opener.lastIndex = from
  }
  return calls.length === 0 ? undefined : { text: (rest + text.slice(from)).trim(), calls }
}

/**
 * Find tool calls a model wrote into its answer instead of sending them as tool calls. Models served locally
 * (through Ollama, LM Studio, llama.cpp or vLLM) do this when their chat template is not applied: Qwen and Hermes
 * write `<tool_call>{...}</tool_call>`, Llama 3.1 writes `<|python_tag|>{...}`, Mistral writes `[TOOL_CALLS] [...]`,
 * Gemma writes `call:name{key:<|"|>text<|"|>}`,
 * and many write a lone JSON object, sometimes in a code fence. Left as text, the agent stops with a JSON blob for an
 * answer. A call counts only when it names a tool that was offered and its arguments are a JSON object, so prose
 * that merely shows JSON stays prose.
 * @param text - the completed answer text.
 * @param tools - names of the tools offered in the request.
 * @returns the text without the calls and the calls found, or undefined when the text holds none.
 */
export function recoverInlineToolCalls(text: string, tools: ReadonlySet<string>): { text: string; calls: InlineToolCall[] } | undefined {
  if (tools.size === 0 || !/[{[]/u.test(text)) return undefined
  const gemma = recoverGemmaToolCalls(text, tools)
  if (gemma !== undefined) return gemma
  const calls: InlineToolCall[] = []
  // Tagged calls: each tag holds one call or a list; everything outside the tags stays as text.
  let rest = text.replace(/<tool_call>\s*([\s\S]*?)\s*(?:<\/tool_call>|$)/gu, (whole, body: string) => {
    const found = parseInlineCalls(body, tools)
    if (found === undefined) return whole
    calls.push(...found)
    return ''
  })
  if (calls.length > 0) return { text: rest.trim(), calls }
  const marked = /^([\s\S]*?)(?:<\|python_tag\|>|\[TOOL_CALLS\])\s*([\s\S]+?)\s*(?:<\|eom_id\|>|<\|eot_id\|>|<\/s>)?\s*$/u.exec(text)
  if (marked !== null) {
    const found = parseInlineCalls(marked[2] ?? '', tools)
    if (found !== undefined) return { text: (marked[1] ?? '').trim(), calls: found }
  }
  // The whole answer is one JSON value, bare or in a code fence.
  rest = text.trim()
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n```$/u.exec(rest)
  const body = fenced === null ? rest : (fenced[1] ?? '').trim()
  if (!/^[{[]/u.test(body)) return undefined
  const found = parseInlineCalls(body, tools)
  return found === undefined ? undefined : { text: '', calls: found }
}

/** Ollama's refusal when a model without tool support is sent tool definitions. */
const NO_TOOL_SUPPORT = /does not support tools/iu

const THINK_OPEN = '<think>'
const THINK_CLOSE = '</think>'
const TOOL_CALL_OPEN = '<tool_call>'
const TOOL_CALL_CLOSE = '</tool_call>'

/** Longest suffix of `text` that is a proper prefix of `tag` (0 to `tag.length - 1`). */
function suffixPrefixLength(text: string, tag: string): number {
  const max = Math.min(text.length, tag.length - 1)
  for (let len = max; len > 0; len -= 1) {
    if (text.endsWith(tag.slice(0, len))) return len
  }
  return 0
}

/**
 * Incremental delta filter for one streamed text block: routes a leading `<think>...</think>` section into its own
 * `reasoning` block and suppresses inline `<tool_call>...</tool_call>` blocks from visible `text-delta` chunks when
 * inline tool-call recovery is enabled, handling tags split across arbitrary chunk boundaries.
 */
class TextBlockFilter {
  private state: 'leading' | 'thinking' | 'after-think' | 'text' | 'in-tool-call' = 'leading'
  private pending = ''
  private toolCallBody = ''
  private reasoningIndex: number | undefined
  private reasoningText = ''
  private textIndex: number | undefined
  private unclosedThinking = false
  extractedReasoning = false

  constructor(
    private readonly allocateIndex: () => number,
    private readonly inlineTools: ReadonlySet<string> | undefined,
  ) {}

  private emitText(out: StreamChunk[], text: string): void {
    if (text.length === 0) return
    if (this.textIndex === undefined) {
      this.textIndex = this.allocateIndex()
      out.push({ type: 'block-start', index: this.textIndex, blockType: 'text' })
    }
    out.push({ type: 'text-delta', index: this.textIndex, text })
  }

  private emitReasoning(out: StreamChunk[], text: string): void {
    if (text.length === 0 || this.reasoningIndex === undefined) return
    this.reasoningText += text
    out.push({ type: 'reasoning-delta', index: this.reasoningIndex, text })
  }

  push(delta: string): StreamChunk[] {
    const out: StreamChunk[] = []
    if (delta.length === 0) return out
    this.pending += delta
    while (this.pending.length > 0) {
      if (this.state === 'leading') {
        const ws = /^\s*/u.exec(this.pending)?.[0] ?? ''
        const after = this.pending.slice(ws.length)
        if (after.length === 0) break
        if (after.startsWith(THINK_OPEN)) {
          this.pending = after.slice(THINK_OPEN.length)
          this.reasoningIndex = this.allocateIndex()
          this.extractedReasoning = true
          out.push({ type: 'block-start', index: this.reasoningIndex, blockType: 'reasoning' })
          this.state = 'thinking'
          continue
        }
        if (THINK_OPEN.startsWith(after)) break
        this.state = 'text'
        continue
      }
      if (this.state === 'thinking') {
        const close = this.pending.indexOf(THINK_CLOSE)
        if (close >= 0) {
          this.emitReasoning(out, this.pending.slice(0, close))
          if (this.reasoningIndex !== undefined) {
            out.push({ type: 'block-end', index: this.reasoningIndex, block: { type: 'reasoning', text: this.reasoningText } })
          }
          this.pending = this.pending.slice(close + THINK_CLOSE.length)
          this.state = 'after-think'
          continue
        }
        const hold = suffixPrefixLength(this.pending, THINK_CLOSE)
        const safeLen = this.pending.length - hold
        if (safeLen > 0) {
          this.emitReasoning(out, this.pending.slice(0, safeLen))
          this.pending = this.pending.slice(safeLen)
        }
        break
      }
      if (this.state === 'after-think') {
        this.pending = this.pending.replace(/^\s+/u, '')
        if (this.pending.length === 0) break
        this.state = 'text'
        continue
      }
      if (this.state === 'text') {
        if (this.inlineTools === undefined) {
          this.emitText(out, this.pending)
          this.pending = ''
          break
        }
        const open = this.pending.indexOf(TOOL_CALL_OPEN)
        if (open >= 0) {
          this.emitText(out, this.pending.slice(0, open))
          this.pending = this.pending.slice(open + TOOL_CALL_OPEN.length)
          this.toolCallBody = ''
          this.state = 'in-tool-call'
          continue
        }
        const hold = suffixPrefixLength(this.pending, TOOL_CALL_OPEN)
        const safeLen = this.pending.length - hold
        if (safeLen > 0) {
          this.emitText(out, this.pending.slice(0, safeLen))
          this.pending = this.pending.slice(safeLen)
        }
        break
      }
      const close = this.pending.indexOf(TOOL_CALL_CLOSE)
      if (close >= 0) {
        const body = this.toolCallBody + this.pending.slice(0, close)
        this.toolCallBody = ''
        this.pending = this.pending.slice(close + TOOL_CALL_CLOSE.length)
        if (this.inlineTools === undefined || parseInlineCalls(body, this.inlineTools) === undefined) {
          this.emitText(out, `${TOOL_CALL_OPEN}${body}${TOOL_CALL_CLOSE}`)
        }
        this.state = 'text'
        continue
      }
      const hold = suffixPrefixLength(this.pending, TOOL_CALL_CLOSE)
      const safeLen = this.pending.length - hold
      if (safeLen > 0) {
        this.toolCallBody += this.pending.slice(0, safeLen)
        this.pending = this.pending.slice(safeLen)
      }
      break
    }
    return out
  }

  finish(content: string): { chunks: StreamChunk[]; calls: InlineToolCall[] } {
    const out: StreamChunk[] = []
    if (this.state === 'thinking') {
      this.unclosedThinking = true
      this.emitReasoning(out, this.pending)
      this.pending = ''
      if (this.reasoningIndex !== undefined) {
        out.push({ type: 'block-end', index: this.reasoningIndex, block: { type: 'reasoning', text: this.reasoningText } })
      }
    } else if (this.state === 'leading' || this.state === 'text') {
      if (this.pending.length > 0) {
        this.emitText(out, this.pending)
        this.pending = ''
      }
    } else if (this.state === 'in-tool-call') {
      const body = this.toolCallBody + this.pending
      this.toolCallBody = ''
      this.pending = ''
      if (this.inlineTools === undefined || parseInlineCalls(body, this.inlineTools) === undefined) {
        this.emitText(out, `${TOOL_CALL_OPEN}${body}`)
      }
    }
    const answer = this.unclosedThinking ? '' : withoutInlineThinking(content)
    const inline = this.inlineTools === undefined ? undefined : recoverInlineToolCalls(answer, this.inlineTools)
    const finalText = inline === undefined ? answer : inline.text
    if (this.textIndex !== undefined) {
      out.push({ type: 'block-end', index: this.textIndex, block: { type: 'text', text: finalText } })
    } else if (this.reasoningIndex === undefined || finalText.length > 0) {
      this.textIndex = this.allocateIndex()
      out.push({ type: 'block-start', index: this.textIndex, blockType: 'text' })
      out.push({ type: 'block-end', index: this.textIndex, block: { type: 'text', text: finalText } })
    }
    return { chunks: out, calls: inline?.calls ?? [] }
  }
}

/**
 * Translate the pi-ai event stream into StreamChunks. pi-ai never throws
 * mid-stream — failures arrive as `error` events, which become error/aborted
 * `finish` chunks (the harness protocol's other error-delivery style).
 * @param events - one assistant turn's pi-ai event stream.
 * @param contextWindow - resolved catalog capacity for usage-based overflow detection.
 * @param callerSignal - caller cancellation state; an aborted caller makes any
 *   in-band terminal error an aborted finish.
 * @param requestedModel - request model identity recorded for durable replay.
 * @param prefixDigest - request-context digest recorded for durable replay.
 * @param lastResponse - reads the last HTTP response pi-ai reported for this
 *   call when the stream ends in an error; see {@link mapStopReason}.
 * @param inlineTools - names of the offered tools, for a locally served model: tool calls it wrote into its answer
 *   as text become real tool calls (see {@link recoverInlineToolCalls}). Omitted for hosted providers.
 * @param secrets - credential values to scrub from provider-echoed error text.
 * @returns the harness chunks, ending with `usage` then `finish`; throws
 *   `LlmError` (`STREAM_CLOSED`) if the source ends without a terminal event. A
 *   tool call whose completed arguments are invalid keeps the text the model sent,
 *   for the tool runtime to repair or answer. Length-limited output retains its
 *   terminal reason so the assembler can discard incomplete calls.
 */
export async function* toStreamChunks(
  events: AsyncIterable<AssistantMessageEvent>,
  contextWindow?: number,
  callerSignal?: AbortSignal,
  requestedModel?: string,
  prefixDigest?: string,
  lastResponse?: () => ProviderResponse | undefined,
  inlineTools?: ReadonlySet<string>,
  secrets: readonly string[] = [],
): AsyncGenerator<StreamChunk> {
  // Output block indices start at 0 and stay contiguous even when a text block splits out an inline reasoning block.
  let nextIndex = 0
  const allocateIndex = (): number => nextIndex++
  const blockIndices = new Map<number, number>()
  const indexFor = (contentIndex: number): number => {
    let mapped = blockIndices.get(contentIndex)
    if (mapped === undefined) {
      mapped = allocateIndex()
      blockIndices.set(contentIndex, mapped)
    }
    return mapped
  }
  const textFilters = new Map<number, TextBlockFilter>()
  const filterFor = (contentIndex: number): TextBlockFilter => {
    let filter = textFilters.get(contentIndex)
    if (filter === undefined) {
      filter = new TextBlockFilter(allocateIndex, inlineTools)
      textFilters.set(contentIndex, filter)
    }
    return filter
  }
  const toolIds = new Map<number, { id: string; name: string }>()
  // Argument text as streamed, kept for a call whose JSON pi-ai could not parse.
  const rawArguments = new Map<number, string>()
  // Tool calls recovered from answer text, emitted as blocks after the last block the model sent.
  const recovered: InlineToolCall[] = []
  let extractedReasoning = false

  for await (const event of events) {
    switch (event.type) {
      case 'start':
        break
      case 'text_start':
        textFilters.set(event.contentIndex, new TextBlockFilter(allocateIndex, inlineTools))
        break
      case 'text_delta': {
        const filter = filterFor(event.contentIndex)
        for (const chunk of filter.push(event.delta)) yield chunk
        if (filter.extractedReasoning) extractedReasoning = true
        break
      }
      case 'text_end': {
        const filter = filterFor(event.contentIndex)
        const finished = filter.finish(event.content)
        if (filter.extractedReasoning) extractedReasoning = true
        recovered.push(...finished.calls)
        for (const chunk of finished.chunks) yield chunk
        break
      }
      case 'thinking_start':
        yield { type: 'block-start', index: indexFor(event.contentIndex), blockType: 'reasoning' }
        break
      case 'thinking_delta':
        yield { type: 'reasoning-delta', index: indexFor(event.contentIndex), text: event.delta }
        break
      case 'thinking_end':
        yield { type: 'block-end', index: indexFor(event.contentIndex), block: { type: 'reasoning', text: event.content } }
        break
      case 'toolcall_start': {
        // The id/name live on the partial's content at this index.
        const partial = event.partial.content[event.contentIndex]
        const id = partial?.type === 'toolCall' ? partial.id : ''
        const name = partial?.type === 'toolCall' ? partial.name : ''
        toolIds.set(event.contentIndex, { id, name })
        yield { type: 'block-start', index: indexFor(event.contentIndex), blockType: 'tool-call' }
        break
      }
      case 'toolcall_delta': {
        rawArguments.set(event.contentIndex, (rawArguments.get(event.contentIndex) ?? '') + event.delta)
        const known = toolIds.get(event.contentIndex)
        yield {
          type: 'tool-call-delta',
          index: indexFor(event.contentIndex),
          id: brandString<ToolCallId>(known?.id ?? ''),
          ...known?.name !== undefined && known.name.length > 0 ? { name: known.name } : {},
          argumentsDelta: event.delta,
        }
        break
      }
      case 'toolcall_end': {
        const index = indexFor(event.contentIndex)
        if (event.toolCall.argumentsError !== undefined) {
          // The call keeps the text the model sent: the tool runtime repairs common damage or answers with an error
          // the model can act on, instead of the whole step failing over one malformed call.
          yield {
            type: 'block-end',
            index,
            block: {
              type: 'tool-call',
              id: brandString<ToolCallId>(event.toolCall.id),
              name: event.toolCall.name,
              // pi-ai appends the authoritative text it received, which can differ from the streamed deltas.
              arguments: /\n\nReceived arguments:\n([\s\S]*)$/u.exec(event.toolCall.argumentsError)?.[1] ?? rawArguments.get(event.contentIndex) ?? '',
            },
          }
          break
        }
        yield {
          type: 'block-end',
          index,
          block: {
            type: 'tool-call',
            id: brandString<ToolCallId>(event.toolCall.id),
            name: event.toolCall.name,
            // pi-ai hands back the PARSED arguments; the harness vocabulary
            // keeps the raw string.
            arguments: JSON.stringify(event.toolCall.arguments),
          },
        }
        break
      }
      case 'done': {
        // Calls the model sent properly win; text that also looks like a call is then only text.
        const inline = event.message.stopReason === 'stop' && toolIds.size === 0 ? recovered : []
        for (const call of inline) {
          const index = allocateIndex()
          const id = brandString<ToolCallId>(`inline_${String(index)}_${Date.now().toString(36)}`)
          yield { type: 'block-start', index, blockType: 'tool-call' }
          yield { type: 'block-end', index, block: { type: 'tool-call', id, name: call.name, arguments: call.arguments } }
        }
        yield { type: 'usage', usage: mapUsage(event.message.usage) }
        if (inline.length > 0) {
          // No replay state: the provider message holds the calls as text, which would not match the blocks above.
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
          return
        }
        if (extractedReasoning) {
          // No replay state: the provider message kept inline reasoning inside its text block, not as a separate block.
          yield { type: 'finish', reason: mapStopReason(event.message, contextWindow, lastResponse?.(), secrets) }
          return
        }
        yield {
          type: 'finish',
          reason: mapStopReason(event.message, contextWindow, lastResponse?.(), secrets),
          replayState: toPiReplayState(event.message, requestedModel, prefixDigest),
        }
        return
      }
      case 'error':
        // In-stream error delivery (pi-ai's style) → error finish chunk
        // (the harness's other sanctioned error path besides throwing).
        yield { type: 'usage', usage: mapUsage(event.error.usage) }
        yield {
          type: 'finish',
          reason: mapStopReason(
            callerSignal?.aborted ? { ...event.error, stopReason: 'aborted' } : event.error,
            contextWindow,
            lastResponse?.(),
            secrets,
          ),
        }
        return
      // no default: AssistantMessageEvent is pi-ai's closed union; a new
      // event type should fail compilation here via tsc's exhaustiveness
      // when one is added (switch covers all current variants).
    }
  }
  throw new LlmError('pi-ai event stream ended without done/error', 'STREAM_CLOSED')
}
