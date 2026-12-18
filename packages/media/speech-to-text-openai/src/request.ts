/** OpenAI-compatible `/audio/transcriptions` multipart request builder and SpeechFailureCode classifier. */
import { z } from 'zod'
import type { SpeechFailureCode } from '@hackdevcode/dsh-experimental-speech-to-text/types'

/** Classified result of one OpenAI-compatible transcription call. */
export type CloudAttemptOutcome =
  | { readonly kind: 'text'; readonly text: string; readonly language?: string; readonly durationSeconds?: number }
  | { readonly kind: 'failed'; readonly code: SpeechFailureCode; readonly diagnostic: string }

/** Request parameters sent to an OpenAI-compatible `/audio/transcriptions` endpoint. */
export interface CloudTranscriptionRequest {
  readonly endpoint: string
  readonly apiKey: string
  readonly model: string
  readonly audio: Uint8Array
  readonly language: string
  readonly initialPrompt?: string
  readonly timeoutMs: number
  readonly maxResponseBytes: number
  readonly fetchFn?: typeof fetch
}

const MESSAGE_LIMIT = 200

const responseSchema = z.object({
  text: z.string(),
  language: z.string().optional(),
  duration: z.number().nonnegative().optional(),
})

const errorSchema = z.object({
  error: z.object({
    message: z.string().optional(),
    type: z.string().optional(),
    code: z.string().optional(),
  }),
})

class ResponseTooLargeError extends /* plain-error: Private sentinel caught locally and mapped to CloudAttemptOutcome. */ Error {}

/**
 * Normalize an OpenAI/Whisper language name or code (e.g. `english`, `nepali`, `hindi`, `en`, `ne`, `hi`)
 * to a lowercase ISO-639-1 code when recognized.
 * @param raw - raw language string returned by `verbose_json`.
 * @returns normalized language code or `undefined`.
 */
export function normalizeCloudLanguage(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined
  const lower = raw.trim().toLowerCase()
  if (lower.length === 0 || lower === 'auto') return undefined
  const fullNames: Readonly<Record<string, string>> = {
    english: 'en',
    nepali: 'ne',
    hindi: 'hi',
    urdu: 'ur',
    bengali: 'bn',
    tamil: 'ta',
    telugu: 'te',
    marathi: 'mr',
    gujarati: 'gu',
    kannada: 'kn',
    malayalam: 'ml',
    punjabi: 'pa',
    sinhala: 'si',
    chinese: 'zh',
    japanese: 'ja',
    korean: 'ko',
    spanish: 'es',
    french: 'fr',
    german: 'de',
    arabic: 'ar',
    portuguese: 'pt',
    russian: 'ru',
    italian: 'it',
  }
  return fullNames[lower] ?? lower
}

/**
 * Map an OpenAI-compatible HTTP status and optional error body onto the shared {@link SpeechFailureCode} taxonomy.
 * @param status - HTTP response status code.
 * @param errorType - optional `error.type` string from JSON body.
 * @param errorCode - optional `error.code` string from JSON body.
 * @returns classified failure code used for user guidance and automatic fallback.
 */
export function mapHttpStatusToFailureCode(status: number, errorType?: string, errorCode?: string): SpeechFailureCode {
  if (status === 401 || status === 403) return 'api-key-invalid'
  if (status === 402) return 'quota-exceeded'
  if (status === 429) {
    if (errorType === 'insufficient_quota' || errorCode === 'insufficient_quota') return 'quota-exceeded'
    return 'rate-limited'
  }
  if (status === 400 || status === 413 || status === 415 || status === 422) return 'invalid-audio'
  if (status === 408 || status === 504) return 'timeout'
  if (status === 404 || status === 502 || status === 503) return 'service-unavailable'
  return 'service-error'
}

/**
 * Build a `FormData` multipart payload conforming to the OpenAI `/audio/transcriptions` contract.
 * Omits `language` when set to `auto` so the cloud model auto-detects spoken language.
 * @param input - WAV bytes, model id, language hint, and optional vocabulary prompt.
 * @returns multipart `FormData` body.
 */
