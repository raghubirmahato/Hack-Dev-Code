/**
 * Durable checkpoints for undoing a prompt's file changes: the snapshot object store and a per-Session index of each
 * recorded turn, kept under one directory per working directory so they outlive the Session's process. A turn in a
 * git repository records its turn-start and turn-end tree ids; a turn outside one records, for each file the file
 * tools changed, its content before the turn, kept content-addressed in the `files` directory.
 */
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { appendFile, copyFile, lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { isInside } from './paths.ts'

/** One recorded turn in a git repository: the `workspace/changes` event's sequence, its turn, and its snapshot tree ids. */
export interface TreeCheckpoint {
  seq: number
  turn: number
  before: string
  after: string
  /** The directory the turn worked in; older records, which lack it, mean the Session's first directory. */
  cwd?: string
}

/**
 * The content one file had before a turn outside a git repository changed it: the name of its kept copy, `null`
 * when the file did not exist, or `'oversized'` when it was larger than the capture cap and was not kept.
 */
export type FileBefore = string | null

/** One recorded turn outside a git repository: the files the file tools changed and their content before the turn. */
export interface FilesCheckpoint {
  seq: number
  turn: number
  kind: 'files'
  /** Slash-separated paths relative to the working directory, with their content before the turn. */
  files: { path: string; before: FileBefore }[]
  /** The directory the turn worked in; older records, which lack it, mean the Session's first directory. */
  cwd?: string
}

/** One recorded turn of a Session's checkpoint index. */
export type Checkpoint = TreeCheckpoint | FilesCheckpoint

/** The {@link FileBefore} of a file too large to keep. */
export const OVERSIZED_BEFORE = 'oversized'

/**
 * The directory holding one working directory's snapshot objects and checkpoint index, created on first use.
 * @param root - the checkpoint root, such as `checkpoints` in the Hack Dev Code home.
 * @param cwd - the Session's working directory.
 * @returns the absolute directory.
 */
export async function checkpointDir(root: string, cwd: string): Promise<string> {
  const key = createHash('sha256').update(cwd).digest('hex').slice(0, 24)
  const directory = join(root, key)
  await mkdir(join(directory, 'sessions'), { recursive: true })
  return directory
}

/** Session ids are file names here; anything else is refused rather than escaped. */
function indexFile(directory: string, sessionId: string): string {
  if (!/^[\w.-]+$/u.test(sessionId)) {
    throw /* plain-error: Invalid checkpoint session id; package has no dsh-error dependency. */ new Error(
      `unsupported session id for checkpoints: ${sessionId}`,
    )
  }
  return join(directory, 'sessions', `${sessionId}.jsonl`)
}

/**
 * Add one recorded turn to a Session's checkpoint index.
 * @param directory - from {@link checkpointDir}.
 * @param sessionId - the Session.
 * @param checkpoint - the turn's record.
 */
export async function appendCheckpoint(directory: string, sessionId: string, checkpoint: Checkpoint): Promise<void> {
  await appendFile(indexFile(directory, sessionId), `${JSON.stringify(checkpoint)}\n`, 'utf8')
}

/**
 * A Session's recorded turns in order. A damaged line is skipped: the index is a convenience, and the remaining
 * lines still describe their turns.
 * @param directory - from {@link checkpointDir}.
 * @param sessionId - the Session.
 * @returns the checkpoints, empty when none were recorded.
 */
export async function readCheckpoints(directory: string, sessionId: string): Promise<Checkpoint[]> {
  let text: string
  try {
    text = await readFile(indexFile(directory, sessionId), 'utf8')
  } catch {
    return []
  }
  const out: Checkpoint[] = []
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    let value: unknown
    try {
      value = JSON.parse(line)
    } catch {
      // Skip a damaged line.
      continue
    }
    const checkpoint = parseCheckpoint(value)
    if (checkpoint !== undefined) out.push(checkpoint)
  }
  return out
}

/** One index line as a checkpoint, or undefined for a line of neither shape. */
function parseCheckpoint(value: unknown): Checkpoint | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const line = value as Record<string, unknown>
  const { seq, turn } = line
  if (typeof seq !== 'number' || typeof turn !== 'number') return undefined
  const place = typeof line['cwd'] === 'string' ? { cwd: line['cwd'] } : {}
  if (line['kind'] === 'files') {
    if (!Array.isArray(line['files'])) return undefined
    const files: FilesCheckpoint['files'] = []
    for (const entry of line['files'] as unknown[]) {
      if (typeof entry !== 'object' || entry === null) return undefined
      const { path, before } = entry as Record<string, unknown>
      if (typeof path !== 'string' || !(before === null || typeof before === 'string')) return undefined
      files.push({ path, before })
    }
    return { seq, turn, kind: 'files', files, ...place }
  }
  const { before, after } = line
  return typeof before === 'string' && typeof after === 'string' ? { seq, turn, before, after, ...place } : undefined
}

/**
 * Give a Session the checkpoints of another one's turns up to a point, for a Session that continues that one's
 * conversation; the new index replaces any the Session had.
 * @param directory - from {@link checkpointDir}.
 * @param from - the Session whose turns are copied.
 * @param to - the Session that receives them.
 * @param throughTurn - the last turn copied.
 */
export async function copyCheckpoints(directory: string, from: string, to: string, throughTurn: number): Promise<void> {
  const kept = (await readCheckpoints(directory, from)).filter(checkpoint => checkpoint.turn <= throughTurn)
  await writeFile(indexFile(directory, to), kept.map(checkpoint => `${JSON.stringify(checkpoint)}\n`).join(''), 'utf8')
}

