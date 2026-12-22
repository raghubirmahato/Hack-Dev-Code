/**
 * What a recovered tool call changed: compares the arguments of a failed call with those of the next call to the same
 * tool that worked, and names the difference without repeating anything a person or a page may have written.
 * @module @hackdevcode/dsh-feedback-miner/fixes
 */

/** SQLite DDL of the learned fixes: how often one change of arguments followed, and ended, one kind of failure. */
export const LEARNED_FIXES_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS learned_fixes (
  fingerprint TEXT NOT NULL,
  fix TEXT NOT NULL,
  tool TEXT NOT NULL,
  successes INTEGER NOT NULL,
  failures INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  PRIMARY KEY (fingerprint, fix)
);
`

/** Parameters whose text is a fixed choice of the tool, never something typed, so it can be named. */
const CHOICE_PARAMETER = /^(?:action|mode|button|kind|type|role|format|method|state|scope|direction|level|press|delivery_mode)$/u

/** A fixed choice is one short word. */
const CHOICE_VALUE = /^[a-z][a-z0-9_-]{0,31}$/u

/** Parameters that name a program or a setting, whose corrected spelling is the fix itself (gnome-calculator for Calculator). */
const NAME_PARAMETER = /^(?:app|group|program|package|provider|model|language|preset|profile)$/u

/** A name is short and has nothing of a path, a command line or a sentence in it. */
const NAME_VALUE = /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N}.+_-]*(?: [\p{L}\p{M}\p{N}.+_-]+){0,2}$/u

/** Most differences named; calls that differ in more are different requests rather than a correction. */
const MAX_CHANGES = 4

/** A parameter's value when it can be shown: a switch, a fixed choice, or the name of a program. */
function shown(name: string, value: unknown): string | undefined {
  if (typeof value === 'boolean') return String(value)
  if (typeof value === 'string' && CHOICE_PARAMETER.test(name) && CHOICE_VALUE.test(value)) return value
  if (typeof value === 'string' && value.length <= 48 && NAME_PARAMETER.test(name) && NAME_VALUE.test(value)) return value
  return undefined
}

/** The call's arguments as an object, or undefined for any other shape. */
function record(args: unknown): Readonly<Record<string, unknown>> | undefined {
  return typeof args === 'object' && args !== null && !Array.isArray(args) ? args as Readonly<Record<string, unknown>> : undefined
}

/**
 * Name what the working call did differently.
 * @param failed - arguments of the failed call.
 * @param worked - arguments of the later call to the same tool that worked.
 * @returns one sentence, or undefined when the calls differ only in values that are not shown, or in too much.
 */
export function describeFix(failed: unknown, worked: unknown): string | undefined {
  const before = record(failed), after = record(worked)
  if (before === undefined || after === undefined) return undefined
  if (JSON.stringify(before) === JSON.stringify(after)) return 'send the same call once more; the failure was temporary'
  const named = (name: string, value: unknown): string => {
    const text = shown(name, value)
    return text === undefined ? `"${name}"` : `"${name}": ${text}`
  }
  const keys = (args: Readonly<Record<string, unknown>>): string[] => Object.keys(args).filter(key => args[key] !== undefined).sort()
  const removed = keys(before).filter(key => after[key] === undefined)
  const added = keys(after).filter(key => before[key] === undefined)
  const changed = keys(after).filter((key) => {
    const was = shown(key, before[key]), is = shown(key, after[key])
    return was !== undefined && is !== undefined && was !== is
  })
  const count = removed.length + added.length + changed.length
  if (count === 0 || count > MAX_CHANGES) return undefined
  return [
    ...removed.length === 0 ? [] : [`leave out ${removed.map(key => `"${key}"`).join(', ')}`],
    ...added.length === 0 ? [] : [`add ${added.map(key => named(key, after[key])).join(', ')}`],
    ...changed.map(key => `use ${named(key, after[key])} instead of ${String(shown(key, before[key]))}`),
  ].join('; ')
}
