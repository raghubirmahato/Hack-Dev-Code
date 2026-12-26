/** Client state controller for the Settings Learning page (`learning` Remote namespace). */
import { createSnapshotStore, type SnapshotStore } from '@hackdevcode/dsh-client-store'
import type { HostObservable } from '@hackdevcode/dsh-client-ui-slots/client'
import type { RemoteResult } from '@hackdevcode/dsh-typert-protocol'
import type {
  LearningApprovePlaybookProposalRequest,
  LearningApprovePlaybookProposalValue,
  LearningBringInRequest,
  LearningBringInValue,
  LearningDeletePlaybookRequest,
  LearningDeletePlaybookValue,
  LearningDeleteVoicePreferenceRequest,
  LearningDeleteVoicePreferenceValue,
  LearningFactView,
  LearningForgetFactRequest,
  LearningForgetFactValue,
  LearningInspectPlaybookRequest,
  LearningListErrorView,
  LearningMetricCardView,
  LearningOverview,
  LearningPlaybookInspection,
  LearningPlaybookView,
  LearningProposalDecisionRequest,
  LearningProposalDecisionValue,
  LearningProposalView,
  LearningRollbackPlaybookRequest,
  LearningRollbackPlaybookValue,
  LearningSaveValue,
  LearningVoicePreferenceView,
  LearningWebsiteProposalView,
} from '../types.ts'

/** Minimal Remote contract consumed by {@link LearningSettingsController}. */
export interface LearningRemote {
  list(): Promise<RemoteResult<LearningOverview>>
  resolveProposal(request: LearningProposalDecisionRequest): Promise<RemoteResult<LearningProposalDecisionValue>>
  dismissProposal(request: LearningProposalDecisionRequest): Promise<RemoteResult<LearningProposalDecisionValue>>
  deletePlaybook(request: LearningDeletePlaybookRequest): Promise<RemoteResult<LearningDeletePlaybookValue>>
  deleteVoicePreference(request: LearningDeleteVoicePreferenceRequest): Promise<RemoteResult<LearningDeleteVoicePreferenceValue>>
  inspectPlaybook(request: LearningInspectPlaybookRequest): Promise<RemoteResult<LearningPlaybookInspection>>
  approvePlaybookProposal(request: LearningApprovePlaybookProposalRequest): Promise<RemoteResult<LearningApprovePlaybookProposalValue>>
  rollbackPlaybook(request: LearningRollbackPlaybookRequest): Promise<RemoteResult<LearningRollbackPlaybookValue>>
  forgetFact(request: LearningForgetFactRequest): Promise<RemoteResult<LearningForgetFactValue>>
  saveAll(): Promise<RemoteResult<LearningSaveValue>>
  bringIn(request: LearningBringInRequest): Promise<RemoteResult<LearningBringInValue>>
}

/** Immutable snapshot rendered by {@link LearningSection}. */
export interface LearningSettingsState {
  readonly phase: 'idle' | 'loading' | 'ready' | 'error'
  readonly proposals: readonly LearningProposalView[]
  readonly playbooks: readonly LearningPlaybookView[]
  readonly metrics: readonly LearningMetricCardView[]
  readonly websiteProposals: readonly LearningWebsiteProposalView[]
  readonly voicePreferences: readonly LearningVoicePreferenceView[]
  readonly sourceErrors: readonly LearningListErrorView[]
  readonly websitePlaybooksAvailable: boolean
  readonly inspections: Readonly<Record<string, LearningPlaybookInspection>>
  readonly feedbackAvailable: boolean
  readonly memoryAvailable: boolean
  readonly busyKeys: readonly string[]
  readonly error: string | null
  /** What is remembered about the person. */
  readonly facts: readonly LearningFactView[]
  /** What saving or bringing in did last. */
  readonly transfer: { readonly saved: LearningSaveValue } | { readonly added: LearningBringInValue } | null
}

