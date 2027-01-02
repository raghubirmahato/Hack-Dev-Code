/**
 * Persistent SQLite FTS5 episodic memory, procedural playbooks with outcome counts,
 * `memory_store` / `memory_recall` tools, and a fixed once-per-Session prompt digest.
 * @module @hackdevcode/dsh-memory-store
 */

import { createHash, randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { DatabaseSync, SQLInputValue, SQLOutputValue } from 'node:sqlite'
import { Context, Service } from '@hackdevcode/cordis'
import s from '@hackdevcode/schemastery'
import { resolveDshHome } from '@hackdevcode/dsh-home-paths'
import type {} from '@hackdevcode/dsh-system-prompt'
import type {} from '@hackdevcode/dsh-tools'
import { formatMemoryDigest, MEMORY_DIGEST_SECTION } from './digest.ts'
import { CALL_WORDS, folderDomain, sameJob } from './lessons.ts'
import { MemoryStoreError } from './errors.ts'
import { mergeLearned, parseLearned, readLearned } from './transfer.ts'
import type { BroughtIn, LearnedMemory } from './transfer.ts'
import { backUp, describeRepair, isDamaged, oweForgetting, renewBackups, repairDatabase } from './backup.ts'
import type { Rescue } from './backup.ts'
import { hasPassed, isStanding, mergeTags, PREFERENCE_TAG } from './preferences.ts'
import { lookStore } from './looks.ts'
import { Reflector } from './reflection.ts'
import type { MemoryStoreErrorCode } from './errors.ts'
import {
  buildFts5Query,
  MEMORY_SCHEMA_SQL,
  normalizeBm25Score,
  normalizedCosineSimilarity,
  normalizeTags,
  tellingTerms,
  tokenizeSearchTerms,
  validateEmbeddingVector,
} from './schema.ts'
import { registerMemoryTools } from './tools.ts'
import type {
  CompactEpisodesOptions,
  CompactEpisodesResult,
  Config,
  EpisodicMemory,
  EpisodicRecallHit,
  MeaningReader,
  MemoryEmbedder,
  MemoryRecallResult,
  PlaybookFilter,
  ProceduralPlaybook,
  RecallEpisodesOptions,
  StoreEpisodeInput,
  TidyMemoryResult,
  UpsertPlaybookInput,
} from './types.ts'

export { formatMemoryDigest, MEMORY_DIGEST_SECTION } from './digest.ts'
export { MemoryStoreError } from './errors.ts'
export type { MemoryStoreErrorCode }
export { buildFts5Query, normalizeBm25Score, normalizedCosineSimilarity, normalizeTags, tokenizeSearchTerms } from './schema.ts'
export { registerMemoryTools } from './tools.ts'
export { answeredObject, askModel } from './ask.ts'
export {
  backUp, describeRepair, dropBackups, isDamaged, listBackups, oweForgetting, renewBackups, repairDatabase,
} from './backup.ts'
export type { Repair, Rescue } from './backup.ts'
export type { BackupFile, BackupKeep } from './backup.ts'
export type { ModelQuestion } from './ask.ts'
export { holdsSecret, requestedText } from './lessons.ts'
export { hasPassed, sayingNot } from './preferences.ts'
export type { BroughtIn, LearnedFact, LearnedLesson, LearnedMemory } from './transfer.ts'
export type * from './types.ts'

declare module '@hackdevcode/cordis' {
  interface Context {
    memoryStore: MemoryStoreService
  }
}

type SqlRow = Record<string, SQLOutputValue>

function sqlString(row: SqlRow, key: string): string {
  const value = row[key]
  return typeof value === 'string' ? value : ''
}

function sqlNullableString(row: SqlRow, key: string): string | undefined {
  const value = row[key]
  return typeof value === 'string' ? value : undefined
}

function sqlNumber(row: SqlRow, key: string, fallback = 0): number {
  const value = row[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function sqlNullableNumber(row: SqlRow, key: string): number | undefined {
  const value = row[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** Most Session digests kept in memory; the oldest is dropped first. */
const MAX_CACHED_DIGESTS = 512

/** Facts in a digest that hold only for some requests; the rest of its room is for those that always hold. */
const MAX_OTHER_FACTS = 10

/** Room in a digest that such facts keep, however many always hold. */
const KEPT_OTHER_FACTS = 4

/** Newest memories judged by meaning in one recall. */
const MOST_JUDGED = 4000
/** A memory less near than this in meaning is unrelated. */
const LEAST_NEARNESS = 0.2
/**
 * The same for a playbook that shares no word with a request; stricter, because a wrong lesson costs more than a wrong
 * fact. Measured on 12 reworded and 15 unrelated requests, for the one lesson that stands out: 6 found, none mistaken for
 * another, and 1 brought up for nothing.
 */
export const LESSON_NEARNESS = 0.35

/** By how much a lesson must be nearer to a request than any other to be the one that is meant. */
export const LESSON_STANDS_OUT = 0.1
/** How much shared words add to what is near in meaning anyway. */
const WORDS_SHARE = 0.25

/** A playbook whose failures reach its successes plus this margin leaves the digest. */
const PLAYBOOK_RETIRE_MARGIN = 2

/** System prompt section name of the fixed learning guidance. */
export const MEMORY_GUIDANCE_SECTION = 'memory:learning-guidance'

declare module '@hackdevcode/dsh-llm/types' {
  interface MessageSourceMap {
    /** A note offering to save a Live talk task that succeeded as a playbook. */
    'memory-playbook-offer': { kind: 'memory-playbook-offer' }
  }
}

/** Prefix on injected playbook-candidate notes so tests and logs recognize them. */
export const PLAYBOOK_OFFER_PREFIX = '[Playbook candidate]'

/** Structured playbook candidate derived from a completed multi-step Live talk task. */
export interface PlaybookCandidateOffer {
  /** Session where the multi-step Live talk task succeeded. */
  readonly sessionId: string
  /** Spoken request that triggered the multi-step task. */
  readonly utterance: string
  /** Distinct tool names that succeeded during the task. */
  readonly toolNames: readonly string[]
  /** Ready-to-inject context note referencing the existing `memory_store` guidance. */
  readonly message: string
}

/** Narrow optional lookup for injecting a staged context note without coupling to `@hackdevcode/dsh-agent`. */
interface InjectableAgentRegistry {
  get(sessionId: string): { inject(message: unknown): void } | undefined
}

function isInjectableAgentRegistry(value: unknown): value is InjectableAgentRegistry {
  return typeof value === 'object' && value !== null && 'get' in value && typeof value.get === 'function'
}

function onOptionalEvent(
  ctx: Context,
  name: string,
  listener: (...args: unknown[]) => void,
): () => void {
  const rawOn: unknown = Reflect.get(ctx, 'on')
  if (typeof rawOn !== 'function') return () => undefined
  const register = rawOn as (
    this: Context,
    event: string,
    cb: (...args: unknown[]) => void,
    options?: { global?: boolean },
  ) => () => void
  return register.call(ctx, name, listener, { global: true })
}

function normalizeCandidateKey(text: string): string {
  return text.normalize('NFC').toLowerCase().replace(/\s+/gu, ' ').trim()
}

/**
 * Format a `live-talk/task-completed` outcome as a playbook candidate offer referencing the existing
 * `memory_store` learning guidance. Returns `undefined` when the payload lacks a Session id or utterance.
 * @param raw - event payload from `live-talk/task-completed`, read defensively because Live talk is optional.
 * @returns the formatted candidate offer, or `undefined` when incomplete.
 */
export function formatPlaybookCandidateOffer(raw: unknown): PlaybookCandidateOffer | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const outcome = raw as Record<string, unknown>
  const sessionId = typeof outcome['sessionId'] === 'string' ? outcome['sessionId'].trim() : ''
  const utterance = typeof outcome['utterance'] === 'string' ? outcome['utterance'].replace(/\s+/gu, ' ').trim() : ''
  if (sessionId.length === 0 || utterance.length === 0) return undefined
  const rawTools = Array.isArray(outcome['toolNames'])
    ? outcome['toolNames'].filter((name): name is string => typeof name === 'string' && name.trim().length > 0).map(name => name.trim())
    : []
  const toolNames = [...new Set(rawTools)]
  const toolNote = toolNames.length > 0 ? `; tools: ${toolNames.join(', ')}` : ''
  const recovered = Array.isArray(outcome['signals']) && outcome['signals'].includes('recovered-after-error')
  const detail = typeof outcome['detail'] === 'string' ? outcome['detail'].replace(/\s+/gu, ' ').trim().slice(0, 240) : ''
  // A task that recovered from a failed step teaches its fix: the pitfall is what failed first.
  const recoveryNote = recovered
    ? ` It recovered after a failed step${detail.length > 0 ? ` (${detail})` : ''}; record that failure and its fix as the playbook's pitfall.`
    : ''
  const message = `${PLAYBOOK_OFFER_PREFIX} Your previous multi-step Live talk task ("${utterance}"${toolNote}) succeeded.${recoveryNote} `
    + 'Following your learning guidance, if this procedure is reusable, store it as a playbook with `memory_store` '
    + '(kind: "playbook", trigger, steps, pitfalls). When it was a fixed series of desktop steps, also save them with '
    + '`desktop_playbook` so the next request replays them in one call.'
  return { sessionId, utterance, toolNames, message }
}

/** When to recall, store and score, as the model reads it; fixed, so the prompt prefix stays cached. */
export const MEMORY_GUIDANCE_TEXT = `# Learning from experience

You keep memory across Sessions with \`memory_recall\` and \`memory_store\`. Use it so the next Session starts where
this one learned:

- Before a complex task, or one that looks like earlier work, call \`memory_recall\` with its key terms.
- After you solve something non-obvious (a failure you had to diagnose, a workaround, a working procedure), store a
  playbook: a precise trigger, the steps that worked, and the pitfalls to avoid.
- When a playbook holds a ready call, such as a \`desktop_sequence\`, make that call as a whole with this task's values
  instead of its steps one by one, and look only at what it reports.
- When a playbook works, that is counted for you. When following one fails, record it with \`memory_store\` kind
  \`outcome\`, so lessons that stop working are retired.
- Store durable facts the person tells you about themselves, their projects and their preferences, never secrets.
  A message that only tells you something asks for no work: store it if it lasts, answer in a sentence, and do not
  search the computer about it.
- People also write Nepali and Hindi in Latin letters, where a short ending says NOT: Nepali "-nna", "-dina", "-ina",
  "chaina", "hunna" and Hindi "nahin", "mat". "ma masu khanna" means "I do NOT eat meat", while "ma masu khanchhu"
  means "I eat meat". Read such a sentence twice before you act on it or store it.
- When something the person says makes a stored fact wrong, store the new fact with the old one's id in \`ids\`.
- When the person asks you to forget something, find it with \`memory_recall\`, remove it with \`memory_store\` kind
  \`forget\`, and say so without repeating it. Never edit the memory files yourself.
- For a question about the person, their people, things or arrangements, call \`memory_recall\` first and nothing beside
  it: one call finds a fact in any wording. When it returns nothing, the fact is not stored; search files only when one
  is likely to hold it, otherwise say that you do not know.
- Learn the person's choices without being asked: when they state a preference or correct how you did something
  (another app, browser, site, music service, folder, wording), store it with importance 0.9 or more, so every new
  Session starts knowing it, and follow it from then on.
- A date, appointment or arrangement of theirs that they mention in passing lasts too: store it with its full date, and
  with its last day in \`until\` when it is over then. Yearly dates such as birthdays get no \`until\`.
- Never search the person's files, calendar or the memory databases for something they did not ask you to look for.
- Keep entries short, specific and verified; do not store guesses.`

/**
 * Resolve the default SQLite path for the memory store under the Hack Dev Code home directory.
 * @param home - optional home directory override.
 * @returns absolute path to `memory/memory-store.sqlite`.
 */
export function defaultMemoryStorePath(home?: string): string {
  const base = home !== undefined && home.trim().length > 0 ? home : resolveDshHome()
  return join(base, 'memory', 'memory-store.sqlite')
}

function parseJsonStringArray(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is string => typeof item === 'string')
  } catch (_corruptJson) {
    // Damaged JSON array metadata degrades to an empty list rather than breaking recall.
    return []
  }
}

function parseJsonEmbedding(raw: string | undefined): number[] | undefined {
  if (raw === undefined) return undefined
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed) || parsed.length === 0) return undefined
    if (!parsed.every((item): item is number => typeof item === 'number' && Number.isFinite(item))) return undefined
    return parsed
  } catch (_corruptEmbedding) {
    // Damaged embedding JSON is ignored so FTS5 recall continues uninterrupted.
    return undefined
  }
}

