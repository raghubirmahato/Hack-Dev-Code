/**
 * Durable image descriptions: each vision model description is kept in a file named by the image's content id and the
 * description prompt, so a restarted host sends the same text for the same image and the text-only provider's prompt
 * cache keeps hitting.
 * @module @hackdevcode/dsh-llm-vision-bridge/store
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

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
    await mkdir(this.directory, { recursive: true })
    const file = this.file(attachmentId)
    const temporary = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`
    const value: StoredDescription = { attachmentId, prompt: this.promptVersion, text }
    await writeFile(temporary, JSON.stringify(value), 'utf8')
    try {
      // The rename replaces the file whole, so a reader never sees half a description.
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
