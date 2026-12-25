/**
 * Guard for consumers that read a file as text and store the edited text again.
 * @module @hackdevcode/dsh-fs/utf16
 */

import { FsError } from './types.ts'
import type { FsInfo, FsTarget } from './types.ts'
import type { FileSystem } from './index.ts'

/**
 * Refuse to rewrite a file that `readText` decoded from UTF-16. Text writes store UTF-8, so storing an edit of such a
 * file would change its encoding without anyone asking for it.
 * @param files - the filesystem the text came from.
 * @param target - the file.
 * @param info - its stat result from before the read.
 * @param text - what `readText` returned, unchanged.
 * @param verb - the operation shown in the diagnostic, such as `patch`.
 * @param signal - aborts the byte read.
 * @throws FsError `FS_NOT_TEXT` for a file stored as UTF-16.
 */
export async function refuseUtf16Rewrite(
  files: Pick<FileSystem, 'readBytes'>, target: FsTarget, info: FsInfo, text: string, verb: string, signal?: AbortSignal,
): Promise<void> {
  // UTF-16 stores two bytes for each code unit plus the mark, so any other size needs no second read.
  if (info.size !== text.length * 2 + 2) return
  const [first, second] = await files.readBytes(target, signal, info.size)
  if ((first === 0xFF && second === 0xFE) || (first === 0xFE && second === 0xFF)) {
    throw new FsError(`cannot ${verb} "${target.displayPath}": UTF-16 text; convert it to UTF-8 first`, 'FS_NOT_TEXT')
  }
}
