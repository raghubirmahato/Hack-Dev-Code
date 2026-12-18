/**
 * The per-workspace/per-root write identity: a deterministic `S-1-4-x-y` SID
 * derived from the canonical workspace or explicit additional writable root
 * path, whose ACEs form that root's write allowlist. Every confined execution
 * that names the same root — across sessions, server restarts, and calls —
 * carries the SAME write SID, so the root's standing ACE materializes once per
 * root per machine (the grant's exact-ACE skip then makes every later
 * provision O(1)) instead of once per session. The SID's power is defined
 * solely by the ACEs that name it (which exist only on the named root tree and
 * the session's private temp directory), and only tokens whose policy names
 * that root carry it — the SID string itself is not a secret. Temporary
 * directories use a separate, per-directory identity from
 * {@link tempWriteSid}; sharing a root identity with temp would let sibling
 * sessions write one another's temp trees.
 *
 * The input MUST be the canonical physical root path (`realpathSync.native`
 * on Windows): canonicalization converges case/alias spellings, so two
 * spellings of one root derive one SID; an as-spelled path would mint a
 * second identity for the same directory (self-healing, at the cost of one
 * extra tree propagation). Renaming a root directory derives a new SID — the
 * old standing ACEs are inert residue, and the next session re-propagates
 * once.
 * @module @hackdevcode/dsh-sandbox-windows-acl/workspace-sid
 */

import { createHash } from 'node:crypto'

/**
 * Derive one workspace or additional writable root's write SID
 * (`S-1-4-x-y`; subauthorities 30-bit, matching the capability shape the
 * token and ACE layers carry).
 * @param workspaceRoot - the canonical workspace or additional root path.
 * @returns the SDDL string form.
 */
export function workspaceWriteSid(workspaceRoot: string): string {
  const digest = createHash('sha256').update(workspaceRoot, 'utf8').digest()
  const first = (digest.readUInt32LE(0) % (2 ** 30 - 1)) + 1
  const second = (digest.readUInt32LE(4) % (2 ** 30 - 1)) + 1
  return `S-1-4-${first}-${second}`
}

/**
 * Derive one private temp directory's write SID. The random directory path
 * is the capability identity; a fixed third subauthority domain-separates
 * the result from every two-subauthority workspace SID.
 * @param tempDir - the private temp directory's absolute path.
 * @returns the SDDL string form.
 */
export function tempWriteSid(tempDir: string): string {
  const digest = createHash('sha256').update('temp\0', 'utf8').update(tempDir, 'utf8').digest()
  const first = (digest.readUInt32LE(0) % (2 ** 30 - 1)) + 1
  const second = (digest.readUInt32LE(4) % (2 ** 30 - 1)) + 1
  return `S-1-4-${first}-${second}-1`
}
