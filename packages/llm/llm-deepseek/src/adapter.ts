/** Direct Messages transport with one cancellable lifecycle per model request. */

import {
  attributionHeaders, LlmAdapter, LlmError, redactErrorCause, redactSecrets, secretHeaderValues, waitForKey,
} from '@hackdevcode/dsh-llm'
import type { GenerateOptions, ImageAttachmentAccessResolver, PreparedAdapterCall, StreamChunk } from '@hackdevcode/dsh-llm'
import type { DeepSeekLlmApiJson } from '@hackdevcode/dsh-deepseek-llm-api-extensions'
import { idleWatchdog, timeoutOf } from '@hackdevcode/dsh-timeout'
import { STREAM_STALL_TIMEOUT_MS } from './defaults.ts'
import { modelInfo } from './model-info.ts'
import type { DeepSeekAdapterOptions, DeepSeekConnectionOptions as Connection, DeepSeekRequestAuth } from './types.ts'
import { DeepSeekFileStore } from './file-store.ts'
import { MESSAGES_FILES_BETA, MESSAGES_TOOL_CHANGES_BETA, messagesApiRoot } from './messages-api.ts'
import { FileResolutionFailure, RequestFiles } from './request-files.ts'
import { prepareRequestExtensions } from './request-extensions.ts'
import { imagePricing, inlineImages, prepareFileIds, prepareImages } from './images.ts'
import { serialize } from './serialize.ts'
import { parseSse } from './sse.ts'
import { translate } from './translate.ts'
import { providerError, providerErrorDetail, responseIdentity } from './transport.ts'
import type { ResponseIdentity } from './transport.ts'
import type { ImageAttachmentRef } from '@hackdevcode/dsh-attachment'
import { resolveRequestImageTarget } from './request-pricing.ts'

/** Failure codes after which another stored key may be tried, mid-stream included. */
const MIDSTREAM_REFUSALS: ReadonlySet<string> = new Set(['AUTH', 'QUOTA', 'RATE_LIMIT'])

/** The HTTP response one model request is reading; a failure while reading it reports its identifiers. */
interface ResponseInFlight {
  identity: ResponseIdentity
}

/** DeepSeek provider using Messages content and native thinking replay. */
export class DeepSeekAdapter<C extends Connection = Connection> extends LlmAdapter {
  private readonly files: DeepSeekFileStore
  private readonly imageAccess: ImageAttachmentAccessResolver = (ref) => {
    const attachments = this.dependencies.resolveAttachments?.()
    return attachments === undefined ? undefined : this.dependencies.resolveImageAccess?.(attachments, ref)
  }

  constructor(private readonly dependencies: DeepSeekAdapterOptions<C>) {
    super()
    this.files = dependencies.resolveFiles?.() ?? new DeepSeekFileStore()
  }

  override providerInfo(provider: string) { return { id: provider, name: this.dependencies.providerName ?? 'DeepSeek' } }
  override providerRetryPolicy(_provider: string) { return this.dependencies.options().retryPolicy }
  override async listModels(provider: string) {
    return this.dependencies.discoverModels?.(provider) ?? []
  }
  override async resolveModel(provider: string, model: string, signal?: AbortSignal) {
    return modelInfo(await this.connection(signal), provider, model)
  }
  override imageRequestPricing(_provider: string, model: string) {
    return imagePricing(this.dependencies.options(), model, this.imageAccess)
  }
  override imageRequestTarget(_provider: string, model: string, image: ImageAttachmentRef) {
    const entry = this.dependencies.options().models.find(entry => entry.id === model)
    if (entry === undefined) throw new LlmError(`DeepSeek model "${model}" has no declared image projection`, 'UNKNOWN_MODEL')
    return resolveRequestImageTarget(entry, image)
  }
  override async prepareCall(provider: string, model: string, signal?: AbortSignal): Promise<PreparedAdapterCall> {
    const connection = await this.connection(signal)
    this.dependencies.admit?.(connection, model)
    return { model: modelInfo(connection, provider, model), stream: options => this.generate(options, connection) }
  }
  stream(options: GenerateOptions<string>): AsyncIterable<StreamChunk> {
    const connection = this.dependencies.options()
    this.dependencies.admit?.(connection, options.model)
    return this.generate(options, connection)
  }

  private connection(signal: AbortSignal | undefined): Promise<C> {
    return this.dependencies.connect?.(signal) ?? Promise.resolve(this.dependencies.options())
  }

