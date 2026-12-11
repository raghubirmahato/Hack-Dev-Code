/**
 * Domain normalization and lossless serialization between {@link WebsitePlaybook}
 * records and `@hackdevcode/dsh-memory-store` procedural playbooks.
 * @module @hackdevcode/dsh-website-playbooks/codec
 */

import type { ProceduralPlaybook } from '@hackdevcode/dsh-memory-store'
import { WebsitePlaybooksError } from './errors.ts'
import type { WebsitePlaybook, WebsitePlaybookStep } from './types.ts'

/** Prefix applied to website playbooks stored inside `ctx.memoryStore`. */
export const WEBSITE_PLAYBOOK_PREFIX = 'website:'

const TRIGGER_VERSION_RE = /^v(\d+)\s*\|\s*(.+)$/su
const HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/u
const MAX_HOSTNAME_LENGTH = 253
const MAX_LABEL_LENGTH = 63

function escapeSegment(text: string, extraChars: string): string {
  let out = ''
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] ?? ''
    if (ch === '\\') out += '\\\\'
    else if (ch === '\n') out += '\\n'
    else if (ch === '\r') out += '\\r'
    else if (extraChars.includes(ch)) out += `\\${ch}`
    else out += ch
  }
  return out
}

function unescapeSegment(text: string): string {
  let out = ''
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] ?? ''
    if (ch === '\\' && i + 1 < text.length) {
      const next = text[i + 1] ?? ''
      if (next === 'n') out += '\n'
      else if (next === 'r') out += '\r'
      else out += next
      i += 1
    } else {
      out += ch
    }
  }
  return out
}

function readBracketed(text: string, start: number, open: string, close: string): { value: string; nextIndex: number } | undefined {
  if (text[start] !== open) return undefined
  let escaped = false
  let raw = ''
  for (let i = start + 1; i < text.length; i += 1) {
    const ch = text[i] ?? ''
    if (escaped) {
      raw += `\\${ch}`
      escaped = false
      continue
    }
    if (ch === '\\') {
      escaped = true
      continue
    }
    if (ch === close) {
      return { value: unescapeSegment(raw), nextIndex: i + 1 }
    }
    raw += ch
  }
  return undefined
}

/**
 * Normalize a website hostname or URL into a canonical lowercase domain string.
 * Accepts `http://` / `https://` URLs or bare hostnames (optionally with numeric port or path),
 * and rejects empty strings, non-HTTP(S) schemes, whitespace, or invalid DNS labels.
 * @param raw - hostname (for example `"Shop.Example"`) or URL (`"https://shop.example/cart"`).
 * @returns canonical lowercase hostname without scheme, port, path, or trailing dot.
 */
