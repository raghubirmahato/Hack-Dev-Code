/** How often the desktop app restarts a Host that stopped while it was serving, before it asks the person. */

/** Restarts allowed within one window of time. */
const RESTARTS = 2

/** The window, in milliseconds, those restarts are counted in. */
const WINDOW_MS = 10 * 60_000

/**
 * Counts automatic Host restarts so a Host that keeps failing ends in the recovery dialog instead of a restart loop.
 */
export class HostRestartBudget {
  private readonly restarts: number[] = []

  /**
   * @param limit - restarts allowed within the window.
   * @param windowMs - the window in milliseconds.
   * @param now - the clock; tests replace it.
   */
  constructor(
    private readonly limit = RESTARTS,
    private readonly windowMs = WINDOW_MS,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Use one restart if the budget allows it.
   * @returns whether the Host may be restarted now.
   */
  take(): boolean {
    const at = this.now()
    while (this.restarts.length > 0 && at - (this.restarts[0] as number) >= this.windowMs) this.restarts.shift()
    if (this.restarts.length >= this.limit) return false
    this.restarts.push(at)
    return true
  }
}
