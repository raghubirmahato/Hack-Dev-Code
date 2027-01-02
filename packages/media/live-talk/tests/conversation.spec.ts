/**
 * Live talk as a conversation: short answers count, "stop" ends the job and not the listening, a sentence said in two
 * parts is one request, and failures are said aloud.
 */
import { brandString } from '@hackdevcode/dsh-brand'
import type { SessionId } from '@hackdevcode/dsh-session'
import { describe, expect, it, vi } from 'vitest'
import {
  afterWakePhrase, isEndPhrase, isHaltPhrase, isOwnVoice, isUnfinished, LiveTalkController, speakableText,
  type LiveCaptureCallbacks, type LiveTalkPorts,
} from '../src/client/index.ts'

interface Setup {
  readonly controller: LiveTalkController
  readonly sent: string[]
  readonly said: string[]
  readonly capture: () => LiveCaptureCallbacks
}

/** Half a second of audio, so an utterance began that long before the pause that ended it. */
const WAV = new Uint8Array(44 + 16_000)

function setUp(heard: (string | Error)[], overrides: Partial<LiveTalkPorts> = {}): Setup {
  const sent: string[] = []
  const said: string[] = []
  let callbacks: LiveCaptureCallbacks | undefined
  const controller = new LiveTalkController({
    sessionId: brandString<SessionId>('conversation'),
    setHostActive: async () => {},
    startCapture: async (given) => {
      callbacks = given
      return async () => {}
    },
    transcribe: async () => {
      const next = heard.shift() ?? ''
      if (next instanceof Error) throw next
      return { text: next, language: 'en' }
    },
    sendMessage: async (text) => { sent.push(text) },
    isTurnRunning: () => false,
    async* speak() { /* no Host voice */ },
    speakFallback: async (text) => { said.push(text) },
    createPlayer: () => ({ enqueue() {}, bufferedSeconds: () => 0, close() {} }),
    ...overrides,
  })
  return {
    controller, sent, said,
    capture: () => {
      if (callbacks === undefined) throw new Error('capture was not opened')
      return callbacks
    },
  }
}

