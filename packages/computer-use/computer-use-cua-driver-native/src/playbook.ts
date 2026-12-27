/**
 * Named, parameterized desktop playbooks stored as JSON files under the Hack Dev Code home.
 * @module @hackdevcode/dsh-computer-use-cua-driver-native/playbook
 */

import { randomBytes } from 'node:crypto'
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { resolveDshHome } from '@hackdevcode/dsh-home-paths'
import type { SequenceStep } from './displays.ts'
import { CuaDriverError } from './error.ts'
import type { Expectation } from './verify.ts'

/** Subdirectory under the Hack Dev Code home storing saved desktop playbooks. */
export const PLAYBOOK_DIR_NAME = 'desktop-playbooks'

/** Maximum number of steps allowed in one playbook (matches `desktop_sequence`). */
export const PLAYBOOK_MAX_STEPS = 30

/** Maximum serialized UTF-8 byte size for a playbook file (64 KiB). */
export const PLAYBOOK_MAX_BYTES = 65_536

/** Maximum character length for a playbook description. */
export const PLAYBOOK_MAX_DESCRIPTION_CHARS = 500

/** Allowed playbook names: 1 to 64 ASCII letters, digits, dashes or underscores. */
export const PLAYBOOK_NAME_PATTERN = /^[A-Za-z0-9_-]{1,64}$/u

/** Allowed parameter names inside `params` and `{{name}}` placeholders. */
export const PLAYBOOK_PARAM_PATTERN = /^[A-Za-z0-9_-]{1,64}$/u

/** Every valid `desktop_sequence` step action. */
const SEQUENCE_ACTIONS: ReadonlySet<string> = new Set([
  'launch', 'open', 'keys', 'type', 'wait', 'read', 'screenshot', 'ocr', 'element', 'fill', 'focus', 'minimize',
  'maximize', 'restore', 'close', 'move', 'click', 'drag', 'scroll', 'sleep', 'reserve', 'release',
])

/** String fields on one `SequenceStep` that may carry `{{name}}` placeholders. */
const STEP_STRING_FIELDS = [
  'app', 'element_action', 'name', 'role', 'value', 'keys', 'text',
  'target', 'title', 'onto', 'button', 'modifiers', 'direction', 'submit', 'until',
] as const satisfies readonly (keyof SequenceStep)[]

/** Number fields on one `SequenceStep`. */
const STEP_NUMBER_FIELDS = [
  'index', 'width', 'height', 'handle', 'quiet_ms', 'timeout_ms',
  'x', 'y', 'to_x', 'to_y', 'count', 'repeat', 'amount', 'ms', 'seconds',
] as const satisfies readonly (keyof SequenceStep)[]

/** Boolean fields on one `SequenceStep`. */
const STEP_BOOLEAN_FIELDS = ['optional', 'gone', 'stable', 'paste'] as const satisfies readonly (keyof SequenceStep)[]

/** String fields on `Expectation` that may carry `{{name}}` placeholders. */
const EXPECT_STRING_FIELDS = ['text', 'window_title', 'in'] as const satisfies readonly (keyof Expectation)[]

/** Boolean fields on `Expectation`. */
const EXPECT_BOOLEAN_FIELDS = ['changed', 'gone'] as const satisfies readonly (keyof Expectation)[]

/** Number fields on `Expectation`. */
const EXPECT_NUMBER_FIELDS = ['timeout_ms', 'retries'] as const satisfies readonly (keyof Expectation)[]

const STEP_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  'action', 'expect', 'fields', ...STEP_STRING_FIELDS, ...STEP_NUMBER_FIELDS, ...STEP_BOOLEAN_FIELDS,
])

const EXPECT_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  ...EXPECT_STRING_FIELDS, ...EXPECT_BOOLEAN_FIELDS, ...EXPECT_NUMBER_FIELDS,
])

/** Matches any `{{...}}` token so invalid placeholder names are rejected cleanly. */
const RAW_PLACEHOLDER = /\{\{([^{}]*)\}\}/gu

/** One stored desktop playbook. */
export interface DesktopPlaybook {
  /** Validated identifier (letters, digits, `-`, `_`). */
  readonly name: string
  /** Short description of what the playbook does. */
  readonly description: string
  /** Ordered parameter names accepted when running the playbook. */
  readonly params: readonly string[]
  /** Parameterized sequence steps (1 to 30). */
  readonly steps: readonly SequenceStep[]
  /** ISO-8601 timestamp recorded when saved. */
  readonly savedAt: string
}

