/**
 * SQLite schema, error signature normalization, fingerprinting, and proposal
 * builders for {@link FeedbackMinerService}.
 * @module @hackdevcode/dsh-feedback-miner/schema
 */

import type {
  ProposalKind,
  ProposedChange,
  ThumbsDownSignal,
  ToolErrorSignal,
  UndoForkSignal,
} from './types.ts'

/** SQLite DDL creating persisted signal and proposal card tables. */
export const FEEDBACK_MINER_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS feedback_signals (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  session_id TEXT NOT NULL,
  tool TEXT,
  domain TEXT,
  excerpt TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  timestamp INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_feedback_signals_fp_ts
  ON feedback_signals (fingerprint, timestamp ASC);

CREATE TABLE IF NOT EXISTS proposal_cards (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  domain TEXT,
  proposed_change_json TEXT NOT NULL,
  evidence_json TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  status TEXT NOT NULL,
  decided_at INTEGER,
  decision_note TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_proposal_cards_fp_status
  ON proposal_cards (fingerprint, status);

CREATE INDEX IF NOT EXISTS idx_proposal_cards_status_updated
  ON proposal_cards (status, updated_at DESC);
`

/**
 * Truncate and collapse whitespace in a text excerpt so persisted evidence stays bounded.
 * @param text - raw text string.
 * @param maxLen - maximum length in UTF-16 code units.
 * @returns single-line trimmed excerpt.
 */
export function truncateExcerpt(text: string, maxLen = 280): string {
  const compact = text.replace(/\s+/gu, ' ').trim()
  if (compact.length <= maxLen) return compact
  return `${compact.slice(0, Math.max(0, maxLen - 3)).trimEnd()}...`
}

/**
 * Normalize volatile substrings (ISO timestamps, UUIDs, hex addresses/digests,
 * Windows/UNC/POSIX paths, and numbers) so semantically identical failure messages
 * cluster under one signature.
 * @param text - raw message or comment text.
 * @param maxLen - maximum normalized signature length.
 * @returns lowercase normalized pattern string.
 */
export function normalizePatternText(text: string, maxLen = 120): string {
  return text
    .toLowerCase()
    .replace(/\b\d{4}-\d{2}-\d{2}[t ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:z|[+-]\d{2}:?\d{2})?\b/gu, '<timestamp>')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu, '<uuid>')
    .replace(/(?:[a-z]:[\\/]|\\\\[^\s"'`,;)\]]+[\\/])[^\s"'`,;)\]]+/gu, '<path>')
    .replace(/(?<!:)\/(?:[\w.<>@+~-]+\/)+[\w.<>@+~-]+/gu, '<path>')
    .replace(/\b0x[0-9a-f]+\b/gu, '<hex>')
    .replace(/\b[0-9a-f]{16,}\b/gu, '<hash>')
    .replace(/\d+(?:\.\d+)?/gu, '<num>')
    .replace(/[^\p{L}\p{M}\p{N}<>_ -]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, maxLen)
}

/**
 * Build a deterministic normalized error signature from an optional error code
 * and human-readable error message.
 * @param errorCode - optional machine-routable error code.
 * @param errorMessage - raw tool error message.
 * @returns stable normalized signature string used for clustering.
 */
export function normalizeErrorSignature(errorCode: string | undefined, errorMessage: string): string {
  const codePart = errorCode !== undefined && errorCode.trim().length > 0
    ? errorCode.trim().toUpperCase()
    : 'ERROR'
  const msgPart = normalizePatternText(errorMessage, 100) || 'unknown'
  return `${codePart}:${msgPart}`
}

/**
 * Compute the deduplication fingerprint for a tool error signal.
 * @param signal - tool error input.
 * @returns deterministic fingerprint keyed by `(tool, normalizedSignature)`.
 */
export function toolErrorFingerprint(signal: ToolErrorSignal): string {
  const tool = signal.tool.trim().toLowerCase()
  const sig = normalizeErrorSignature(signal.errorCode, signal.errorMessage)
  return `tool-error:${tool}:${sig}`
}

/**
 * Compute the deduplication fingerprint for a thumbs-down feedback signal.
 * @param signal - thumbs-down input.
 * @returns deterministic fingerprint grouping repeated complaints or same-message edits.
 */
export function thumbsDownFingerprint(signal: ThumbsDownSignal): string {
  const category = (signal.category ?? 'general').trim().toLowerCase() || 'general'
  const commentNorm = signal.comment !== undefined ? normalizePatternText(signal.comment, 90) : ''
  if (commentNorm.length > 0) {
    return `thumbs-down:${category}:${commentNorm}`
  }
  return `thumbs-down:${category}:msg:${signal.sessionId.trim()}:${signal.messageId.trim()}`
}

/**
 * Compute the deduplication fingerprint for an undo-fork signal.
 * @param signal - undo-fork input.
 * @returns deterministic fingerprint grouping repeated reverts of the same tool set or reason.
 */
