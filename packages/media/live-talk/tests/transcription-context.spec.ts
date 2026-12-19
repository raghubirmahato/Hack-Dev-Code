/** Live talk sends the previous phrase as recognition context while it is recent. */
import { brandString } from '@hackdevcode/dsh-brand'
import type { SessionId } from '@hackdevcode/dsh-session'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LiveTalkController, type LiveTranscriptionContext } from '../src/client/index.ts'

function ports(heard: string[], contexts: Array<LiveTranscriptionContext | undefined>, sent: string[]) {
  return {
    sessionId: brandString<SessionId>('context-1'),
    setHostActive: async () => {},
    startCapture: async () => async () => {},
    transcribe: async (_wav: Uint8Array, _signal: AbortSignal, context?: LiveTranscriptionContext) => {
      contexts.push(context)
      return { text: heard.shift() ?? '' }
    },
    sendMessage: async (text: string) => { sent.push(text) },
    isTurnRunning: () => false,
    async* speak() { /* no Host voice */ },
    createPlayer: () => ({ enqueue() {}, bufferedSeconds: () => 0, close() {} }),
  }
}

describe('Live talk recognition context', () => {
  afterEach(() => { vi.useRealTimers() })

  it('passes the previous phrase to the next recognition, and drops it once it is stale', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-19T07:00:00Z'))
    const heard = ['open Hack Dev Code', 'and check the latest commit', 'what time is it']
    const contexts: Array<LiveTranscriptionContext | undefined> = []
    const sent: string[] = []
    const controller = new LiveTalkController(ports(heard, contexts, sent))
    await controller.start()
    await controller.enqueueUtterance(new Uint8Array(48))
    await controller.enqueueUtterance(new Uint8Array(48))
    vi.setSystemTime(new Date('2026-12-19T07:03:00Z'))
    await controller.enqueueUtterance(new Uint8Array(48))
    await controller.stop()
    expect(sent).toEqual(['open Hack Dev Code', 'and check the latest commit', 'what time is it'])
    expect(contexts).toEqual([{}, { previousText: 'open Hack Dev Code' }, {}])
  })

  it('keeps only the end of a long previous phrase', async () => {
    const long = `${'word '.repeat(80)}Hack Dev Code`
    const contexts: Array<LiveTranscriptionContext | undefined> = []
    const controller = new LiveTalkController(ports([long, 'next'], contexts, []))
    await controller.start()
    await controller.enqueueUtterance(new Uint8Array(48))
    await controller.enqueueUtterance(new Uint8Array(48))
    await controller.stop()
    const previous = contexts[1]?.previousText ?? ''
    expect(previous.length).toBe(240)
    expect(previous.endsWith('Hack Dev Code')).toBe(true)
  })
})
