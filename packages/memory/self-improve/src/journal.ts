/**
 * Durable file-commit journal with checksummed backups and crash recovery for
 * self-improvement data proposals.
 * @module @hackdevcode/dsh-self-improve/journal
 */

import { createHash, randomBytes } from 'node:crypto'
import { lstat, mkdir, open, readdir, readFile, realpath, rename, rm, rmdir, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { SelfImproveError } from './errors.ts'
import type { SelfImproveErrorCode } from './errors.ts'
import { assertAllowedPath } from './policy.ts'

/** Normalized single-file edit executed by a durable live file transaction. */
export interface FileEditOperation {
  /** Canonical POSIX path relative to the target root. */
  readonly normalizedPath: string
  /** UTF-8 candidate content; ignored when `delete` is true. */
  readonly content?: string
  /** When true, removes the target file instead of writing content. */
  readonly delete: boolean
}

/** Input for preparing a durable file-commit journal and backup set. */
export interface BeginFileTransactionOptions {
  /** Root directory whose live files may be modified. */
  readonly repoRoot: string
  /** Journal directory owned by the runner for this root. */
  readonly journalDir: string
  /** Proposal identifier recorded in the journal descriptor. */
  readonly proposalId: string
  /** Planned edits whose target files are backed up before any live change. */
  readonly edits: readonly FileEditOperation[]
}

/** Prepared live file transaction whose backups are persisted before applying edits. */
export interface PendingFileTransaction {
  /** Unique transaction identifier matching the journal descriptor name. */
  readonly transactionId: string
  /** Absolute path of the persisted journal descriptor. */
  readonly descriptorPath: string
  /** Absolute path of the backup directory referenced by the descriptor. */
  readonly backupDir: string
  /** Journal directory containing the descriptor and backups. */
  readonly journalDir: string
  /** Resolved target root recorded in the descriptor. */
  readonly repoRoot: string
  /** Planned edits applied to the target root in order. */
  readonly edits: readonly FileEditOperation[]
}

type JournalEntry =
  | {
    readonly path: string
    readonly existed: false
    readonly backupFile: null
    readonly sha256: null
    readonly size: 0
  }
  | {
    readonly path: string
    readonly existed: true
    readonly backupFile: string
    readonly sha256: string
    readonly size: number
  }

interface FileTransactionJournal {
  readonly version: 1
  readonly kind: 'self-improve-file-commit'
  readonly transactionId: string
  readonly proposalId: string
  readonly repoRoot: string
  readonly createdAt: string
  readonly entries: readonly JournalEntry[]
}

interface RestoreTarget {
  readonly path: string
  readonly target: string
  readonly original: Buffer | null
}

const JOURNAL_KIND = 'self-improve-file-commit'
const JOURNAL_DIR_NAME = '.self-improve-journal'
const TRANSACTION_ID_RE = /^txn-\d+-[0-9a-f]{16}$/u
const DESCRIPTOR_FILE_RE = /^(txn-\d+-[0-9a-f]{16})\.json$/u
const BACKUP_DIR_RE = /^(txn-\d+-[0-9a-f]{16})\.backup$/u
const BACKUP_FILE_RE = /^backup-\d+\.bin$/u
const SHA256_RE = /^[0-9a-f]{64}$/u
const RUN_LOCK_FILE = 'run.lock'
const RUN_LOCK_WRITE_GRACE_MS = 5_000

/**
 * Resolve the default journal directory for a target root.
 * @param repoRoot - target repository or data directory root.
 * @returns `<repoRoot>/.self-improve-journal`.
 */
export function fileJournalDir(repoRoot: string): string {
  return join(resolve(repoRoot), JOURNAL_DIR_NAME)
}

function lockError(action: 'acquire' | 'inspect' | 'write' | 'release', cause: unknown): SelfImproveError {
  return new SelfImproveError(
    `Failed to ${action} the self-improvement run lock; live data was not modified.`,
    'SELF_IMPROVE_RECOVERY_FAILED',
    { cause },
  )
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function lockOwnerPid(raw: string): number | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (_invalidLockJson) {
    // A partially written lock file is aged by its modification time before being treated as stale.
    return undefined
  }
  if (isRecord(parsed) && typeof parsed.pid === 'number' && Number.isInteger(parsed.pid) && parsed.pid > 0) {
    return parsed.pid
  }
  return undefined
}

async function delay(ms: number): Promise<void> {
  await new Promise<void>(resolveDelay => setTimeout(resolveDelay, ms))
}

async function removeStaleRunLock(journalDir: string, lockPath: string): Promise<void> {
  const stalePath = join(journalDir, `run.lock.stale-${process.pid}-${randomBytes(6).toString('hex')}`)
  try {
    await rename(lockPath, stalePath)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'EPERM' || code === 'EACCES' || code === 'EBUSY') return
    throw lockError('acquire', error)
  }
  try {
    await rm(stalePath, { force: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw lockError('acquire', error)
  }
}

async function acquireRunLock(journalDir: string): Promise<() => Promise<void>> {
  const resolvedJournalDir = resolve(journalDir)
  try {
    await mkdir(resolvedJournalDir, { recursive: true })
  } catch (error) {
    throw lockError('acquire', error)
  }
  const lockPath = join(resolvedJournalDir, RUN_LOCK_FILE)
  const token = randomBytes(16).toString('hex')
  for (;;) {
    let handle
    try {
      handle = await open(lockPath, 'wx')
    } catch (error) {
      const openCode = (error as NodeJS.ErrnoException).code
      if (openCode === 'ENOENT') {
        try {
          await mkdir(resolvedJournalDir, { recursive: true })
        } catch (mkdirError) {
          throw lockError('acquire', mkdirError)
        }
        continue
      }
      if (openCode !== 'EEXIST') throw lockError('acquire', error)
      let ownerPid: number | undefined
      let fresh = false
      try {
        const raw = await readFile(lockPath, 'utf8')
        ownerPid = lockOwnerPid(raw)
        if (ownerPid === undefined) {
          const info = await stat(lockPath)
          fresh = Date.now() - info.mtimeMs < RUN_LOCK_WRITE_GRACE_MS
        }
      } catch (readError) {
        const code = (readError as NodeJS.ErrnoException).code
        if (code === 'ENOENT') continue
        throw lockError('inspect', readError)
      }
      if (ownerPid !== undefined && isProcessAlive(ownerPid)) {
        await delay(25)
        continue
      }
      if (fresh) {
        await delay(25)
        continue
      }
      await removeStaleRunLock(resolvedJournalDir, lockPath)
      continue
    }
    try {
      await handle.writeFile(`${JSON.stringify({ pid: process.pid, token, createdAt: new Date().toISOString() })}\n`, 'utf8')
      await handle.close()
    } catch (error) {
      try {
        await handle.close()
      } catch (_closeFailed) {
        // The handle may already be closed after a failed write.
      }
      try {
        await rm(lockPath, { force: true })
      } catch (_cleanupFailed) {
        // A partial lock remains with this process's pid and is aged before stale takeover.
      }
      throw lockError('write', error)
    }
    return async () => {
      try {
        const raw = await readFile(lockPath, 'utf8')
        const parsed: unknown = JSON.parse(raw)
        if (isRecord(parsed) && parsed.token === token) await rm(lockPath, { force: true })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw lockError('release', error)
      } finally {
        try {
          await rmdir(resolvedJournalDir)
        } catch (_journalDirNotEmpty) {
          // Descriptors or backups retain the shared journal directory.
        }
      }
    }
  }
}

/**
 * Serialize journal access across runs, recovery, and processes for one target root.
 * The lock is a PID-owned file in the journal directory; stale locks left by a dead
 * process are taken over atomically before recovery reads any descriptor.
 * @param journalDir - journal directory owned by the target root.
 * @param action - work performed while holding the exclusive run lock.
 * @returns the action's result after the lock is released.
 */
export async function withFileJournalLock<T>(journalDir: string, action: () => Promise<T>): Promise<T> {
  const release = await acquireRunLock(journalDir)
  try {
    return await action()
  } finally {
    await release()
  }
}

function isPathInsideRoot(rootDir: string, candidatePath: string): boolean {
  const rel = relative(rootDir, candidatePath)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function resolveInsideRoot(rootDir: string, normalizedPosixPath: string): string {
  const root = resolve(rootDir)
  const target = resolve(root, normalizedPosixPath)
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`
  if (!target.startsWith(prefix) || !isPathInsideRoot(root, target)) {
    throw new SelfImproveError(
      `Resolved path "${normalizedPosixPath}" escapes isolated root "${root}".`,
      'SELF_IMPROVE_PROTECTED_PATH',
      { path: normalizedPosixPath, ruleId: 'path-traversal' },
    )
  }
  return target
}

/**
 * Resolve a normalized relative path under a root and reject symlinks along the path.
 * @param rootDir - root directory that must contain the target.
 * @param normalizedPosixPath - canonical POSIX relative path.
 * @returns absolute safe target path.
 */
export async function assertSafeRealTarget(rootDir: string, normalizedPosixPath: string): Promise<string> {
  const target = resolveInsideRoot(rootDir, normalizedPosixPath)
  const realRoot = await realpath(resolve(rootDir))
  const segments = normalizedPosixPath.split('/').filter(segment => segment.length > 0)
  let current = realRoot
  let deepestExisting = realRoot

  for (const segment of segments) {
    current = join(current, segment)
    try {
      const stats = await lstat(current)
      if (stats.isSymbolicLink()) {
        throw new SelfImproveError(
          `Self-improvement sandbox denied symlink along target path "${normalizedPosixPath}".`,
          'SELF_IMPROVE_PROTECTED_PATH',
          { path: normalizedPosixPath, ruleId: 'symlink-denied' },
        )
      }
      deepestExisting = current
    } catch (error) {
      if (error instanceof SelfImproveError) throw error
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') break
      throw error
    }
  }

  const deepestReal = await realpath(deepestExisting)
  if (!isPathInsideRoot(realRoot, deepestReal)) {
    throw new SelfImproveError(
      `Self-improvement sandbox denied target path escaping real root: "${normalizedPosixPath}".`,
      'SELF_IMPROVE_PROTECTED_PATH',
      { path: normalizedPosixPath, ruleId: 'symlink-denied' },
    )
  }
  return target
}

function sha256Hex(content: Buffer): string {
  return createHash('sha256').update(content).digest('hex')
}

async function writeDurableFile(dest: string, content: Buffer): Promise<void> {
  await mkdir(dirname(dest), { recursive: true })
  const handle = await open(dest, 'w')
  try {
    await handle.writeFile(content)
    await handle.sync()
  } finally {
    await handle.close()
  }
}

/**
 * Write a file atomically by syncing a sibling temp file before renaming it over the target.
 * @param dest - destination path whose parent directories are created when missing.
 * @param content - UTF-8 string or raw bytes to persist.
 */
export async function writeFileAtomic(dest: string, content: string | Buffer): Promise<void> {
  const parent = dirname(dest)
  await mkdir(parent, { recursive: true })
  const tempPath = join(parent, `.self-improve-${process.pid}-${randomBytes(6).toString('hex')}.tmp`)
  try {
    const handle = await open(tempPath, 'w')
    try {
      if (typeof content === 'string') await handle.writeFile(content, 'utf8')
      else await handle.writeFile(content)
      await handle.sync()
    } finally {
      await handle.close()
    }
    await rename(tempPath, dest)
  } catch (error) {
    try {
      await rm(tempPath, { force: true })
    } catch (_tempCleanupFailed) {
      // A leftover temp sibling holds no live state and the primary error is rethrown.
    }
    throw error
  }
}

/**
 * Apply planned edits to a directory with symlink checks and atomic per-file replacement.
 * @param rootDir - destination root; normally an isolated copy or a journaled live root.
 * @param edits - edits applied in order.
 */
export async function applyFileEdits(rootDir: string, edits: readonly FileEditOperation[]): Promise<void> {
  for (const edit of edits) {
    const target = await assertSafeRealTarget(rootDir, edit.normalizedPath)
    if (edit.delete) {
      await rm(target, { force: true })
    } else {
      await writeFileAtomic(target, edit.content ?? '')
    }
  }
}

async function pruneJournalDir(journalDir: string): Promise<void> {
  try {
    await rmdir(journalDir)
  } catch (_journalDirNotEmpty) {
    // The directory is absent or still holds another transaction or unrelated file; rmdir has no live-state effect.
  }
}

/**
 * Persist checksummed backups of every affected live file and write an atomic journal
 * descriptor before any live edit runs.
 * @param options - target root, journal directory, proposal id, and planned edits.
 * @returns a pending transaction whose backups are durable on disk.
 */
export async function beginFileTransaction(
  options: BeginFileTransactionOptions,
): Promise<PendingFileTransaction> {
  if (options.edits.length === 0) {
    throw new SelfImproveError(
      `Cannot prepare a file transaction without edits for proposal "${options.proposalId}".`,
      'SELF_IMPROVE_INVALID_PROPOSAL',
    )
  }
  const repoRoot = resolve(options.repoRoot)
  const journalDir = resolve(options.journalDir)
  const transactionId = `txn-${Date.now()}-${randomBytes(8).toString('hex')}`
  const descriptorPath = join(journalDir, `${transactionId}.json`)
  const backupDir = join(journalDir, `${transactionId}.backup`)
  const entries: JournalEntry[] = []

  try {
    await mkdir(backupDir, { recursive: true })
    const seenPaths = new Set<string>()
    for (const edit of options.edits) {
      if (seenPaths.has(edit.normalizedPath)) continue
      seenPaths.add(edit.normalizedPath)
      const target = await assertSafeRealTarget(repoRoot, edit.normalizedPath)
      let original: Buffer | undefined
      try {
        original = await readFile(target)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw new SelfImproveError(
            `Failed to snapshot "${edit.normalizedPath}" before applying proposal "${options.proposalId}".`,
            'SELF_IMPROVE_APPLY_FAILED',
            { path: edit.normalizedPath, cause: error },
          )
        }
      }
      if (original === undefined) {
        entries.push({ path: edit.normalizedPath, existed: false, backupFile: null, sha256: null, size: 0 })
        continue
      }
      const backupFile = `backup-${entries.length}.bin`
      await writeDurableFile(join(backupDir, backupFile), original)
      entries.push({
        path: edit.normalizedPath,
        existed: true,
        backupFile,
        sha256: sha256Hex(original),
        size: original.length,
      })
    }
    const descriptor: FileTransactionJournal = {
      version: 1,
      kind: JOURNAL_KIND,
      transactionId,
      proposalId: options.proposalId,
      repoRoot,
      createdAt: new Date().toISOString(),
      entries,
    }
    await mkdir(journalDir, { recursive: true })
    await writeFileAtomic(descriptorPath, `${JSON.stringify(descriptor)}\n`)
    return { transactionId, descriptorPath, backupDir, journalDir, repoRoot, edits: options.edits }
  } catch (error) {
    try {
      await rm(backupDir, { recursive: true, force: true })
    } catch (_backupCleanupFailed) {
      // Live files were not modified; a leftover staged backup directory holds no live state.
    }
    try {
      await rm(descriptorPath, { force: true })
    } catch (_descriptorCleanupFailed) {
      // The descriptor was never used to modify live files; a leftover journal file cannot restore anything.
    }
    await pruneJournalDir(journalDir)
    if (error instanceof SelfImproveError) throw error
    throw new SelfImproveError(
      `Failed to prepare durable backup journal for proposal "${options.proposalId}".`,
      'SELF_IMPROVE_APPLY_FAILED',
      { cause: error },
    )
  }
}

/**
 * Apply the transaction's planned edits to its live root.
 * @param transaction - pending transaction whose backups are already durable.
 */
export async function applyFileTransaction(transaction: PendingFileTransaction): Promise<void> {
  await applyFileEdits(transaction.repoRoot, transaction.edits)
}

function journalError(
  descriptorPath: string,
  code: SelfImproveErrorCode,
  message: string,
  cause?: unknown,
): SelfImproveError {
  return new SelfImproveError(
    `Self-improvement journal "${descriptorPath}" ${message}`,
    code,
    cause === undefined ? undefined : { cause },
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function loadJournalDescriptor(
  descriptorPath: string,
  expectedRepoRoot: string,
  expectedTransactionId: string,
  invalidCode: SelfImproveErrorCode,
): Promise<FileTransactionJournal> {
  let raw: string
  try {
    raw = await readFile(descriptorPath, 'utf8')
  } catch (error) {
    throw journalError(descriptorPath, invalidCode, 'could not be read.', error)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw journalError(descriptorPath, invalidCode, 'is corrupt JSON and cannot be recovered safely.', error)
  }
  if (!isRecord(parsed)) {
    throw journalError(descriptorPath, invalidCode, 'is not a JSON object.')
  }
  if (parsed.version !== 1 || parsed.kind !== JOURNAL_KIND) {
    throw journalError(descriptorPath, invalidCode, 'has an unsupported version or kind.')
  }
  const descriptorTransactionId = parsed.transactionId
  if (
    typeof descriptorTransactionId !== 'string'
    || descriptorTransactionId !== expectedTransactionId
    || !TRANSACTION_ID_RE.test(descriptorTransactionId)
  ) {
    throw journalError(descriptorPath, invalidCode, `does not match transaction id "${expectedTransactionId}".`)
  }
  const proposalId = parsed.proposalId
  if (typeof proposalId !== 'string' || proposalId.trim().length === 0) {
    throw journalError(descriptorPath, invalidCode, 'is missing a proposal id.')
  }
  const repoRootValue = parsed.repoRoot
  if (typeof repoRootValue !== 'string') {
    throw journalError(descriptorPath, invalidCode, 'is missing its repository root.')
  }
  const descriptorRepoRoot = resolve(repoRootValue)
  if (descriptorRepoRoot !== resolve(expectedRepoRoot)) {
    throw journalError(
      descriptorPath,
      invalidCode,
      `belongs to repository root "${descriptorRepoRoot}" instead of "${resolve(expectedRepoRoot)}".`,
    )
  }
  const createdAt = parsed.createdAt
  if (typeof createdAt !== 'string') {
    throw journalError(descriptorPath, invalidCode, 'is missing its creation timestamp.')
  }
  const rawEntries = parsed.entries
  if (!Array.isArray(rawEntries)) {
    throw journalError(descriptorPath, invalidCode, 'has no entries array.')
  }
  const entries: JournalEntry[] = []
  for (const rawEntry of rawEntries) {
    if (!isRecord(rawEntry)) {
      throw journalError(descriptorPath, invalidCode, 'contains a non-object entry.')
    }
    const rawPath = rawEntry.path
    if (typeof rawPath !== 'string') {
      throw journalError(descriptorPath, invalidCode, 'contains an entry without a path.')
    }
    let normalizedPath: string
    try {
      normalizedPath = assertAllowedPath(rawPath)
    } catch (error) {
      throw journalError(descriptorPath, invalidCode, `contains a denied path "${rawPath}".`, error)
    }
    if (normalizedPath !== rawPath) {
      throw journalError(descriptorPath, invalidCode, `contains an unnormalized path "${rawPath}".`)
    }
    const existed = rawEntry.existed
    if (typeof existed !== 'boolean') {
      throw journalError(descriptorPath, invalidCode, `entry "${rawPath}" has no existed flag.`)
    }
    if (!existed) {
      if (rawEntry.backupFile !== null || rawEntry.sha256 !== null || rawEntry.size !== 0) {
        throw journalError(descriptorPath, invalidCode, `entry "${rawPath}" has inconsistent absent-file metadata.`)
      }
      entries.push({ path: rawPath, existed: false, backupFile: null, sha256: null, size: 0 })
      continue
    }
    const backupFile = rawEntry.backupFile
    const sha256 = rawEntry.sha256
    const size = rawEntry.size
    if (typeof backupFile !== 'string' || !BACKUP_FILE_RE.test(backupFile)) {
      throw journalError(descriptorPath, invalidCode, `entry "${rawPath}" has an invalid backup file name.`)
    }
    if (typeof sha256 !== 'string' || !SHA256_RE.test(sha256)) {
      throw journalError(descriptorPath, invalidCode, `entry "${rawPath}" has an invalid backup checksum.`)
    }
    if (typeof size !== 'number' || !Number.isInteger(size) || size < 0) {
      throw journalError(descriptorPath, invalidCode, `entry "${rawPath}" has an invalid backup size.`)
    }
    entries.push({ path: rawPath, existed: true, backupFile, sha256, size })
  }
  return {
    version: 1,
    kind: JOURNAL_KIND,
    transactionId: expectedTransactionId,
    proposalId,
    repoRoot: descriptorRepoRoot,
    createdAt,
    entries,
  }
}

async function restoreUncommittedJournal(
  descriptorPath: string,
  journalDir: string,
  expectedRepoRoot: string,
  expectedTransactionId: string,
  descriptorInvalidCode: SelfImproveErrorCode,
): Promise<FileTransactionJournal> {
  const descriptor = await loadJournalDescriptor(
    descriptorPath,
    expectedRepoRoot,
    expectedTransactionId,
    descriptorInvalidCode,
  )
  const backupDir = join(journalDir, `${expectedTransactionId}.backup`)
  const restores: RestoreTarget[] = []

  // Verify every target path and backup checksum before modifying any live file.
  for (const entry of descriptor.entries) {
    let target: string
    try {
      target = await assertSafeRealTarget(descriptor.repoRoot, entry.path)
    } catch (error) {
      if (error instanceof SelfImproveError && error.code === 'SELF_IMPROVE_PROTECTED_PATH') {
        throw new SelfImproveError(
          `Cannot safely restore "${entry.path}" from self-improvement journal "${expectedTransactionId}": ${error.message}`,
          'SELF_IMPROVE_ROLLBACK_FAILED',
          {
            path: entry.path,
            ...(error.ruleId === undefined ? {} : { ruleId: error.ruleId }),
            cause: error,
          },
        )
      }
      throw new SelfImproveError(
        `Failed to resolve "${entry.path}" for restore from self-improvement journal "${expectedTransactionId}"; live data was not modified by recovery.`,
        'SELF_IMPROVE_ROLLBACK_FAILED',
        { path: entry.path, cause: error },
      )
    }
    if (!entry.existed) {
      restores.push({ path: entry.path, target, original: null })
      continue
    }
    let original: Buffer
    try {
      original = await readFile(join(backupDir, entry.backupFile))
    } catch (error) {
      throw new SelfImproveError(
        `Backup for "${entry.path}" in self-improvement journal "${expectedTransactionId}" is missing; live data was not modified by recovery.`,
        'SELF_IMPROVE_ROLLBACK_FAILED',
        { path: entry.path, cause: error },
      )
    }
    if (original.length !== entry.size || sha256Hex(original) !== entry.sha256) {
      throw new SelfImproveError(
        `Backup checksum verification failed for "${entry.path}" in self-improvement journal "${expectedTransactionId}"; live data was not modified by recovery.`,
        'SELF_IMPROVE_ROLLBACK_FAILED',
        { path: entry.path },
      )
    }
    restores.push({ path: entry.path, target, original })
  }

  for (const restore of restores) {
    try {
      if (restore.original === null) {
        await rm(restore.target, { force: true })
      } else {
        await writeFileAtomic(restore.target, restore.original)
        const restored = await readFile(restore.target)
        if (sha256Hex(restored) !== sha256Hex(restore.original)) {
          throw new Error('Restored file content does not match the verified backup checksum.')
        }
      }
    } catch (error) {
      throw new SelfImproveError(
        `Failed to restore "${restore.path}" from self-improvement journal "${expectedTransactionId}"; the journal is retained for recovery.`,
        'SELF_IMPROVE_ROLLBACK_FAILED',
        { path: restore.path, cause: error },
      )
    }
  }

  try {
    await rm(descriptorPath, { force: true })
  } catch (error) {
    throw new SelfImproveError(
      `Restored live data from self-improvement journal "${expectedTransactionId}" but failed to remove its descriptor "${descriptorPath}".`,
      'SELF_IMPROVE_ROLLBACK_FAILED',
      { cause: error },
    )
  }
  try {
    await rm(backupDir, { recursive: true, force: true })
  } catch (_backupCleanupFailed) {
    // Descriptor removal is the commit point; a leftover backup directory holds only superseded old data and is pruned on next recovery.
  }
  await pruneJournalDir(journalDir)
  return descriptor
}

/**
 * Finalize a committed live file transaction by removing its descriptor (the commit point)
 * and then pruning backups. Failure to remove the descriptor triggers an immediate rollback
 * so the live state cannot silently revert during a later recovery.
 * @param transaction - transaction whose live edits passed verification.
 */
export async function finalizeFileTransaction(transaction: PendingFileTransaction): Promise<void> {
  try {
    await rm(transaction.descriptorPath, { force: true })
  } catch (finalizeError) {
    try {
      await restoreUncommittedJournal(
        transaction.descriptorPath,
        transaction.journalDir,
        transaction.repoRoot,
        transaction.transactionId,
        'SELF_IMPROVE_ROLLBACK_FAILED',
      )
    } catch (rollbackError) {
      throw new SelfImproveError(
        `Failed to finalize self-improvement journal "${transaction.transactionId}"; automatic rollback also failed and the journal is retained for recovery.`,
        'SELF_IMPROVE_ROLLBACK_FAILED',
        { cause: rollbackError },
      )
    }
    throw new SelfImproveError(
      `Failed to finalize self-improvement journal "${transaction.transactionId}"; previous live data was restored.`,
      'SELF_IMPROVE_APPLY_FAILED',
      { cause: finalizeError },
    )
  }
  try {
    await rm(transaction.backupDir, { recursive: true, force: true })
  } catch (_backupCleanupFailed) {
    // The descriptor commit point is removed; a leftover backup directory holds only superseded old data and is pruned on next recovery.
  }
  await pruneJournalDir(transaction.journalDir)
}

/**
 * Roll back an uncommitted live file transaction after an apply or verification failure.
 * Backup checksums are verified before any live file is restored, and the journal is
 * retained when restoration fails so a later startup can retry.
 * @param transaction - pending transaction to restore.
 */
export async function rollbackFileTransaction(transaction: PendingFileTransaction): Promise<void> {
  await restoreUncommittedJournal(
    transaction.descriptorPath,
    transaction.journalDir,
    transaction.repoRoot,
    transaction.transactionId,
    'SELF_IMPROVE_ROLLBACK_FAILED',
  )
}

/**
 * Recover every uncommitted live file transaction in a journal directory, restoring verified
 * backups to the pre-transaction state and pruning orphan backup directories left past the
 * descriptor commit point. Corrupt journals or failed backup checks fail loudly without
 * modifying live files.
 * @param journalDir - journal directory owned by the target root.
 * @param repoRoot - target root that journal descriptors must match.
 * @returns recovered transaction identifiers in deterministic name order.
 */
export async function recoverPendingFileTransactions(
  journalDir: string,
  repoRoot: string,
): Promise<readonly string[]> {
  const resolvedJournalDir = resolve(journalDir)
  const resolvedRepoRoot = resolve(repoRoot)
  let names: string[]
  try {
    names = await readdir(resolvedJournalDir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw new SelfImproveError(
      `Failed to inspect self-improvement journal directory "${resolvedJournalDir}".`,
      'SELF_IMPROVE_RECOVERY_FAILED',
      { cause: error },
    )
  }
  names.sort()
  const recovered: string[] = []
  const activeTransactionIds = new Set<string>()
  for (const name of names) {
    const match = DESCRIPTOR_FILE_RE.exec(name)
    if (match === null) continue
    const transactionId = match[1]
    if (transactionId === undefined) continue
    activeTransactionIds.add(transactionId)
    await restoreUncommittedJournal(
      join(resolvedJournalDir, name),
      resolvedJournalDir,
      resolvedRepoRoot,
      transactionId,
      'SELF_IMPROVE_RECOVERY_FAILED',
    )
    recovered.push(transactionId)
  }
  for (const name of names) {
    const match = BACKUP_DIR_RE.exec(name)
    if (match === null) continue
    const transactionId = match[1]
    if (transactionId === undefined || activeTransactionIds.has(transactionId)) continue
    try {
      await rm(join(resolvedJournalDir, name), { recursive: true, force: true })
    } catch (_orphanBackupCleanupFailed) {
      // The descriptor commit point was already removed, so this backup holds only superseded old data; later recovery retries deletion.
    }
  }
  await pruneJournalDir(resolvedJournalDir)
  return recovered
}
