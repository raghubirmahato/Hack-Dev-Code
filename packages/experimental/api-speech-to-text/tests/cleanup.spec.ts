/**
 * Tests for V3 Host dictation features:
 * - `speech.transcribePhrase` live phrase transcription (clean-up off by default, previousText context)
 * - optional LLM clean-up pass (fixed prompt, personal vocabulary, 2s timeout fallback, error fallback, missing model skip)
 * - personal vocabulary plumbing through `SpeechToText.resolve()` into provider `initialPrompt`
 */
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import LlmRuntime, { LlmAdapter, type GenerateOptions, type StreamChunk } from '@hackdevcode/dsh-llm'
import SpeechToText from '@hackdevcode/dsh-experimental-speech-to-text'
import type { SpeechInput, SpeechProviderId } from '@hackdevcode/dsh-experimental-speech-to-text/types'
import SpeechController, { buildCleanupUserMessage, cleanDictationTranscript, DICTATION_CLEANUP_PROMPT } from '../src/index.ts'

const roots: Context[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => root.fiber.dispose())) })

function waveBase64(durationSeconds = 0.2): string {
  const sampleCount = Math.round(durationSeconds * 16_000)
  const dataBytes = sampleCount * 2
  const buf = Buffer.alloc(44 + dataBytes)
  buf.write('RIFF', 0, 'ascii')
  buf.writeUInt32LE(36 + dataBytes, 4)
  buf.write('WAVE', 8, 'ascii')
  buf.write('fmt ', 12, 'ascii')
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(16_000, 24)
  buf.writeUInt32LE(32_000, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36, 'ascii')
  buf.writeUInt32LE(dataBytes, 40)
  return buf.toString('base64')
}

class ScriptedCleanupAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []

  constructor(
    private readonly handler: (options: GenerateOptions) => AsyncGenerator<StreamChunk>,
  ) {
    super()
  }

  override async listModels(provider: string) {
    return [{ id: 'fast-chat', provider, name: 'Fast Chat', contextWindow: 8192, maxOutputTokens: 1024 }]
  }

  stream(options: GenerateOptions): AsyncGenerator<StreamChunk> {
    this.requests.push(options)
    return this.handler(options)
  }
}

function mountAgentDefaultModel(ctx: Context, provider: string, model: string): void {
  const selection = { provider, model }
  ctx.provide('agentDefaultModel', {
    currentSelection: () => selection,
    saveSelection: async () => {},
  } as never)
}

