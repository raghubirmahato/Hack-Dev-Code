/**
 * Counts the tokens and optional USD cost every model reply used, across all sessions, subagents, titles and
 * compaction, from the usage the provider reported. Totals are kept per day, per model and per session (with subagent
 * parent links for tree roll-ups) in the Hack Dev Code home, so they survive restarts, and the Client reads a summary
 * through the `llmUsage` remote service.
 * @module @hackdevcode/dsh-llm-usage-ledger
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Context, Service } from '@hackdevcode/cordis'
import s from '@hackdevcode/schemastery'
import type { GenerateOptions, StreamChunk, TokenUsage } from '@hackdevcode/dsh-llm'
import { resolveDshHome } from '@hackdevcode/dsh-home-paths'
import { Remote, TypertRemoteService } from '@hackdevcode/dsh-typert-protocol'
import type {
  LlmGoalUsage,
  LlmModelPrice,
  LlmPricingTable,
  LlmScheduleUsage,
  LlmSessionUsage,
  LlmUsageAttribution,
  LlmUsageCounts,
  LlmUsageDay,
  LlmUsageEntry,
  LlmUsageLedgerConfig,
  LlmUsageModelRow,
  LlmUsageSummary,
} from './types.ts'

export type * from './types.ts'

declare module '@hackdevcode/cordis' {
  interface Context {
    llmUsage: LlmUsageLedger
  }
}

/** Days kept one by one; older days fold into the per-model archive, so all-time totals stay whole. */
const KEPT_DAYS = 400

/** Most model rows a summary or session roll-up lists. */
const MAX_MODEL_ROWS = 50

/** Most session buckets retained in the persisted ledger; oldest unreferenced sessions are pruned first. */
const MAX_SESSIONS = 2_000

/** Most in-memory parent-lookup cache entries retained for live sessions before eviction. */
const MAX_KNOWN_PARENTS = MAX_SESSIONS * 2

/** Nanodollars per USD ($1 = 1e9 nanodollars); exact safe integer accumulation up to ~$9M USD. */
const NANODOLLARS_PER_USD = 1_000_000_000

/** Nanodollars per micro-dollar (outputs round to 6 decimal places = $0.000001). */
const NANODOLLARS_PER_MICRO_USD = 1_000

/** Micro-dollars per USD (6 decimal places). */
const MICRO_USD_PER_USD = 1_000_000

/** Mutable counts while they are summed. */
interface Counts {
  requests: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  reasoningTokens: number
  /** Summed cost of priced replies in nanodollars (1e-9 USD). */
  costNanoUsd: number
  /** Replies in this bucket that matched a price entry. */
  pricedRequests: number
}

/** Persisted per-session usage and direct subagent parent link. */
interface SessionBucket {
  parentSessionId?: string
  routes: Record<string, Counts>
  lastDay: string
}

/** Persisted per-goal or per-schedule usage bucket. */
interface ScopedBucket {
  routes: Record<string, Counts>
  lastDay: string
}

/** The file: per day, per `provider/model` route, archived older days, per-session, per-goal and per-schedule buckets. */
interface LedgerFile {
  version: 1
  since: string | null
  days: Record<string, Record<string, Counts>>
  archived: Record<string, Counts>
  sessions: Record<string, SessionBucket>
  goals: Record<string, ScopedBucket>
  schedules: Record<string, ScopedBucket>
}

/** Structural shape of an optional live session header when `sessions` is mounted. */
interface OptionalSessionHeader {
  readonly id?: unknown
  readonly parentSession?: unknown
  readonly origin?: unknown
}

/** Structural shape of an optional live session object when `sessions` is mounted. */
interface OptionalSessionLike {
  readonly id?: unknown
  readonly header?: OptionalSessionHeader
}

/** Structural shape of the optional `sessions` store resolved via `ctx.get('sessions')`. */
interface OptionalSessionsStore {
  get?(id: string): OptionalSessionLike | undefined
}

/** Structural shape of the optional `agents` registry resolved via `ctx.get('agents')`. */
interface OptionalAgentsRegistry {
  currentInitiator?(): { readonly id?: unknown; readonly session?: { readonly id?: unknown } } | undefined
}

/** Structural shape of `subagent/start` event payloads when `dsh-subagent` is mounted. */
interface OptionalSubagentStart {
  readonly id?: unknown
  readonly parentSessionId?: unknown
}

/** Narrow event registration interface for optional cross-plugin Host events. */
interface OptionalEventBus {
  on(name: string, listener: (...args: unknown[]) => void, options?: { global?: boolean }): () => void
}

/** Whether a schedule-sourced message is a `[SCHEDULE CHANGE]` notification rather than a delivery. */
function isScheduleChangeNotice(content: unknown): boolean {
  if (!Array.isArray(content)) return false
  for (const block of content) {
    if (typeof block !== 'object' || block === null) continue
    const item = block as { type?: unknown; text?: unknown }
    if (item.type === 'text' && typeof item.text === 'string' && item.text.startsWith('[SCHEDULE CHANGE]')) {
      return true
    }
  }
  return false
}

