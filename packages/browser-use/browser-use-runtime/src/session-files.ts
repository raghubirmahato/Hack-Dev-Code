/** The files one Session's browser tools take from this machine and write to it. @module */

import { mkdir, mkdtemp, open, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@hackdevcode/cordis'
import type { Agent } from '@hackdevcode/dsh-agent'
import type { PreToolDecision, ToolExecution } from '@hackdevcode/dsh-tools'
import type {} from '@hackdevcode/dsh-working-directory'
import { BrowserSessionError } from './error.ts'

/** How a provider's MCP server names files in its tools' arguments. */
export interface BrowserFileArguments {
  /** Server option followed by a folder its file arguments may name; the Session's folder is passed with it. */
  readonly folderOption: string
  /** The tool that hands files to a page: its raw name and the argument that lists their paths. */
  readonly upload: { readonly tool: string; readonly argument: string }
  /** Arguments of the other tools that name a file or folder the server writes. */
  readonly writes: readonly string[]
}

type ToolArguments = NonNullable<Extract<PreToolDecision, { kind: 'allow' }>['updatedArguments']>

/** A path the file service resolved; opaque here. */
interface FileTarget { readonly targetKey: string }

/** The part of the `fs` service read here, as the `read` tool uses it; this package does not depend on its package. */
interface FileReader {
  resolve(path: string, options: { cwd: string; signal: AbortSignal }): Promise<FileTarget>
  stat(target: FileTarget, signal: AbortSignal): Promise<{ readonly type: string; readonly size?: number } | undefined>
  readByteRange(target: FileTarget, range: { offset: number; length: number }, signal: AbortSignal): Promise<Uint8Array>
}

/** The part of the optional `sandboxPolicy` service read here; this package does not depend on its package. */
interface SandboxPolicyReader {
  resolve(request: { session: Agent['session'] }): {
    readonly mode: string
    readonly workspaceRoot: string
    readonly additionalWritableRoots?: readonly string[]
  }
}

/** Largest file copied for an upload. */
const MAX_UPLOAD_BYTES = 1024 ** 3

/** Bytes copied per read. */
const COPY_CHUNK_BYTES = 8 * 1024 ** 2

function refused(message: string): BrowserSessionError {
  return new BrowserSessionError(message, 'BROWSER_FILE_REFUSED')
}

/** A path argument as a local path; the server accepts `file:` addresses too. */
function localPath(path: string): string {
  return /^file:/iu.test(path) ? fileURLToPath(path) : path
}

/** The real path, resolving the deepest folder that exists when the end of the path does not. */
async function canonical(path: string): Promise<string> {
  const missing: string[] = []
  let existing = path
  while (true) {
    try {
      return join(await realpath(existing), ...missing)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      const parent = dirname(existing)
      if ((code !== 'ENOENT' && code !== 'ENOTDIR') || parent === existing) throw error
      missing.unshift(basename(existing))
      existing = parent
    }
  }
}

/** Whether a path lies in one of the folders, links followed; the same comparison the browser server makes. */
async function isInside(path: string, folders: readonly string[]): Promise<boolean> {
  const real = await canonical(path)
  for (const folder of folders) {
    const root = await canonical(folder)
    if (real === root || real.startsWith(root + sep)) return true
  }
  return false
}

/** Admits the file arguments of one Session's browser calls and owns the copies made for uploads. */
export class SessionFiles {
  private readonly lifetime = new AbortController()
  private readonly copying = new Set<Promise<string>>()
  private copies: Promise<string> | undefined

  /**
   * @param ctx - provider context supplying the file service, the tools and the optional sandbox policy.
   * @param label - provider name included in refusals.
   * @param folder - the Session's folder the browser server was started with.
   * @param names - how the server names files.
   */
  constructor(
    private readonly ctx: Context, private readonly label: string,
    private readonly folder: string, private readonly names: BrowserFileArguments,
  ) {}

  /**
   * Check the files one call names. An upload takes only files the `read` tool would open for the calling Agent; one
   * outside the folders the server may use is replaced by a temporary copy with the same name. A file the call writes
   * must be allowed by the Session's sandbox mode; the temporary folder always is.
   * @param tool - the called tool's raw name.
   * @param args - the call's arguments after other policies.
   * @param exec - the pending call.
   * @returns the arguments to run with instead, or undefined to keep them.
   * @throws BrowserSessionError `BROWSER_FILE_REFUSED` for a file the call may not use.
   */
  async admit(tool: string, args: unknown, exec: ToolExecution): Promise<ToolArguments | undefined> {
    const agent = exec.agent
    if (agent === undefined || typeof args !== 'object' || args === null || Array.isArray(args)) return undefined
    const given = args as ToolArguments
    const { upload, writes } = this.names
    if (tool !== upload.tool) {
      for (const name of writes) {
        const path = given[name]
        if (typeof path === 'string') await this.checkWrite(path, agent)
      }
      return undefined
    }
    const paths = given[upload.argument]
    // The server refuses a list that is not one of texts.
    if (!Array.isArray(paths)) return undefined
    const admitted: string[] = []
    for (const path of paths) {
      if (typeof path !== 'string') return undefined
      admitted.push(await this.admitUpload(path, agent, exec))
    }
    return admitted.every((path, index) => path === paths[index]) ? undefined : { ...given, [upload.argument]: admitted }
  }

  /**
   * Stop running copies and delete every copy; one that cannot be deleted is logged.
   * @returns resolves once nothing more is copied.
   */
  async close(): Promise<void> {
    this.lifetime.abort(new BrowserSessionError(`${this.label}: Session browser is closing`, 'BROWSER_CLOSED'))
    await Promise.allSettled([...this.copying])
    const copies = await this.copies?.catch(() => undefined)
    if (copies === undefined) return
    try {
      await rm(copies, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch (error) {
      this.ctx.logger.warn(`${this.label}: could not delete the upload copies in ${copies}: ${String(error)}`)
    }
  }

  private async checkWrite(path: string, agent: Agent): Promise<void> {
    const policy = (this.ctx.get('sandboxPolicy') as SandboxPolicyReader | undefined)?.resolve({ session: agent.session })
    if (policy === undefined || policy.mode === 'danger-full-access') return
    const allowed = policy.mode === 'workspace-write' ? [policy.workspaceRoot, ...policy.additionalWritableRoots ?? []] : []
    if (await isInside(resolve(this.folder, localPath(path)), [tmpdir(), ...allowed])) return
    throw refused(`${this.label}: cannot write "${path}": file access denied under ${policy.mode} mode; save it in the temp folder ${tmpdir()}`)
  }

  private async admitUpload(path: string, agent: Agent, exec: ToolExecution): Promise<string> {
    const signal = AbortSignal.any([exec.signal, this.lifetime.signal])
    signal.throwIfAborted()
    const cwd = await this.ctx.get('workingDirectory')?.ensure(agent, signal) ?? this.folder
    const named = resolve(cwd, localPath(path))
    const unchanged = isAbsolute(path) ? path : named
    if (await isInside(named, [tmpdir()])) return unchanged
    const fs = this.ctx.get('fs') as FileReader | undefined
    // A program call's agent sees its tools through the program, so what it may read cannot be told here.
    if (exec.parent !== undefined) {
      throw refused(`${this.label}: cannot upload "${path}": a program can upload only files in the temp folder ${tmpdir()}; copy it there first`)
    }
    const read = this.ctx.tools.get('read', agent)
    if (fs === undefined || read === undefined) {
      throw refused(`${this.label}: cannot upload "${path}": this agent has no read tool to open it with; use a file in the temp folder ${tmpdir()}`)
    }
    // The browser and `ctx.fs` use this machine's files, which such an agent's read tool cannot open.
    if (read.resolveHost?.({ file_path: path }, exec) !== undefined) {
      throw refused(`${this.label}: cannot upload "${path}": this agent reads files on another machine, and the browser runs on this one`)
    }
    const target = await fs.resolve(named, { cwd, signal })
    const info = await fs.stat(target, signal)
    if (info === undefined) throw refused(`${this.label}: cannot upload "${path}": not found`)
    if (info.type !== 'file') throw refused(`${this.label}: cannot upload "${path}": not a regular file`)
    if (await isInside(named, [this.folder])) return unchanged
    if ((info.size ?? 0) > MAX_UPLOAD_BYTES) throw this.tooLarge(path)
    // From here on `close` waits for the copy, so nothing may start after it.
    signal.throwIfAborted()
    const copy = this.copy(fs, target, path, basename(named), signal)
    this.copying.add(copy)
    try {
      return await copy
    } finally {
      this.copying.delete(copy)
    }
  }

  /** Copy one file through the file service into a folder of its own, so that two files may share a name. */
  private async copy(fs: FileReader, target: FileTarget, path: string, name: string, signal: AbortSignal): Promise<string> {
    this.copies ??= mkdtemp(join(tmpdir(), 'hackdev-upload-'))
    const root = await this.copies
    // The person may clear the temp folder while the Session is open.
    await mkdir(root, { recursive: true, mode: 0o700 })
    const folder = await mkdtemp(join(root, 'file-'))
    try {
      const copied = join(folder, name)
      const file = await open(copied, 'wx', 0o600)
      try {
        let offset = 0
        while (true) {
          signal.throwIfAborted()
          const bytes = await fs.readByteRange(target, { offset, length: COPY_CHUNK_BYTES }, signal)
          if (bytes.byteLength === 0) break
          offset += bytes.byteLength
          if (offset > MAX_UPLOAD_BYTES) throw this.tooLarge(path)
          await file.writeFile(bytes)
        }
      } finally {
        await file.close()
      }
      return copied
    } catch (error) {
      await rm(folder, { recursive: true, force: true })
      throw error
    }
  }

  private tooLarge(path: string): BrowserSessionError {
    return refused(`${this.label}: cannot upload "${path}": a file outside the working folder may have at most 1 GiB`)
  }
}