/** Input passed to {@link savePlaybook}. */
export interface SavePlaybookInput {
  /** Playbook name. */
  readonly name: string
  /** Optional short description (defaults to empty string). */
  readonly description?: string | undefined
  /** Optional declared parameter names; inferred from step placeholders when omitted. */
  readonly params?: readonly string[] | undefined
  /** Sequence steps (1 to 30). */
  readonly steps: readonly SequenceStep[]
}

/** Summary entry returned by {@link listPlaybooks}. */
export interface PlaybookSummary {
  /** Playbook name. */
  readonly name: string
  /** Short description. */
  readonly description: string
  /** Declared parameter names. */
  readonly params: readonly string[]
  /** Number of steps in the playbook. */
  readonly stepCount: number
  /** ISO-8601 timestamp when saved. */
  readonly savedAt: string
}

/** Result of listing saved playbooks in a directory. */
export interface PlaybookListResult {
  /** Valid playbooks sorted by name. */
  readonly playbooks: readonly PlaybookSummary[]
  /** Stem names of malformed files that were treated as absent. */
  readonly malformed: readonly string[]
}

/**
 * Resolve the default directory for stored desktop playbooks (`<home>/desktop-playbooks`).
 * @returns the absolute directory path under the Hack Dev Code home.
 */
export function defaultPlaybooksDir(): string {
  return join(resolveDshHome(), PLAYBOOK_DIR_NAME)
}

/**
 * Validate a playbook name against the safe filename pattern.
 * @param name - candidate playbook name.
 * @returns the validated playbook name.
 * @throws when the name is empty, too long, or contains characters outside `[A-Za-z0-9_-]`.
 */
export function validatePlaybookName(name: string): string {
  if (!PLAYBOOK_NAME_PATTERN.test(name)) {
    throw new CuaDriverError(
      `invalid playbook name "${name}": use 1 to 64 letters, digits, "-" or "_"`,
      'CUA_DRIVER_INVALID_ARGUMENT',
    )
  }
  return name
}

/** Whether a value is a non-null plain record (not an array). */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Whether a Node error represents a missing file or directory. */
function isMissingError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: unknown }).code === 'ENOENT'
}

/**
 * Scan one string for `{{name}}` placeholders and record valid names in order.
 * @param text - string value to scan.
 * @param seen - ordered set of discovered parameter names.
 * @throws when a `{{...}}` token contains an invalid parameter name.
 */
function scanPlaceholders(text: string, seen: Set<string>): void {
  for (const match of text.matchAll(RAW_PLACEHOLDER)) {
    const raw = match[1] ?? ''
    if (!PLAYBOOK_PARAM_PATTERN.test(raw)) {
      throw new CuaDriverError(
        `invalid placeholder "${match[0]}": parameter names must be 1 to 64 letters, digits, "-" or "_"`,
        'CUA_DRIVER_INVALID_ARGUMENT',
      )
    }
    seen.add(raw)
  }
}

/**
 * Extract all `{{name}}` parameter placeholders referenced across a playbook's steps.
 * @param steps - sequence steps to inspect.
 * @returns unique parameter names in first-appearance order.
 * @throws when any `{{...}}` placeholder has an invalid parameter name.
 */
export function extractPlaceholders(steps: readonly SequenceStep[]): string[] {
  const seen = new Set<string>()
  for (const step of steps) {
    for (const field of STEP_STRING_FIELDS) {
      const value = step[field]
      if (typeof value === 'string') scanPlaceholders(value, seen)
    }
    for (const { field, value } of step.fields ?? []) {
      scanPlaceholders(field, seen)
      scanPlaceholders(value, seen)
    }
    if (step.expect !== undefined) {
      for (const field of EXPECT_STRING_FIELDS) {
        const value = step.expect[field]
        if (typeof value === 'string') scanPlaceholders(value, seen)
      }
    }
  }
  return [...seen]
}

/**
 * Validate and normalize an `expect` object inside a playbook step.
 * @param raw - candidate expectation value.
 * @param stepIndex - 1-based step number for error messages.
 * @returns validated expectation clone.
 * @throws when the expectation has invalid shape or field types.
 */
