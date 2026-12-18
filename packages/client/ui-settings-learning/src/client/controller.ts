/** Client state controller for the Settings Learning page (`learning` Remote namespace). */
import { createSnapshotStore, type SnapshotStore } from '@hackdevcode/dsh-client-store'
import type { HostObservable } from '@hackdevcode/dsh-client-ui-slots/client'
import type { RemoteResult } from '@hackdevcode/dsh-typert-protocol'
import type {
  LearningDeletePlaybookRequest,
  LearningDeletePlaybookValue,
  LearningOverview,
  LearningPlaybookView,
  LearningProposalDecisionRequest,
  LearningProposalDecisionValue,
  LearningProposalView,
} from '../types.ts'

/** Minimal Remote contract consumed by {@link LearningSettingsController}. */
export interface LearningRemote {
  list(): Promise<RemoteResult<LearningOverview>>
  resolveProposal(request: LearningProposalDecisionRequest): Promise<RemoteResult<LearningProposalDecisionValue>>
  dismissProposal(request: LearningProposalDecisionRequest): Promise<RemoteResult<LearningProposalDecisionValue>>
  deletePlaybook(request: LearningDeletePlaybookRequest): Promise<RemoteResult<LearningDeletePlaybookValue>>
}

/** Immutable snapshot rendered by {@link LearningSection}. */
export interface LearningSettingsState {
  readonly phase: 'loading' | 'ready' | 'error'
  readonly proposals: readonly LearningProposalView[]
  readonly playbooks: readonly LearningPlaybookView[]
  readonly feedbackAvailable: boolean
  readonly memoryAvailable: boolean
  readonly busyKeys: readonly string[]
  readonly error: string | null
}

/** Actions and observable hook injected into {@link LearningSection}. */
export interface LearningSectionInjected {
  readonly hooks: {
    readonly learning: HostObservable<LearningSettingsState>
  }
  readonly refresh: () => void
  readonly resolveProposal: (id: string) => void
  readonly dismissProposal: (id: string) => void
  readonly deletePlaybook: (name: string) => void
}

/** Manages loading, resolving/dismissing known pitfalls, and deleting stored playbooks. */
export class LearningSettingsController {
  /** Observable snapshot for React and unit tests. */
  readonly store: SnapshotStore<LearningSettingsState> = createSnapshotStore<LearningSettingsState>({
    phase: 'loading',
    proposals: [],
    playbooks: [],
    feedbackAvailable: true,
    memoryAvailable: true,
    busyKeys: [],
    error: null,
  })

  private disposed = false
  private loadSeq = 0

  /** @param remote - generated `ctx.remote.learning` client namespace. */
  constructor(private readonly remote: LearningRemote) {}

  private isDisposed(): boolean {
    return this.disposed
  }

  /** Load or reload open known pitfalls and stored playbooks from the Host. */
  async load(): Promise<void> {
    if (this.isDisposed()) return
    const seq = ++this.loadSeq
    const current = this.store.getSnapshot()
    this.store.set({ ...current, phase: current.phase === 'ready' ? 'ready' : 'loading', error: null })
    const result = await this.remote.list()
    if (this.isDisposed() || seq !== this.loadSeq) return
    if (!result.ok) {
      this.store.set({ ...this.store.getSnapshot(), phase: 'error', error: result.error.message })
      return
    }
    this.store.set({
      phase: 'ready',
      proposals: result.value.proposals,
      playbooks: result.value.playbooks,
      feedbackAvailable: result.value.feedbackAvailable,
      memoryAvailable: result.value.memoryAvailable,
      busyKeys: this.store.getSnapshot().busyKeys,
      error: null,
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
      this.store.set({
        ...snap,
        playbooks: snap.playbooks.filter(item => item.name !== name),
        error: null,
      })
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
      refresh: () => { void this.load() },
      resolveProposal: (id) => { void this.resolveProposal(id) },
      dismissProposal: (id) => { void this.dismissProposal(id) },
      deletePlaybook: (name) => { void this.deletePlaybook(name) },
    }
  }

  /** Stop honoring in-flight Remote replies after plugin unload. */
  dispose(): void {
    this.disposed = true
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
