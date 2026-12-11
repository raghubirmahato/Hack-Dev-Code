// @vitest-environment jsdom
/** Offline voice input UI test: local speech provider dictates cleanly with no DeepSeek account configured. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { bindSnapshotSelector, makeTranslate } from '@hackdevcode/dsh-client-test-runtime'
import { createSnapshotStore } from '@hackdevcode/dsh-client-store'
import { en as commonEn } from '@hackdevcode/dsh-client-locale/src/locales/en.ts'
import type { SessionId } from '@hackdevcode/dsh-session/types'
import type { SpeechProviderId, Transcript } from '@hackdevcode/dsh-experimental-speech-to-text/types'
import type { RemoteResult } from '@hackdevcode/dsh-typert-protocol'
import { VoiceInput, type VoiceInputProps } from '../src/client/VoiceInput.tsx'
import { Recording } from '../src/client/audio.ts'
import type { SpeechReadiness } from '../src/client/readiness.ts'
import { en } from '../src/client/locales.ts'

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('offline voice input UI without DeepSeek account', () => {
  it('records and inserts transcribed text when only local provider is configured and accountSignIn is false', async () => {
    const id = 'sensevoice-local' as SpeechProviderId
    const transcript: Transcript = { text: 'offline voice check passed', audioSeconds: 1.2, inferenceSeconds: 0.2 }
    const capture = Object.assign(new Recording(() => {}), {
      start: vi.fn<Recording['start']>(async () => {}),
      stop: vi.fn(async () => new Uint8Array(64)),
      amplitude: () => 0.1,
      dispose: vi.fn(async () => {}),
    })
    const inputActions = {
      notify: vi.fn(),
      insertQuote: () => false,
      captureInsertion: vi.fn(() => ({ start: 0, end: 0, draftRev: 1 })),
      insertText: vi.fn(() => true),
      setDraft: vi.fn(),
      persistDraft: vi.fn(),
      addAttachments: vi.fn(() => true),
      removeAttachment: vi.fn(),
      pruneAttachments: vi.fn(),
      submit: vi.fn(),
    }
    const readiness = createSnapshotStore<SpeechReadiness>({
      connected: true,
      error: null,
      catalog: {
        providers: [{ id, name: 'SenseVoiceSmall', location: 'host-local', languages: ['auto', 'en'], preparation: { phase: 'ready' } }],
        selection: { mode: 'explicit', providerId: id, language: 'auto' },
        maxAudioBytes: 1_000_000,
        maxDurationSeconds: 120,
      },
    })
    const transcribe = vi.fn<(request: unknown, signal: AbortSignal) => Promise<RemoteResult<Transcript>>>(
      async () => ({ ok: true, value: transcript }),
    )
    const signIn = vi.fn()
    const props: VoiceInputProps = {
      sessionId: 'offline-session' as SessionId,
      inputActions,
      transcribe,
      locked: false,
      onActiveChange: vi.fn(),
      openSettings: vi.fn(),
      prepare: vi.fn(async () => {}),
      cancelPreparation: vi.fn(async () => {}),
      configure: vi.fn(async () => {}),
      selectMicrophone: vi.fn(),
      useMicrophoneDevice: bindSnapshotSelector(createSnapshotStore({ id: '', label: '' })),
      useSpeechReadiness: bindSnapshotSelector(readiness),
      createRecording: () => capture,
      usePluginNavigation: bindSnapshotSelector(createSnapshotStore(false)),
      useAccountSignIn: bindSnapshotSelector(createSnapshotStore(false)),
      signIn,
      t: makeTranslate(en, commonEn),
    }

    render(<VoiceInput {...props} />)
    fireEvent.click(screen.getByRole('button', { name: en.start }))
    await screen.findByRole('button', { name: en.stop })
    fireEvent.click(screen.getByRole('button', { name: en.stop }))
    await waitFor(() => {
      expect(inputActions.insertText).toHaveBeenCalledWith('offline voice check passed', { start: 0, end: 0, draftRev: 1 })
    })
    expect(signIn).not.toHaveBeenCalled()
  })
})
