/** Browser-owned microphone capture and native Web Audio resampling. */
import { PhraseSegmenter, resampleTo16k, type PhraseSegmenterOptions } from './phrase-segmenter.ts'

/** Optional live phrase-segmentation hooks attached during active recording. */
export interface RecordingStartOptions {
  /**
   * Called with a 16 kHz mono PCM16 WAV whenever client-side VAD cuts a finished spoken phrase; `continues` tells that
   * it was cut for its length and the person is still talking.
   */
  readonly onPhrase?: (wav: Uint8Array<ArrayBuffer>, continues: boolean) => void
  /** Raise quiet phrases to a normal level, for speech from across the room (used by Live talk). */
  readonly raiseQuietSpeech?: boolean
  /** Optional early copy of the phrase so far, offered when a pause reaches `segmenter.earlyPauseMs`. */
  readonly onEarlyPause?: (wav: Uint8Array<ArrayBuffer>) => void
  /** Optional notice that speech resumed after `onEarlyPause`. */
  readonly onEarlyPauseCancelled?: () => void
  /** Optional VAD pause and threshold tuning for phrase cuts. */
  readonly segmenter?: PhraseSegmenterOptions
  /** Request browser acoustic echo cancellation (used by Live talk so playback does not self-trigger barge-in). */
  readonly echoCancellation?: boolean
}

/** Capture failure whose message is localized by the caller. */
export class RecordingError extends Error {
  constructor(readonly kind: 'unavailable' | 'permission' | 'empty' | 'cancelled' | 'interrupted' | 'deviceMissing') { super(kind); this.name = 'RecordingError' }
}

/** Peak that quiet speech is raised to, and the most it is amplified. */
const SPEECH_PEAK = 0.5
const MAX_GAIN = 12

/**
 * Bring a quiet phrase to a normal level; recognizers are trained on speech recorded close to the microphone.
 * @param samples - one phrase.
 * @returns the phrase, amplified when its peak is low.
 */
export function raiseQuiet(samples: Float32Array): Float32Array {
  let peak = 0
  for (const sample of samples) peak = Math.max(peak, Math.abs(sample))
  if (peak === 0 || peak >= SPEECH_PEAK) return samples
  const gain = Math.min(MAX_GAIN, SPEECH_PEAK / peak)
  return samples.map(sample => sample * gain)
}

/**
 * Encode mono floating-point samples as the canonical PCM16 WAV accepted by the Host.
 * @param samples - native-resampled 16 kHz mono samples.
 * @returns complete little-endian WAV bytes.
 */
export function encodeWave(samples: Float32Array): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(44 + samples.length * 2)
  const view = new DataView(bytes.buffer)
  const text = (at: number, value: string): void => { for (let i = 0; i < value.length; i++) bytes[at + i] = value.charCodeAt(i) }
  text(0, 'RIFF'); view.setUint32(4, bytes.length - 8, true); text(8, 'WAVE'); text(12, 'fmt ')
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
  view.setUint32(24, 16000, true); view.setUint32(28, 32000, true)
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, 'data')
  view.setUint32(40, samples.length * 2, true)
  for (const [i, sample] of samples.entries()) {
    const value = Math.max(-1, Math.min(1, sample))
    view.setInt16(44 + i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true)
  }
  return bytes
}

/**
 * Encode the binary recording for the existing JSON Remote carrier.
 * @param bytes - complete recording.
 * @returns base64 with no data URL prefix.
 */
export function audioBase64(bytes: Uint8Array): string {
  let text = ''
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(text)
}

/** One microphone acquisition, including a permission prompt that may settle after cancellation. */
export class Recording {
  private stream: MediaStream | undefined
  private recorder: MediaRecorder | undefined
  private context: AudioContext | undefined
  private analyser: AnalyserNode | undefined
  private worklet: AudioWorkletNode | undefined
  private workletUrl: string | undefined
  private segmenter: PhraseSegmenter | undefined
  private phraseSampleRate = 16_000
  private onPhrase: RecordingStartOptions['onPhrase']
  private raiseQuietSpeech = false
  private samples = new Float32Array(256)
  private chunks: Blob[] = []
  private readonly lifetime = new AbortController()
  private disposal: Promise<void> | undefined

  constructor(private readonly onDispose: () => void, private readonly deviceId = '') {}

