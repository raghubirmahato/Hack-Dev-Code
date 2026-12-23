/**
 * Meaning without a running model: a table holds one direction for each piece of a word, and a text points where the
 * mean of its pieces points. Two texts that say the same in other words point the same way. The table is potion-base-8M
 * by minishlab (MIT), one byte for each of its numbers: 8 MB of memory, no graphics card, no download.
 * @module @hackdevcode/dsh-brain/meaning
 */

import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { BrainError } from './errors.ts'
import { contentWords } from './text.ts'

/** Longest word that is taken apart; a longer one is not a word. */
const MAX_WORD = 100
/** Pieces of a text that count; later ones change its direction little. */
const MAX_PIECES = 512

/** A table of meanings. */
export class Meaning {
  private constructor(
    private readonly vocabulary: ReadonlyMap<string, number>,
    private readonly table: Int8Array,
    private readonly lengths: Float32Array,
    /** Numbers in one direction. */
    readonly size: number,
  ) {}

  /**
   * Read a table: `MEAN`, the lengths of the two texts that follow, a JSON head, the pieces of words one per line, a
   * scale for each piece, and its direction in bytes.
   * @param path - the table; default the one that comes with this package.
   * @returns the table.
   */
  static async load(path: string = fileURLToPath(new URL('../assets/meaning.bin', import.meta.url))): Promise<Meaning> {
    const file = await readFile(path)
    if (file.toString('latin1', 0, 4) !== 'MEAN') throw new BrainError(`"${path}" is not a table of meanings`, 'BRAIN_DB_ERROR')
    const headEnd = 12 + file.readUInt32LE(4)
    const wordsEnd = headEnd + file.readUInt32LE(8)
    const { rows, size } = JSON.parse(file.toString('utf8', 12, headEnd)) as { rows: number; size: number }
    const words = file.toString('utf8', headEnd, wordsEnd).trimEnd().split('\n')
    const scales = new Float32Array(rows)
    for (let row = 0; row < rows; row += 1) scales[row] = file.readFloatLE(wordsEnd + row * 4)
    const table = new Int8Array(file.buffer, file.byteOffset + wordsEnd + rows * 4, rows * size)
    return new Meaning(new Map(words.map((word, row) => [word, row])), table, scales, size)
  }

  /** The pieces of a text that the table knows. */
  private pieces(text: string): number[] {
    const out: number[] = []
    const plain = text.toLowerCase().normalize('NFD').replace(/\p{Mn}+/gu, '')
    for (const [word] of plain.matchAll(/[\p{L}\p{N}]+|[^\s\p{L}\p{N}]/gu)) {
      if (out.length >= MAX_PIECES) break
      if (word.length > MAX_WORD) continue
      const parts: number[] = []
      let at = 0
      while (at < word.length) {
        let end = word.length
        let id: number | undefined
        while (end > at) {
          id = this.vocabulary.get((at === 0 ? '' : '##') + word.slice(at, end))
          if (id !== undefined) break
          end -= 1
        }
        if (id === undefined) break
        parts.push(id)
        at = end
      }
      if (at >= word.length) out.push(...parts)
    }
    return out
  }

  /**
   * How much a word says, from how rare it is in the language: the table gives a common word a short direction.
   * @param word - one word.
   * @returns the mean length of its pieces, 0 when the table does not know it.
   */
  telling(word: string): number {
    const pieces = this.pieces(word)
    let sum = 0
    for (const id of pieces) {
      let square = 0
      for (let i = id * this.size; i < (id + 1) * this.size; i += 1) square += (this.table[i] ?? 0) ** 2
      sum += Math.sqrt(square) * (this.lengths[id] ?? 0)
    }
    return pieces.length === 0 ? 0 : sum / pieces.length
  }

  /**
   * Where a text points.
   * @param text - a question or a passage.
   * @returns a direction of length 127 in bytes, or undefined when the table knows none of its words.
   */
  direction(text: string): Int8Array | undefined {
    const pieces = this.pieces(text)
    if (pieces.length === 0) return undefined
    const sum = new Float32Array(this.size)
    for (const id of pieces) {
      const scale = this.lengths[id] ?? 0
      const from = id * this.size
      for (let i = 0; i < this.size; i += 1) sum[i] = (sum[i] ?? 0) + (this.table[from + i] ?? 0) * scale
    }
    let length = 0
    for (const v of sum) length += v * v
    length = Math.sqrt(length)
    return length === 0 ? undefined : Int8Array.from(sum, v => Math.round(v / length * 127))
  }
}

/**
 * How alike two directions are.
 * @param a - one direction.
 * @param b - another of the same size.
 * @returns about 1 for the same meaning and 0 for unrelated ones.
 */
export function alike(a: Int8Array, b: Int8Array): number {
  let sum = 0
  for (let i = 0; i < a.length; i += 1) sum += (a[i] ?? 0) * (b[i] ?? 0)
  return sum / (127 * 127)
}

/** Words less alike than this are different things. */
export const UNLIKE = 0.35
/** Texts whose words are kept, so that asking again costs nothing. */
const MAX_KEPT = 8000

/**
 * Judge short texts such as lessons by their meaning: as a whole and word by word, where a word is also answered by one
 * that means the same.
 * @param table - the table of meanings.
 * @returns a reader that remembers the texts it has seen.
 */
export function meaningReader(table: Meaning): { nearness: (question: string, texts: readonly string[]) => number[] } {
  const words = new Map<string, Int8Array | undefined>()
  const direction = (word: string): Int8Array | undefined => {
    if (!words.has(word)) words.set(word, table.direction(word))
    return words.get(word)
  }
  const kept = new Map<string, { whole: Int8Array | undefined; own: { word: string; to: Int8Array }[] }>()
  const read = (text: string): { whole: Int8Array | undefined; own: { word: string; to: Int8Array }[] } => {
    let known = kept.get(text)
    if (known === undefined) {
      const own = contentWords(text).flatMap((word) => {
        const to = direction(word)
        return to === undefined ? [] : [{ word, to }]
      })
      known = { whole: table.direction(own.map(({ word }) => word).join(' ')), own }
      if (kept.size >= MAX_KEPT) kept.clear()
      kept.set(text, known)
    }
    return known
  }
  return {
    nearness: (question, texts) => {
      const asked = read(question)
      if (asked.whole === undefined) return texts.map(() => 0)
      const to = asked.whole
      const all = texts.map(read)
      const users = (word: string): number => all.filter(({ own }) => own.some(one => one.word === word)).length
      // Rare here and rare in the language: a handful of lessons alone cannot tell which words matter.
      const weights = asked.own.map(({ word }) => (1 + Math.log(1 + texts.length / (1 + users(word)))) * table.telling(word))
      const total = weights.reduce((sum, weight) => sum + weight, 0) || 1
      return all.map(({ whole, own }) => {
        if (whole === undefined) return 0
        const single = asked.own.reduce((sum, one, i) => {
          let most = UNLIKE
          for (const other of own) most = Math.max(most, alike(one.to, other.to))
          return sum + (weights[i] ?? 0) * (most - UNLIKE) / (1 - UNLIKE)
        }, 0) / total
        return Math.max(0, Math.min(1, (alike(to, whole) + single) / 2 * 1.4))
      })
    },
  }
}
