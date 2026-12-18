/** Workflow child ownership and progress over the shared sandboxed PTC executor. */
import { resolve } from 'node:path'
import type { Context } from '@hackdevcode/cordis'
import type { Agent } from '@hackdevcode/dsh-agent'
import type {} from '@hackdevcode/dsh-working-directory'
import type { PtcBindingFunction, PtcJsonValue, PtcRuntime } from '@hackdevcode/dsh-ptc-runtime'
import type { SandboxExecutionPolicy } from '@hackdevcode/dsh-sandbox'
import { brandString } from '@hackdevcode/dsh-brand'
import type { SessionId } from '@hackdevcode/dsh-session/types'
import type SubagentRuntime from '@hackdevcode/dsh-subagent'
import type { SubagentActivation } from '@hackdevcode/dsh-subagent'
import { assertObjectJsonSchema } from '@hackdevcode/dsh-tools'
import type { ObjectJsonSchema } from '@hackdevcode/dsh-tools'
import { assertNever, snapshotJsonValue } from '@hackdevcode/dsh-util-values'
import type { WorkflowRunId } from '@hackdevcode/dsh-workflow/types'
import type {
  WorkflowAgentEndInfo, WorkflowAgentInfo, WorkflowErrorCode, WorkflowHostFunction, WorkflowMeta, WorkflowResult, WorkflowRun,
} from '@hackdevcode/dsh-workflow'
import { WORKFLOW_GUEST_SOURCE } from './guest-source.ts'
import type { WorkflowProgress } from './guest-types.ts'
import { renderThrown } from './realm.ts'
import type { ExecutionObserver } from './runtime.ts'
import type { ChildStartRequest, WorkerInit } from './types.ts'

interface ChildRecord {
  readonly callId: number
  readonly run: SubagentActivation
  disposal?: Promise<void>
}

const GUEST_URL = `data:text/javascript,${encodeURIComponent(WORKFLOW_GUEST_SOURCE)}`
const PROGRAM = `const { runWorkflowGuest } = await import(${JSON.stringify(GUEST_URL)}); return await runWorkflowGuest(workflowHost);`

function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('workflow binding requires an object')
  return value as Record<string, unknown>
}

function text(value: unknown, name: string): string {
  if (typeof value !== 'string') throw new Error(`workflow ${name} must be a string`)
  return value
}

function json(value: unknown): PtcJsonValue {
  const result = snapshotJsonValue(value)
  if (result === undefined) throw new Error('workflow binding value must be lossless JSON')
  return result as PtcJsonValue
}

function childRequest(value: unknown): ChildStartRequest {
  const request = object(value)
  const prompt = text(request.prompt, 'prompt')
  const provider = request.provider === undefined ? undefined : text(request.provider, 'provider')
  const model = request.model === undefined ? undefined : text(request.model, 'model')
  const cwd = request.cwd === undefined ? undefined : text(request.cwd, 'cwd')
  const session = request.session === undefined ? undefined : text(request.session, 'session')
  let schema: ObjectJsonSchema | undefined
  if (request.schema !== undefined) {
    const candidate = object(request.schema)
    assertObjectJsonSchema(candidate)
    schema = candidate
  }
  return {
    prompt,
    ...provider === undefined ? {} : { provider },
    ...model === undefined ? {} : { model },
    ...cwd === undefined ? {} : { cwd },
    ...session === undefined ? {} : { session },
    ...schema === undefined ? {} : { schema },
  }
}

function agentInfo(value: unknown): WorkflowAgentInfo {
  const info = object(value)
  if (!Number.isSafeInteger(info.seq) || (info.seq as number) < 1) throw new Error('workflow agent sequence must be a positive integer')
  return {
    seq: info.seq as number,
    label: text(info.label, 'agent label'),
    childId: brandString<SessionId>(text(info.childId, 'child id')),
    ...info.phase === undefined ? {} : { phase: text(info.phase, 'agent phase') },
  }
}

