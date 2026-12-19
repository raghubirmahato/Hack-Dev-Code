/** Framework-neutral Live talk client state machine: hands-free VAD, speculation, steering, auto-speak, barge-in, and stop phrases. */
import { createSnapshotStore, type SnapshotStore } from '@hackdevcode/dsh-client-store'
import type { SessionId } from '@hackdevcode/dsh-session/types'
import type { LiveTalkOutcomeRequest, LiveTalkPhase } from '../types.ts'

/** Status of the optional read-only preflight started on speech onset. */
export type LiveTalkSpeculationStatus = 'idle' | 'running' | 'ready' | 'stale' | 'failed'

/** Observable snapshot rendered by the composer Live button, desktop overlay, and status indicator. */
export interface LiveTalkState {
  readonly active: boolean
  readonly phase: LiveTalkPhase
  /** True while the person paused or took over control; microphone capture and speech stay silent. */
  readonly paused: boolean
  readonly lastLanguage?: string
  readonly lastTranscript?: string
  /** Latest interim transcript reported by the capture port before an utterance is finalized. */
  readonly interimTranscript?: string
  readonly error?: string
  /** Speculative read-only preflight status for the utterance currently being spoken. */
  readonly speculation: LiveTalkSpeculationStatus
  /** Bounded read-only summary returned by the last ready speculation. */
  readonly prefetchSummary?: string
  /** Utterances accepted into the serialized processing queue and not yet settled. */
  readonly pendingUtterances: number
  /** Delivery mode used for the latest submitted utterance. */
  readonly lastDeliveryMode?: 'queue' | 'steer'
  /** True when the latest submitted utterance steered a turn that was already running. */
  readonly interruptedTurn?: boolean
}

/** Minimal PCM player interface supporting immediate barge-in shutdown. */
export interface LivePcmPlayer {
  enqueue(pcm: Uint8Array, sampleRate: number): void
  bufferedSeconds(): number
  close(): void
  /** Set playback volume from 0 to 1; lets Live talk duck its voice while it checks whether someone talked over it. */
  setVolume?(volume: number): void
}

/** Callbacks invoked by hands-free microphone capture while Live talk is active. */
export interface LiveCaptureCallbacks {
  /** Fired as soon as VAD detects speech onset; triggers immediate barge-in if speaking. */
  readonly onSpeechStart: () => void
  /** Fired when VAD detects end of an utterance, yielding canonical 16 kHz mono WAV bytes. */
  readonly onUtterance: (wav: Uint8Array) => void
  /** Fired if microphone capture is interrupted. */
  readonly onError: (error: Error) => void
  /** Optional interim transcript text reported while speech is still in progress. */
  readonly onPartialTranscript?: (text: string) => void
  /** Optional early copy of the utterance so far, offered at a short pause before the utterance ends. */
  readonly onEarlyPause?: (wav: Uint8Array) => void
  /** Optional notice that speech resumed after `onEarlyPause`, so the early copy is incomplete. */
  readonly onEarlyPauseCancelled?: () => void
}

/** One recognition result. */
type LiveTranscript = { readonly text: string; readonly language?: string }

/** Audio frame yielded by Host speech synthesis for live playback. */
export interface LiveAudioFrame {
  readonly pcm: string
  readonly sampleRate?: number
}

/** Safe read-only result returned by one speculative preflight. */
export interface LiveSpeculationResult {
  /** Bounded context summary for the upcoming utterance, when the Host prepared one. */
  readonly summary?: string
}

/** Context sent with one Live talk recognition so each phrase is not decoded alone. */
export interface LiveTranscriptionContext {
  /** The previous recognized phrase, sent as the recognizer prompt for recognizers that use one (names, topic). */
  readonly previousText?: string
}

/** Most replies kept waiting to be spoken while another reply plays. */
const MAX_PENDING_REPLIES = 8

/** How long a recognized phrase stays useful as context for the next one. */
const PREVIOUS_PHRASE_CONTEXT_MS = 2 * 60_000

/** Longest previous-phrase context sent, keeping the end of the phrase, which sits next to the new speech. */
const PREVIOUS_PHRASE_CONTEXT_CHARS = 240

/** Injectable browser & Remote ports driving {@link LiveTalkController}. */
export interface LiveTalkPorts {
  readonly sessionId: SessionId
  setHostActive(sessionId: SessionId, active: boolean): Promise<void>
  startCapture(callbacks: LiveCaptureCallbacks): Promise<() => Promise<void>>
  /**
   * Transcribe one utterance with dictation clean-up turned OFF for minimum latency. `context` carries the previous
   * phrase, which the port passes to the recognizer as its prompt.
   */
  transcribe(
    wav: Uint8Array,
    signal: AbortSignal,
    context?: LiveTranscriptionContext,
  ): Promise<{ readonly text: string; readonly language?: string }>
  /**
   * Optional: load the speech model now and keep it loaded, so the next utterance does not wait for it. Called when
   * Live talk starts and every few minutes while it runs; failures are ignored.
   */
  warmRecognizer?(signal: AbortSignal): Promise<void>
  /** Send transcribed speech into the active conversation (`steer` when running, `queue` when idle). */
  sendMessage(text: string, mode: 'queue' | 'steer'): Promise<void>
  /** Whether the active conversation currently has a running agent turn. */
  isTurnRunning(): boolean
  /** Stream synthesized speech for an assistant reply (summarized for long replies, routed by language). */
  speak(text: string, languageHint: string | undefined, signal: AbortSignal): AsyncIterable<LiveAudioFrame>
  createPlayer(): LivePcmPlayer
  /**
   * Speak plain text with a voice that needs no download, such as the system voice. Used when the Host voice gives
   * no audio in time (still downloading, not set up, failed). Resolves when speech ends or `signal` aborts.
   */
  speakFallback?: (text: string, languageHint: string | undefined, signal: AbortSignal) => Promise<void>
  /**
   * Optional: the loudest sound the computer itself played between two moments (milliseconds since the epoch), from
   * 0 to 1, or undefined where it cannot be read. Speech heard while music or video plays then needs the wake phrase.
   */
  outputPeak?: (from: number, to: number) => Promise<number | undefined>
  /** Optional outcome reporter for V7 self-improvement ingestion. */
  reportOutcome?: (outcome: LiveTalkOutcomeRequest) => Promise<void>
  /**
   * Optional safe read-only preflight started synchronously on speech onset, before the final transcript arrives.
   * Results are ignored once stale, and errors never interrupt voice flow.
   */
  prefetch?: (signal: AbortSignal) => Promise<LiveSpeculationResult | void> | LiveSpeculationResult | void
  /** Optional observer for interim transcript updates reported by capture. */
  onPartialTranscript?: (text: string) => void
}

/** How long Live talk waits for the Host voice's first audio before speaking with the fallback voice. */
export const FIRST_AUDIO_TIMEOUT_MS = 6_000

/** Playback volume while Live talk checks whether speech it heard was the person or its own voice. */
export const DUCK_VOLUME = 0.15
/** How long a duck waits for the heard speech to become an utterance before the voice comes back. */
const DUCK_RELEASE_MS = 4_000
/** How long after Live talk stops speaking an utterance can still be its own voice coming back. */
const ECHO_TAIL_MS = 2_500
/** How long Live talk remembers what it said, for recognizing its own voice in a late transcript. */
const SPOKEN_MEMORY_MS = 60_000
/** Output level above which the computer is playing music or video rather than being quiet. */
export const MEDIA_PEAK = 0.02
/** Pause the phrase detector waits after speech before it ends an utterance, in milliseconds. */
const UTTERANCE_SILENCE_MS = 650

/**
 * The wake phrase at the start of a transcript, such as "Hack Dev" or "hey Hack Dev Code", with what follows it. Common
 * mishearings count too ("Hacked Dev", "Hackdev", "Hack Def"), because recognizers rarely write the name exactly.
 * Speech heard while the computer plays music or video counts as a request only with it.
 */
