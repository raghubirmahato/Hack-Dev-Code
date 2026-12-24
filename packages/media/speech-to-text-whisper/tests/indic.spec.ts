import { createHash } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm, utimes } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createIndicRecognizer, pickIndicLanguage, type IndicEngines } from '../src/indic.ts'
import { routeIndic, type Transcribe, type WhisperStream } from '../src/inference.ts'
import { downloadAsset, loadRuntimeLock } from '../src/runtime.ts'

// What the two models wrote for the same recordings: "Open GitHub and understand my voice in Hindi" and "... in Nepali".
const HINDI = {
  hi: '\u092C\u0947\u091F\u093E \u0916\u094B\u0932\u094B \u0914\u0930 \u092E\u0947\u0930\u0940 \u0906\u0935\u093E\u091C \u0915\u094B \u0939\u093F\u0926\u0940 \u092E\u0947\u0902 \u0938\u092E\u091D\u094B',
  ne: '\u092C\u093F\u091F\u0939\u093E \u0916\u094B\u0932\u094B \u0930 \u092E\u0947\u0930\u0940 \u0906\u0935\u093E\u091C\u0915\u094B \u0939\u093F\u0928\u094D\u0926\u0940\u092E\u0947 \u0938\u092E\u094D\u091D\u094B',
}
const NEPALI = {
  hi: '\u0917\u093F\u091F\u0939\u092C \u0916\u094B\u0928 \u0939\u094B\u0938 \u092E\u0947\u0930\u094B \u0906\u0935\u093E\u091C\u093C \u0928\u0947\u092A\u093E\u0932\u0940 \u092E\u0947\u0902 \u092C\u0941\u091C\u0928 \u0939\u094B\u0938',
  ne: '\u0917\u093F\u091F\u0939\u092C \u0916\u094B\u0932\u094D\u0928\u0941\u0939\u094B\u0938\u094D \u0930 \u092E\u0947\u0930\u094B \u0906\u0935\u093E\u091C \u0928\u0947\u092A\u093E\u0932\u0940\u092E\u093E \u092C\u0941\u091D\u094D\u0928\u0941\u0939\u094B\u0938\u094D',
}

describe('telling Hindi from Nepali', () => {
  it('follows the text whose words belong to its language', () => {
    expect(pickIndicLanguage(HINDI.hi, HINDI.ne)).toBe('hi')
    expect(pickIndicLanguage(NEPALI.hi, NEPALI.ne)).toBe('ne')
  })

  it('stays with the language spoken before when a word or two could be either, but not against clear text', () => {
    expect(pickIndicLanguage('\u0928\u0947\u092A\u093E\u0932', '\u0928\u0947\u092A\u093E\u0932', 'hi')).toBe('hi')
    expect(pickIndicLanguage('\u0928\u0947\u092A\u093E\u0932', '\u0928\u0947\u092A\u093E\u0932', 'ne')).toBe('ne')
    expect(pickIndicLanguage(NEPALI.hi, NEPALI.ne, 'hi')).toBe('ne')
  })

  it('answers for empty texts', () => {
    expect(pickIndicLanguage('', '')).toBe('hi')
    expect(pickIndicLanguage('', '', 'ne')).toBe('ne')
  })
})

describe('the two models as one recognizer', () => {
  function engines(texts: { hi: string; ne: string }) {
    const heard: string[] = []
    const engine = (language: 'hi' | 'ne') => ({
      createStream: (): WhisperStream => ({ acceptWaveform: () => {} }),
      decode: () => { heard.push(language) },
      getResult: () => ({ text: ` ${texts[language]} ` }),
    })
    return { heard, engines: { hi: engine('hi'), ne: engine('ne') } satisfies IndicEngines }
  }
  const listen = (recognizer: ReturnType<typeof createIndicRecognizer>) => {
    const stream = recognizer.createStream()
    stream.setOption?.('initial_prompt', 'Hack Dev Code')
    stream.acceptWaveform({ samples: new Float32Array(16), sampleRate: 16000 })
    recognizer.decode(stream)
    return recognizer.getResult(stream)
  }

  it('asks one model when its text is clearly its own language, beginning with the language spoken before', () => {
    const { heard, engines: models } = engines(NEPALI)
    const recognizer = createIndicRecognizer(models)
    expect(listen(recognizer)).toEqual({ text: NEPALI.ne, lang: 'ne' })
    expect(heard).toEqual(['ne'])
  })

  it('asks both in doubt, answers with the better text and its language, and then begins with that one', () => {
    const { heard, engines: models } = engines(HINDI)
    const recognizer = createIndicRecognizer(models)
    expect(listen(recognizer)).toEqual({ text: HINDI.hi, lang: 'hi' })
    expect(heard).toEqual(['ne', 'hi'])
    listen(recognizer)
    expect(heard[2]).toBe('hi')
  })

  it('asks only the requested model', () => {
    const { heard, engines: models } = engines(NEPALI)
    const recognizer = createIndicRecognizer(models)
    recognizer.setConfig({ modelConfig: { whisper: { language: 'hi' } } })
    expect(listen(recognizer)).toEqual({ text: NEPALI.hi, lang: 'hi' })
    expect(heard).toEqual(['hi'])
  })

  it('gives an empty text for a stream without audio', () => {
    const recognizer = createIndicRecognizer(engines(HINDI).engines)
    const stream = recognizer.createStream()
    recognizer.decode(stream)
    expect(recognizer.getResult(stream)).toEqual({ text: '' })
  })
})

