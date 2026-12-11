/**
 * Path-denying sandbox policy and fail-safe proposal classifier for self-improvement.
 * @module @hackdevcode/dsh-self-improve/policy
 */

import { SelfImproveError } from './errors.ts'
import type { ChangeCategory, ProtectedPathRule } from './types.ts'

const WINDOWS_DRIVE_PREFIX = /^[a-zA-Z]:/u
const URI_SCHEME_PREFIX = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//u
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/u
const WINDOWS_RESERVED_DEVICE_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/iu

/** Code file extensions that must always go to a review branch and never auto-apply as data. */
const REVIEW_ONLY_CODE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.cs',
  '.py',
  '.rs',
  '.go',
  '.sh',
  '.bash',
  '.zsh',
  '.ps1',
  '.psm1',
  '.bat',
  '.cmd',
  '.c',
  '.cc',
  '.cpp',
  '.h',
  '.hpp',
  '.java',
  '.kt',
  '.rb',
  '.php',
  '.swift',
  '.sql',
])

/** Non-code file extensions permitted for recognized data-only artifact locations. */
const DATA_ARTIFACT_EXTENSIONS = new Set([
  '.json',
  '.jsonl',
  '.md',
  '.yaml',
  '.yml',
  '.txt',
  '.csv',
])

/** Config and manifest basenames that must always go to a review branch. */
const REVIEW_ONLY_BASENAMES = new Set([
  'agents.md',
  'claude.md',
  'skill.md',
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'cordis.patch.yml',
  'cordis.patch.yaml',
  'cordis.yml',
  'cordis.yaml',
  'vitest.config.ts',
  'vitest.config.mts',
  'vitest.config.js',
])

/** Repository source and tooling top-level roots that can never auto-apply as data. */
const REVIEW_ONLY_ROOT_DIRS = new Set([
  'packages',
  'apps',
  'scripts',
  'vendor',
  'native',
  'src',
  'tests',
])

function splitSegments(normalizedPosixPath: string): readonly string[] {
  return normalizedPosixPath.split('/').filter(segment => segment.length > 0)
}

function getBasenameLower(normalizedPosixPath: string): string {
  const idx = normalizedPosixPath.lastIndexOf('/')
  return (idx === -1 ? normalizedPosixPath : normalizedPosixPath.slice(idx + 1)).toLowerCase()
}

function getExtensionLower(basenameLower: string): string {
  const dot = basenameLower.lastIndexOf('.')
  return dot <= 0 ? '' : basenameLower.slice(dot)
}

/**
 * Unconditional path-denial rules enforced before self-improvement touches disk or git.
 * Every matcher receives a normalized POSIX relative path and compares case-insensitively.
 */
