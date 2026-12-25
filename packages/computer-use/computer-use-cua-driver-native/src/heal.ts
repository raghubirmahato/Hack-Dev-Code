/**
 * Pure helpers for self-healing `desktop_element` actions with `expect`: chooses the alternate delivery route
 * (real pointer click <-> accessible `invoke`) only for repeatable dual-route actions, and re-resolves the target
 * control from a fresh window read before attempting the alternate route.
 * @module @hackdevcode/dsh-computer-use-cua-driver-native/heal
 */

import { parseControlLines, rankControlMatches, selectControlMatch } from './match.ts'

/** Delivery route for a dual-route `desktop_element` action. */
export type ElementRoute = 'click' | 'invoke'

/** Primary and alternate delivery routes for a repeatable click/invoke element action. */
export interface ElementRoutePlan {
  /** Route tried first. */
  readonly primary: ElementRoute
  /** Alternate route tried once when every primary attempt misses `expect`. */
  readonly alternate: ElementRoute
  /** Human-readable name for the primary route. */
  readonly primaryLabel: string
  /** Human-readable name for the alternate route. */
  readonly alternateLabel: string
}

/** Result of re-resolving a control from a fresh window read before trying the alternate route. */
export type ReResolveResult =
  | { readonly status: 'found'; readonly index: number; readonly label: string }
  | { readonly status: 'gone'; readonly reason: string }
  | { readonly status: 'ambiguous'; readonly reason: string }

const CLICK_ROUTE_ACTIONS: ReadonlySet<string> = new Set(['click', 'double_click'])

/**
 * Determine whether an element action has a safe alternate route when every primary `expect` attempt misses.
 * Only repeatable click actions (`click`, `double_click`) and `invoke` have a dual route. A right-click has none:
 * the accessible action would press the control whose menu was wanted;
 * non-repeatable actions (`toggle`) and single-route actions (`set_value`, `expand`, `collapse`, `select`, `focus`)
 * return `undefined` so they are never double-applied.
 * @param action - the `desktop_element` action name.
 * @param repeatable - result of the existing repeatability check (`true`, or a refusal reason string).
 * @returns primary/alternate route plan, or `undefined` when no route switch is allowed.
 */
export function elementRoutePlan(action: string, repeatable: true | string): ElementRoutePlan | undefined {
  if (repeatable !== true) return undefined
  if (CLICK_ROUTE_ACTIONS.has(action)) {
    return {
      primary: 'click',
      alternate: 'invoke',
      primaryLabel: 'a real click',
      alternateLabel: 'the accessible action',
    }
  }
  if (action === 'invoke') {
    return {
      primary: 'invoke',
      alternate: 'click',
      primaryLabel: 'the accessible action',
      alternateLabel: 'a real click',
    }
  }
  return undefined
}

/**
 * Re-resolve a control from a fresh `readText` dump by the same `index`, `name`, or `role` before trying the
 * alternate route. Reports `gone` or `ambiguous` instead of letting the caller act on a stale or missing control.
 * @param readText - fresh numbered control list from `backend.readText`.
 * @param query - the original selector fields (`index`, `name`, `role`).
 * @returns fresh control index and line when uniquely found, or why it cannot be acted on.
 */
export function reResolveFromRead(
  readText: string,
  query: { readonly index?: number; readonly name?: string; readonly role?: string },
): ReResolveResult {
  const candidates = parseControlLines(readText.split('\n'))
  if (query.index !== undefined) {
    const match = candidates.find(candidate => candidate.index === query.index)
    if (match === undefined) {
      return {
        status: 'gone',
        reason: `control [${String(query.index)}] is no longer present after re-reading the window`,
      }
    }
    return { status: 'found', index: match.index, label: match.rawLine }
  }
  const name = (query.name ?? '').trim()
  if (name.length > 0) {
    const ranked = rankControlMatches(candidates, name, query.role)
    const selected = selectControlMatch(ranked)
    if (selected.status === 'none') {
      return {
        status: 'gone',
        reason: `control "${name}" is no longer present after re-reading the window`,
      }
    }
    if (selected.status === 'tied') {
      return {
        status: 'ambiguous',
        reason: `${String(ranked.length)} controls match "${name}" equally after re-reading the window; pass index`,
      }
    }
    return { status: 'found', index: selected.match.candidate.index, label: selected.match.candidate.rawLine }
  }
  const role = (query.role ?? '').trim()
  if (role.length > 0) {
    const wanted = role.toLowerCase()
    const matches = candidates.filter(candidate => candidate.role.toLowerCase() === wanted)
    if (matches.length === 0) {
      return { status: 'gone', reason: `no ${role} control is present after re-reading the window` }
    }
    if (matches.length > 1) {
      return { status: 'ambiguous', reason: `${String(matches.length)} ${role} controls match after re-reading the window; pass index` }
    }
    const only = matches[0]
    if (only === undefined) return { status: 'gone', reason: `no ${role} control is present after re-reading the window` }
    return { status: 'found', index: only.index, label: only.rawLine }
  }
  return { status: 'gone', reason: 'control could not be re-resolved after re-reading the window' }
}