/** Actions and observable hook injected into {@link LearningSection}. */
export interface LearningSectionInjected {
  readonly hooks: {
    readonly learning: HostObservable<LearningSettingsState>
  }
  /** Mark the section opened and lazily load once when nothing has loaded yet. */
  readonly ensure: () => void
  readonly refresh: () => void
  readonly resolveProposal: (id: string) => void
  readonly dismissProposal: (id: string) => void
  readonly deletePlaybook: (name: string) => void
  readonly deleteVoicePreference: (key: LearningVoicePreferenceView['key'], value: string) => void
  readonly inspectPlaybook: (domain: string) => void
  readonly approvePlaybookProposal: (id: string) => void
  readonly rollbackPlaybook: (domain: string) => void
  /** Forget one remembered fact for good. */
  readonly forgetFact: (id: string) => void
  /** Save everything learned to a file. */
  readonly saveAll: () => void
  /** Add what a saved file holds. */
  readonly bringIn: (path: string) => void
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function withoutInspection(
  inspections: Readonly<Record<string, LearningPlaybookInspection>>,
  domain: string,
): Readonly<Record<string, LearningPlaybookInspection>> {
  if (!(domain in inspections)) return inspections
  return Object.fromEntries(Object.entries(inspections).filter(([key]) => key !== domain))
}

/** Manages loading, pitfall decisions, playbook inspection/approval/rollback/deletion, and metrics state. */
export class LearningSettingsController {
  /** Observable snapshot for React and unit tests. */
  readonly store: SnapshotStore<LearningSettingsState> = createSnapshotStore<LearningSettingsState>({
    phase: 'idle',
    proposals: [],
    playbooks: [],
    metrics: [],
    websiteProposals: [],
    voicePreferences: [],
    sourceErrors: [],
    websitePlaybooksAvailable: false,
    inspections: {},
    feedbackAvailable: true,
    memoryAvailable: true,
    busyKeys: [],
    error: null,
    facts: [],
    transfer: null,
  })

  private disposed = false
  private opened = false
  private loadPromise: Promise<void> | undefined
  private readonly inspectSeqs = new Map<string, number>()

  /** @param remote - generated `ctx.remote.learning` client namespace. */
  constructor(private readonly remote: LearningRemote) {}

  private isDisposed(): boolean {
    return this.disposed
  }

  /**
   * Mark the section opened and load once when the page has not loaded yet.
   * Concurrent calls share the in-flight load.
   * @returns settlement of the shared load, or immediately when already loaded.
   */
  ensure(): Promise<void> {
    if (this.isDisposed()) return Promise.resolve()
    this.opened = true
    if (this.loadPromise !== undefined) return this.loadPromise
    if (this.store.getSnapshot().phase !== 'idle') return Promise.resolve()
    return this.load()
  }

  /**
   * Reload after a connection reset only when the section has been opened before.
   * A client that never opened Settings → Learning sends no request.
   */
  handleConnectionReset(): void {
    if (this.isDisposed() || !this.opened) return
    void this.load()
  }

  /**
   * Load or reload pitfalls, stored playbooks, metrics cards, and pending website proposals from the Host.
   * Concurrent calls share one in-flight request instead of issuing duplicate reads.
   * @returns settlement of the load.
   */
  load(): Promise<void> {
    if (this.isDisposed()) return Promise.resolve()
    if (this.loadPromise !== undefined) return this.loadPromise
    this.opened = true
    const run = this.performLoad()
    this.loadPromise = run
    const clear = (): void => {
      if (this.loadPromise === run) this.loadPromise = undefined
    }
    void run.then(clear, clear)
    return run
  }

  private async performLoad(): Promise<void> {
    const current = this.store.getSnapshot()
    this.store.set({ ...current, phase: current.phase === 'ready' ? 'ready' : 'loading', error: null })
    let result: RemoteResult<LearningOverview>
    try {
      result = await this.remote.list()
    } catch (error) {
      if (this.isDisposed()) return
      this.store.set({ ...this.store.getSnapshot(), phase: 'error', error: errorMessageOf(error) })
      return
    }
    if (this.isDisposed()) return
    if (!result.ok) {
      this.store.set({ ...this.store.getSnapshot(), phase: 'error', error: result.error.message })
      return
    }
    const value = result.value
    const snap = this.store.getSnapshot()
    this.store.set({
      phase: 'ready',
      proposals: value.proposals,
      playbooks: value.playbooks,
      metrics: value.metrics ?? [],
      websiteProposals: value.websiteProposals ?? [],
      voicePreferences: value.voicePreferences ?? [],
      sourceErrors: value.errors ?? [],
      websitePlaybooksAvailable: value.websitePlaybooksAvailable ?? false,
      inspections: snap.inspections,
      feedbackAvailable: value.feedbackAvailable,
      memoryAvailable: value.memoryAvailable,
      busyKeys: snap.busyKeys,
      error: null,
      facts: value.facts ?? [],
      transfer: snap.transfer,
    })
  }

  /**
   * Resolve (approve) one open known pitfall and remove it from the open list.
   * @param id - proposal identifier.
   */
  async resolveProposal(id: string): Promise<void> {
    await this.runProposalAction(id, () => this.remote.resolveProposal({ id }))
  }

  /**
   * Dismiss (reject) one open known pitfall and remove it from the open list.
   * @param id - proposal identifier.
   */
  async dismissProposal(id: string): Promise<void> {
    await this.runProposalAction(id, () => this.remote.dismissProposal({ id }))
  }

