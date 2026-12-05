/**
 * Whole-log text for readers outside the backend, such as a cleanup that needs to know which stored objects a
 * Session still names. It decodes every frame of a compressed log, which Node's one-shot and streaming Zstandard
 * decoders stop short of.
 * @module @hackdevcode/dsh-session-persistence-jsonl/log-text
 */

import { readFile } from 'node:fs/promises'
import { createZstdFrameDecoder, decompressZstdPrefix, scanZstdFrames } from './zstd.ts'

/**
 * Read the full text of one Session log file, plain JSONL or Zstandard-compressed.
 * @param path - a `.jsonl` or `.jsonl.zstd` log file.
 * @returns the log's JSONL text, including what an interrupted final frame holds.
 * @throws when the file cannot be read or a complete frame is corrupt.
 */
export async function readSessionLogText(path: string): Promise<string> {
  const bytes = await readFile(path)
  if (!/\.zstd?$/u.test(path)) return bytes.toString('utf8')
  const { frames, tornStart } = scanZstdFrames(bytes)
  const parts: string[] = []
  const decoder = createZstdFrameDecoder()
  try {
    for (const plaintext of decoder.decode(bytes, frames)) parts.push(plaintext.toString('utf8'))
  } finally {
    decoder.close()
  }
  // A reader that only needs to know what the log names keeps the readable part of an interrupted write too.
  if (tornStart !== undefined) parts.push((await decompressZstdPrefix(bytes.subarray(tornStart))).toString('utf8'))
  return parts.join('')
}
