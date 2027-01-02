/** Host service and Remote namespace owning Live talk session state, fixed prompt guidance, overlay collaboration, and outcomes. */
import { Context } from '@hackdevcode/cordis'
import type {} from '@hackdevcode/dsh-agent'
import type { ModelSelection, PreStepDecision } from '@hackdevcode/dsh-agent'
import { createUserMessage, type ContextFormed } from '@hackdevcode/dsh-llm'
import type {} from '@hackdevcode/dsh-tools'
import z from '@hackdevcode/schemastery'
import type {} from '@hackdevcode/dsh-system-prompt'
import type {} from '@hackdevcode/dsh-session'
// Type-only: the `approval/request` event, announced by voice while Live talk is active.
import type {} from '@hackdevcode/dsh-user-approval'
// Type-only: optional website playbooks service read through `ctx.get` for learned voice preferences.
import type {} from '@hackdevcode/dsh-website-playbooks'
import type { SessionId } from '@hackdevcode/dsh-session/types'
import { Remote, TypertRemoteService } from '@hackdevcode/dsh-typert-protocol'
import { LIVE_TALK_GUIDANCE_SECTION, LIVE_TALK_GUIDANCE_TEXT, LIVE_TALK_PREFERENCES_SECTION } from './guidance.ts'
import { OutputMeter } from './output-meter.ts'
import type {
  LiveTalkAnnouncement,
  LiveTalkAnnouncementKind,
  LiveTalkAnnouncementsRequest,
  LiveTalkCuaActionEvent,
  LiveTalkCuaBeforeActionEvent,
  LiveTalkCalloutAnnotation,
  LiveTalkGuideStepAnnotation,
  LiveTalkHighlightAnnotation,
  LiveTalkOutcomeRequest,
  LiveTalkOverlayAnnotations,
  LiveTalkOverlayAnnotationKind,
  LiveTalkOverlayClearRequest,
  LiveTalkOverlayControlAction,
  LiveTalkOverlayControlEvent,
  LiveTalkOverlayControlRequest,
  LiveTalkOverlayControlSource,
  LiveTalkOverlayControlState,
  LiveTalkOverlaySetRequest,
  LiveTalkOverlaySnapshot,
  LiveTalkPointerAnnotation,
  LiveTalkPrefetchRequest,
  LiveTalkPrefetchResult,
  LiveTalkOutputPeak,
  LiveTalkOutputPeakRequest,
  LiveTalkQueryRequest,
  LiveTalkReply,
  LiveTalkRippleAnnotation,
  LiveTalkSessionState,
  LiveTalkStatusPillAnnotation,
  LiveTalkToggleRequest,
} from './types.ts'

export type * from './types.ts'

export { LIVE_TALK_GUIDANCE_SECTION, LIVE_TALK_GUIDANCE_TEXT } from './guidance.ts'

declare module '@hackdevcode/dsh-llm/types' {
  interface MessageSourceMap {
    /**
     * Note beside the first request after the person stopped a job by voice.
     * @persistenceAttribution
     */
    'live-talk-stopped': { kind: 'live-talk-stopped' } & ContextFormed
  }
}

declare module '@hackdevcode/cordis' {
  interface Context {
    /** Host Live talk session state and voice-mode guidance controller. */
    liveTalk: LiveTalkService
  }
  interface Events {
    /**
     * Emitted when a Live talk turn fails (tool error, user correction, stop, or repeated request).
     * @mode emit
     * @param outcome - Session, utterance, reason, and tool details for the failed Live talk turn.
     */
    'live-talk/turn-failed'(outcome: LiveTalkOutcomeRequest): void
    /**
     * Emitted when a multi-step Live talk task succeeds and qualifies as a playbook candidate.
     * @mode emit
     * @param outcome - Session, utterance, and tool details for the completed Live talk task.
     */
    'live-talk/task-completed'(outcome: LiveTalkOutcomeRequest): void
    /**
     * Emitted when an overlay control action changes the pause, takeover, or stop gate of a Session.
     * @param event - Session, action, source, and updated control state.
     * @mode emit
     */
    'live-talk/overlay-control'(event: LiveTalkOverlayControlEvent): void
    /**
     * A Computer Use desktop action started or finished; observed to draw overlay progress for Live talk.
     * @param event - Tool identity, timing, outcome and optional target bounds.
     * @mode emit
     */
    'cua/action'(event: LiveTalkCuaActionEvent): void
    /**
     * Gate before a Computer Use action is dispatched; throws while Live talk is paused, taken over, or stopped.
     * @param event - Tool identity, action label and optional target.
     * @param next - Continue to the next gate listener or the action.
     * @mode waterfall
     */
    'cua/before-action'(event: LiveTalkCuaBeforeActionEvent, next: () => Promise<void>): Promise<void>
  }
}

/** Live talk settings. */
export interface Config {
  /**
   * Reasoning effort used while Live talk is on, so spoken requests are answered quickly; the Session's previous
   * effort comes back when Live talk stops. `keep` leaves the effort alone.
   */
  reasoningEffort: 'off' | 'low' | 'keep'
  /** Tool groups loaded when Live talk starts, so the first spoken request does not spend a step loading them. */
  preloadToolGroups: string[]
  /** Sample the computer's speaker output (Windows), so speech heard while music or video plays needs the wake phrase. */
  outputMeter: boolean
}

export const Config: z<Partial<Config>, Config> = z.object({
  reasoningEffort: z.union(['off', 'low', 'keep']).default('low'),
  preloadToolGroups: z.array(z.string().min(1)).default(['desktop', 'chrome']),
  outputMeter: z.boolean().default(true),
})

