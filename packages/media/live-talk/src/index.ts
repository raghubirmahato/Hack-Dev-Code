/** Host service and Remote namespace owning Live talk session state, fixed prompt guidance, and outcome events. */
import { Context } from '@hackdevcode/cordis'
import type {} from '@hackdevcode/dsh-system-prompt'
import type {} from '@hackdevcode/dsh-session'
import type { SessionId } from '@hackdevcode/dsh-session/types'
import { Remote, TypertRemoteService } from '@hackdevcode/dsh-typert-protocol'
import { LIVE_TALK_GUIDANCE_SECTION, LIVE_TALK_GUIDANCE_TEXT } from './guidance.ts'
import type {
  LiveTalkOutcomeRequest,
  LiveTalkQueryRequest,
  LiveTalkReply,
  LiveTalkSessionState,
  LiveTalkToggleRequest,
} from './types.ts'

export type * from './types.ts'

export { LIVE_TALK_GUIDANCE_SECTION, LIVE_TALK_GUIDANCE_TEXT } from './guidance.ts'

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
  }
}

/**
 * Tracks Sessions currently in Live talk mode, appends the fixed byte-stable Live talk guidance section
 * to `system-prompt/assemble` only for active Live talk Sessions, and broadcasts Live talk turn outcomes.
 */
export default class LiveTalkService extends TypertRemoteService {
  static inject = ['typert']

  private readonly activeSessions = new Set<SessionId>()
  /** The newest assistant reply with text of each active Live talk Session, kept as events are appended. */
  private readonly replies = new Map<SessionId, LiveTalkReply>()
  /** Per-turn tool and utterance tracker for detecting multi-step completions and tool failures. */
  private readonly turnProgress = new Map<SessionId, {
    utterance: string
    callNames: Map<string, string>
    tools: string[]
    failedTools: string[]
    firstErrorDetail?: string
    hadError: boolean
  }>()

  constructor(ctx: Context) {
    super(ctx, 'liveTalk', { namespace: 'liveTalk' })
    ctx.inject(['systemPrompt'], (scope) => {
      const order = scope.systemPrompt.getSectionOrder('CUSTOM_INSTRUCTIONS') + 40
      scope.on('system-prompt/assemble', async (_assembly, context, next) => {
        const result = await next()
        const sessionId = context.session?.id
        if (sessionId === undefined || !this.activeSessions.has(sessionId)) return result
        if (result.sections.some(section => section.name === LIVE_TALK_GUIDANCE_SECTION)) return result
        return {
          ...result,
          sections: [
            ...result.sections,
            {
              name: LIVE_TALK_GUIDANCE_SECTION,
              order,
              text: LIVE_TALK_GUIDANCE_TEXT,
              interpolate: false,
            },
          ],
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
          this.turnProgress.set(session.id, { utterance, callNames: new Map(), tools: [], failedTools: [], hadError: false })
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
          if (toolName !== undefined && toolName.length > 0) progress.failedTools.push(toolName)
          if (progress.firstErrorDetail === undefined) {
            const detail = event.data.message.content
              .flatMap(part => part.type === 'text' ? [part.text] : [])
              .join(' ')
              .trim()
            if (detail.length > 0) progress.firstErrorDetail = detail.slice(0, 200)
          }
        } else if (toolName !== undefined && toolName.length > 0) {
          progress.tools.push(toolName)
        }
        return
      }
      if (event.type === 'turn/end') {
        const progress = this.turnProgress.get(session.id)
        this.turnProgress.delete(session.id)
        if (progress === undefined || progress.utterance.length === 0) return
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
        if (event.data.reason.kind !== 'completed' || progress.tools.length < 2) return
        this.ctx.emit('live-talk/task-completed', {
          sessionId: session.id,
          kind: 'completed-multi-step',
          utterance: progress.utterance,
          toolNames: [...new Set(progress.tools)],
        })
        return
      }
      if (event.type !== 'assistant/message') return
      const text = event.data.message.content
        .flatMap(part => part.type === 'text' ? [part.text] : [])
        .join('\n')
        .trim()
      if (text.length > 0) this.replies.set(session.id, { sessionId: session.id, seq: Number(event.seq), text })
    })
    ctx.effect(() => () => {
      this.activeSessions.clear()
      this.replies.clear()
      this.turnProgress.clear()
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
   * @param request - Session id and desired active flag.
   * @returns updated Session state.
   */
  @Remote
  setActive(request: LiveTalkToggleRequest): LiveTalkSessionState {
    if (request.active) this.activeSessions.add(request.sessionId)
    else {
      this.activeSessions.delete(request.sessionId)
      this.replies.delete(request.sessionId)
      this.turnProgress.delete(request.sessionId)
    }
    return { sessionId: request.sessionId, active: this.activeSessions.has(request.sessionId) }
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
}