describe('sending speech to these models', () => {
  const says = (text: string, language?: string) => vi.fn<Transcribe>(() => ({
    text, audioSeconds: 3, inferenceSeconds: 1, ...language === undefined ? {} : { language },
  }))
  const wav = new Uint8Array(1)

  it('sends a request for Hindi or Nepali there at once, and any other language to Whisper', () => {
    const whisper = says('w'), indic = says('i', 'ne'), quick = says('q', 'en')
    const route = routeIndic(whisper, indic, quick)
    expect(route(wav, 'ne').text).toBe('i')
    expect(route(wav, 'fr', 'names').text).toBe('w')
    expect(whisper).toHaveBeenCalledExactlyOnceWith(wav, 'fr', 'names')
    expect(quick).not.toHaveBeenCalled()
  })

  it('keeps plausible English of the quick model', () => {
    const whisper = says('w'), indic = says('i')
    expect(routeIndic(whisper, indic, says('open the door please', 'en'))(wav, 'auto').text).toBe('open the door please')
    expect(whisper).not.toHaveBeenCalled()
    expect(indic).not.toHaveBeenCalled()
  })

  it('spares Whisper when the quick model already names Hindi or Nepali, and adds up the time', () => {
    const whisper = says('w')
    expect(routeIndic(whisper, says('i', 'ne'), says('q', 'hi'))(wav, 'auto')).toEqual({ text: 'i', language: 'ne', audioSeconds: 3, inferenceSeconds: 2 })
    expect(whisper).not.toHaveBeenCalled()
  })

  it('asks Whisper about anything else, and follows it to Nepali', () => {
    expect(routeIndic(says('hola', 'es'), says('i'), says('q', 'es'))(wav, 'auto')).toMatchObject({ text: 'hola', inferenceSeconds: 2 })
    expect(routeIndic(says('w', 'ne'), says('i', 'ne'), says('', 'en'))(wav, 'auto')).toMatchObject({ text: 'i', inferenceSeconds: 3 })
    expect(routeIndic(says('w', 'hi'), says('i', 'hi'))(wav, 'auto')).toMatchObject({ text: 'i', inferenceSeconds: 2 })
  })

  describe('while Nepali or Hindi goes on', () => {
    const hears = (texts: { hi: string; ne: string }) => vi.fn<Transcribe>((_audio, language) => {
      const own = language === 'hi' || language === 'ne' ? language : pickIndicLanguage(texts.hi, texts.ne)
      return { text: texts[own], language: own, audioSeconds: 3, inferenceSeconds: 1 }
    })

    it('asks that language first and nobody else when its text is clear', () => {
      const indic = hears(NEPALI), quick = says('q', 'ne'), whisper = says('w')
      const route = routeIndic(whisper, indic, quick)
      route(wav, 'auto')
      expect(route(wav, 'auto')).toMatchObject({ text: NEPALI.ne, language: 'ne', inferenceSeconds: 1 })
      expect(quick).toHaveBeenCalledOnce()
      expect(indic).toHaveBeenLastCalledWith(wav, 'ne')
    })

    it('notices a change to the other language, and then asks that one first', () => {
      let texts = NEPALI
      const indic = vi.fn<Transcribe>((audio, language) => hears(texts)(audio, language))
      const route = routeIndic(says('w'), indic, says('q', 'hi'))
      route(wav, 'auto')
      texts = HINDI
      expect(route(wav, 'auto')).toMatchObject({ text: HINDI.hi, language: 'hi', inferenceSeconds: 3 })
      expect(indic).toHaveBeenLastCalledWith(wav, 'hi')
      route(wav, 'auto')
      expect(indic.mock.calls.map(call => call[1]).slice(0, 4)).toEqual(['auto', 'ne', 'hi', 'hi'])
    })

    it('stays with the language when a short answer could be either', () => {
      const short = '\u0928\u0947\u092A\u093E\u0932'
      let texts = NEPALI
      const route = routeIndic(says('w'), (audio, language) => hears(texts)(audio, language), says('q', 'hi'))
      route(wav, 'auto')
      texts = { hi: short, ne: short }
      expect(route(wav, 'auto')).toMatchObject({ language: 'ne' })
    })

    it('returns to English, and forgets the other language', () => {
      const indic = hears(NEPALI)
      let first = 'ne'
      const quick = vi.fn<Transcribe>(() => ({ text: 'open the door please', language: first, audioSeconds: 3, inferenceSeconds: 1 }))
      const route = routeIndic(says('w'), indic, quick)
      route(wav, 'auto')
      first = 'en'
      indic.mockReturnValue({ text: '\u0913\u092A\u0928 \u0926', language: 'ne', audioSeconds: 3, inferenceSeconds: 1 })
      expect(route(wav, 'auto')).toMatchObject({ text: 'open the door please', language: 'en', inferenceSeconds: 2 })
      route(wav, 'auto')
      expect(indic).toHaveBeenCalledTimes(2)
    })
  })
})