/** Extract a scheduled task id from a schedule delivery message's text blocks (ignoring change notices). */
function parseScheduleIdFromContent(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined
  for (const block of content) {
    if (typeof block !== 'object' || block === null) continue
    const item = block as { type?: unknown; text?: unknown }
    if (item.type !== 'text' || typeof item.text !== 'string') continue
    if (item.text.startsWith('[SCHEDULE CHANGE]')) return undefined
    const oneShot = /^schedule_id_json:\s*(.+)$/mu.exec(item.text)
    if (oneShot?.[1] !== undefined) {
      try {
        return nonEmptyString(JSON.parse(oneShot[1]))
      } catch (_invalidScheduleJson) {
        // Malformed reminder payload carries no usable schedule id.
        return undefined
      }
    }
    const batch = /^reminders_json:\s*(.+)$/mu.exec(item.text)
    if (batch?.[1] !== undefined) {
      try {
        const parsed: unknown = JSON.parse(batch[1])
        if (Array.isArray(parsed) && parsed.length === 1 && typeof parsed[0] === 'object' && parsed[0] !== null) {
          return nonEmptyString((parsed[0] as { schedule_id?: unknown }).schedule_id)
        }
      } catch (_invalidBatchJson) {
        // Malformed batch payload carries no usable schedule id.
        return undefined
      }
    }
  }
  return undefined
}

const zero = (): Counts => ({
  requests: 0,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  reasoningTokens: 0,
  costNanoUsd: 0,
  pricedRequests: 0,
})

const add = (into: Counts, from: Counts): void => {
  into.requests += from.requests
  into.inputTokens += from.inputTokens
  into.outputTokens += from.outputTokens
  into.cacheReadTokens += from.cacheReadTokens
  into.cacheWriteTokens += from.cacheWriteTokens
  into.reasoningTokens += from.reasoningTokens
  into.costNanoUsd += from.costNanoUsd
  into.pricedRequests += from.pricedRequests
}

/** Round nanodollars to 6 decimal places in USD (micro-dollars), avoiding `-0`. */
const nanoToRoundedUsd = (nanoUsd: number): number => {
  const rounded = Math.round(nanoUsd / NANODOLLARS_PER_MICRO_USD) / MICRO_USD_PER_USD
  return rounded === 0 ? 0 : rounded
}

/**
 * Round a finite USD value to 6 decimal places (micro-dollars), avoiding IEEE-754 drift and `-0`.
 * @param usd - USD amount to round.
 * @returns the value rounded to 6 decimal places.
 */
export function roundUsd(usd: number): number {
  if (!Number.isFinite(usd) || usd === 0) return 0
  const scaled = usd * NANODOLLARS_PER_USD
  if (Math.abs(scaled) <= Number.MAX_SAFE_INTEGER) return nanoToRoundedUsd(Math.round(scaled))
  const rounded = Math.round(usd * MICRO_USD_PER_USD) / MICRO_USD_PER_USD
  return rounded === 0 ? 0 : rounded
}

/** A finite non-negative USD rate, or `undefined` when absent or invalid. */
const validRate = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined

/** Non-empty string id, or `undefined`. */
const nonEmptyString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 ? value : undefined

/** A whole non-negative number, or zero for anything a provider reported oddly. */
const tokens = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0

/** A non-negative finite number, or zero for anything malformed on disk. */
const nonNegativeFinite = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0

/**
 * Compute one reply's USD cost in nanodollars (1e-9 USD), or `undefined` when unpriced.
 * Reasoning tokens are part of `outputTokens` and are not billed separately.
 */
function computeUsageCostNanoUsd(usage: TokenUsage, price: LlmModelPrice | undefined): number | undefined {
  if (price === undefined) return undefined
  const inputRate = validRate(price.inputPerMillionUsd)
  const outputRate = validRate(price.outputPerMillionUsd)
  if (inputRate === undefined || outputRate === undefined) return undefined
  const input = tokens(usage.inputTokens)
  const output = tokens(usage.outputTokens)
  const cacheRead = tokens(usage.cacheReadTokens)
  const cacheWrite = tokens(usage.cacheWriteTokens)
  const cacheReadRate = validRate(price.cacheReadPerMillionUsd)
  const cacheWriteRate = validRate(price.cacheWritePerMillionUsd)
  if (cacheRead > 0 && cacheReadRate === undefined) return undefined
  if (cacheWrite > 0 && cacheWriteRate === undefined) return undefined
  // Since rates are USD per 1,000,000 tokens, `tokens * rate` is already in micro-dollars (1e-6 USD).
  const microUsd =
    input * inputRate
    + output * outputRate
    + cacheRead * (cacheReadRate ?? 0)
    + cacheWrite * (cacheWriteRate ?? 0)
  const nanoUsd = microUsd * NANODOLLARS_PER_MICRO_USD
  if (!Number.isFinite(nanoUsd) || nanoUsd < 0) return undefined
  return nanoUsd <= Number.MAX_SAFE_INTEGER ? Math.round(nanoUsd) : nanoUsd
}

/**
 * Compute the USD cost of one model reply from its token counts and a configured price entry.
 * Returns `undefined` (never `0`) when the model has no price or reports cache tokens without a matching cache rate.
 * @param usage - token counts reported by the provider.
 * @param price - configured USD rates per 1M tokens for the route and model, or `undefined` when unpriced.
 * @returns USD cost rounded to 6 decimal places (micro-dollars), or `undefined` when unpriced.
 */
export function computeUsageCostUsd(usage: TokenUsage, price: LlmModelPrice | undefined): number | undefined {
  const nanoUsd = computeUsageCostNanoUsd(usage, price)
  return nanoUsd === undefined ? undefined : nanoToRoundedUsd(nanoUsd)
}

const finish = (counts: Counts): LlmUsageCounts => {
  const unpricedRequests = Math.max(0, counts.requests - counts.pricedRequests)
  return {
    requests: counts.requests,
    inputTokens: counts.inputTokens,
    outputTokens: counts.outputTokens,
    cacheReadTokens: counts.cacheReadTokens,
    cacheWriteTokens: counts.cacheWriteTokens,
    reasoningTokens: counts.reasoningTokens,
    totalTokens: counts.inputTokens + counts.cacheReadTokens + counts.cacheWriteTokens + counts.outputTokens,
    ...counts.pricedRequests > 0 ? { costUsd: nanoToRoundedUsd(counts.costNanoUsd) } : {},
    ...unpricedRequests > 0 ? { unpricedRequests } : {},
  }
}