function validateExpect(raw: unknown, stepIndex: number): Expectation {
  if (!isRecord(raw)) {
    throw new CuaDriverError(`step ${String(stepIndex)}: expect must be an object`, 'CUA_DRIVER_INVALID_ARGUMENT')
  }
  for (const key of Object.keys(raw)) {
    if (!EXPECT_ALLOWED_KEYS.has(key)) {
      throw new CuaDriverError(`step ${String(stepIndex)}: unknown expect field "${key}"`, 'CUA_DRIVER_INVALID_ARGUMENT')
    }
  }
  const clean: Expectation = {}
  for (const field of EXPECT_STRING_FIELDS) {
    const value = raw[field]
    if (value !== undefined) {
      if (typeof value !== 'string') {
        throw new CuaDriverError(`step ${String(stepIndex)}: expect.${field} must be a string`, 'CUA_DRIVER_INVALID_ARGUMENT')
      }
      clean[field] = value
    }
  }
  for (const field of EXPECT_BOOLEAN_FIELDS) {
    const value = raw[field]
    if (value !== undefined) {
      if (typeof value !== 'boolean') {
        throw new CuaDriverError(`step ${String(stepIndex)}: expect.${field} must be a boolean`, 'CUA_DRIVER_INVALID_ARGUMENT')
      }
      clean[field] = value
    }
  }
  for (const field of EXPECT_NUMBER_FIELDS) {
    const value = raw[field]
    if (value !== undefined) {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new CuaDriverError(
          `step ${String(stepIndex)}: expect.${field} must be a finite number`,
          'CUA_DRIVER_INVALID_ARGUMENT',
        )
      }
      clean[field] = value
    }
  }
  return clean
}

/**
 * Validate and clone an array of playbook sequence steps.
 * @param raw - candidate steps array.
 * @returns validated steps array.
 * @throws when step count, action names, field types, or placeholders are invalid.
 */
export function validatePlaybookSteps(raw: unknown): SequenceStep[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new CuaDriverError('steps must be a non-empty array', 'CUA_DRIVER_INVALID_ARGUMENT')
  }
  if (raw.length > PLAYBOOK_MAX_STEPS) {
    throw new CuaDriverError(`at most ${String(PLAYBOOK_MAX_STEPS)} steps per playbook`, 'CUA_DRIVER_INVALID_ARGUMENT')
  }
  const steps: SequenceStep[] = []
  for (const [index, entry] of raw.entries()) {
    const number = index + 1
    if (!isRecord(entry)) {
      throw new CuaDriverError(`step ${String(number)} must be an object`, 'CUA_DRIVER_INVALID_ARGUMENT')
    }
    for (const key of Object.keys(entry)) {
      if (!STEP_ALLOWED_KEYS.has(key)) {
        throw new CuaDriverError(`step ${String(number)}: unknown field "${key}"`, 'CUA_DRIVER_INVALID_ARGUMENT')
      }
    }
    const action = entry.action
    if (typeof action !== 'string' || !SEQUENCE_ACTIONS.has(action)) {
      throw new CuaDriverError(
        `step ${String(number)}: unknown action "${typeof action === 'string' ? action : String(action)}"`,
        'CUA_DRIVER_INVALID_ARGUMENT',
      )
    }
    const clean: SequenceStep = { action }
    for (const field of STEP_STRING_FIELDS) {
      const value = entry[field]
      if (value !== undefined) {
        if (typeof value !== 'string') {
          throw new CuaDriverError(`step ${String(number)}: ${field} must be a string`, 'CUA_DRIVER_INVALID_ARGUMENT')
        }
        clean[field] = value
      }
    }
    for (const field of STEP_NUMBER_FIELDS) {
      const value = entry[field]
      if (value !== undefined) {
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          throw new CuaDriverError(`step ${String(number)}: ${field} must be a finite number`, 'CUA_DRIVER_INVALID_ARGUMENT')
        }
        clean[field] = value
      }
    }
    for (const field of STEP_BOOLEAN_FIELDS) {
      const value = entry[field]
      if (value !== undefined) {
        if (typeof value !== 'boolean') {
          throw new CuaDriverError(`step ${String(number)}: ${field} must be a boolean`, 'CUA_DRIVER_INVALID_ARGUMENT')
        }
        clean[field] = value
      }
    }
    if (entry.fields !== undefined) {
      const fields: unknown = entry.fields
      if (!Array.isArray(fields) || !fields.every((item): item is { field: string; value: string } =>
        isRecord(item) && typeof item['field'] === 'string' && typeof item['value'] === 'string')) {
        throw new CuaDriverError(`step ${String(number)}: fields must be a list of field and value texts`, 'CUA_DRIVER_INVALID_ARGUMENT')
      }
      clean.fields = fields.map(({ field, value }) => ({ field, value }))
    }
    if (entry.expect !== undefined) clean.expect = validateExpect(entry.expect, number)
    steps.push(clean)
  }
  // Ensure every placeholder token across all string fields is syntactically valid.
  extractPlaceholders(steps)
  return steps
}