/** How long a Computer Use ripple remains in overlay state before it is cleared. */
export const CUA_RIPPLE_TTL_MS = 800

/** Annotation identifier of the transient highlight tracking the latest Computer Use target. */
const CUA_TARGET_HIGHLIGHT_ID = 'cua-action-target'

/** Prefix of transient Computer Use ripple identifiers. */
const CUA_RIPPLE_ID_PREFIX = 'cua-ripple-'

/** Announcements kept for a Client that has not fetched them yet. */
const MAX_ANNOUNCEMENTS = 16
/** An approval another plugin answers within this time needs no word. */
const APPROVAL_ANNOUNCE_MS = 400
/** Failures of the AI service that the person can do something about, by their code. */
const FAILURE_REASONS: ReadonlyMap<string, NonNullable<LiveTalkAnnouncement['reason']>> = new Map([
  ['QUOTA', 'credit'], ['ACCOUNT_QUOTA', 'credit'], ['TRANSPORT', 'connection'], ['TIMEOUT', 'connection'],
])
/** Tools that show a question card and wait for a click. */
const QUESTION_TOOL = 'ask_user_question'
const SPOKEN_QUESTION_HINT = 'The person is talking to you by voice and does not see question cards. Ask in one short sentence as your reply and '
  + 'end your turn; the answer comes as the next message.'

/** Longest part of a stopped request quoted to the model. */
const STOPPED_QUOTE_CHARS = 300
/** Most requests of one stopped turn quoted to the model. */
const MAX_STOPPED_QUOTES = 4

/**
 * Note beside the request after a stopped job. The stopped request still stands unanswered in the conversation, and
 * models carry it out before they answer; naming it as cancelled prevents that.
 * @param requests - what the person asked for in the turn they stopped, first request first; empty when unknown.
 * @returns the note for the model.
 */
function stoppedNote(requests: readonly string[]): string {
  const quoted = requests.slice(0, MAX_STOPPED_QUOTES).map(request => `"${clampText(request, STOPPED_QUOTE_CHARS)}"`).join(' and ')
  const which = quoted.length === 0 ? 'the job before this message.' : `what they asked for earlier: ${quoted}`
  return `<system-reminder>\nThe person said stop and cancelled ${which}\nIt is over. Do not carry it out, continue it or mention it, unless the new `
    + 'message asks for it again. Respond to the newest message alone.\n</system-reminder>'
}

const MAX_OVERLAY_ITEMS = 32
const MAX_OVERLAY_TEXT = 160
const MAX_OVERLAY_STATUS = 240
const MAX_OVERLAY_ID = 64
const MAX_OVERLAY_COORD = 1_000_000
const MAX_OVERLAY_SIZE = 100_000
const OVERLAY_KINDS: readonly LiveTalkOverlayAnnotationKind[] = ['highlights', 'ripples', 'pointers', 'callouts', 'pills', 'guides']

interface OverlayEntry {
  revision: number
  phase: string
  statusText: string
  annotations: LiveTalkOverlayAnnotations
  updatedAt: number
}

interface OverlayTimer {
  readonly sessionId: SessionId
  readonly rippleId: string
  readonly timer: ReturnType<typeof setTimeout>
}

function clampText(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value
}

function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, value))
}

function clampPoint(point: { readonly x: number; readonly y: number }): { readonly x: number; readonly y: number } {
  return {
    x: clampNumber(point.x, -MAX_OVERLAY_COORD, MAX_OVERLAY_COORD),
    y: clampNumber(point.y, -MAX_OVERLAY_COORD, MAX_OVERLAY_COORD),
  }
}

function clampRect(rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }):
{ readonly x: number; readonly y: number; readonly width: number; readonly height: number } {
  return {
    x: clampNumber(rect.x, -MAX_OVERLAY_COORD, MAX_OVERLAY_COORD),
    y: clampNumber(rect.y, -MAX_OVERLAY_COORD, MAX_OVERLAY_COORD),
    width: clampNumber(rect.width, 0, MAX_OVERLAY_SIZE),
    height: clampNumber(rect.height, 0, MAX_OVERLAY_SIZE),
  }
}

function emptyAnnotations(): LiveTalkOverlayAnnotations {
  return { highlights: [], ripples: [], pointers: [], callouts: [], pills: [], guides: [] }
}

function boundHighlights(items: readonly LiveTalkHighlightAnnotation[]): readonly LiveTalkHighlightAnnotation[] {
  return items.slice(0, MAX_OVERLAY_ITEMS).map(item => ({
    id: clampText(item.id, MAX_OVERLAY_ID),
    rect: clampRect(item.rect),
    ...(item.label === undefined ? {} : { label: clampText(item.label, MAX_OVERLAY_TEXT) }),
    ...(item.tone === undefined ? {} : { tone: item.tone }),
  }))
}

function boundRipples(items: readonly LiveTalkRippleAnnotation[]): readonly LiveTalkRippleAnnotation[] {
  return items.slice(0, MAX_OVERLAY_ITEMS).map(item => ({
    id: clampText(item.id, MAX_OVERLAY_ID),
    x: clampNumber(item.x, -MAX_OVERLAY_COORD, MAX_OVERLAY_COORD),
    y: clampNumber(item.y, -MAX_OVERLAY_COORD, MAX_OVERLAY_COORD),
    ...(item.at === undefined ? {} : { at: clampNumber(item.at, 0, 1e15) }),
    ...(item.tone === undefined ? {} : { tone: item.tone }),
  }))
}