/**
 * The calendar day of a moment on the Host's clock.
 * @param at - the moment.
 * @returns `YYYY-MM-DD` in local time.
 */
export function localDay(at: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${String(at.getFullYear())}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
}

/** The route key a model's counts are stored under. */
const routeKey = (provider: string, model: string): string => `${provider}/${model}`

/** Split a route key back into provider and model; the provider is everything before the first slash. */
const splitRoute = (key: string): { provider: string; model: string } => {
  const at = key.indexOf('/')
  return at < 0 ? { provider: key, model: '' } : { provider: key.slice(0, at), model: key.slice(at + 1) }
}

/** Build a clean, prototype-safe pricing lookup from configuration. */
function normalizePricing(table: LlmPricingTable | undefined): ReadonlyMap<string, ReadonlyMap<string, LlmModelPrice>> {
  const providers = new Map<string, Map<string, LlmModelPrice>>()
  if (table === undefined) return providers
  for (const [provider, models] of Object.entries(table)) {
    const entries = new Map<string, LlmModelPrice>()
    for (const [model, raw] of Object.entries(models)) {
      const inputPerMillionUsd = validRate(raw.inputPerMillionUsd)
      const outputPerMillionUsd = validRate(raw.outputPerMillionUsd)
      if (inputPerMillionUsd === undefined || outputPerMillionUsd === undefined) continue
      const cacheReadPerMillionUsd = validRate(raw.cacheReadPerMillionUsd)
      const cacheWritePerMillionUsd = validRate(raw.cacheWritePerMillionUsd)
      entries.set(model, {
        inputPerMillionUsd,
        outputPerMillionUsd,
        ...cacheReadPerMillionUsd === undefined ? {} : { cacheReadPerMillionUsd },
        ...cacheWritePerMillionUsd === undefined ? {} : { cacheWritePerMillionUsd },
      })
    }
    if (entries.size > 0) providers.set(provider, entries)
  }
  return providers
}

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/u

/**
 * Read a ledger file, keeping every well-formed count and dropping what is not.
 * @param value - the parsed JSON.
 * @returns the ledger, or undefined when the value is not one.
 */
function parseLedger(value: unknown): LedgerFile | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const raw = value as {
    version?: unknown
    since?: unknown
    days?: unknown
    archived?: unknown
    sessions?: unknown
    goals?: unknown
    schedules?: unknown
  }
  if (raw.version !== 1) return undefined
  const counts = (entry: unknown): Counts | undefined => {
    if (typeof entry !== 'object' || entry === null) return undefined
    const item = entry as Record<string, unknown>
    const requests = tokens(item['requests'])
    const pricedRequests = Math.min(requests, tokens(item['pricedRequests']))
    return {
      requests,
      inputTokens: tokens(item['inputTokens']),
      outputTokens: tokens(item['outputTokens']),
      cacheReadTokens: tokens(item['cacheReadTokens']),
      cacheWriteTokens: tokens(item['cacheWriteTokens']),
      reasoningTokens: tokens(item['reasoningTokens']),
      costNanoUsd: pricedRequests > 0 ? nonNegativeFinite(item['costNanoUsd']) : 0,
      pricedRequests,
    }
  }
  const routes = (entry: unknown): Record<string, Counts> => {
    const result: Record<string, Counts> = {}
    if (typeof entry !== 'object' || entry === null) return result
    for (const [key, item] of Object.entries(entry)) {
      const parsed = counts(item)
      if (parsed !== undefined) result[key] = parsed
    }
    return result
  }
  const scoped = (entry: unknown): Record<string, ScopedBucket> => {
    const result: Record<string, ScopedBucket> = {}
    if (typeof entry !== 'object' || entry === null) return result
    for (const [id, value] of Object.entries(entry)) {
      if (id.length === 0 || typeof value !== 'object' || value === null) continue
      const item = value as Record<string, unknown>
      const lastDay = typeof item['lastDay'] === 'string' && DAY_PATTERN.test(item['lastDay']) ? item['lastDay'] : '1970-01-01'
      result[id] = { routes: routes(item['routes']), lastDay }
    }
    return result
  }
  const days: Record<string, Record<string, Counts>> = {}
  if (typeof raw.days === 'object' && raw.days !== null) {
    for (const [day, entry] of Object.entries(raw.days)) if (DAY_PATTERN.test(day)) days[day] = routes(entry)
  }
  const sessions: Record<string, SessionBucket> = {}
  if (typeof raw.sessions === 'object' && raw.sessions !== null) {
    for (const [sessionId, entry] of Object.entries(raw.sessions)) {
      if (sessionId.length === 0 || typeof entry !== 'object' || entry === null) continue
      const item = entry as Record<string, unknown>
      const parent = nonEmptyString(item['parentSessionId'])
      const lastDay = typeof item['lastDay'] === 'string' && DAY_PATTERN.test(item['lastDay']) ? item['lastDay'] : '1970-01-01'
      sessions[sessionId] = {
        ...parent === undefined || parent === sessionId ? {} : { parentSessionId: parent },
        routes: routes(item['routes']),
        lastDay,
      }
    }
  }
  return {
    version: 1,
    since: typeof raw.since === 'string' && DAY_PATTERN.test(raw.since) ? raw.since : null,
    days,
    archived: routes(raw.archived),
    sessions,
    goals: scoped(raw.goals),
    schedules: scoped(raw.schedules),
  }
}

