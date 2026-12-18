/**
 * Host owner of the `credentials` Remote namespace: the reference half of
 * `ctx.credentials` as a browser configuration page reads and writes it.
 *
 * @module @hackdevcode/dsh-api-settings-controller/src/credentials.ts
 */

import { Context } from '@hackdevcode/cordis'
import { credentialRef, editCredentialEntries } from '@hackdevcode/dsh-credentials'
import type { CredentialProvider } from '@hackdevcode/dsh-credentials'
import type { CredentialInfo } from '@hackdevcode/dsh-credentials/types'
import { Remote, RemoteError, TypertRemoteService } from '@hackdevcode/dsh-typert-protocol'
import { z } from 'zod'

/**
 * Fan-out bound on one remote `describe` batch. A settings page asks about the
 * references its own rows name, so this is far above any real page and still
 * keeps one authenticated request from starting unbounded provider work.
 */
const MAX_DESCRIBE_REFS = 64

const credentialRefSchema = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
const describeRequestSchema = z.object({
  refs: z.array(credentialRefSchema).max(MAX_DESCRIBE_REFS),
})
const setRequestSchema = z.object({ ref: credentialRefSchema, value: z.string().min(1) })
const unsetRequestSchema = z.object({ ref: credentialRefSchema })
/** Bound on one key edit; far above any key list a person keeps for one platform. */
const MAX_KEY_ENTRIES = 256
const editKeysRequestSchema = z.object({
  ref: credentialRefSchema,
  remove: z.array(z.number().int().min(0)).max(MAX_KEY_ENTRIES),
  add: z.string(),
  expectedCount: z.number().int().min(0).max(MAX_KEY_ENTRIES),
}).refine(request => request.remove.length > 0 || request.add.trim().length > 0, { message: 'an edit removes or adds at least one key' })

/** Parse the domain constraints that are more specific than generated TypeScript codecs. */
function parseRequest<T>(method: string, schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) {
    throw new RemoteError('gateway/bad-request', `invalid payload for ${method}`, { issues: parsed.error.issues })
  }
  return parsed.data
}

/**
 * Copy exactly the fields {@link CredentialInfo} declares. The Gateway returns
 * a business result without decoding it, so a provider whose `describe` carried
 * extra enumerable properties would otherwise serialize them to the caller.
 * @param info - the provider's answer for one reference.
 * @returns the same facts with nothing else attached.
 */
function projectCredentialInfo(info: CredentialInfo): CredentialInfo {
  return {
    configured: info.configured,
    ...info.source === undefined ? {} : { source: info.source },
    writable: info.writable,
    ...info.masked === undefined ? {} : { masked: info.masked },
    ...info.maskedEntries === undefined ? {} : { maskedEntries: [...info.maskedEntries] },
  }
}

declare module '@hackdevcode/cordis' {
  interface Context {
    /** Host owner of the `credentials` Remote namespace. */
    credentialsController: CredentialsController
  }
}

/**
 * Host service backing the generated `ctx.remote.credentials` namespace. It
 * carries every wire obligation the credential seam itself does not: the batch
 * fan-out bound, the field-by-field view projection, the reference-grammar
 * guard, and the refusal mapping. Full secret values cross in one direction only —
 * no method here returns one.
 */
export class CredentialsController extends TypertRemoteService {
  /** @param ctx - Host context where a credential provider may be mounted. */
  constructor(ctx: Context) {
    super(ctx, 'credentialsController', { namespace: 'credentials' })
  }

  /**
   * Describe several references for one configuration surface. Batched because
   * a settings page describes every reference its rows name at once, and one
   * round trip keeps those rows from settling separately.
   * @param refs - reference names, at most {@link MAX_DESCRIBE_REFS}; a name outside the grammar
   *   rejects the whole call as `gateway/bad-request`.
   * @returns one view per requested name, keyed by that name.
   * @throws RemoteError when the request is invalid or no credential provider is mounted.
   */
  @Remote
  async describe(refs: string[]): Promise<Record<string, CredentialInfo>> {
    const request = parseRequest('credentials.describe', describeRequestSchema, { refs })
    const branded = request.refs.map(ref => [ref, credentialRef(ref)] as const)
    const credentials = this.provider()
    const entries = await Promise.all(branded.map(async ([ref, key]) =>
      [ref, projectCredentialInfo(await credentials.describe(key))] as const))
    return Object.fromEntries(entries)
  }

