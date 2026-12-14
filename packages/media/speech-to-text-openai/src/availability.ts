/** Cloud readiness derived from the selected OpenAI-compatible provider's credentials; no network call on activation. */
import type { SpeechPreparation, SpeechPreparationState } from '@hackdevcode/dsh-experimental-speech-to-text/types'

/**
 * Inspect whether recordings can currently be sent to the configured cloud provider.
 * @returns complete preparation state to publish.
 */
export type ReadinessInspection = () => Promise<SpeechPreparationState>

/** Host-owned cloud readiness; latest inspection wins and disposal halts further publication. */
export class CloudReadiness implements SpeechPreparation {
  private state: SpeechPreparationState = { phase: 'unavailable', reason: 'sign-in-required' }
  private readonly listeners = new Set<() => void>()
  private generation = 0
  private closed = false

  /** @param inspection - credential check rerun whenever provider credentials or settings change. */
  constructor(private readonly inspection: ReadinessInspection) {}

  /** @returns the latest published state. */
  snapshot(): SpeechPreparationState {
    return this.state
  }

  /** @param listener - invalidation callback. @returns subscription disposer. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** Re-inspect credentials; cloud recognition has no local files to download. */
  prepare(): void {
    void this.refresh()
  }

  /** Nothing downloads in the background, so cancellation is immediate. */
  async cancel(): Promise<void> {}

  /**
   * Run the credential inspection; stale completions are ignored and unexpected errors publish `failed`.
   * @returns after this inspection settles.
   */
  async refresh(): Promise<void> {
    const generation = ++this.generation
    let next: SpeechPreparationState
    try {
      next = await this.inspection()
    } catch (error) {
      next = { phase: 'failed', message: error instanceof Error ? error.message : String(error) }
    }
    if (generation !== this.generation || this.closed) return
    this.state = next
    for (const listener of this.listeners) listener()
  }

  /** Stop publishing; later inspections settle silently. */
  dispose(): void {
    this.closed = true
    this.listeners.clear()
  }
}