/** Build sorted model rows capped at {@link MAX_MODEL_ROWS}. */
function buildModelRows(byModel: ReadonlyMap<string, Counts>): LlmUsageModelRow[] {
  return [...byModel.entries()]
    .map(([key, counts]) => ({ ...splitRoute(key), ...finish(counts) }))
    .sort((left, right) => right.totalTokens - left.totalTokens
      || left.provider.localeCompare(right.provider) || left.model.localeCompare(right.model))
    .slice(0, MAX_MODEL_ROWS)
}

/** Schemastery schema for one model's USD rates per 1M tokens. */
const modelPriceSchema: s<LlmModelPrice> = s.object({
  inputPerMillionUsd: s.number().min(0).required().description('USD per 1,000,000 uncached input tokens.'),
  outputPerMillionUsd: s.number().min(0).required().description('USD per 1,000,000 output tokens (reasoning included).'),
  cacheReadPerMillionUsd: s.number().min(0).description('USD per 1,000,000 prompt-cache read tokens.'),
  cacheWritePerMillionUsd: s.number().min(0).description('USD per 1,000,000 prompt-cache write tokens.'),
})

/** Token usage and USD cost across every model reply this Host made, saved per day, per model and per session. */
export class LlmUsageLedger extends TypertRemoteService {
  static inject = ['llm']

  /** Loader validation: optional USD pricing table plus test seams. */
  static Config: s<LlmUsageLedgerConfig> = s.object({
    home: s.string().description('Test seam: folder that holds usage/llm-usage.json; the Hack Dev Code home when unset.'),
    saveDelayMs: s.number().min(0).description('Test seam: milliseconds between a counted reply and the write that saves it; 1,500 when unset.'),
    pricing: s.dict(s.dict(modelPriceSchema))
      .default({})
      .description('USD prices per 1,000,000 tokens, keyed by provider route then model id. Empty by default; unlisted models stay unpriced.'),
  })

  private readonly file: string
  private readonly saveDelayMs: number
  private readonly pricing: ReadonlyMap<string, ReadonlyMap<string, LlmModelPrice>>
  private ledger: LedgerFile = { version: 1, since: null, days: {}, archived: {}, sessions: {}, goals: {}, schedules: {} }
  /** In-memory parent lookup cache (`undefined` marks a checked non-subagent session so `sessions.get` is not repeated). */
  private readonly knownParents = new Map<string, string | undefined>()
  /** Process-local map of session id -> currently active goal id, kept fresh from Host events. */
  private readonly activeGoals = new Map<string, string>()
  /** Process-local map of session id -> currently active schedule id, kept fresh from delivery messages. */
  private readonly activeSchedules = new Map<string, string>()
  private loaded: Promise<void> | undefined
  private saveTimer: ReturnType<typeof setTimeout> | undefined
  private saving: Promise<void> = Promise.resolve()

  /**
   * @param ctx - Host context carrying the LLM runtime.
   * @param config - optional USD pricing table and test seams.
   */
  constructor(ctx: Context, config: LlmUsageLedgerConfig = {}) {
    super(ctx, 'llmUsage')
    this.file = join(resolveDshHome(config.home), 'usage', 'llm-usage.json')
    this.saveDelayMs = config.saveDelayMs ?? 1_500
    this.pricing = normalizePricing(config.pricing)
  }