function rowToEpisode(row: SqlRow): EpisodicMemory {
  const sessionId = sqlNullableString(row, 'session_id')
  const embedding = parseJsonEmbedding(sqlNullableString(row, 'embedding_json')), archivedAt = sqlNullableNumber(row, 'archived_at')
  return {
    id: sqlString(row, 'id'),
    content: sqlString(row, 'content'),
    tags: parseJsonStringArray(sqlString(row, 'tags_json')),
    scope: sqlString(row, 'scope'),
    ...sessionId === undefined ? {} : { sessionId },
    importance: sqlNumber(row, 'importance', 0.5),
    ...embedding === undefined ? {} : { embedding },
    createdAt: sqlNumber(row, 'created_at'),
    updatedAt: sqlNumber(row, 'updated_at'),
    accessedAt: sqlNumber(row, 'accessed_at'),
    accessCount: sqlNumber(row, 'access_count'),
    ...archivedAt === undefined ? {} : { archivedAt },
  }
}

function rowToPlaybook(row: SqlRow): ProceduralPlaybook {
  const lastUsedAt = sqlNullableNumber(row, 'last_used_at'), bestCalls = sqlNullableNumber(row, 'best_calls')
  return {
    id: sqlString(row, 'id'),
    name: sqlString(row, 'name'),
    domain: sqlString(row, 'domain'),
    trigger: sqlString(row, 'trigger'),
    steps: parseJsonStringArray(sqlString(row, 'steps_json')),
    successCount: sqlNumber(row, 'success_count'),
    failureCount: sqlNumber(row, 'failure_count'),
    ...bestCalls === undefined ? {} : { bestCalls },
    ...lastUsedAt === undefined ? {} : { lastUsedAt },
    createdAt: sqlNumber(row, 'created_at'),
    updatedAt: sqlNumber(row, 'updated_at'),
  }
}

/** The playbook to keep of several: what worked most often, then in the fewest calls, then the latest. */
const BEST_PLAYBOOK_FIRST = 'success_count - failure_count DESC, best_calls IS NULL, best_calls, updated_at DESC, id'

/** The folder part of a playbook domain, or undefined for one that holds everywhere. */
const FOLDER = 'folder:'

/** The name under which a playbook is stored, and what is stored there now. */
function nameFor(db: DatabaseSync, wanted: string, domain: string): { name: string; before?: ProceduralPlaybook } {
  const read = db.prepare('SELECT * FROM procedural_playbooks WHERE name = ?')
  const short = basename(domain.slice(FOLDER.length).replaceAll('\\', '/')).toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '-').replace(/^-|-$/gu, '')
  const names = [wanted, `${wanted}-${short}`, `${wanted}-${createHash('sha256').update(domain).digest('hex').slice(0, 8)}`]
  for (const name of names) {
    const row = read.get(name)
    if (row === undefined) return { name }
    const before = rowToPlaybook(row)
    // Between one folder and "general" a lesson may move; from one folder to another it may not.
    if (before.domain === domain || !before.domain.startsWith(FOLDER) || !domain.startsWith(FOLDER)) return { name, before }
  }
  return { name: `${wanted}-${randomUUID().slice(0, 8)}` }
}

/** Drop playbooks that tell the same as a better one of their domain, which takes over how often they worked. */
function mergePlaybooks(db: DatabaseSync): number {
  const kept: ProceduralPlaybook[] = []
  let merged = 0
  for (const book of db.prepare(`SELECT * FROM procedural_playbooks ORDER BY ${BEST_PLAYBOOK_FIRST}`).all().map(rowToPlaybook)) {
    const better = kept.find(one => one.domain === book.domain && sameJob(one.steps, book.steps))
    if (better === undefined) {
      kept.push(book)
      continue
    }
    db.prepare('UPDATE procedural_playbooks SET success_count = success_count + ? WHERE id = ?').run(book.successCount, better.id)
    merged += Number(db.prepare('DELETE FROM procedural_playbooks WHERE id = ?').run(book.id).changes)
  }
  return merged
}

/** A word without its common English ending, so "invoice" finds "invoices" and "deploy" finds "deploying". */
function wordForm(word: string): string {
  return /^[a-z]+$/u.test(word) ? word.replace(/(?<=^.{4,})(?:ing|ed|es|s|e)$/u, '') : word
}

/**
 * How well a playbook fits the words of a query: whole words count, not parts of others, and one in its name or trigger
 * counts twice as much as one in its steps. The very name comes before everything else.
 */