  /**
   * Acquire the selected microphone without recording or playing audio.
   * @param onError - receives device interruptions before resource release completes.
   * @returns after the level analyser starts; cancelled grants release their tracks immediately.
   */
  async preview(onError?: (error: RecordingError) => void, options?: Pick<RecordingStartOptions, 'echoCancellation'>): Promise<void> {
    const devices = (navigator as Partial<Navigator>).mediaDevices
    if (!devices) throw new RecordingError('unavailable')
    let stream: MediaStream
    try {
      // Manual dictation keeps raw microphone PCM: call/WebRTC processing amplifies and clips quiet speech,
      // and aggressive noise suppression smears consonants that recognition models rely on. Live talk opts
      // into browser echo cancellation so its own spoken playback does not trigger a false barge-in.
      stream = await devices.getUserMedia({
        audio: {
          echoCancellation: options?.echoCancellation === true,
          noiseSuppression: false,
          autoGainControl: false,
          ...(this.deviceId === '' ? {} : { deviceId: { exact: this.deviceId } }),
        },
        video: false,
      })
    } catch (error) {
      if (error instanceof DOMException) {
        if (error.name === 'NotAllowedError') throw new RecordingError('permission')
        if (error.name === 'NotFoundError' || error.name === 'OverconstrainedError') throw new RecordingError('deviceMissing')
      }
      throw error
    }
    if (this.lifetime.signal.aborted) { stream.getTracks().forEach((track) => { track.stop() }); throw new RecordingError('cancelled') }
    this.stream = stream
    try {
      this.context = new AudioContext()
      this.analyser = this.context.createAnalyser()
      this.analyser.fftSize = this.samples.length
      this.context.createMediaStreamSource(stream).connect(this.analyser)
      for (const track of stream.getTracks()) track.addEventListener('ended', () => {
        this.interrupted(onError)
      }, { signal: this.lifetime.signal })
    } catch (error) { await this.dispose(); throw error }
  }

  /**
   * Acquire the selected microphone and record audio for transcription.
   * @param onError - receives failures during capture, before asynchronous resource release finishes.
   * @param options - optional live VAD phrase-cut callback for streaming partial dictation.
   * @returns after capture starts; a cancelled permission grant immediately releases its tracks.
   */
  async start(onError?: (error: RecordingError) => void, options?: RecordingStartOptions): Promise<void> {
    if (typeof MediaRecorder === 'undefined') throw new RecordingError('unavailable')
    await this.preview(onError, { echoCancellation: options?.echoCancellation === true })
    if (this.lifetime.signal.aborted) throw new RecordingError('cancelled')
    try {
      if (options?.onPhrase !== undefined && this.context !== undefined && this.stream !== undefined) {
        await this.attachPhraseWorklet(this.context, this.stream, options)
      }
      this.recorder = new MediaRecorder(this.stream as MediaStream)
      this.recorder.ondataavailable = (event) => { if (!this.lifetime.signal.aborted && event.data.size > 0) this.chunks.push(event.data) }
      this.recorder.onerror = () => { this.interrupted(onError) }
      this.recorder.start()
    } catch (error) { await this.dispose(); throw error }
  }

  private async attachPhraseWorklet(context: AudioContext, stream: MediaStream, options: RecordingStartOptions): Promise<void> {
    const onPhrase = options.onPhrase
    const workletHost = (context as Partial<AudioContext>).audioWorklet
    if (onPhrase === undefined || workletHost === undefined
      || typeof AudioWorkletNode !== 'function' || typeof URL.createObjectURL !== 'function') return
    const sampleRate = context.sampleRate || 16_000
    const onEarlyPause = options.onEarlyPause
    const segmenter = new PhraseSegmenter({
      ...options.segmenter,
      sampleRate,
      ...onEarlyPause === undefined ? {} : {
        onEarlyPause: (phrase: Float32Array) => { onEarlyPause(this.encodePhrase(phrase)) },
      },
      ...options.onEarlyPauseCancelled === undefined ? {} : { onEarlyPauseCancelled: options.onEarlyPauseCancelled },
    })
    this.segmenter = segmenter
    this.phraseSampleRate = sampleRate
    this.onPhrase = onPhrase
    this.raiseQuietSpeech = options.raiseQuietSpeech === true
    const workletSource = [
      'class DshPcmTap extends AudioWorkletProcessor {',
      '  process(inputs) {',
      '    const ch = inputs[0]?.[0];',
      '    if (ch && ch.length > 0) this.port.postMessage(ch.slice());',
      '    return true;',
      '  }',
      '}',
      'registerProcessor("dsh-pcm-tap", DshPcmTap);',
    ].join('\n')
    const url = URL.createObjectURL(new Blob([workletSource], { type: 'application/javascript' }))
    this.workletUrl = url
    try {
      await workletHost.addModule(url)
      if (this.lifetime.signal.aborted) return
      const source = context.createMediaStreamSource(stream)
      const worklet = new AudioWorkletNode(context, 'dsh-pcm-tap')
      worklet.port.onmessage = (event: MessageEvent<Float32Array>) => {
        if (this.lifetime.signal.aborted) return
        // Resample each completed phrase as a whole so block boundaries keep phase and duration continuity.
        for (const phrase of segmenter.push(event.data)) onPhrase(this.encodePhrase(phrase), segmenter.continues)
      }
      source.connect(worklet)
      this.worklet = worklet
    } catch (_workletError) {
      // Environments without AudioWorklet support cleanly fall back to complete-recording transcription on stop.
      this.segmenter = undefined
    }
  }