  protected [Service.init](): void {
    this.loaded = this.load()
    // Every model call passes here, whoever made it; the usage chunk carries what the provider billed.
    this.ctx.on('llm/stream', (options, next) => this.observe(options, next()))
    // Optional Host events: when sessions or subagents are mounted, capture direct subagent parent links for tree roll-ups.
    const bus: OptionalEventBus = this.ctx.events
    bus.on('session/created', (raw: unknown) => {
      this.observeSessionHeader(raw as OptionalSessionLike | undefined)
    }, { global: true })
    bus.on('subagent/start', (raw: unknown) => {
      if (typeof raw !== 'object' || raw === null) return
      const info = raw as OptionalSubagentStart
      const childId = nonEmptyString(info.id)
      const parentId = nonEmptyString(info.parentSessionId)
      if (childId !== undefined && parentId !== undefined) this.rememberParent(childId, parentId)
    }, { global: true })
    bus.on('goal/changed', (raw: unknown) => {
      if (typeof raw !== 'object' || raw === null) return
      const payload = raw as {
        readonly agent?: { readonly id?: unknown; readonly session?: { readonly id?: unknown } }
        readonly change?: {
          readonly goal?: { readonly id?: unknown; readonly phase?: unknown }
          readonly view?: { readonly id?: unknown; readonly phase?: unknown }
        }
      }
      const sessionId = nonEmptyString(payload.agent?.session?.id) ?? nonEmptyString(payload.agent?.id)
      if (sessionId === undefined) return
      const goal = payload.change?.goal ?? payload.change?.view
      const goalId = goal?.phase === 'active' ? nonEmptyString(goal.id) : undefined
      if (goalId !== undefined) this.activeGoals.set(sessionId, goalId)
      else this.activeGoals.delete(sessionId)
    }, { global: true })
    bus.on('session/event', (rawSession: unknown, rawEvent: unknown) => {
      if (typeof rawSession !== 'object' || rawSession === null || typeof rawEvent !== 'object' || rawEvent === null) return
      const sessionId = nonEmptyString((rawSession as { readonly id?: unknown }).id)
      if (sessionId === undefined) return
      const event = rawEvent as {
        readonly type?: unknown
        readonly data?: {
          readonly operation?: unknown
          readonly goal?: { readonly id?: unknown; readonly phase?: unknown }
          readonly source?: { readonly kind?: unknown; readonly goalId?: unknown }
          readonly content?: unknown
        }
      }
      if (event.type === 'goal/change') {
        const goal = event.data?.goal
        const goalId = event.data?.operation !== 'clear' && goal?.phase === 'active' ? nonEmptyString(goal.id) : undefined
        if (goalId !== undefined) this.activeGoals.set(sessionId, goalId)
        else this.activeGoals.delete(sessionId)
        return
      }
      if (event.type !== 'user/message') return
      const source = event.data?.source
      if (source?.kind === 'goal') {
        const goalId = nonEmptyString(source.goalId)
        if (goalId !== undefined) this.activeGoals.set(sessionId, goalId)
        this.activeSchedules.delete(sessionId)
      } else if (source?.kind === 'schedule') {
        if (isScheduleChangeNotice(event.data?.content)) return
        const scheduleId = parseScheduleIdFromContent(event.data?.content)
        if (scheduleId !== undefined) this.activeSchedules.set(sessionId, scheduleId)
        else this.activeSchedules.delete(sessionId)
      } else if (source?.kind === 'user') {
        this.activeSchedules.delete(sessionId)
      }
    }, { global: true })
    bus.on('agent/disposed', (raw: unknown) => {
      if (typeof raw !== 'object' || raw === null) return
      const payload = raw as { readonly agent?: { readonly id?: unknown; readonly session?: { readonly id?: unknown } } }
      const sessionId = nonEmptyString(payload.agent?.session?.id) ?? nonEmptyString(payload.agent?.id)
      if (sessionId === undefined) return
      this.activeGoals.delete(sessionId)
      this.activeSchedules.delete(sessionId)
    }, { global: true })
    this.ctx.effect(() => async () => {
      if (this.saveTimer !== undefined) {
        clearTimeout(this.saveTimer)
        this.saveTimer = undefined
        await this.save()
      }
      await this.saving
      this.knownParents.clear()
      this.activeGoals.clear()
      this.activeSchedules.clear()
    }, 'llm-usage-ledger: final save')
  }

  private observeSessionHeader(session: OptionalSessionLike | undefined): void {
    if (session === undefined || typeof session !== 'object') return
    const header = session.header
    if (header === undefined || header.origin !== 'subagent') return
    const childId = nonEmptyString(session.id) ?? nonEmptyString(header.id)
    const parentId = nonEmptyString(header.parentSession)
    if (childId !== undefined && parentId !== undefined) this.rememberParent(childId, parentId)
  }

  private setKnownParent(sessionId: string, parentSessionId: string | undefined): void {
    if (this.knownParents.size >= MAX_KNOWN_PARENTS && !this.knownParents.has(sessionId)) {
      const oldest = this.knownParents.keys().next().value
      if (oldest !== undefined) this.knownParents.delete(oldest)
    }
    this.knownParents.set(sessionId, parentSessionId)
  }

  private rememberParent(childSessionId: string, parentSessionId: string): void {
    if (childSessionId === parentSessionId) return
    this.setKnownParent(childSessionId, parentSessionId)
    const existing = this.ledger.sessions[childSessionId]
    if (existing !== undefined && existing.parentSessionId !== parentSessionId) {
      existing.parentSessionId = parentSessionId
      this.scheduleSave()
    }
  }

  private lookupPrice(provider: string, model: string): LlmModelPrice | undefined {
    return this.pricing.get(provider)?.get(model)
  }

  private resolveSessionId(options: GenerateOptions): string | undefined {
    const direct = nonEmptyString(options.sessionId)
    if (direct !== undefined) return direct
    const agents = (this.ctx.get as (name: string) => unknown)('agents') as OptionalAgentsRegistry | undefined
    if (typeof agents?.currentInitiator !== 'function') return undefined
    try {
      const initiator = agents.currentInitiator()
      return nonEmptyString(initiator?.session?.id) ?? nonEmptyString(initiator?.id)
    } catch (_disposedInitiator) {
      // A disposed agent initiator scope has no live session to attribute this stream to; ledger totals remain valid.
      return undefined
    }
  }

  private resolveParentSessionId(sessionId: string): string | undefined {
    if (this.knownParents.has(sessionId)) return this.knownParents.get(sessionId)
    const persisted = this.ledger.sessions[sessionId]?.parentSessionId
    if (persisted !== undefined) {
      this.setKnownParent(sessionId, persisted)
      return persisted
    }
    const sessions = (this.ctx.get as (name: string) => unknown)('sessions') as OptionalSessionsStore | undefined
    if (typeof sessions?.get !== 'function') return undefined
    const live = sessions.get(sessionId)
    if (live === undefined) return undefined
    this.observeSessionHeader(live)
    if (!this.knownParents.has(sessionId)) this.setKnownParent(sessionId, undefined)
    return this.knownParents.get(sessionId)
  }