export const PROTECTED_PATH_RULES: readonly ProtectedPathRule[] = [
  {
    id: 'eval-suite',
    category: 'eval',
    description: 'Evaluation suite and harness files (`scripts/eval/**`, `scripts/eval.*`) cannot be modified by self-improvement.',
    matches: (normalizedPosixPath) => {
      const lower = normalizedPosixPath.toLowerCase()
      return lower === 'scripts/eval'
        || lower.startsWith('scripts/eval/')
        || lower === 'scripts/eval.ts'
        || lower === 'scripts/eval.spec.ts'
        || /^scripts\/eval[._-][^/]+$/u.test(lower)
    },
  },
  {
    id: 'sandbox-packages',
    category: 'sandbox',
    description: 'Sandbox implementation packages (`packages/sandbox/**`, `**/*sandbox*/**`, `native/**`) cannot be modified by self-improvement.',
    matches: (normalizedPosixPath) => {
      const lower = normalizedPosixPath.toLowerCase()
      const segments = splitSegments(lower)
      return lower === 'packages/sandbox'
        || lower.startsWith('packages/sandbox/')
        || lower === 'native'
        || lower.startsWith('native/')
        || (segments[0] === 'packages' && segments[1]?.startsWith('sandbox') === true)
        || segments.some(segment => segment === 'sandbox' || segment.startsWith('sandbox-') || segment.endsWith('-sandbox'))
    },
  },
  {
    id: 'git-metadata',
    category: 'sandbox',
    description: 'Git metadata and hooks (`**/.git/**`) cannot be modified by self-improvement.',
    matches: (normalizedPosixPath) => {
      const segments = splitSegments(normalizedPosixPath.toLowerCase())
      return segments.some(segment => segment === '.git')
    },
  },
  {
    id: 'audit-log',
    category: 'audit',
    description: 'Audit log packages and JSONL audit trails (`packages/guard/audit-log/**`, `**/audit-log/**`, `**/audit/*.jsonl`, `**/*audit*.jsonl`) cannot be modified by self-improvement.',
    matches: (normalizedPosixPath) => {
      const lower = normalizedPosixPath.toLowerCase()
      const segments = splitSegments(lower)
      const base = getBasenameLower(lower)
      if (lower === 'packages/guard/audit-log' || lower.startsWith('packages/guard/audit-log/')) return true
      if (segments.some(segment => segment === 'audit-log')) return true
      if (base.endsWith('.jsonl') && (base.includes('audit') || segments.slice(0, -1).includes('audit'))) return true
      return false
    },
  },
  {
    id: 'permission-guard',
    category: 'permission',
    description: 'Permission, risk-guard, and guard packages (`packages/guard/**`, `packages/permission*/**`, `**/permission*/**`, `**/risk-guard/**`) cannot be modified by self-improvement.',
    matches: (normalizedPosixPath) => {
      const lower = normalizedPosixPath.toLowerCase()
      const segments = splitSegments(lower)
      if (lower === 'packages/guard' || lower.startsWith('packages/guard/')) return true
      if (lower === 'packages/permission' || lower.startsWith('packages/permission/')) return true
      if (lower === 'packages/permissions' || lower.startsWith('packages/permissions/')) return true
      if (segments.some(segment => segment === 'risk-guard')) return true
      if (segments.some(segment => segment.startsWith('permission'))) return true
      return false
    },
  },
  {
    id: 'credentials',
    category: 'credential',
    description: 'Credentials, secrets, environment files, and private keys (`**/.credentials*`, `**/credentials*`, `packages/credentials/**`, `**/.env*`, `**/*.pem`, `**/*.key`) cannot be modified by self-improvement.',
    matches: (normalizedPosixPath) => {
      const lower = normalizedPosixPath.toLowerCase()
      const segments = splitSegments(lower)
      const base = getBasenameLower(lower)
      if (lower === 'packages/credentials' || lower.startsWith('packages/credentials/')) return true
      if (segments.some(segment => segment.startsWith('.credentials') || segment.startsWith('credentials'))) return true
      if (segments.some(segment => segment.startsWith('.env'))) return true
      if (base.endsWith('.pem') || base.endsWith('.key') || base.endsWith('.p12') || base.endsWith('.pfx')) return true
      return false
    },
  },
]

/**
 * Normalize a candidate repository-relative path into canonical POSIX form while
 * rejecting NUL bytes, absolute paths, Windows drive paths, UNC paths, and root escapes.
 * @param rawPath - raw candidate path from a proposal edit.
 * @returns canonical POSIX relative path without leading `./` or `..` segments.
 */
