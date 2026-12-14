// @vitest-environment jsdom
/** Client tests for the Settings Learning page (pitfalls + playbooks listing and resolve/dismiss/delete actions). */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bindSnapshotSelector, makeTranslate } from '@hackdevcode/dsh-client-test-runtime'
import { RemoteError } from '@hackdevcode/dsh-typert-protocol'
import { LearningSection, LearningSettingsController, type LearningRemote } from '../src/client/index.ts'
import { en } from '../src/client/locales.ts'

afterEach(() => { cleanup() })

function makeRemote(overrides: Partial<LearningRemote> = {}) {
  const list = vi.fn<LearningRemote['list']>(async () => ({
    ok: true as const,
    value: {
      feedbackAvailable: true,
      memoryAvailable: true,
      proposals: [
        {
          id: 'prop-1',
          kind: 'prompt-tweak',
          title: 'Live talk focus issue',
          summary: 'Live talk request "open YouTube" went wrong: wrong window focused',
          domain: 'voice',
          evidenceCount: 3,
          evidenceExcerpts: ['Wrong window focused when clicking play'],
          proposedAction: 'Focus browser window before clicking.',
          createdAt: 1000,
          updatedAt: 2000,
        },
        {
          id: 'prop-2',
          kind: 'workflow-fix',
          title: 'Volume command stopped',
          summary: 'Live talk request "make it louder" stopped by user',
          domain: 'voice',
          evidenceCount: 1,
          evidenceExcerpts: [],
          proposedAction: 'Check volume step size.',
          createdAt: 1000,
          updatedAt: 2000,
        },
      ],
      playbooks: [
        {
          id: 'pb-1',
          name: 'youtube-play-song',
          domain: 'voice',
          trigger: 'open YouTube and play a song',
          steps: ['Open youtube.com in Chrome', 'Search for the song', 'Click the top video'],
          successCount: 4,
          failureCount: 0,
          updatedAt: 3000,
        },
      ],
    },
  }))
  const resolveProposal = vi.fn<LearningRemote['resolveProposal']>(
    async ({ id }) => ({ ok: true as const, value: { id, status: 'approved' as const } }),
  )
  const dismissProposal = vi.fn<LearningRemote['dismissProposal']>(
    async ({ id }) => ({ ok: true as const, value: { id, status: 'rejected' as const } }),
  )
  const deletePlaybook = vi.fn<LearningRemote['deletePlaybook']>(
    async ({ name }) => ({ ok: true as const, value: { name, deleted: true } }),
  )
  const remote: LearningRemote = { list, resolveProposal, dismissProposal, deletePlaybook, ...overrides }
  return { remote, list, resolveProposal, dismissProposal, deletePlaybook }
}

describe('LearningSection (Client)', () => {
  it('lists open known pitfalls and stored playbooks, and resolves, dismisses, and deletes them', async () => {
    const { remote, resolveProposal, dismissProposal, deletePlaybook } = makeRemote()
    const controller = new LearningSettingsController(remote)
    const face = controller.inject()
    const t = makeTranslate(en)

    render(
      <LearningSection
        close={vi.fn()}
        useLearning={bindSnapshotSelector(face.hooks.learning)}
        refresh={face.refresh}
        resolveProposal={face.resolveProposal}
        dismissProposal={face.dismissProposal}
        deletePlaybook={face.deletePlaybook}
        t={t}
      />,
    )

    await controller.load()

    expect(await screen.findByText('Live talk focus issue')).toBeTruthy()
    expect(screen.getByText('Volume command stopped')).toBeTruthy()
    expect(screen.getByText('Suggested fix: Focus browser window before clicking.')).toBeTruthy()
    expect(screen.getByText('Wrong window focused when clicking play')).toBeTruthy()
    expect(screen.getByText('youtube-play-song')).toBeTruthy()
    expect(screen.getByText('When: open YouTube and play a song')).toBeTruthy()
    expect(screen.getByText('Open youtube.com in Chrome')).toBeTruthy()

    // Resolve first pitfall.
    const resolveButtons = screen.getAllByRole('button', { name: 'Resolve' })
    fireEvent.click(resolveButtons[0]!)
    await waitFor(() => {
      expect(resolveProposal).toHaveBeenCalledWith({ id: 'prop-1' })
      expect(screen.queryByText('Live talk focus issue')).toBeNull()
    })

    // Dismiss second pitfall -> pitfalls empty state appears.
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    await waitFor(() => {
      expect(dismissProposal).toHaveBeenCalledWith({ id: 'prop-2' })
      expect(screen.getByText(en['pitfalls.empty'])).toBeTruthy()
    })

    // Delete playbook uses two-step confirmation: Cancel keeps it, Confirm delete removes it.
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(deletePlaybook).not.toHaveBeenCalled()
    expect(screen.getByText('youtube-play-song')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete' }))
    await waitFor(() => {
      expect(deletePlaybook).toHaveBeenCalledWith({ name: 'youtube-play-song' })
      expect(screen.getByText(en['playbooks.empty'])).toBeTruthy()
    })
  })

  it('surfaces Remote action failures as an alert without dropping the item', async () => {
    const { remote } = makeRemote({
      deletePlaybook: vi.fn(async () => ({
        ok: false as const,
        error: new RemoteError('learning/not-found', 'Playbook missing', { kind: 'playbook', id: 'youtube-play-song' }),
      })),
    })
    const controller = new LearningSettingsController(remote)
    const face = controller.inject()
    const t = makeTranslate(en)

    render(
      <LearningSection
        close={vi.fn()}
        useLearning={bindSnapshotSelector(face.hooks.learning)}
        refresh={face.refresh}
        resolveProposal={face.resolveProposal}
        dismissProposal={face.dismissProposal}
        deletePlaybook={face.deletePlaybook}
        t={t}
      />,
    )

    await controller.load()
    expect(await screen.findByText('youtube-play-song')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Playbook missing')
    expect(screen.getByText('youtube-play-song')).toBeTruthy()
  })
})
