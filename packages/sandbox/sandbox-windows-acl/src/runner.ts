/**
 * Runs the command with a restricted token and inherited stdio; the token carries the SID of each additional
 * writable root the invocation names. A supplied SID pair leaves grant
 * management to the caller. Otherwise workspace-write owns a private child of the temp root. Set TMP and
 * TEMP before spawning because an explicit environment block fails through koffi. Mirror the child exit
 * code or report runner failures with the windows-acl-run prefix and exit 127.
 * @see [The confinement runner](../README.md#the-confinement-runner)
 * @module @hackdevcode/dsh-sandbox-windows-acl/runner
 */

import { SUBPROCESS_CONTROL_ENV, SUBPROCESS_CONTROL_FD } from '@hackdevcode/dsh-subprocess/control'
import { closeSync, existsSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { win32 } from './ffi.ts'
import { AclSandbox, assertTempRootOutsideAdditionalRoots, assertTempRootOutsideWorkspace } from './index.ts'
import type { AclAdditionalWriteGrant } from './index.ts'
import { tempWriteSid, workspaceWriteSid } from './workspace-sid.ts'

const RUNNER_SIGNATURE = 'windows-acl-run'
const RUNNER_FAILURE_EXIT = 127

class RunnerFailure extends Error {}

/** Print the runner-failure signature line and unwind. */
function fail(detail: string): never {
  process.stderr.write(`${RUNNER_SIGNATURE}: ${detail}\n`)
  throw new RunnerFailure(detail)
}

interface ParsedArgs {
  workspace: string
  temp: string
  mode: 'read-only' | 'workspace-write'
  writeSid: string | undefined
  tempWriteSid: string | undefined
  additionalFlags: Array<{ flag: '--additional-root' | '--additional-write-sid'; value: string }>
  command: string
  args: string[]
}

function parseArgs(raw: string[]): ParsedArgs {
  let workspace: string | undefined
  let temp: string | undefined
  let mode: string | undefined
  let writeSid: string | undefined
  let parsedTempWriteSid: string | undefined
  const additionalFlags: Array<{ flag: '--additional-root' | '--additional-write-sid'; value: string }> = []
  let index = 0
  for (; index < raw.length; index++) {
    const token = raw[index]
    if (token === '--') {
      index++
      break
    }
    index++
    const value = raw[index]
    if (value === undefined) fail(`missing value after ${token}`)
    switch (token) {
      case '--workspace': workspace = value; break
      case '--temp': temp = value; break
      case '--mode': mode = value; break
      case '--write-sid': writeSid = value; break
      case '--temp-write-sid': parsedTempWriteSid = value; break
      case '--additional-root': additionalFlags.push({ flag: token, value }); break
      case '--additional-write-sid': additionalFlags.push({ flag: token, value }); break
      default: fail(`unknown argument: ${token}`)
    }
  }
  if (workspace === undefined) fail('missing --workspace')
  if (temp === undefined) fail('missing --temp')
  if (mode !== 'read-only' && mode !== 'workspace-write') fail(`unknown mode: ${String(mode)}`)
  const argv = raw.slice(index)
  const command = argv[0]
  if (command === undefined) fail('missing command after --')
  return {
    workspace, temp, mode, writeSid, tempWriteSid: parsedTempWriteSid, additionalFlags, command, args: argv.slice(1),
  }
}

function requireDirectory(label: string, path: string): void {
  if (!existsSync(path) || !statSync(path).isDirectory()) {
    fail(`${label} is not an existing directory: ${path}`)
  }
}

/**
 * Resolve the additional-root flags into validated per-directory grants.
 * Seam-managed calls require complete repeated root/SID pairs whose SID
 * matches the canonical physical directory; agentless workspace-write calls
 * accept root flags only and derive each per-path SID itself. Every root must
 * be an existing canonical physical directory distinct from the workspace and
 * every other additional root.
 * @param flags - the additional flags in argv order.
 * @param seamManaged - whether `--write-sid`/`--temp-write-sid` are present.
 * @param workspace - the invocation's workspace path (already validated).
 * @returns validated additional grants with their derived or verified SIDs.
 */
function resolveAdditionalGrants(
  flags: readonly { flag: '--additional-root' | '--additional-write-sid'; value: string }[],
  seamManaged: boolean,
  workspace: string,
): AclAdditionalWriteGrant[] {
  if (flags.length === 0) return []
  if (!seamManaged && flags.some(flag => flag.flag === '--additional-write-sid')) {
    fail('--additional-write-sid requires --write-sid and --temp-write-sid')
  }
  const pairs: Array<{ root: string; writeSid: string | undefined }> = []
  if (seamManaged) {
    for (let index = 0; index < flags.length; index += 2) {
      const rootFlag = flags[index]
      const sidFlag = flags[index + 1]
      if (rootFlag?.flag !== '--additional-root') {
        fail('missing --additional-root before --additional-write-sid')
      }
      if (sidFlag === undefined || sidFlag.flag !== '--additional-write-sid') {
        fail('missing --additional-write-sid after --additional-root')
      }
      pairs.push({ root: rootFlag.value, writeSid: sidFlag.value })
    }
  } else {
    for (const flag of flags) {
      pairs.push({ root: flag.value, writeSid: undefined })
    }
  }
  let physicalWorkspace: string
  try {
    physicalWorkspace = realpathSync.native(workspace)
  } catch (error) {
    fail(`--workspace cannot be resolved: ${workspace}: ${error instanceof Error ? error.message : String(error)}`)
  }
  const seen = new Set<string>()
  const grants: AclAdditionalWriteGrant[] = []
  for (const pair of pairs) {
    requireDirectory('--additional-root', pair.root)
    let physicalRoot: string
    try {
      physicalRoot = realpathSync.native(pair.root)
    } catch (error) {
      fail(`--additional-root cannot be resolved: ${pair.root}: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (physicalRoot !== pair.root) {
      fail(`--additional-root must be the physical directory path: ${pair.root} resolves to ${physicalRoot}`)
    }
    if (physicalRoot === physicalWorkspace) {
      fail(`--additional-root must differ from --workspace: ${physicalRoot}`)
    }
    if (seen.has(physicalRoot)) {
      fail(`duplicate --additional-root: ${physicalRoot}`)
    }
    seen.add(physicalRoot)
    const derivedSid = workspaceWriteSid(physicalRoot)
    if (pair.writeSid !== undefined && pair.writeSid !== derivedSid) {
      fail(`--additional-write-sid does not match --additional-root: ${physicalRoot}`)
    }
    grants.push({ path: physicalRoot, writeSid: pair.writeSid ?? derivedSid })
  }
  return grants
}

async function main(): Promise<number> {
  const parsed = parseArgs(process.argv.slice(2))
  // Both directories are validated in both modes: a provider bug that passes
  // a bogus root must fail loudly at the runner boundary, never mid-child.
  requireDirectory('--workspace', parsed.workspace)
  requireDirectory('--temp', parsed.temp)

  const seamManaged = parsed.writeSid !== undefined || parsed.tempWriteSid !== undefined
  if (parsed.mode === 'read-only') {
    if (seamManaged) fail('read-only does not accept --write-sid or --temp-write-sid')
    if (parsed.additionalFlags.length > 0) fail('read-only does not accept --additional-root or --additional-write-sid')
  }
  if (parsed.mode === 'workspace-write' && (parsed.writeSid === undefined) !== (parsed.tempWriteSid === undefined)) {
    fail('workspace-write requires --write-sid and --temp-write-sid together')
  }
  const additionalGrants = resolveAdditionalGrants(parsed.additionalFlags, seamManaged, parsed.workspace)
  if (parsed.mode === 'workspace-write') {
    assertTempRootOutsideWorkspace(parsed.workspace, parsed.temp)
    assertTempRootOutsideAdditionalRoots(additionalGrants.map(grant => grant.path), parsed.temp)
  }

  const api = await win32()
  // Ignore this process's own CTRL+C: the confined child (same console) keeps
  // handling its own; the runner must survive to revoke grants and mirror the
  // child's exit code.
  if (api.setConsoleCtrlHandler(null, 1) === 0) {
    fail(`SetConsoleCtrlHandler failed (Win32 ${api.getLastError()})`)
  }

  let ownedTempDir: string | undefined
  let sandbox: AclSandbox | undefined
  let initialized = false
  try {
    let privateTempDir: string | null = null
    let writeSid: string | undefined
    let privateTempSid: string | undefined
    if (parsed.mode === 'workspace-write') {
      writeSid = workspaceWriteSid(parsed.workspace)
      if (seamManaged) {
        if (parsed.writeSid !== writeSid) fail('--write-sid does not match --workspace')
        privateTempDir = parsed.temp
        privateTempSid = tempWriteSid(privateTempDir)
        if (parsed.tempWriteSid !== privateTempSid) fail('--temp-write-sid does not match --temp')
      } else {
        ownedTempDir = mkdtempSync(join(parsed.temp, 'dsh-'))
        privateTempDir = ownedTempDir
        privateTempSid = tempWriteSid(privateTempDir)
      }
    }
    sandbox = new AclSandbox({
      writableDirs: parsed.mode === 'workspace-write' ? [parsed.workspace] : [],
      tempDir: privateTempDir,
      mode: parsed.mode,
      ...writeSid === undefined ? {} : { writeSid },
      ...privateTempSid === undefined ? {} : { tempWriteSid: privateTempSid },
      ...additionalGrants.length === 0 ? {} : { additionalWriteGrants: additionalGrants },
      manageDacls: !seamManaged,
    })
    await sandbox.init()
    initialized = true

    if (privateTempDir !== null) {
      if (api.setEnvironmentVariableW('TMP', privateTempDir) === 0) {
        fail(`SetEnvironmentVariableW TMP failed (Win32 ${api.getLastError()})`)
      }
      if (api.setEnvironmentVariableW('TEMP', privateTempDir) === 0) {
        fail(`SetEnvironmentVariableW TEMP failed (Win32 ${api.getLastError()})`)
      }
    }

    const child = sandbox.spawn({
      command: parsed.command,
      args: parsed.args,
      stdio: 'inherit',
      ...process.env[SUBPROCESS_CONTROL_ENV] === 'pipe' ? { controlFileDescriptor: SUBPROCESS_CONTROL_FD } : {},
    })
    if (process.env[SUBPROCESS_CONTROL_ENV] === 'pipe') closeSync(SUBPROCESS_CONTROL_FD)
    const result = await child.wait()
    return result.exitCode
  } finally {
    // Cleanup failures must not mask the child's exit code: report and keep going.
    if (initialized) {
      try {
        sandbox?.dispose()
      } catch (error) {
        process.stderr.write(`${RUNNER_SIGNATURE}: cleanup: ${error instanceof Error ? error.message : String(error)}\n`)
      }
    }
    if (ownedTempDir !== undefined) {
      try {
        rmSync(ownedTempDir, { recursive: true, force: true })
      } catch (error) {
        process.stderr.write(`${RUNNER_SIGNATURE}: cleanup: ${error instanceof Error ? error.message : String(error)}\n`)
      }
    }
  }
}

main().then(
  (exitCode) => {
    // Exit-code mirroring is full-width on Windows, verified empirically on
    // this machine (Windows 11 build 26200, Node 24): a child that exits
    // with the NTSTATUS 0xC0000005 (STATUS_ACCESS_VIOLATION) is read back
    // by GetExitCodeProcess as the uint32 3221225477, and after
    // process.exitCode = 3221225477 the parent observes exactly
    // 3221225477 (spawnSync status). PowerShell's $LASTEXITCODE and cmd
    // print the signed view (-1073741819), but no truncation or masking
    // happens anywhere in the chain — the mirror contract holds for the
    // full 32-bit range, so no re-mapping is needed.
    process.exitCode = exitCode
  },
  (error: unknown) => {
    if (!(error instanceof RunnerFailure)) {
      process.stderr.write(`${RUNNER_SIGNATURE}: ${error instanceof Error ? error.message : String(error)}\n`)
    }
    process.exitCode = RUNNER_FAILURE_EXIT
  },
)
