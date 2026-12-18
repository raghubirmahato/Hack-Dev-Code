/**
 * Client tests for V3 dictation quality:
 * - Client-side VAD phrase segmentation (`PhraseSegmenter` + `resampleTo16k`)
 * - Correction-to-vocabulary detector (`detectVocabularyCorrections`)
 * - RSI confirmation offer in `VoiceInput` (never saves without explicit confirmation)
 * - Personal vocabulary & clean-up toggle UI in `VoicePreparation`
 */
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@hackdevcode/dsh-client-store'
import { bindSnapshotSelector, makeTranslate } from '@hackdevcode/dsh-client-test-runtime'
import { en as commonEn } from '@hackdevcode/dsh-client-locale/src/locales/en.ts'
import type { SessionId } from '@hackdevcode/dsh-session/types'
import type { InputState } from '@hackdevcode/dsh-client-ui-conversation/client'
import type { SpeechProviderId } from '@hackdevcode/dsh-experimental-speech-to-text/types'
import { en } from '../src/client/locales.ts'
import { PhraseSegmenter, resampleTo16k } from '../src/client/phrase-segmenter.ts'
import { detectVocabularyCorrections } from '../src/client/correction-detector.ts'
import { VoiceInput } from '../src/client/VoiceInput.tsx'
import { VoicePreparation } from '../src/client/PreparationCard.tsx'
import { createMicrophoneDeviceStore } from '../src/client/microphone-device.ts'
import type { SpeechReadiness } from '../src/client/readiness.ts'
import { Recording } from '../src/client/audio.ts'

afterEach(() => { cleanup() })

const t = makeTranslate(en, commonEn)

function makeFrame(sampleCount: number, amplitude: number): Float32Array {
  const frame = new Float32Array(sampleCount)
  for (let i = 0; i < sampleCount; i++) frame[i] = amplitude * Math.sin((2 * Math.PI * 440 * i) / 16_000)
  return frame
}

interface DraftEdit {
  readonly before: readonly string[]
  readonly after: readonly string[]
}

/** Build aligned drafts from numbered filler tokens with localized edits at the given filler positions. */
function makeEditedDrafts(
  fillerCount: number,
  edits: ReadonlyMap<number, DraftEdit>,
): { readonly dictated: string; readonly edited: string } {
  const dictated: string[] = []
  const edited: string[] = []
  for (let index = 0; index < fillerCount; index += 1) {
    const edit = edits.get(index)
    if (edit === undefined) {
      dictated.push(`topic${index}`)
      edited.push(`topic${index}`)
    } else {
      dictated.push(...edit.before)
      edited.push(...edit.after)
    }
  }
  return { dictated: dictated.join(' '), edited: edited.join(' ') }
}

describe('V3 client phrase segmentation', () => {
  it('cuts speech into phrases on VAD pauses, ignores short noise, and flushes trailing speech', () => {
    const seg = new PhraseSegmenter({
      sampleRate: 16_000,
      speechThreshold: 0.02,
      silenceMs: 300,
      minSpeechMs: 200,
      maxPhraseMs: 2_000,
      preRollMs: 100,
    })

    // 100 ms silence frames (pre-roll).
    expect(seg.push(makeFrame(1_600, 0))).toEqual([])
    // 50 ms short click (< minSpeechMs) followed by silence should NOT emit.
    expect(seg.push(makeFrame(800, 0.2))).toEqual([])
    expect(seg.push(makeFrame(4_800, 0))).toEqual([])

    // Phrase 1: 400 ms speech followed by 350 ms silence -> emits 1 phrase.
    expect(seg.push(makeFrame(6_400, 0.25))).toEqual([])
    expect(seg.isSpeaking()).toBe(true)
    const emitted = seg.push(makeFrame(5_600, 0))
    expect(emitted).toHaveLength(1)
    expect(emitted[0]!.length).toBeGreaterThan(6_400)
    expect(seg.isSpeaking()).toBe(false)

    // Trailing phrase flushed on Stop.
    expect(seg.push(makeFrame(4_000, 0.3))).toEqual([])
    const trailing = seg.flush()
    expect(trailing).toBeDefined()
    expect(trailing!.length).toBeGreaterThanOrEqual(4_000)

    // Linear resampler downsamples 48 kHz -> 16 kHz by 3x.
    const resampled = resampleTo16k(new Float32Array(4_800), 48_000)
    expect(resampled.length).toBe(1_600)
  })
})