function progress(value: unknown): WorkflowProgress {
  const event = object(value)
  switch (event.type) {
    case 'phase': return { type: 'phase', title: text(event.title, 'phase') }
    case 'log': return { type: 'log', message: text(event.message, 'log') }
    case 'agent-start': return { type: 'agent-start', info: agentInfo(event.info) }
    case 'agent-end': {
      const info = object(event.info)
      if (info.outcome !== 'completed' && info.outcome !== 'failed' && info.outcome !== 'cancelled') throw new Error('invalid workflow agent outcome')
      return { type: 'agent-end', info: { ...agentInfo(info), outcome: info.outcome } }
    }
    default: throw new Error('invalid workflow progress event')
  }
}

function progressBatch(value: unknown): WorkflowProgress[] {
  if (!Array.isArray(value)) throw new Error('workflow progress requires an array of events')
  return value.map(progress)
}

/** Every fatal code a guest may report; `satisfies` keeps the set aligned with the seam union. */
const WORKFLOW_ERROR_CODES: ReadonlySet<string> = new Set(Object.keys({
  SCRIPT_PARSE: true, META_INVALID: true, INVALID_ARGUMENT: true, UNSUPPORTED_OPTION: true, UNSUPPORTED_SCHEMA: true,
  AGENT_CAP: true, ITEM_CAP: true, AGENT_START: true, AGENT_RESULT: true, RESULT_UNSERIALIZABLE: true, CANCELLED: true,
  RUN_FAILED: true, TIMEOUT: true,
} satisfies Record<WorkflowErrorCode, true>))

function errorCode(value: unknown): WorkflowErrorCode {
  if (typeof value !== 'string' || !WORKFLOW_ERROR_CODES.has(value)) throw new Error('invalid workflow error code')
  return value as WorkflowErrorCode
}

function workflowResult(value: unknown): WorkflowResult {
  const result = object(value)
  if (result.stopReason !== 'completed' && result.stopReason !== 'error' && result.stopReason !== 'cancelled') throw new Error('invalid workflow stop reason')
  if (!Number.isSafeInteger(result.agentsStarted) || (result.agentsStarted as number) < 0) throw new Error('invalid workflow agent count')
  if (!Object.hasOwn(result, 'value')) throw new Error('workflow result is missing its value')
  return {
    value: result.value,
    stopReason: result.stopReason,
    agentsStarted: result.agentsStarted as number,
    ...result.error === undefined ? {} : { error: text(result.error, 'error') },
    ...result.errorCode === undefined ? {} : { errorCode: errorCode(result.errorCode) },
  }
}

/**
 * Holder-owned workflow. Cancellation and wall-clock deadline expiry stop the program
 * immediately; settlement waits for its managed process and every admitted child
 * startup/disposal. Engine unload does not invalidate the captured runtime or subagent handles.
 */
export class PtcWorkflowRun implements WorkflowRun {
  readonly result: Promise<WorkflowResult>
  private readonly controller = new AbortController()
  private readonly children = new Map<number, ChildRecord>()
  /** Named conversations this run started, so a later agent() call with the same name continues the same child. */
  private readonly sessions = new Map<string, SessionId>()
  /** In-flight fresh starts for named conversations, so concurrent calls share the one child. */
  private readonly sessionStarts = new Map<string, Promise<SessionId>>()
  private readonly pending = new Set<Promise<unknown>>()
  private readonly liveAgents = new Map<number, WorkflowAgentInfo>()
  private started = 0
  private terminal = false
  private cancelReason: string | undefined
  private timedOut = false
  private deadlineTimer: ReturnType<typeof setTimeout> | undefined
  private disposed: Promise<void> | undefined
  private readonly externalAbort: () => void
  private readonly cwd: Promise<string>

