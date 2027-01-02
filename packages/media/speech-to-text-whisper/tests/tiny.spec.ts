/** tinyasr for English and Hindi: who hears which recording, the download that replaces Whisper tiny, and the module. */
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Config } from '../src/config.ts'
import type { Transcribe } from '../src/inference.ts'
import { inspectRuntime, loadRuntimeLock, type RuntimeLock } from '../src/runtime.ts'
import { createTinyEngine, type HeardLanguage, type TinyEngine } from '../src/tiny-engine.ts'
import { routeTiny } from '../src/tiny-route.ts'

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })

/** One second of a tone, as the recognizer receives it. */
function wav(seconds = 1): Uint8Array {
  const samples = seconds * 16_000
  const bytes = Buffer.alloc(44 + samples * 2)
  bytes.write('RIFF', 0)
  bytes.writeUInt32LE(36 + samples * 2, 4)
  bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16)
  bytes.writeUInt16LE(1, 20)
  bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(16_000, 24)
  bytes.writeUInt32LE(32_000, 28)
  bytes.writeUInt16LE(2, 32)
  bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36)
  bytes.writeUInt32LE(samples * 2, 40)
  for (let index = 0; index < samples; index += 1) bytes.writeInt16LE(Math.round(9_000 * Math.sin(index / 6)), 44 + index * 2)
  return bytes
}

const HINDI = '\u092f\u0939 \u0915\u094d\u092f\u093e \u0939\u0948'
/** "What does this do, please tell me", long enough to be clearly Nepali. */
const NEPALI = '\u092f\u0938\u0932\u0947 \u0915\u0947 \u0917\u0930\u094d\u091b \u0915\u0943\u092a\u092f\u093e \u092e\u0932\u093e\u0908 \u092d\u0928\u094d\u0928\u0941\u0939\u094b\u0938\u094d'

function setUp(heard: HeardLanguage | undefined, texts: Partial<Record<'en' | 'hi' | 'ne', string>>, withNepali = true) {
  const identify = vi.fn<TinyEngine['identify']>(() => heard)
  const transcribe = vi.fn<TinyEngine['transcribe']>((_samples, language) => texts[language] ?? '')
  const other = (text: string, language: string) => vi.fn<Transcribe>(() => ({ text, language, audioSeconds: 1, inferenceSeconds: 1 }))
  const nepali = other(texts.ne ?? '', 'ne')
  const whisper = other('whisper', 'en')
  const run = routeTiny({ identify, transcribe }, withNepali ? nepali : undefined, whisper, 1 << 22)
  return { identify, transcribe, nepali, whisper, run }
}

describe('who hears which recording', () => {
  it('gives English and Hindi to tinyasr without loading Whisper', () => {
    const english = setUp({ language: 'en', probability: 0.9 }, { en: 'Open the calculator.' })
    expect(english.run(wav(), 'auto')).toMatchObject({ text: 'Open the calculator.', language: 'en', audioSeconds: 1 })
    const hindi = setUp({ language: 'hi', probability: 0.9 }, { hi: HINDI })
    expect(hindi.run(wav(), 'auto')).toMatchObject({ text: HINDI, language: 'hi' })
    for (const { nepali, whisper } of [english, hindi]) {
      expect(nepali).not.toHaveBeenCalled()
      expect(whisper).not.toHaveBeenCalled()
    }
  })

  it('gives Nepali to its own model, also when it was taken for doubtful Hindi', () => {
    const sure = setUp({ language: 'ne', probability: 0.5 }, { ne: NEPALI })
    expect(sure.run(wav(), 'auto')).toMatchObject({ text: NEPALI, language: 'ne' })
    const doubtful = setUp({ language: 'hi', probability: 0.3 }, { hi: HINDI, ne: NEPALI })
    expect(doubtful.run(wav(), 'auto')).toMatchObject({ text: NEPALI, language: 'ne' })
  })

  it('asks Whisper for Nepali while the Nepali model is missing, so that its answer fetches the model', () => {
    const { whisper, run } = setUp({ language: 'ne', probability: 0.9 }, {}, false)
    run(wav(), 'auto')
    expect(whisper).toHaveBeenCalledWith(expect.anything(), 'ne', undefined)
  })

  it('answers silence with silence, because Whisper makes up phrases for it', () => {
    const { whisper, run } = setUp(undefined, {})
    expect(run(wav(), 'auto').text).toBe('')
    expect(whisper).not.toHaveBeenCalled()
  })

  it('offers a word it missed again more quietly, and only then asks Whisper', () => {
    const { transcribe, whisper, run } = setUp({ language: 'en', probability: 0.9 }, {})
    transcribe.mockImplementation(samples => samples.length > 16_000 && Math.max(...samples) < 0.1 ? 'Stop!' : '')
    expect(run(wav(), 'auto').text).toBe('Stop!')
    expect(whisper).not.toHaveBeenCalled()
    transcribe.mockReturnValue('')
    expect(run(wav(), 'en').text).toBe('whisper')
  })

  it('takes the silence of the English model for Hindi or Nepali', () => {
    const { run } = setUp({ language: 'en', probability: 0.1 }, { hi: HINDI })
    expect(run(wav(), 'auto')).toMatchObject({ text: HINDI, language: 'hi' })
  })

  it('keeps a doubtful word in the language just spoken, but not one its model does not understand', () => {
    const { identify, run } = setUp({ language: 'en', probability: 0.9 }, { en: 'Coffee.', hi: HINDI })
    run(wav(), 'auto')
    identify.mockReturnValue({ language: 'hi', probability: 0.3 })
    expect(run(wav(), 'auto')).toMatchObject({ text: 'Coffee.', language: 'en' })
    identify.mockReturnValue({ language: 'hi', probability: 0.8 })
    expect(run(wav(), 'auto')).toMatchObject({ text: HINDI, language: 'hi' })
    const silent = setUp({ language: 'en', probability: 0.9 }, { en: 'Coffee.', hi: HINDI })
    silent.run(wav(), 'auto')
    silent.transcribe.mockImplementation((_samples, language) => language === 'hi' ? HINDI : '')
    silent.identify.mockReturnValue({ language: 'hi', probability: 0.3 })
    expect(silent.run(wav(), 'auto')).toMatchObject({ text: HINDI, language: 'hi' })
  })

  it('asks Whisper, not the Hindi model, about English it was sure of but could not make out', () => {
    const { run } = setUp({ language: 'en', probability: 0.9 }, { hi: HINDI })
    expect(run(wav(), 'auto').text).toBe('whisper')
  })

  it('calls Latin text of the Hindi model English', () => {
    const { run } = setUp({ language: 'hi', probability: 0.9 }, { hi: 'Stop!' })
    expect(run(wav(), 'auto')).toMatchObject({ text: 'Stop!', language: 'en' })
  })

  it('leaves other languages to Whisper', () => {
    const { identify, whisper, run } = setUp(undefined, {})
    expect(run(wav(), 'es').text).toBe('whisper')
    expect(whisper).toHaveBeenCalledWith(expect.anything(), 'es', undefined)
    expect(identify).not.toHaveBeenCalled()
  })
})