describe('model files with added metadata', () => {
  const cleanup: (() => Promise<void> | void)[] = []
  afterEach(async () => { for (const step of cleanup.splice(0)) await step() })

  it('checks the published bytes, adds the suffix, and recognizes the finished file without another download', async () => {
    const body = Buffer.from('published model')
    let requests = 0
    const server = createServer((_request, response) => { requests++; response.end(body) })
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    cleanup.push(() => { server.close() })
    const root = await mkdtemp(join(tmpdir(), 'dsh-whisper-suffix-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const asset = {
      name: 'model.onnx', url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/m`, bytes: body.length,
      sha256: createHash('sha256').update(body).digest('hex'), suffix: Buffer.from('extra').toString('base64'),
    }
    const path = await downloadAsset(asset, root, new AbortController().signal)
    expect(await readFile(path, 'utf8')).toBe('published modelextra')
    await downloadAsset(asset, root, new AbortController().signal)
    expect(requests).toBe(1)
    // The same length with other bytes at the end is not the finished file.
    await downloadAsset({ ...asset, suffix: Buffer.from('other').toString('base64') }, root, new AbortController().signal)
    expect(requests).toBe(2)
  })

  it.each([true, false])('goes on with an interrupted download, or starts again when the server knows no ranges: %s', async (ranges) => {
    const body = Buffer.from('0123456789'.repeat(1000))
    const asked: (string | undefined)[] = []
    const server = createServer((request, response) => {
      asked.push(request.headers.range)
      const from = Number(/bytes=(\d+)-/u.exec(request.headers.range ?? '')?.[1] ?? 0)
      if (asked.length === 1) {
        // The connection ends in the middle of the file.
        response.writeHead(200, { 'content-length': String(body.length) })
        response.write(body.subarray(0, 4000), () => { setTimeout(() => { response.destroy() }, 50) })
        return
      }
      if (ranges && from > 0) response.writeHead(206, { 'content-range': `bytes ${from}-${body.length - 1}/${body.length}` })
      response.end(ranges ? body.subarray(from) : body)
    })
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    cleanup.push(() => { server.close() })
    const root = await mkdtemp(join(tmpdir(), 'dsh-whisper-resume-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const asset = {
      name: 'model.onnx', url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/m`, bytes: body.length,
      sha256: createHash('sha256').update(body).digest('hex'), suffix: Buffer.from('extra').toString('base64'),
    }
    await expect(downloadAsset(asset, root, new AbortController().signal)).rejects.toThrow()
    const [left] = await readdir(root)
    expect(left).toMatch(/\.part$/u)
    // Another download may still be writing a fresh file; an old one is free to take.
    await utimes(join(root, left ?? ''), new Date(0), new Date(0))
    const path = await downloadAsset(asset, root, new AbortController().signal)
    expect(asked[1]).toBe('bytes=4000-')
    expect(await readFile(path)).toEqual(Buffer.concat([body, Buffer.from('extra')]))
    expect(await readdir(root)).toEqual(['model.onnx'])
  })

  it('pins every file with a well-formed checksum, since one wrong digit rejects a finished download', async () => {
    const lock = await readFile(new URL('../runtime/assets.json', import.meta.url), 'utf8')
    const sums = [...lock.matchAll(/"sha256":\s*"([^"]*)"/gu)].map(match => match[1])
    expect(sums.length).toBeGreaterThan(8)
    for (const sum of sums) expect(sum).toMatch(/^[0-9a-f]{64}$/u)
  })

  it('pins both languages with the entries the recognizer needs', () => {
    const { indic } = loadRuntimeLock()
    for (const language of ['hi', 'ne'] as const) {
      const model = indic?.[language].model
      expect(model?.url).toContain(`indicconformer-${language}-onnx/resolve/`)
      expect(Buffer.from(model?.suffix ?? '', 'base64').toString('latin1')).toMatch(/vocab_size.*257.*subsampling_factor.*4.*normalize_type.*per_feature/su)
    }
  })
})
