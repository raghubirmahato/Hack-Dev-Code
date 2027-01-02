/** Piper synthesis runs on the native thread pool, one sentence at a time, so the Host thread stays free. */
import { describe, expect, it } from 'vitest'
import { nonBlockingPiperSynthesizer, type SherpaPiperTts } from '../src/index.ts'

const audio = (marker: number) => ({ samples: new Float32Array([marker]), sampleRate: 22_050 })

describe('non-blocking Piper synthesis', () => {
  it('uses generateAsync and runs one sentence at a time', async () => {
    const events: string[] = []
    const releases: Array<() => void> = []
    const tts: SherpaPiperTts = {
      generate: () => { throw new Error('the synchronous path blocks the Host') },
      generateAsync: async ({ text }) => {
        events.push(`start ${text}`)
        await new Promise<void>((resolve) => { releases.push(resolve) })
        events.push(`end ${text}`)
        return audio(text.length)
      },
    }
    const synth = nonBlockingPiperSynthesizer(tts)
    const first = synth.generate({ text: 'one', voice: 'hi_IN-priyamvada-medium', speed: 1 })
    const second = synth.generate({ text: 'three', voice: 'hi_IN-priyamvada-medium', speed: 1 })
    await new Promise(resolve => setTimeout(resolve, 0))
    // The second sentence has not started while the first is still synthesizing.
    expect(events).toEqual(['start one'])
    releases.shift()?.()
    expect((await first).samples[0]).toBe(3)
    await new Promise(resolve => setTimeout(resolve, 0))
    releases.shift()?.()
    expect((await second).samples[0]).toBe(5)
    expect(events).toEqual(['start one', 'end one', 'start three', 'end three'])
  })

  it('keeps serving after a failed sentence', async () => {
    let calls = 0
    const tts: SherpaPiperTts = {
      generate: () => { throw new Error('unused') },
      generateAsync: async () => {
        calls += 1
        if (calls === 1) throw new Error('engine failure')
        return audio(7)
      },
    }
    const synth = nonBlockingPiperSynthesizer(tts)
    await expect(Promise.resolve(synth.generate({ text: 'a', voice: 'hi_IN-priyamvada-medium', speed: 1 }))).rejects.toThrow('engine failure')
    expect((await synth.generate({ text: 'b', voice: 'hi_IN-priyamvada-medium', speed: 1 })).samples[0]).toBe(7)
  })

  it('falls back to the synchronous engine call on builds without generateAsync', async () => {
    const tts: SherpaPiperTts = { generate: () => audio(9) }
    expect((await nonBlockingPiperSynthesizer(tts).generate({ text: 'x', voice: 'hi_IN-priyamvada-medium', speed: 1 })).samples[0]).toBe(9)
  })

  it('asks for copied samples, because Electron refuses memory that the engine owns', async () => {
    const speak = (config: { readonly enableExternalBuffer?: boolean }) => {
      if (config.enableExternalBuffer !== false) throw new Error('External buffers are not allowed')
      return { samples: new Float32Array([1]), sampleRate: 24_000 }
    }
    for (const tts of [{ generate: speak }, { generate: speak, generateAsync: async (config: object) => speak(config) }]) {
      expect((await nonBlockingPiperSynthesizer(tts).generate({ text: 'x', voice: 'ne_NP-google-medium', speed: 1 })).samples).toHaveLength(1)
    }
  })
})