describe('V3 dictation clean-up, vocabulary plumbing, and phrase transcription', () => {
  it('cleans up filler words, passes vocabulary & code-switching context, and respects clean-up toggle', async () => {
    const ctx = new Context()
    roots.push(ctx)
    const llm = new LlmRuntime(ctx, LlmRuntime.Config({}))
    mountAgentDefaultModel(ctx, 'mock', 'fast-chat')
    const speech = new SpeechToText(ctx, SpeechToText.Config({
      defaultProvider: 'whisper-local',
      autoOrder: ['whisper-local'],
      language: 'auto',
      cleanup: true,
      vocabulary: ['Raghubir', 'kubectl'],
    }))
    const controller = new SpeechController(ctx, { maxAudioBytes: 1_000_000, maxDurationSeconds: 60, cleanupTimeoutMs: 500 })

    const adapter = new ScriptedCleanupAdapter(async function* () {
      yield { type: 'text-delta', index: 0, text: 'Namaste Raghubir, check kubectl status.' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    })
    llm.registerAdapter(['mock'], adapter)

    const seenInputs: SpeechInput[] = []
    speech.register({
      info: { id: 'whisper-local' as SpeechProviderId, name: 'Whisper', location: 'host-local', languages: ['auto', 'en', 'hi', 'ne'] },
      async transcribe(input) {
        seenInputs.push(input)
        return { text: 'um namaste raghuveer like check kube control status full stop', audioSeconds: 1.2, inferenceSeconds: 0.1, language: 'hi' }
      },
    })

    const cleaned = await controller.transcribe({ audioBase64: waveBase64() }, new AbortController().signal)
    expect(cleaned.text).toBe('Namaste Raghubir, check kubectl status.')
    expect(cleaned.language).toBe('hi')

    // Personal vocabulary flowed both into Whisper initialPrompt and into the clean-up prompt.
    expect(seenInputs[0]?.initialPrompt).toContain('Raghubir, kubectl')
    expect(adapter.requests).toHaveLength(1)
    expect(adapter.requests[0]?.system).toBe(DICTATION_CLEANUP_PROMPT)
    const userBlock = adapter.requests[0]?.messages[0]?.content[0]
    expect(userBlock?.type === 'text' ? userBlock.text : '').toContain('<vocabulary>Raghubir, kubectl</vocabulary>')
    // Latin-script Hinglish omits `<language>hi</language>` so the model keeps Latin script instead of transliterating.
    expect(userBlock?.type === 'text' ? userBlock.text : '').not.toContain('<language>hi</language>')

    // Phrase transcription defaults clean-up OFF for speed and appends previousText continuity context.
    const phrase = await controller.transcribePhrase(
      { audioBase64: waveBase64(), phraseIndex: 1, previousText: 'Earlier context' },
      new AbortController().signal,
    )
    expect(phrase.text).toBe('um namaste raghuveer like check kube control status full stop')
    expect(seenInputs[1]?.initialPrompt).toContain('Raghubir, kubectl')
    expect(seenInputs[1]?.initialPrompt).toContain('Earlier context')
    expect(adapter.requests).toHaveLength(1)
  })

  it('falls back to raw transcript immediately when clean-up times out or errors or no model is configured', async () => {
    const rawHinglish = 'um yaar \u0928\u092e\u0938\u094d\u0924\u0947 meeting start karo'

    // 1. No LLM mounted -> raw text returned with no-model reason.
    const bareCtx = new Context()
    roots.push(bareCtx)
    const noModel = await cleanDictationTranscript(bareCtx, rawHinglish)
    expect(noModel).toEqual({ text: rawHinglish, cleaned: false, fallbackReason: 'no-model' })

    // 2. Slow LLM exceeding timeout -> falls back to raw text within timeout budget.
    const slowCtx = new Context()
    roots.push(slowCtx)
    const slowLlm = new LlmRuntime(slowCtx, LlmRuntime.Config({}))
    mountAgentDefaultModel(slowCtx, 'mock', 'fast-chat')
    slowLlm.registerAdapter(['mock'], new ScriptedCleanupAdapter(async function* (options) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, 2_000)
        options.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('aborted')) }, { once: true })
      })
      yield { type: 'text-delta', index: 0, text: 'too late' }
    }))
    const timedOut = await cleanDictationTranscript(slowCtx, rawHinglish, { timeoutMs: 60 })
    expect(timedOut).toEqual({ text: rawHinglish, cleaned: false, fallbackReason: 'timeout' })

    // 3. Throwing LLM -> falls back to raw text cleanly.
    const errorCtx = new Context()
    roots.push(errorCtx)
    const errorLlm = new LlmRuntime(errorCtx, LlmRuntime.Config({}))
    mountAgentDefaultModel(errorCtx, 'mock', 'fast-chat')
    errorLlm.registerAdapter(['mock'], new ScriptedCleanupAdapter(async function* () {
      yield* []
      throw new Error('upstream 500')
    }))
    const errored = await cleanDictationTranscript(errorCtx, rawHinglish)
    expect(errored).toEqual({ text: rawHinglish, cleaned: false, fallbackReason: 'error' })

    // Latin-script non-English omits `<language>` to prevent transliteration; Devanagari and English include it.
    expect(buildCleanupUserMessage('hello', ['HackDev'], 'ne')).toBe(
      '<vocabulary>HackDev</vocabulary>\n<transcript>hello</transcript>',
    )
    expect(buildCleanupUserMessage('hello', ['HackDev'], 'en')).toBe(
      '<vocabulary>HackDev</vocabulary>\n<language>en</language>\n<transcript>hello</transcript>',
    )
    expect(buildCleanupUserMessage('\u0928\u092e\u0938\u094d\u0924\u0947', ['HackDev'], 'ne')).toBe(
      '<vocabulary>HackDev</vocabulary>\n<language>ne</language>\n<transcript>\u0928\u092e\u0938\u094d\u0924\u0947</transcript>',
    )
  })
})
