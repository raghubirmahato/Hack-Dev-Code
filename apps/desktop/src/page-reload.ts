/** When the desktop app loads its page again after the page's process died, before it asks the person. */

/** A page that dies sooner than this after it was loaded, in milliseconds, counts as one that cannot start. */
const QUICK_MS = 10_000

/** Quick failures in a row after which the person is asked. */
const QUICK_LIMIT = 5

/** Page failures within the window, quick or not, after which the person is asked. */
const LIMIT = 30

/** The window, in milliseconds, all failures are counted in. */
const WINDOW_MS = 10 * 60_000

/** What to do about a page whose process died. */
export type PageReloadStep = 'reload' | 'reload-clean' | 'ask'

/**
 * Tells a page that cannot start from one that stops now and then. Only the first is worth a dialog that ends the running
 * tasks: the Host keeps working while the page is loaded again.
 */
export class PageReloads {
  private readonly failures: number[] = []
  private quick = 0

  /**
   * @param now - the clock; tests replace it.
   */
  constructor(private readonly now: () => number = Date.now) {}

  /**
   * Record that the page's process died.
   * @returns load the page again, load it without its cached code (from the second failure on), or ask the person.
   */
  failed(): PageReloadStep {
    const at = this.now()
    const last = this.failures.at(-1)
    this.quick = last !== undefined && at - last < QUICK_MS ? this.quick + 1 : 1
    while (this.failures.length > 0 && at - (this.failures[0] as number) >= WINDOW_MS) this.failures.shift()
    this.failures.push(at)
    if (this.quick >= QUICK_LIMIT || this.failures.length > LIMIT) return 'ask'
    return this.failures.length > 1 ? 'reload-clean' : 'reload'
  }
}