  private async load(): Promise<void> {
    let text: string
    try {
      text = await readFile(this.file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.ctx.logger.warn('llm-usage-ledger: could not read %s: %s', this.file, error)
      }
      return
    }
    let parsed: LedgerFile | undefined
    try {
      parsed = parseLedger(JSON.parse(text))
    } catch (error) {
      parsed = undefined
      this.ctx.logger.warn('llm-usage-ledger: %s is not valid JSON (%s); starting a new ledger and keeping the old file as .bad', this.file, error)
    }
    if (parsed === undefined) {
      await rename(this.file, `${this.file}.bad`).catch(() => undefined)
      return
    }
    // Replies counted while the file loaded are added on top of what it held.
    const pending = this.ledger
    this.ledger = parsed
    for (const [sessionId, bucket] of Object.entries(parsed.sessions)) {
      if (bucket.parentSessionId !== undefined && this.knownParents.get(sessionId) === undefined) {
        this.setKnownParent(sessionId, bucket.parentSessionId)
      }
    }
    for (const [day, routes] of Object.entries(pending.days)) {
      for (const [key, counts] of Object.entries(routes)) this.addTo(day, key, counts)
    }
    for (const [sessionId, bucket] of Object.entries(pending.sessions)) {
      const target = this.ensureSessionBucket(sessionId, bucket.lastDay, bucket.parentSessionId)
      for (const [key, counts] of Object.entries(bucket.routes)) add(target.routes[key] ??= zero(), counts)
    }
    for (const [goalId, bucket] of Object.entries(pending.goals)) {
      const target = this.ensureScopedBucket(this.ledger.goals, goalId, bucket.lastDay)
      for (const [key, counts] of Object.entries(bucket.routes)) add(target.routes[key] ??= zero(), counts)
    }
    for (const [scheduleId, bucket] of Object.entries(pending.schedules)) {
      const target = this.ensureScopedBucket(this.ledger.schedules, scheduleId, bucket.lastDay)
      for (const [key, counts] of Object.entries(bucket.routes)) add(target.routes[key] ??= zero(), counts)
    }
    this.ledger.since ??= pending.since
  }

  /** Walk `sessionId` and its cached subagent ancestors to inherit an active goal or schedule id. */
  private resolveActiveScope(sessionId: string, scopeMap: ReadonlyMap<string, string>): string | undefined {
    const visited = new Set<string>()
    let current: string | undefined = sessionId
    while (current !== undefined && !visited.has(current)) {
      visited.add(current)
      const found = scopeMap.get(current)
      if (found !== undefined) return found
      current = this.resolveParentSessionId(current)
    }
    return undefined
  }

  private async * observe(options: GenerateOptions, stream: AsyncIterable<StreamChunk>): AsyncIterable<StreamChunk> {
    // Capture session, subagent, goal, and schedule attribution at stream start, while scopes are live.
    const sessionId = this.resolveSessionId(options)
    const parentSessionId = sessionId === undefined ? undefined : this.resolveParentSessionId(sessionId)
    const goalId = sessionId === undefined ? undefined : this.resolveActiveScope(sessionId, this.activeGoals)
    const scheduleId = sessionId === undefined ? undefined : this.resolveActiveScope(sessionId, this.activeSchedules)
    let usage: TokenUsage | undefined
    try {
      for await (const chunk of stream) {
        // Adapters report the running total; the last one is what the reply cost.
        if (chunk.type === 'usage') usage = chunk.usage
        yield chunk
      }
    } finally {
      if (usage !== undefined) {
        let attribution: LlmUsageAttribution | undefined
        if (sessionId !== undefined || goalId !== undefined || scheduleId !== undefined) {
          attribution = {
            ...sessionId === undefined ? {} : { sessionId },
            ...parentSessionId === undefined ? {} : { parentSessionId },
            ...goalId === undefined ? {} : { goalId },
            ...scheduleId === undefined ? {} : { scheduleId },
          }
        }
        this.record(options.provider, options.model, usage, new Date(), attribution)
      }
    }
  }

  /**
   * Count one model reply and compute its USD cost from the configured pricing table. Normally called by the stream
   * observer; public so a Host that meters a call outside the runtime's stream can add it.
   * @param provider - provider route.
   * @param model - model id.
   * @param usage - the usage the provider reported.
   * @param at - when the reply ended; now when unset.
   * @param attribution - optional session and subagent parent attribution.
   * @returns the recorded entry, including `costUsd` when priced or omitting it when unpriced.
   */
  record(
    provider: string,
    model: string,
    usage: TokenUsage,
    at: Date = new Date(),
    attribution?: LlmUsageAttribution,
  ): LlmUsageEntry {
    const costNanoUsd = computeUsageCostNanoUsd(usage, this.lookupPrice(provider, model))
    const counts: Counts = {
      requests: 1,
      inputTokens: tokens(usage.inputTokens),
      outputTokens: tokens(usage.outputTokens),
      cacheReadTokens: tokens(usage.cacheReadTokens),
      cacheWriteTokens: tokens(usage.cacheWriteTokens),
      reasoningTokens: tokens(usage.reasoningTokens),
      costNanoUsd: costNanoUsd ?? 0,
      pricedRequests: costNanoUsd === undefined ? 0 : 1,
    }
    const day = localDay(at)
    const key = routeKey(provider, model)
    this.addTo(day, key, counts)
    const sessionId = nonEmptyString(attribution?.sessionId)
    let parentSessionId: string | undefined
    if (sessionId !== undefined) {
      const explicitParent = nonEmptyString(attribution?.parentSessionId)
      parentSessionId = explicitParent !== undefined && explicitParent !== sessionId
        ? explicitParent
        : this.resolveParentSessionId(sessionId)
      if (parentSessionId !== undefined) this.rememberParent(sessionId, parentSessionId)
      const bucket = this.ensureSessionBucket(sessionId, day, parentSessionId)
      add(bucket.routes[key] ??= zero(), counts)
      if (parentSessionId !== undefined) this.persistAncestorLinks(sessionId, day)
    }
    const goalId = nonEmptyString(attribution?.goalId)
      ?? (sessionId === undefined ? undefined : this.resolveActiveScope(sessionId, this.activeGoals))
    if (goalId !== undefined) {
      const bucket = this.ensureScopedBucket(this.ledger.goals, goalId, day)
      add(bucket.routes[key] ??= zero(), counts)
    }
    const scheduleId = nonEmptyString(attribution?.scheduleId)
      ?? (sessionId === undefined ? undefined : this.resolveActiveScope(sessionId, this.activeSchedules))
    if (scheduleId !== undefined) {
      const bucket = this.ensureScopedBucket(this.ledger.schedules, scheduleId, day)
      add(bucket.routes[key] ??= zero(), counts)
    }
    this.ledger.since ??= day
    this.scheduleSave()
    return {
      provider,
      model,
      ...finish(counts),
      ...sessionId === undefined ? {} : { sessionId },
      ...parentSessionId === undefined ? {} : { parentSessionId },
      ...goalId === undefined ? {} : { goalId },
      ...scheduleId === undefined ? {} : { scheduleId },
    }
  }

