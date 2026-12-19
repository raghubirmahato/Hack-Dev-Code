/**
 * Tests for V3 Host dictation features:
 * - `speech.transcribePhrase` live phrase transcription (clean-up off by default, previousText context)
 * - optional LLM clean-up pass (fixed prompt, personal vocabulary, bounded timeout fallback, error fallback, missing model skip)
 * - personal vocabulary plumbing through `SpeechToText.resolve()` into provider `initialPrompt`
 */
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import LlmRuntime, { LlmAdapter, type GenerateOptions, type StreamChunk } from '@hackdevcode/dsh-llm'
import SpeechToText from '@hackdevcode/dsh-experimental-speech-to-text'
import type { SpeechInput, SpeechProviderId } from '@hackdevcode/dsh-experimental-speech-to-text/types'
import SpeechController, {
  buildCleanupUserMessage, cleanDictationTranscript, DEFAULT_CLEANUP_TIMEOUT_MS, DICTATION_CLEANUP_PROMPT,
  MIN_CLEANUP_MAX_TOKENS,
} from '../src/index.ts'
import { canonicalizeDictationTerms } from '../src/glossary.ts'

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
    expect(phrase.text).toBe('um namaste raghuveer like check kubectl status full stop')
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

  it('bounds the vocabulary block in clean-up prompts while preserving the transcript', () => {
    const vocabulary = Array.from({ length: 200 }, (_, index) => `Term${index}-${'x'.repeat(80)}`)
    const message = buildCleanupUserMessage('hello', vocabulary, 'en')
    const start = '<vocabulary>'.length
    const end = message.indexOf('</vocabulary>')
    expect(end).toBeGreaterThan(start)
    expect(Buffer.byteLength(message.slice(start, end), 'utf8')).toBeLessThanOrEqual(4096)
    expect(message.endsWith('</vocabulary>\n<language>en</language>\n<transcript>hello</transcript>')).toBe(true)
    expect(message).not.toContain('Term199-')
  })

  it('budgets completion tokens for reasoning models and rejects truncated completion text', async () => {
    expect(DEFAULT_CLEANUP_TIMEOUT_MS).toBeGreaterThanOrEqual(5_000)
    expect(MIN_CLEANUP_MAX_TOKENS).toBeGreaterThanOrEqual(512)

    const ctx = new Context()
    roots.push(ctx)
    const llm = new LlmRuntime(ctx, LlmRuntime.Config({}))
    mountAgentDefaultModel(ctx, 'mock', 'fast-chat')
    const adapter = new ScriptedCleanupAdapter(async function* () {
      if (adapter.requests.length === 1) {
        yield { type: 'text-delta', index: 0, text: 'Truncated clean' }
        yield { type: 'finish', reason: { kind: 'max-tokens' } }
        return
      }
      yield { type: 'text-delta', index: 0, text: 'Clean transcript.' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    })
    llm.registerAdapter(['mock'], adapter)

    const shortRaw = 'um check kube control now'
    const truncated = await cleanDictationTranscript(ctx, shortRaw)
    expect(adapter.requests[0]?.maxTokens).toBe(MIN_CLEANUP_MAX_TOKENS)
    expect(truncated).toEqual({ text: shortRaw, cleaned: false, fallbackReason: 'error' })

    const longRaw = 'word '.repeat(400).trim()
    const cleaned = await cleanDictationTranscript(ctx, longRaw)
    expect(adapter.requests[1]?.maxTokens).toBe(Math.ceil(longRaw.length * 1.5))
    expect(adapter.requests[1]?.maxTokens).toBeGreaterThan(MIN_CLEANUP_MAX_TOKENS)
    expect(cleaned).toEqual({ text: 'Clean transcript.', cleaned: true })
  })

  it('skips clean-up requests when the caller signal is already aborted', async () => {
    const ctx = new Context()
    roots.push(ctx)
    const llm = new LlmRuntime(ctx, LlmRuntime.Config({}))
    mountAgentDefaultModel(ctx, 'mock', 'fast-chat')
    const adapter = new ScriptedCleanupAdapter(async function* () {
      yield { type: 'text-delta', index: 0, text: 'Should not run' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    })
    llm.registerAdapter(['mock'], adapter)
    const caller = new AbortController()
    caller.abort(new Error('cancelled'))

    const result = await cleanDictationTranscript(ctx, 'um check status', { signal: caller.signal })
    expect(result).toEqual({ text: 'um check status', cleaned: false, fallbackReason: 'error' })
    expect(adapter.requests).toHaveLength(0)
  })

  it('guides multilingual fillers and spoken punctuation without changing the script', () => {
    expect(DICTATION_CLEANUP_PROMPT).toContain(
      'Hindi/Nepali "\u0909\u092e", "\u0905\u0939", "\u090f"',
    )
    expect(DICTATION_CLEANUP_PROMPT).toContain(
      'use natural Devanagari punctuation such as danda ("\u0964")',
    )
    expect(DICTATION_CLEANUP_PROMPT).toContain(
      'Hindi "\u0928\u0908 \u0932\u093e\u0907\u0928", "\u0928\u092f\u093e \u092a\u0948\u0930\u093e\u0917\u094d\u0930\u093e\u092b", "\u092a\u0942\u0930\u094d\u0923 \u0935\u093f\u0930\u093e\u092e"',
    )
    expect(DICTATION_CLEANUP_PROMPT).toContain(
      'Nepali "\u0928\u092f\u093e\u0901 \u0932\u093e\u0907\u0928", "\u0928\u092f\u093e\u0901 \u0905\u0928\u0941\u091a\u094d\u091b\u0947\u0926", '
      + '"\u092a\u0942\u0930\u094d\u0923\u0935\u093f\u0930\u093e\u092e"',
    )
    expect(DICTATION_CLEANUP_PROMPT).toContain(
      'never transliterate Latin-script Hinglish or Nepali-English into Devanagari',
    )
  })

  it('canonicalizes misrecognitions of the product name Hack Dev Code', () => {
    expect(canonicalizeDictationTerms('open hack tape code and check hack deb code')).toBe('open Hack Dev Code and check Hack Dev Code')
    expect(canonicalizeDictationTerms('dive into my hackdev code repo')).toBe('dive into my Hack Dev Code repo')
    expect(canonicalizeDictationTerms('\u0939\u0948\u0915 \u091f\u0947\u092a \u0915\u094b\u0921 \u0916\u094b\u0932\u094b')).toBe(
      'Hack Dev Code \u0916\u094b\u0932\u094b',
    )
    // Identifiers and ordinary phrases stay as they are.
    expect(canonicalizeDictationTerms('hack-dev-code and hack the code')).toBe('hack-dev-code and hack the code')
  })

  it('canonicalizes GitHub misrecognitions in raw, live-phrase and cleaned dictation', async () => {
    expect(canonicalizeDictationTerms('push git hub and get hub issues')).toBe('push GitHub and GitHub issues')
    expect(canonicalizeDictationTerms('open git-hub, get-hub, and geet hub')).toBe('open GitHub, GitHub, and GitHub')
    expect(canonicalizeDictationTerms('open git - hub, git\u2013hub, and get\u2014hub')).toBe('open GitHub, GitHub, and GitHub')
    expect(canonicalizeDictationTerms('open githab \u0917\u093f\u091f\u0939\u092c and \u0917\u0940\u091f \u0939\u092c now')).toBe(
      'open GitHub GitHub and GitHub now',
    )
    expect(canonicalizeDictationTerms('\u0917\u0940\u0925\u092c \u0915\u094b \u0916\u094b\u0932\u094b')).toBe(
      'GitHub \u0915\u094b \u0916\u094b\u0932\u094b',
    )
    expect(canonicalizeDictationTerms(
      '\u0917\u093f\u0924\u092c \u0917\u0940\u091f\u092c \u0917\u093f\u0920\u092c',
    )).toBe('GitHub GitHub GitHub')
    expect(canonicalizeDictationTerms(
      'batao \u0917\u093f\u091f\u094d \u0939\u092c, \u0917\u0940\u091f\u0939\u0941\u092c aur \u0917\u093f\u091f \u0939\u0941\u092c',
    )).toBe('batao GitHub, GitHub aur GitHub')
    expect(canonicalizeDictationTerms('github.com/org/repo and github_actions')).toBe('GitHub.com/org/repo and github_actions')
    expect(canonicalizeDictationTerms('github-actions and my-github and gitlab-runner')).toBe(
      'github-actions and my-github and gitlab-runner',
    )
    expect(canonicalizeDictationTerms('keep origin/main and kubectl unchanged')).toBe('keep origin/main and kubectl unchanged')
    expect(canonicalizeDictationTerms(
      'open git lab and vs code or v s code and visual studio code',
    )).toBe('open GitLab and VS Code or VS Code and Visual Studio Code')
    expect(canonicalizeDictationTerms(
      'run power shell and type script with java script on node js, nodejs, and node dot js',
    )).toBe('run PowerShell and TypeScript with JavaScript on Node.js, Node.js, and Node.js')
    expect(canonicalizeDictationTerms(
      'chat gpt and deep seek use open ai with mongo db and graph ql',
    )).toBe('ChatGPT and DeepSeek use OpenAI with MongoDB and GraphQL')
    expect(canonicalizeDictationTerms(
      'use kube control, kube cuddle, cube control, npm, NPM, p n p m, and PNPM',
    )).toBe('use kubectl, kubectl, kubectl, npm, npm, pnpm, and pnpm')
    expect(canonicalizeDictationTerms('git hub actions and GitHub actions')).toBe('GitHub Actions and GitHub Actions')
    expect(canonicalizeDictationTerms(
      'keep deepseek-v4.1-flash typescript-eslint node.jsx mongo-db power-shell',
    )).toBe('keep deepseek-v4.1-flash typescript-eslint node.jsx mongo-db power-shell')

    const ctx = new Context()
    roots.push(ctx)
    const llm = new LlmRuntime(ctx, LlmRuntime.Config({}))
    mountAgentDefaultModel(ctx, 'mock', 'fast-chat')
    const speech = new SpeechToText(ctx, SpeechToText.Config({
      defaultProvider: 'whisper-local',
      autoOrder: ['whisper-local'],
      language: 'auto',
      cleanup: true,
      vocabulary: ['HackDev'],
    }))
    const controller = new SpeechController(ctx, { maxAudioBytes: 1_000_000, maxDurationSeconds: 60, cleanupTimeoutMs: 500 })
    speech.register({
      info: { id: 'whisper-local' as SpeechProviderId, name: 'Whisper', location: 'host-local', languages: ['auto', 'en', 'hi', 'ne'] },
      async transcribe() {
        return {
          text: 'get hub \u0917\u093f\u091f\u0939\u092c actions',
          audioSeconds: 1,
          inferenceSeconds: 0.1,
          language: 'hi',
        }
      },
    })
    const adapter = new ScriptedCleanupAdapter(async function* (options) {
      const block = options.messages[0]?.content[0]
      const prompt = block?.type === 'text' ? block.text : ''
      expect(prompt).toContain('<transcript>GitHub GitHub Actions</transcript>')
      yield { type: 'text-delta', index: 0, text: 'GitHub \u0917\u0940\u091f\u0939\u092c actions' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    })
    llm.registerAdapter(['mock'], adapter)

    const raw = await controller.transcribe({ audioBase64: waveBase64(), cleanup: false }, new AbortController().signal)
    expect(raw).toMatchObject({ text: 'GitHub GitHub Actions', language: 'hi' })
    const phrase = await controller.transcribePhrase({ audioBase64: waveBase64(), phraseIndex: 1 }, new AbortController().signal)
    expect(phrase.text).toBe('GitHub GitHub Actions')
    const cleaned = await controller.transcribe({ audioBase64: waveBase64() }, new AbortController().signal)
    expect(cleaned).toMatchObject({ text: 'GitHub GitHub Actions', language: 'hi' })
    expect(adapter.requests).toHaveLength(1)
  })
})
