// @vitest-environment jsdom
/** Client tests for the Settings Learning page (pitfalls + playbooks listing and resolve/dismiss/delete actions). */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
          source: 'memory' as const,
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
  const deleteVoicePreference = vi.fn<LearningRemote['deleteVoicePreference']>(
    async ({ key, value }) => ({ ok: true as const, value: { key, value, removed: true } }),
  )
  const inspectPlaybook = vi.fn<LearningRemote['inspectPlaybook']>(async ({ domain }) => ({
    ok: true as const,
    value: {
      domain,
      versions: [
        {
          version: 2,
          title: 'Playbook',
          confidence: 0.6,
          successCount: 2,
          failureCount: 1,
          source: 'heal',
          note: 'Selector healed',
          createdAt: 3000,
        },
        {
          version: 1,
          title: 'Playbook',
          confidence: 0.5,
          successCount: 0,
          failureCount: 0,
          source: 'save',
          createdAt: 1000,
        },
      ],
      metrics: [],
    },
  }))
  const approvePlaybookProposal = vi.fn<LearningRemote['approvePlaybookProposal']>(
    async ({ id }) => ({ ok: true as const, value: { id, status: 'applied' as const } }),
  )
  const rollbackPlaybook = vi.fn<LearningRemote['rollbackPlaybook']>(
    async ({ domain }) => ({
      ok: true as const,
      value: { domain, status: 'applied' as const, restoredFromVersion: 1 },
    }),
  )
  const remote: LearningRemote = {
    list,
    resolveProposal,
    dismissProposal,
    deletePlaybook,
    deleteVoicePreference,
    inspectPlaybook,
    approvePlaybookProposal,
    rollbackPlaybook,
    forgetFact: async ({ id }) => ({ ok: true as const, value: { id, removed: true } }),
    saveAll: async () => ({ ok: true as const, value: { path: 'C:/Users/me/Downloads/learning.json', facts: 3, lessons: 2, sources: 1 } }),
    bringIn: async () => ({ ok: true as const, value: { facts: 1, lessons: 0, sources: 0 } }),
    ...overrides,
  }
  return {
    remote,
    list,
    resolveProposal,
    dismissProposal,
    deletePlaybook,
    deleteVoicePreference,
    inspectPlaybook,
    approvePlaybookProposal,
    rollbackPlaybook,
  }
}

function renderLearningSection(controller: LearningSettingsController) {
  const face = controller.inject()
  const t = makeTranslate(en)
  render(
    <LearningSection
      close={vi.fn()}
      useLearning={bindSnapshotSelector(face.hooks.learning)}
      ensure={face.ensure}
      refresh={face.refresh}
      resolveProposal={face.resolveProposal}
      dismissProposal={face.dismissProposal}
      deletePlaybook={face.deletePlaybook}
      deleteVoicePreference={face.deleteVoicePreference}
      inspectPlaybook={face.inspectPlaybook}
      approvePlaybookProposal={face.approvePlaybookProposal}
      rollbackPlaybook={face.rollbackPlaybook}
      forgetFact={face.forgetFact}
      saveAll={face.saveAll}
      bringIn={face.bringIn}
      t={t}
    />,
  )
  return face
}

