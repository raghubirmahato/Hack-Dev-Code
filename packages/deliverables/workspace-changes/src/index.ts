/**
 * Combines Git snapshots and file-tool captures for each top-level turn. Only the turn number enters the
 * Session log. Comparisons expire with the Session.
 * @see [Understand the implementation](../README.md#understand-the-implementation)
 */
import { homedir, tmpdir } from 'node:os'
import type { Context } from '@hackdevcode/cordis'
import z from '@hackdevcode/schemastery'
import type {} from '@hackdevcode/dsh-agent'
import type { Session, SessionId } from '@hackdevcode/dsh-session'
import type {} from '@hackdevcode/dsh-subprocess'
import type {} from '@hackdevcode/dsh-tools'
import type {} from '@hackdevcode/dsh-working-directory'
import type { FsTarget } from '@hackdevcode/dsh-fs'
import { join } from 'node:path'
import { resolveDshHome } from '@hackdevcode/dsh-home-paths'
import { realpath, stat } from 'node:fs/promises'
import {
  checkpointDir, copyCheckpoints, laterByDirectory, readCheckpoints, restoreFiles, rewindFiles, rewindTarget, type Checkpoint,
} from './checkpoints.ts'
import type {} from '@hackdevcode/dsh-workspace'
import { cleanCheckpoints, forgetSessionCheckpoints } from './cleanup.ts'
import { GitRunner, locateGitWorkspace, restoreTree, type GitWorkspace } from './git.ts'
import { TurnRecorder } from './recorder.ts'
import type { WorkspaceChanges, WorkspaceRestore } from './types.ts'

export type {
  WorkspaceChangedFile, WorkspaceChanges, WorkspaceRestore, WorkspaceChangesSummary, WorkspaceDiffHunk, WorkspaceFileDiff,
} from './types.ts'

declare module '@hackdevcode/cordis' {
  interface Context {
    /** Per-turn changed-file summaries and comparisons of live Sessions. */
    workspaceChanges: WorkspaceChanges
  }
}

/** Stable Loader identity. */
export const name = 'workspace-changes'

/** Services used to run git, resolve mutation targets, and observe turns. */
export const inject = ['subprocess', 'fs']

/** Snapshot, capture, and comparison bounds. Invalid values fail plugin load. */
export interface Config {
  /** Milliseconds allowed for each Git command. */
  timeoutMs: number
  /** Bytes of git output retained per command; a larger diff listing abandons the record. */
  outputMaxBytes: number
  /** Maximum files carried by one summary; `total` still reports the complete count. */
  maxFiles: number
  /**
   * Bytes a file may hold to be captured around a file-tool edit or read from a snapshot for its comparison.
   * A larger file gets no comparison; one captured around a file-tool edit is also listed without counts.
   */
  maxFileBytes: number
  /** Milliseconds a line comparison may run before it degrades to whole-file replacement. */
  diffTimeoutMs: number
  /**
   * Directory for durable checkpoints, so a turn's file changes can be undone after its Session ends: snapshot
   * objects and a per-Session index of each turn's snapshots. Empty uses `checkpoints` in the Hack Dev Code home.
   */
  checkpointDir: string
  /**
   * Delete the checkpoints of Sessions that no longer exist once they are older than this many days. Default 0,
   * which keeps them. A Session's own checkpoints are never deleted while the Session exists.
   */
  cleanupMaxAgeDays: number
  /** Delete the oldest checkpoints of Sessions that no longer exist while the store holds more than this many MiB; 0 applies no limit. */
  cleanupMaxTotalMiB: number
  /** Hours between cleanup sweeps while either limit is set; the first runs at startup. */
  cleanupIntervalHours: number
  /** The directory of Session logs that tells which Sessions exist. Empty uses `sessions` in the Hack Dev Code home. */
  sessionsDir: string
}

/** Schemastery validation for {@link Config}. */
export const Config: z<Config> = z.object({
  timeoutMs: z.number().default(3_000),
  outputMaxBytes: z.number().default(8 * 1024 * 1024),
  maxFiles: z.number().default(500),
  maxFileBytes: z.number().default(2 * 1024 * 1024),
  diffTimeoutMs: z.number().default(100),
  checkpointDir: z.string().default(''),
  cleanupMaxAgeDays: z.number().step(1).min(0).default(0),
  cleanupMaxTotalMiB: z.number().step(1).min(0).default(0),
  cleanupIntervalHours: z.number().step(1).min(1).max(596).default(24),
  sessionsDir: z.string().default(''),
})

/** The original directory of a summarized Session: a top-level Session with a recorded directory. */
function eligible(session: Session): string | undefined {
  const { cwd, origin, delegationDepth } = session.header
  return origin === 'subagent' || (delegationDepth ?? 0) > 0 ? undefined : cwd
}

/**
 * Resolve the git executable once. On macOS the Xcode stub at `/usr/bin/git`
 * opens an installer dialog instead of running, so it counts as absent until
 * developer tools are selected.
 * @param ctx - subprocess capability.
 * @param signal - plugin lifetime.
 * @returns the executable path, or null when git is unavailable.
 */
