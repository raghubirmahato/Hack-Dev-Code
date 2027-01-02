/** Fire-and-forget webhook rule registry and Workspace-backed Session runtime. */

import { Context, Service } from '@hackdevcode/cordis'
import { randomUUID } from 'node:crypto'
import type { AgentHandle } from '@hackdevcode/dsh-agent'
import { brandString } from '@hackdevcode/dsh-brand'
import { errorChain } from '@hackdevcode/dsh-llm'
import type { SessionId } from '@hackdevcode/dsh-session'
import { deepFreeze, snapshotJsonValue } from '@hackdevcode/dsh-util-values'
import type { WebhookRuleId } from './brand.ts'
import { join } from 'node:path'
import { resolveDshHome } from '@hackdevcode/dsh-home-paths'
import { DeliveryJournal, deliveryKey, MAX_REPLAYS } from './journal.ts'
import { createWebhookSession } from './session.ts'
import type { VerifiedWebhookDelivery, WebhookRule, WebhookSessionRequest } from './types.ts'

export * from './brand.ts'
export type * from './types.ts'

declare module '@hackdevcode/cordis' {
  interface Context {
    webhookRuntime: WebhookRuntime
  }
}

/** Internal type erasure after public generic registration validates the provider kind. */
interface AnyWebhookRule {
  readonly id: WebhookRuleId
  readonly kind: string
  run(
    delivery: Readonly<VerifiedWebhookDelivery>,
    signal: AbortSignal,
  ): WebhookSessionRequest | null | Promise<WebhookSessionRequest | null>
}

/** One effect-owned rule registration and the invocations that currently use it. */
interface RuleRegistration {
  readonly rule: AnyWebhookRule
  readonly controller: AbortController
  readonly active: Set<Promise<void>>
  closing: boolean
  disposal?: Promise<void>
}

/** Validate and detach one delivery before sharing it across arbitrary rules. */
function snapshotDelivery(delivery: VerifiedWebhookDelivery): VerifiedWebhookDelivery {
  if (typeof delivery.kind !== 'string' || delivery.kind.trim() === '') {
    throw new TypeError('webhook delivery kind must be a non-empty string')
  }
  if (typeof delivery.source !== 'string' || delivery.source.trim() === '') {
    throw new TypeError('webhook delivery source must be a non-empty string')
  }
  if (typeof delivery.deliveryId !== 'string' || delivery.deliveryId.trim() === '') {
    throw new TypeError('webhook delivery id must be a non-empty string')
  }
  if (!Number.isSafeInteger(delivery.receivedAt) || delivery.receivedAt < 0) {
    throw new TypeError('webhook delivery receivedAt must be a non-negative safe integer')
  }
  const snapshot = snapshotJsonValue(delivery)
  if (snapshot === undefined) throw new TypeError('webhook delivery must be lossless JSON')
  return deepFreeze(snapshot)
}

/** Delivery journal settings of the webhook runtime. */
export interface WebhookRuntimeConfig {
  /** Journal file; defaults to `<DSH_HOME>/webhook/deliveries.json`. */
  readonly journalPath?: string
  /** False keeps no journal: deliveries are then neither deduplicated nor replayed after a restart. */
  readonly journal?: boolean
}

/** Fire-and-forget rule runtime. Session creation is the only built-in action. */
export class WebhookRuntime extends Service {
  static inject = [
    'agents',
    'agentDefaultModel',
    'agentPresets',
    'permissionPresets',
    'sessionTitle',
    'workspaceRegistry',
  ]

  private readonly rules = new Map<WebhookRuleId, RuleRegistration>()
  /**
   * Every Agent this runtime created, keyed by Session, resolved or still being
   * created. A permanent deletion disposes them, which closes their write
   * handles so the deletion can take each Session's lock.
   */
  private readonly created = new Map<SessionId, Promise<AgentHandle>>()
  private readonly selfCtx: Context
  private closing = false
  /** Deliveries in progress and recently handled; absent when the runtime keeps no journal. */
  private readonly journal: DeliveryJournal | undefined
  private journalLoaded = false