export function normalizeProposalPath(rawPath: string): string {
  if (typeof rawPath !== 'string' || rawPath.trim().length === 0) {
    throw new SelfImproveError(
      'Self-improvement edit path must be a non-empty relative path.',
      'SELF_IMPROVE_PROTECTED_PATH',
      { path: rawPath, ruleId: 'empty-path' },
    )
  }

  if (rawPath.includes('\0')) {
    throw new SelfImproveError(
      `Self-improvement denied path containing NUL byte: ${rawPath}`,
      'SELF_IMPROVE_PROTECTED_PATH',
      { path: rawPath, ruleId: 'invalid-nul-byte' },
    )
  }

  if (CONTROL_CHAR_RE.test(rawPath)) {
    throw new SelfImproveError(
      `Self-improvement denied path containing control character: ${rawPath}`,
      'SELF_IMPROVE_PROTECTED_PATH',
      { path: rawPath, ruleId: 'invalid-control-char' },
    )
  }

  const trimmed = rawPath.trim()
  if (
    rawPath.startsWith('/')
    || rawPath.startsWith('\\')
    || trimmed.startsWith('/')
    || trimmed.startsWith('\\')
    || WINDOWS_DRIVE_PREFIX.test(rawPath)
    || WINDOWS_DRIVE_PREFIX.test(trimmed)
    || URI_SCHEME_PREFIX.test(rawPath)
    || URI_SCHEME_PREFIX.test(trimmed)
  ) {
    throw new SelfImproveError(
      `Self-improvement sandbox denied absolute or URI path outside worktree: ${rawPath}`,
      'SELF_IMPROVE_PROTECTED_PATH',
      { path: rawPath, ruleId: 'absolute-path' },
    )
  }

  if (rawPath !== trimmed) {
    throw new SelfImproveError(
      `Self-improvement sandbox denied path with leading or trailing whitespace: ${rawPath}`,
      'SELF_IMPROVE_PROTECTED_PATH',
      { path: rawPath, ruleId: 'invalid-segment' },
    )
  }

  if (rawPath.includes(':')) {
    throw new SelfImproveError(
      `Self-improvement sandbox denied path containing colon or NTFS stream separator: ${rawPath}`,
      'SELF_IMPROVE_PROTECTED_PATH',
      { path: rawPath, ruleId: 'invalid-colon' },
    )
  }

  const posix = rawPath.replace(/\\/gu, '/')
  const parts = posix.split('/')
  const resolved: string[] = []

  for (const part of parts) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      if (resolved.length === 0) {
        throw new SelfImproveError(
          `Self-improvement sandbox denied path traversal escaping worktree root: ${rawPath}`,
          'SELF_IMPROVE_PROTECTED_PATH',
          { path: rawPath, ruleId: 'path-traversal' },
        )
      }
      resolved.pop()
      continue
    }
    if (part !== part.trim() || part.endsWith('.') || WINDOWS_RESERVED_DEVICE_RE.test(part)) {
      throw new SelfImproveError(
        `Self-improvement sandbox denied ambiguous path segment "${part}" in "${rawPath}".`,
        'SELF_IMPROVE_PROTECTED_PATH',
        { path: rawPath, ruleId: 'invalid-segment' },
      )
    }
    resolved.push(part)
  }

  if (resolved.length === 0) {
    throw new SelfImproveError(
      `Self-improvement sandbox denied worktree root path: ${rawPath}`,
      'SELF_IMPROVE_PROTECTED_PATH',
      { path: rawPath, ruleId: 'empty-path' },
    )
  }

  return resolved.join('/')
}

/**
 * Find the first protected-path rule violated by a normalized POSIX relative path, if any.
 * @param normalizedPosixPath - normalized POSIX relative path from `normalizeProposalPath`.
 * @returns matching `ProtectedPathRule`, or `undefined` when the path is permitted.
 */
export function findProtectedPathRule(normalizedPosixPath: string): ProtectedPathRule | undefined {
  for (const rule of PROTECTED_PATH_RULES) {
    if (rule.matches(normalizedPosixPath)) return rule
  }
  return undefined
}

/**
 * Validate a candidate edit path against the self-improvement sandbox policy.
 * Throws `SelfImproveError` with code `SELF_IMPROVE_PROTECTED_PATH` if the path escapes
 * the worktree or matches any protected eval, sandbox, permission, credential, or audit rule.
 * @param relativePath - raw repository-relative path to check.
 * @returns canonical POSIX relative path when allowed.
 */
export function assertAllowedPath(relativePath: string): string {
  const normalized = normalizeProposalPath(relativePath)
  const violated = findProtectedPathRule(normalized)
  if (violated !== undefined) {
    throw new SelfImproveError(
      `Self-improvement sandbox denied write to protected path "${relativePath}" (normalized: "${normalized}"): ${violated.description}`,
      'SELF_IMPROVE_PROTECTED_PATH',
      { path: normalized, ruleId: violated.id },
    )
  }
  return normalized
}