const WAKE_PHRASE
  = /^\s*(?:(?:hey|hi|ok|okay)[\s,]+)?h[ae](?:cked|ck|g|k|x)[\s-]*(?:dev|deb|def|death|tape|dave)(?:[\s-]*code)?\b[\s,.!?:;-]*/iu

/**
 * Split off the wake phrase.
 * @param text - the transcript.
 * @returns the request after the wake phrase, or undefined when the transcript does not start with it.
 */
export function afterWakePhrase(text: string): string | undefined {
  const match = WAKE_PHRASE.exec(text)
  return match === null ? undefined : text.slice(match[0].length).trim()
}

/** Share of an utterance's words found in what Live talk is saying that marks it as its own voice. */
const ECHO_WORD_SHARE = 0.6

/**
 * Whether a transcript is Live talk's own speech picked up by the microphone: most of its words occur in the text
 * being spoken. Browser echo cancellation misses audio played this way on many laptops.
 * @param heard - the transcript.
 * @param spoken - what Live talk is saying or just said.
 * @returns true for its own voice.
 */
export function isOwnVoice(heard: string, spoken: string): boolean {
  const words = (text: string): string[] => text.normalize('NFC').toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter(word => word.length > 0)
  const heardWords = words(heard)
  if (heardWords.length === 0) return false
  const spokenWords = new Set(words(spoken))
  const shared = heardWords.filter(word => spokenWords.has(word)).length
  return shared / heardWords.length >= ECHO_WORD_SHARE
}

/**
 * Whole transcripts Whisper-style recognizers emit for non-speech audio: subtitle credits and sign-offs learned
 * from video captions, which they produce for music, silence and room noise. Matched only as the entire text.
 */
const PHANTOM_TRANSCRIPTS = new Set([
  'thank you', 'thank you very much', 'thanks for watching', 'thank you for watching', 'thanks for listening',
  'please subscribe', 'subscribe', 'like and subscribe', 'see you next time', 'you',
])

/** Filler sounds that carry no request on their own. */
const FILLER_WORDS = new Set(['um', 'umm', 'uh', 'uhh', 'hmm', 'hm', 'mm', 'mmm', 'ah', 'eh', 'er', 'oh'])

/**
 * Whether a transcript is non-speech the recognizer turned into text rather than something the person said:
 * only bracketed or parenthesized tags such as `[Music]` or `(applause)`, lyrics between music notes, filler
 * sounds, a subtitle credit, or a phantom sign-off. Live talk drops these instead of sending them as requests,
 * so a song the agent started playing cannot steer the running task.
 * @param text - Recognized transcript.
 * @returns true when the transcript should be ignored.
 */