function boundPointers(items: readonly LiveTalkPointerAnnotation[]): readonly LiveTalkPointerAnnotation[] {
  return items.slice(0, MAX_OVERLAY_ITEMS).map(item => ({
    id: clampText(item.id, MAX_OVERLAY_ID),
    kind: item.kind,
    ...(item.from === undefined ? {} : { from: clampPoint(item.from) }),
    to: clampPoint(item.to),
    ...(item.label === undefined ? {} : { label: clampText(item.label, MAX_OVERLAY_TEXT) }),
    ...(item.tone === undefined ? {} : { tone: item.tone }),
  }))
}

function boundCallouts(items: readonly LiveTalkCalloutAnnotation[]): readonly LiveTalkCalloutAnnotation[] {
  return items.slice(0, MAX_OVERLAY_ITEMS).map(item => ({
    id: clampText(item.id, MAX_OVERLAY_ID),
    index: clampNumber(item.index, 0, 9999),
    text: clampText(item.text, MAX_OVERLAY_TEXT),
    ...(item.rect === undefined ? {} : { rect: clampRect(item.rect) }),
    ...(item.at === undefined ? {} : { at: clampPoint(item.at) }),
  }))
}

function boundPills(items: readonly LiveTalkStatusPillAnnotation[]): readonly LiveTalkStatusPillAnnotation[] {
  return items.slice(0, MAX_OVERLAY_ITEMS).map(item => ({
    id: clampText(item.id, MAX_OVERLAY_ID),
    text: clampText(item.text, MAX_OVERLAY_TEXT),
    ...(item.tone === undefined ? {} : { tone: item.tone }),
    ...(item.x === undefined ? {} : { x: clampNumber(item.x, -MAX_OVERLAY_COORD, MAX_OVERLAY_COORD) }),
    ...(item.y === undefined ? {} : { y: clampNumber(item.y, -MAX_OVERLAY_COORD, MAX_OVERLAY_COORD) }),
  }))
}

function boundGuides(items: readonly LiveTalkGuideStepAnnotation[]): readonly LiveTalkGuideStepAnnotation[] {
  return items.slice(0, MAX_OVERLAY_ITEMS).map(item => ({
    id: clampText(item.id, MAX_OVERLAY_ID),
    text: clampText(item.text, MAX_OVERLAY_TEXT),
    ...(item.detail === undefined ? {} : { detail: clampText(item.detail, MAX_OVERLAY_STATUS) }),
    ...(item.rect === undefined ? {} : { rect: clampRect(item.rect) }),
    ...(item.done === undefined ? {} : { done: item.done }),
  }))
}

/**
 * Tracks Sessions currently in Live talk mode, appends the fixed byte-stable Live talk guidance section
 * to `system-prompt/assemble` only for active Live talk Sessions, owns the desktop overlay contract and
 * Computer Use pause/takeover/stop gate, and broadcasts Live talk turn outcomes.
 */
export default class LiveTalkService extends TypertRemoteService {
  static inject = ['typert']

  private readonly activeSessions = new Set<SessionId>()
  /** The newest assistant reply with text of each active Live talk Session, kept as events are appended. */
  private readonly replies = new Map<SessionId, LiveTalkReply>()
  /** What each active Session still has to say aloud, oldest first. */
  private readonly announcements = new Map<SessionId, LiveTalkAnnouncement[]>()
  /** Text written beside tool calls in the current turn, said only when the turn completes without a final reply. */
  private readonly progressText = new Map<SessionId, string>()
  /** Whether the current turn gave a final reply. */
  private readonly replied = new Set<SessionId>()
  private announcementId = Date.now()
  /** What the person asked for in the turn they stopped, until the next request carries the note. */
  private readonly stoppedTurns = new Map<SessionId, readonly string[]>()
  /** Everything the person asked for in the current turn, first request first. */
  private readonly requested = new Map<SessionId, string[]>()
  /** Per-turn tool and utterance tracker for detecting multi-step completions and tool failures. */
  private readonly turnProgress = new Map<SessionId, {
    utterance: string
    callNames: Map<string, string>
    tools: string[]
    failedTools: string[]
    firstErrorDetail?: string
    hadError: boolean
    /** A tool succeeded after the latest failure, so the turn recovered from it. */
    recovered: boolean
  }>()
  /** Overlay annotations and status per Session, cleared when Live talk stops. */
  private readonly overlays = new Map<SessionId, OverlayEntry>()
  /** Pause/takeover/stop gate per Session; kept after stop so Computer Use can observe the stop. */
  private readonly controls = new Map<SessionId, LiveTalkOverlayControlState>()
  /** Learned voice preference guidance captured once per active Session to keep prompt bytes stable. */
  private readonly preferenceSnapshots = new Map<SessionId, string>()
  /** Pending transient ripple removal timers keyed by session and ripple id. */
  private readonly rippleTimers = new Map<string, OverlayTimer>()
  /** Each active Session's model selection from before Live talk lowered its reasoning effort. */
  private readonly previousSelections = new Map<SessionId, ModelSelection>()
  private readonly meter = new OutputMeter()
  private readonly config: Config