/**
 * Validate declared parameter names against step placeholders.
 * @param declared - explicit parameter list, or undefined to infer from steps.
 * @param steps - validated sequence steps.
 * @returns ordered, validated parameter names.
 * @throws when a parameter name is invalid, duplicated, or a step placeholder is undeclared.
 */
function resolvePlaybookParams(declared: readonly string[] | undefined, steps: readonly SequenceStep[]): string[] {
  const used = extractPlaceholders(steps)
  if (declared === undefined) return used
  const seen = new Set<string>()
  for (const param of declared) {
    if (!PLAYBOOK_PARAM_PATTERN.test(param)) {
      throw new CuaDriverError(
        `invalid parameter name "${param}": use 1 to 64 letters, digits, "-" or "_"`,
        'CUA_DRIVER_INVALID_ARGUMENT',
      )
    }
    if (seen.has(param)) throw new CuaDriverError(`duplicate parameter name "${param}"`, 'CUA_DRIVER_INVALID_ARGUMENT')
    seen.add(param)
  }
  for (const placeholder of used) {
    if (!seen.has(placeholder)) {
      throw new CuaDriverError(
        `step placeholder "{{${placeholder}}}" is not listed in params`,
        'CUA_DRIVER_INVALID_ARGUMENT',
      )
    }
  }
  return [...seen]
}

/**
 * Replace `{{name}}` placeholders in one string using a validated value map.
 * @param text - template string.
 * @param resolved - map from parameter name to replacement string.
 * @returns string with placeholders substituted literally (without `$` replacement semantics).
 */
function replacePlaceholders(text: string, resolved: ReadonlyMap<string, string>): string {
  return text.replace(RAW_PLACEHOLDER, (full, key: string) => {
    if (!PLAYBOOK_PARAM_PATTERN.test(key)) {
      throw new CuaDriverError(
        `invalid placeholder "${full}": parameter names must be 1 to 64 letters, digits, "-" or "_"`,
        'CUA_DRIVER_INVALID_ARGUMENT',
      )
    }
    const value = resolved.get(key)
    if (value === undefined) throw new CuaDriverError(`missing required parameter: ${key}`, 'CUA_DRIVER_INVALID_ARGUMENT')
    return value
  })
}

/**
 * Substitute parameter values into a playbook's steps, refusing missing or unknown parameters.
 * @param steps - playbook steps containing `{{name}}` placeholders.
 * @param declaredParams - parameter names declared by the playbook.
 * @param rawValues - parameter values supplied by the caller.
 * @returns cloned sequence steps with all placeholders replaced.
 * @throws when any declared parameter is missing, any supplied parameter is unknown, or any value is not a string.
 */
export function substitutePlaybookSteps(
  steps: readonly SequenceStep[],
  declaredParams: readonly string[],
  rawValues: Readonly<Record<string, unknown>> | undefined,
): SequenceStep[] {
  const values = rawValues ?? {}
  const declaredSet = new Set(declaredParams)
  const unknownKeys: string[] = []
  const resolved = new Map<string, string>()
  for (const [key, val] of Object.entries(values)) {
    if (!declaredSet.has(key)) {
      unknownKeys.push(key)
      continue
    }
    if (typeof val !== 'string') throw new CuaDriverError(`parameter "${key}" must be a string`, 'CUA_DRIVER_INVALID_ARGUMENT')
    resolved.set(key, val)
  }
  if (unknownKeys.length > 0) {
    const hint = declaredParams.length > 0
      ? ` (expected: ${declaredParams.join(', ')})`
      : ' (this playbook takes no parameters)'
    throw new CuaDriverError(
      `unknown parameter${unknownKeys.length === 1 ? '' : 's'}: ${unknownKeys.join(', ')}${hint}`,
      'CUA_DRIVER_INVALID_ARGUMENT',
    )
  }
  const missingKeys = declaredParams.filter(param => !resolved.has(param))
  if (missingKeys.length > 0) {
    throw new CuaDriverError(
      `missing required parameter${missingKeys.length === 1 ? '' : 's'}: ${missingKeys.join(', ')}`,
      'CUA_DRIVER_INVALID_ARGUMENT',
    )
  }
  return steps.map((step) => {
    const next: SequenceStep = { ...step }
    for (const field of STEP_STRING_FIELDS) {
      const value = step[field]
      if (typeof value === 'string') next[field] = replacePlaceholders(value, resolved)
    }
    if (step.fields !== undefined) {
      next.fields = step.fields.map(({ field, value }) => ({
        field: replacePlaceholders(field, resolved), value: replacePlaceholders(value, resolved),
      }))
    }
    if (step.expect !== undefined) {
      const nextExpect: Expectation = { ...step.expect }
      for (const field of EXPECT_STRING_FIELDS) {
        const value = step.expect[field]
        if (typeof value === 'string') nextExpect[field] = replacePlaceholders(value, resolved)
      }
      next.expect = nextExpect
    }
    return next
  })
}

