// @vitest-environment jsdom

import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { createDocumentPortal } from '@hackdevcode/dsh-client-ui-renderer/src/client/document-portal.tsx'
import { DropOverlay } from '../src/DropOverlay.tsx'

afterEach(cleanup)

/** The renderer's portal into this test document, as a mounted Slot receives it. */
const Portal = createDocumentPortal(document)

describe('DropOverlay', () => {
  it('portals the invitation with its title and limits desc to the body', () => {
    const view = render(
      <DropOverlay Portal={Portal} disabled={false} labels={{ title: 'Image\u62d6\u52a8\u5230\u6b64\u5904\u5373\u53efAdd', desc: '\u6700\u591a 20 \u5f20\uff0c\u6bcf\u5f20 5MB' }} />,
    )
    const overlay = view.getByRole('status')
    expect(view.container.contains(overlay)).toBe(false)
    expect(document.body.contains(overlay)).toBe(true)
    expect(overlay.textContent).toContain('Image\u62d6\u52a8\u5230\u6b64\u5904\u5373\u53efAdd')
    expect(overlay.textContent).toContain('\u6700\u591a 20 \u5f20\uff0c\u6bcf\u5f20 5MB')
  })

  it('omits the desc line when none is resolved', () => {
    const view = render(<DropOverlay Portal={Portal} disabled={false} labels={{ title: 'Image\u62d6\u52a8\u5230\u6b64\u5904\u5373\u53efAdd' }} />)
    expect(view.getByRole('status').textContent).toBe('Image\u62d6\u52a8\u5230\u6b64\u5904\u5373\u53efAdd')
  })

  it('drops the desc and switches the illustration while disabled', () => {
    const enabled = render(
      <DropOverlay Portal={Portal} disabled={false} labels={{ title: '\u62d6\u5165', desc: '\u9650\u5236' }} />,
    )
    const enabledSvg = enabled.getByRole('status').querySelector('svg')!.innerHTML
    enabled.unmount()
    const disabled = render(
      <DropOverlay Portal={Portal} disabled labels={{ title: '\u5f53\u524d\u65e0\u6cd5AddImage', desc: '\u9650\u5236' }} />,
    )
    const overlay = disabled.getByRole('status')
    expect(overlay.textContent).toBe('\u5f53\u524d\u65e0\u6cd5AddImage')
    expect(overlay.querySelector('svg')!.innerHTML).not.toBe(enabledSvg)
  })
})