  /**
   * Store one value from a configuration surface. The value crosses the wire in
   * this direction only: no read path returns it.
   * @param ref - reference name to store under.
   * @param value - the non-empty secret value.
   * @throws RemoteError when the request is invalid, no provider is mounted, or the provider refuses the write.
   */
  @Remote
  async set(ref: string, value: string): Promise<void> {
    const request = parseRequest('credentials.set', setRequestSchema, { ref, value })
    const branded = credentialRef(request.ref)
    const credentials = this.provider()
    await this.write(request.ref, () => credentials.set(branded, request.value))
  }

  /**
   * Edit the keys stored under one reference without the page ever holding them: drop keys by position and append
   * new ones, so a person adds a key to the rotation, or retires one, without typing the others again. Removing the
   * last key removes the reference.
   * @param ref - reference name the keys are stored under.
   * @param remove - zero-based positions of stored keys to drop, as {@link describe} listed them.
   * @param add - new keys, separated by commas; a key already stored is not added twice.
   * @param expectedCount - how many keys the page listed; any other count refuses the edit, since positions would
   *   then name different keys.
   * @throws RemoteError when the request is invalid, no provider is mounted, the stored keys changed since the page
   *   described them, or the provider refuses the write.
   */
  @Remote
  async editKeys(ref: string, remove: number[], add: string, expectedCount: number): Promise<void> {
    const request = parseRequest('credentials.editKeys', editKeysRequestSchema, { ref, remove, add, expectedCount })
    const branded = credentialRef(request.ref)
    const credentials = this.provider()
    await this.write(request.ref, async () => {
      const stored = await credentials.resolve(branded)
      const next = editCredentialEntries(stored?.value, request.remove, request.add, request.expectedCount)
      if (next === undefined) {
        throw /* plain-error: Caught by this.write() and wrapped in RemoteError('credential/rejected'). */ new Error(
          `the keys saved for ${request.ref} changed since this page listed them; reopen the provider and edit them again`,
        )
      }
      await (next.length === 0 ? credentials.unset(branded) : credentials.set(branded, next))
    })
  }

  /**
   * Remove one reference from a configuration surface.
   * @param ref - reference name to remove.
   * @throws RemoteError when the request is invalid, no provider is mounted, or the provider refuses the write.
   */
  @Remote
  async unset(ref: string): Promise<void> {
    const request = parseRequest('credentials.unset', unsetRequestSchema, { ref })
    const branded = credentialRef(request.ref)
    const credentials = this.provider()
    await this.write(request.ref, () => credentials.unset(branded))
  }

  /** Resolve the optional provider or report how to supply it. */
  private provider(): CredentialProvider {
    const credentials = this.ctx.get('credentials')
    if (credentials === undefined) {
      throw new RemoteError(
        'gateway/internal',
        'credentials service is absent: this deployment does not mount a credential provider (e.g. @hackdevcode/dsh-credentials-local) in its composition',
        {},
      )
    }
    return credentials
  }

  /**
   * Run one remote write and report every refusal as `credential/rejected`
   * carrying the seam's own message: a provider refusal, such as a stored
   * document that no longer parses, is what a settings page must show
   * verbatim. Callers brand the reference before entering, so a name outside
   * the grammar never reaches this path and fails the same way it does on the
   * read side. The details name only the reference, so no failure path can
   * carry the value back out.
   */
  private async write(ref: string, write: () => Promise<void>): Promise<void> {
    try {
      await write()
    } catch (error: unknown) {
      throw new RemoteError(
        'credential/rejected',
        error instanceof Error ? error.message : String(error),
        { ref },
        { cause: error },
      )
    }
  }
}

export default CredentialsController