  private missingCredential(connection: C, provider: string): LlmError {
    return this.dependencies.missingCredential?.(connection, provider)
      ?? new LlmError(`llm-deepseek: no credential for provider route "${provider}"`, 'MISSING_CREDENTIAL')
  }

  private async * generate(options: GenerateOptions<string>, connection: C): AsyncGenerator<StreamChunk> {
    const consumer = new AbortController()
    const signal = options.signal === undefined ? consumer.signal : AbortSignal.any([consumer.signal, options.signal])
    using watchdog = idleWatchdog(signal, connection.streamIdleTimeoutMs, 'MESSAGES_IDLE')
    const reading: ResponseInFlight = { identity: {} }
    const iterator = this.request(options, connection, watchdog.signal, () => { watchdog.pulse() }, reading)
    try {
      while (true) {
        const next = await watchdog.next(iterator)
        if (next.done) return
        // Before the first token the request may wait its turn at the provider; after it, silence means it is gone.
        watchdog.tighten(STREAM_STALL_TIMEOUT_MS)
        yield next.value
      }
    } catch (error) {
      const { identity } = reading
      const facts = { cause: redactErrorCause(error), ...identity }
      if (timeoutOf(watchdog.signal, 'MESSAGES_IDLE') !== undefined) throw new LlmError('DeepSeek Messages stream idle timeout', 'TIMEOUT', facts)
      if (options.signal?.aborted) throw new LlmError('DeepSeek Messages request aborted', 'ABORTED', facts)
      if (!(error instanceof LlmError)) throw new LlmError('DeepSeek Messages transport failed', 'TRANSPORT', facts)
      const failure = { ...identity, ...error.failure }
      if (failure.requestId === error.failure.requestId && failure.traceId === error.failure.traceId) throw error
      throw LlmError.fromFailure(failure, { cause: redactErrorCause(error) })
    } finally {
      consumer.abort()
      // The abort above owns the socket teardown. A demand the deadline abandoned
      // can stay pending forever, and this generator queues its own return behind
      // that demand, so awaiting the drain would re-hang the settled outcome.
      /* v8 ignore next -- the detached drain only rejects while unwinding an abandoned request. */
      void iterator.return(undefined).catch(() => {})
    }
  }