  private ensureScopedBucket(target: Record<string, ScopedBucket>, id: string, day: string): ScopedBucket {
    let bucket = target[id]
    if (bucket === undefined) {
      bucket = { routes: {}, lastDay: day }
      target[id] = bucket
    } else if (day > bucket.lastDay) {
      bucket.lastDay = day
    }
    return bucket
  }

  private ensureSessionBucket(sessionId: string, day: string, parentSessionId?: string): SessionBucket {
    let bucket = this.ledger.sessions[sessionId]
    if (bucket === undefined) {
      bucket = { routes: {}, lastDay: day }
      this.ledger.sessions[sessionId] = bucket
    } else if (day > bucket.lastDay) {
      bucket.lastDay = day
    }
    if (parentSessionId !== undefined && parentSessionId !== sessionId) bucket.parentSessionId = parentSessionId
    return bucket
  }

  /** Persist intermediate ancestor parent links so multi-level subagent trees survive restarts even with 0-call nodes. */
  private persistAncestorLinks(sessionId: string, day: string): void {
    const visited = new Set<string>([sessionId])
    let current = this.ledger.sessions[sessionId]?.parentSessionId ?? this.knownParents.get(sessionId)
    while (current !== undefined && !visited.has(current)) {
      visited.add(current)
      const grandParent = this.resolveParentSessionId(current)
      if (grandParent !== undefined) this.ensureSessionBucket(current, day, grandParent)
      current = grandParent
    }
  }

  private addTo(day: string, key: string, counts: Counts): void {
    const routes = this.ledger.days[day] ??= {}
    add(routes[key] ??= zero(), counts)
    if (this.ledger.since === null || day < this.ledger.since) this.ledger.since = day
  }