  constructor(
    private readonly ctx: Context,
    private readonly subagents: SubagentRuntime,
    private readonly runtime: PtcRuntime,
    readonly id: WorkflowRunId,
    readonly meta: WorkflowMeta,
    private readonly parent: Agent,
    private readonly init: WorkerInit,
    private readonly provider: string,
    private readonly policy: SandboxExecutionPolicy,
    private readonly observer: ExecutionObserver,
    private readonly timeoutMs: number,
    private readonly signal?: AbortSignal,
    private readonly hostFunctions: Readonly<Record<string, WorkflowHostFunction>> = {},
  ) {
    this.externalAbort = () => { this.cancel('workflow signal aborted') }
    if (signal?.aborted) this.externalAbort()
    else signal?.addEventListener('abort', this.externalAbort, { once: true })
    this.cwd = ctx.workingDirectory.ensure(parent, this.controller.signal)
    // Consumers attach durable run recording after start() returns.
    this.result = Promise.resolve().then(() => this.drive())
    if (this.cancelReason === undefined) this.deadlineTimer = setTimeout(() => { this.expire() }, timeoutMs)
  }

  /**
   * Stop the script and abort pending and published children.
   * @param reason - Human-readable cancellation cause; the first request wins.
   */
  cancel(reason = 'workflow cancelled'): void {
    if (this.terminal || this.cancelReason !== undefined || this.timedOut) return
    this.cancelReason = reason
    this.abortRun(reason)
  }

  /** Abort the script and dispose children once, shared by cancellation and deadline expiry. */
  private abortRun(reason: string): void {
    this.clearDeadline()
    this.controller.abort(reason)
    for (const record of this.children.values()) void this.disposeChild(record)
  }

  /** Clear the wall-clock deadline timer, if armed. */
  private clearDeadline(): void {
    if (this.deadlineTimer === undefined) return
    clearTimeout(this.deadlineTimer)
    this.deadlineTimer = undefined
  }

  /** End the run when its wall-clock deadline elapses. */
  private expire(): void {
    this.deadlineTimer = undefined
    if (this.terminal || this.cancelReason !== undefined || this.timedOut) return
    this.timedOut = true
    this.abortRun(`workflow run timed out after ${this.timeoutMs}ms`)
  }

  /**
   * Cancel unfinished work and await the program and child cleanup.
   * @returns One shared completion promise for repeated disposal calls.
   */
  dispose(): Promise<void> {
    this.cancel('workflow disposed')
    this.disposed ??= this.result.then(() => {})
    return this.disposed
  }

  private requireActive(): void {
    this.controller.signal.throwIfAborted()
  }

  private track<T>(task: Promise<T>): Promise<T> {
    this.pending.add(task)
    void task.then(() => { this.pending.delete(task) }, () => { this.pending.delete(task) })
    return task
  }

  private bindings(): Record<string, PtcBindingFunction> {
    return {
      begin: () => { this.requireActive(); return Promise.resolve(json(this.init)) },
      startChild: value => this.track(this.startChild(childRequest(value))),
      childResult: value => this.track(this.childResult(this.child(value))),
      disposeChild: async (value) => { await this.disposeChild(this.child(value)); return null },
      progress: (value) => {
        for (const event of progressBatch(value)) this.onProgress(event)
        return Promise.resolve(null)
      },
      hostCall: value => this.track(this.hostCall(value)),
    }
  }

  /** Run one named host function the caller started this run with, returning its result as lossless JSON. */
  private async hostCall(value: unknown): Promise<PtcJsonValue> {
    this.requireActive()
    const request = object(value)
    const name = text(request.name, 'host function name')
    const fn = Object.hasOwn(this.hostFunctions, name) ? this.hostFunctions[name] : undefined
    if (fn === undefined) {
      throw /* plain-error: PTC binding error crosses guest boundary; workflow reports structured result. */ new Error(
        `workflow host function "${name}" is not available in this run`,
      )
    }
    return json(await fn(request.input ?? null, { signal: this.controller.signal }))
  }

  private child(value: unknown): ChildRecord {
    this.requireActive()
    const callId = object(value).callId
    if (!Number.isSafeInteger(callId)) throw new Error('workflow child call id must be an integer')
    const record = this.children.get(callId as number)
    if (record === undefined) throw new Error('workflow child call is not active')
    return record
  }

