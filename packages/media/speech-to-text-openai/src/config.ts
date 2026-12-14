/** Configuration for opt-in OpenAI-compatible cloud speech recognition. */
import type { Volatile } from '@hackdevcode/cordis'
import z from '@hackdevcode/schemastery'

/** Live settings selecting an existing OpenAI-compatible provider, model, and request bounds. */
export interface Config {
  /** Registration id exposed on `ctx.speechToText`. */
  providerId: string
  /** Provider route configured in Settings -> Models (e.g. `openai`, `groq`, or a custom gateway). */
  llmProvider: Volatile<string>
  /** Transcription model id (e.g. `gpt-4o-transcribe`, `whisper-1`, `whisper-large-v3-turbo`). */
  model: Volatile<string>
  /** Optional explicit API base URL; omitted resolves from the chosen Settings -> Models provider. */
  baseURL: Volatile<string | undefined>
  /** Optional credential reference override; omitted reads the chosen provider's existing credential ref. */
  apiKeyEnv: Volatile<string | undefined>
  /** Request timeout in milliseconds. */
  timeoutMs: number
  /** Maximum accepted recording length in seconds. */
  maxDurationSeconds: number
  /** Maximum accepted WAV payload bytes (default 25 MiB). */
  maxAudioBytes: number
  /** Maximum retained HTTP response body bytes. */
  maxResponseBytes: number
}

/** Validated configuration schema for `@hackdevcode/dsh-speech-to-text-openai`. */
export const Config = z.object({
  providerId: z.string().min(1).default('openai-compatible-speech')
    .description('Registered speech provider id.'),
  llmProvider: z.string().min(1).default('openai').volatile()
    .description('Provider route configured in Settings -> Models whose credentials and base URL are reused (audio leaves the machine).'),
  model: z.string().min(1).default('gpt-4o-transcribe').volatile()
    .description('Transcription model id sent to /audio/transcriptions (for example gpt-4o-transcribe, whisper-1, or whisper-large-v3-turbo).'),
  baseURL: z.union([z.string().pattern(/^https?:\/\/\S+$/u), z.const(undefined)]).volatile()
    .description('Optional OpenAI-compatible base URL override; omitted resolves from Settings -> Models.'),
  apiKeyEnv: z.union([z.string().pattern(/^[A-Za-z_][A-Za-z0-9_]*$/u), z.const(undefined)]).volatile()
    .description('Optional credential reference override; omitted reuses the selected provider credential without copying keys.'),
  timeoutMs: z.natural().min(1_000).max(300_000).default(30_000)
    .description('Maximum milliseconds to wait for one cloud transcription response.'),
  maxDurationSeconds: z.number().min(1).max(3_600).default(600)
    .description('Maximum accepted recording duration in seconds.'),
  maxAudioBytes: z.natural().min(46).max(50 * 1024 * 1024).default(25 * 1024 * 1024)
    .description('Maximum WAV payload bytes admitted per cloud request.'),
  maxResponseBytes: z.natural().min(1024).max(4 * 1024 * 1024).default(128 * 1024)
    .description('Maximum HTTP response bytes retained before parsing.'),
})