  /**
   * Permanently delete one stored procedural playbook by unique name.
   * @param name - playbook name.
   */
  async deletePlaybook(name: string): Promise<void> {
    if (this.isDisposed()) return
    const key = `playbook:${name}`
    this.setBusy(key, true)
    try {
      const result = await this.remote.deletePlaybook({ name })
      if (this.isDisposed()) return
      if (!result.ok) {
        this.store.set({ ...this.store.getSnapshot(), error: result.error.message })
        return
      }
      const snap = this.store.getSnapshot()
      const remainingPlaybooks = snap.playbooks.filter(item => item.name !== name)
      const domain = snap.playbooks.find(item => item.name === name)?.domain
      this.store.set({
        ...snap,
        playbooks: remainingPlaybooks,
        inspections: domain === undefined ? snap.inspections : withoutInspection(snap.inspections, domain),
        error: null,
      })
    } finally {
      if (!this.isDisposed()) this.setBusy(key, false)
    }
  }

  /**
   * Forget one learned Live voice preference value and remove it from the page.
   * @param key - preference family.
   * @param value - exact value to forget.
   */
  async deleteVoicePreference(key: LearningVoicePreferenceView['key'], value: string): Promise<void> {
    if (this.isDisposed()) return
    const busyKey = `voice:${key}:${value}`
    this.setBusy(busyKey, true)
    try {
      const result = await this.remote.deleteVoicePreference({ key, value })
      if (this.isDisposed()) return
      if (!result.ok) {
        this.store.set({ ...this.store.getSnapshot(), error: result.error.message })
        return
      }
      const snap = this.store.getSnapshot()
      this.store.set({
        ...snap,
        voicePreferences: result.value.removed
          ? snap.voicePreferences.filter(item => item.key !== key || item.value !== value)
          : snap.voicePreferences,
        error: null,
      })
    } finally {
      if (!this.isDisposed()) this.setBusy(busyKey, false)
    }
  }

  /**
   * Load and display version history and metrics detail for one website playbook.
   * @param domain - website domain.
   */
  async inspectPlaybook(domain: string): Promise<void> {
    if (this.isDisposed()) return
    const seq = (this.inspectSeqs.get(domain) ?? 0) + 1
    this.inspectSeqs.set(domain, seq)
    const key = `inspect:${domain}`
    this.setBusy(key, true)
    try {
      const result = await this.remote.inspectPlaybook({ domain })
      if (this.isDisposed() || this.inspectSeqs.get(domain) !== seq) return
      if (!result.ok) {
        this.store.set({ ...this.store.getSnapshot(), error: result.error.message })
        return
      }
      const snap = this.store.getSnapshot()
      this.store.set({
        ...snap,
        inspections: { ...snap.inspections, [domain]: result.value },
        error: null,
      })
    } finally {
      if (!this.isDisposed()) this.setBusy(key, false)
    }
  }

  /**
   * Accept one pending website playbook proposal through the Host staged eval gate; reloads
   * the page state when applied and surfaces the rollback reason when evaluation regressed.
   * @param id - pending website playbook proposal identifier.
   */
  async approvePlaybookProposal(id: string): Promise<void> {
    if (this.isDisposed()) return
    const key = `apply:${id}`
    this.setBusy(key, true)
    try {
      const result = await this.remote.approvePlaybookProposal({ id })
      if (this.isDisposed()) return
      if (!result.ok) {
        this.store.set({ ...this.store.getSnapshot(), error: result.error.message })
        return
      }
      if (result.value.status !== 'applied') {
        const snap = this.store.getSnapshot()
        const nextProposals = snap.websiteProposals.map(item => (
          item.id === id
            ? { ...item, ...result.value.reason === undefined ? {} : { lastRollbackReason: result.value.reason } }
            : item
        ))
        this.store.set({
          ...snap,
          websiteProposals: nextProposals,
          error: result.value.reason ?? 'Playbook proposal evaluation rolled back.',
        })
        return
      }
      const snap = this.store.getSnapshot()
      this.store.set({
        ...snap,
        websiteProposals: snap.websiteProposals.filter(item => item.id !== id),
        error: null,
      })
      await this.load()
    } finally {
      if (!this.isDisposed()) this.setBusy(key, false)
    }
  }