  private async startChild(request: ChildStartRequest): Promise<PtcJsonValue> {
    this.requireActive()
    const callId = ++this.started
    const run = request.session === undefined
      ? await this.startFreshChild(request, callId)
      : await this.startOrResumeSessionChild(request.session, request, callId)
    const record: ChildRecord = { callId, run }
    this.children.set(callId, record)
    // A provider can publish after the signal fired while startup was pending.
    if (this.controller.signal.aborted) {
      await this.disposeChild(record)
      throw new Error('workflow child started after cancellation')
    }
    return { callId, childId: run.childId }
  }

  /**
   * Start the first child for a named conversation, or wait for a concurrent
   * start to publish it and then continue that same child.
   */
  private async startOrResumeSessionChild(
    session: string, request: ChildStartRequest, callId: number,
  ): Promise<SubagentActivation> {
    const earlier = this.sessions.get(session)
    if (earlier !== undefined) return await this.resumeChild(earlier, request, callId)
    const pending = this.sessionStarts.get(session)
    if (pending !== undefined) return await this.resumeChild(await this.awaitSessionStart(pending), request, callId)
    // Claim creation before the first await: another call with the same name must see this start in flight.
    const creation = Promise.withResolvers<SessionId>()
    this.sessionStarts.set(session, creation.promise)
    void creation.promise.catch(() => { /* the creator and waiters observe the failure */ })
    try {
      const run = await this.startFreshChild(request, callId)
      if (!this.controller.signal.aborted) this.sessions.set(session, run.childId)
      creation.resolve(run.childId)
      return run
    } catch (error: unknown) {
      creation.reject(error)
      throw error
    } finally {
      if (this.sessionStarts.get(session) === creation.promise) this.sessionStarts.delete(session)
    }
  }

  /**
   * Wait for a concurrent fresh start to publish its child, aborting with the
   * run when cancellation or deadline expiry wins.
   */
  private async awaitSessionStart(pending: Promise<SessionId>): Promise<SessionId> {
    const signal = this.controller.signal
    signal.throwIfAborted()
    const aborted = Promise.withResolvers<never>()
    const onAbort = (): void => { aborted.reject(signal.reason) }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      return await Promise.race([pending, aborted.promise])
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
  }

  /** Continue a named conversation from its saved history instead of starting a fresh child. */
  private resumeChild(childId: SessionId, request: ChildStartRequest, callId: number): Promise<SubagentActivation> {
    return this.subagents.startActivation({
      provider: this.provider,
      label: `${this.meta.name} child ${callId}`,
      delivery: 'caller',
      childId,
      resume: true,
      signal: this.controller.signal,
      prompt: [{ type: 'text', text: request.prompt }],
      parent: this.parent,
      ...request.schema === undefined ? {} : { outputSchema: request.schema },
    })
  }

  /** Publish one fresh child with the run's resolved directory and per-call options. */
  private async startFreshChild(request: ChildStartRequest, callId: number): Promise<SubagentActivation> {
    return await this.subagents.startActivation({
      provider: this.provider,
      label: `${this.meta.name} child ${callId}`,
      delivery: 'caller',
      signal: this.controller.signal,
      // A child may run in its own directory, such as a builder's worktree; relative paths resolve against the run's.
      cwd: request.cwd === undefined ? await this.cwd : resolve(await this.cwd, request.cwd),
      prompt: [{ type: 'text', text: request.prompt }],
      parent: this.parent,
      ...request.schema === undefined ? {} : { outputSchema: request.schema },
      ...request.provider === undefined && request.model === undefined ? {} : {
        agentOptions: {
          ...request.provider === undefined ? {} : { provider: request.provider },
          ...request.model === undefined ? {} : { model: request.model },
        },
      },
    })
  }

  private async childResult(record: ChildRecord): Promise<PtcJsonValue> {
    const signal = this.controller.signal
    signal.throwIfAborted()
    const aborted = Promise.withResolvers<never>()
    const onAbort = (): void => { aborted.reject(signal.reason) }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      const result = await Promise.race([record.run.result, aborted.promise])
      return json({
        output: result.output,
        stopReason: result.stopReason,
        ...result.structured === undefined ? {} : { structured: result.structured },
      })
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
  }