  /**
   * @param ctx - owning context.
   * @param config - `journalPath` for the delivery journal (default `<DSH_HOME>/webhook/deliveries.json`), or
   * `journal: false` to keep none (deliveries are then neither deduplicated nor replayed after a restart).
   */
  constructor(ctx: Context, config: WebhookRuntimeConfig = {}) {
    super(ctx, 'webhookRuntime')
    this.selfCtx = ctx
    if (config.journal !== false) {
      this.journal = new DeliveryJournal(
        config.journalPath ?? join(resolveDshHome(), 'webhook', 'deliveries.json'),
        (message) => { ctx.logger.warn(message) },
      )
      void this.journal.load().then(() => {
        this.journalLoaded = true
        for (const registration of this.rules.values()) this.replayFor(registration)
      })
    }
    ctx.on('agent/disposed', ({ agent }) => {
      this.created.delete(agent.id)
    })
    ctx.on('workspace/session-stop', ({ sessionIds }) => this.release(sessionIds))
    ctx.effect(() => async () => {
      this.closing = true
      /* v8 ignore next -- caller-owned registration effects normally dispose first; this covers provider-first unload. */
      await Promise.all(
        [...this.rules.values()].map(rule => this.disposeRegistration(rule)),
      )
    }, 'webhookRuntime.lifecycle()')
  }

  /**
   * Release the Agents this runtime holds for stopped Sessions: wait for
   * creations in flight and dispose each Agent, which closes its write handle.
   * @param sessionIds - the stopped Sessions.
   * @returns resolution once every held Agent is disposed.
   * @throws {AggregateError} naming the disposal failures; every Agent is still disposed.
   */
  private async release(sessionIds: readonly SessionId[]): Promise<void> {
    const held = sessionIds.flatMap((id) => {
      const creation = this.created.get(id)
      return creation === undefined ? [] : [creation]
    })
    const settled = await Promise.allSettled(held)
    for (const id of sessionIds) this.created.delete(id)
    const targets = settled.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
    const failures: unknown[] = []
    await Promise.all(targets.map(handle => handle.dispose().catch((error: unknown) => { failures.push(error) })))
    if (failures.length > 0) {
      throw /* plain-error: Groups independent release failures; the deletion logs them. */ new AggregateError(
        failures, `releasing the Agents of session(s) ${sessionIds.join(', ')} failed`,
      )
    }
  }

  /**
   * Register one trusted programmatic rule.
   * @param rule - unique id, provider kind, and arbitrary callback.
   * @returns awaitable effect disposer that aborts and drains this rule's active callbacks.
   */
  register<K extends string>(rule: WebhookRule<K>): () => Promise<void> {
    if (this.closing) throw new Error('webhook runtime is closing')
    if (typeof rule.id !== 'string' || rule.id.trim() === '') {
      throw new TypeError('webhook rule id must be a non-empty string')
    }
    if (typeof rule.kind !== 'string' || rule.kind.trim() === '') {
      throw new TypeError(`webhook rule "${String(rule.id)}" kind must be a non-empty string`)
    }
    if (typeof rule.run !== 'function') {
      throw new TypeError(`webhook rule "${String(rule.id)}" requires run()`)
    }

    // The public generic preserves adapter-specific authoring types. The runtime
    // stores one erased callback after validating the shared provider tag.
    const erased = rule as AnyWebhookRule
    let registration!: RuleRegistration
    const disposeEffect = this.ctx.effect(() => {
      /* v8 ignore next -- no await separates the public liveness check from this initializer. */
      if (this.closing) throw new Error('webhook runtime is closing')
      if (this.rules.has(rule.id)) throw new Error(`webhook rule "${rule.id}" is already registered`)
      registration = {
        rule: erased,
        controller: new AbortController(),
        active: new Set(),
        closing: false,
      }
      this.rules.set(rule.id, registration)
      if (this.journalLoaded) this.replayFor(registration)
      return () => this.disposeRegistration(registration)
    }, `webhookRuntime.register(${rule.id})`)
    return async () => { await disposeEffect() }
  }