  /**
   * Roll back one website playbook to its previous version through the Host staged eval gate.
   * Reloads playbooks and refreshes any open inspection detail on success.
   * @param domain - website domain.
   */
  async rollbackPlaybook(domain: string): Promise<void> {
    if (this.isDisposed()) return
    const key = `rollback:${domain}`
    this.setBusy(key, true)
    try {
      const hadInspection = domain in this.store.getSnapshot().inspections
      const result = await this.remote.rollbackPlaybook({ domain })
      if (this.isDisposed()) return
      if (!result.ok) {
        this.store.set({ ...this.store.getSnapshot(), error: result.error.message })
        return
      }
      if (result.value.status !== 'applied') {
        this.store.set({
          ...this.store.getSnapshot(),
          error: result.value.reason ?? 'Playbook rollback evaluation discarded the restore candidate.',
        })
        return
      }
      const snap = this.store.getSnapshot()
      this.store.set({ ...snap, inspections: withoutInspection(snap.inspections, domain), error: null })
      await this.load()
      if (hadInspection && !this.isDisposed()) await this.inspectPlaybook(domain)
    } finally {
      if (!this.isDisposed()) this.setBusy(key, false)
    }
  }

  /**
   * Forget one remembered fact and remove it from the page.
   * @param id - the fact's id.
   */
  async forgetFact(id: string): Promise<void> {
    await this.runAction(`fact:${id}`, () => this.remote.forgetFact({ id }), () => {
      const snap = this.store.getSnapshot()
      this.store.set({ ...snap, facts: snap.facts.filter(fact => fact.id !== id) })
    })
  }

  /** Save everything learned to a file and show where. */
  async saveAll(): Promise<void> {
    await this.runAction('transfer', () => this.remote.saveAll(), (saved) => {
      this.store.set({ ...this.store.getSnapshot(), transfer: { saved } })
    })
  }

  /**
   * Add what a saved file holds, then show the page with it.
   * @param path - the file on the Host's machine.
   */
  async bringIn(path: string): Promise<void> {
    await this.runAction('transfer', () => this.remote.bringIn({ path }), async (added) => {
      this.store.set({ ...this.store.getSnapshot(), transfer: { added } })
      await this.load()
    })
  }

  private async runAction<T>(key: string, call: () => Promise<RemoteResult<T>>, done: (value: T) => void | Promise<void>): Promise<void> {
    if (this.isDisposed()) return
    this.setBusy(key, true)
    try {
      const result = await call()
      if (this.isDisposed()) return
      this.store.set({ ...this.store.getSnapshot(), error: result.ok ? null : result.error.message })
      if (result.ok) await done(result.value)
    } finally {
      if (!this.isDisposed()) this.setBusy(key, false)
    }
  }

  /**
   * Build the slot injection object passed to {@link LearningSection}.
   * @returns injected hook and action callbacks for the section component.
   */
  inject(): LearningSectionInjected {
    return {
      hooks: { learning: this.store },
      ensure: () => { void this.ensure() },
      refresh: () => { void this.load() },
      resolveProposal: (id) => { void this.resolveProposal(id) },
      dismissProposal: (id) => { void this.dismissProposal(id) },
      deletePlaybook: (name) => { void this.deletePlaybook(name) },
      deleteVoicePreference: (key, value) => { void this.deleteVoicePreference(key, value) },
      inspectPlaybook: (domain) => { void this.inspectPlaybook(domain) },
      approvePlaybookProposal: (id) => { void this.approvePlaybookProposal(id) },
      rollbackPlaybook: (domain) => { void this.rollbackPlaybook(domain) },
      forgetFact: (id) => { void this.forgetFact(id) },
      saveAll: () => { void this.saveAll() },
      bringIn: (path) => { void this.bringIn(path) },
    }
  }

  /** Stop honoring in-flight Remote replies after plugin unload. */
  dispose(): void {
    this.disposed = true
    this.inspectSeqs.clear()
  }

  private async runProposalAction(
    id: string,
    call: () => Promise<RemoteResult<LearningProposalDecisionValue>>,
  ): Promise<void> {
    if (this.isDisposed()) return
    const key = `proposal:${id}`
    this.setBusy(key, true)
    try {
      const result = await call()
      if (this.isDisposed()) return
      if (!result.ok) {
        this.store.set({ ...this.store.getSnapshot(), error: result.error.message })
        return
      }
      const snap = this.store.getSnapshot()
      this.store.set({
        ...snap,
        proposals: snap.proposals.filter(item => item.id !== id),
        error: null,
      })
    } finally {
      if (!this.isDisposed()) this.setBusy(key, false)
    }
  }

  private setBusy(key: string, busy: boolean): void {
    const snap = this.store.getSnapshot()
    let next = snap.busyKeys
    if (busy) {
      if (!snap.busyKeys.includes(key)) next = [...snap.busyKeys, key]
    } else {
      next = snap.busyKeys.filter(entry => entry !== key)
    }
    if (next !== snap.busyKeys) this.store.set({ ...snap, busyKeys: next })
  }
}
