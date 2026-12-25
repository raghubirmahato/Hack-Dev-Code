/**
 * Verify-and-retry for whole-desktop actions: the outcome an action is expected to bring about, checked from fresh
 * state after the action, with a bounded number of repeats when it does not show.
 * @module @hackdevcode/dsh-computer-use-cua-driver-native/verify
 */

import { CuaDriverError } from './error.ts'

/** The `expect` argument of an action, as the model writes it. */
export interface Expectation {
  /** Text the window shows once the action has worked (with `gone`, text it no longer shows). */
  text?: string | undefined
  /** Part of the title of a window that opens once the action has worked (with `gone`, a window that closes). */
  window_title?: string | undefined
  /** The window's text differs from what it showed before the action. */
  changed?: boolean | undefined
  /** Invert `text` or `window_title`. */
  gone?: boolean | undefined
  /** Part of the title of the window whose text is checked; the window in front at each check when omitted. */
  in?: string | undefined
  /** How long the outcome may take to show, 500 to 60000 milliseconds. */
  timeout_ms?: number | undefined
  /** How many times the action is repeated when the outcome does not show. */
  retries?: number | undefined
}

/** One validated expectation. */
export type CheckedExpectation =
  | { readonly kind: 'text'; readonly text: string; readonly gone: boolean; readonly in?: string | undefined; readonly timeoutMs: number; readonly retries: number }
  | { readonly kind: 'window'; readonly title: string; readonly gone: boolean; readonly timeoutMs: number; readonly retries: number }
  | { readonly kind: 'changed'; readonly in?: string | undefined; readonly timeoutMs: number; readonly retries: number }

/** How long an expected outcome may take to show unless told otherwise. */
export const EXPECT_TIMEOUT_MS = 5000

/** Most repeats one action may make. */
export const MAX_RETRIES = 3

/**
 * Validate an `expect` argument before the action runs, so a malformed expectation never sends input.
 * @param raw - the argument, or undefined when the action expects nothing.
 * @param repeatable - true when the action is safe to repeat, else why it is not (`typing again would enter the text twice`).
 * @returns the expectation, or undefined when none was given.
 * @throws when the expectation names no outcome or several, or asks for repeats the action cannot make.
 */
export function checkedExpectation(raw: Expectation | undefined, repeatable: true | string): CheckedExpectation | undefined {
  if (raw === undefined) return undefined
  const text = raw.text?.trim() ?? ''
  const title = raw.window_title?.trim() ?? ''
  // `gone` alone means that the window the action works in goes away, which is a change of what is in front.
  const bareGone = raw.gone === true && text.length === 0 && title.length === 0 && raw.changed !== true
  const kinds = [text.length > 0, title.length > 0, raw.changed === true || bareGone].filter(Boolean).length
  if (kinds !== 1) {
    throw new CuaDriverError('expect needs exactly one of text, window_title or changed: true', 'CUA_DRIVER_INVALID_ARGUMENT')
  }
  const timeoutMs = Math.round(raw.timeout_ms ?? EXPECT_TIMEOUT_MS)
  if (!Number.isFinite(timeoutMs) || timeoutMs < 500 || timeoutMs > 60_000) {
    throw new CuaDriverError('expect.timeout_ms must be between 500 and 60000', 'CUA_DRIVER_INVALID_ARGUMENT')
  }
  const retries = raw.retries ?? 0
  if (!Number.isInteger(retries) || retries < 0 || retries > MAX_RETRIES) {
    throw new CuaDriverError(
      `expect.retries must be a whole number from 0 to ${String(MAX_RETRIES)}`,
      'CUA_DRIVER_INVALID_ARGUMENT',
    )
  }
  if (retries > 0 && repeatable !== true) {
    throw new CuaDriverError(
      `expect.retries is not available here: ${repeatable}; check the outcome and fix it instead`,
      'CUA_DRIVER_INVALID_ARGUMENT',
    )
  }
  const where = raw.in?.trim()
  const scope = where === undefined || where.length === 0 ? undefined : where
  const gone = raw.gone === true
  if (title.length > 0) {
    if (scope !== undefined) {
      throw new CuaDriverError('expect.in applies to text and changed, not to window_title', 'CUA_DRIVER_INVALID_ARGUMENT')
    }
    return { kind: 'window', title, gone, timeoutMs, retries }
  }
  if (text.length > 0) return { kind: 'text', text, gone, in: scope, timeoutMs, retries }
  if (gone && !bareGone) {
    throw new CuaDriverError('expect.gone applies to text and window_title, not to changed', 'CUA_DRIVER_INVALID_ARGUMENT')
  }
  return { kind: 'changed', in: scope, timeoutMs, retries }
}