describe('LearningSection (Client)', () => {
  it('shows what is remembered about the person and forgets it on request', async () => {
    const { remote } = makeRemote()
    const base = await remote.list()
    if (!base.ok) throw new Error('the bench answers')
    const facts = [{ id: 'f1', text: 'The person does not eat meat.' }, { id: 'f2', text: 'The person lives in Lalitpur.' }]
    const forgetFact = vi.fn<LearningRemote['forgetFact']>(async ({ id }) => ({ ok: true as const, value: { id, removed: true } }))
    const list: LearningRemote['list'] = async () => ({ ok: true as const, value: { ...base.value, facts } })
    renderLearningSection(new LearningSettingsController({ ...remote, forgetFact, list }))
    const card = (await screen.findByText('The person does not eat meat.')).closest('li') as HTMLElement
    fireEvent.click(within(card).getByRole('button', { name: en['facts.forget'] }))
    await waitFor(() => { expect(screen.queryByText('The person does not eat meat.')).toBeNull() })
    expect(forgetFact).toHaveBeenCalledWith({ id: 'f1' })
    expect(screen.getByText('The person lives in Lalitpur.')).toBeTruthy()
  })

  it('saves everything learned to a file, brings one in, and says what is wrong with a file', async () => {
    const bringIn = vi.fn<LearningRemote['bringIn']>(async () => ({ ok: true as const, value: { facts: 4, lessons: 2, sources: 1 } }))
    const { remote } = makeRemote({ bringIn })
    renderLearningSection(new LearningSettingsController(remote))
    fireEvent.click(await screen.findByRole('button', { name: en['transfer.save'] }))
    expect(await screen.findByText('Saved to C:/Users/me/Downloads/learning.json. Facts: 3, lessons: 2, studied sources: 1.')).toBeTruthy()
    fireEvent.change(screen.getByLabelText(en['transfer.path']), { target: { value: ' D:/learning.json ' } })
    fireEvent.click(screen.getByRole('button', { name: en['transfer.bringIn'] }))
    expect(await screen.findByText(/New here: facts 4, lessons 2/u)).toBeTruthy()
    expect(bringIn).toHaveBeenCalledWith({ path: 'D:/learning.json' })
    bringIn.mockResolvedValueOnce({ ok: false, error: new RemoteError('learning/action-failed', 'There is no file at D:/learning.json.', { action: 'bringIn', code: 'ENOENT' }) } as never)
    fireEvent.click(screen.getByRole('button', { name: en['transfer.bringIn'] }))
    expect(await screen.findByText(/There is no file at/u)).toBeTruthy()
  })

  it('lists open known pitfalls and stored playbooks, and resolves, dismisses, and deletes them', async () => {
    const { remote, resolveProposal, dismissProposal, deletePlaybook } = makeRemote()
    const controller = new LearningSettingsController(remote)
    const face = controller.inject()
    const t = makeTranslate(en)

    render(
      <LearningSection
        close={vi.fn()}
        useLearning={bindSnapshotSelector(face.hooks.learning)}
        ensure={face.ensure}
        refresh={face.refresh}
        resolveProposal={face.resolveProposal}
        dismissProposal={face.dismissProposal}
        deletePlaybook={face.deletePlaybook}
        deleteVoicePreference={face.deleteVoicePreference}
        inspectPlaybook={face.inspectPlaybook}
        approvePlaybookProposal={face.approvePlaybookProposal}
        rollbackPlaybook={face.rollbackPlaybook}
        forgetFact={face.forgetFact}
        saveAll={face.saveAll}
        bringIn={face.bringIn}
        t={t}
      />,
    )

    await controller.load()

    expect(await screen.findByText('Live talk focus issue')).toBeTruthy()
    expect(screen.getByText('Volume command stopped')).toBeTruthy()
    expect(screen.getByText('Suggested fix: Focus browser window before clicking.')).toBeTruthy()
    expect(screen.getByText('Wrong window focused when clicking play')).toBeTruthy()
    expect(screen.getByText('youtube-play-song')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Inspect' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Rollback' })).toBeNull()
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
    const { remote, list } = makeRemote({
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
        ensure={face.ensure}
        refresh={face.refresh}
        resolveProposal={face.resolveProposal}
        dismissProposal={face.dismissProposal}
        deletePlaybook={face.deletePlaybook}
        deleteVoicePreference={face.deleteVoicePreference}
        inspectPlaybook={face.inspectPlaybook}
        approvePlaybookProposal={face.approvePlaybookProposal}
        rollbackPlaybook={face.rollbackPlaybook}
        forgetFact={face.forgetFact}
        saveAll={face.saveAll}
        bringIn={face.bringIn}
        t={t}
      />,
    )

    await controller.load()
    expect(await screen.findByText('youtube-play-song')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Playbook missing')
    expect(screen.getByText('youtube-play-song')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }))
    await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
    expect(list).toHaveBeenCalledTimes(2)
    expect(screen.getByText('youtube-play-song')).toBeTruthy()
  })

  it('renders metrics cards, playbook insights, fallback anchors, and drives inspect/approve/rollback', async () => {
    const websitePlaybook = {
      id: 'website:shop.example',
      name: 'website:shop.example',
      domain: 'shop.example',
      source: 'website' as const,
      trigger: 'Checkout flow',
      steps: ['click (#old): Click checkout'],
      successCount: 2,
      failureCount: 1,
      updatedAt: 3000,
      version: 2,
      confidence: 0.6,
      latency: { count: 2, p50Ms: 100, p95Ms: 250 },
      stepDetails: [
        {
          action: 'click',
          selector: '#old',
          notes: 'Click checkout',
          fallbacks: [{ kind: 'role', value: 'button', label: 'Sign in', description: 'Semantic role' }],
        },
      ],
      latestSource: 'heal',
    }
    const memoryPlaybook = {
      id: 'local-note',
      name: 'local-note',
      domain: 'notes',
      source: 'memory' as const,
      trigger: 'Write a note',
      steps: ['Open notes', 'Type the note'],
      successCount: 1,
      failureCount: 0,
      updatedAt: 2000,
      version: 1,
      confidence: 0.67,
    }
    const proposal = {
      id: 'prop-web-1',
      domain: 'shop.example',
      title: 'Guard recurring browser_click failure',
      summary: 'Clustered 2 errors on shop.example.',
      proposedTitle: 'Checkout flow',
      proposedSteps: [{ action: 'click', selector: '#new', notes: 'Click new checkout', fallbacks: [] }],
      rationale: 'Selector changed.',
      evidenceCount: 2,
      status: 'pending' as const,
    }
    let approved = false
    const approveSpy = vi.fn(async ({ id }: { id: string }) => {
      approved = true
      return { ok: true as const, value: { id, status: 'applied' as const } }
    })
    const { remote, inspectPlaybook, rollbackPlaybook } = makeRemote({
      list: vi.fn(async () => ({
        ok: true as const,
        value: {
          feedbackAvailable: true,
          memoryAvailable: true,
          websitePlaybooksAvailable: true,
          proposals: [],
          playbooks: [websitePlaybook, memoryPlaybook],
          metrics: [
            {
              id: 'metric:shop.example|shop.example||browser_click|click',
              domain: 'shop.example',
              site: 'shop.example',
              tool: 'browser_click',
              taskFamily: 'click',
              attempts: 3,
              successes: 2,
              failures: 1,
              successRate: 2 / 3,
              retries: 1,
              latency: { count: 2, p50Ms: 100, p95Ms: 250 },
              takeovers: 0,
              aborts: 0,
              corrections: 1,
              tokenCost: 12,
              lastError: 'Selector timed out',
              lastErrorCode: 'ELEMENT_NOT_FOUND',
              updatedAt: 4000,
            },
          ],
          websiteProposals: approved ? [] : [proposal],
        },
      })),
      approvePlaybookProposal: approveSpy,
    })
    const controller = new LearningSettingsController(remote)
    renderLearningSection(controller)
    await controller.load()

    expect(await screen.findByText('shop.example · v2 · 60% confidence')).toBeTruthy()
    expect(screen.getByText('local-note')).toBeTruthy()
    expect(screen.getByText('Website playbook')).toBeTruthy()
    expect(screen.getByText('Memory playbook')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'Inspect' })).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: 'Rollback' })).toHaveLength(1)
    expect(screen.getByText('domain: shop.example · site: shop.example · tool: browser_click · task: click')).toBeTruthy()
    expect(screen.getAllByText('66.7%').length).toBeGreaterThan(0)
    expect(screen.getByText('3 attempts · 2 succeeded · 1 failed · 66.7% success rate')).toBeTruthy()
    expect(screen.getByText('Retries 1 · takeovers 0 · aborts 0 · corrections 1')).toBeTruthy()
    expect(screen.getByText('Token cost 12')).toBeTruthy()
    expect(screen.getByText('Last error [ELEMENT_NOT_FOUND]: Selector timed out')).toBeTruthy()
    expect(screen.getByText('Fallbacks: role:button[Sign in] (Semantic role)')).toBeTruthy()
    expect(screen.getByText('Guard recurring browser_click failure')).toBeTruthy()
    expect(screen.getByText('Why: Selector changed.')).toBeTruthy()

    // Inspect loads version history into the playbook item.
    fireEvent.click(screen.getByRole('button', { name: 'Inspect' }))
    await waitFor(() => { expect(inspectPlaybook).toHaveBeenCalledWith({ domain: 'shop.example' }) })
    expect(await screen.findByText('Version history')).toBeTruthy()
    expect(screen.getByText('v2 · auto-healed · 60% confidence · 2 worked · 1 failed')).toBeTruthy()
    expect(screen.getByText('Note: Selector healed')).toBeTruthy()

    // Rollback triggers the Remote action and refreshes inspect/playbook data.
    fireEvent.click(screen.getByRole('button', { name: 'Rollback' }))
    await waitFor(() => { expect(rollbackPlaybook).toHaveBeenCalledWith({ domain: 'shop.example' }) })

    // Approve triggers the Remote action with busy feedback and removes the proposal after reload.
    const approveButton = screen.getByRole('button', { name: 'Approve' })
    fireEvent.click(approveButton)
    await waitFor(() => { expect(approveSpy).toHaveBeenCalledWith({ id: 'prop-web-1' }) })
    await waitFor(() => { expect(screen.queryByText('Guard recurring browser_click failure')).toBeNull() })
  })

  it('surfaces rollout rollback reasons and recovers from load errors through Retry', async () => {
    const proposal = {
      id: 'prop-web-2',
      domain: 'shop.example',
      title: 'Pending update',
      summary: 'Recurring failure',
      proposedTitle: 'Checkout flow',
      proposedSteps: [{ action: 'click', selector: '#new', notes: 'Click', fallbacks: [] }],
      rationale: 'Selector changed.',
      evidenceCount: 1,
      status: 'pending' as const,
    }
    let failList = true
    const { remote } = makeRemote({
      list: vi.fn(async () => {
        if (failList) {
          failList = false
          return { ok: false as const, error: new RemoteError('learning/action-failed', 'Host unavailable', { action: 'list', code: 'DB' }) }
        }
        return {
          ok: true as const,
          value: {
            feedbackAvailable: true,
            memoryAvailable: true,
            websitePlaybooksAvailable: true,
            proposals: [],
            playbooks: [],
            metrics: [],
            websiteProposals: [proposal],
          },
        }
      }),
      approvePlaybookProposal: vi.fn(async () => ({
        ok: true as const,
        value: { id: 'prop-web-2', status: 'rolled-back' as const, reason: 'Evaluation regressed' },
      })),
    })
    const controller = new LearningSettingsController(remote)
    renderLearningSection(controller)
    await controller.load()

    expect((await screen.findByRole('alert')).textContent).toContain('Host unavailable')
    expect(screen.queryByText(en['pitfalls.empty'])).toBeNull()
    expect(screen.queryByText(en['playbooks.empty'])).toBeNull()
    expect(screen.queryByText(en['metrics.empty'])).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => { expect(screen.getByText('Pending update')).toBeTruthy() })

    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
    await waitFor(() => { expect(screen.getByText('Rolled back: Evaluation regressed')).toBeTruthy() })
    expect((screen.getByRole('alert').textContent)).toContain('Evaluation regressed')
    expect(screen.getByText('Pending update')).toBeTruthy()
  })

  it('lists learned Live voice preferences and forgets one value', async () => {
    const deleteVoicePreference = vi.fn<LearningRemote['deleteVoicePreference']>(
      async ({ key, value }) => ({ ok: true as const, value: { key, value, removed: true } }),
    )
    const { remote } = makeRemote({
      list: vi.fn<LearningRemote['list']>(async () => ({
        ok: true as const,
        value: {
          feedbackAvailable: true,
          memoryAvailable: true,
          websitePlaybooksAvailable: true,
          proposals: [],
          playbooks: [],
          voicePreferences: [
            { key: 'brevity', value: 'concise', evidenceCount: 2, confidence: 2 / 3, sample: 'Be brief please.', updatedAt: 10 },
            { key: 'language', value: 'ne', evidenceCount: 1, confidence: 0.5, sample: 'Speak in Nepali', updatedAt: 20 },
          ],
        },
      })),
      deleteVoicePreference,
    })
    const controller = new LearningSettingsController(remote)
    renderLearningSection(controller)
    await controller.load()

    expect(await screen.findByText('Reply length: concise')).toBeTruthy()
    expect(screen.getByText('Reply language: ne')).toBeTruthy()
    expect(screen.getByText('2 correction(s) · 66.7% confidence')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: 'Forget' })[0]!)
    await waitFor(() => { expect(deleteVoicePreference).toHaveBeenCalledWith({ key: 'brevity', value: 'concise' }) })
    await waitFor(() => { expect(screen.queryByText('Reply length: concise')).toBeNull() })
    expect(screen.getByText('Reply language: ne')).toBeTruthy()
  })

  it('contains a partial list failure to its card without hiding healthy cards or showing empty copy', async () => {
    const { remote } = makeRemote({
      list: vi.fn(async () => ({
        ok: true as const,
        value: {
          feedbackAvailable: true,
          memoryAvailable: true,
          websitePlaybooksAvailable: false,
          proposals: [],
          playbooks: [
            {
              id: 'local-note',
              name: 'local-note',
              domain: 'notes',
              source: 'memory' as const,
              trigger: 'Write a note',
              steps: ['Open notes'],
              successCount: 1,
              failureCount: 0,
              updatedAt: 2000,
            },
          ],
          errors: [
            {
              source: 'feedback' as const,
              action: 'listProposals',
              code: 'FEEDBACK_DB_ERROR',
              message: 'Feedback database is locked',
            },
          ],
        },
      })),
    })
    const controller = new LearningSettingsController(remote)
    renderLearningSection(controller)

    expect(await screen.findByText('local-note')).toBeTruthy()
    expect(screen.getByText('Could not load: Feedback database is locked')).toBeTruthy()
    expect(screen.queryByText(en['pitfalls.empty'])).toBeNull()
    expect(screen.queryByText(en['playbooks.empty'])).toBeNull()
  })
})