export function isNonSpeechTranscript(text: string): boolean {
  // Recognizers wrap sung lyrics in music notes, so a span between notes is lyrics, not a request.
  const withoutTags = text.normalize('NFC')
    .replace(/[\u266a\u266b\u{1f3b5}\u{1f3b6}][^\u266a\u266b\u{1f3b5}\u{1f3b6}]*[\u266a\u266b\u{1f3b5}\u{1f3b6}]/gu, ' ')
    .replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/gu, ' ')
  const words = withoutTags.toLowerCase().split(/[^\p{L}\p{M}\p{N}']+/u).filter(word => word.length > 0)
  if (words.length === 0) return true
  if (words.every(word => FILLER_WORDS.has(word))) return true
  const phrase = words.join(' ')
  if (PHANTOM_TRANSCRIPTS.has(phrase)) return true
  return /^(?:subtitles?|captions?|transcri(?:bed|pt|ption)) by\b/u.test(phrase)
}

/** Keep-warm period, under the recognizer's default five-minute idle shutdown. */
const KEEP_WARM_INTERVAL_MS = 4 * 60_000

/**
 * A 16 kHz mono PCM16 WAV of silence.
 * @param ms - Length in milliseconds.
 * @returns WAV bytes.
 */
export function silentWave(ms: number): Uint8Array {
  const samples = Math.max(1, Math.round((ms * 16_000) / 1000))
  const bytes = new Uint8Array(44 + samples * 2)
  const view = new DataView(bytes.buffer)
  const text = (offset: number, value: string): void => {
    for (let index = 0; index < value.length; index += 1) view.setUint8(offset + index, value.charCodeAt(index))
  }
  text(0, 'RIFF')
  view.setUint32(4, 36 + samples * 2, true)
  text(8, 'WAVE')
  text(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, 16_000, true)
  view.setUint32(28, 32_000, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  text(36, 'data')
  view.setUint32(40, samples * 2, true)
  return bytes
}

/** Longest reply text the fallback voice reads; the full reply stays on screen. */
const FALLBACK_SPEECH_CHARS = 400

/** Newest spoken reply ids remembered for deduplication; older ids are forgotten in long sessions. */
const MAX_SPOKEN_MESSAGES = 64

/**
 * Turn a Markdown reply into short plain text for a voice that cannot summarize: drops code, links and markup, and
 * keeps whole sentences up to {@link FALLBACK_SPEECH_CHARS}.
 * @param markdown - the reply as shown.
 * @returns text to speak.
 */
export function speakableText(markdown: string): string {
  const plain = markdown
    .replace(/```[\s\S]*?```/gu, ' ')
    .replace(/`([^`]*)`/gu, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/^\s*(?:[#>*+-]|\d+\.)\s+/gmu, '')
    .replace(/[*_~]+/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
  if (plain.length <= FALLBACK_SPEECH_CHARS) return plain
  let cut = plain.slice(0, FALLBACK_SPEECH_CHARS)
  const tail = cut.charCodeAt(cut.length - 1)
  // Do not leave a lone high surrogate in fallback speech (for example when an emoji ends the preview).
  if (tail >= 0xd800 && tail <= 0xdbff) cut = cut.slice(0, -1)
  // A full sentence boundary exactly at the cap already ends cleanly; do not append a second ellipsis.
  const trimmed = cut.trimEnd()
  if (trimmed.endsWith('.') || trimmed.endsWith('!') || trimmed.endsWith('?')) return trimmed
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '))
  return end > 40 ? cut.slice(0, end + 1) : `${trimmed}...`
}

const STOP_PHRASES: readonly string[] = [
  'stop listening',
  'goodbye',
  'good bye',
  'bye',
  'bye bye',
  'stop live talk',
  'end live talk',
  'exit live talk',
  'ruko',
  'ruk jao',
  'rukiye',
  'rukiyey',
  'roknuhos',
  'rok',
  'band karo',
  'band kar do',
  'band kijiye',
  'band gara',
  'band garnuhos',
  'bas karo',
  'bas kijiye',
  'bas ruko',
  'sunna chhoda',
  'sunna chhodnuhos',
  '\u0930\u0941\u0915\u094b', // ruko
  '\u0930\u0941\u0915 \u091c\u093e\u0913', // ruk jao
  '\u0930\u0941\u0915\u093f\u090f', // rukiye
  '\u0930\u0941\u0915\u093f\u092f\u0947', // rukiyey
  '\u092c\u0902\u0926 \u0915\u0930\u094b', // band karo
  '\u092c\u0928\u094d\u0926 \u0915\u0930\u094b', // band karo
  '\u092c\u0902\u0926 \u0915\u0940\u091c\u093f\u092f\u0947', // band kijiye
  '\u092c\u0928\u094d\u0926 \u0915\u0940\u091c\u093f\u092f\u0947', // band kijiye
  '\u0930\u094b\u0915\u094d\u0928\u0941\u0939\u094b\u0938\u094d', // roknuhos
  '\u0930\u094b\u0915', // rok
  '\u092c\u0928\u094d\u0926 \u0917\u0930', // band gara
  '\u092c\u0902\u0926 \u0917\u0930', // band gara
  '\u092c\u0928\u094d\u0926 \u0917\u0930\u094d\u0928\u0941\u0939\u094b\u0938\u094d', // band garnuhos
  '\u092c\u0902\u0926 \u0917\u0930\u094d\u0928\u0941\u0939\u094b\u0938\u094d', // band garnuhos
  '\u0938\u0941\u0928\u094d\u0928 \u091b\u094b\u0921', // sunna chhoda
  '\u0938\u0941\u0928\u094d\u0928 \u091b\u094b\u0921\u094d\u0928\u0941\u0939\u094b\u0938\u094d', // sunna chhodnuhos
  // Widely spoken stop commands; each must be the whole utterance (edge fillers allowed above).
  'deja de escuchar', 'para de escuchar', 'detente', 'detener', 'alto',
  'arr\u00eate d\'\u00e9couter', 'arrete d\'ecouter', 'arr\u00eate', 'arrete',
  'h\u00f6r auf', 'hor auf', 'aufh\u00f6ren', 'aufhoren', 'stopp',
  'pare de ouvir', 'parar de ouvir', 'pare',
  '\u09a5\u09be\u09ae\u09c1\u09a8',
  '\u09b6\u09cb\u09a8\u09be \u09ac\u09a8\u09cd\u09a7 \u0995\u09b0\u09c1\u09a8',
  '\u0ba8\u0bbf\u0bb1\u0bc1\u0ba4\u0bcd\u0ba4\u0bc1',
  '\u0b95\u0bc7\u0b9f\u0bcd\u0baa\u0ba4\u0bc8 \u0ba8\u0bbf\u0bb1\u0bc1\u0ba4\u0bcd\u0ba4\u0bc1',
  '\u0c86\u0baa\u0bc1',
  '\u505c\u6b62', '\u505c\u6b62\u8046\u542c',
  '\u6b62\u3081\u3066', '\u505c\u6b62\u3057\u3066', '\u3082\u3046\u3044\u3044',
  '\uba48\uccd0', '\uadf8\ub9cc \ub4e4\uc5b4', '\uc911\uc9c0',
  '\u062a\u0648\u0642\u0641', '\u062a\u0648\u0642\u0641\u064a',
  '\u062a\u0648\u0642\u0641 \u0639\u0646 \u0627\u0644\u0627\u0633\u062a\u0645\u0627\u0639',
  '\u0441\u0442\u043e\u043f', '\u043f\u0435\u0440\u0435\u0441\u0442\u0430\u043d\u044c',
  '\u043f\u0435\u0440\u0435\u0441\u0442\u0430\u043d\u044c \u0441\u043b\u0443\u0448\u0430\u0442\u044c',
  'berhenti', 'berhenti mendengarkan', 'dur', 'dinlemeyi b\u0131rak', 'fermati',
  'stop met luisteren',
]

/** Polite or conversational edge words that may wrap a stop phrase without changing its meaning. */
const STOP_EDGE_FILLERS = new Set([
  'please', 'pls', 'now', 'ok', 'okay', 'hey', 'just', 'kripya', 'krpya', 'zara', 'na', 'yaar',
  '\u0915\u0943\u092a\u092f\u093e', // kripya
  '\u0905\u092c', // ab
  '\u0920\u0940\u0915', // theek
  '\u0939\u0948', // hai
  '\u0905\u091a\u094d\u091b\u093e', // achha
  '\u0928\u093e', // na
])

const CORRECTION_PHRASES: readonly string[] = [
  "no that's wrong",
  'no thats wrong',
  'no that is wrong',
  "that's wrong",
  'thats wrong',
  'that is wrong',
  'no not that',
  "no that's not right",
  'no thats not right',
  "that's not right",
  'thats not right',
  'wrong one',
  'not what i asked',
  'i did not ask',
  "i didn't ask",
  'no i said',
  'no i meant',
  'i meant',
  'what i meant was',
  'ye galat hai',
  'yeh galat hai',
  'wo galat hai',
  'woh galat hai',
  'sahi nahi hai',
  'sahi nahin hai',
  'theek nahi hai',
  'thik nahi hai',
  'maine nahi kaha',
  'main ne nahi kaha',
  'yo galat cha',
  'yo galat chha',
  'tyo galat cha',
  'tyo galat chha',
  'sahi hoina',
  'tyo hoina',
  'thik hoina',
  'theek hoina',
  'maile bhaneko hoina',
  '\u0917\u0932\u0924 \u0939\u0948',
  '\u092f\u0947 \u0917\u0932\u0924 \u0939\u0948',
  '\u092f\u0939 \u0917\u0932\u0924 \u0939\u0948',
  '\u0935\u094b \u0917\u0932\u0924 \u0939\u0948',
  '\u0938\u0939\u0940 \u0928\u0939\u0940\u0902 \u0939\u0948',
  '\u0920\u0940\u0915 \u0928\u0939\u0940\u0902 \u0939\u0948',
  '\u0917\u0932\u0924 \u091b',
  '\u092f\u094b \u0917\u0932\u0924 \u091b',
  '\u0924\u094d\u092f\u094b \u0917\u0932\u0924 \u091b',
  '\u0924\u094d\u092f\u094b \u0939\u094b\u0907\u0928',
  '\u0938\u0939\u0940 \u0939\u094b\u0907\u0928',
  '\u0920\u0940\u0915 \u0939\u094b\u0907\u0928',
  '\u092e\u0948\u0902\u0928\u0947 \u0928\u0939\u0940\u0902 \u0915\u0939\u093e',
  '\u092e\u0948\u0932\u0947 \u092d\u0928\u0947\u0915\u094b \u0939\u094b\u0907\u0928',
  // Corrections in additional languages, matched at the start of an utterance.
  'eso est\u00e1 mal', 'eso esta mal', 'esto est\u00e1 mal', 'eso es incorrecto', 'no dije eso', 'no es correcto',
  'c\'est faux', 'c est faux', 'c\'est incorrect', 'je n\'ai pas dit', 'ce n\'est pas \u00e7a',
  'das ist falsch', 'das war falsch', 'das habe ich nicht gesagt',
  'isso est\u00e1 errado', 'isso esta errado', 'n\u00e3o disse isso', 'nao disse isso',
  '\u098f\u099f\u09be \u09ad\u09c1\u09b2', '\u09ad\u09c1\u09b2 \u09b9\u09df\u09c7\u099b\u09c7', '\u0986\u09ae\u09bf \u09ac\u09b2\u09bf\u09a8\u09bf',
  '\u0b87\u0ba4\u0bc1 \u0ba4\u0bb5\u0bb1\u0bc1',
  '\u4e0d\u5bf9', '\u90a3\u4e0d\u5bf9', '\u8bf4\u9519\u4e86', '\u4e0d\u662f\u8fd9\u6837',
  '\u9055\u3046', '\u305d\u308c\u306f\u9593\u9055\u3044', '\u9593\u9055\u3063\u3066\u3044\u307e\u3059',
  '\ud2c0\ub838\uc5b4', '\uadf8\uac8c \uc544\ub2c8\uc57c',
  '\u0647\u0630\u0627 \u062e\u0637\u0623', '\u0644\u0645 \u0623\u0642\u0644 \u0630\u0644\u0643',
  '\u044d\u0442\u043e \u043d\u0435\u043f\u0440\u0430\u0432\u0438\u043b\u044c\u043d\u043e', '\u044f \u043d\u0435 \u0433\u043e\u0432\u043e\u0440\u0438\u043b',
  'itu salah', 'saya tidak bilang itu', 'bu yanl\u0131\u015f', '\u00f6yle demedim',
  '\u00e8 sbagliato', 'non ho detto questo',
  'stop',
]

/** Standalone spoken preference instruction alternatives. */
const PREFERENCE_REQUEST_ALTERNATIVES = [
  'be\\s+(?:more\\s+)?(?:brief|concise|detailed)',
  'shorter',
  'keep it short',
  'less details?',
  'more details?',
  'explain more',
  'elaborate',
  'tell me more',
  '(?:speak|reply|respond|answer|talk)(?:\\s+to\\s+me)?\\s+in\\s+[a-z]+',
  'ask me (?:before|first)',
  'ask before',
  'confirm before',
  'check with me before',
].join('|')
/** Standalone spoken preference instructions also reported as corrections so RSI can learn them. */
const PREFERENCE_REQUEST_PATTERN = new RegExp(`^(?:please\\s+)?(?:${PREFERENCE_REQUEST_ALTERNATIVES})\\b`, 'iu')
/** Hindi, Nepali, and Romanized preference instructions recognized anywhere in an utterance. */
const MULTILINGUAL_PREFERENCE_PATTERN = new RegExp([
  '\u091b\u094b\u091f\u093e', '\u091b\u094b\u091f\u094b', '\u091b\u094b\u091f\u0915\u0930\u0940\u092e\u093e',
  '\u0938\u0902\u0915\u094d\u0937\u0947\u092a', '\u0938\u0902\u0915\u094d\u0937\u093f\u092a\u094d\u0924', '\u0925\u094b\u0930\u0948',
  '\u0935\u093f\u0938\u094d\u0924\u093e\u0930', '\u0935\u093f\u0938\u094d\u0924\u0943\u0924', '\u092c\u093f\u0938\u094d\u0924\u093e\u0930',
  '\u092a\u0939\u0932\u0947 \u092a\u0942\u091b', '\u092a\u0939\u0932\u0947 \u092a\u0941\u091b',
  '\u092a\u0939\u093f\u0932\u0947 \u0938\u094b\u0927', '\u092e\u0941\u091d\u0938\u0947 \u092a\u0942\u091b',
  '\u092e\u0941\u091d\u0938\u0947 \u092a\u0941\u091b', '\u092e\u0932\u093e\u0908 \u0938\u094b\u0927',
  '\u092a\u0942\u091b\u0915\u0930', '\u092a\u0941\u091b\u0915\u0930', '\u0938\u094b\u0927\u0947\u0930',
  '\u092a\u0941\u0937\u094d\u091f\u093f', '\u0905\u0928\u0941\u092e\u0924\u093f', '\u092a\u0915\u094d\u0915\u093e \u0917\u0930',
  '\u0938\u0932\u094d\u0932\u093e\u0939 \u0932\u0947', '\u0907\u091c\u093e\u091c\u0924',
  '(?:\\u0939\\u093f\\u0902\\u0926\\u0940|\\u0939\\u093f\\u0928\\u094d\\u0926\\u0940|\\u0928\\u0947\\u092a\\u093e\\u0932\\u0940'
  + '|\\u0905\\u0902\\u0917\\u094d\\u0930\\u0947\\u091c\\u0940|\\u0907\\u0902\\u0917\\u094d\\u0932\\u093f\\u0936)'
  + '(?:\\s*(?:\\u092e\\u0947\\u0902|\\u092e\\u093e))?\\s*(?:\\u092c\\u094b\\u0932|\\u092c\\u093e\\u0924|\\u091c\\u0935\\u093e\\u092c'
  + '|\\u0909\\u0924\\u094d\\u0924\\u0930|\\u0915\\u0939\\u094b|\\u0932\\u093f\\u0916\\u094b|\\u0938\\u092e\\u091d|\\u092d\\u0928'
  + '|\\u0915\\u0941\\u0930\\u093e|\\u092c\\u0924\\u093e|\\u092c\\u0941\\u091d|\\u0926\\u0947\\u090a|\\u0926\\u093f\\u0928\\u0941\\u0939\\u094b\\u0938\\u094d)',
  '(?:chhota|chota|chhoto|choto)\\b.*\\b(?:jawab|jawaab|batao|batau|bolo|kaho|likho|samjhao|deu|dinuhos)\\b',
  '\\b(?:sankshep|sankshipt|thore|vistrit|bistrit)\\b', '\\bvi?sta+r\\w*', '\\bbi?sta+r\\w*',
  '\\bdetail\\s+(?:ma|mein|me|se)\\b',
  '\\b(?:hindi|nepali|english|nepalima|hindima)\\b(?:\\s+(?:me|mein|ma))?\\s+'
  + '(?:bolo|bol|bolnu|bolnuhos|baat\\s+(?:karo|kar|gara|gar)|kura\\s+(?:gara|gar|karo|kar)'
  + '|jawab\\s+(?:do|de|deu|dinuhos|dinu)|jawaab\\s+(?:do|de)|batao|batau|bhan|bhannuhos|samjhao|samjha)\\b',
  '\\b(?:mujhse|mujh\\s+se)\\s+(?:pooch|puch)', '\\b(?:pehle|pahle|pahile)\\s+(?:pooch|puch|sodh)',
  '\\bmalai\\s+sodh\\b', '\\bsodhera\\b', '\\b(?:poochkar|puchkar)\\b', '\\bpushti\\b', '\\banumati\\b',
  '\\bijazat\\b', '\\bpakka\\s+gar\\b', '\\bsallah\\s+le\\b',
].join('|'), 'iu')

function normalizeSpoken(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc`]/gu, "'")
    .replace(/[\u200b-\u200d\ufeff]/gu, '')
    .replace(/[\u2010-\u2015\u2212-]+/gu, ' ')
    .replace(/[.,!?;:"\u0964\u0965\u2026\u201c\u201d\u3001\u3002\uff01\uff1f\uff0c\uff1a\uff1b\u061f\u060c]+/gu, '')
    .replace(/\s+/gu, ' ')
}

/** Conversational lead-ins that do not change whether the rest is a correction or preference request. */
const CORRECTION_LEAD_IN = /^(?:(?:hold\s+on|wait\s+a\s+second|wait|actually|sorry|hmm+|uh+|um+|well|oh)\b[\s\p{P}]*)+/iu

function stripCorrectionLeadIn(text: string): string {
  let remaining = text.trim()
  while (true) {
    const next = remaining.replace(CORRECTION_LEAD_IN, '').replace(/^[\s\p{P}]+/u, '').trim()
    if (next === remaining) return next
    remaining = next
  }
}

/**
 * Determine whether a spoken utterance asks to end Live talk mode.
 * @param text - raw transcribed utterance.
 * @returns true for phrases like `"stop listening"` or `"goodbye"`.
 */
export function isStopPhrase(text: string): boolean {
  const normalized = normalizeSpoken(text)
  if (normalized.length === 0) return false
  const tokens = normalized.split(' ')
  let start = 0
  let end = tokens.length
  while (start < end && STOP_EDGE_FILLERS.has(tokens[start] ?? '')) start += 1
  while (end > start && STOP_EDGE_FILLERS.has(tokens[end - 1] ?? '')) end -= 1
  if (start === end) return false
  return STOP_PHRASES.includes(tokens.slice(start, end).join(' '))
}

/**
 * Determine whether a spoken utterance signals a live-talk failure or user correction for self-improvement tracking.
 * @param text - raw transcribed utterance.
 * @returns `'user-stop'`, `'user-correction'`, or `undefined`.
 */
export function classifyLiveCorrection(text: string): 'user-stop' | 'user-correction' | undefined {
  const stripped = stripCorrectionLeadIn(text)
  const normalized = normalizeSpoken(stripped).trim()
  if (normalized === 'stop') return 'user-stop'
  if (CORRECTION_PHRASES.some(phrase => normalized === phrase || normalized.startsWith(`${phrase} `))) {
    return 'user-correction'
  }
  if (PREFERENCE_REQUEST_PATTERN.test(stripped) || MULTILINGUAL_PREFERENCE_PATTERN.test(text)) {
    return 'user-correction'
  }
  return undefined
}

function decodeBase64(base64: string): Uint8Array {
  const binary = atob(base64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

function isAborted(signal: AbortSignal): boolean {
  return signal.aborted
}

/** Copy the core state without the transient interim transcript or latest delivery labels. */
function coreState(snap: LiveTalkState, keepError = true): LiveTalkState {
  return {
    active: snap.active,
    phase: snap.phase,
    paused: snap.paused,
    speculation: snap.speculation,
    pendingUtterances: snap.pendingUtterances,
    ...(snap.lastLanguage === undefined ? {} : { lastLanguage: snap.lastLanguage }),
    ...(snap.lastTranscript === undefined ? {} : { lastTranscript: snap.lastTranscript }),
    ...(!keepError || snap.error === undefined ? {} : { error: snap.error }),
    ...(snap.prefetchSummary === undefined ? {} : { prefetchSummary: snap.prefetchSummary }),
  }
}

/**
 * Coordinates continuous hands-free listening, fast `cleanup: false` transcription, speculative read-only preflight,
 * inbox steering into running turns, auto-spoken summarized replies, instant barge-in on speech onset, and stop phrases.
 */
export class LiveTalkController {
  /** Observable snapshot for React composer indicators, overlay status, and tests. */
  readonly state: SnapshotStore<LiveTalkState> = createSnapshotStore<LiveTalkState>({
    active: false,
    phase: 'idle',
    paused: false,
    speculation: 'idle',
    pendingUtterances: 0,
  })

  private stopCapture: (() => Promise<void>) | undefined
  private sessionAbort: AbortController | undefined
  private speakAbort: AbortController | undefined
  /** True while the system voice speaks; browser echo cancellation does not cover it, so the microphone hears it. */
  private systemVoiceSpeaking = false
  /** What Live talk is saying now, or said last, for telling its own voice from the person's. */
  private spokenText = ''
  /** When Live talk last stopped speaking. */
  private spokeUntil = 0
  /** What Live talk said recently and when; `until` is infinite while it is still speaking. */
  private readonly recentReplies: { text: string; from: number; until: number }[] = []
  /** Restores the volume when heard speech never became an utterance. */
  private duckTimer: ReturnType<typeof setTimeout> | undefined
  private activePlayer: LivePcmPlayer | undefined
  private drainTimer: ReturnType<typeof setTimeout> | undefined
  private spokenMessages = new Set<string>()
  private utteranceQueue: Promise<void> = Promise.resolve()
  private lastUserUtterance = ''
  /** Replies that arrived while another was being spoken, oldest first. */
  private readonly pendingReplies: string[] = []
  /** When {@link lastUserUtterance} was recognized, so stale phrases stop serving as context. */
  private lastUserUtteranceAt = 0
  private lastSpokenLanguage: string | undefined
  private captureGeneration = 0
  /** Recognition started at a short pause, used by the utterance that pause ends unless speech resumes. */
  private early: { readonly result: Promise<LiveTranscript>; readonly abort: AbortController } | undefined
  private speculationAbort: AbortController | undefined
  private speculationToken = 0
  private pendingCount = 0

  /** @param ports - injected capture, transcription, inbox submission, TTS, speculation, and playback seams. */
  constructor(private readonly ports: LiveTalkPorts) {}

  /**
   * Enter Live talk mode: enable Host guidance and open continuous hands-free microphone capture.
   */
  async start(): Promise<void> {
    if (this.state.getSnapshot().active) return
    const abort = new AbortController()
    this.sessionAbort = abort
    this.pendingCount = 0
    this.state.set({ active: true, phase: 'listening', paused: false, speculation: 'idle', pendingUtterances: 0 })
    this.keepRecognizerWarm(abort.signal)
    try {
      await this.ports.setHostActive(this.ports.sessionId, true)
      if (abort.signal.aborted) return
      await this.openCapture(abort.signal)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.state.set({
        active: false, phase: 'idle', paused: false, speculation: 'idle', pendingUtterances: 0, error: message,
      })
      this.sessionAbort = undefined
      await this.ports.setHostActive(this.ports.sessionId, false).catch(() => {
        // Best-effort Host cleanup when Live talk failed to start.
      })
      throw error
    }
  }

  /**
   * Leave Live talk mode cleanly: stop microphone, silence any playing speech, cancel speculation, and disable Host guidance.
   */
  async stop(): Promise<void> {
    this.cancelSpeculation('idle')
    this.dropEarlyTranscription()
    this.sessionAbort?.abort(
      /* plain-error: AbortSignal cancellation reason for stopping Live talk. */ new Error('Live talk ended'),
    )
    this.sessionAbort = undefined
    this.captureGeneration += 1
    this.stopSpeaking()
    const disposer = this.stopCapture
    this.stopCapture = undefined
    this.pendingCount = 0
    this.state.set({ active: false, phase: 'idle', paused: false, speculation: 'idle', pendingUtterances: 0 })
    if (disposer !== undefined) {
      try { await disposer() } catch (_captureDisposeError) {
        // Microphone teardown errors must not prevent exiting Live talk cleanly.
      }
    }
    try { await this.ports.setHostActive(this.ports.sessionId, false) } catch (_hostCleanupError) {
      // Disconnected Host will reset Live talk guidance on reconnect or disposal.
    }
  }

  /** Toggle Live talk on or off. */
  async toggle(): Promise<void> {
    if (this.state.getSnapshot().active) await this.stop()
    else await this.start()
  }

  /**
   * Pause Live talk on takeover or pause control: stop capture and speech, cancel speculation, ignore queued input,
   * and keep the session active until {@link resume} or {@link stop}.
   */
  async pause(): Promise<void> {
    const initial = this.state.getSnapshot()
    if (!initial.active || initial.paused) return
    this.cancelSpeculation('stale')
    const snap = this.state.getSnapshot()
    const phase: LiveTalkPhase = this.ports.isTurnRunning() ? 'working' : 'listening'
    this.state.set({ ...coreState(snap), paused: true, phase })
    this.captureGeneration += 1
    this.stopSpeaking()
    const disposer = this.stopCapture
    this.stopCapture = undefined
    if (disposer !== undefined) {
      try { await disposer() } catch (_captureDisposeError) {
        // A paused capture that fails teardown must not block the takeover state.
      }
    }
  }

  /**
   * Resume Live talk after a pause or takeover: reopen microphone capture and continue listening.
   * Capture failures stay visible in state and return to the paused state instead of throwing.
   */
  async resume(): Promise<void> {
    const initial = this.state.getSnapshot()
    if (!initial.active || !initial.paused) return
    const abort = this.sessionAbort
    if (abort === undefined || abort.signal.aborted) return
    const phase: LiveTalkPhase = this.ports.isTurnRunning() ? 'working' : 'listening'
    // A fresh resume attempt retires an earlier capture error; a new failure records its own below.
    this.state.set({ ...coreState(initial, false), paused: false, phase })
    try {
      await this.openCapture(abort.signal)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const current = this.state.getSnapshot()
      if (current.active && !current.paused) {
        this.state.set({ ...current, paused: true, error: message })
      }
    }
  }

  /**
   * Barge-in handler: if the agent is currently speaking, stop audio playback and cancel TTS synthesis at once;
   * also marks any running speculative preflight stale.
   */
  bargeIn(): void {
    const snap = this.state.getSnapshot()
    if (!snap.active || snap.paused) return
    // Speech heard while the system voice talks is most likely that voice itself.
    if (this.systemVoiceSpeaking) return
    this.cancelSpeculation('stale')
    if (this.speakAbort !== undefined || this.activePlayer !== undefined || snap.phase === 'speaking') {
      // The speech may be Live talk's own voice from the speakers: duck rather than stop, and decide once the
      // utterance is transcribed (see processUtterance). A player that cannot duck stops at once, as before.
      const player = this.activePlayer
      if (player?.setVolume !== undefined) {
        player.setVolume(DUCK_VOLUME)
        if (this.duckTimer !== undefined) clearTimeout(this.duckTimer)
        this.duckTimer = setTimeout(() => { this.unduck() }, DUCK_RELEASE_MS)
        return
      }
      this.stopSpeaking()
      this.state.set({ ...this.state.getSnapshot(), phase: 'listening' })
    }
  }

  /** Bring the voice back to full volume after a duck turned out to be nothing or Live talk's own voice. */
  private unduck(): void {
    if (this.duckTimer !== undefined) { clearTimeout(this.duckTimer); this.duckTimer = undefined }
    this.activePlayer?.setVolume?.(1)
  }

  /** Whether Live talk is speaking now or stopped so recently that the microphone may still carry its voice. */
  private speakingRecently(): boolean {
    return this.activePlayer !== undefined || this.speakAbort !== undefined || Date.now() - this.spokeUntil < ECHO_TAIL_MS
  }

  /**
   * Reflect active turn execution status in the visible composer state (`working` vs `listening`).
   * @param running - whether the Session currently has an in-flight turn.
   */
  notifyTurnState(running: boolean): void {
    const snap = this.state.getSnapshot()
    if (!snap.active || snap.paused || snap.phase === 'speaking') return
    const nextPhase: LiveTalkPhase = running ? 'working' : 'listening'
    if (snap.phase !== nextPhase) this.state.set({ ...snap, phase: nextPhase })
  }

  /**
   * Automatically speak a finished assistant reply while Live talk is active.
   * Deduplicates by `messageId`, uses the last detected spoken language as a hint, and returns to
   * `listening` once playback completes or immediately upon barge-in. Paused sessions do not speak.
   * @param messageId - stable assistant message identifier.
   * @param markdown - assistant reply text (summarized by the Host for speech while full text stays on screen).
   */
  async onAssistantReply(messageId: string, markdown: string): Promise<void> {
    const snap = this.state.getSnapshot()
    if (!snap.active || snap.paused || this.spokenMessages.has(messageId) || markdown.trim().length === 0) return
    this.spokenMessages.add(messageId)
    if (this.spokenMessages.size > MAX_SPOKEN_MESSAGES) {
      const oldest = this.spokenMessages.values().next().value
      if (oldest !== undefined) this.spokenMessages.delete(oldest)
    }
    if (this.isSpeaking()) {
      // Another reply is being spoken, such as a finished background job: let it finish and speak this one next,
      // instead of cutting it off. Speech from the person, a pause or a stop clears what is waiting.
      if (this.pendingReplies.length < MAX_PENDING_REPLIES) this.pendingReplies.push(markdown)
      return
    }
    let next: string | undefined = markdown
    while (next !== undefined) {
      await this.speakReply(next)
      const current = this.state.getSnapshot()
      next = current.active && !current.paused && !this.isSpeaking()
        ? this.pendingReplies.shift()
        : undefined
    }
  }

  /** Whether a reply is playing or being prepared; read through a method so each read sees the current state. */
  private isSpeaking(): boolean {
    return this.speakAbort !== undefined || this.activePlayer !== undefined
  }

  /**
   * Speak one reply to the end or until barge-in, then return to listening or working.
   * @param markdown - assistant reply text.
   */
  private async speakReply(markdown: string): Promise<void> {
    const abort = new AbortController()
    this.speakAbort = abort
    this.spokenText = markdown
    const said = { text: markdown, from: Date.now(), until: Number.POSITIVE_INFINITY }
    this.recentReplies.push(said)
    while (this.recentReplies.length > 0 && Date.now() - (this.recentReplies[0]?.until ?? 0) > SPOKEN_MEMORY_MS) this.recentReplies.shift()
    const player = this.ports.createPlayer()
    this.activePlayer = player
    this.state.set({ ...this.state.getSnapshot(), phase: 'speaking' })

    try {
      await this.streamAndDrainSpeech(markdown, player, abort)
    } catch (_speakError) {
      // Speech playback errors or barge-in aborts cleanly return Live talk to hands-free listening.
    } finally {
      if (this.activePlayer === player) {
        this.activePlayer = undefined
        try { player.close() } catch (_closeError) {
          // Closing an already stopped audio output is a safe no-op.
        }
      }
      if (this.speakAbort === abort) this.speakAbort = undefined
      this.spokeUntil = Date.now()
      said.until = this.spokeUntil
      if (this.duckTimer !== undefined) { clearTimeout(this.duckTimer); this.duckTimer = undefined }
      const current = this.state.getSnapshot()
      if (current.active && !current.paused && current.phase === 'speaking') {
        this.state.set({ ...current, phase: this.ports.isTurnRunning() ? 'working' : 'listening' })
      }
    }
  }

  /**
   * Play Host speech frames; gives up when the first audible frame takes longer than `firstFrameMs`.
   * @returns whether any audio played.
   */
  private async playFrames(frames: AsyncIterable<LiveAudioFrame>, player: LivePcmPlayer, signal: AbortSignal,
    firstFrameMs: number): Promise<boolean> {
    const iterator = frames[Symbol.asyncIterator]()
    let heard = false
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      for (;;) {
        const next = iterator.next()
        const step = heard ? await next : await Promise.race([
          next,
          new Promise<'timeout'>((resolve) => { timer = setTimeout(() => { resolve('timeout') }, firstFrameMs) }),
        ])
        if (timer !== undefined) { clearTimeout(timer); timer = undefined }
        if (step === 'timeout') {
          void next.catch((_lateFrameError: unknown) => undefined)
          return false
        }
        if (step.done === true || signal.aborted) return heard
        const pcm = decodeBase64(step.value.pcm)
        if (pcm.byteLength > 0) {
          player.enqueue(pcm, step.value.sampleRate ?? 24_000)
          heard = true
        }
      }
    } finally {
      if (timer !== undefined) clearTimeout(timer)
      if (!heard) void iterator.return?.().catch((_closeError: unknown) => undefined)
    }
  }

  private async streamAndDrainSpeech(markdown: string, player: LivePcmPlayer, abort: AbortController): Promise<void> {
    const fallback = this.ports.speakFallback
    if (fallback === undefined) {
      for await (const frame of this.ports.speak(markdown, this.lastSpokenLanguage, abort.signal)) {
        if (abort.signal.aborted) break
        const pcm = decodeBase64(frame.pcm)
        if (pcm.byteLength > 0) player.enqueue(pcm, frame.sampleRate ?? 24_000)
      }
    } else {
      // The Host voice may still be downloading on first use; a reply is never held back for it.
      const hostSpeech = new AbortController()
      const forward = (): void => { hostSpeech.abort(abort.signal.reason) }
      abort.signal.addEventListener('abort', forward, { once: true })
      let heard = false
      try {
        const frames = this.ports.speak(markdown, this.lastSpokenLanguage, AbortSignal.any([abort.signal, hostSpeech.signal]))
        heard = await this.playFrames(frames, player, abort.signal, FIRST_AUDIO_TIMEOUT_MS)
      } catch (_hostSpeechError) {
        // A Host voice that is missing or failing is replaced by the fallback below.
        heard = false
      } finally {
        abort.signal.removeEventListener('abort', forward)
        if (!heard) {
          hostSpeech.abort(
            /* plain-error: AbortSignal cancellation reason for Host TTS fallback timeout. */ new Error(
              'Host voice gave no audio in time',
            ),
          )
        }
      }
      if (!heard && !abort.signal.aborted) {
        this.systemVoiceSpeaking = true
        try {
          await fallback(speakableText(markdown), this.lastSpokenLanguage, abort.signal)
        } finally {
          this.systemVoiceSpeaking = false
        }
        return
      }
    }
    if (abort.signal.aborted) return
    const remainingMs = Math.max(0, Math.ceil(player.bufferedSeconds() * 1000))
    if (remainingMs <= 0) return
    await new Promise<void>((resolve) => {
      const onAbort = (): void => {
        if (this.drainTimer !== undefined) { clearTimeout(this.drainTimer); this.drainTimer = undefined }
        resolve()
      }
      abort.signal.addEventListener('abort', onAbort, { once: true })
      this.drainTimer = setTimeout(() => {
        this.drainTimer = undefined
        abort.signal.removeEventListener('abort', onAbort)
        resolve()
      }, remainingMs)
    })
  }

  /**
   * Process one finalized spoken utterance WAV synchronously in queue order.
   * Exposed for deterministic tests alongside automatic VAD capture callbacks.
   * @param wav - canonical 16 kHz mono PCM16 WAV bytes.
   * @returns promise settling after the utterance has been transcribed and handled.
   */
  enqueueUtterance(wav: Uint8Array): Promise<void> {
    const snap = this.state.getSnapshot()
    if (!snap.active || snap.paused) return this.utteranceQueue
    // When the speech was heard: it ended a pause ago, and lasted as long as the 16 kHz 16-bit WAV after its header.
    const heardTo = Date.now() - UTTERANCE_SILENCE_MS
    const heard = { from: heardTo - Math.max(0, wav.byteLength - 44) / 32, to: heardTo }
    this.cancelSpeculation('stale')
    // The utterance a pause ended reuses the recognition that started early in that same pause.
    const early = this.early
    this.early = undefined
    this.pendingCount += 1
    this.state.set({ ...this.state.getSnapshot(), pendingUtterances: this.pendingCount })
    this.utteranceQueue = this.utteranceQueue
      .then(() => this.processUtterance(wav, early?.result, heard))
      .catch(() => {
        // Keep the serialized utterance queue alive after an individual transcription failure.
      })
      .then(() => {
        this.pendingCount = Math.max(0, this.pendingCount - 1)
        const current = this.state.getSnapshot()
        if (current.pendingUtterances !== this.pendingCount) {
          this.state.set({ ...current, pendingUtterances: this.pendingCount })
        }
      })
    return this.utteranceQueue
  }

  /**
   * Load the speech model while the person starts talking, and keep it loaded while Live talk runs: a recognizer
   * worker that idled out would make the next request wait for the model to load.
   * @param signal - Live talk session signal; aborting it stops the keep-warm timer.
   */
  private keepRecognizerWarm(signal: AbortSignal): void {
    const port = this.ports.warmRecognizer?.bind(this.ports)
    if (port === undefined) return
    const warm = (): void => {
      if (signal.aborted) return
      port(signal).catch(() => {
        // Warming is best effort; a real utterance reports recognizer failures.
      })
    }
    warm()
    const timer = setInterval(warm, KEEP_WARM_INTERVAL_MS)
    signal.addEventListener('abort', () => { clearInterval(timer) }, { once: true })
  }

  /**
   * Start recognizing the utterance so far at a short pause, so the result is ready, or nearly, when the pause
   * goes on long enough to end the utterance. A later early pause replaces it.
   * @param wav - 16 kHz mono WAV of the utterance up to the pause.
   */
  private startEarlyTranscription(wav: Uint8Array): void {
    this.dropEarlyTranscription()
    const session = this.sessionAbort?.signal
    const snap = this.state.getSnapshot()
    if (session === undefined || session.aborted || !snap.active || snap.paused) return
    const abort = new AbortController()
    // The session listener lives only as long as this recognition: aborting `abort` removes it.
    session.addEventListener('abort', () => { abort.abort(session.reason) }, { once: true, signal: abort.signal })
    const result = this.ports.transcribe(wav, abort.signal, this.transcriptionContext())
    // An unused early result is dropped; its failure is handled where it is used, or never matters.
    result.catch(() => {})
    // Once the recognition has settled, release its session listener.
    void result.then(
      () => { abort.abort(/* plain-error: AbortSignal reason releasing a settled early recognition. */ new Error('settled')) },
      () => { abort.abort(/* plain-error: AbortSignal reason releasing a settled early recognition. */ new Error('settled')) },
    )
    this.early = { result, abort }
  }

  /**
   * The previous phrase as recognition context while it is recent, trimmed to its end.
   * @returns context for the next recognition; empty when there is no recent phrase.
   */
  private transcriptionContext(): LiveTranscriptionContext {
    if (this.lastUserUtterance.length === 0 || Date.now() - this.lastUserUtteranceAt > PREVIOUS_PHRASE_CONTEXT_MS) return {}
    const previous = this.lastUserUtterance
    return { previousText: previous.length > PREVIOUS_PHRASE_CONTEXT_CHARS ? previous.slice(-PREVIOUS_PHRASE_CONTEXT_CHARS) : previous }
  }

  private dropEarlyTranscription(): void {
    this.early?.abort.abort(
      /* plain-error: AbortSignal cancellation reason for a superseded early recognition. */ new Error('speech resumed'),
    )
    this.early = undefined
  }

  private async processUtterance(wav: Uint8Array, early?: Promise<LiveTranscript>, heard?: { from: number; to: number }): Promise<void> {
    const signal = this.sessionAbort?.signal
    const initial = this.state.getSnapshot()
    if (signal === undefined || signal.aborted || !initial.active || initial.paused) return
    // A retried utterance begins with a clean slate; a stale failure from the previous turn must not linger.
    this.state.set({ ...coreState(initial, false), phase: 'thinking' })
    let transcript: LiveTranscript
    try {
      // A failed early recognition is not a failed utterance: recognize the whole utterance instead.
      const context = this.transcriptionContext()
      transcript = early === undefined
        ? await this.ports.transcribe(wav, signal, context)
        : await early.catch(() => this.ports.transcribe(wav, signal, context))
    } catch (error) {
      const latest = this.state.getSnapshot()
      if (isAborted(signal) || !latest.active) return
      const message = error instanceof Error ? error.message : String(error)
      this.state.set({ ...latest, phase: this.ports.isTurnRunning() ? 'working' : 'listening', error: message })
      return
    }
    const afterTranscribe = this.state.getSnapshot()
    if (isAborted(signal) || !afterTranscribe.active || afterTranscribe.paused) return
    let text = transcript.text.trim()
    // Music, room noise and recognizer phantoms become text too; none of it is a request. Stop phrases still count.
    if (text.length === 0 || (isNonSpeechTranscript(text) && !isStopPhrase(text))) {
      this.unduck()
      this.state.set({ ...afterTranscribe, phase: this.activePlayer !== undefined ? 'speaking' : this.ports.isTurnRunning() ? 'working' : 'listening' })
      return
    }
    if (transcript.language !== undefined && transcript.language.length > 0) {
      this.lastSpokenLanguage = transcript.language
    }

    if (isStopPhrase(text)) {
      this.cancelSpeculation('stale')
      await this.stop()
      return
    }

    // Live talk's own voice coming back through the microphone is dropped; the person talking over it stops it.
    // Measured from when the speech was heard, not when its transcript arrived: a slow transcript of its own reply
    // can arrive seconds after the reply ended.
    const span = heard ?? { from: Date.now(), to: Date.now() }
    const echoes = this.recentReplies.filter(said => span.from <= said.until + ECHO_TAIL_MS && span.to >= said.from)
    if ((this.speakingRecently() && isOwnVoice(text, this.spokenText)) || echoes.some(said => isOwnVoice(text, said.text))) {
      this.unduck()
      const latest = this.state.getSnapshot()
      if (latest.phase === 'thinking') this.state.set({ ...latest, phase: this.activePlayer !== undefined ? 'speaking' : this.ports.isTurnRunning() ? 'working' : 'listening' })
      return
    }
    // Music or video the computer plays is heard as speech too: while it plays, only a request that starts with the
    // wake phrase counts. Speech overlapping Live talk's own voice is judged by the echo check above instead.
    if (echoes.length === 0 && this.ports.outputPeak !== undefined) {
      const peak = await this.ports.outputPeak(span.from, span.to).catch(() => undefined)
      if (peak !== undefined && peak >= MEDIA_PEAK) {
        const request = afterWakePhrase(text)
        if (request === undefined || request.length === 0) {
          this.unduck()
          const latest = this.state.getSnapshot()
          this.state.set({
            ...latest,
            phase: this.activePlayer !== undefined ? 'speaking' : this.ports.isTurnRunning() ? 'working' : 'listening',
            error: 'Music or video is playing, so speech was ignored. Start with "Hack Dev" to give a request.',
          })
          return
        }
        text = request
      }
    }
    if (this.activePlayer !== undefined || this.speakAbort !== undefined) this.stopSpeaking()

    // Detect live correction or repeated request signals for V7 self-improvement.
    const correction = classifyLiveCorrection(text)
    const normalizedCurrent = normalizeSpoken(text)
    const isRepeat = normalizedCurrent.length >= 6 && normalizedCurrent === normalizeSpoken(this.lastUserUtterance)
    const turnRunning = this.ports.isTurnRunning()
    const mode: 'steer' | 'queue' = turnRunning ? 'steer' : 'queue'
    const interruptedTurn = mode === 'steer'
    const signals: string[] = []
    if (interruptedTurn) signals.push('mid-task-steer')
    if (correction !== undefined) signals.push('voice-correction')
    if (isRepeat) signals.push('repeated-request')
    if (this.ports.reportOutcome !== undefined && (correction !== undefined || isRepeat)) {
      void this.ports.reportOutcome({
        sessionId: this.ports.sessionId,
        kind: 'failed',
        utterance: text,
        reason: correction ?? 'repeated-request',
        deliveryMode: mode,
        interruptedTurn,
        ...(signals.length === 0 ? {} : { signals }),
        ...this.lastSpokenLanguage === undefined ? {} : { language: this.lastSpokenLanguage },
      }).catch(() => {
        // Outcome telemetry failures never interrupt live voice conversation.
      })
    }
    this.lastUserUtterance = text
    this.lastUserUtteranceAt = Date.now()

    const beforeSend = this.state.getSnapshot()
    this.state.set({
      ...coreState(beforeSend),
      phase: 'working',
      lastTranscript: text,
      lastDeliveryMode: mode,
      interruptedTurn,
      ...(this.lastSpokenLanguage === undefined ? {} : { lastLanguage: this.lastSpokenLanguage }),
    })
    try {
      await this.ports.sendMessage(text, mode)
    } catch (error) {
      const latest = this.state.getSnapshot()
      if (isAborted(signal) || !latest.active) return
      const message = error instanceof Error ? error.message : String(error)
      this.state.set({ ...latest, phase: this.ports.isTurnRunning() ? 'working' : 'listening', error: message })
    }
  }

  private async openCapture(signal: AbortSignal): Promise<void> {
    const generation = ++this.captureGeneration
    const disposer = await this.ports.startCapture({
      onSpeechStart: () => {
        if (generation !== this.captureGeneration) return
        this.handleSpeechStart()
      },
      onUtterance: (wav) => {
        if (generation !== this.captureGeneration) return
        void this.enqueueUtterance(wav)
      },
      onEarlyPause: (wav) => {
        if (generation !== this.captureGeneration) return
        this.startEarlyTranscription(wav)
      },
      onEarlyPauseCancelled: () => {
        if (generation !== this.captureGeneration) return
        this.dropEarlyTranscription()
      },
      onPartialTranscript: (text) => {
        if (generation !== this.captureGeneration) return
        this.handlePartialTranscript(text)
      },
      onError: (error) => {
        if (generation !== this.captureGeneration) return
        const message = error.message
        const snap = this.state.getSnapshot()
        this.state.set({ ...snap, active: false, phase: 'idle', paused: false, speculation: 'idle', pendingUtterances: 0, error: message })
        void this.stop().finally(() => {
          const current = this.state.getSnapshot()
          // stop() clears transient state; restore the capture failure unless a newer session already replaced it.
          if (!current.active && current.error === undefined) this.state.set({ ...current, error: message })
        })
      },
    })
    if (isAborted(signal) || generation !== this.captureGeneration) {
      try { await disposer() } catch (_staleCaptureError) {
        // A capture disposed after its session or generation went stale needs no further cleanup.
      }
      return
    }
    this.stopCapture = disposer
  }

  private handleSpeechStart(): void {
    const snap = this.state.getSnapshot()
    if (!snap.active || snap.paused || this.systemVoiceSpeaking) return
    this.bargeIn()
    this.startSpeculation()
  }

  private handlePartialTranscript(text: string): void {
    const snap = this.state.getSnapshot()
    if (!snap.active || snap.paused) return
    const bounded = text.replace(/\s+/gu, ' ').trim()
    const cut = bounded.slice(0, 300)
    const tail = cut.charCodeAt(cut.length - 1)
    // Back off one unit when a surrogate pair straddles the preview cap so interim text stays well-formed.
    const clean = tail >= 0xd800 && tail <= 0xdbff ? cut.slice(0, -1) : cut
    if (clean.length === 0) {
      if (snap.interimTranscript === undefined) return
      this.state.set(coreState(snap))
      return
    }
    if (snap.interimTranscript === clean) return
    this.state.set({ ...snap, interimTranscript: clean })
    try {
      this.ports.onPartialTranscript?.(clean)
    } catch (error) {
      console.warn('live talk: partial transcript observer failed', error)
    }
  }

  private startSpeculation(): void {
    const prefetch = this.ports.prefetch
    if (prefetch === undefined) return
    const initial = this.state.getSnapshot()
    if (!initial.active || initial.paused) return
    this.cancelSpeculation('stale')
    const snap = this.state.getSnapshot()
    const token = ++this.speculationToken
    const abort = new AbortController()
    this.speculationAbort = abort
    this.state.set({
      active: snap.active,
      phase: snap.phase,
      paused: snap.paused,
      speculation: 'running',
      pendingUtterances: snap.pendingUtterances,
      ...(snap.lastLanguage === undefined ? {} : { lastLanguage: snap.lastLanguage }),
      ...(snap.lastTranscript === undefined ? {} : { lastTranscript: snap.lastTranscript }),
      ...(snap.error === undefined ? {} : { error: snap.error }),
    })
    let pending: Promise<LiveSpeculationResult | void> | LiveSpeculationResult | void
    try {
      pending = prefetch(abort.signal)
    } catch (_speculationError) {
      // Speculation failures never interrupt voice flow.
      this.settleSpeculationFailed(token, abort)
      return
    }
    Promise.resolve(pending).then((result) => {
      this.settleSpeculationReady(token, abort, result)
    }, (_speculationError: unknown) => {
      this.settleSpeculationFailed(token, abort)
    })
  }

  private settleSpeculationReady(token: number, abort: AbortController, result: LiveSpeculationResult | void): void {
    if (token !== this.speculationToken || abort.signal.aborted) return
    if (this.speculationAbort === abort) this.speculationAbort = undefined
    const latest = this.state.getSnapshot()
    if (!latest.active || latest.paused) return
    const summary = result !== undefined && typeof result === 'object' && typeof result.summary === 'string'
      && result.summary.trim().length > 0
      ? result.summary.replace(/\s+/gu, ' ').trim().slice(0, 240)
      : undefined
    this.state.set({ ...latest, speculation: 'ready', ...(summary === undefined ? {} : { prefetchSummary: summary }) })
  }

  private settleSpeculationFailed(token: number, abort: AbortController): void {
    if (token !== this.speculationToken || abort.signal.aborted) return
    if (this.speculationAbort === abort) this.speculationAbort = undefined
    const latest = this.state.getSnapshot()
    if (!latest.active || latest.paused) return
    this.state.set({ ...latest, speculation: 'failed' })
  }

  private cancelSpeculation(status: 'stale' | 'idle'): void {
    const pending = this.speculationAbort
    if (pending === undefined) return
    this.speculationAbort = undefined
    this.speculationToken += 1
    pending.abort(new Error('Live talk speculation is no longer current'))
    const snap = this.state.getSnapshot()
    if (snap.speculation !== 'running') return
    this.state.set({ ...snap, speculation: status })
  }

  private stopSpeaking(): void {
    // Whatever stops the current reply (the person speaking, a pause or a stop) also drops the replies waiting behind it;
    // they stay on screen.
    this.pendingReplies.length = 0
    if (this.duckTimer !== undefined) { clearTimeout(this.duckTimer); this.duckTimer = undefined }
    if (this.drainTimer !== undefined) {
      clearTimeout(this.drainTimer)
      this.drainTimer = undefined
    }
    if (this.speakAbort !== undefined) {
      this.speakAbort.abort(
        /* plain-error: AbortSignal cancellation reason for barge-in playback stop. */ new Error(
          'Barge-in stopped speech playback',
        ),
      )
      this.speakAbort = undefined
    }
    if (this.activePlayer !== undefined) {
      const player = this.activePlayer
      this.activePlayer = undefined
      try { player.close() } catch (_closeError) {
        // Closing an already closed player during barge-in is a safe no-op.
      }
    }
  }
}