export function undoForkFingerprint(signal: UndoForkSignal): string {
  const tools = (signal.revertedTools ?? [])
    .map(tool => tool.trim().toLowerCase())
    .filter(tool => tool.length > 0)
    .sort()
  const toolKey = tools.length > 0 ? tools.join(',') : 'conversation'
  const reasonNorm = signal.reason !== undefined ? normalizePatternText(signal.reason, 80) : ''
  if (reasonNorm.length > 0) {
    return `undo-fork:${toolKey}:${reasonNorm}`
  }
  return `undo-fork:${toolKey}:turn:${signal.sessionId.trim()}:${signal.turnId.trim()}`
}

/** Draft fields used to instantiate a new proposal card. */
export interface ProposalDraft {
  readonly kind: ProposalKind
  readonly title: string
  readonly summary: string
  readonly domain?: string
  readonly proposedChange: ProposedChange
}

/**
 * Construct a structured proposal draft from a thumbs-down feedback signal.
 * @param signal - validated thumbs-down signal.
 * @param evidenceCount - total evidence records represented by this card.
 * @returns draft proposal metadata and change payload.
 */
export function buildThumbsDownProposal(signal: ThumbsDownSignal, evidenceCount: number): ProposalDraft {
  const domain = signal.domain?.trim() || undefined
  const category = signal.category?.trim() || 'general'
  const kind: ProposalKind = domain !== undefined ? 'playbook-update' : 'prompt-tweak'
  const detail = signal.comment !== undefined && signal.comment.trim().length > 0
    ? truncateExcerpt(signal.comment, 120)
    : `negative feedback on message ${signal.messageId}`
  return {
    kind,
    title: `Address negative feedback (${category}): ${truncateExcerpt(detail, 72)}`,
    summary: `Collected ${evidenceCount} thumbs-down report(s) in category "${category}": ${detail}.`,
    ...domain === undefined ? {} : { domain },
    proposedChange: {
      kind,
      target: domain ?? 'system-prompt',
      action: kind === 'playbook-update'
        ? `Update the "${domain}" procedural playbook to avoid the issue reported by the user.`
        : `Tighten prompt instructions for "${category}" responses to address the reported failure.`,
      details: {
        category,
        messageId: signal.messageId,
        ...signal.comment === undefined ? {} : { comment: truncateExcerpt(signal.comment, 200) },
      },
    },
  }
}

/**
 * Construct a structured proposal draft from an undo-fork signal.
 * @param signal - validated undo-fork signal.
 * @param evidenceCount - total evidence records represented by this card.
 * @returns draft proposal metadata and change payload.
 */
export function buildUndoForkProposal(signal: UndoForkSignal, evidenceCount: number): ProposalDraft {
  const domain = signal.domain?.trim() || undefined
  const tools = (signal.revertedTools ?? []).map(t => t.trim()).filter(t => t.length > 0)
  const kind: ProposalKind = domain !== undefined ? 'playbook-update' : 'workflow-fix'
  const target = domain ?? (tools.length > 0 ? tools.join(', ') : 'turn-workflow')
  const reasonText = signal.reason !== undefined && signal.reason.trim().length > 0
    ? truncateExcerpt(signal.reason, 120)
    : `turn ${signal.turnId} was undone`
  return {
    kind,
    title: `Prevent undo/fork on ${truncateExcerpt(target, 48)}: ${truncateExcerpt(reasonText, 56)}`,
    summary: `Observed ${evidenceCount} undo/fork event(s) reverting ${target}: ${reasonText}.`,
    ...domain === undefined ? {} : { domain },
    proposedChange: {
      kind,
      target,
      action: tools.length > 0
        ? `Add a pre-check or confirmation step before invoking ${tools.join(', ')} so work does not need to be undone.`
        : `Clarify assumptions before executing changes on ${target} to reduce turn reversals.`,
      details: {
        turnId: signal.turnId,
        ...tools.length > 0 ? { revertedTools: tools } : {},
        ...signal.reason === undefined ? {} : { reason: truncateExcerpt(signal.reason, 200) },
      },
    },
  }
}

/**
 * Construct a structured proposal draft from a cluster of recurring tool errors.
 * @param signal - latest matching tool error signal.
 * @param signature - normalized failure signature shared by the cluster.
 * @param evidenceCount - total clustered error signals.
 * @returns draft proposal metadata and change payload.
 */
export function buildToolErrorProposal(
  signal: ToolErrorSignal,
  signature: string,
  evidenceCount: number,
): ProposalDraft {
  const tool = signal.tool.trim()
  const domain = signal.domain?.trim() || undefined
  const kind: ProposalKind = 'tool-guard'
  const code = signal.errorCode?.trim() || 'ERROR'
  return {
    kind,
    title: `Guard recurring ${tool} failure (${code})`,
    summary: `Clustered ${evidenceCount} recurring "${tool}" error(s) matching ${signature}.`,
    ...domain === undefined ? {} : { domain },
    proposedChange: {
      kind,
      target: tool,
      action: `Validate inputs or add a pre-execution fallback for "${tool}" to prevent ${code} failures.`,
      details: {
        tool,
        errorCode: code,
        signature,
        occurrences: evidenceCount,
        sampleError: truncateExcerpt(signal.errorMessage, 200),
      },
    },
  }
}
