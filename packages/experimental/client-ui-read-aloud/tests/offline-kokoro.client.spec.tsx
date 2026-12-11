// @vitest-environment jsdom
/** Offline read-aloud UI test: Kokoro local voices work with no DeepSeek account configured. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { MessageId } from '@hackdevcode/dsh-api-remotes/client'
import { createSnapshotStore } from '@hackdevcode/dsh-client-store'
import { bindSnapshotSelector, makeTranslate } from '@hackdevcode/dsh-client-test-runtime'
import type { ReadAloudStatus } from '@hackdevcode/dsh-read-aloud/types'
import type { SessionId } from '@hackdevcode/dsh-session/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ReadAloudAction, type ReadAloudActionProps } from '../src/client/ReadAloudAction.tsx'
import { ReadAloudSettings, type ReadAloudSettingsProps } from '../src/client/ReadAloudSettings.tsx'
import { en } from '../src/client/locales.ts'
import type { ReaderState } from '../src/client/reader.ts'

afterEach(() => { cleanup() })

const IDLE: ReaderState = { reading: null, notice: null, sample: null, sampleNotice: null }
const KOKORO_SYNTHESIS = { voices: ['af', 'af_bella', 'am_adam'], voice: 'af', sampleRate: 24_000 }

describe('offline Kokoro read-aloud UI without DeepSeek account', () => {
  it('renders ready read-aloud controls and Kokoro voice picker with accountSignIn=false', () => {
    const reader = createSnapshotStore<ReaderState>(IDLE, { flush: 'sync' })
    const status = createSnapshotStore<ReadAloudStatus>({ state: 'ready', synthesis: KOKORO_SYNTHESIS }, { flush: 'sync' })
    const accountSignIn = createSnapshotStore(false, { flush: 'sync' })
    const configure = vi.fn(async () => {})
    const toggleSample = vi.fn()
    const toggle = vi.fn()

    const settingsProps = {
      useReadAloudStatus: bindSnapshotSelector(status),
      useReader: bindSnapshotSelector(reader),
      useAccountSignIn: bindSnapshotSelector(accountSignIn),
      signIn: vi.fn(),
      configure,
      toggleSample,
      stopSample: vi.fn(),
      dismissSampleNotice: vi.fn(),
      t: makeTranslate(en),
    } as Partial<ReadAloudSettingsProps> as ReadAloudSettingsProps

    render(<ReadAloudSettings {...settingsProps} />)
    expect(screen.queryByRole('status')).toBeNull()
    const select = screen.getByRole('combobox') as HTMLSelectElement
    expect(select.value).toBe('af')
    expect([...select.options].map(opt => opt.value)).toEqual(['af', 'af_bella', 'am_adam'])
    fireEvent.change(select, { target: { value: 'am_adam' } })
    expect(configure).toHaveBeenCalledWith('am_adam')
    fireEvent.click(screen.getByRole('button', { name: en['settings.sample'] }))
    expect(toggleSample).toHaveBeenCalledWith(expect.objectContaining({ voice: 'af', sampleRate: 24_000 }))

    cleanup()
    const actionProps = {
      sessionId: 's-offline' as SessionId,
      messageId: 'm-offline' as MessageId,
      toggle,
      t: makeTranslate(en),
      useAccess: () => true,
      useReader: bindSnapshotSelector(reader),
      useReadAloudStatus: bindSnapshotSelector(status),
    } as Partial<ReadAloudActionProps> as ReadAloudActionProps
    render(<ReadAloudAction {...actionProps} />)
    fireEvent.click(screen.getByRole('button', { name: 'Read aloud' }))
    expect(toggle).toHaveBeenCalledWith('m-offline')
  })
})
