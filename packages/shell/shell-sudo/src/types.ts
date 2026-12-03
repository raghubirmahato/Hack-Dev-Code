/**
 * Shapes the Settings page reads from the `shellSudo` remote service.
 * @module @hackdevcode/dsh-shell-sudo/types
 */

/**
 * Where sudo stands for agent shells on this Host.
 * - `ready`: a password is saved and sudo accepted it the last time it was asked.
 * - `unconfigured`: no password is saved.
 * - `rejected`: a password is saved, but sudo refused it; agents get no password until it is saved again.
 * - `no-sudo`: this machine has no `sudo` program.
 */
export type SudoState = 'ready' | 'unconfigured' | 'rejected' | 'no-sudo'

/** What the Settings row shows. */
export interface SudoStatus {
  /** Current state; see {@link SudoState}. */
  readonly state: SudoState
  /** Login name sudo authenticates. */
  readonly user: string
}

/** Why sudo did not accept a password. */
export type SudoCheckFailure = 'wrong-password' | 'not-allowed' | 'no-sudo' | 'unavailable' | 'failed'

/** The outcome of asking sudo whether a password works. */
export type SudoCheckResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: SudoCheckFailure; readonly message: string }