  /**
   * Flush any remaining spoken audio buffered in the live VAD phrase segmenter.
   * @returns 16 kHz mono WAV for the trailing spoken phrase, or undefined when silent/inactive.
   */
  flushPendingPhrase(): Uint8Array<ArrayBuffer> | undefined {
    const trailing = this.segmenter?.flush()
    if (trailing === undefined || trailing.length === 0) return undefined
    return this.encodePhrase(trailing)
  }

  private encodePhrase(phrase: Float32Array): Uint8Array<ArrayBuffer> {
    const samples = resampleTo16k(phrase, this.phraseSampleRate)
    return encodeWave(this.raiseQuietSpeech ? raiseQuiet(samples) : samples)
  }

  private interrupted(onError: ((error: RecordingError) => void) | undefined): void {
    if (this.lifetime.signal.aborted) return
    // What was said before the microphone went away still counts.
    const spoken = this.flushPendingPhrase()
    if (spoken !== undefined) this.onPhrase?.(spoken, false)
    void this.dispose().catch(() => undefined)
    try { onError?.(new RecordingError('interrupted')) } catch (error) {
      console.error('Speech recording error handler failed', error)
    }
  }

  /**
   * Read the live microphone signal.
   * @returns the measured RMS level, or zero outside capture.
   */
  amplitude(): number {
    if (!this.analyser) return 0
    this.analyser.getFloatTimeDomainData(this.samples)
    let sum = 0
    for (const sample of this.samples) sum += sample * sample
    return Math.sqrt(sum / this.samples.length)
  }

  /**
   * Identify the input actually acquired by this operation.
   * @returns the audio track's name and device group, or undefined outside capture.
   */
  deviceInfo(): Pick<MediaDeviceInfo, 'label' | 'groupId'> | undefined {
    const track = this.stream?.getAudioTracks()[0]
    return track ? { label: track.label, groupId: track.getSettings().groupId ?? '' } : undefined
  }

  /**
   * Finish capture and resample the recording.
   * @param maxDurationSeconds - truncate timer overshoot to the Host limit.
   * @returns one recording after the final MediaRecorder chunk arrives.
   */
  async stop(maxDurationSeconds: number): Promise<Uint8Array<ArrayBuffer>> {
    const recorder = this.recorder
    const context = this.context
    if (!recorder || !context || recorder.state !== 'recording') { await this.dispose(); throw new RecordingError('empty') }
    try {
      await new Promise<void>((resolve, reject) => {
        recorder.onstop = () => { resolve() }
        recorder.onerror = () => { reject(new RecordingError('empty')) }
        recorder.stop()
      })
      this.stream?.getTracks().forEach((track) => { track.stop() })
      this.lifetime.signal.throwIfAborted()
      const blob = new Blob(this.chunks, { type: recorder.mimeType })
      if (blob.size === 0) throw new RecordingError('empty')
      const decoded = await context.decodeAudioData(await blob.arrayBuffer())
      this.lifetime.signal.throwIfAborted()
      const offline = new OfflineAudioContext(1, Math.max(1, Math.floor(Math.min(decoded.duration, maxDurationSeconds) * 16000)), 16000)
      const source = offline.createBufferSource()
      source.buffer = decoded
      source.connect(offline.destination)
      source.start()
      const resampled = await offline.startRendering()
      this.lifetime.signal.throwIfAborted()
      return encodeWave(resampled.getChannelData(0))
    } finally { await this.dispose() }
  }

  /**
   * Release this recording and invalidate pending permission grants.
   * @returns the shared release promise, including any AudioContext close failure.
   */
  dispose(): Promise<void> {
    if (!this.disposal) {
      const closing = Promise.withResolvers<void>()
      this.disposal = closing.promise
      void this.release().then(closing.resolve, closing.reject)
    }
    return this.disposal
  }

  private async release(): Promise<void> {
    this.lifetime.abort(new RecordingError('cancelled'))
    if (this.recorder?.state === 'recording') this.recorder.stop()
    this.stream?.getTracks().forEach((track) => { track.stop() })
    this.stream = undefined
    if (this.worklet !== undefined) {
      try { this.worklet.disconnect() } catch (_disconnectError) {
        // Disconnecting an already detached audio worklet node does not affect teardown.
      }
      this.worklet.port.onmessage = null
      this.worklet = undefined
    }
    if (this.workletUrl !== undefined) {
      try { URL.revokeObjectURL(this.workletUrl) } catch (_revokeError) {
        // Revoking an already released object URL does not affect teardown.
      }
      this.workletUrl = undefined
    }
    this.segmenter?.reset()
    this.segmenter = undefined
    this.phraseSampleRate = 16_000
    const context = this.context
    this.context = undefined
    this.analyser = undefined
    this.chunks = []
    try { if (context && context.state !== 'closed') await context.close() }
    finally { this.onDispose() }
  }
}
