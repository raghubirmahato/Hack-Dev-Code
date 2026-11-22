// @vitest-environment jsdom
/** The image-describer row as the Models page renders it in its footer. */

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bindSnapshotSelector } from '@hackdevcode/dsh-client-test-runtime'
import { createSnapshotStore } from '@hackdevcode/dsh-client-store'
import { ImageDescriberRow, type ImageDescriberRowProps } from '../src/client/ImageDescriberRow.tsx'
import {
  CHOICE_AUTO, CHOICE_OCR, CHOICE_OFF, modelChoice, type ImageDescriberState,
} from '../src/client/image-describer-controller.ts'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

const t = (key: keyof typeof en, params: Record<string, string> = {}) =>
  en[key].replace(/\{(\w+)\}/gu, (_match, name: string) => params[name] ?? '')

const ready: ImageDescriberState = {
  available: true, writable: true, choice: CHOICE_AUTO, ocrFallback: true, saving: false, failed: false, catalogStatus: 'ready',
  models: [
    { value: modelChoice('vision', 'vl-1'), provider: 'Vision Cloud', model: 'VL One' },
    { value: modelChoice('gone', 'old'), provider: 'gone', model: 'old', missing: true },
  ],
}

function renderRow(state: Partial<ImageDescriberState> = {}) {
  const store = createSnapshotStore<ImageDescriberState>({ ...ready, ...state })
  const actions = { choose: vi.fn(), setOcrFallback: vi.fn(), retryCatalog: vi.fn() }
  const props = { ...actions, t, useImageDescriber: bindSnapshotSelector(store) } as unknown as ImageDescriberRowProps
  const view = render(<ImageDescriberRow {...props} />)
  return { actions, view }
}

describe('ImageDescriberRow', () => {
  it('renders nothing while the Host does not serve the settings', () => {
    const { view } = renderRow({ available: false })
    expect(view.container.textContent).toBe('')
  })

  it('offers the fixed choices and the listed models, and applies a choice', () => {
    const { actions } = renderRow()
    const select = screen.getByLabelText(en.imageDescriberChoice) as HTMLSelectElement
    expect([...select.options].map(option => option.textContent)).toEqual([
      en.imageDescriberAuto, en.imageDescriberOcr, en.imageDescriberOff, 'Vision Cloud / VL One', 'gone / old (no longer listed)',
    ])
    fireEvent.change(select, { target: { value: CHOICE_OCR } })
    expect(actions.choose).toHaveBeenCalledWith(CHOICE_OCR)
    fireEvent.click(screen.getByRole('switch', { name: en.imageDescriberOcrFallback }))
    expect(actions.setOcrFallback).toHaveBeenCalledWith(false)
  })

  it('shows the OCR fallback only when a vision model may be asked', () => {
    renderRow({ choice: CHOICE_OCR })
    expect(screen.queryByRole('switch')).toBeNull()
    cleanup()
    renderRow({ choice: CHOICE_OFF, models: [] })
    expect(screen.queryByRole('switch')).toBeNull()
    expect(screen.queryByRole('group', { name: en.imageDescriberModels })).toBeNull()
    cleanup()
    renderRow({ choice: modelChoice('vision', 'vl-1') })
    expect(screen.getByRole('switch')).not.toBeNull()
  })

  it('says when it is read-only, saving, or failed, and offers to load the model list again', () => {
    const { actions } = renderRow({ writable: false, saving: true, failed: true, catalogStatus: 'error' })
    expect(screen.getByLabelText(en.imageDescriberChoice)).toHaveProperty('disabled', true)
    expect(screen.getByText(en.imageDescriberReadOnly)).not.toBeNull()
    expect(screen.getByText(en.imageDescriberSaving)).not.toBeNull()
    expect(screen.getByText(en.imageDescriberFailed)).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.imageDescriberRetry }))
    expect(actions.retryCatalog).toHaveBeenCalledTimes(1)
  })
})
