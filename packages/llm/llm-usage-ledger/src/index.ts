/**
 * Counts the tokens every model reply used, across all sessions, subagents, titles and compaction, from the usage the
 * provider reported. Totals are kept per day and per model in the Hack Dev Code home, so they survive restarts, and the
 * Client reads a summary through the `llmUsage` remote service.
 * @module @hackdevcode/dsh-llm-usage-ledger
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Context, Service } from '@hackdevcode/cordis'
import s from '@hackdevcode/schemastery'
import type { GenerateOptions, StreamChunk, TokenUsage } from '@hackdevcode/dsh-llm'
import { resolveDshHome } from '@hackdevcode/dsh-home-paths'
import { Remote, TypertRemoteService } from '@hackdevcode/dsh-typert-protocol'
import type { LlmUsageCounts, LlmUsageDay, LlmUsageLedgerConfig, LlmUsageModelRow, LlmUsageSummary } from './types.ts'

export type * from './types.ts'

declare module '@hackdevcode/cordis' {
  interface Context {
    llmUsage: LlmUsageLedger
  }
}

/** Days kept one by one; older days fold into the per-model archive, so all-time totals stay whole. */
const KEPT_DAYS = 400

/** Most model rows a summary lists. */
const MAX_MODEL_ROWS = 50

/** Mutable counts while they are summed. */
interface Counts {
  requests: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  reasoningTokens: number
}

/** The file: per day, per `provider/model` route; days past {@link KEPT_DAYS} are folded into `archived`. */
interface LedgerFile {
  version: 1
  since: string | null
  days: Record<string, Record<string, Counts>>
  archived: Record<string, Counts>
}

const zero = (): Counts => ({ requests: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 })

const add = (into: Counts, from: Counts): void => {
  into.requests += from.requests
  into.inputTokens += from.inputTokens
  into.outputTokens += from.outputTokens
  into.cacheReadTokens += from.cacheReadTokens
  into.cacheWriteTokens += from.cacheWriteTokens
  into.reasoningTokens += from.reasoningTokens
}

const finish = (counts: Counts): LlmUsageCounts => ({
  ...counts,
  totalTokens: counts.inputTokens + counts.cacheReadTokens + counts.cacheWriteTokens + counts.outputTokens,
})

/** A whole non-negative number, or zero for anything a provider reported oddly. */
const tokens = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0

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

/**
 * Read a ledger file, keeping every well-formed count and dropping what is not.
 * @param value - the parsed JSON.
 * @returns the ledger, or undefined when the value is not one.
 */
function parseLedger(value: unknown): LedgerFile | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const raw = value as { version?: unknown; since?: unknown; days?: unknown; archived?: unknown }
  if (raw.version !== 1) return undefined
  const counts = (entry: unknown): Counts | undefined => {
    if (typeof entry !== 'object' || entry === null) return undefined
    const item = entry as Record<string, unknown>
    return {
      requests: tokens(item['requests']), inputTokens: tokens(item['inputTokens']), outputTokens: tokens(item['outputTokens']),
      cacheReadTokens: tokens(item['cacheReadTokens']), cacheWriteTokens: tokens(item['cacheWriteTokens']),
      reasoningTokens: tokens(item['reasoningTokens']),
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
  const days: Record<string, Record<string, Counts>> = {}
  if (typeof raw.days === 'object' && raw.days !== null) {
    for (const [day, entry] of Object.entries(raw.days)) if (/^\d{4}-\d{2}-\d{2}$/u.test(day)) days[day] = routes(entry)
  }
  return {
    version: 1,
    since: typeof raw.since === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(raw.since) ? raw.since : null,
    days,
    archived: routes(raw.archived),
  }
}

/** Token usage across every model reply this Host made, saved per day and per model. */
export class LlmUsageLedger extends TypertRemoteService {
  static inject = ['llm']

  /** Loader validation: only test seams. */
  static Config: s<LlmUsageLedgerConfig> = s.object({
    home: s.string(),
    saveDelayMs: s.number().min(0),
  })

  private readonly file: string
  private readonly saveDelayMs: number
  private ledger: LedgerFile = { version: 1, since: null, days: {}, archived: {} }
  private loaded: Promise<void> | undefined
  private saveTimer: ReturnType<typeof setTimeout> | undefined
  private saving: Promise<void> = Promise.resolve()

  /**
   * @param ctx - Host context carrying the LLM runtime.
   * @param config - test seams only.
   */
  constructor(ctx: Context, config: LlmUsageLedgerConfig = {}) {
    super(ctx, 'llmUsage')
    this.file = join(resolveDshHome(config.home), 'usage', 'llm-usage.json')
    this.saveDelayMs = config.saveDelayMs ?? 1_500
  }

  protected [Service.init](): void {
    this.loaded = this.load()
    // Every model call passes here, whoever made it; the usage chunk carries what the provider billed.
    this.ctx.on('llm/stream', (options, next) => this.observe(options, next()))
    this.ctx.effect(() => async () => {
      if (this.saveTimer !== undefined) {
        clearTimeout(this.saveTimer)
        this.saveTimer = undefined
        await this.save()
      }
      await this.saving
    }, 'llm-usage-ledger: final save')
  }

  private async load(): Promise<void> {
    let text: string
    try {
      text = await readFile(this.file, 'utf8')
    } catch (error) {
      // No ledger yet: counting starts now.
      void error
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
    for (const [day, routes] of Object.entries(pending.days)) {
      for (const [key, counts] of Object.entries(routes)) this.addTo(day, key, counts)
    }
    this.ledger.since ??= pending.since
  }

  private async * observe(options: GenerateOptions, stream: AsyncIterable<StreamChunk>): AsyncIterable<StreamChunk> {
    let usage: TokenUsage | undefined
    try {
      for await (const chunk of stream) {
        // Adapters report the running total; the last one is what the reply cost.
        if (chunk.type === 'usage') usage = chunk.usage
        yield chunk
      }
    } finally {
      if (usage !== undefined) this.record(options.provider, options.model, usage)
    }
  }

  /**
   * Count one model reply. Normally called by the stream observer; public so a Host that meters a call outside the
   * runtime's stream can add it.
   * @param provider - provider route.
   * @param model - model id.
   * @param usage - the usage the provider reported.
   * @param at - when the reply ended; now when unset.
   */
  record(provider: string, model: string, usage: TokenUsage, at: Date = new Date()): void {
    const counts: Counts = {
      requests: 1,
      inputTokens: tokens(usage.inputTokens),
      outputTokens: tokens(usage.outputTokens),
      cacheReadTokens: tokens(usage.cacheReadTokens),
      cacheWriteTokens: tokens(usage.cacheWriteTokens),
      reasoningTokens: tokens(usage.reasoningTokens),
    }
    const day = localDay(at)
    this.addTo(day, routeKey(provider, model), counts)
    this.ledger.since ??= day
    this.scheduleSave()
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
   * Token usage today, over the last 7 and 30 days and since counting began, by model and by day, on the Host's clock.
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
    const models: LlmUsageModelRow[] = [...byModel.entries()]
      .map(([key, counts]) => ({ ...splitRoute(key), ...finish(counts) }))
      .sort((left, right) => right.totalTokens - left.totalTokens
        || left.provider.localeCompare(right.provider) || left.model.localeCompare(right.model))
      .slice(0, MAX_MODEL_ROWS)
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