export function buildTranscriptionFormData(input: {
  readonly audio: Uint8Array
  readonly model: string
  readonly language: string
  readonly initialPrompt?: string
}): FormData {
  const form = new FormData()
  const copy = new Uint8Array(input.audio.byteLength)
  copy.set(input.audio)
  form.append('file', new Blob([copy], { type: 'audio/wav' }), 'audio.wav')
  form.append('model', input.model)
  form.append('response_format', 'verbose_json')
  if (input.language !== 'auto' && input.language.trim().length > 0) {
    form.append('language', input.language.trim())
  }
  const prompt = input.initialPrompt?.trim()
  if (prompt && prompt.length > 0) {
    form.append('prompt', prompt)
  }
  return form
}

async function readBoundedText(response: Response, limit: number): Promise<string> {
  const chunks: Uint8Array[] = []
  let total = 0
  for await (const chunk of response.body ?? []) {
    total += chunk.byteLength
    if (total > limit) throw new ResponseTooLargeError(`Response exceeds ${String(limit)} bytes`)
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function describeTransportError(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  const cause = error.cause instanceof Error ? error.cause.message : undefined
  return cause === undefined ? error.message : `${error.message} (${cause})`
}

/**
 * Submit one multipart transcription request to an OpenAI-compatible endpoint and classify every outcome.
 * Caller aborts propagate unchanged; timeouts, transport failures, and HTTP errors map to {@link SpeechFailureCode}.
 * @param request - endpoint, Bearer token, model, audio, language, optional prompt, and limits.
 * @param signal - caller cancellation signal.
 * @returns classified cloud transcription outcome.
 */
export async function attemptCloudTranscription(
  request: CloudTranscriptionRequest,
  signal: AbortSignal,
): Promise<CloudAttemptOutcome> {
  const timeout = AbortSignal.timeout(request.timeoutMs)
  const combined = AbortSignal.any([signal, timeout])
  const fetchFn = request.fetchFn ?? globalThis.fetch
  const form = buildTranscriptionFormData({
    audio: request.audio,
    model: request.model,
    language: request.language,
    ...request.initialPrompt === undefined ? {} : { initialPrompt: request.initialPrompt },
  })

  const classifyAbortOrTransport = (error: unknown): CloudAttemptOutcome => {
    signal.throwIfAborted()
    if (timeout.aborted) {
      return { kind: 'failed', code: 'timeout', diagnostic: `No response within ${String(request.timeoutMs)} ms` }
    }
    return { kind: 'failed', code: 'service-unavailable', diagnostic: `Request failed: ${describeTransportError(error)}` }
  }

  let response: Response
  try {
    response = await fetchFn(request.endpoint, {
      method: 'POST',
      headers: { authorization: `Bearer ${request.apiKey}` },
      body: form,
      redirect: 'error',
      signal: combined,
    })
  } catch (error) {
    return classifyAbortOrTransport(error)
  }

  let bodyText: string
  try {
    bodyText = await readBoundedText(response, request.maxResponseBytes)
  } catch (error) {
    if (error instanceof ResponseTooLargeError) {
      return { kind: 'failed', code: 'service-error', diagnostic: error.message }
    }
    return classifyAbortOrTransport(error)
  }

  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(bodyText)
  } catch (_invalidJson) {
    // Non-JSON responses (such as HTML proxy error pages) degrade cleanly to HTTP status classification.
    parsedJson = undefined
  }

  if (response.status >= 200 && response.status < 300) {
    const parsed = responseSchema.safeParse(parsedJson)
    if (!parsed.success) {
      return { kind: 'failed', code: 'service-error', diagnostic: 'Cloud transcription response was malformed' }
    }
    const language = normalizeCloudLanguage(parsed.data.language)
    return {
      kind: 'text',
      text: parsed.data.text.trim(),
      ...language === undefined ? {} : { language },
      ...parsed.data.duration === undefined ? {} : { durationSeconds: parsed.data.duration },
    }
  }

  const errParsed = errorSchema.safeParse(parsedJson)
  const errObj = errParsed.success ? errParsed.data.error : undefined
  const code = mapHttpStatusToFailureCode(response.status, errObj?.type, errObj?.code)
  const detail = errObj?.message ? `: ${errObj.message.slice(0, MESSAGE_LIMIT)}` : ''
  return { kind: 'failed', code, diagnostic: `HTTP ${String(response.status)}${detail}` }
}