  constructor(ctx: Context, config?: Config) {
    super(ctx, 'liveTalk', { namespace: 'liveTalk' })
    this.config = config ?? Config({})
    ctx.inject(['systemPrompt'], (scope) => {
      const order = scope.systemPrompt.getSectionOrder('CUSTOM_INSTRUCTIONS') + 40
      scope.on('system-prompt/assemble', async (_assembly, context, next) => {
        const result = await next()
        const sessionId = context.session?.id
        if (sessionId === undefined || !this.activeSessions.has(sessionId)) return result
        if (result.sections.some(section => section.name === LIVE_TALK_GUIDANCE_SECTION)) return result
        const sections = [
          ...result.sections,
          {
            name: LIVE_TALK_GUIDANCE_SECTION,
            order,
            text: LIVE_TALK_GUIDANCE_TEXT,
            interpolate: false,
          },
        ]
        const preferences = await this.preferencesFor(sessionId)
        if (preferences !== undefined) {
          sections.push({
            name: LIVE_TALK_PREFERENCES_SECTION,
            order: order + 1,
            text: preferences,
            interpolate: false,
          })
        }
        return {
          ...result,
          sections,
        }
      })
    })
    ctx.on('session/event', (session, event) => {
      if (!this.activeSessions.has(session.id)) return
      if (event.type === 'user/message' && event.data.source.kind === 'user') {
        const utterance = event.data.content
          .flatMap(part => part.type === 'text' ? [part.text] : [])
          .join(' ')
          .trim()
        if (utterance.length > 0) {
          this.requested.set(session.id, [...this.requested.get(session.id) ?? [], utterance])
          this.turnProgress.set(session.id, {
            utterance, callNames: new Map(), tools: [], failedTools: [], hadError: false, recovered: false,
          })
        }
        return
      }
      if (event.type === 'tool/call') {
        const progress = this.turnProgress.get(session.id)
        if (progress !== undefined) progress.callNames.set(event.data.callId, event.data.name)
        return
      }
      if (event.type === 'tool/result') {
        const progress = this.turnProgress.get(session.id)
        if (progress === undefined) return
        const toolName = progress.callNames.get(event.data.message.toolCallId)?.trim()
        if (event.data.message.isError === true) {
          progress.hadError = true
          progress.recovered = false
          if (toolName !== undefined && toolName.length > 0) progress.failedTools.push(toolName)
          if (progress.firstErrorDetail === undefined) {
            const detail = event.data.message.content
              .flatMap(part => part.type === 'text' ? [part.text] : [])
              .join(' ')
              .trim()
            if (detail.length > 0) progress.firstErrorDetail = detail.slice(0, 200)
          }
        } else {
          if (progress.hadError) progress.recovered = true
          if (toolName !== undefined && toolName.length > 0) progress.tools.push(toolName)
        }
        return
      }
      if (event.type === 'turn/end') {
        const ended = event.data.reason
        this.announceTurnEnd(session.id, ended.kind, ended.kind === 'error' ? FAILURE_REASONS.get(ended.error.code) : undefined)
        if (event.data.reason.kind === 'aborted' && event.data.reason.reason.kind === 'user') {
          this.stoppedTurns.set(session.id, this.requested.get(session.id) ?? [])
        }
        this.requested.delete(session.id)
        const progress = this.turnProgress.get(session.id)
        this.turnProgress.delete(session.id)
        if (progress === undefined || progress.utterance.length === 0) return
        const completed = event.data.reason.kind === 'completed'
        // A failed step the turn worked around and finished is a success that learned something, not a failure.
        if (progress.hadError && progress.recovered && completed && progress.tools.length > 0) {
          const failedNames = [...new Set(progress.failedTools)]
          this.ctx.emit('live-talk/task-completed', {
            sessionId: session.id,
            kind: 'completed-multi-step',
            utterance: progress.utterance,
            toolNames: [...new Set(progress.tools)],
            signals: ['recovered-after-error'],
            detail: `Recovered after ${failedNames.join(', ') || 'a tool'} failed`
              + (progress.firstErrorDetail === undefined ? '' : `: ${progress.firstErrorDetail}`),
          })
          return
        }
        if (progress.hadError) {
          const failedNames = [...new Set(progress.failedTools)]
          this.ctx.emit('live-talk/turn-failed', {
            sessionId: session.id,
            kind: 'failed',
            utterance: progress.utterance,
            reason: 'tool-error',
            ...failedNames.length === 0 ? {} : { toolNames: failedNames },
            ...progress.firstErrorDetail === undefined ? {} : { detail: progress.firstErrorDetail },
          })
          return
        }
        if (!completed || progress.tools.length < 2) return
        this.ctx.emit('live-talk/task-completed', {
          sessionId: session.id,
          kind: 'completed-multi-step',
          utterance: progress.utterance,
          toolNames: [...new Set(progress.tools)],
        })
        return
      }
      // The beginning of an answer the person stopped is not something to read out.
      if (event.type !== 'assistant/message' || event.data.interrupted === true) return
      const text = event.data.message.content
        .flatMap(part => part.type === 'text' ? [part.text] : [])
        .join('\n')
        .trim()
      if (text.length === 0) return
      this.replies.set(session.id, { sessionId: session.id, seq: Number(event.seq), text })
      if (event.data.message.content.some(part => part.type === 'tool-call')) {
        this.progressText.set(session.id, text)
        return
      }
      this.replied.add(session.id)
      this.announce(session.id, 'reply', text)
    })
    ctx.on('agent/pre-step', async ({ agent, signal }, next): Promise<PreStepDecision> => {
      const decision = await next()
      if (decision.kind === 'reject' || signal.aborted || decision.messages.length === 0) return decision
      const stopped = this.stoppedTurns.get(agent.session.id)
      if (stopped === undefined) return decision
      this.stoppedTurns.delete(agent.session.id)
      return { ...decision, messages: decision.messages.concat(createUserMessage({
        content: [{ type: 'text', text: stoppedNote(stopped) }], source: { kind: 'live-talk-stopped', form: 'recall' },
      })) }
    })
    ctx.on('tools/execute', async (exec, next) => {
      const sessionId = exec.agent?.session.id
      if (exec.name !== QUESTION_TOOL || sessionId === undefined || !this.activeSessions.has(sessionId)) return next()
      return {
        isError: true,
        error: { message: SPOKEN_QUESTION_HINT, info: { name: 'LiveTalkQuestion', code: 'LIVE_TALK_ASK_BY_VOICE' } },
        content: [{ type: 'text', text: SPOKEN_QUESTION_HINT }],
      }
    })
    ctx.on('approval/request', async (request, next) => {
      const sessionId = request.agent.session.id
      if (!this.activeSessions.has(sessionId)) return next()
      const timer = setTimeout(() => { this.announce(sessionId, 'approval') }, APPROVAL_ANNOUNCE_MS)
      try {
        return await next()
      } finally {
        clearTimeout(timer)
      }
    }, { prepend: true })
    ctx.on('cua/action', (event) => { this.observeCuaAction(event) })
    ctx.on('cua/before-action', async (event, next) => {
      this.assertCuaAllowed(event)
      await next()
    })
    ctx.effect(() => () => {
      this.meter.stop()
      for (const pending of this.rippleTimers.values()) clearTimeout(pending.timer)
      this.rippleTimers.clear()
      this.activeSessions.clear()
      this.replies.clear()
      this.announcements.clear()
      this.progressText.clear()
      this.replied.clear()
      this.stoppedTurns.clear()
      this.requested.clear()
      this.turnProgress.clear()
      this.overlays.clear()
      this.controls.clear()
      this.preferenceSnapshots.clear()
    }, 'live-talk: clear active sessions')
  }