  private disposeChild(record: ChildRecord): Promise<void> {
    record.disposal ??= Promise.resolve().then(() => record.run.dispose()).catch((error: unknown) => {
      this.ctx.logger.warn(`workflow-ptc: child dispose failed: ${renderThrown(error)}`)
    }).finally(() => {
      this.children.delete(record.callId)
    })
    return record.disposal
  }

  private onProgress(event: WorkflowProgress): void {
    this.requireActive()
    switch (event.type) {
      case 'phase': this.observer.phase(event.title); break
      case 'log': this.observer.log(event.message); break
      case 'agent-start':
        this.liveAgents.set(event.info.seq, event.info)
        this.observer.agentStart(event.info)
        break
      case 'agent-end': this.endAgent(event.info); break
      /* v8 ignore next -- progress() validates the closed message union before dispatch. */
      default: assertNever(event, 'workflow progress')
    }
  }

  private endAgent(info: WorkflowAgentEndInfo): void {
    if (!this.liveAgents.delete(info.seq)) return
    this.observer.agentEnd(info)
  }

  private cancelled(): WorkflowResult {
    return { value: null, stopReason: 'cancelled', error: `workflow run cancelled: ${this.cancelReason}`, agentsStarted: this.started }
  }

  private timedOutResult(): WorkflowResult {
    return {
      value: null,
      stopReason: 'error',
      error: `workflow run timed out after ${this.timeoutMs}ms`,
      errorCode: 'TIMEOUT',
      agentsStarted: this.started,
    }
  }

  private async drive(): Promise<WorkflowResult> {
    let result: WorkflowResult
    try {
      const cwd = await this.cwd
      this.requireActive()
      if (this.runtime.sandboxMode === undefined && this.policy.mode !== 'danger-full-access') {
        throw new Error(`workflow runtime cannot enforce the ${this.policy.mode} file policy`)
      }
      const outcome = await this.runtime.run(this.runtime.resolve({
        program: {
          'function-body': PROGRAM,
          repl: `await (async () => {\n${PROGRAM}\n})()`,
          script: `(async () => {\n${PROGRAM}\n})()`,
          'scoped-repl': `await (async () => {\n${PROGRAM}\n})()`,
        }[this.runtime.programFormat],
        bindings: [{ global: 'workflowHost', functions: this.bindings() }],
        cwd,
        ...this.runtime.sandboxMode === undefined ? {} : { sandboxPolicy: this.policy },
        timeoutMs: null,
        signal: this.controller.signal,
      }))
      this.terminal = true
      if (this.timedOut) result = this.timedOutResult()
      else if (this.cancelReason !== undefined) result = this.cancelled()
      else if (outcome.error !== undefined) result = { value: null, stopReason: 'error', error: `workflow execution failed (${outcome.error.kind}): ${outcome.error.message}`, agentsStarted: this.started }
      else result = workflowResult(outcome.value)
    } catch (error: unknown) {
      this.terminal = true
      result = this.timedOut
        ? this.timedOutResult()
        : this.cancelReason === undefined
          ? { value: null, stopReason: 'error', error: renderThrown(error), agentsStarted: this.started }
          : this.cancelled()
    } finally {
      this.terminal = true
      this.clearDeadline()
      this.signal?.removeEventListener('abort', this.externalAbort)
      this.controller.abort('workflow settled')
      // Disposing published children releases binding waits; pending starts may publish more.
      for (const record of this.children.values()) void this.disposeChild(record)
      while (this.pending.size > 0) await Promise.allSettled([...this.pending])
      await Promise.all([...this.children.values()].map(record => this.disposeChild(record)))
      this.children.clear()
      for (const info of this.liveAgents.values()) this.endAgent({ ...info, outcome: 'cancelled' })
    }
    return result
  }
}