describe('V3 correction-to-vocabulary detection and confirmed RSI offer', () => {
  it('detects word replacements and proper-noun fixes while ignoring stop words and existing terms', () => {
    expect(detectVocabularyCorrections('hello raghuveer please check kube control', 'hello Raghubir please check kubectl')).toEqual([
      'Raghubir',
      'kubectl',
    ])
    expect(detectVocabularyCorrections('talk to raghuveer today', 'talk to Raghubir today', ['Raghubir'])).toEqual([])
    expect(detectVocabularyCorrections('run the script now', 'run the script now')).toEqual([])
    expect(detectVocabularyCorrections('meet deepseek team', 'meet DeepSeek team')).toEqual(['DeepSeek'])
  })

  it('keeps vocabulary-correction detection fast for a long draft with a small edit in the dictated text', () => {
    const surrounding = Array.from({ length: 4000 }, (_, index) => `context${index}`).join(' ')
    const dictated = 'hello raghuveer please check kube control'
    const edited = 'hello Raghubir please check kubectl'
    const started = performance.now()
    expect(detectVocabularyCorrections(
      `${surrounding} ${dictated} ${surrounding}`,
      `${surrounding} ${edited} ${surrounding}`,
    )).toEqual(['Raghubir', 'kubectl'])
    expect(performance.now() - started).toBeLessThan(500)
  })

  it('detects edits inside a large changed middle that exceeds the exact LCS budget', () => {
    // After trimming 100 leading and 9 trailing common tokens the changed middle is 1492 x 1490 tokens
    // (about 2.2M LCS cells), so alignment must use anchors or a bounded fallback instead of the exact matrix.
    const edits = new Map<number, DraftEdit>([
      [100, { before: ['raghuveer'], after: ['Raghubir'] }],
      [800, { before: ['kube', 'control'], after: ['kubectl'] }],
      [1200, { before: ['deepseek'], after: ['DeepSeek'] }],
      [1590, { before: ['kubernetis'], after: ['Kubernetes'] }],
    ])
    const { dictated, edited } = makeEditedDrafts(1600, edits)
    const started = performance.now()
    expect(detectVocabularyCorrections(dictated, edited)).toEqual([
      'Raghubir',
      'kubectl',
      'DeepSeek',
      'Kubernetes',
    ])
    expect(performance.now() - started).toBeLessThan(500)
  })

  it('returns multiple replacements from large changed text in order and fast', () => {
    const edits = new Map<number, DraftEdit>([
      [15, { before: ['raghu', 'veer'], after: ['Raghubir'] }],
      [240, { before: ['kube', 'control'], after: ['kubectl'] }],
      [500, { before: ['postgres'], after: ['PostgreSQL'] }],
      [760, { before: ['acme', 'corp'], after: ['AcmeCorp'] }],
      [1010, { before: ['deepseek'], after: ['DeepSeek'] }],
      [1260, { before: ['mongo', 'db'], after: ['MongoDB'] }],
      [1485, { before: ['kubernetis'], after: ['Kubernetes'] }],
    ])
    const { dictated, edited } = makeEditedDrafts(1500, edits)
    const started = performance.now()
    expect(detectVocabularyCorrections(dictated, edited)).toEqual([
      'Raghubir',
      'kubectl',
      'PostgreSQL',
      'AcmeCorp',
      'DeepSeek',
      'MongoDB',
      'Kubernetes',
    ])
    expect(performance.now() - started).toBeLessThan(500)
  })

  it('returns no suggestions quickly for identical large text', () => {
    const large = Array.from({ length: 5000 }, (_, index) => `topic${index}`).join(' ')
    const started = performance.now()
    expect(detectVocabularyCorrections(large, large)).toEqual([])
    expect(performance.now() - started).toBeLessThan(500)
  })

  it('does not invent suggestions for large wholly unrelated pastes', () => {
    // 1400 x 1400 unchanged-middle candidates (about 2M cells) with no shared tokens at all.
    const dictated = Array.from({ length: 1400 }, (_, index) => `alpha${index}`).join(' ')
    const edited = Array.from({ length: 1400 }, (_, index) => `omega${index}`).join(' ')
    const started = performance.now()
    expect(detectVocabularyCorrections(dictated, edited)).toEqual([])
    expect(performance.now() - started).toBeLessThan(500)
  })

  it('deduplicates large-middle suggestions and keeps existing-vocabulary filtering', () => {
    // 1332 x 1330 changed-middle tokens (about 1.77M cells) with one repeated correction and one 2:1 repair.
    const edits = new Map<number, DraftEdit>([
      [20, { before: ['raghuveer'], after: ['Raghubir'] }],
      [500, { before: ['raghuveer'], after: ['Raghubir'] }],
      [1000, { before: ['kube', 'control'], after: ['kubectl'] }],
      [1350, { before: ['kubernetis'], after: ['Kubernetes'] }],
    ])
    const { dictated, edited } = makeEditedDrafts(1400, edits)
    expect(detectVocabularyCorrections(dictated, edited)).toEqual(['Raghubir', 'kubectl', 'Kubernetes'])
    expect(detectVocabularyCorrections(dictated, edited, ['  raghubir ', 'KUBERNETES'])).toEqual(['kubectl'])
    expect(detectVocabularyCorrections('hello raghuveer meet raghuveer', 'hello Raghubir meet Raghubir')).toEqual(['Raghubir'])
  })

  it('detects edits in large repetitive text that has no unique-token anchors', () => {
    const sentence = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india', 'juliet']
    const before: string[] = []
    const after: string[] = []
    for (let unit = 0; unit < 300; unit += 1) {
      if (unit === 40) {
        before.push('raghuveer')
        after.push('Raghubir')
      } else if (unit === 260) {
        before.push('kube', 'control')
        after.push('kubectl')
      } else {
        before.push(...sentence)
        after.push(...sentence)
      }
    }
    const started = performance.now()
    expect(detectVocabularyCorrections(before.join(' '), after.join(' '))).toEqual(['Raghubir', 'kubectl'])
    expect(performance.now() - started).toBeLessThan(500)
  })

  it('offers vocabulary addition on user edit and persists ONLY after explicit Add confirmation', async () => {
    const providerId = 'whisper-local' as SpeechProviderId
    const readiness = createSnapshotStore<SpeechReadiness>({
      connected: true,
      error: null,
      catalog: {
        providers: [{ id: providerId, name: 'Whisper', location: 'host-local', languages: ['auto', 'en', 'hi', 'ne'], preparation: { phase: 'ready' } }],
        selection: { mode: 'explicit', providerId, language: 'auto' },
        dictation: { cleanup: true, vocabulary: ['HackDev'] },
        maxAudioBytes: 1_000_000,
        maxDurationSeconds: 120,
      },
    })
    const inputStore = createSnapshotStore<InputState>({
      draft: '',
      attachmentIds: [],
      draftRev: 0,
      phase: 'plain',
      occurrences: [],
      queue: [],
    })
    const configure = vi.fn(async () => {})
    const fakeRecording = Object.assign(new Recording(() => {}), {
      start: vi.fn(async () => {}),
      stop: vi.fn(async () => new Uint8Array(64)),
      flushPendingPhrase: vi.fn(() => undefined),
      amplitude: () => 0,
      dispose: vi.fn(async () => {}),
    })

    const inputActions = {
      insertQuote: () => false,
      captureInsertion: () => ({ start: 0, end: 0, draftRev: 0 }),
      insertText: vi.fn((text: string) => {
        inputStore.set({ ...inputStore.getSnapshot(), draft: text, draftRev: 1 })
        return true
      }),
      setDraft: () => {},
      persistDraft: () => {},
      addAttachments: () => false,
      removeAttachment: () => {},
      pruneAttachments: () => {},
      submit: () => {},
    }

    render(<VoiceInput
      sessionId={'s1' as SessionId}
      inputActions={inputActions}
      useInput={bindSnapshotSelector(inputStore)}
      locked={false}
      onActiveChange={() => {}}
      openSettings={() => {}}
      signIn={() => {}}
      createRecording={() => fakeRecording}
      selectMicrophone={() => {}}
      transcribe={async () => ({ ok: true, value: { text: 'Message raghuveer now', audioSeconds: 1, inferenceSeconds: 0.1 } })}
      prepare={async () => {}}
      cancelPreparation={async () => {}}
      configure={configure}
      useSpeechReadiness={bindSnapshotSelector(readiness)}
      useMicrophoneDevice={bindSnapshotSelector(createMicrophoneDeviceStore())}
      usePluginNavigation={bindSnapshotSelector(createSnapshotStore(false))}
      useAccountSignIn={bindSnapshotSelector(createSnapshotStore(false))}
      t={t}
    />)

    // Record and stop so dictated text enters the draft.
    fireEvent.click(screen.getByRole('button', { name: en.start }))
    await waitFor(() => { expect(screen.getByRole('button', { name: en.stop })).toBeTruthy() })
    fireEvent.click(screen.getByRole('button', { name: en.stop }))
    await waitFor(() => { expect(inputActions.insertText).toHaveBeenCalledWith('Message raghuveer now', { start: 0, end: 0, draftRev: 0 }) })

    // Simulate user correcting "raghuveer" -> "Raghubir" before sending.
    inputStore.set({ ...inputStore.getSnapshot(), draft: 'Message Raghubir now', draftRev: 2 })
    await waitFor(() => { expect(screen.getByText("Add 'Raghubir' to your vocabulary?")).toBeTruthy() })

    // Must NEVER auto-save without clicking Add.
    expect(configure).not.toHaveBeenCalled()

    // Explicit click saves the new entry alongside existing vocabulary.
    fireEvent.click(screen.getByRole('button', { name: en.vocabularyOfferAdd }))
    await waitFor(() => { expect(configure).toHaveBeenCalledWith({ vocabulary: ['HackDev', 'Raghubir'] }) })
  })

  it('lets users toggle dictation clean-up and edit personal vocabulary in VoicePreparation', async () => {
    const providerId = 'whisper-local' as SpeechProviderId
    const readiness = createSnapshotStore<SpeechReadiness>({
      connected: true,
      error: null,
      catalog: {
        providers: [{ id: providerId, name: 'Whisper', location: 'host-local', languages: ['auto', 'en', 'hi', 'ne'], preparation: { phase: 'ready' } }],
        selection: { mode: 'explicit', providerId, language: 'auto' },
        dictation: { cleanup: true, vocabulary: ['Raghubir'] },
        maxAudioBytes: 1_000_000,
        maxDurationSeconds: 120,
      },
    })
    const configure = vi.fn(async () => {})
    const recording = Object.assign(new Recording(() => {}), {
      preview: vi.fn(async () => {}),
      dispose: vi.fn(async () => {}),
      amplitude: () => 0,
    })

    render(<VoicePreparation
      useSpeechReadiness={bindSnapshotSelector(readiness)}
      useAccountSignIn={bindSnapshotSelector(createSnapshotStore(false))}
      useMicrophoneDevice={bindSnapshotSelector(createMicrophoneDeviceStore())}
      selectMicrophone={() => {}}
      createRecording={() => recording}
      signIn={() => {}}
      configure={configure}
      prepare={async () => {}}
      cancelPreparation={async () => {}}
      t={t}
    />)

    fireEvent.click(screen.getByLabelText(en.cleanupLabel))
    await waitFor(() => { expect(configure).toHaveBeenCalledWith({ cleanup: false }) })

    const input = screen.getByLabelText(en.vocabularyLabel)
    fireEvent.change(input, { target: { value: 'Kathmandu' } })
    fireEvent.click(screen.getByRole('button', { name: en.vocabularyAdd }))
    await waitFor(() => { expect(configure).toHaveBeenCalledWith({ vocabulary: ['Raghubir', 'Kathmandu'] }) })

    fireEvent.click(screen.getByRole('button', { name: 'Remove Raghubir' }))
    await waitFor(() => { expect(configure).toHaveBeenCalledWith({ vocabulary: [] }) })
  })

  it('renders the Live button beside the microphone and reflects live talk phases', async () => {
    const providerId = 'whisper-local' as SpeechProviderId
    const readiness = createSnapshotStore<SpeechReadiness>({
      connected: true,
      error: null,
      catalog: {
        providers: [{ id: providerId, name: 'Whisper', location: 'host-local', languages: ['auto', 'en'], preparation: { phase: 'ready' } }],
        selection: { mode: 'explicit', providerId, language: 'auto' },
        maxAudioBytes: 1_000_000,
        maxDurationSeconds: 120,
      },
    })
    const liveStore = createSnapshotStore<{
      active: boolean
      phase: 'idle' | 'listening' | 'thinking' | 'working' | 'speaking'
      sessionId?: string
      error?: string
    }>({
      active: false,
      phase: 'idle',
    })
    const toggleLiveTalk = vi.fn(async () => {})
    const inputActions = {
      insertQuote: () => false,
      captureInsertion: () => ({ start: 0, end: 0, draftRev: 0 }),
      insertText: () => true,
      setDraft: () => {},
      persistDraft: () => {},
      addAttachments: () => false,
      removeAttachment: () => {},
      pruneAttachments: () => {},
      submit: () => {},
    }

    render(<VoiceInput
      sessionId={'s-live-ui' as SessionId}
      inputActions={inputActions}
      locked={false}
      onActiveChange={() => {}}
      openSettings={() => {}}
      signIn={() => {}}
      createRecording={() => new Recording(() => {})}
      selectMicrophone={() => {}}
      transcribe={async () => ({ ok: true, value: { text: '', audioSeconds: 0, inferenceSeconds: 0 } })}
      toggleLiveTalk={toggleLiveTalk}
      prepare={async () => {}}
      cancelPreparation={async () => {}}
      configure={async () => {}}
      useSpeechReadiness={bindSnapshotSelector(readiness)}
      useMicrophoneDevice={bindSnapshotSelector(createMicrophoneDeviceStore())}
      usePluginNavigation={bindSnapshotSelector(createSnapshotStore(false))}
      useAccountSignIn={bindSnapshotSelector(createSnapshotStore(false))}
      useLiveTalk={bindSnapshotSelector(liveStore)}
      t={t}
    />)

    const liveButton = screen.getByRole('button', { name: en['live.start'] })
    fireEvent.click(liveButton)
    expect(toggleLiveTalk).toHaveBeenCalledWith('s-live-ui')

    liveStore.set({ active: true, phase: 'listening', sessionId: 's-live-ui' })
    await waitFor(() => { expect(screen.getByText(en['live.phase.listening'])).toBeTruthy() })

    liveStore.set({ active: true, phase: 'speaking', sessionId: 's-live-ui' })
    await waitFor(() => { expect(screen.getByText(en['live.phase.speaking'])).toBeTruthy() })

    liveStore.set({ active: false, phase: 'idle', error: 'interrupted' })
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(en.interrupted) })
    liveStore.set({ active: false, phase: 'idle', error: 'Host unavailable' })
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('Host unavailable') })
    liveStore.set({ active: false, phase: 'idle', error: `${'x'.repeat(239)}\u{1f600}tail` })
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('x'.repeat(239)) })
  })
})