describe('telling its own voice from an answer', () => {
  it('keeps answers that reuse words of the question, and drops the question heard back', () => {
    const question = 'Should I open Chrome or Firefox?'
    expect(isOwnVoice('yes, open Firefox please', question)).toBe(false)
    expect(isOwnVoice('open Firefox', question)).toBe(false)
    expect(isOwnVoice('should I open Chrome or Fire Fox', question)).toBe(true)
    expect(isOwnVoice('Chrome or Firefox', question)).toBe(true)
  })

  it('does not find a request among the scattered words of a long reply', () => {
    const reply = `The report is ready. ${'It lists what the team did in each file and why the plan changed. '.repeat(8)}Open it when you like.`
    expect(isOwnVoice('what is the name of the file', reply)).toBe(false)
    expect(isOwnVoice('lists what the team did in each file', reply)).toBe(true)
  })

  it('takes a one-word answer given after the question was spoken', async () => {
    vi.useFakeTimers()
    try {
      const { controller, sent } = setUp(['Chrome'])
      await controller.start()
      await controller.onAssistantReply('q', 'Should I open Firefox or Chrome?')
      // "Chrome" ends a good third of a second after the voice did, and was recognized after the closing pause.
      await vi.advanceTimersByTimeAsync(1_000)
      await controller.enqueueUtterance(WAV)
      expect(sent).toEqual(['Chrome'])
      await controller.stop()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('stop', () => {
  it('tells ending the job from ending Live talk', () => {
    for (const phrase of ['stop', 'Wait, stop!', 'please stop', 'ruko', 'band karo', '\u0930\u0941\u0915\u094b', 'cancel that']) {
      expect(isHaltPhrase(phrase), phrase).toBe(true)
      expect(isEndPhrase(phrase), phrase).toBe(false)
    }
    for (const phrase of ['stop listening', 'Goodbye!']) {
      expect(isEndPhrase(phrase), phrase).toBe(true)
      expect(isHaltPhrase(phrase), phrase).toBe(false)
    }
    expect(isHaltPhrase('stop the music')).toBe(false)
  })

  it('cancels the running job, says so and keeps listening', async () => {
    const cancelTurn = vi.fn(async () => {})
    const { controller, sent, said } = setUp(['ruko'], { isTurnRunning: () => true, cancelTurn })
    await controller.start()
    await controller.enqueueUtterance(WAV)
    expect(cancelTurn).toHaveBeenCalledOnce()
    expect(sent).toEqual([])
    expect(controller.state.getSnapshot().active).toBe(true)
    await vi.waitFor(() => { expect(said).toEqual(['Okay, stopped.']) })
    await controller.stop()
  })

  it('works although the reply being spoken contains the word', async () => {
    const speeches: AbortSignal[] = []
    const { controller } = setUp(['stop'], {
      speakFallback: async (_text, _language, signal) => {
        speeches.push(signal)
        await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
      },
    })
    await controller.start()
    const spoken = controller.onAssistantReply('m', 'This command will stop the server and start it again after a minute.')
    await vi.waitFor(() => { expect(speeches).toHaveLength(1) })
    await controller.enqueueUtterance(WAV)
    expect(speeches[0]?.aborted).toBe(true)
    await spoken
    await controller.stop()
  })

  it('discards words that still wait for the rest', async () => {
    const { controller, sent, said } = setUp(['Delete the file called', 'never mind'])
    await controller.start()
    await controller.enqueueUtterance(WAV)
    await controller.enqueueUtterance(WAV)
    await vi.waitFor(() => { expect(said).toEqual(['Okay, stopped.']) })
    expect(sent).toEqual([])
    await controller.stop()
  })

  it('passes "band karo" on as a request when nothing runs', async () => {
    const { controller, sent } = setUp(['band karo'])
    await controller.start()
    await controller.enqueueUtterance(WAV)
    expect(sent).toEqual(['band karo'])
    await controller.stop()
  })
})

describe('one request in several parts', () => {
  it('joins a part cut for its length with the next', async () => {
    const { controller, sent } = setUp(['create a page with a form', 'but do not publish it'])
    await controller.start()
    await controller.enqueueUtterance(WAV, true)
    expect(sent).toEqual([])
    await controller.enqueueUtterance(WAV)
    expect(sent).toEqual(['create a page with a form but do not publish it'])
    await controller.stop()
  })

  it('waits for the rest of a sentence that breaks off, and sends it when nothing follows', async () => {
    expect(isUnfinished('What is the capital of?')).toBe(true)
    expect(isUnfinished('Turn it on.')).toBe(false)
    expect(isUnfinished('A')).toBe(false)
    vi.useFakeTimers()
    try {
      const { controller, sent, capture } = setUp(['What is the capital of?', 'Japan?', 'open the'])
      await controller.start()
      await controller.enqueueUtterance(WAV)
      expect(sent).toEqual([])
      // "Japan" begins just before the wait ends and is recognized after it.
      await vi.advanceTimersByTimeAsync(1_900)
      capture().onSpeechStart()
      await vi.advanceTimersByTimeAsync(1_000)
      await controller.enqueueUtterance(WAV)
      expect(sent).toEqual(['What is the capital of Japan?'])
      await controller.enqueueUtterance(WAV)
      await vi.advanceTimersByTimeAsync(2_100)
      expect(sent[1]).toBe('open the')
      await controller.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('waits when the person goes on talking before the first part was sent', async () => {
    let finish = (): void => {}
    const texts = ['send an email to', 'Ramesh']
    const { controller, sent, capture } = setUp([], {
      transcribe: async () => {
        await new Promise<void>((resolve) => { finish = resolve })
        return { text: texts.shift() ?? '' }
      },
    })
    await controller.start()
    capture().onSpeechStart()
    const first = controller.enqueueUtterance(WAV)
    await vi.waitFor(() => { expect(controller.state.getSnapshot().phase).toBe('thinking') })
    capture().onSpeechStart()
    finish()
    await first
    expect(sent).toEqual([])
    const second = controller.enqueueUtterance(WAV)
    await vi.waitFor(() => { expect(controller.state.getSnapshot().phase).toBe('thinking') })
    finish()
    await second
    expect(sent).toEqual(['send an email to Ramesh'])
    await controller.stop()
  })

  it('keeps half a sentence through an "um", and waits as long as the rest is being spoken', async () => {
    vi.useFakeTimers()
    try {
      const { controller, sent, capture } = setUp(['Open the file called', 'Um.', 'budget 2026'])
      await controller.start()
      await controller.enqueueUtterance(WAV)
      await controller.enqueueUtterance(WAV)
      expect(sent).toEqual([])
      capture().onSpeechStart()
      await vi.advanceTimersByTimeAsync(9_000)
      expect(sent).toEqual([])
      await controller.enqueueUtterance(WAV)
      expect(sent).toEqual(['Open the file called budget 2026'])
      await controller.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('sends the first part when what followed was only a noise', async () => {
    const { controller, sent, capture } = setUp(['open the calculator'])
    await controller.start()
    const first = controller.enqueueUtterance(WAV)
    capture().onSpeechStart()
    await first
    expect(sent).toEqual([])
    capture().onSpeechDropped?.()
    await vi.waitFor(() => { expect(sent).toEqual(['open the calculator']) })
    await controller.stop()
  })
})

describe('the wake phrase', () => {
  it('is found in Devanagari', () => {
    expect(afterWakePhrase('\u0939\u0948\u0915 \u0926\u0947\u0935, \u0917\u093e\u0928\u093e \u092c\u0902\u0926 \u0915\u0930\u094b')).toBe('\u0917\u093e\u0928\u093e \u092c\u0902\u0926 \u0915\u0930\u094b')
    expect(afterWakePhrase('\u0939\u094d\u092f\u093e\u0915 \u0921\u0947\u092d \u0915\u094b\u0921 \u0930\u094b\u0915')).toBe('\u0930\u094b\u0915')
    expect(afterWakePhrase('\u0939\u0948\u0915\u0930 \u0915\u094c\u0928 \u0939\u0948')).toBeUndefined()
  })

  it('may come before a pause while music plays', async () => {
    const { controller, sent, said } = setUp(['Hack Dev', 'turn it down'], { outputPeak: async () => 0.4 })
    await controller.start()
    await controller.enqueueUtterance(WAV)
    await vi.waitFor(() => { expect(said).toEqual(['Yes?']) })
    await controller.enqueueUtterance(WAV)
    expect(sent).toEqual(['turn it down'])
    await controller.stop()
  })

  it('does not let the next line of the song pass after a request', async () => {
    const { controller, sent } = setUp(['Hack Dev, turn it down', 'la vie est belle my dear'], { outputPeak: async () => 0.4 })
    await controller.start()
    await controller.enqueueUtterance(WAV)
    await controller.enqueueUtterance(WAV)
    expect(sent).toEqual(['turn it down'])
    await controller.stop()
  })

  it('is needed for "bye" while a video plays, but not for "stop listening"', async () => {
    const { controller } = setUp(['bye', 'stop listening'], { outputPeak: async () => 0.4 })
    await controller.start()
    await controller.enqueueUtterance(WAV)
    expect(controller.state.getSnapshot().active).toBe(true)
    await controller.enqueueUtterance(WAV)
    expect(controller.state.getSnapshot().active).toBe(false)
  })
})

describe('what the person hears', () => {
  it('says once that speech was not understood', async () => {
    const { controller, said } = setUp([new Error('worker gone'), new Error('worker gone')])
    await controller.start()
    await controller.enqueueUtterance(WAV)
    await controller.enqueueUtterance(WAV)
    await vi.waitFor(() => { expect(said).toEqual(['I could not understand that. Please say it again.']) })
    await controller.stop()
  })

  it('says once that it is working when a job takes long, and nothing when the answer came', async () => {
    vi.useFakeTimers()
    try {
      let running = true
      const { controller, said } = setUp(['tidy up my notes', 'what time is it'], { isTurnRunning: () => running })
      await controller.start()
      await controller.enqueueUtterance(WAV)
      await vi.advanceTimersByTimeAsync(30_000)
      expect(said).toEqual(['Working on it.'])
      await controller.onAnnouncement({ id: 1, kind: 'reply', text: 'Your notes are sorted.' })
      await controller.enqueueUtterance(WAV)
      await vi.advanceTimersByTimeAsync(3_000)
      await controller.onAnnouncement({ id: 2, kind: 'reply', text: 'It is noon.' })
      running = false
      await vi.advanceTimersByTimeAsync(30_000)
      expect(said).toEqual(['Working on it.', 'Your notes are sorted.', 'It is noon.'])
      await controller.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('speaks each announcement once, and a failure in its own words', async () => {
    const { controller, said } = setUp([])
    await controller.start()
    await controller.onAnnouncement({ id: 1, kind: 'reply', text: 'Notepad is open.' })
    await controller.onAnnouncement({ id: 1, kind: 'reply', text: 'Notepad is open.' })
    await controller.onAnnouncement({ id: 2, kind: 'failed', text: '' })
    await controller.onAnnouncement({ id: 3, kind: 'approval', text: '' })
    await controller.onAnnouncement({ id: 4, kind: 'failed', text: '', reason: 'credit' })
    expect(said).toEqual([
      'Notepad is open.', 'That did not work. The details are on the screen.', 'I need your permission. Please look at the screen.',
      'The credit of your AI provider is used up. Please top it up or choose another model.',
    ])
    await controller.stop()
  })

  it('names a file and a site instead of spelling out where they are', () => {
    expect(speakableText('Saved to `C:\\Users\\Me\\Documents\\q4-final.docx`.')).toBe('Saved to q4-final.docx.')
    expect(speakableText('It is on https://www.youtube.com/watch?v=abc123 now')).toBe('It is on youtube.com now')
    expect(speakableText('\u0967\u096b/\u0966\u096e/\u0968\u0966\u0968\u096c')).toBe('\u0967\u096b/\u0966\u096e/\u0968\u0966\u0968\u096c')
    expect(speakableText('Done \u{1f44d}\u{1f3fd}, 2 files.')).toBe('Done , 2 files.')
    expect(speakableText('| a | b |\n|---|---|\n| 1 | 2 |')).toBe('')
  })
})