  private scheduleSave(): void {
    if (this.saveTimer !== undefined) return
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined
      void this.save()
    }, this.saveDelayMs)
    this.saveTimer.unref()
  }

  /** Prune oldest unreferenced session buckets when the persisted map exceeds {@link MAX_SESSIONS}. */
  private pruneSessions(): void {
    const entries = Object.entries(this.ledger.sessions)
    if (entries.length <= MAX_SESSIONS) return
    const referencedParents = new Set<string>()
    for (const [, bucket] of entries) {
      if (bucket.parentSessionId !== undefined) referencedParents.add(bucket.parentSessionId)
    }
    const oldestFirst = entries.sort((left, right) =>
      left[1].lastDay.localeCompare(right[1].lastDay) || left[0].localeCompare(right[0]))
    const excess = entries.length - MAX_SESSIONS
    const drop = new Set<string>()
    for (const [id] of oldestFirst) {
      if (drop.size >= excess) break
      if (!referencedParents.has(id)) drop.add(id)
    }
    if (drop.size > 0) {
      this.ledger.sessions = Object.fromEntries(entries.filter(([id]) => !drop.has(id)))
    }
  }

  /** Prune oldest goal or schedule buckets when a persisted map exceeds {@link MAX_SESSIONS}. */
  private pruneScoped(record: Record<string, ScopedBucket>): Record<string, ScopedBucket> {
    const entries = Object.entries(record)
    if (entries.length <= MAX_SESSIONS) return record
    const kept = entries
      .sort((left, right) => right[1].lastDay.localeCompare(left[1].lastDay) || left[0].localeCompare(right[0]))
      .slice(0, MAX_SESSIONS)
    return Object.fromEntries(kept)
  }

  /** Write the ledger atomically after the previous write, folding days past the kept window into the archive. */
  private save(): Promise<void> {
    const next = this.saving.then(async () => {
      await this.loaded
      const days = Object.keys(this.ledger.days).sort()
      const folded = new Set(days.slice(0, Math.max(0, days.length - KEPT_DAYS)))
      if (folded.size > 0) {
        for (const day of folded) {
          for (const [key, counts] of Object.entries(this.ledger.days[day] ?? {})) add(this.ledger.archived[key] ??= zero(), counts)
        }
        this.ledger.days = Object.fromEntries(Object.entries(this.ledger.days).filter(([day]) => !folded.has(day)))
      }
      this.pruneSessions()
      this.ledger.goals = this.pruneScoped(this.ledger.goals)
      this.ledger.schedules = this.pruneScoped(this.ledger.schedules)
      const temporary = `${this.file}.${String(process.pid)}.tmp`
      await mkdir(dirname(this.file), { recursive: true })
      await writeFile(temporary, `${JSON.stringify(this.ledger)}\n`, { mode: 0o600 })
      await rename(temporary, this.file)
    }).catch((error: unknown) => {
      this.ctx.logger.warn('llm-usage-ledger: could not save %s: %s', this.file, error)
    })
    this.saving = next
    return next
  }

  /**
   * Token usage and USD cost attributed to one session, including both its own direct replies and the roll-up across
   * its transitive subagent descendants.
   * @param sessionId - the session id to summarize.
   * @returns direct counts (`own`), subagent-tree roll-up (`total`), per-model breakdown and child ids.
   */
  @Remote('sessionUsage')
  async sessionUsage(sessionId: string): Promise<LlmSessionUsage> {
    await this.loaded
    const childrenByParent = new Map<string, string[]>()
    for (const [id, bucket] of Object.entries(this.ledger.sessions)) {
      const parent = bucket.parentSessionId
      if (parent === undefined || parent === id) continue
      let list = childrenByParent.get(parent)
      if (list === undefined) childrenByParent.set(parent, list = [])
      list.push(id)
    }
    const own = zero()
    const ownBucket = this.ledger.sessions[sessionId]
    if (ownBucket !== undefined) {
      for (const counts of Object.values(ownBucket.routes)) add(own, counts)
    }
    const total = zero()
    const byModel = new Map<string, Counts>()
    const visited = new Set<string>([sessionId])
    const queue: string[] = [sessionId]
    while (queue.length > 0) {
      const current = queue.shift() as string
      const bucket = this.ledger.sessions[current]
      if (bucket !== undefined) {
        for (const [key, counts] of Object.entries(bucket.routes)) {
          add(total, counts)
          let modelCounts = byModel.get(key)
          if (modelCounts === undefined) byModel.set(key, modelCounts = zero())
          add(modelCounts, counts)
        }
      }
      for (const child of childrenByParent.get(current) ?? []) {
        if (!visited.has(child)) {
          visited.add(child)
          queue.push(child)
        }
      }
    }
    const directChildren = [...(childrenByParent.get(sessionId) ?? [])].sort()
    const parentSessionId = ownBucket?.parentSessionId ?? this.knownParents.get(sessionId)
    return {
      sessionId,
      ...parentSessionId === undefined ? {} : { parentSessionId },
      own: finish(own),
      total: finish(total),
      models: buildModelRows(byModel),
      children: directChildren,
      descendantCount: visited.size - 1,
    }
  }

  /** Summarize one persisted goal or schedule bucket into totals and sorted model rows. */
  private summarizeScoped(bucket: ScopedBucket | undefined): { readonly total: LlmUsageCounts; readonly models: LlmUsageModelRow[] } {
    const total = zero()
    const byModel = new Map<string, Counts>()
    if (bucket !== undefined) {
      for (const [key, counts] of Object.entries(bucket.routes)) {
        add(total, counts)
        let modelCounts = byModel.get(key)
        if (modelCounts === undefined) byModel.set(key, modelCounts = zero())
        add(modelCounts, counts)
      }
    }
    return { total: finish(total), models: buildModelRows(byModel) }
  }

  /**
   * Token usage and USD cost attributed to one goal across its direct and subagent replies.
   * @param goalId - the goal id to summarize.
   * @returns summed counts and per-model breakdown.
   */
  @Remote('goalUsage')
  async goalUsage(goalId: string): Promise<LlmGoalUsage> {
    await this.loaded
    return { goalId, ...this.summarizeScoped(this.ledger.goals[goalId]) }
  }

  /**
   * Token usage and USD cost attributed to one scheduled task across its deliveries and subagent replies.
   * @param scheduleId - the scheduled task id to summarize.
   * @returns summed counts and per-model breakdown.
   */
  @Remote('scheduleUsage')
  async scheduleUsage(scheduleId: string): Promise<LlmScheduleUsage> {
    await this.loaded
    return { scheduleId, ...this.summarizeScoped(this.ledger.schedules[scheduleId]) }
  }

  /**
   * Token usage and USD cost today, over the last 7 and 30 days and since counting began, by model and by day, on the
   * Host's clock.
   * @returns the summary.
   */
  @Remote('summary')
  async summary(): Promise<LlmUsageSummary> {
    await this.loaded
    const today = localDay(new Date())
    const window = (size: number): string[] => {
      const [year, month, day] = today.split('-').map(Number)
      return Array.from({ length: size }, (_, back) => localDay(new Date(year ?? 1970, (month ?? 1) - 1, (day ?? 1) - (size - 1 - back))))
    }
    const dayTotal = (day: string): Counts => {
      const total = zero()
      for (const counts of Object.values(this.ledger.days[day] ?? {})) add(total, counts)
      return total
    }
    const sum = (days: readonly string[]): Counts => {
      const total = zero()
      for (const day of days) add(total, dayTotal(day))
      return total
    }
    const byModel = new Map<string, Counts>()
    const addModel = (key: string, counts: Counts): void => {
      let total = byModel.get(key)
      if (total === undefined) byModel.set(key, total = zero())
      add(total, counts)
    }
    for (const [key, counts] of Object.entries(this.ledger.archived)) addModel(key, counts)
    for (const routes of Object.values(this.ledger.days)) for (const [key, counts] of Object.entries(routes)) addModel(key, counts)
    const allTime = zero()
    for (const counts of byModel.values()) add(allTime, counts)
    const models = buildModelRows(byModel)
    const month = window(30)
    const days: LlmUsageDay[] = month.map(date => ({ date, ...finish(dayTotal(date)) }))
    return {
      since: this.ledger.since,
      today: finish(dayTotal(today)),
      last7Days: finish(sum(month.slice(-7))),
      last30Days: finish(sum(month)),
      allTime: finish(allTime),
      models,
      days,
    }
  }
}

export default LlmUsageLedger