describe('tinyasr files', () => {
  async function install(files: readonly string[]): Promise<{ root: string; lock: RuntimeLock }> {
    const root = await mkdtemp(join(tmpdir(), 'dsh-tiny-'))
    roots.push(root)
    const asset = async (folder: string, name: string) => {
      const body = Buffer.from(name)
      if (files.includes(folder)) {
        await mkdir(join(root, 'models', folder), { recursive: true })
        await writeFile(join(root, 'models', folder, name), body)
      }
      return { name, url: `https://example.invalid/${name}`, bytes: body.length, sha256: createHash('sha256').update(body).digest('hex') }
    }
    const model = async (folder: string) => ({
      license: 'MIT', encoder: await asset(folder, `${folder}-e`), decoder: await asset(folder, `${folder}-d`), tokens: await asset(folder, `${folder}-t`),
    })
    const indic = async (code: string) => ({
      license: 'MIT', model: await asset('indicconformer', `${code}-m`), tokens: await asset('indicconformer', `${code}-v`),
    })
    return { root, lock: {
      ...loadRuntimeLock(),
      models: { ...loadRuntimeLock().models, small: await model('whisper-small') },
      router: await model('whisper-tiny'),
      vad: await asset('silero-v5', 'vad'),
      tiny: {
        license: 'Apache-2.0', english: await asset('tinyasr', 'en'), hindi: await asset('tinyasr', 'hi'),
        language: await asset('tinyasr', 'lid'), vad: await asset('tinyasr', 'vad.gz'),
      },
      indic: { hi: await indic('hi'), ne: await indic('ne') },
    } }
  }
  const signal = new AbortController().signal

  it('replaces Whisper tiny once its files are here, and until then leaves it in place', async () => {
    const languageCandidates = ['en', 'hi', 'ne']
    const before = await install(['whisper-small', 'whisper-tiny', 'silero-v5'])
    const old = await inspectRuntime(Config({ dataRoot: before.root, languageCandidates }), signal, before.lock)
    expect(old?.routerEncoder).toBeDefined()
    expect(old?.tinyEnglish).toBeUndefined()
    // Until tinyasr is here, an install keeps both of its Hindi and Nepali models.
    const indic = await install(['whisper-small', 'silero-v5', 'indicconformer'])
    const both = await inspectRuntime(Config({ dataRoot: indic.root, languageCandidates }), signal, indic.lock)
    expect([both?.indicHiModel, both?.indicNeModel]).not.toContain(undefined)
    const after = await install(['whisper-small', 'whisper-tiny', 'silero-v5', 'tinyasr', 'indicconformer'])
    const now = await inspectRuntime(Config({ dataRoot: after.root, languageCandidates }), signal, after.lock)
    expect(now?.routerEncoder).toBeUndefined()
    expect(now?.tinyEnglish).toBe(join(after.root, 'models', 'tinyasr', 'en'))
    expect(now?.indicNeModel).toBeDefined()
    expect(now?.indicHiModel).toBeUndefined()
  })

  it('stays out of the way when other languages may be spoken, or when it is turned off', async () => {
    const { root, lock } = await install(['whisper-small', 'whisper-tiny', 'silero-v5', 'tinyasr'])
    for (const config of [{ languageCandidates: [] }, { languageCandidates: ['en', 'es'] }, { languageCandidates: ['en'], tinyModels: false }]) {
      const paths = await inspectRuntime(Config({ dataRoot: root, ...config }), signal, lock)
      expect(paths?.tinyEnglish).toBeUndefined()
      expect(paths?.routerEncoder).toBeDefined()
    }
  })

  it('runs the module that ships with the package, helpers included, and reports a damaged model', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-tiny-module-'))
    roots.push(root)
    const damaged = join(root, 'damaged.gz')
    await writeFile(damaged, gzipSync(Buffer.from('no model')))
    const wasm = join(dirname(fileURLToPath(import.meta.url)), '../runtime/tinyasr/tinyasr.wasm')
    await expect(createTinyEngine({ wasm, englishModel: damaged, hindiModel: damaged, languageModel: damaged, vadModel: damaged }, 2))
      .rejects.toThrow('tinyasr could not start its model')
  })
})