  /**
   * Check synchronously whether Live talk is active for `sessionId`.
   * @param sessionId - Session identity.
   * @returns true while Live talk guidance is active for the Session.
   */
  hasActiveSession(sessionId: SessionId): boolean {
    return this.activeSessions.has(sessionId)
  }

  /**
   * Enable or disable Live talk voice-mode guidance for one Session.
   * Starting resets a previous pause/takeover/stop gate; stopping clears overlay annotations while keeping the
   * last control gate observable for Computer Use until the next start or resume.
   * @param request - Session id and desired active flag.
   * @returns updated Session state.
   */
  @Remote
  setActive(request: LiveTalkToggleRequest): LiveTalkSessionState {
    if (request.active) {
      // A window that starts Live talk again, for example after a reload, must not hear old replies.
      this.announcements.delete(request.sessionId)
      this.activeSessions.add(request.sessionId)
      const control = this.controlFor(request.sessionId)
      if (control.paused || control.takeover || control.stopped) {
        this.applyControl(request.sessionId, 'resume', 'host')
      }
      if (this.config.outputMeter) this.meter.start()
      this.prepareAgent(request.sessionId)
    } else {
      this.activeSessions.delete(request.sessionId)
      if (this.activeSessions.size === 0) this.meter.stop()
      this.restoreEffort(request.sessionId)
      this.replies.delete(request.sessionId)
      this.announcements.delete(request.sessionId)
      this.progressText.delete(request.sessionId)
      this.replied.delete(request.sessionId)
      this.requested.delete(request.sessionId)
      this.turnProgress.delete(request.sessionId)
      this.preferenceSnapshots.delete(request.sessionId)
      this.clearSessionTimers(request.sessionId)
      this.overlays.delete(request.sessionId)
    }
    return { sessionId: request.sessionId, active: this.activeSessions.has(request.sessionId) }
  }

  /**
   * Make a Session's agent quick to answer by voice: lower its reasoning effort and load the tool groups spoken
   * requests use. Either step is skipped where it does not apply; neither failure stops Live talk.
   * @param sessionId - the Session Live talk started on.
   */
  private prepareAgent(sessionId: SessionId): void {
    const agent = this.ctx.get('agents')?.get(sessionId)
    if (agent === undefined) return
    const tools = this.ctx.get('tools')
    if (tools !== undefined && this.config.preloadToolGroups.length > 0) tools.loadGroups(agent, this.config.preloadToolGroups)
    const effort = this.config.reasoningEffort
    const current = agent.model.current()
    if (effort === 'keep' || current === undefined || current.reasoningEffort === effort || this.previousSelections.has(sessionId)) return
    const lowered: ModelSelection = { ...current, reasoningEffort: effort as ModelSelection['reasoningEffort'] & string }
    const llm = this.ctx.get('llm')
    // Only a route that accepts the lower effort gets it; the Session keeps its own effort otherwise.
    void (llm === undefined ? Promise.resolve() : llm.resolveCallConfig(lowered).then(() => undefined)).then(() => {
      if (!this.activeSessions.has(sessionId) || this.ctx.get('agents')?.get(sessionId) !== agent) return
      this.previousSelections.set(sessionId, { ...current })
      agent.model.select(lowered)
    }, (error: unknown) => {
      this.ctx.logger.debug('live-talk: keeping the Session reasoning effort, the route refused %s: %s', effort, error)
    })
  }

  /**
   * Give a Session back the reasoning effort it had before Live talk, unless someone chose another model since.
   * @param sessionId - the Session Live talk stopped on.
   */
  private restoreEffort(sessionId: SessionId): void {
    const previous = this.previousSelections.get(sessionId)
    this.previousSelections.delete(sessionId)
    if (previous === undefined) return
    const agent = this.ctx.get('agents')?.get(sessionId)
    const current = agent?.model.current()
    if (agent === undefined || current === undefined) return
    if (current.provider !== previous.provider || current.model !== previous.model) return
    agent.model.select(previous)
  }

  /**
   * The level the computer's sound kept up between two moments, for telling music or video from speech in the room.
   * @param request - the Session and the span, in milliseconds since the epoch.
   * @returns the sustained level from 0 to 1, or null where the level cannot be read.
   */
  @Remote
  outputPeak(request: LiveTalkOutputPeakRequest): LiveTalkOutputPeak {
    if (!this.activeSessions.has(request.sessionId) || !this.config.outputMeter) return { peak: null }
    return { peak: this.meter.sustained(request.from, request.to) ?? null }
  }

