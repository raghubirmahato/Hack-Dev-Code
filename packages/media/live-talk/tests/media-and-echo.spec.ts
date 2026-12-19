/**
 * Live talk ignores music or video the computer plays unless the speech starts with the wake phrase, and recognizes
 * its own reply even when the transcript arrives seconds after the reply ended.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { brandString } from '@hackdevcode/dsh-brand'
import type { SessionId } from '@hackdevcode/dsh-session'
import { OutputMeter } from '../src/output-meter.ts'
import {
  afterWakePhrase,
  LiveTalkController,
  MEDIA_PEAK,
  type LivePcmPlayer,
  type LiveTalkPorts,
} from '../src/client/index.ts'

function player(): LivePcmPlayer {
  return { enqueue: () => {}, bufferedSeconds: () => 0, close: () => {}, setVolume: () => {} }
}

function ports(sessionId: string, overrides: Partial<LiveTalkPorts>): LiveTalkPorts {
  return {
    sessionId: brandString<SessionId>(sessionId),
    setHostActive: async () => {},
    startCapture: async () => async () => {},
    transcribe: async () => ({ text: '' }),
    sendMessage: async () => {},
    isTurnRunning: () => false,
    createPlayer: player,
    async* speak() { /* no Host voice */ },
    speakFallback: async () => {},
    ...overrides,
  }
}

afterEach(() => { vi.useRealTimers() })

describe('the wake phrase', () => {
  it.each([
    ['Hack Dev, open Notepad', 'open Notepad'],
    ['hey hack dev code pause the music', 'pause the music'],
    ['OK HackDev: what time is it?', 'what time is it?'],
    ['Hack-Dev stop the song', 'stop the song'],
    // What Whisper wrote for "Hack Dev, what is two plus two?" in a recorded test.
    ['Hacked Dev, what is 2+2?', 'what is 2+2?'],
    ['Hack Def open YouTube', 'open YouTube'],
  ])('finds it in "%s"', (heard, request) => {
    expect(afterWakePhrase(heard)).toBe(request)
  })

  it.each(['open Notepad', 'I was hacking development code', 'a dump muscle bioprotes is damaged'])('is absent from "%s"', (heard) => {
    expect(afterWakePhrase(heard)).toBeUndefined()
  })
})

describe('speech while the computer plays music or video', () => {
  it('ignores lyrics, takes a request that starts with the wake phrase, and takes plain speech when quiet', async () => {
    const heard = ['a dump muscle bioprotes is damaged boical protein', 'Hack Dev, open Notepad', 'open the calculator']
    let peak = 0.4
    const sent: string[] = []
    const controller = new LiveTalkController(ports('media-1', {
      transcribe: async () => ({ text: heard.shift() ?? '' }),
      sendMessage: async (text) => { sent.push(text) },
      outputPeak: async () => peak,
    }))
    await controller.start()
    await controller.enqueueUtterance(new Uint8Array(3244))
    expect(sent).toEqual([])
    expect(controller.state.getSnapshot().error).toContain('Start with "Hack Dev"')
    await controller.enqueueUtterance(new Uint8Array(3244))
    expect(sent).toEqual(['open Notepad'])
    peak = MEDIA_PEAK / 2
    await controller.enqueueUtterance(new Uint8Array(3244))
    expect(sent).toEqual(['open Notepad', 'open the calculator'])
  })

  it('works as before where the output level cannot be read', async () => {
    const sent: string[] = []
    const controller = new LiveTalkController(ports('media-2', {
      transcribe: async () => ({ text: 'open Notepad' }),
      sendMessage: async (text) => { sent.push(text) },
      outputPeak: async () => undefined,
    }))
    await controller.start()
    await controller.enqueueUtterance(new Uint8Array(3244))
    expect(sent).toEqual(['open Notepad'])
  })
})

describe('its own voice in a late transcript', () => {
  it('drops its reply heard back even when the transcript arrives long after the reply ended', async () => {
    vi.useFakeTimers()
    const sent: string[] = []
    const controller = new LiveTalkController(ports('echo-1', {
      // A slow recognizer: the transcript of what was heard during the reply arrives five seconds later.
      transcribe: () => new Promise((resolve) => {
        setTimeout(() => { resolve({ text: 'And is now playing on YouTube. Did you mean a different song' }) }, 5_000)
      }),
      sendMessage: async (text) => { sent.push(text) },
    }))
    await controller.start()
    await controller.onAssistantReply('m-1', 'Ed Sheeran\'s "Perfect" is now playing on YouTube. Did you mean a different song?')
    await vi.advanceTimersByTimeAsync(1_000)
    const handled = controller.enqueueUtterance(new Uint8Array(3244))
    await vi.advanceTimersByTimeAsync(5_100)
    await handled
    expect(sent).toEqual([])
  })
})

describe('the output meter', () => {
  it('keeps the loudest level in a span from the meter lines and ignores errors', () => {
    let now = 1_000
    const meter = new OutputMeter('win32', () => { throw new Error('not started in this test') }, () => now)
    meter.read('0.000\n0.010\n')
    now = 2_000
    meter.read('0.42')
    meter.read('0\n-1\nnot a number\n')
    expect(meter.peak(0, 1_500)).toBe(0.01)
    expect(meter.peak(1_500, 2_500)).toBe(0.42)
    expect(meter.peak(5_000, 6_000)).toBeUndefined()
  })

  it('is unavailable away from Windows', () => {
    const meter = new OutputMeter('linux', () => { throw new Error('must not start') })
    meter.start()
    expect(meter.available).toBe(false)
  })
})