  private async * request(
    options: GenerateOptions<string>, connection: C, signal: AbortSignal, activity: () => void, reading: ResponseInFlight,
  ): AsyncGenerator<StreamChunk> {
    signal.throwIfAborted()
    const { messages, versions } = await prepareImages(
      options.messages, connection, options.model, this.dependencies.resolveAttachments?.(), this.imageAccess, signal,
    )
    const resolved = await this.dependencies.resolveAuth(connection, connection.baseURL, { sessionId: options.sessionId })
    if (resolved === undefined) throw this.missingCredential(connection, options.provider)
    // A refused key may be swapped for another one stored under the same credential, for the same request.
    let auth: DeepSeekRequestAuth = resolved
    // The request ends with its credential: a withdrawal closes the upstream response as the caller's cancellation does.
    const live = auth.revoked === undefined ? signal : AbortSignal.any([signal, auth.revoked])
    try {
      const files = new RequestFiles(this.files, {
        baseURL: connection.baseURL, headers: auth.headers, credentialHeaders: auth.credentialHeaders,
      },
      connection.filePolicy, live, activity)
      let inline = false
      while (true) {
        live.throwIfAborted()
        files.beginAttempt()
        let fileIds: Awaited<ReturnType<typeof prepareFileIds>> | undefined
        if (!inline) {
          try {
            fileIds = await prepareFileIds(messages, versions, files)
          } catch (error) {
            if (!(error instanceof FileResolutionFailure)) throw error
            inline = true
            continue
          }
        }
        const history = inline ? inlineImages(messages, versions, connection) : messages
        const body = serialize(options, connection, history, versions, this.imageAccess, (reason) => {
          this.dependencies.onReplayDegrade?.({ provider: options.provider, model: options.model, reason })
        }, fileIds)
        const messagesURL = `${messagesApiRoot(connection.baseURL)}/messages`
        const requestIdentity = {
          signal: live,
          ...options.sessionId === undefined ? {} : { sessionId: String(options.sessionId) },
          ...options.purpose === undefined ? {} : { purpose: options.purpose },
        }
        const extensions = await prepareRequestExtensions(
          body as Readonly<Record<string, DeepSeekLlmApiJson>>, { ...requestIdentity, hostname: new URL(messagesURL).hostname },
          this.dependencies.prepareExtensions, (fields, error) => {
            this.dependencies.onExtensionsOmitted?.({ provider: options.provider, model: options.model, fields, error })
          }, (error) => {
            this.dependencies.onExtensionsUnaccepted?.({ provider: options.provider, model: options.model, error })
          },
        )
        live.throwIfAborted()
        const betas = [
          ...fileIds !== undefined && fileIds.size > 0 ? [MESSAGES_FILES_BETA] : [],
          ...body.messages.some(message => message.content.some(block => block.type === 'tool_addition' || block.type === 'tool_removal'))
            ? [MESSAGES_TOOL_CHANGES_BETA]
            : [],
        ]
        // Every stored key is resting: wait for the first to recover rather than spend the request on a refusal.
        if (auth.readyInMs !== undefined && auth.readyInMs > 0) {
          await waitForKey(auth.readyInMs, signal)
          signal.throwIfAborted()
        }
        const response = await fetch(messagesURL, {
          method: 'POST', signal: live, body: extensions.payload, redirect: 'error',
          headers: {
            ...attributionHeaders(),
            'content-type': 'application/json', 'accept': 'text/event-stream',
            'anthropic-version': '2023-06-01',
            ...betas.length === 0 ? {} : { 'anthropic-beta': betas.join(',') },
            'x-hack-dev-code-user-id': this.dependencies.resolveUserId(),
            ...options.sessionId === undefined ? {} : { 'x-hack-dev-code-session-id': String(options.sessionId) },
            ...this.dependencies.resolveHeaders?.(requestIdentity),
            ...auth.headers,
            ...requestIdentity.purpose === 'compaction' ? { 'x-hack-dev-code-compact': '1' } : {},
          },
        })
        const identity = responseIdentity(response.headers)
        reading.identity = identity
        if (!response.ok) {
          const text = await response.text()
          let raw: unknown
          try { raw = JSON.parse(text) } catch (_nonJsonGatewayError) {
            // HTTP status is authoritative when a gateway does not return JSON.
          }
          const detail = providerErrorDetail(raw)
          // Files recovery and the request that replaces this one read no Messages response.
          reading.identity = {}
          if (await files.retry(detail)) continue
          reading.identity = identity
          const secrets = secretHeaderValues(auth.headers)
          const failure = providerError(raw, response.status, response.headers, secrets)
          // A refused credential is swapped for the next one and the same request is sent again,
          // so a rate limit never costs the conversation its position. Uploaded file ids belong to
          // the refused credential, so the retry carries images inline.
          const next = await auth.rotate?.({
            status: response.status,
            ...failure.failure.providerRetryAfterMs === undefined ? {} : { retryAfterMs: failure.failure.providerRetryAfterMs },
          })
          if (next !== undefined) {
            auth = next
            inline = true
            continue
          }
          const message = files.errorMessage(response.status, failure.message, detail)
          throw LlmError.fromFailure(
            { ...failure.failure, message: redactSecrets(message, secrets) },
            { cause: redactErrorCause(new Error(text), secrets) },
          )
        }
        await extensions.accept()
        if (response.body === null) throw new LlmError('DeepSeek Messages returned no response body', 'EMPTY_RESPONSE')
        try {
          const secrets = secretHeaderValues(auth.headers)
          yield* translate(parseSse(response.body, activity, secrets), options.model, identity, secrets)
        } catch (error) {
          // A refusal that arrives after output began cannot be resent in place. Rest the key so the next
          // attempt of this step takes another one, and report it as retryable so that attempt happens.
          if (error instanceof LlmError && MIDSTREAM_REFUSALS.has(error.code) && auth.rotate !== undefined) {
            let fallbackStatus = 429
            if (error.code === 'QUOTA') fallbackStatus = 402
            else if (error.code === 'AUTH') fallbackStatus = 401
            const status = error.failure.status ?? fallbackStatus
            const next = await auth.rotate({
              status,
              ...error.failure.providerRetryAfterMs === undefined ? {} : { retryAfterMs: error.failure.providerRetryAfterMs },
            })
            // The wait hint belonged to the refused key, so it is dropped: another key can go at once.
            if (next !== undefined) {
              throw new LlmError(error.message, 'RATE_LIMIT', { status, cause: error })
            }
          }
          throw error
        }
        return
      }
    } catch (error) {
      if (auth.onRequestError !== undefined) {
        let mapped: unknown
        try { mapped = await auth.onRequestError(error) }
        catch (_credentialUpdateFailed) { throw error }
        throw mapped
      }
      throw error
    }
  }
}
