/** Speculative preflight, pause/resume capture, partial transcripts, steering queue, and outcome signals. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { brandString } from '@hackdevcode/dsh-brand'
import type { SessionId } from '@hackdevcode/dsh-session'
import {
  LiveTalkController,
  type LiveCaptureCallbacks,
  type LivePcmPlayer,
} from '../src/client/index.ts'
import type { LiveTalkOutcomeRequest } from '../src/types.ts'

afterEach(() => {
  vi.restoreAllMocks()
})

function makePlayer(): LivePcmPlayer {
  return { enqueue: () => {}, bufferedSeconds: () => 0, close: () => {} }
}

interface CaptureHarness {
  callbacks: LiveCaptureCallbacks | undefined
  starts: number
  disposed: number
  failNextStart: Error | undefined
  disposeDelay: Promise<void> | undefined
}

function baseOptions(sid: SessionId, capture: CaptureHarness) {
  return {
    sessionId: sid,
    setHostActive: vi.fn(async (_id: SessionId, _active: boolean) => {}),
    startCapture: vi.fn(async (callbacks: LiveCaptureCallbacks): Promise<() => Promise<void>> => {
      if (capture.failNextStart !== undefined) {
        const error = capture.failNextStart
        capture.failNextStart = undefined
        throw error
      }
      capture.starts += 1
      capture.callbacks = callbacks
      return async () => {
        if (capture.disposeDelay !== undefined) await capture.disposeDelay
        capture.disposed += 1
        if (capture.callbacks === callbacks) capture.callbacks = undefined
      }
    }),
    transcribe: vi.fn(async (_wav: Uint8Array, _signal: AbortSignal): Promise<{ text: string; language?: string }> => ({ text: 'hello' })),
    sendMessage: vi.fn(async (_text: string, _mode: 'queue' | 'steer') => {}),
    isTurnRunning: vi.fn((): boolean => false),
    speak: async function* (_text: string, _languageHint: string | undefined, _signal: AbortSignal) {},
    createPlayer: () => makePlayer(),
  }
}

function captureHarness(): CaptureHarness {
  return { callbacks: undefined, starts: 0, disposed: 0, failNextStart: undefined, disposeDelay: undefined }
}

describe('Live talk speculative preflight', () => {
  it('starts read-only prefetch synchronously on speech onset and ignores late stale results', async () => {
    const capture = captureHarness()
    const pending: Array<{
      signal: AbortSignal
      resolve: (value: { summary: string }) => void
      reject: (error: Error) => void
    }> = []
    const options = baseOptions(brandString<SessionId>('spec-1'), capture)
    const controller = new LiveTalkController({
      ...options,
      prefetch: signal => new Promise((resolve, reject) => { pending.push({ signal, resolve, reject }) }),
    })
    await controller.start()
    expect(controller.state.getSnapshot()).toMatchObject({ speculation: 'idle' })

    capture.callbacks?.onSpeechStart?.()
    // The preflight starts before any microtask yields back to the caller.
    expect(pending).toHaveLength(1)
    expect(controller.state.getSnapshot()).toMatchObject({ speculation: 'running' })
    expect(controller.state.getSnapshot().prefetchSummary).toBeUndefined()

    pending[0]!.resolve({ summary: 'Latest reply: Inbox' })
    await vi.waitFor(() => { expect(controller.state.getSnapshot().speculation).toBe('ready') })
    expect(controller.state.getSnapshot().prefetchSummary).toBe('Latest reply: Inbox')

    // A second speech onset replaces the ready summary with a new running preflight.
    capture.callbacks?.onSpeechStart?.()
    expect(pending).toHaveLength(2)
    expect(controller.state.getSnapshot()).toMatchObject({ speculation: 'running' })
    expect(controller.state.getSnapshot().prefetchSummary).toBeUndefined()

    // Enqueuing an utterance cancels the running preflight and ignores its late resolution.
    options.transcribe.mockResolvedValueOnce({ text: 'open inbox' })
    const utterance = controller.enqueueUtterance(new Uint8Array(8))
    expect(controller.state.getSnapshot().speculation).toBe('stale')
    expect(pending[1]!.signal.aborted).toBe(true)
    pending[1]!.resolve({ summary: 'late summary' })
    await utterance
    expect(controller.state.getSnapshot().speculation).toBe('stale')
    expect(controller.state.getSnapshot().prefetchSummary).toBeUndefined()
    await controller.stop()
  })

  it('treats synchronous and asynchronous prefetch failures as non-fatal speculation status', async () => {
    const capture = captureHarness()
    const sid = brandString<SessionId>('spec-2')
    const options = baseOptions(sid, capture)
    const syncFail = new LiveTalkController({
      ...options,
      prefetch: () => { throw new Error('prefetch exploded') },
    })
    await syncFail.start()
    expect(() => { capture.callbacks?.onSpeechStart?.() }).not.toThrow()
    expect(syncFail.state.getSnapshot()).toMatchObject({ active: true, speculation: 'failed' })
    expect(syncFail.state.getSnapshot().error).toBeUndefined()
    await syncFail.stop()

    const capture2 = captureHarness()
    const options2 = baseOptions(brandString<SessionId>('spec-3'), capture2)
    const asyncFail = new LiveTalkController({
      ...options2,
      prefetch: async () => { throw new Error('network down') },
    })
    await asyncFail.start()
    capture2.callbacks?.onSpeechStart?.()
    await vi.waitFor(() => { expect(asyncFail.state.getSnapshot().speculation).toBe('failed') })
    expect(asyncFail.state.getSnapshot()).toMatchObject({ active: true, phase: 'listening' })
    expect(asyncFail.state.getSnapshot().error).toBeUndefined()
    options2.transcribe.mockResolvedValueOnce({ text: 'still works' })
    await asyncFail.enqueueUtterance(new Uint8Array(8))
    expect(options2.sendMessage).toHaveBeenCalledWith('still works', 'queue')
    await asyncFail.stop()
  })

  it('aborts speculation and clears its summary when Live talk stops', async () => {
    const capture = captureHarness()
    let signal: AbortSignal | undefined
    const controller = new LiveTalkController({
      ...baseOptions(brandString<SessionId>('spec-4'), capture),
      prefetch: (candidate) => {
        signal = candidate
        return new Promise(() => {})
      },
    })
    await controller.start()
    capture.callbacks?.onSpeechStart?.()
    expect(controller.state.getSnapshot().speculation).toBe('running')
    await controller.stop()
    expect(signal?.aborted).toBe(true)
    expect(controller.state.getSnapshot()).toMatchObject({ active: false, speculation: 'idle', pendingUtterances: 0 })
    expect(controller.state.getSnapshot().prefetchSummary).toBeUndefined()
  })
})

describe('Live talk pause, resume, and partial transcripts', () => {
  it('pauses capture and speech, ignores input while paused, and reopens capture on resume', async () => {
    const capture = captureHarness()
    const options = baseOptions(brandString<SessionId>('pause-1'), capture)
    const controller = new LiveTalkController(options)
    await controller.start()
    expect(capture.starts).toBe(1)
    const firstCallbacks = capture.callbacks
    expect(firstCallbacks?.onPartialTranscript).toBeTypeOf('function')

    firstCallbacks?.onPartialTranscript?.('  hello   world  ')
    expect(controller.state.getSnapshot().interimTranscript).toBe('hello world')
    firstCallbacks?.onPartialTranscript?.(`${'a'.repeat(299)}\uD83D\uDE00 tail`)
    expect(controller.state.getSnapshot().interimTranscript).toBe('a'.repeat(299))
    expect(controller.state.getSnapshot().interimTranscript?.isWellFormed()).toBe(true)

    await controller.pause()
    expect(capture.disposed).toBe(1)
    expect(controller.state.getSnapshot()).toMatchObject({
      active: true, paused: true, phase: 'listening', pendingUtterances: 0,
    })
    expect(controller.state.getSnapshot().interimTranscript).toBeUndefined()

    // Stale callbacks from the paused capture and new utterances are ignored.
    firstCallbacks?.onUtterance(new Uint8Array(8))
    firstCallbacks?.onSpeechStart?.()
    await controller.enqueueUtterance(new Uint8Array(8))
    expect(options.transcribe).not.toHaveBeenCalled()
    await controller.onAssistantReply('m-paused', 'This should not be spoken')
    expect(controller.state.getSnapshot().phase).toBe('listening')

    await controller.resume()
    expect(capture.starts).toBe(2)
    expect(controller.state.getSnapshot()).toMatchObject({ active: true, paused: false, phase: 'listening' })
    const secondCallbacks = capture.callbacks
    expect(secondCallbacks).not.toBe(firstCallbacks)
    firstCallbacks?.onPartialTranscript?.('ignored from old capture')
    expect(controller.state.getSnapshot().interimTranscript).toBeUndefined()
    secondCallbacks?.onPartialTranscript?.('new partial')
    expect(controller.state.getSnapshot().interimTranscript).toBe('new partial')
    secondCallbacks?.onPartialTranscript?.('   ')
    expect(controller.state.getSnapshot().interimTranscript).toBeUndefined()
    options.transcribe.mockResolvedValueOnce({ text: 'after resume' })
    await controller.enqueueUtterance(new Uint8Array(8))
    expect(options.sendMessage).toHaveBeenCalledWith('after resume', 'queue')

    await controller.pause()
    await controller.pause()
    expect(capture.disposed).toBe(2)
    await controller.resume()
    await controller.resume()
    expect(capture.starts).toBe(3)
    await controller.stop()
    expect(controller.state.getSnapshot()).toMatchObject({ active: false, paused: false })
    expect(options.setHostActive).toHaveBeenLastCalledWith(options.sessionId, false)
  })

  it('drops an in-flight transcription when paused before the transcript returns', async () => {
    const capture = captureHarness()
    const options = baseOptions(brandString<SessionId>('pause-2'), capture)
    const transcription = Promise.withResolvers<{ text: string }>()
    options.transcribe.mockReturnValueOnce(transcription.promise)
    const controller = new LiveTalkController(options)
    await controller.start()
    const processing = controller.enqueueUtterance(new Uint8Array(8))
    await vi.waitFor(() => {
      expect(controller.state.getSnapshot()).toMatchObject({ phase: 'thinking', pendingUtterances: 1 })
    })
    await controller.pause()
    transcription.resolve({ text: 'should not send' })
    await processing
    expect(options.sendMessage).not.toHaveBeenCalled()
    expect(controller.state.getSnapshot()).toMatchObject({ paused: true, pendingUtterances: 0 })
    expect(controller.state.getSnapshot()).not.toHaveProperty('interimTranscript')
    await controller.stop()
  })

  it('keeps working phase while a turn is running and returns to paused capture failure without throwing', async () => {
    const capture = captureHarness()
    const options = baseOptions(brandString<SessionId>('pause-3'), capture)
    options.isTurnRunning.mockReturnValue(true)
    const controller = new LiveTalkController(options)
    await controller.start()
    await controller.pause()
    expect(controller.state.getSnapshot().phase).toBe('working')
    capture.failNextStart = new Error('microphone busy')
    await expect(controller.resume()).resolves.toBeUndefined()
    expect(controller.state.getSnapshot()).toMatchObject({ paused: true, error: 'microphone busy' })
    await expect(controller.resume()).resolves.toBeUndefined()
    expect(controller.state.getSnapshot()).toMatchObject({ active: true, paused: false, phase: 'working' })
    expect(controller.state.getSnapshot().error).toBeUndefined()
    await controller.stop()
    expect(controller.state.getSnapshot().error).toBeUndefined()
  })

  it('contains failing partial transcript observers without losing the transcript state', async () => {
    const capture = captureHarness()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const options = baseOptions(brandString<SessionId>('partial-1'), capture)
    const controller = new LiveTalkController({
      ...options,
      onPartialTranscript: () => { throw new Error('observer failed') },
    })
    await controller.start()
    capture.callbacks?.onPartialTranscript?.('partial text')
    expect(controller.state.getSnapshot().interimTranscript).toBe('partial text')
    expect(warn).toHaveBeenCalled()
    await controller.stop()
  })
})

describe('Live talk steering queue and outcome signals', () => {
  it('serializes queued utterances and reports correction and repetition signals for mid-task speech', async () => {
    const capture = captureHarness()
    const options = baseOptions(brandString<SessionId>('queue-1'), capture)
    const reportOutcome = vi.fn(async (_outcome: LiveTalkOutcomeRequest) => {})
    options.isTurnRunning.mockReturnValue(true)
    const controller = new LiveTalkController({ ...options, reportOutcome })
    const firstSend = Promise.withResolvers<undefined>()
    options.sendMessage.mockReturnValueOnce(firstSend.promise)
    options.transcribe
      .mockResolvedValueOnce({ text: 'Open the report', language: 'en' })
      .mockResolvedValueOnce({ text: "No that's wrong, open the other report", language: 'en' })
    await controller.start()

    const first = controller.enqueueUtterance(new Uint8Array(8))
    expect(controller.state.getSnapshot().pendingUtterances).toBe(1)
    // The second utterance waits in the serialized queue until the first send settles.
    const second = controller.enqueueUtterance(new Uint8Array(8))
    expect(controller.state.getSnapshot().pendingUtterances).toBe(2)
    await vi.waitFor(() => { expect(options.transcribe).toHaveBeenCalledTimes(1) })
    firstSend.resolve(undefined)
    await Promise.all([first, second])
    expect(options.sendMessage.mock.calls).toEqual([
      ['Open the report', 'steer'],
      ["No that's wrong, open the other report", 'steer'],
    ])
    expect(controller.state.getSnapshot()).toMatchObject({
      lastDeliveryMode: 'steer',
      interruptedTurn: true,
      lastTranscript: "No that's wrong, open the other report",
      lastLanguage: 'en',
      pendingUtterances: 0,
    })
    expect(reportOutcome).toHaveBeenCalledTimes(1)
    expect(reportOutcome).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'failed',
      reason: 'user-correction',
      deliveryMode: 'steer',
      interruptedTurn: true,
      signals: ['mid-task-steer', 'voice-correction'],
      language: 'en',
    }))

    // Repeating the exact same request reports a repeated-request signal as well.
    reportOutcome.mockClear()
    options.sendMessage.mockResolvedValue(undefined)
    options.transcribe.mockResolvedValue({ text: 'open the report', language: 'en' })
    await controller.enqueueUtterance(new Uint8Array(8))
    expect(options.sendMessage).toHaveBeenLastCalledWith('open the report', 'steer')
    options.transcribe.mockResolvedValue({ text: 'open the report', language: 'en' })
    await controller.enqueueUtterance(new Uint8Array(8))
    const repeatedCall = reportOutcome.mock.calls.at(-1)
    expect(repeatedCall?.[0]).toMatchObject({
      kind: 'failed',
      reason: 'repeated-request',
      deliveryMode: 'steer',
      interruptedTurn: true,
      signals: ['mid-task-steer', 'repeated-request'],
    })

    // With no running turn, the same text is queued instead of steered.
    reportOutcome.mockClear()
    options.isTurnRunning.mockReturnValue(false)
    options.sendMessage.mockClear()
    options.transcribe.mockResolvedValue({ text: 'open the report', language: 'en' })
    await controller.enqueueUtterance(new Uint8Array(8))
    await controller.enqueueUtterance(new Uint8Array(8))
    for (const call of options.sendMessage.mock.calls) expect(call[1]).toBe('queue')
    const queueRepeat = reportOutcome.mock.calls.at(-1)
    expect(queueRepeat?.[0]).toMatchObject({
      reason: 'repeated-request', deliveryMode: 'queue', interruptedTurn: false, signals: ['repeated-request'],
    })
    await controller.stop()
  })

  it('ends Live talk on a stop phrase even with queued work and resets capture', async () => {
    const capture = captureHarness()
    const options = baseOptions(brandString<SessionId>('queue-2'), capture)
    options.transcribe.mockResolvedValueOnce({ text: 'Goodbye.' })
    const controller = new LiveTalkController(options)
    await controller.start()
    await controller.enqueueUtterance(new Uint8Array(8))
    expect(controller.state.getSnapshot()).toMatchObject({ active: false, phase: 'idle' })
    expect(options.sendMessage).not.toHaveBeenCalled()
    expect(capture.disposed).toBe(1)
    expect(options.setHostActive.mock.calls).toEqual([
      [options.sessionId, true],
      [options.sessionId, false],
    ])
  })
})

describe('Live talk capture failures', () => {
  it('ends the session and preserves the capture error after stopping', async () => {
    const capture = captureHarness()
    const sid = brandString<SessionId>('capture-error')
    const options = baseOptions(sid, capture)
    const controller = new LiveTalkController(options)
    await controller.start()
    expect(controller.state.getSnapshot()).toMatchObject({ active: true })

    // The person withdrew the permission, so opening the microphone again cannot work.
    const denied = Object.assign(new Error('microphone denied'), { kind: 'permission' })
    options.startCapture.mockRejectedValue(denied)
    capture.callbacks?.onError(new Error('microphone unplugged'))
    await vi.waitFor(() => {
      expect(controller.state.getSnapshot()).toMatchObject({ active: false, phase: 'idle', error: 'microphone denied' })
    }, { timeout: 3_000 })
    expect(capture.disposed).toBe(1)
    expect(options.setHostActive).toHaveBeenLastCalledWith(sid, false)
  })

  it('opens the microphone again after it was lost and goes on listening', async () => {
    const capture = captureHarness()
    const options = baseOptions(brandString<SessionId>('capture-lost'), capture)
    options.transcribe.mockResolvedValue({ text: 'open the calculator' })
    const controller = new LiveTalkController(options)
    await controller.start()
    capture.callbacks?.onError(new Error('interrupted'))
    expect(controller.state.getSnapshot()).toMatchObject({ active: true, error: expect.stringContaining('microphone was lost') as string })
    await vi.waitFor(() => {
      expect(controller.state.getSnapshot().error).toBeUndefined()
    }, { timeout: 3_000 })
    capture.callbacks?.onUtterance(new Uint8Array(8))
    await vi.waitFor(() => { expect(options.sendMessage).toHaveBeenCalledWith('open the calculator', 'queue') })
    await controller.stop()
  })

  it('opens one microphone when Live talk is paused and resumed while it looks for the lost one', async () => {
    vi.useFakeTimers()
    try {
      const capture = captureHarness()
      const options = baseOptions(brandString<SessionId>('capture-once'), capture)
      const controller = new LiveTalkController(options)
      await controller.start()
      capture.callbacks?.onError(new Error('interrupted'))
      await vi.advanceTimersByTimeAsync(100)
      await controller.pause()
      await controller.resume()
      const opened = options.startCapture.mock.calls.length
      await vi.advanceTimersByTimeAsync(10_000)
      expect(options.startCapture.mock.calls).toHaveLength(opened)
      await controller.stop()
      expect(capture.disposed).toBe(opened)
    } finally {
      vi.useRealTimers()
    }
  })
})