async function resolveGit(ctx: Context, signal: AbortSignal): Promise<string | null> {
  let executable: string
  try {
    executable = await ctx.subprocess.resolveExecutable('git', undefined, signal)
  } catch {
    return null
  }
  if (process.platform !== 'darwin' || executable !== '/usr/bin/git') return executable
  const probe = ctx.subprocess.spawn({
    argv: ['/usr/bin/xcode-select', '-p'], cwd: homedir(),
    stdio: { stdin: 'ignore', stdout: { maxBytes: 4096 }, stderr: { maxBytes: 4096 } }, graceMs: 1_000, signal,
  })
  const outcome = await probe.done.catch(() => ({ exitCode: null }))
  return outcome.exitCode === 0 ? executable : null
}

/**
 * Observe top-level turns of every Session with a working directory, capture
 * file-tool edits, announce change summaries, and serve them with their
 * comparisons as `workspaceChanges`.
 * @param ctx - host context with `subprocess` and `fs`.
 * @param config - validated bounds.
 */
export function apply(ctx: Context, config: Config): void {
  for (const [field, value] of [
    ['timeoutMs', config.timeoutMs], ['outputMaxBytes', config.outputMaxBytes], ['maxFiles', config.maxFiles],
    ['maxFileBytes', config.maxFileBytes], ['diffTimeoutMs', config.diffTimeoutMs],
  ] as const) {
    if (!Number.isSafeInteger(value) || value < 1) throw new Error(`workspace-changes requires a positive integer ${field}`)
  }
  const lifetime = new AbortController()
  const recorders = new Map<Session, TurnRecorder>()
  const mutations = new WeakMap<object, TurnRecorder>()
  const byId = new Map<SessionId, TurnRecorder>()
  const forget = (session: Session): Promise<void> => {
    const recorder = recorders.get(session)
    recorders.delete(session)
    byId.delete(session.id)
    return recorder?.dispose() ?? Promise.resolve()
  }
  ctx.effect(() => async () => {
    lifetime.abort()
    await Promise.all([...recorders.keys()].map(forget))
  })
  const storeRoot = config.checkpointDir === '' ? join(resolveDshHome(), 'checkpoints') : config.checkpointDir
  const maxAgeDays = config.cleanupMaxAgeDays
  const maxTotalBytes = config.cleanupMaxTotalMiB * 1024 * 1024
  if (maxAgeDays > 0 || maxTotalBytes > 0) {
    const sessionsDir = config.sessionsDir === '' ? join(resolveDshHome(), 'sessions') : config.sessionsDir
    ctx.effect(() => {
      // Sweeps queue behind each other; disposal stops the timer and waits for the running one.
      let sweep: Promise<void> = Promise.resolve()
      const run = (): void => {
        sweep = sweep.then(async () => {
          try {
            const result = await cleanCheckpoints({ root: storeRoot, sessionsDir, maxAgeDays, maxTotalBytes, now: Date.now() })
            if (result.deletedIndexes > 0) {
              ctx.logger.info(`workspace-changes: deleted the checkpoints of ${String(result.deletedIndexes)} Sessions that no longer exist, freeing ${String(result.freedBytes)} bytes`)
            }
          } catch (error) {
            ctx.logger.warn('workspace-changes: checkpoint cleanup was skipped because the store or the Session logs could not be read:', error)
          }
        })
      }
      run()
      const timer = setInterval(run, config.cleanupIntervalHours * 60 * 60 * 1000)
      timer.unref()
      return async () => {
        clearInterval(timer)
        await sweep
      }
    }, 'workspace-changes cleanup')
  }
  const service: WorkspaceChanges = {
    summary: (sessionId, seq) => byId.get(sessionId)?.summary(seq),
    diff: (sessionId, seq, index, signal) => byId.get(sessionId)?.diff(seq, index, signal) ?? Promise.resolve(undefined),
    restore: async (sessionId, cwd, afterTurn, signal) => {
      const directory = await checkpointDir(storeRoot, cwd)
      const checkpoints = await readCheckpoints(directory, sessionId)
      const places = laterByDirectory(checkpoints, afterTurn, cwd)
      const outcome: WorkspaceRestore = { restored: [], removed: [] }
      const leave = (path: string): void => { (outcome.skipped ??= []).push(path) }
      // Paths of a directory the Session moved to are given in full.
      const shown = (place: string, paths: readonly string[]): string[] => place === cwd ? [...paths] : paths.map(path => join(place, path))
      // Turns in two directories of one checkout share its snapshots: the earliest of them shows the whole checkout.
      const checkouts = new Map<string, { place: string; workspace: GitWorkspace; later: Checkpoint[] }>()
      for (const [place, later] of places) {
        if (place !== cwd && !await stat(place).then(found => found.isDirectory(), () => false)) {
          // A worktree that was removed took its files along.
          leave(place)
          places.delete(place)
          continue
        }
        if (rewindTarget(later, afterTurn) === undefined) continue
        const git = await gitRunner()
        if (git === null) {
          throw /* plain-error: Missing git executable on restore; package has no dsh-error dependency. */ new Error(
            'putting files back needs git, which is not available on this Host',
          )
        }
        const workspace = await locateGitWorkspace(git, place, () => Promise.resolve(directory), signal)
        if (workspace === null) {
          throw /* plain-error: Workspace left git repo on restore; package has no dsh-error dependency. */ new Error(
            `${place} is no longer inside a git repository`,
          )
        }
        const known = checkouts.get(workspace.root)
        if (known === undefined) checkouts.set(workspace.root, { place, workspace, later: [...later] })
        else known.later.push(...later)
      }
      for (const { place, workspace, later } of checkouts.values()) {
        const tree = await restoreTree(await gitRunner() as GitRunner, workspace, rewindTarget(later, afterTurn) as string, signal)
        outcome.restored.push(...shown(place, tree.restored))
        outcome.removed.push(...shown(place, tree.removed))
        outcome.backup ??= tree.backup
      }
      for (const [place, later] of places) {
        const files = rewindFiles(later, afterTurn)
        if (files.size === 0) continue
        signal.throwIfAborted()
        // Turns recorded outside a repository kept each changed file's earlier content instead of a snapshot.
        const kept = await restoreFiles(directory, await realpath(place), files)
        outcome.restored.push(...shown(place, kept.restored))
        outcome.removed.push(...shown(place, kept.removed))
        for (const path of shown(place, kept.skipped)) leave(path)
      }
      return outcome
    },
    inherit: async (fromSessionId, toSessionId, cwd, throughTurn) => {
      await copyCheckpoints(await checkpointDir(storeRoot, cwd), fromSessionId, toSessionId, throughTurn)
    },
    forget: sessionId => forgetSessionCheckpoints(storeRoot, sessionId),
  }
  ctx.provide('workspaceChanges', service)
  let runner: Promise<GitRunner | null> | undefined
  const gitRunner = (): Promise<GitRunner | null> => {
    runner ??= resolveGit(ctx, lifetime.signal).then((executable) => {
      if (executable === null) {
        ctx.logger.info('workspace-changes: git is unavailable; only file-tool edits are summarized')
        return null
      }
      return new GitRunner(ctx.subprocess, executable, { timeoutMs: config.timeoutMs, outputMaxBytes: config.outputMaxBytes })
    })
    return runner
  }
  const recorderFor = (session: Session, original: string): TurnRecorder => {
    let recorder = recorders.get(session)
    if (recorder === undefined) {
      // The Session's directory now; `workspace-root/change` events report later moves.
      recorder = new TurnRecorder(session, ctx.get('workingDirectory')?.get(session) ?? original, {
        git: gitRunner(), tempRoot: tmpdir(), maxFiles: config.maxFiles,
        maxFileBytes: config.maxFileBytes, diffTimeoutMs: config.diffTimeoutMs, storeRoot,
        warn: (message) => { ctx.logger.warn(message) },
      }, original)
      recorders.set(session, recorder)
      byId.set(session.id, recorder)
    }
    return recorder
  }
  ctx.on('session/event', (session, event) => {
    if (event.type === 'turn/start') {
      const original = eligible(session)
      if (original !== undefined) recorderFor(session, original).start(event.data.turn)
      return
    }
    if (event.type === 'workspace-root/change') recorders.get(session)?.moveTo(event.data.cwd)
    else if (event.type === 'tool/result') recorders.get(session)?.observe(event)
    else if (event.type === 'turn/end') recorders.get(session)?.end(event.data.turn)
  })
  ctx.on('session/disposed', (session) => { void forget(session) })
  // A deleted Session leaves no undo checkpoints behind.
  ctx.on('workspace/session-deleted', ({ sessionIds }) => {
    for (const sessionId of sessionIds) {
      forgetSessionCheckpoints(storeRoot, sessionId).catch((error: unknown) => {
        ctx.logger.warn(`workspace-changes: the checkpoints of deleted Session ${sessionId} were not removed: ${String(error)}`)
      })
    }
  })
  ctx.on('agent/turn-stopping', async ({ agent, turn }) => {
    await recorders.get(agent.session)?.stopping(turn)
  })
  const capture = async (target: FsTarget, actor: object | undefined): Promise<void> => {
    const recorder = actor === undefined ? undefined : mutations.get(actor)
    if (recorder === undefined) return
    recorder.capture(ctx.fs.processPath(target))
    await recorder.settled()
  }
  ctx.on('fs/write-intent', async (target, actor, next) => {
    const intent = await next()
    await capture(target, actor)
    return intent
  }, { prepend: true })
  ctx.on('fs/edit-intent', async (target, actor, next) => {
    const intent = await next()
    await capture(target, actor)
    return intent
  }, { prepend: true })
  ctx.on('fs/delete-intent', async (target, actor, next) => {
    const intent = await next()
    await capture(target, actor)
    return intent
  }, { prepend: true })
  ctx.on('tools/pre-execute', async (exec, next) => {
    const session = exec.agent?.session
    // A call bound to a non-local host mutates that host's files, not the Session directory.
    const recorder = session === undefined || exec.host !== undefined ? undefined : recorders.get(session)
    if (recorder !== undefined) {
      mutations.set(exec, recorder)
      await recorder.settled()
    }
    return next()
  })
}