/**
 * Parse and validate one serialized playbook JSON string.
 * @param raw - UTF-8 JSON text read from disk.
 * @param expectedName - optional filename stem that the stored `name` must match.
 * @returns the parsed playbook, or `undefined` when the content is malformed or exceeds limits.
 */
export function parseStoredPlaybook(raw: string, expectedName?: string): DesktopPlaybook | undefined {
  if (Buffer.byteLength(raw, 'utf8') > PLAYBOOK_MAX_BYTES) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    // Malformed JSON is treated as an absent playbook by callers.
    void error
    return undefined
  }
  if (!isRecord(parsed)) return undefined
  if (typeof parsed.name !== 'string' || !PLAYBOOK_NAME_PATTERN.test(parsed.name)) return undefined
  if (expectedName !== undefined && parsed.name !== expectedName) return undefined
  if (typeof parsed.description !== 'string' || parsed.description.length > PLAYBOOK_MAX_DESCRIPTION_CHARS) return undefined
  if (typeof parsed.savedAt !== 'string' || parsed.savedAt.length === 0) return undefined
  if (!Array.isArray(parsed.params) || !parsed.params.every((item): item is string => typeof item === 'string')) return undefined
  try {
    const steps = validatePlaybookSteps(parsed.steps)
    const params = resolvePlaybookParams(parsed.params, steps)
    return {
      name: parsed.name,
      description: parsed.description,
      params,
      steps,
      savedAt: parsed.savedAt,
    }
  } catch (error) {
    // Schema or placeholder mismatch is treated as a malformed, absent playbook.
    void error
    return undefined
  }
}

/** Build the safe JSON file path for one validated playbook name. */
function playbookPath(dir: string, name: string): string {
  return join(dir, `${validatePlaybookName(name)}.json`)
}

/**
 * Validate and persist a desktop playbook as a JSON file under `dir`.
 * @param dir - directory where playbook JSON files are stored.
 * @param input - playbook definition to save.
 * @returns the saved playbook record.
 * @throws when the name, description, parameters, steps, or serialized size exceed limits.
 */
export async function savePlaybook(dir: string, input: SavePlaybookInput): Promise<DesktopPlaybook> {
  const name = validatePlaybookName(input.name)
  const description = (input.description ?? '').trim()
  if (description.length > PLAYBOOK_MAX_DESCRIPTION_CHARS) {
    throw new CuaDriverError(
      `description is ${String(description.length)} characters (limit is ${String(PLAYBOOK_MAX_DESCRIPTION_CHARS)})`,
      'CUA_DRIVER_INVALID_ARGUMENT',
    )
  }
  const steps = validatePlaybookSteps(input.steps)
  const params = resolvePlaybookParams(input.params, steps)
  const playbook: DesktopPlaybook = {
    name,
    description,
    params,
    steps,
    savedAt: new Date().toISOString(),
  }
  const serialized = `${JSON.stringify(playbook, null, 2)}\n`
  const bytes = Buffer.byteLength(serialized, 'utf8')
  if (bytes > PLAYBOOK_MAX_BYTES) {
    throw new CuaDriverError(
      `playbook "${name}" is ${String(bytes)} bytes (limit is ${String(PLAYBOOK_MAX_BYTES)} bytes)`,
      'CUA_DRIVER_INVALID_ARGUMENT',
    )
  }
  await mkdir(dir, { recursive: true })
  const target = playbookPath(dir, name)
  const temp = join(dir, `.${name}.${String(process.pid)}.${randomBytes(6).toString('hex')}.tmp`)
  try {
    await writeFile(temp, serialized, 'utf8')
    await rename(temp, target)
  } catch (error) {
    try {
      await unlink(temp)
    } catch (cleanupError) {
      // Best-effort cleanup of the temporary file after a write or rename failure.
      void cleanupError
    }
    throw error
  }
  return playbook
}