/**
 * Poll a window's text until it differs from what it showed before an action, comparing with runs of white space
 * treated as one space so a reflow alone is no change.
 * @param read - reads the window's current text.
 * @param before - the window text or pixel fingerprint before the action.
 * @param timeoutMs - limit in milliseconds.
 * @param signal - cancels the wait.
 * @param intervalMs - polling interval.
 * @returns a description of the change.
 * @throws when the limit passes with the text unchanged.
 */
export async function waitForChange(
  read: () => Promise<string>, before: string, timeoutMs: number, signal?: AbortSignal, intervalMs = 400,
): Promise<string> {
  const squash = (value: string): string => value.replace(/\s+/gu, ' ').trim()
  const original = squash(before)
  const started = Date.now()
  for (;;) {
    signal?.throwIfAborted()
    const waited = Date.now() - started
    if (squash(await read()) !== original) return `The window changed after ${String(waited)} ms.`
    if (waited >= timeoutMs) {
      throw new CuaDriverError(`the window did not change within ${String(timeoutMs)} ms`, 'CUA_DRIVER_TIMEOUT')
    }
    await new Promise(resolve => setTimeout(resolve, intervalMs))
  }
}

/**
 * The expectation in a few words, for the result the model reads.
 * @param expectation - the validated expectation.
 * @returns a phrase such as `"Saved" shown` or `a window titled "Save As" open`.
 */
export function describeExpectation(expectation: CheckedExpectation): string {
  switch (expectation.kind) {
    case 'text':
      return `"${expectation.text}" ${expectation.gone ? 'no longer shown' : 'shown'}${expectation.in === undefined ? '' : ` in "${expectation.in}"`}`
    case 'window':
      return `a window titled "${expectation.title}" ${expectation.gone ? 'closed' : 'open'}`
    case 'changed':
      return `${expectation.in === undefined ? 'the window in front' : `the window "${expectation.in}"`} changed`
  }
}

/**
 * Poll a window until what it shows stops changing for `quietMs`: a page finished loading, an animation ended, a
 * list stopped filling. White space differences do not count as change.
 * @param read - reads what the window shows now: its text, or a fingerprint of its pixels when it has no text.
 * @param quietMs - how long it must stay the same.
 * @param timeoutMs - limit, 500 to 60000 milliseconds.
 * @param signal - cancels the wait.
 * @param intervalMs - polling interval.
 * @returns a description of when it settled.
 * @throws when the limit passes while it is still changing.
 */
export async function waitForStable(
  read: () => Promise<string>, quietMs: number, timeoutMs: number, signal?: AbortSignal, intervalMs = 300,
): Promise<string> {
  if (!Number.isFinite(quietMs) || quietMs < 200 || quietMs > 10_000) {
    throw new CuaDriverError('quiet_ms must be between 200 and 10000', 'CUA_DRIVER_INVALID_ARGUMENT')
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs < 500 || timeoutMs > 60_000) {
    throw new CuaDriverError('timeout_ms must be between 500 and 60000', 'CUA_DRIVER_INVALID_ARGUMENT')
  }
  const squash = (value: string): string => value.replace(/\s+/gu, ' ').trim()
  const started = Date.now()
  let last = squash(await read())
  let since = Date.now()
  for (;;) {
    signal?.throwIfAborted()
    if (Date.now() - since >= quietMs) return `The window stayed the same for ${String(quietMs)} ms, ${String(Date.now() - started)} ms after the wait began.`
    if (Date.now() - started >= timeoutMs) {
      throw new CuaDriverError(`the window was still changing after ${String(timeoutMs)} ms`, 'CUA_DRIVER_TIMEOUT')
    }
    await new Promise(resolve => setTimeout(resolve, Math.min(intervalMs, Math.max(1, quietMs - (Date.now() - since)))))
    const now = squash(await read())
    if (now !== last) {
      last = now
      since = Date.now()
    }
  }
}
