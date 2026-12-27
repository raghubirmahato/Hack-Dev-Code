/** Live talk speaks replies that arrive while it is already speaking one after another, instead of cutting the first off. */
import { brandString } from '@hackdevcode/dsh-brand'
import type { SessionId } from '@hackdevcode/dsh-session'
import { describe, expect, it, vi } from 'vitest'
import { LiveTalkController } from '../src/client/index.ts'

interface Speech { readonly text: string; finished: boolean; aborted: boolean; readonly release: () => void }

function ports(speeches: Speech[], heard: string[] = []) {
  return {
    sessionId: brandString<SessionId>('queue-1'),
    setHostActive: async () => {},
    startCapture: async () => async () => {},
    transcribe: async () => ({ text: heard.shift() ?? '' }),
    sendMessage: async () => {},
    isTurnRunning: () => false,
    async* speak() { /* no Host voice */ },
    speakFallback: async (text: string, _lang: string | undefined, signal: AbortSignal) => {
      await new Promise<void>((resolve) => {
        const speech: Speech = { text, finished: false, aborted: false, release: () => { speech.finished = true; resolve() } }
        speeches.push(speech)
        signal.addEventListener('abort', () => { speech.aborted = true; resolve() }, { once: true })
      })
    },
    createPlayer: () => ({ enqueue() {}, bufferedSeconds: () => 0, close() {} }),
  }
}

describe('Live talk reply queue', () => {
  it('speaks a reply that arrives mid-speech after the current one, in order', async () => {
    const speeches: Speech[] = []
    const controller = new LiveTalkController(ports(speeches))
    await controller.start()
    const first = controller.onAssistantReply('m-1', 'The build finished.')
    await vi.waitFor(() => { expect(speeches).toHaveLength(1) })
    await controller.onAssistantReply('m-2', 'The tests passed.')
    await controller.onAssistantReply('m-3', 'The pull request is open.')
    expect(speeches).toHaveLength(1)
    expect(speeches[0]?.aborted).toBe(false)
    speeches[0]?.release()
    await vi.waitFor(() => { expect(speeches).toHaveLength(2) })
    speeches[1]?.release()
    await vi.waitFor(() => { expect(speeches).toHaveLength(3) })
    speeches[2]?.release()
    await first
    expect(speeches.map(speech => speech.text)).toEqual(['The build finished.', 'The tests passed.', 'The pull request is open.'])
    expect(speeches.every(speech => speech.finished)).toBe(true)
    expect(controller.state.getSnapshot().phase).toBe('listening')
    await controller.stop()
  })

  it('says the waiting replies after the person talked over the first one', async () => {
    const speeches: Speech[] = []
    const controller = new LiveTalkController(ports(speeches, ['now open Notepad']))
    await controller.start()
    const first = controller.onAssistantReply('m-1', 'The build finished.')
    await vi.waitFor(() => { expect(speeches).toHaveLength(1) })
    await controller.onAssistantReply('m-2', 'The tests failed.')
    await controller.enqueueUtterance(new Uint8Array(48))
    await vi.waitFor(() => { expect(speeches).toHaveLength(2) })
    expect(speeches[0]?.aborted).toBe(true)
    expect(speeches[1]?.text).toBe('The tests failed.')
    speeches[1]?.release()
    await first
    await controller.stop()
  })

  it('drops waiting replies when the person says stop', async () => {
    const speeches: Speech[] = []
    const controller = new LiveTalkController(ports(speeches, ['wait, stop']))
    await controller.start()
    const first = controller.onAssistantReply('m-1', 'The build finished.')
    await vi.waitFor(() => { expect(speeches).toHaveLength(1) })
    await controller.onAssistantReply('m-2', 'The tests passed.')
    await controller.enqueueUtterance(new Uint8Array(48))
    await first
    expect(speeches).toHaveLength(1)
    expect(speeches[0]?.aborted).toBe(true)
    expect(controller.state.getSnapshot().active).toBe(true)
    await controller.stop()
  })

  it('drops waiting replies on stop', async () => {
    const speeches: Speech[] = []
    const controller = new LiveTalkController(ports(speeches))
    await controller.start()
    const first = controller.onAssistantReply('m-1', 'The build finished.')
    await vi.waitFor(() => { expect(speeches).toHaveLength(1) })
    await controller.onAssistantReply('m-2', 'The tests passed.')
    await controller.stop()
    await first
    expect(speeches).toHaveLength(1)
  })
})
