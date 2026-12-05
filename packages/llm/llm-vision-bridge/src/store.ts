/**
 * Durable image descriptions: each vision model description is kept in a file named by the image's content id and the
 * description prompt, so a restarted host sends the same text for the same image and the text-only provider's prompt
 * cache keeps hitting. The images models were shown are kept beside them, so their handles still work after a restart.
 * @module @hackdevcode/dsh-llm-vision-bridge/store
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AttachmentId, ImageAttachmentRef } from '@hackdevcode/dsh-attachment'

/** Keeps image descriptions across restarts. */
export interface DescriptionStore {
  /**
   * The kept description of an image.
   * @param attachmentId - the image's content-addressed attachment id.
   * @returns the description, or undefined when none is kept.
   */
  read(attachmentId: string): Promise<string | undefined>
  /**
   * Keep a description.
   * @param attachmentId - the image's content-addressed attachment id.
   * @param text - the description.
   */
  write(attachmentId: string, text: string): Promise<void>
  /**
   * The images models were shown, kept so a text-only model can still name one after a restart.
   * @returns the kept images, oldest first; empty when none are kept.
   */
  readSeen?(): Promise<ImageAttachmentRef[]>
  /**
   * Keep the images models were shown, replacing the kept list.
   * @param images - the images, oldest first.
   */
  writeSeen?(images: readonly ImageAttachmentRef[]): Promise<void>
}

/** File, beside the descriptions, that keeps the images models were shown. */
const SEEN_FILE = 'seen-images.json'

/** A kept image reference, checked field by field because the file may come from an older or damaged write. */
function readImageRef(value: unknown): ImageAttachmentRef | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const ref = value as Partial<Record<keyof ImageAttachmentRef, unknown>>
  if (typeof ref.attachmentId !== 'string' || !/^sha256:[0-9a-f]{64}$/u.test(ref.attachmentId)) return undefined
  if (ref.mediaType !== 'image/png' && ref.mediaType !== 'image/jpeg' && ref.mediaType !== 'image/webp' && ref.mediaType !== 'image/gif') return undefined
  for (const field of [ref.bytes, ref.width, ref.height]) {
    if (typeof field !== 'number' || !Number.isInteger(field) || field < 0) return undefined
  }
  return {
    attachmentId: ref.attachmentId as AttachmentId,
    mediaType: ref.mediaType,
    bytes: ref.bytes as number,
    width: ref.width as number,
    height: ref.height as number,
  }
}

/** What one kept file holds. */
interface StoredDescription {
  attachmentId: string
  prompt: string
  text: string
}

/** Descriptions kept as one small JSON file each in a directory. */
export class FileDescriptionStore implements DescriptionStore {
  private readonly promptVersion: string

  /**
   * @param directory - where the files go; created on the first write.
   * @param prompt - the description prompt; a changed prompt starts a fresh set of descriptions.
   */
  constructor(private readonly directory: string, prompt: string) {
    this.promptVersion = createHash('sha256').update(prompt).digest('hex').slice(0, 16)
  }

  async read(attachmentId: string): Promise<string | undefined> {
    let content: string
    try {
      content = await readFile(this.file(attachmentId), 'utf8')
    } catch (error: unknown) {
      if ((error as { code?: unknown }).code === 'ENOENT') return undefined
      throw error
    }
    let value: Partial<StoredDescription>
    try {
      value = JSON.parse(content) as Partial<StoredDescription>
    } catch {
      // A damaged file is treated as absent and is replaced by the next description.
      return undefined
    }
    return value.attachmentId === attachmentId && value.prompt === this.promptVersion && typeof value.text === 'string' && value.text !== ''
      ? value.text
      : undefined
  }

  async write(attachmentId: string, text: string): Promise<void> {
    const value: StoredDescription = { attachmentId, prompt: this.promptVersion, text }
    await this.replace(this.file(attachmentId), JSON.stringify(value))
  }

  async readSeen(): Promise<ImageAttachmentRef[]> {
    let content: string
    try {
      content = await readFile(join(this.directory, SEEN_FILE), 'utf8')
    } catch (error: unknown) {
      if ((error as { code?: unknown }).code === 'ENOENT') return []
      throw error
    }
    let value: unknown
    try {
      value = JSON.parse(content)
    } catch {
      // A damaged list is treated as empty and is replaced by the next image shown.
      return []
    }
    if (!Array.isArray(value)) return []
    return value.map(readImageRef).filter(ref => ref !== undefined)
  }

  async writeSeen(images: readonly ImageAttachmentRef[]): Promise<void> {
    // Display names are left out: they can carry a user's file names, and lookup needs only the stored image.
    const refs = images.map(({ attachmentId, mediaType, bytes, width, height }) => ({ attachmentId, mediaType, bytes, width, height }))
    await this.replace(join(this.directory, SEEN_FILE), JSON.stringify(refs))
  }

  /** Write a file whole: the rename replaces it at once, so a reader never sees half of it. */
  private async replace(file: string, content: string): Promise<void> {
    await mkdir(this.directory, { recursive: true })
    const temporary = `${file}.${process.pid}.${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 8)}.tmp`
    await writeFile(temporary, content, 'utf8')
    try {
      await rename(temporary, file)
    } catch (error: unknown) {
      await rm(temporary, { force: true })
      throw error
    }
  }

  private file(attachmentId: string): string {
    const name = createHash('sha256').update(`${attachmentId}\n${this.promptVersion}`).digest('hex').slice(0, 40)
    return join(this.directory, `${name}.json`)
  }
}