  /**
   * Read learned Live voice preference guidance once per active Session. The snapshot keeps the prompt
   * byte-stable for the whole Session even when later corrections store new preferences.
   * @param sessionId - active Live talk Session.
   * @returns fixed guidance text, or undefined when no usable preference exists.
   */
  private async preferencesFor(sessionId: SessionId): Promise<string | undefined> {
    if (this.preferenceSnapshots.has(sessionId)) {
      const stored = this.preferenceSnapshots.get(sessionId) ?? ''
      return stored.length > 0 ? stored : undefined
    }
    const service = this.ctx.get('websitePlaybooks')
    if (service === undefined) return undefined
    try {
      const guidance = await service.voiceGuidance()
      const text = guidance?.trim() ?? ''
      this.preferenceSnapshots.set(sessionId, text)
      return text.length > 0 ? text : undefined
    } catch (error) {
      this.ctx.logger.warn('live-talk: could not read learned voice preferences: %s', error)
      return undefined
    }
  }

  /**
   * Query whether Live talk is currently enabled for one Session.
   * @param request - Session id to inspect.
   * @returns current active state.
   */
  @Remote
  isActive(request: LiveTalkQueryRequest): LiveTalkSessionState {
    return { sessionId: request.sessionId, active: this.activeSessions.has(request.sessionId) }
  }

  /**
   * The newest assistant reply with text of an active Live talk Session, so the Client can speak it once the turn
   * ends. Replies are noted as they are appended while Live talk is on; a Session that is not in Live talk answers
   * nothing.
   * @param request - the Session to read.
   * @returns the reply's log position and text, or nothing when no reply has arrived since Live talk started.
   */
  @Remote
  latestReply(request: LiveTalkQueryRequest): LiveTalkReply | null {
    return this.replies.get(request.sessionId) ?? null
  }

  /**
   * Read what the Client has not spoken yet.
   * @param request - Session id and the last spoken announcement.
   * @returns later announcements, oldest first.
   */
  @Remote
  announcementsAfter(request: LiveTalkAnnouncementsRequest): readonly LiveTalkAnnouncement[] {
    return (this.announcements.get(request.sessionId) ?? []).filter(item => item.id > request.after)
  }

  private announce(sessionId: SessionId, kind: LiveTalkAnnouncementKind, text = '', reason?: LiveTalkAnnouncement['reason']): void {
    if (!this.activeSessions.has(sessionId)) return
    // The clock keeps ids growing across Host restarts, so a Client that stayed open does not skip new ones.
    this.announcementId = Math.max(this.announcementId + 1, Date.now())
    const list = [...this.announcements.get(sessionId) ?? [], {
      id: this.announcementId, kind, text, ...reason === undefined ? {} : { reason },
    }]
    this.announcements.set(sessionId, list.slice(-MAX_ANNOUNCEMENTS))
  }

  /** Say that a turn failed, or its last progress line when it completed without a final reply. */
  private announceTurnEnd(sessionId: SessionId, kind: string, reason?: LiveTalkAnnouncement['reason']): void {
    const progress = this.progressText.get(sessionId)
    const replied = this.replied.delete(sessionId)
    this.progressText.delete(sessionId)
    if (kind === 'error') this.announce(sessionId, 'failed', '', reason)
    // The person stopped an aborted turn; everything else must not end in silence.
    else if (!replied && kind === 'completed') {
      if (progress !== undefined) this.announce(sessionId, 'reply', progress)
    } else if (!replied && kind !== 'aborted') this.announce(sessionId, 'failed')
  }

  /**
   * Record a Live talk turn outcome and emit the matching Host event for self-improvement consumers.
   * @param request - failure or multi-step completion details.
   */
  @Remote
  reportTurnOutcome(request: LiveTalkOutcomeRequest): void {
    if (request.kind === 'failed') {
      this.ctx.emit('live-talk/turn-failed', request)
    } else {
      this.ctx.emit('live-talk/task-completed', request)
    }
  }

  /**
   * Safe read-only preflight called on speech onset before the final transcript is available. Reads only cached
   * Live talk state and the latest assistant reply; never performs desktop input or destructive work.
   * @param request - Session id to summarize.
   * @returns bounded read-only context summary.
   */
  @Remote
  prefetch(request: LiveTalkPrefetchRequest): LiveTalkPrefetchResult {
    const active = this.activeSessions.has(request.sessionId)
    const reply = this.replies.get(request.sessionId)
    let summary = active
      ? 'Live talk is active; no assistant reply is available yet.'
      : 'Live talk is not active for this Session.'
    if (reply !== undefined) {
      const excerpt = reply.text.replace(/\s+/gu, ' ').trim()
      const bounded = excerpt.length > 160 ? `${excerpt.slice(0, 159)}…` : excerpt
      summary = `Latest assistant reply: ${bounded}`
    }
    return { readOnly: true, summary: clampText(summary, MAX_OVERLAY_STATUS), active, at: Date.now() }
  }