function playbookMatchScore(playbook: ProceduralPlaybook, terms: readonly string[]): number {
  if (terms.length === 0) return 1
  const forms = (text: string): Set<string> => new Set(tokenizeSearchTerms(text).map(wordForm))
  const about = forms(`${playbook.name} ${playbook.trigger}`)
  // Every spelled-out call holds the same argument keys and tool names, so they fit any request that uses such a word.
  const rest = forms(`${playbook.domain} ${playbook.steps.join(' ').replace(CALL_WORDS, ' ')}`)
  let hits = 0
  for (const form of terms.map(wordForm)) hits += about.has(form) ? 2 : rest.has(form) ? 1 : 0
  return hits / terms.length + (tellingTerms(playbook.name).join(' ') === terms.join(' ') ? 1 : 0)
}

/** The fact that holds exactly this sentence in a scope, if one does. */
function sameEpisode(db: DatabaseSync, content: string, scope: string): EpisodicMemory | undefined {
  const row = db.prepare('SELECT * FROM episodic_memories WHERE content = ? AND scope = ? LIMIT 1').get(content, scope)
  return row === undefined ? undefined : rowToEpisode(row)
}

function runInTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE;')
  try {
    const result = fn()
    db.exec('COMMIT;')
    return result
  } catch (error) {
    try {
      db.exec('ROLLBACK;')
    } catch (_rollbackFailed) {
      // Best-effort rollback before propagating the primary database failure.
    }
    throw error
  }
}

/** Delay before the first tidy after start, so it does not compete with startup work. */
const TIDY_FIRST_DELAY_MS = 10 * 60_000

/**
 * Cordis service owning persistent episodic memories (SQLite FTS5 + optional vectors),
 * procedural playbooks with success/failure tracking, model-facing memory tools,
 * and a fixed once-per-Session prompt digest that preserves LLM KV prompt caching.
 */
export class MemoryStoreService extends Service {
  /** Plugin configuration schema validated by the Cordis loader. */
  static Config: s<Config> = s.object({
    dbPath: s.string().description('Explicit SQLite path for memory storage; defaults to <DSH_HOME>/memory/memory-store.sqlite.'),
    home: s.string().description('Test seam: overrides the Hack Dev Code home directory when dbPath is unset.'),
    vectors: s.boolean().default(false).description('Enable optional vector cosine similarity scoring blended with FTS5 (off by default).'),
    vectorWeight: s.number().min(0).max(1).default(0.5).description('Weight applied to vector cosine similarity when vectors are enabled.'),
    digestMaxEpisodes: s.natural().min(0).max(100).default(24).description('Maximum episodic facts included in each Session fixed prompt digest.'),
    digestMaxPlaybooks: s.natural().min(0).max(100).default(8).description('Maximum procedural playbooks included in each Session fixed prompt digest.'),
    digestMaxChars: s.natural().min(100).max(20_000).default(3_600).description('Maximum character length of each Session fixed prompt digest.'),
    tidyIntervalHours: s.natural().max(24 * 30).default(24).description('Hours between automatic memory tidies (merge duplicates, drop stale entries); 0 turns them off.'),
    staleDays: s.natural().min(1).default(180).description('Days without recall after which the tidy sets a low-importance memory aside; a search still finds it.'),
    learnFromTasks: s.boolean().default(true).description('After a finished task that took some work, store what a later task should know as a playbook.'),
    learnPreferences: s.boolean().default(true).description('Remember lasting preferences and corrections a person states, and replace what they change.'),
    reflectAfterSeconds: s.natural().max(3600).default(45).description('Quiet seconds after which one short call looks back on a conversation for lessons and preferences; 0 looks back after every turn.'),
    lessonMinToolCalls: s.natural().min(1).default(3).description('Tool calls a task needs before a lesson is looked for.'),
    maxEpisodes: s.natural().min(1).default(5_000).description('Most episodic memories that come up by themselves; the tidy sets the least important beyond it aside.'),
  })

  /** Path of the SQLite file backing this store. */
  readonly dbPath: string
  /** Whether vector cosine similarity scoring is enabled by default. */
  readonly vectorsEnabled: boolean
  private readonly vectorWeight: number
  private readonly digestMaxEpisodes: number
  private readonly digestMaxPlaybooks: number
  private readonly digestMaxChars: number
  private readonly tidyIntervalHours: number
  private readonly staleDays: number
  private readonly maxEpisodes: number
  private readonly learnFromTasks: boolean
  private readonly learnPreferences: boolean
  private readonly lessonMinToolCalls: number
  private readonly reflectAfterSeconds: number
  private reflector: Reflector | undefined
  private db: DatabaseSync | undefined
  private opening: Promise<DatabaseSync> | undefined
  private openEpoch = 0
  /** Whether a damaged file was replaced in this process already. */
  private repaired = false
  /** The exchange of a damaged file while it goes on; tells whether it worked. */
  private mending: Promise<boolean> | undefined
  private embedder: MemoryEmbedder | undefined
  private meaning: MeaningReader | undefined
  private readonly sessionDigests = new Map<string, string>()
  private readonly offeredPlaybooks = new Set<string>()