/**
 * Load one saved desktop playbook by name, treating missing or malformed files as absent.
 * @param dir - directory where playbook JSON files are stored.
 * @param rawName - playbook name to load.
 * @returns the validated playbook.
 * @throws when the name is invalid, the playbook does not exist, or the stored file is malformed.
 */
export async function loadPlaybook(dir: string, rawName: string): Promise<DesktopPlaybook> {
  const name = validatePlaybookName(rawName)
  const target = playbookPath(dir, name)
  let infoSize: number
  try {
    const info = await stat(target)
    if (!info.isFile()) {
      throw new CuaDriverError(
        `playbook "${name}" is unavailable: stored entry is malformed and treated as absent`,
        'CUA_DRIVER_UNAVAILABLE',
      )
    }
    infoSize = info.size
  } catch (error) {
    if (isMissingError(error)) {
      throw new CuaDriverError(`playbook "${name}" not found among the saved desktop playbooks; if it is a lesson from memory, carry out its steps with desktop_sequence`, 'CUA_DRIVER_NOT_FOUND', { cause: error })
    }
    throw error
  }
  if (infoSize > PLAYBOOK_MAX_BYTES) {
    throw new CuaDriverError(
      `playbook "${name}" is unavailable: stored file exceeds ${String(PLAYBOOK_MAX_BYTES)} bytes and is treated as absent`,
      'CUA_DRIVER_UNAVAILABLE',
    )
  }
  const raw = await readFile(target, 'utf8')
  const playbook = parseStoredPlaybook(raw, name)
  if (playbook === undefined) {
    throw new CuaDriverError(
      `playbook "${name}" is unavailable: stored file is malformed and treated as absent`,
      'CUA_DRIVER_UNAVAILABLE',
    )
  }
  return playbook
}

/**
 * List valid saved playbooks in `dir`, treating malformed files as absent.
 * @param dir - directory where playbook JSON files are stored.
 * @returns sorted valid playbook summaries and names of any skipped malformed files.
 */
export async function listPlaybooks(dir: string): Promise<PlaybookListResult> {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (error) {
    if (isMissingError(error)) return { playbooks: [], malformed: [] }
    throw error
  }
  const playbooks: PlaybookSummary[] = []
  const malformed: string[] = []
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue
    const stem = entry.name.slice(0, -'.json'.length)
    if (!PLAYBOOK_NAME_PATTERN.test(stem)) continue
    const full = join(dir, entry.name)
    try {
      const info = await stat(full)
      if (info.size > PLAYBOOK_MAX_BYTES) {
        malformed.push(stem)
        continue
      }
      const raw = await readFile(full, 'utf8')
      const parsed = parseStoredPlaybook(raw, stem)
      if (parsed === undefined) {
        malformed.push(stem)
        continue
      }
      playbooks.push({
        name: parsed.name,
        description: parsed.description,
        params: parsed.params,
        stepCount: parsed.steps.length,
        savedAt: parsed.savedAt,
      })
    } catch (error) {
      if (!isMissingError(error)) malformed.push(stem)
    }
  }
  playbooks.sort((a, b) => a.name.localeCompare(b.name))
  malformed.sort((a, b) => a.localeCompare(b))
  return { playbooks, malformed }
}

/**
 * Delete one saved desktop playbook by name.
 * @param dir - directory where playbook JSON files are stored.
 * @param rawName - playbook name to delete.
 * @throws when the name is invalid or no playbook with that name exists.
 */
export async function deletePlaybook(dir: string, rawName: string): Promise<void> {
  const name = validatePlaybookName(rawName)
  const target = playbookPath(dir, name)
  try {
    await unlink(target)
  } catch (error) {
    if (isMissingError(error)) {
      throw new CuaDriverError(`playbook "${name}" not found among the saved desktop playbooks; if it is a lesson from memory, carry out its steps with desktop_sequence`, 'CUA_DRIVER_NOT_FOUND', { cause: error })
    }
    throw error
  }
}