export function normalizeWebsiteDomain(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length === 0 || /\s/u.test(trimmed)) {
    throw new WebsitePlaybooksError(`Invalid website domain "${raw}"`, 'WEBSITE_PLAYBOOK_INVALID_DOMAIN')
  }
  let host = trimmed
  if (trimmed.includes('://')) {
    let parsed: URL
    try {
      parsed = new URL(trimmed)
    } catch (error) {
      throw new WebsitePlaybooksError(
        `Invalid website URL "${raw}"`,
        'WEBSITE_PLAYBOOK_INVALID_DOMAIN',
        { cause: error },
      )
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new WebsitePlaybooksError(
        `Unsupported URL protocol "${parsed.protocol}" in website domain "${raw}"`,
        'WEBSITE_PLAYBOOK_INVALID_DOMAIN',
      )
    }
    host = parsed.hostname
  } else {
    if (trimmed.startsWith('/')) {
      throw new WebsitePlaybooksError(`Invalid website domain "${raw}"`, 'WEBSITE_PLAYBOOK_INVALID_DOMAIN')
    }
    const authority = trimmed.split(/[/?#]/u)[0] ?? ''
    const colonIdx = authority.indexOf(':')
    if (colonIdx !== -1) {
      const portStr = authority.slice(colonIdx + 1)
      if (!/^\d{1,5}$/u.test(portStr)) {
        throw new WebsitePlaybooksError(`Invalid website domain "${raw}"`, 'WEBSITE_PLAYBOOK_INVALID_DOMAIN')
      }
      const port = Number.parseInt(portStr, 10)
      if (port < 1 || port > 65_535) {
        throw new WebsitePlaybooksError(`Invalid port in website domain "${raw}"`, 'WEBSITE_PLAYBOOK_INVALID_DOMAIN')
      }
      host = authority.slice(0, colonIdx)
    } else {
      host = authority
    }
  }
  const normalized = host.toLowerCase().replace(/\.$/u, '')
  const labels = normalized.split('.')
  if (
    normalized.length === 0
    || normalized.length > MAX_HOSTNAME_LENGTH
    || !HOSTNAME_RE.test(normalized)
    || labels.some(label => label.length > MAX_LABEL_LENGTH)
  ) {
    throw new WebsitePlaybooksError(
      `Invalid website domain "${raw}"`,
      'WEBSITE_PLAYBOOK_INVALID_DOMAIN',
    )
  }
  return normalized
}

/**
 * Build the unique `memoryStore` procedural playbook name for a normalized website domain.
 * @param domain - raw or normalized website domain.
 * @returns playbook name of the form `"website:<domain>"`.
 */
export function websitePlaybookName(domain: string): string {
  return `${WEBSITE_PLAYBOOK_PREFIX}${normalizeWebsiteDomain(domain)}`
}

/**
 * Encode one {@link WebsitePlaybookStep} into a lossless, human-readable single line for `memoryStore`.
 * @param step - structured step definition.
 * @returns serialized single-line step representation that round-trips losslessly through {@link decodeWebsiteStep}.
 */
export function encodeWebsiteStep(step: WebsitePlaybookStep): string {
  const action = step.action.trim()
  const notes = step.notes.trim()
  if (action.length === 0 || notes.length === 0) {
    throw new WebsitePlaybooksError(
      'Website playbook step requires non-empty action and notes',
      'WEBSITE_PLAYBOOK_INVALID_ARGUMENT',
    )
  }
  const encodedAction = escapeSegment(action, '[]')
  const encodedNotes = escapeSegment(notes, '')
  const selector = step.selector?.trim()
  if (selector !== undefined && selector.length > 0) {
    const encodedSelector = escapeSegment(selector, '()')
    return `[${encodedAction}] (${encodedSelector}) — ${encodedNotes}`
  }
  return `[${encodedAction}] — ${encodedNotes}`
}

/**
 * Decode a persisted step line back into a structured {@link WebsitePlaybookStep}.
 * @param raw - serialized step text from `memoryStore`.
 * @returns structured website playbook step.
 */
export function decodeWebsiteStep(raw: string): WebsitePlaybookStep {
  const trimmed = raw.trim()
  const actionRead = readBracketed(trimmed, 0, '[', ']')
  if (actionRead !== undefined) {
    let cursor = actionRead.nextIndex
    while (cursor < trimmed.length && (trimmed[cursor] === ' ' || trimmed[cursor] === '\t')) cursor += 1

    let selector: string | undefined
    if (trimmed[cursor] === '(') {
      const selectorRead = readBracketed(trimmed, cursor, '(', ')')
      if (selectorRead !== undefined) {
        const cleanedSelector = selectorRead.value.trim()
        if (cleanedSelector.length > 0) selector = cleanedSelector
        cursor = selectorRead.nextIndex
        while (cursor < trimmed.length && (trimmed[cursor] === ' ' || trimmed[cursor] === '\t')) cursor += 1
      }
    }

    if (trimmed[cursor] === '—') {
      cursor += 1
      if (trimmed[cursor] === ' ') cursor += 1
      const notes = unescapeSegment(trimmed.slice(cursor)).trim()
      return {
        action: actionRead.value.trim() || 'step',
        ...selector === undefined ? {} : { selector },
        notes: notes || trimmed,
      }
    }
  }
  return {
    action: 'step',
    notes: trimmed,
  }
}

/**
 * Encode a website playbook title and version into the `memoryStore` playbook trigger field.
 * @param title - human-readable playbook title.
 * @param version - positive integer playbook version.
 * @returns formatted trigger line (`"v<version> | <title>"`).
 */
export function encodeWebsiteTrigger(title: string, version: number): string {
  const cleanTitle = title.trim()
  if (cleanTitle.length === 0) {
    throw new WebsitePlaybooksError('Website playbook title must be non-empty', 'WEBSITE_PLAYBOOK_INVALID_ARGUMENT')
  }
  if (!Number.isInteger(version) || version < 1) {
    throw new WebsitePlaybooksError('Website playbook version must be a positive integer', 'WEBSITE_PLAYBOOK_INVALID_ARGUMENT')
  }
  return `v${version} | ${escapeSegment(cleanTitle, '')}`
}

/**
 * Convert a `memoryStore` {@link ProceduralPlaybook} with `"website:"` prefix into a {@link WebsitePlaybook}.
 * @param playbook - backing procedural playbook record.
 * @returns decoded website playbook, or `undefined` if `playbook.name` is not a website playbook.
 */
export function decodeWebsitePlaybook(playbook: ProceduralPlaybook): WebsitePlaybook | undefined {
  if (!playbook.name.startsWith(WEBSITE_PLAYBOOK_PREFIX)) return undefined
  const domain = playbook.name.slice(WEBSITE_PLAYBOOK_PREFIX.length)
  const triggerMatch = TRIGGER_VERSION_RE.exec(playbook.trigger.trim())
  const version = triggerMatch !== null ? Number.parseInt(triggerMatch[1] ?? '1', 10) : 1
  const rawTitle = triggerMatch !== null ? (triggerMatch[2] ?? '') : playbook.trigger.trim()
  const title = unescapeSegment(rawTitle).trim() || domain
  return {
    domain,
    name: playbook.name,
    title,
    steps: playbook.steps.map(decodeWebsiteStep),
    version: Number.isInteger(version) && version >= 1 ? version : 1,
    successCount: playbook.successCount,
    failureCount: playbook.failureCount,
    updatedAt: playbook.updatedAt,
  }
}