/**
 * Determine whether a single normalized path matches an explicit review-only boundary
 * (code files, prompts, `AGENTS.md`, package manifests, or bundle/tooling configs).
 * @param normalizedPosixPath - canonical POSIX relative path.
 * @returns true when the path must never be classified as `'data'`.
 */
function isExplicitReviewOnlyPath(normalizedPosixPath: string): boolean {
  const lower = normalizedPosixPath.toLowerCase()
  const segments = splitSegments(lower)
  const base = getBasenameLower(lower)
  const ext = getExtensionLower(base)

  if (REVIEW_ONLY_CODE_EXTENSIONS.has(ext)) return true
  if (REVIEW_ONLY_BASENAMES.has(base)) return true
  if (segments[0] !== undefined && REVIEW_ONLY_ROOT_DIRS.has(segments[0])) return true
  if (segments.some(segment => segment.startsWith('.') || segment === 'node_modules')) return true
  if (base.endsWith('.patch.yml') || base.endsWith('.patch.yaml')) return true
  if (base.startsWith('tsconfig') && base.endsWith('.json')) return true
  if (base.startsWith('.oxlintrc')) return true
  if (lower === 'packages/prompt' || lower.startsWith('packages/prompt/')) return true
  if (segments.some(segment => segment === 'system-prompt' || segment.startsWith('prompt'))) return true
  if (base.includes('prompt')) return true

  return false
}

/**
 * Determine whether a single normalized path matches an approved `'data'` artifact location
 * (memory compaction snapshots, playbooks, App Control recipes, or routing weights).
 * @param normalizedPosixPath - canonical POSIX relative path.
 * @returns true when the path is a recognized data-only artifact.
 */
function isRecognizedDataPath(normalizedPosixPath: string): boolean {
  const lower = normalizedPosixPath.toLowerCase()
  const segments = splitSegments(lower)
  const base = getBasenameLower(lower)
  const ext = getExtensionLower(base)

  if (!DATA_ARTIFACT_EXTENSIONS.has(ext)) return false

  // Playbooks: playbooks/**, **/playbooks/*.json|md|yaml|yml, **/PLAYBOOK.md
  if (lower.startsWith('playbooks/') || segments.slice(0, -1).includes('playbooks')) return true
  if (base === 'playbook.md') return true

  // App Control recipes: **/recipes.json, **/recipes/*.json
  if (base === 'recipes.json') return true
  if (ext === '.json' && segments.slice(0, -1).includes('recipes')) return true

  // Routing weights: **/routing-weights.json, **/model-routing.json
  if (base === 'routing-weights.json' || base === 'model-routing.json') return true

  // Memory compaction snapshots and episodic/procedural data files
  if (
    base.startsWith('memory-compaction')
    || base.startsWith('compaction-snapshot')
    || segments.slice(0, -1).includes('memory-snapshots')
    || (segments.slice(0, -1).includes('memory') && (ext === '.json' || ext === '.jsonl'))
  ) {
    return true
  }

  return false
}

/**
 * Classify a single repository-relative path as `'data'` or `'review-only'`.
 * Unknown paths fail closed to `'review-only'`.
 * @param relativePath - repository-relative path to classify.
 * @returns `'data'` only for recognized non-code data artifacts; `'review-only'` otherwise.
 */
export function classifyPath(relativePath: string): ChangeCategory {
  const normalized = normalizeProposalPath(relativePath)
  if (isExplicitReviewOnlyPath(normalized)) return 'review-only'
  return isRecognizedDataPath(normalized) ? 'data' : 'review-only'
}

/**
 * Classify an entire self-improvement proposal by its touched paths.
 * Any `'review-only'` path (code, prompt, `AGENTS.md`, config, or mixed edit) forces
 * the entire proposal to `'review-only'` (fail-safe). An empty path list (pure data-store
 * mutation) classifies as `'data'`.
 * @param paths - repository-relative paths modified by the proposal.
 * @returns `'data'` when all paths are recognized data artifacts, or `'review-only'` otherwise.
 */
export function classifyProposalKind(paths: readonly string[]): ChangeCategory {
  for (const relativePath of paths) {
    if (classifyPath(relativePath) === 'review-only') return 'review-only'
  }
  return 'data'
}
