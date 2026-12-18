/** Authenticated loopback transport for one serial native Whisper recognizer. */
import { createServer, type Server } from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import type { Transcript } from '@hackdevcode/dsh-experimental-speech-to-text/types'
import { SpeechWhisperError } from './error.ts'
import { SpeechInputError } from './input.ts'

/** HTTP header carrying an optional UTF-8 base64-encoded Whisper initial prompt. */
export const INITIAL_PROMPT_HEADER = 'x-speech-initial-prompt'

/** Maximum decoded UTF-8 byte length admitted for `initialPrompt`. */
const MAX_INITIAL_PROMPT_BYTES = 4096

function decodeInitialPrompt(rawHeader: string | string[] | undefined): string | undefined {
  if (typeof rawHeader !== 'string' || rawHeader.trim().length === 0) return undefined
  const decoded = Buffer.from(rawHeader.trim(), 'base64')
  if (decoded.byteLength > MAX_INITIAL_PROMPT_BYTES) {
    throw new SpeechInputError('Whisper initial prompt exceeds maximum length')
  }
  const text = decoded.toString('utf8').trim()
  return text.length > 0 ? text : undefined
}

/**
 * Bind an ephemeral loopback listener; model loading completes before readiness is published.
 * @param token - private per-process authentication secret.
 * @param maxAudioBytes - maximum retained request bytes.
 * @param transcribe - synchronous inference owned by this process.
 * @returns the listening server and its dynamically assigned port.
 */
export async function startRecognitionServer(
  token: string,
  maxAudioBytes: number,
  transcribe: (audio: Uint8Array, language: string, initialPrompt?: string) => Transcript,
): Promise<{ server: Server; port: number }> {
  const expected = Buffer.from(`Bearer ${token}`)
  const server = createServer((request, response) => {
    const reply = (status: number, value: object): void => {
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
    }
    const authorization = Buffer.from(request.headers.authorization ?? '')
    if (authorization.length !== expected.length || !timingSafeEqual(authorization, expected)) {
      request.resume()
      reply(401, { error: 'Unauthorized' })
      return
    }
    const url = new URL(request.url ?? '/', 'http://localhost')
    if (request.method !== 'POST' || url.pathname !== '/transcribe') {
      request.resume()
      reply(404, { error: 'Unknown endpoint' })
      return
    }
    const length = Number(request.headers['content-length'])
    if (!Number.isSafeInteger(length) || length < 46 || length > maxAudioBytes) {
      request.resume()
      reply(413, { error: 'Invalid speech audio size', code: 'invalid-input' })
      return
    }
    void (async () => {
      try {
        const initialPrompt = decodeInitialPrompt(request.headers[INITIAL_PROMPT_HEADER])
        const chunks: Buffer[] = []
        let received = 0
        for await (const chunk of request) {
          const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
          received += bytes.byteLength
          if (received > maxAudioBytes) {
            throw new SpeechInputError('Speech audio exceeds the worker byte limit')
          }
          chunks.push(bytes)
        }
        const language = url.searchParams.get('language') ?? 'auto'
        reply(200, transcribe(Buffer.concat(chunks), language, initialPrompt))
      } catch (error) {
        reply(error instanceof SpeechInputError ? 400 : 500, {
          error: error instanceof Error ? error.message : String(error),
          ...error instanceof SpeechInputError ? { code: 'invalid-input' } : {},
        })
      }
    })()
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  const address = server.address()
  if (address === null || typeof address === 'string') {
    server.close()
    throw new SpeechWhisperError('Speech worker failed to bind a TCP loopback port', 'SPEECH_WHISPER_WORKER_FAILED')
  }
  return { server, port: address.port }
}