  /**
   * Replace any supplied overlay annotation lists and optionally the status line or phase for a Session.
   * Omitted lists keep their existing entries; lists, identifiers, and text are bounded.
   * @param request - Session id, annotation lists, and optional status/phase.
   * @returns the updated overlay snapshot.
   */
  @Remote
  setOverlayAnnotations(request: LiveTalkOverlaySetRequest): LiveTalkOverlaySnapshot {
    const entry = this.ensureOverlayEntry(request.sessionId)
    const previous = entry.annotations
    entry.annotations = {
      highlights: request.highlights === undefined ? previous.highlights : boundHighlights(request.highlights),
      ripples: request.ripples === undefined ? previous.ripples : boundRipples(request.ripples),
      pointers: request.pointers === undefined ? previous.pointers : boundPointers(request.pointers),
      callouts: request.callouts === undefined ? previous.callouts : boundCallouts(request.callouts),
      pills: request.pills === undefined ? previous.pills : boundPills(request.pills),
      guides: request.guides === undefined ? previous.guides : boundGuides(request.guides),
    }
    if (request.statusText !== undefined) entry.statusText = clampText(request.statusText, MAX_OVERLAY_STATUS)
    if (request.phase !== undefined) entry.phase = clampText(request.phase, MAX_OVERLAY_ID)
    entry.revision += 1
    entry.updatedAt = Date.now()
    return this.overlaySnapshot(request.sessionId)
  }

  /**
   * Clear selected overlay annotation kinds for a Session, or every annotation list when `kinds` is omitted.
   * @param request - Session id and optional kinds to clear.
   * @returns the updated overlay snapshot.
   */
  @Remote
  clearOverlayAnnotations(request: LiveTalkOverlayClearRequest): LiveTalkOverlaySnapshot {
    const entry = this.overlays.get(request.sessionId)
    if (entry === undefined) return this.overlaySnapshot(request.sessionId)
    const kinds = request.kinds === undefined ? OVERLAY_KINDS : request.kinds.filter(kind => OVERLAY_KINDS.includes(kind))
    const clearingRipples = kinds.includes('ripples')
    if (clearingRipples) this.clearSessionRippleTimers(request.sessionId)
    for (const kind of kinds) {
      if (kind === 'highlights') entry.annotations = { ...entry.annotations, highlights: [] }
      else if (kind === 'ripples') entry.annotations = { ...entry.annotations, ripples: [] }
      else if (kind === 'pointers') entry.annotations = { ...entry.annotations, pointers: [] }
      else if (kind === 'callouts') entry.annotations = { ...entry.annotations, callouts: [] }
      else if (kind === 'pills') entry.annotations = { ...entry.annotations, pills: [] }
      else entry.annotations = { ...entry.annotations, guides: [] }
    }
    entry.revision += 1
    entry.updatedAt = Date.now()
    return this.overlaySnapshot(request.sessionId)
  }

  /**
   * Flip the pause, takeover, or stop gate for a Session and notify Host control listeners.
   * @param request - Session id, action, and optional source.
   * @returns the updated overlay snapshot including the new control state.
   */
  @Remote
  controlOverlay(request: LiveTalkOverlayControlRequest): LiveTalkOverlaySnapshot {
    const source = request.source ?? 'client'
    this.applyControl(request.sessionId, request.action, source)
    return this.overlaySnapshot(request.sessionId)
  }

  /**
   * Poll the complete overlay state, annotations, status, and control gate for a Session.
   * @param request - Session id to read.
   * @returns the current overlay snapshot.
   */
  @Remote
  overlayState(request: LiveTalkQueryRequest): LiveTalkOverlaySnapshot {
    return this.overlaySnapshot(request.sessionId)
  }

  /**
   * Read the pause/takeover/stop gate for a Session; Computer Use polls this before dispatching actions.
   * @param request - Session id to inspect.
   * @returns the current observable control gate.
   */
  @Remote
  overlayControl(request: LiveTalkQueryRequest): LiveTalkOverlayControlState {
    return this.controlFor(request.sessionId)
  }

  private controlFor(sessionId: SessionId): LiveTalkOverlayControlState {
    return this.controls.get(sessionId) ?? {
      sessionId, paused: false, takeover: false, stopped: false, revision: 0, changedAt: 0,
    }
  }

  private ensureOverlayEntry(sessionId: SessionId): OverlayEntry {
    const existing = this.overlays.get(sessionId)
    if (existing !== undefined) return existing
    const entry: OverlayEntry = {
      revision: 0,
      phase: this.activeSessions.has(sessionId) ? 'listening' : 'idle',
      statusText: '',
      annotations: emptyAnnotations(),
      updatedAt: Date.now(),
    }
    this.overlays.set(sessionId, entry)
    return entry
  }

  private overlaySnapshot(sessionId: SessionId): LiveTalkOverlaySnapshot {
    const entry = this.overlays.get(sessionId)
    const active = this.activeSessions.has(sessionId)
    const phase = entry?.phase ?? (active ? 'listening' : 'idle')
    return {
      sessionId,
      active,
      revision: entry?.revision ?? 0,
      phase,
      ...(entry !== undefined && entry.statusText.length > 0 ? { statusText: entry.statusText } : {}),
      control: this.controlFor(sessionId),
      annotations: entry?.annotations ?? emptyAnnotations(),
      updatedAt: entry?.updatedAt ?? 0,
      announced: this.announcements.get(sessionId)?.at(-1)?.id ?? 0,
    }
  }