  /**
   * Start every currently matching rule and return before any callback settles.
   * @param delivery - authenticated provider data; snapshotted before dispatch.
   * @throws synchronously when the runtime is closing or the delivery is malformed.
   */
  dispatch<K extends string>(delivery: VerifiedWebhookDelivery<K>): void {
    if (this.closing) throw new Error('webhook runtime is closing')
    const snapshot = snapshotDelivery(delivery)
    const key = deliveryKey(snapshot)
    // Providers resend a delivery with the same id after a timeout; a second copy would start a repeat chat.
    if (this.journal?.has(key) === true) {
      this.selfCtx.logger.info(`webhook: skipped duplicate delivery ${JSON.stringify(snapshot.deliveryId)} from ${snapshot.kind}`)
      return
    }
    const matching = [...this.rules.values()].filter(registration => !registration.closing && registration.rule.kind === snapshot.kind)
    this.journal?.begin(snapshot, matching.map(registration => registration.rule.id))
    for (const registration of matching) this.startInvocation(registration, snapshot)
  }

  /** Wait until the delivery journal is written, for shutdown paths and tests. */
  async flushJournal(): Promise<void> {
    await this.journal?.flush()
  }

  /** Run the deliveries a crash or restart interrupted that this rule had not finished. */
  private replayFor(registration: RuleRegistration): void {
    const journal = this.journal
    if (journal === undefined) return
    for (const [key, entry] of [...journal.pending]) {
      if (entry.delivery.kind !== registration.rule.kind || !entry.remaining.includes(registration.rule.id)) continue
      if (entry.replays >= MAX_REPLAYS) {
        this.selfCtx.logger.warn(`webhook: giving up delivery ${JSON.stringify(entry.delivery.deliveryId)} after ${String(MAX_REPLAYS)} replays`)
        journal.giveUp(key)
        continue
      }
      entry.replays += 1
      this.selfCtx.logger.info(`webhook: replaying delivery ${JSON.stringify(entry.delivery.deliveryId)} interrupted by a restart`)
      this.startInvocation(registration, entry.delivery)
    }
  }

  /** Start one contained invocation and attach it to registration teardown. */
  private startInvocation(registration: RuleRegistration, delivery: VerifiedWebhookDelivery): void {
    const tracked = Promise.resolve().then(async () => {
      registration.controller.signal.throwIfAborted()
      const request = await registration.rule.run(delivery, registration.controller.signal)
      registration.controller.signal.throwIfAborted()
      if (request !== null) {
        const sessionId = brandString<SessionId>(`webhook-${randomUUID()}`)
        const creation = createWebhookSession(
          this.selfCtx,
          delivery,
          registration.rule.id,
          request,
          sessionId,
          registration.controller.signal,
        )
        // Tracked before it settles, so a deletion that starts now waits for it.
        this.created.set(sessionId, creation)
        creation.then(() => undefined, () => {
          if (this.created.get(sessionId) === creation) this.created.delete(sessionId)
        })
        await creation
      }
      this.journal?.finish(deliveryKey(delivery), registration.rule.id)
    }).catch((error: unknown) => {
      const invocation = `webhook: provider=${JSON.stringify(delivery.kind)} source=${JSON.stringify(delivery.source)} `
        + `delivery=${JSON.stringify(delivery.deliveryId)} rule=${JSON.stringify(registration.rule.id)}`
      if (registration.controller.signal.aborted) {
        this.selfCtx.logger.debug(`${invocation} stopped after disposal: ${errorChain(error)}`)
      } else {
        this.selfCtx.logger.warn(`${invocation} failed: ${errorChain(error)}`)
        // A rule that failed on its own is done with this delivery; only an interrupted one is replayed.
        this.journal?.finish(deliveryKey(delivery), registration.rule.id)
      }
    }).finally(() => {
      registration.active.delete(tracked)
    })
    registration.active.add(tracked)
  }

  /** Memoized registration teardown: hide, abort, then drain. */
  private disposeRegistration(registration: RuleRegistration): Promise<void> {
    registration.disposal ??= (async () => {
      registration.closing = true
      this.rules.delete(registration.rule.id)
      registration.controller.abort(new Error(`webhook rule "${registration.rule.id}" was disposed`))
      while (registration.active.size > 0) {
        await Promise.allSettled([...registration.active])
      }
    })()
    return registration.disposal
  }
}

export default WebhookRuntime