/** Whether a checkpoint records a turn outside a git repository. */
function isFiles(checkpoint: Checkpoint): checkpoint is FilesCheckpoint {
  return 'kind' in checkpoint
}

/**
 * The turns after a point by the directory they worked in, since a Session can move to another one.
 * @param checkpoints - the Session's recorded turns.
 * @param afterTurn - the last turn to keep.
 * @param first - the directory of records that name none.
 * @returns the later turns of each directory.
 */
export function laterByDirectory(checkpoints: readonly Checkpoint[], afterTurn: number, first: string): Map<string, Checkpoint[]> {
  const places = new Map<string, Checkpoint[]>()
  for (const checkpoint of checkpoints) {
    if (checkpoint.turn <= afterTurn) continue
    const place = checkpoint.cwd ?? first
    places.set(place, [...places.get(place) ?? [], checkpoint])
  }
  return places
}

/**
 * The snapshot that shows the workspace as it was right after a turn: the turn-start tree of the first later turn
 * recorded in a git repository. Turns are compared by number, since a turn's record can be appended just after its
 * end. Without a later record, no recorded turn changed files after that point.
 * @param checkpoints - the Session's recorded turns.
 * @param afterTurn - the last turn to keep; 0 undoes every recorded turn.
 * @returns the tree id, or undefined when there is nothing to undo.
 */
export function rewindTarget(checkpoints: readonly Checkpoint[], afterTurn: number): string | undefined {
  return checkpoints
    .filter((checkpoint): checkpoint is TreeCheckpoint => !isFiles(checkpoint) && checkpoint.turn > afterTurn)
    .sort((a, b) => a.seq - b.seq)[0]?.before
}

/**
 * The content each file changed outside a git repository had right after a turn: for every file a later recorded
 * turn changed, its content before the first of those turns.
 * @param checkpoints - the Session's recorded turns.
 * @param afterTurn - the last turn to keep; 0 undoes every recorded turn.
 * @returns the content to put back, by path relative to the working directory.
 */
export function rewindFiles(checkpoints: readonly Checkpoint[], afterTurn: number): Map<string, FileBefore> {
  const files = new Map<string, FileBefore>()
  const later = checkpoints.filter(isFiles).filter(checkpoint => checkpoint.turn > afterTurn).sort((a, b) => a.seq - b.seq)
  for (const checkpoint of later) {
    for (const file of checkpoint.files) if (!files.has(file.path)) files.set(file.path, file.before)
  }
  return files
}

/**
 * Keep a durable copy of a captured file in the checkpoint directory.
 * @param directory - from {@link checkpointDir}.
 * @param capturedFile - a content-addressed captured copy; its name is the content hash.
 * @returns the kept copy's name.
 */
export async function keepFileCopy(directory: string, capturedFile: string): Promise<string> {
  const name = basename(capturedFile)
  await mkdir(join(directory, 'files'), { recursive: true })
  try {
    // Copies are named by their content, so an existing copy already holds these bytes.
    await copyFile(capturedFile, join(directory, 'files', name), constants.COPYFILE_EXCL)
  } catch (error: unknown) {
    if ((error as { code?: unknown }).code !== 'EEXIST') throw error
  }
  return name
}

/** What putting files back outside a git repository changed. */
export interface FilesRestore {
  /** Paths written back, relative to the working directory. */
  restored: string[]
  /** Paths removed because they did not exist at that point. */
  removed: string[]
  /** Paths left as they are because their earlier content was too large to keep. */
  skipped: string[]
}

/**
 * Put files changed outside a git repository back to their kept content. A file that already holds that content is
 * left alone; a path that resolves outside the working directory is refused.
 * @param directory - from {@link checkpointDir}.
 * @param cwd - the canonical working directory the paths are relative to.
 * @param files - from {@link rewindFiles}.
 * @returns what changed.
 * @throws when a path leaves the working directory, a kept copy is missing, or a file cannot be written or removed.
 */
export async function restoreFiles(directory: string, cwd: string, files: ReadonlyMap<string, FileBefore>): Promise<FilesRestore> {
  const outcome: FilesRestore = { restored: [], removed: [], skipped: [] }
  const entries = [...files].sort(([a], [b]) => {
    if (a < b) return -1
    return a > b ? 1 : 0
  })
  for (const [path] of entries) {
    if (!isInside(cwd, resolve(cwd, path))) {
      throw /* plain-error: Path traversal guard on checkpoint restore; no dsh-error dependency. */ new Error(
        `refusing to put back "${path}": it is outside ${cwd}`,
      )
    }
  }
  for (const [path, before] of entries) {
    const absolute = resolve(cwd, path)
    if (before === OVERSIZED_BEFORE) {
      outcome.skipped.push(path)
      continue
    }
    const current = await currentContent(absolute)
    if (before === null) {
      if (current === undefined) continue
      await rm(absolute, { force: true })
      outcome.removed.push(path)
      continue
    }
    const kept = await readFile(join(directory, 'files', before))
    if (current?.equals(kept) === true) continue
    await mkdir(dirname(absolute), { recursive: true })
    await writeFile(absolute, kept)
    outcome.restored.push(path)
  }
  return outcome
}

/** A regular file's bytes, or undefined when nothing is there; anything else at the path is refused. */
async function currentContent(absolute: string): Promise<Buffer | undefined> {
  let info
  try {
    info = await lstat(absolute)
  } catch (error: unknown) {
    if ((error as { code?: unknown }).code === 'ENOENT') return undefined
    throw error
  }
  if (!info.isFile()) {
    throw /* plain-error: Non-regular file guard on checkpoint restore; no dsh-error dependency. */ new Error(
      `refusing to put back "${absolute}": it is no longer a regular file`,
    )
  }
  return readFile(absolute)
}