  private applyControl(sessionId: SessionId, action: LiveTalkOverlayControlAction, source: LiveTalkOverlayControlSource):
  LiveTalkOverlayControlState {
    const previous = this.controlFor(sessionId)
    let paused = previous.paused
    let takeover = previous.takeover
    let stopped = previous.stopped
    let reason = previous.reason
    switch (action) {
      case 'pause':
        paused = true
        if (!stopped) reason = takeover ? 'takeover' : 'paused'
        break
      case 'resume':
        paused = false
        takeover = false
        stopped = false
        reason = undefined
        break
      case 'takeover':
        paused = true
        takeover = true
        stopped = false
        reason = 'takeover'
        break
      case 'stop':
        paused = true
        takeover = false
        stopped = true
        reason = 'user-stop'
        break
      case 'emergency-stop':
        paused = true
        takeover = false
        stopped = true
        reason = 'emergency-stop'
        break
    }
    if (paused === previous.paused && takeover === previous.takeover && stopped === previous.stopped
      && reason === previous.reason) {
      return previous
    }
    const now = Date.now()
    const next: LiveTalkOverlayControlState = {
      sessionId,
      paused,
      takeover,
      stopped,
      ...(reason === undefined ? {} : { reason }),
      revision: previous.revision + 1,
      changedAt: now,
    }
    this.controls.set(sessionId, next)
    const entry = this.ensureOverlayEntry(sessionId)
    entry.revision += 1
    entry.updatedAt = now
    const event: LiveTalkOverlayControlEvent = { sessionId, action, source, control: next, at: now }
    this.ctx.emit('live-talk/overlay-control', event)
    return next
  }

  private blockingControl(sessionId: string | undefined): LiveTalkOverlayControlState | undefined {
    if (sessionId !== undefined) {
      const control = this.controls.get(sessionId as SessionId)
      if (control !== undefined && (control.paused || control.takeover || control.stopped)) return control
      return undefined
    }
    for (const control of this.controls.values()) {
      if (control.paused || control.takeover || control.stopped) return control
    }
    return undefined
  }

  private assertCuaAllowed(event: LiveTalkCuaBeforeActionEvent): void {
    const control = this.blockingControl(event.sessionId)
    if (control === undefined) return
    let reason = 'Live talk is paused'
    if (control.stopped) {
      reason = control.reason === 'emergency-stop' ? 'emergency stop was triggered' : 'Live talk was stopped'
    } else if (control.takeover) {
      reason = 'the person took over'
    }
    throw new Error(`Computer Use is stopped: ${reason}. Resume or dismiss the overlay before continuing.`)
  }

  private resolveCuaSession(raw: string | undefined): SessionId | undefined {
    if (raw !== undefined) return this.activeSessions.has(raw as SessionId) ? raw as SessionId : undefined
    if (this.activeSessions.size === 1) return [...this.activeSessions][0]
    return undefined
  }

  private observeCuaAction(event: LiveTalkCuaActionEvent): void {
    if (event.phase !== 'finish') return
    const sessionId = this.resolveCuaSession(event.sessionId)
    if (sessionId === undefined) return
    const entry = this.ensureOverlayEntry(sessionId)
    const label = clampText((event.action ?? event.tool).trim() || event.tool, 60)
    const errorText = event.error === undefined ? '' : clampText(event.error.replace(/\s+/gu, ' ').trim(), 80)
    let statusText = `Done: ${label}`
    if (event.ok === false) statusText = errorText.length > 0 ? `Action failed: ${label} — ${errorText}` : `Action failed: ${label}`
    entry.statusText = clampText(statusText, MAX_OVERLAY_STATUS)
    const target = event.target
    const x = target?.x
    const y = target?.y
    const width = target?.width
    const height = target?.height
    const hasBounds = typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y)
      && typeof width === 'number' && Number.isFinite(width) && width > 0
      && typeof height === 'number' && Number.isFinite(height) && height > 0
    if (hasBounds) {
      const rect = clampRect({ x, y, width, height })
      const tone = event.ok === false ? 'danger' : 'accent'
      const highlight: LiveTalkHighlightAnnotation = { id: CUA_TARGET_HIGHLIGHT_ID, rect, label, tone }
      const highlights = entry.annotations.highlights.filter(item => item.id !== CUA_TARGET_HIGHLIGHT_ID)
      const rippleId = `${CUA_RIPPLE_ID_PREFIX}${String(event.at)}`
      const ripple: LiveTalkRippleAnnotation = {
        id: rippleId, x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, at: event.at, tone: event.ok === false ? 'danger' : 'info',
      }
      const ripples = entry.annotations.ripples.filter(item => item.id !== rippleId)
      entry.annotations = {
        ...entry.annotations,
        highlights: [...highlights, highlight].slice(-MAX_OVERLAY_ITEMS),
        ripples: [...ripples, ripple].slice(-MAX_OVERLAY_ITEMS),
      }
      this.scheduleRippleRemoval(sessionId, rippleId)
    }
    entry.revision += 1
    entry.updatedAt = Date.now()
  }

  private scheduleRippleRemoval(sessionId: SessionId, rippleId: string): void {
    const key = `${sessionId}\u0000${rippleId}`
    const existing = this.rippleTimers.get(key)
    if (existing !== undefined) clearTimeout(existing.timer)
    const timer = setTimeout(() => {
      this.rippleTimers.delete(key)
      const entry = this.overlays.get(sessionId)
      if (entry === undefined) return
      const ripples = entry.annotations.ripples.filter(item => item.id !== rippleId)
      if (ripples.length === entry.annotations.ripples.length) return
      entry.annotations = { ...entry.annotations, ripples }
      entry.revision += 1
      entry.updatedAt = Date.now()
    }, CUA_RIPPLE_TTL_MS)
    this.rippleTimers.set(key, { sessionId, rippleId, timer })
  }

  private clearSessionRippleTimers(sessionId: SessionId): void {
    const prefix = `${sessionId}\u0000`
    for (const [key, pending] of this.rippleTimers) {
      if (!key.startsWith(prefix)) continue
      clearTimeout(pending.timer)
      this.rippleTimers.delete(key)
    }
  }

  private clearSessionTimers(sessionId: SessionId): void {
    this.clearSessionRippleTimers(sessionId)
  }
}
