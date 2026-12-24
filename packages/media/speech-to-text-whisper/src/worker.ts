/**
 * Private child process entry: load the native Whisper recognizer + Silero VAD v5, listen on loopback,
 * then print `{"port":N}` and a newline as the only stdout output. The Host passes configuration and
 * model paths as JSON in `argv[2]` and the bearer secret in `DSH_SPEECH_TOKEN`, which is removed from
 * the environment once read.
 */
import { z } from 'zod'
import { Config } from './config.ts'
import { createTranscriber } from './inference.ts'
import { startRecognitionServer } from './process-server.ts'

async function main(): Promise<void> {
  const raw: unknown = JSON.parse(z.string().parse(process.argv[2]))
  const paths = z.object({
    encoder: z.string().min(1),
    decoder: z.string().min(1),
    tokens: z.string().min(1),
    vad: z.string().min(1),
    routerEncoder: z.string().min(1).optional(),
    routerDecoder: z.string().min(1).optional(),
    routerTokens: z.string().min(1).optional(),
    indicHiModel: z.string().min(1).optional(),
    indicHiTokens: z.string().min(1).optional(),
    indicNeModel: z.string().min(1).optional(),
    indicNeTokens: z.string().min(1).optional(),
  }).parse(raw)
  const config = Object.assign(Config(z.record(z.string(), z.unknown()).parse(raw)), paths)
  const token = z.string().regex(/^[a-f0-9]{64}$/u).parse(process.env.DSH_SPEECH_TOKEN)
  delete process.env.DSH_SPEECH_TOKEN
  const { port } = await startRecognitionServer(token, config.maxAudioBytes, createTranscriber(config))
  process.stdout.write(`${JSON.stringify({ port })}\n`)
}

main().catch((error: unknown) => {
  // Exit once the message is flushed: a loaded native recognizer would otherwise keep the process alive.
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`, () => {
    process.exit(1)
  })
})