  /**
   * Create the memory store service.
   * @param ctx - Host Cordis context owning the service lifecycle.
   * @param config - database path, vector toggle, and digest budget settings.
   */
  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'memoryStore')
    this.dbPath = config.dbPath !== undefined && config.dbPath.trim().length > 0
      ? config.dbPath
      : defaultMemoryStorePath(config.home)
    this.vectorsEnabled = config.vectors ?? false
    const rawWeight = config.vectorWeight ?? 0.5
    this.vectorWeight = Number.isFinite(rawWeight) ? Math.max(0, Math.min(1, rawWeight)) : 0.5
    this.digestMaxEpisodes = config.digestMaxEpisodes ?? 24
    this.digestMaxPlaybooks = config.digestMaxPlaybooks ?? 8
    this.digestMaxChars = config.digestMaxChars ?? 3_600
    this.tidyIntervalHours = config.tidyIntervalHours ?? 24
    this.staleDays = config.staleDays ?? 180
    this.maxEpisodes = config.maxEpisodes ?? 5_000
    this.learnFromTasks = config.learnFromTasks ?? true
    this.learnPreferences = config.learnPreferences ?? true
    this.reflectAfterSeconds = config.reflectAfterSeconds ?? 45
    this.lessonMinToolCalls = config.lessonMinToolCalls ?? 3
  }

  protected [Service.init](): void {
    // Tidy a while after start, then on the interval, so memory does not fill with copies and long-unused trivia.
    if (this.tidyIntervalHours > 0) {
      const tidy = (): void => {
        // First the copy: what the tidy does wrong can then be undone.
        void this.backUp().catch((error: unknown) => {
          this.ctx.logger.warn('memory-store: no backup copy was made: %s', error instanceof Error ? error.message : String(error))
        }).then(() => this.tidyMemory()).then(
          (result) => {
            if (result.mergedDuplicates + result.droppedStale > 0) {
              this.ctx.logger.info('memory-store: tidy merged %d duplicates and set %d unused memories aside; %d remain',
                result.mergedDuplicates, result.droppedStale, result.remaining)
            }
          },
          (error: unknown) => { this.ctx.logger.warn('memory-store: tidy failed: %s', error instanceof Error ? error.message : String(error)) },
        )
      }
      this.ctx.effect(() => {
        const first = setTimeout(tidy, TIDY_FIRST_DELAY_MS)
        const every = setInterval(tidy, this.tidyIntervalHours * 3_600_000)
        first.unref()
        every.unref()
        return () => {
          clearTimeout(first)
          clearInterval(every)
        }
      }, 'memory-store: scheduled tidy')
    }

    this.ctx.inject(['tools'], (scope) => {
      const dispose = registerMemoryTools(scope, this)
      scope.effect(() => dispose, 'memory-store: unregister tools')
    })

    this.ctx.inject(['systemPrompt'], (scope) => {
      // Fixed text: when to recall, store and score, so experience carries from one Session to the next.
      scope.systemPrompt.section({
        name: MEMORY_GUIDANCE_SECTION,
        order: scope.systemPrompt.getSectionOrder('TOOL_GOAL') - 50,
        interpolate: false,
        text: MEMORY_GUIDANCE_TEXT,
      })
      const order = scope.systemPrompt.getSectionOrder('CUSTOM_INSTRUCTIONS') + 50
      scope.on('system-prompt/assemble', async (_assembly, context, next) => {
        const result = await next()
        const sessionId = context.session?.id
        if (sessionId === undefined || sessionId.length === 0) return result
        if (result.sections.some(section => section.name === MEMORY_DIGEST_SECTION)) return result
        const digest = await this.getSessionDigest(sessionId, context.session?.header.cwd)
        if (digest.length === 0) return result
        return {
          ...result,
          sections: [
            ...result.sections,
            {
              name: MEMORY_DIGEST_SECTION,
              order,
              text: digest,
              interpolate: false,
            },
          ],
        }
      })
    })

    // Offer successful multi-step Live talk tasks as playbook candidates using the existing `memory_store` guidance.
    const stopLiveTalkOffers = onOptionalEvent(this.ctx, 'live-talk/task-completed', (raw: unknown) => {
      void this.offerPlaybookCandidate(raw).catch((error: unknown) => {
        this.ctx.logger.warn('memory-store: failed to offer Live talk playbook candidate: %s', String(error))
      })
    })

    if (this.learnFromTasks || this.learnPreferences) {
      this.ctx.inject(['llm', 'sessions'], (scope) => {
        const reflector = new Reflector(scope, this, {
          lessons: this.learnFromTasks, preferences: this.learnPreferences, minCalls: this.lessonMinToolCalls,
          restMs: this.reflectAfterSeconds * 1000,
        }, lookStore((operation, step) => this.runDb(operation, step)))
        scope.on('session/event', (session, event) => { reflector.observe(session, event) })
        this.reflector = reflector
        scope.effect(() => () => {
          this.reflector = undefined
          reflector.close()
        }, 'memory-store: stop looking back')
      })
    }
    // Digests outlive a Session's disposal: an idle Session released from memory and resumed later must read the same
    // prompt prefix, or its prompt cache is lost. The cache is bounded instead (MAX_CACHED_DIGESTS).
    this.ctx.effect(() => () => {
      stopLiveTalkOffers()
      this.sessionDigests.clear()
      this.offeredPlaybooks.clear()
      this.close()
    }, 'memory-store: close sqlite and clear session digests')
  }

  /**
   * Offer a completed multi-step Live talk task as a playbook candidate on its live Agent, skipping tasks that
   * already match a stored playbook or were already offered in that Session. Stages the note via `agent.inject()`
   * so it does not open an extra turn or mutate the system prompt.
   * @param raw - `live-talk/task-completed` event payload.
   * @returns the staged candidate offer, or `undefined` when ignored or deduplicated.
   */
  async offerPlaybookCandidate(raw: unknown): Promise<PlaybookCandidateOffer | undefined> {
    const offer = formatPlaybookCandidateOffer(raw)
    if (offer === undefined) return undefined
    const normalizedUtterance = normalizeCandidateKey(offer.utterance)
    const offerKey = `${offer.sessionId}\0${normalizedUtterance}`
    if (this.offeredPlaybooks.has(offerKey)) return undefined

    const existing = await this.listPlaybooks({ query: offer.utterance, limit: 10 })
    const alreadyStored = existing.some(playbook =>
      normalizeCandidateKey(playbook.trigger) === normalizedUtterance
      || normalizeCandidateKey(playbook.name) === normalizedUtterance,
    )
    if (alreadyStored) return undefined

    this.offeredPlaybooks.add(offerKey)
    if (this.offeredPlaybooks.size > MAX_CACHED_DIGESTS) {
      const oldest = this.offeredPlaybooks.values().next().value
      if (oldest !== undefined) this.offeredPlaybooks.delete(oldest)
    }

    const agents: unknown = this.ctx.get('agents')
    if (isInjectableAgentRegistry(agents)) {
      const agent = agents.get(offer.sessionId)
      if (agent !== undefined && typeof agent.inject === 'function') {
        agent.inject(Object.freeze({
          id: randomUUID(),
          role: 'user',
          content: Object.freeze([Object.freeze({ type: 'text', text: offer.message })]),
          source: Object.freeze({ kind: 'memory-playbook-offer' }),
        }))
      }
    }
    return offer
  }

  /**
   * Wait for lessons that are being written, for a run that ends right after its answer: closing the Host drops them.
   * @param timeoutMs - longest wait.
   */
  async finishLessons(timeoutMs: number = 60_000): Promise<void> {
    await this.reflector?.settle(timeoutMs)
  }

  /**
   * Configure or clear the optional runtime embedder used when vector recall is enabled.
   * @param embedder - embedding callback, or `undefined` to unset.
   */
  setEmbedder(embedder: MemoryEmbedder | undefined): void {
    this.embedder = embedder
  }

  /**
   * Let memories be found by what they mean, not only by the words they share with a request.
   * @param reader - judges nearness in meaning, or `undefined` to go by words alone.
   */
  setMeaning(reader: MeaningReader | undefined): void {
    this.meaning = reader
  }

  private async open(): Promise<DatabaseSync> {
    // Nobody opens the file while it is exchanged.
    await this.mending
    if (this.db !== undefined) return this.db
    if (this.opening !== undefined) return this.opening
    const epoch = this.openEpoch
    this.opening = (async () => {
      let db: DatabaseSync | undefined
      try {
        if (this.dbPath !== ':memory:') {
          await mkdir(dirname(this.dbPath), { recursive: true })
        }
        const sqlite = await import('node:sqlite')
        if (epoch !== this.openEpoch) {
          throw new MemoryStoreError('Memory store was closed while opening SQLite database', 'MEMORY_DB_ERROR')
        }
        db = new sqlite.DatabaseSync(this.dbPath)
        db.exec('PRAGMA busy_timeout = 5000;')
        db.exec('PRAGMA journal_mode = WAL;')
        db.exec('PRAGMA synchronous = NORMAL;')
        // What is deleted is overwritten, in the table and in its search index.
        db.exec('PRAGMA secure_delete = ON;')
        db.exec(MEMORY_SCHEMA_SQL)
        // Databases from before facts could be set aside.
        if (!db.prepare('PRAGMA table_info(episodic_memories)').all().some(column => column['name'] === 'archived_at')) {
          db.exec('ALTER TABLE episodic_memories ADD COLUMN archived_at INTEGER;')
        }
        // Databases from before runs were measured.
        if (!db.prepare('PRAGMA table_info(procedural_playbooks)').all().some(column => column['name'] === 'best_calls')) {
          db.exec('ALTER TABLE procedural_playbooks ADD COLUMN best_calls INTEGER;')
        }
        db.exec("INSERT INTO episodic_memories_fts(episodic_memories_fts, rank) VALUES('secure-delete', 1);")
        if (epoch !== this.openEpoch) {
          db.close()
          throw new MemoryStoreError('Memory store was closed while initializing SQLite database', 'MEMORY_DB_ERROR')
        }
        this.db = db
        return db
      } catch (error) {
        if (db !== undefined && this.db !== db) {
          try {
            db.close()
          } catch (_closeFailed) {
            // Closing a partially initialized handle is best-effort before surfacing the primary error.
          }
        }
        if (error instanceof MemoryStoreError) throw error
        if (isDamaged(error) && !this.repaired && this.dbPath !== ':memory:') {
          await this.repair()
          this.opening = undefined
          return this.open()
        }
        throw new MemoryStoreError(
          `Failed to open memory store SQLite database at "${this.dbPath}": ${error instanceof Error ? error.message : String(error)}`,
          'MEMORY_DB_ERROR',
          { cause: error },
        )
      }
    })().finally(() => {
      this.opening = undefined
    })
    return this.opening
  }

  private async runDb<T>(operation: string, fn: (db: DatabaseSync) => T): Promise<T> {
    const db = await this.open()
    try {
      return fn(db)
    } catch (error) {
      if (error instanceof MemoryStoreError) throw error
      if (isDamaged(error) && await this.mend()) return this.runDb(operation, fn)
      throw new MemoryStoreError(
        `Memory store SQLite failure during ${operation}: ${error instanceof Error ? error.message : String(error)}`,
        'MEMORY_DB_ERROR',
        { cause: error },
      )
    }
  }

  /**
   * Store or update an episodic memory indexed in SQLite FTS5.
   * When `vectors` is enabled and no explicit `embedding` is provided, calls the
   * configured embedder if present.
   * @param input - fact content, optional tags, scope, sessionId, importance, and embedding.
   * @returns the persisted episodic memory record.
   */
  async storeEpisode(input: StoreEpisodeInput): Promise<EpisodicMemory> {
    const content = input.content.normalize('NFC').trim()
    if (content.length === 0) {
      throw new MemoryStoreError('Episodic memory content must be non-empty', 'MEMORY_INVALID_ARGUMENT')
    }
    const importance = input.importance ?? 0.5
    if (!Number.isFinite(importance) || importance < 0 || importance > 1) {
      throw new MemoryStoreError('Episodic memory importance must be a finite number between 0 and 1', 'MEMORY_INVALID_ARGUMENT')
    }

    const given = input.id?.trim() ?? ''
    const tags = normalizeTags(input.tags)
    const scope = input.scope !== undefined && input.scope.trim().length > 0 ? input.scope.trim() : 'global'
    const sessionId = input.sessionId !== undefined && input.sessionId.trim().length > 0 ? input.sessionId.trim() : null

    let embedding: number[] | undefined
    if (input.embedding !== undefined) {
      embedding = validateEmbeddingVector(input.embedding, 'episode embedding')
    } else if (this.vectorsEnabled && this.embedder !== undefined) {
      const known = given === '' ? await this.runDb('storeEpisode', db => sameEpisode(db, content, scope)) : undefined
      const computed = await this.embedder(`${content} ${normalizeTags(mergeTags(known?.tags ?? [], tags)).join(' ')}`.trim())
      embedding = validateEmbeddingVector(computed, 'computed episode embedding')
    }
    const embeddingJson = embedding === undefined ? null : JSON.stringify(embedding)

    return this.runDb('storeEpisode', (db) => {
      const now = Date.now()
      // The same sentence again is the same fact: it keeps its tags and importance and gains what is new.
      const same = given === '' ? sameEpisode(db, content, scope) : undefined
      const id = given !== '' ? given : same?.id ?? randomUUID()
      const allTags = normalizeTags(mergeTags(same?.tags ?? [], tags))
      const weight = Math.max(importance, same?.importance ?? 0)
      db.prepare(
        `INSERT INTO episodic_memories (
           id, content, tags, tags_json, scope, session_id, importance, embedding_json,
           created_at, updated_at, accessed_at, access_count
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
         ON CONFLICT(id) DO UPDATE SET
           -- Told again, it holds again, and was not unused for long.
           archived_at = NULL,
           accessed_at = excluded.accessed_at,
           content = excluded.content,
           tags = excluded.tags,
           tags_json = excluded.tags_json,
           scope = excluded.scope,
           session_id = COALESCE(excluded.session_id, episodic_memories.session_id),
           importance = excluded.importance,
           embedding_json = CASE
             WHEN excluded.embedding_json IS NOT NULL THEN excluded.embedding_json
             WHEN excluded.content = episodic_memories.content AND excluded.tags = episodic_memories.tags
               THEN episodic_memories.embedding_json
             ELSE NULL
           END,
           updated_at = excluded.updated_at`,
      ).run(id, content, allTags.join(' '), JSON.stringify(allTags), scope, sessionId, weight, embeddingJson, now, now, now)

      const row = db.prepare('SELECT * FROM episodic_memories WHERE id = ?').get(id)
      if (row === undefined) {
        throw new MemoryStoreError(`Failed to read stored episodic memory "${id}"`, 'MEMORY_DB_ERROR')
      }
      return rowToEpisode(row)
    })
  }

  /**
   * Search episodic memories via SQLite FTS5 BM25 ranking, optionally blended with
   * cosine similarity when vector mode is enabled.
   * @param query - search phrase or keywords.
   * @param options - result limit, scope/tag/importance filters, and optional vector override.
   * @returns ranked episodic recall hits ordered by descending score.
   */
  async recallEpisodes(query: string, options: RecallEpisodesOptions = {}): Promise<EpisodicRecallHit[]> {
    const limit = options.limit ?? 10
    if (!Number.isInteger(limit) || limit < 1) {
      throw new MemoryStoreError('recallEpisodes limit must be a positive integer', 'MEMORY_INVALID_ARGUMENT')
    }
    if (
      options.minImportance !== undefined
      && (!Number.isFinite(options.minImportance) || options.minImportance < 0 || options.minImportance > 1)
    ) {
      throw new MemoryStoreError('recallEpisodes minImportance must be a finite number between 0 and 1', 'MEMORY_INVALID_ARGUMENT')
    }
    const requiredTags = normalizeTags(options.tags)
    const useVectors = options.useVectors ?? this.vectorsEnabled
    let queryEmbedding: number[] | undefined
    if (useVectors) {
      if (options.embedding !== undefined) {
        queryEmbedding = validateEmbeddingVector(options.embedding, 'query embedding')
      } else if (this.embedder !== undefined && query.trim().length > 0) {
        const computed = await this.embedder(query.trim())
        queryEmbedding = validateEmbeddingVector(computed, 'computed query embedding')
      }
    }

    return this.runDb('recallEpisodes', (db) => {
      const ftsQuery = buildFts5Query(query)
      const candidates = new Map<string, { memory: EpisodicMemory; ftsScore: number; vectorScore?: number }>()

      const whereClauses: string[] = options.archived === true ? [] : ['m.archived_at IS NULL']
      const filterParams: SQLInputValue[] = []
      if (options.scope !== undefined && options.scope.trim().length > 0) {
        whereClauses.push('m.scope = ?')
        filterParams.push(options.scope.trim())
      }
      if (options.minImportance !== undefined) {
        whereClauses.push('m.importance >= ?')
        filterParams.push(options.minImportance)
      }
      for (const tag of requiredTags) {
        whereClauses.push('EXISTS (SELECT 1 FROM json_each(m.tags_json) WHERE value = ?)')
        filterParams.push(tag)
      }
      const filterSql = whereClauses.length > 0 ? ` AND ${whereClauses.join(' AND ')}` : ''

      if (ftsQuery !== undefined) {
        const ftsRows = db.prepare(
          `SELECT m.*, bm25(episodic_memories_fts) AS rank
           FROM episodic_memories_fts
           JOIN episodic_memories AS m ON m.rowid = episodic_memories_fts.rowid
           WHERE episodic_memories_fts MATCH ?${filterSql}
           ORDER BY rank ASC, m.importance DESC, m.updated_at DESC
           LIMIT ?`,
        ).all(ftsQuery, ...filterParams, Math.max(limit * 4, 40))

        for (const row of ftsRows) {
          const memory = rowToEpisode(row)
          if (!requiredTags.every(tag => memory.tags.includes(tag))) continue
          candidates.set(memory.id, {
            memory,
            ftsScore: normalizeBm25Score(sqlNumber(row, 'rank', 0)),
          })
        }
      } else if (queryEmbedding === undefined) {
        const wherePlain = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : ''
        const recentRows = db.prepare(
          `SELECT m.* FROM episodic_memories AS m
           ${wherePlain}
           ORDER BY m.importance DESC, m.updated_at DESC, m.id ASC
           LIMIT ?`,
        ).all(...filterParams, Math.max(limit * 2, 20))

        for (const row of recentRows) {
          const memory = rowToEpisode(row)
          if (!requiredTags.every(tag => memory.tags.includes(tag))) continue
          candidates.set(memory.id, { memory, ftsScore: 0.5 })
        }
      }

      if (queryEmbedding !== undefined) {
        const vecWhere = ['m.embedding_json IS NOT NULL', ...whereClauses].join(' AND ')
        const vecRows = db.prepare(
          `SELECT m.* FROM episodic_memories AS m WHERE ${vecWhere}`,
        ).all(...filterParams)

        for (const row of vecRows) {
          const memory = rowToEpisode(row)
          if (!requiredTags.every(tag => memory.tags.includes(tag))) continue
          if (memory.embedding === undefined) continue
          const sim = normalizedCosineSimilarity(queryEmbedding, memory.embedding)
          if (sim === undefined) continue
          const existing = candidates.get(memory.id)
          if (existing !== undefined) {
            existing.vectorScore = sim
          } else {
            candidates.set(memory.id, { memory, ftsScore: 0, vectorScore: sim })
          }
        }
      }

      // A lesson written in other words than the request counts by its meaning.
      const nearness = new Map<string, number>()
      if (this.meaning !== undefined && queryEmbedding === undefined && ftsQuery !== undefined) {
        const rows = db.prepare(
          `SELECT m.* FROM episodic_memories AS m ${whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : ''}
           ORDER BY m.updated_at DESC LIMIT ?`,
        ).all(...filterParams, MOST_JUDGED).map(rowToEpisode)
        const values = this.meaning.nearness(query, rows.map(memory => memory.content))
        for (const [index, memory] of rows.entries()) {
          const value = values[index] ?? 0
          const known = candidates.has(memory.id)
          if (!known && value < LEAST_NEARNESS) continue
          nearness.set(memory.id, value)
          if (!known) candidates.set(memory.id, { memory, ftsScore: 0 })
        }
      }
      const bestWords = Math.max(0, ...[...candidates.values()].map(entry => entry.ftsScore)) || 1

      const ranked: EpisodicRecallHit[] = []
      for (const entry of candidates.values()) {
        const vectorScore = entry.vectorScore
        const near = nearness.get(entry.memory.id)
        // One shared word that means something else here brings nothing back.
        if (near !== undefined && near < LEAST_NEARNESS / 2) continue
        const baseScore = vectorScore !== undefined
          ? (1 - this.vectorWeight) * entry.ftsScore + this.vectorWeight * vectorScore
          : near !== undefined ? Math.min(1, near * (1 + WORDS_SHARE * entry.ftsScore / bestWords)) : entry.ftsScore
        const importanceBoost = 1 + entry.memory.importance * 0.1
        const score = Math.min(1, baseScore * importanceBoost)
        ranked.push({
          memory: entry.memory,
          score,
          ftsScore: entry.ftsScore,
          ...vectorScore === undefined ? {} : { vectorScore },
        })
      }

      ranked.sort((a, b) =>
        b.score - a.score
        || b.memory.importance - a.memory.importance
        || b.memory.updatedAt - a.memory.updatedAt
        || a.memory.id.localeCompare(b.memory.id),
      )

      const top = ranked.slice(0, limit)
      if (top.length > 0 && options.silent !== true) {
        const now = Date.now()
        runInTransaction(db, () => {
          const touchStmt = db.prepare(
            'UPDATE episodic_memories SET accessed_at = ?, access_count = access_count + 1 WHERE id = ?',
          )
          for (const hit of top) {
            touchStmt.run(now, hit.memory.id)
          }
        })
        return top.map(hit => ({
          ...hit,
          memory: {
            ...hit.memory,
            accessedAt: now,
            accessCount: hit.memory.accessCount + 1,
          },
        }))
      }
      return top
    })
  }

  /**
   * Every remembered preference, the latest first, also those an agent stored without the tag, and what is still to come.
   * @returns episodic memories tagged as preferences, stored as important as one, or with a last day; none that has passed.
   */
  async preferences(): Promise<EpisodicMemory[]> {
    return this.runDb('preferences', db => db.prepare(
      `SELECT m.* FROM episodic_memories AS m WHERE m.archived_at IS NULL AND (m.importance >= 0.9
       OR EXISTS (SELECT 1 FROM json_each(m.tags_json) WHERE value = ? OR value LIKE 'until:%'))
       ORDER BY m.updated_at DESC, m.id ASC`,
    ).all(PREFERENCE_TAG).map(rowToEpisode).filter(fact => !hasPassed(fact)))
  }

  /**
   * Facts about the person, their people and their things, the most important and latest first, without what has passed.
   * @param limit - most facts.
   * @param except - ids to leave out.
   * @returns the facts.
   */
  async aboutPerson(limit: number, except: ReadonlySet<string>): Promise<EpisodicMemory[]> {
    const rows = await this.runDb('aboutPerson', db => db.prepare(
      `SELECT * FROM episodic_memories WHERE archived_at IS NULL AND (content LIKE '%user%' OR content LIKE '%person%')
       ORDER BY importance DESC, updated_at DESC, id ASC LIMIT 500`,
    ).all().map(rowToEpisode))
    const about = /\b(?:user|person)(?:'s)?\b/iu
    return rows.filter(fact => !hasPassed(fact) && !except.has(fact.id) && about.test(fact.content)).slice(0, limit)
  }

  /**
   * Delete one episodic memory by identifier.
   * @param id - episodic memory identifier.
   * @returns `true` if a row was deleted, `false` if no matching row existed.
   */
  async deleteEpisode(id: string): Promise<boolean> {
    return this.runDb('deleteEpisode', (db) => {
      const info = db.prepare('DELETE FROM episodic_memories WHERE id = ?').run(id)
      return Number(info.changes) > 0
    })
  }

  /**
   * Set facts aside: they no longer come up by themselves, a search that asks for them still finds them, and telling
   * one again brings it back.
   * @param ids - ids of facts.
   * @returns how many were set aside.
   */
  async archiveEpisodes(ids: readonly string[]): Promise<number> {
    if (ids.length === 0) return 0
    return this.runDb('archiveEpisodes', db => runInTransaction(db, () => {
      const set = db.prepare('UPDATE episodic_memories SET archived_at = ? WHERE id = ? AND archived_at IS NULL')
      const now = Date.now()
      return ids.reduce((count, id) => count + Number(set.run(now, id).changes), 0)
    }))
  }

  /**
   * Make today's copy of the memory file, unless there is one.
   * @param again - replace today's copy.
   * @returns the copy's path, or undefined when nothing had to be made.
   */
  async backUp(again: boolean = false): Promise<string | undefined> {
    try {
      return await backUp(await this.open(), this.dbPath, Date.now(), again)
    } catch (error) {
      // Copying reads every page, so damage that no search has met yet shows here.
      if (isDamaged(error) && await this.mend()) return backUp(await this.open(), this.dbPath, Date.now(), again)
      throw error
    }
  }

  /**
   * Carry what a damaged file still gives into a new one, once in this process, so that damage which comes back at once
   * starts no endless exchange.
   * @param except - ids that were forgotten and must not come back from a copy.
   * @returns whether the memory goes on with a good file.
   */
  private async mend(except?: ReadonlySet<string>): Promise<boolean> {
    if (this.mending !== undefined) return this.mending
    if (this.repaired || this.dbPath === ':memory:') return false
    this.close()
    this.mending = this.repair({
      prepare: (db) => { db.exec(MEMORY_SCHEMA_SQL) },
      tables: ['episodic_memories', 'procedural_playbooks', 'pending_looks'],
      fromCopy: true,
      ...except === undefined ? {} : { except },
    }).then(() => true, (error: unknown) => {
      // On Windows another process that has the file open keeps it from being exchanged: it goes on as it was.
      this.ctx.logger.warn('memory-store: the memory file is damaged and could not be mended: %s', error)
      return false
    }).finally(() => { this.mending = undefined })
    return this.mending
  }

  private async repair(rescue?: Rescue): Promise<void> {
    this.repaired = true
    const said = describeRepair(await repairDatabase(this.dbPath, rescue), 'the memory file', this.dbPath)
    if (said !== undefined) this.ctx.logger.warn(`memory-store: ${said}`)
  }

  /**
   * Remove facts and playbooks for good: their text is overwritten in the database file, not only unlisted.
   * @param ids - ids of facts, or names or ids of playbooks.
   * @returns which were removed and which were not stored.
   */
  async forget(ids: readonly string[]): Promise<{ removed: string[]; missing: string[] }> {
    const result = await this.runDb('forget', (db) => {
      const removed: string[] = []
      const missing: string[] = []
      runInTransaction(db, () => {
        const fact = db.prepare('DELETE FROM episodic_memories WHERE id = ?')
        const playbook = db.prepare('DELETE FROM procedural_playbooks WHERE id = ? OR name = ?')
        for (const id of ids) {
          const gone = Number(fact.run(id).changes) + Number(playbook.run(id, id).changes) > 0
          ;(gone ? removed : missing).push(id)
        }
      })
      // The write-ahead log still holds the text until it is folded into the file and emptied.
      if (removed.length > 0) db.exec('PRAGMA wal_checkpoint(TRUNCATE);')
      return { removed, missing }
    })
    if (result.removed.length > 0) {
      // Every copy still holds it.
      let trouble = await renewBackups(await this.open(), this.dbPath, ids)
      if (isDamaged(trouble) && await this.mend(new Set(ids))) trouble = await renewBackups(await this.open(), this.dbPath, ids)
      if (trouble !== undefined) {
        await oweForgetting(this.dbPath, ids)
        this.ctx.logger.warn('memory-store: older copies may still hold what was forgotten; they go with the next copy: %s',
          trouble instanceof Error ? trouble.message : JSON.stringify(trouble))
      }
    }
    return result
  }

  /**
   * Everything the memory holds, as plain data to keep or to take to another computer.
   * @returns facts, set-aside ones too, and lessons.
   */
  async exportLearned(): Promise<LearnedMemory> {
    return this.runDb('exportLearned', readLearned)
  }

  /**
   * Add what another memory held and this one does not know yet; nothing here is lost or replaced by something older.
   * @param raw - an exported memory, as read from a file.
   * @returns how much was new or newer.
   */
  async importLearned(raw: unknown): Promise<BroughtIn> {
    const learned = parseLearned(raw)
    return this.runDb('importLearned', db => runInTransaction(db, () => mergeLearned(db, learned, nameFor)))
  }

  /**
   * Tidy episodic memory: merge exact duplicates (same scope and the same text once case and spacing are ignored) into
   * the most important, most recently used copy, then set memories aside that are below importance 0.5 and were not
   * recalled for `staleDays`, and the least important beyond `maxEpisodes`. Nothing but copies is deleted.
   * @returns what was merged and set aside.
   */
  async tidyMemory(): Promise<TidyMemoryResult> {
    const mergedDuplicates = await this.runDb('tidyMemory', db => runInTransaction(db, () => {
      const rows = db.prepare(
        'SELECT id, scope, content FROM episodic_memories ORDER BY archived_at IS NOT NULL, importance DESC, accessed_at DESC, id ASC',
      ).all() as { id: string; scope: string; content: string }[]
      const seen = new Set<string>()
      const remove = db.prepare('DELETE FROM episodic_memories WHERE id = ?')
      let merged = 0
      for (const row of rows) {
        const key = `${row.scope}\0${row.content.toLowerCase().replace(/\s+/gu, ' ').trim()}`
        if (!seen.has(key)) {
          seen.add(key)
          continue
        }
        merged += Number(remove.run(row.id).changes)
      }
      return merged + mergePlaybooks(db)
    }))
    const compacted = await this.compactEpisodes({
      olderThanMs: this.staleDays * 86_400_000,
      minImportance: 0.5,
      maxEntries: this.maxEpisodes,
      archive: true,
    })
    return { mergedDuplicates, droppedStale: compacted.deletedCount, remaining: compacted.remainingCount }
  }

  /**
   * Prune old or excess low-importance episodic memories while keeping the FTS5 index synchronized.
   * @param options - retention limits (`maxEntries`, `olderThanMs`, `minImportance`, `scope`).
   * @returns counts of deleted and remaining episodic records.
   */
  async compactEpisodes(options: CompactEpisodesOptions = {}): Promise<CompactEpisodesResult> {
    if (options.olderThanMs !== undefined && (!Number.isFinite(options.olderThanMs) || options.olderThanMs < 0)) {
      throw new MemoryStoreError('compactEpisodes olderThanMs must be a non-negative finite number', 'MEMORY_INVALID_ARGUMENT')
    }
    if (
      options.minImportance !== undefined
      && (!Number.isFinite(options.minImportance) || options.minImportance < 0 || options.minImportance > 1)
    ) {
      throw new MemoryStoreError('compactEpisodes minImportance must be a finite number between 0 and 1', 'MEMORY_INVALID_ARGUMENT')
    }
    if (options.maxEntries !== undefined && (!Number.isInteger(options.maxEntries) || options.maxEntries < 0)) {
      throw new MemoryStoreError('compactEpisodes maxEntries must be a non-negative integer', 'MEMORY_INVALID_ARGUMENT')
    }

    // Set aside or deleted, a fact that is out of the way already is not counted again.
    const remove = options.archive === true
      ? `UPDATE episodic_memories SET archived_at = ${String(Date.now())} WHERE archived_at IS NULL AND`
      : 'DELETE FROM episodic_memories WHERE archived_at IS NULL AND'
    return this.runDb('compactEpisodes', db => runInTransaction(db, () => {
      let deletedCount = 0
      const scope = options.scope !== undefined && options.scope.trim().length > 0 ? options.scope.trim() : undefined

      if (options.olderThanMs !== undefined) {
        const cutoff = Date.now() - options.olderThanMs
        const clauses = ['accessed_at < ?']
        const params: SQLInputValue[] = [cutoff]
        if (options.minImportance !== undefined) {
          clauses.push('importance < ?')
          params.push(options.minImportance)
        }
        if (scope !== undefined) {
          clauses.push('scope = ?')
          params.push(scope)
        }
        const info = db.prepare(`${remove} ${clauses.join(' AND ')}`).run(...params)
        deletedCount += Number(info.changes)
      }

      if (options.maxEntries !== undefined) {
        const countSql = scope === undefined
          ? 'SELECT COUNT(*) AS count FROM episodic_memories WHERE archived_at IS NULL'
          : 'SELECT COUNT(*) AS count FROM episodic_memories WHERE archived_at IS NULL AND scope = ?'
        const countRow = (scope === undefined
          ? db.prepare(countSql).get()
          : db.prepare(countSql).get(scope)) as { count?: number } | undefined
        const excess = (countRow?.count ?? 0) - options.maxEntries
        if (excess > 0) {
          const pruneSql = scope === undefined
            ? `${remove} rowid IN (
                 SELECT rowid FROM episodic_memories
                 WHERE archived_at IS NULL
                 ORDER BY importance ASC, accessed_at ASC, id ASC
                 LIMIT ?
               )`
            : `${remove} rowid IN (
                 SELECT rowid FROM episodic_memories
                 WHERE archived_at IS NULL AND scope = ?
                 ORDER BY importance ASC, accessed_at ASC, id ASC
                 LIMIT ?
               )`
          const info = scope === undefined
            ? db.prepare(pruneSql).run(excess)
            : db.prepare(pruneSql).run(scope, excess)
          deletedCount += Number(info.changes)
        }
      }

      const remainingRow = (scope === undefined
        ? db.prepare('SELECT COUNT(*) AS count FROM episodic_memories WHERE archived_at IS NULL').get()
        : db.prepare('SELECT COUNT(*) AS count FROM episodic_memories WHERE archived_at IS NULL AND scope = ?').get(scope)) as { count?: number } | undefined
      return {
        deletedCount,
        remainingCount: remainingRow?.count ?? 0,
      }
    }))
  }

  /**
   * A playbook under another name that already tells how to do the same job, so it is brought up to date instead of
   * getting a second one beside it.
   * @param input - the playbook about to be stored.
   * @returns the known one that has worked most often, or undefined when the name is known or there is none.
   */
  async twinPlaybook(input: UpsertPlaybookInput): Promise<ProceduralPlaybook | undefined> {
    const name = input.name.trim(), domain = input.domain?.trim() ?? ''
    return this.runDb('twinPlaybook', (db) => {
      if (db.prepare('SELECT 1 FROM procedural_playbooks WHERE name = ?').get(name) !== undefined) return undefined
      return db.prepare(`SELECT * FROM procedural_playbooks WHERE domain = ? ORDER BY ${BEST_PLAYBOOK_FIRST}`)
        .all(domain === '' ? 'general' : domain).map(rowToPlaybook).find(known => sameJob(known.steps, input.steps))
    })
  }

  /**
   * Create or update a procedural playbook keyed by unique `name`.
   * Updating an existing playbook preserves its historical `successCount` and `createdAt`; when its steps say something
   * else than before, the failures of the old ones no longer hide it. A lesson of one folder never replaces the one
   * another folder has under the same name: it gets a name of its own, which the result tells.
   * @param input - playbook name, optional domain, trigger condition, and procedure steps.
   * @returns the persisted procedural playbook.
   */
  async upsertPlaybook(input: UpsertPlaybookInput): Promise<ProceduralPlaybook> {
    const wanted = input.name.trim()
    if (wanted.length === 0) {
      throw new MemoryStoreError('Playbook name must be non-empty', 'MEMORY_INVALID_ARGUMENT')
    }
    const trigger = input.trigger.trim()
    if (trigger.length === 0) {
      throw new MemoryStoreError('Playbook trigger must be non-empty', 'MEMORY_INVALID_ARGUMENT')
    }
    const steps = input.steps.map(step => step.trim()).filter(step => step.length > 0)
    if (steps.length === 0) {
      throw new MemoryStoreError('Playbook steps must contain at least one non-empty step', 'MEMORY_INVALID_ARGUMENT')
    }
    const domain = input.domain !== undefined && input.domain.trim().length > 0 ? input.domain.trim() : 'general'

    return this.runDb('upsertPlaybook', (db) => {
      const now = Date.now()
      const id = randomUUID()
      const { name, before } = nameFor(db, wanted, domain)
      const changed = input.keepFailures !== true && before !== undefined && before.steps.join('\n') !== steps.join('\n')
      const corrected = changed && (input.corrects === true || !sameJob(before.steps, steps))
      db.prepare(
        `INSERT INTO procedural_playbooks (
           id, name, domain, trigger, steps_json, success_count, failure_count, last_used_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, 0, 0, NULL, ?, ?)
         ON CONFLICT(name) DO UPDATE SET
           domain = excluded.domain,
           trigger = excluded.trigger,
           steps_json = excluded.steps_json,
           -- The best run was one of the old steps; new ones are measured anew.
           best_calls = CASE WHEN excluded.steps_json = procedural_playbooks.steps_json THEN procedural_playbooks.best_calls ELSE NULL END,
           failure_count = CASE WHEN ? THEN MIN(procedural_playbooks.failure_count, procedural_playbooks.success_count)
             ELSE procedural_playbooks.failure_count END,
           updated_at = excluded.updated_at`,
      ).run(id, name, domain, trigger, JSON.stringify(steps), now, now, corrected ? 1 : 0)

      const row = db.prepare('SELECT * FROM procedural_playbooks WHERE name = ?').get(name)
      if (row === undefined) {
        throw new MemoryStoreError(`Failed to read stored playbook "${name}"`, 'MEMORY_DB_ERROR')
      }
      return rowToPlaybook(row)
    })
  }

  /**
   * Look up a single procedural playbook by unique `name`.
   * @param name - playbook identifier.
   * @returns the matching playbook, or `undefined` if none exists.
   */
  async getPlaybook(name: string): Promise<ProceduralPlaybook | undefined> {
    return this.runDb('getPlaybook', (db) => {
      const row = db.prepare('SELECT * FROM procedural_playbooks WHERE name = ?').get(name.trim())
      return row === undefined ? undefined : rowToPlaybook(row)
    })
  }

  /**
   * List procedural playbooks filtered by domain and/or query terms, ordered by
   * relevance and net outcome effectiveness (`successCount - failureCount`).
   * @param filter - optional domain, query, and limit constraints.
   * @returns matching procedural playbooks.
   */
  async listPlaybooks(filter: PlaybookFilter = {}): Promise<ProceduralPlaybook[]> {
    const limit = filter.limit ?? 20
    if (!Number.isInteger(limit) || limit < 1) {
      throw new MemoryStoreError('listPlaybooks limit must be a positive integer', 'MEMORY_INVALID_ARGUMENT')
    }
    return this.runDb('listPlaybooks', (db) => {
      const domain = filter.domain !== undefined && filter.domain.trim().length > 0 ? filter.domain.trim() : undefined
      const rows = domain === undefined
        ? db.prepare(
          `SELECT * FROM procedural_playbooks
           ORDER BY (success_count - failure_count) DESC, success_count DESC, updated_at DESC, name ASC`,
        ).all()
        : db.prepare(
          `SELECT * FROM procedural_playbooks
           WHERE domain = ?
           ORDER BY (success_count - failure_count) DESC, success_count DESC, updated_at DESC, name ASC`,
        ).all(domain)

      const playbooks = rows.map(rowToPlaybook)
      const terms = filter.query === undefined ? [] : tellingTerms(filter.query)
      if (terms.length === 0) return playbooks.slice(0, limit)

      // A lesson told in other words than the request is found by what it means.
      const near = this.meaning?.nearness(filter.query ?? '', playbooks.map(({ name, trigger }) => `${name.replaceAll('-', ' ')}: ${trigger}`))
      return playbooks
        .map((playbook, index) => {
          const nearness = near?.[index]
          return {
            playbook: nearness === undefined ? playbook : { ...playbook, nearness },
            match: playbookMatchScore(playbook, terms) + (nearness === undefined || nearness < LESSON_NEARNESS ? 0 : nearness),
          }
        })
        .filter(({ match, playbook }) => match > 0
          || (filter.rivals === true && (playbook.nearness ?? 0) >= LESSON_NEARNESS - LESSON_STANDS_OUT))
        .sort((a, b) =>
          b.match - a.match
          || (b.playbook.successCount - b.playbook.failureCount) - (a.playbook.successCount - a.playbook.failureCount)
          || b.playbook.successCount - a.playbook.successCount
          || a.playbook.name.localeCompare(b.playbook.name),
        )
        .slice(0, limit)
        .map(entry => entry.playbook)
    })
  }

  /**
   * Increment `successCount` or `failureCount` for an existing procedural playbook.
   * @param name - unique playbook name.
   * @param succeeded - `true` to increment `successCount`, `false` to increment `failureCount`.
   * @returns the updated procedural playbook.
   */
  async recordPlaybookOutcome(name: string, succeeded: boolean): Promise<ProceduralPlaybook> {
    const trimmed = name.trim()
    if (trimmed.length === 0) {
      throw new MemoryStoreError('Playbook name must be non-empty', 'MEMORY_INVALID_ARGUMENT')
    }
    return this.runDb('recordPlaybookOutcome', (db) => {
      const now = Date.now()
      const sql = succeeded
        ? 'UPDATE procedural_playbooks SET success_count = success_count + 1, last_used_at = ?, updated_at = ? WHERE name = ?'
        : 'UPDATE procedural_playbooks SET failure_count = failure_count + 1, last_used_at = ?, updated_at = ? WHERE name = ?'
      const info = db.prepare(sql).run(now, now, trimmed)
      if (Number(info.changes) === 0) {
        throw new MemoryStoreError(`Procedural playbook "${trimmed}" was not found`, 'MEMORY_NOT_FOUND')
      }
      const row = db.prepare('SELECT * FROM procedural_playbooks WHERE name = ?').get(trimmed)
      if (row === undefined) {
        throw new MemoryStoreError(`Procedural playbook "${trimmed}" was not found`, 'MEMORY_NOT_FOUND')
      }
      return rowToPlaybook(row)
    })
  }

  /**
   * Record what a finished task that followed a playbook cost, so later versions of it can be measured against its best.
   * @param name - playbook identifier.
   * @param calls - tool calls the task took.
   * @param counts - whether this also counts as a success; false when the agent recorded the outcome itself.
   */
  async recordPlaybookRun(name: string, calls: number, counts: boolean): Promise<void> {
    await this.runDb('recordPlaybookRun', db => db.prepare(
      'UPDATE procedural_playbooks SET best_calls = MIN(COALESCE(best_calls, ?), ?), success_count = success_count + ?, last_used_at = ? WHERE name = ?',
    ).run(calls, calls, counts ? 1 : 0, Date.now(), name))
  }

  /**
   * Delete a procedural playbook by unique `name`.
   * @param name - playbook identifier.
   * @returns `true` if deleted, `false` if no matching playbook existed.
   */
  async deletePlaybook(name: string): Promise<boolean> {
    return this.runDb('deletePlaybook', (db) => {
      const info = db.prepare('DELETE FROM procedural_playbooks WHERE name = ?').run(name.trim())
      return Number(info.changes) > 0
    })
  }

  /**
   * Search both episodic memories and procedural playbooks in one call.
   * @param query - search phrase or keywords.
   * @param options - optional limit, scope, domain, and vector settings.
   * @returns combined episodic hits and matching procedural playbooks.
   */
  async recall(
    query: string,
    options: RecallEpisodesOptions & { readonly domain?: string } = {},
  ): Promise<MemoryRecallResult> {
    const [episodes, playbooks] = await Promise.all([
      this.recallEpisodes(query, options),
      this.listPlaybooks({
        query,
        ...options.domain === undefined ? {} : { domain: options.domain },
        ...options.limit === undefined ? {} : { limit: options.limit },
      }),
    ])
    return { episodes, playbooks }
  }

  /**
   * Compute and cache a deterministic, bounded Markdown digest for `sessionId` ONCE.
   * Subsequent calls for the same `sessionId` return the cached string verbatim so
   * mid-session writes never mutate the system prompt or invalidate LLM KV caches.
   * @param sessionId - Session identifier keying the cached digest.
   * @param folder - the Session's working directory; its own lessons come first and those of other folders stay out.
   * @returns fixed Markdown digest for that Session (empty string when memory is empty at Session start).
   */
  async getSessionDigest(sessionId: string, folder: string = ''): Promise<string> {
    const key = sessionId.trim()
    if (key.length === 0) {
      throw new MemoryStoreError('sessionId must be non-empty', 'MEMORY_INVALID_ARGUMENT')
    }
    const cached = this.sessionDigests.get(key)
    if (cached !== undefined) return cached

    return this.runDb('getSessionDigest', (db) => {
      const cachedAfterOpen = this.sessionDigests.get(key)
      if (cachedAfterOpen !== undefined) return cachedAfterOpen

      // What has passed stays out, though memory_recall still finds it. What holds for every request comes first; the most
      // important of the others keep a little room and take what is left.
      const episodes = this.digestMaxEpisodes === 0
        ? []
        : db.prepare('SELECT * FROM episodic_memories WHERE archived_at IS NULL ORDER BY importance DESC, updated_at DESC, id ASC').all()
          .map(rowToEpisode)
          .filter(episode => !hasPassed(episode))
      const rest = episodes.filter(episode => !isStanding(episode))
      const kept = Math.min(KEPT_OTHER_FACTS, rest.length, Math.floor(this.digestMaxEpisodes / 4))
      const standing = episodes.filter(isStanding).slice(0, this.digestMaxEpisodes - kept)
      const others = rest.slice(0, Math.min(MAX_OTHER_FACTS, this.digestMaxEpisodes - standing.length))

      const playbookRows = this.digestMaxPlaybooks > 0
        ? db.prepare(
          // A playbook that failed at least two more times than it worked is retired from the digest, so a bad lesson
          // stops spreading; memory_recall still finds it.
          `SELECT * FROM procedural_playbooks
           WHERE failure_count < success_count + ${String(PLAYBOOK_RETIRE_MARGIN)}
           AND (domain NOT LIKE 'folder:%' OR domain = ?)
           ORDER BY (domain = ?) DESC, (success_count - failure_count) DESC, success_count DESC, updated_at DESC, name ASC
           LIMIT ?`,
        ).all(folderDomain(folder), folderDomain(folder), this.digestMaxPlaybooks)
        : []

      const digest = formatMemoryDigest(
        [...standing, ...others],
        playbookRows.map(rowToPlaybook),
        this.digestMaxChars,
      )
      this.sessionDigests.set(key, digest)
      if (this.sessionDigests.size > MAX_CACHED_DIGESTS) {
        const oldest = this.sessionDigests.keys().next().value
        if (oldest !== undefined) this.sessionDigests.delete(oldest)
      }
      return digest
    })
  }

  /**
   * Close the underlying SQLite connection, if open, and invalidate any in-flight open.
   */
  close(): void {
    this.openEpoch += 1
    if (this.db === undefined) return
    this.db.close()
    this.db = undefined
  }
}

export default MemoryStoreService
