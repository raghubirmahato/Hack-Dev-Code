/**
 * Model-facing `get_goal`, `create_goal`, and `update_goal` tools over the
 * persisted same-session goal domain.
 * @module @hackdevcode/dsh-tool-goal
 */

import type { Context } from '@hackdevcode/cordis'
import z from '@hackdevcode/schemastery'
import { brandString } from '@hackdevcode/dsh-brand'
import type { GoalId, GoalRef, GoalView } from '@hackdevcode/dsh-goal/types'
import { boundContextSummary, createUserMessage, HarnessError } from '@hackdevcode/dsh-llm'
import type { ContextFormed } from '@hackdevcode/dsh-llm'
declare module '@hackdevcode/dsh-llm/types' {
  interface MessageSourceMap {
    'tool-goal': { kind: 'tool-goal' } & ContextFormed
  }
}

import { defineTool } from '@hackdevcode/dsh-tools'
import type { GenericCallView } from '@hackdevcode/dsh-tools'
import {
  completionAuthority,
  goalToolExecution,
  requireDirectHuman,
} from './authority.ts'
import type { GoalToolTurnReader } from './authority.ts'
import { goalToolTurnProjectionDefinition } from './projection.ts'
import { renderWrapupContext } from './wrapup.ts'
import { isTrivialCheck, runCompletionCheck } from './completion-check.ts'
import type {} from '@hackdevcode/dsh-working-directory'

export const name = 'tool-goal'
export const inject = ['agents', 'goals', 'tools', 'systemPrompt', 'sessionProjections']

/** Model policy and hard lower bounds for goal-state updates. */
export interface Config {
  /** Minimum admitted goal rounds before the model may self-report `blocked`. */
  blockedAfterConsecutiveRounds?: number
  /**
   * Whether an automatic goal round must pass a check before it marks its goal complete. Defaults to true; a direct
   * human request to mark it complete never needs one.
   */
  requireCompletionEvidence?: boolean
  /**
   * The workspace's own completion check (for example `pnpm test`). When set, it is the one run, whatever command the
   * agent names; otherwise the agent's `check_command` is run.
   */
  completionCheckCommand?: string
  /** Time limit for a completion check, in seconds. Defaults to 900. */
  completionCheckTimeoutSeconds?: number
}

/** Schemastery config for the goal-tool policy. */
export const Config: z<Config> = z.object({
  blockedAfterConsecutiveRounds: z.number().step(1).min(1).default(3),
  requireCompletionEvidence: z.boolean().default(true)
    .description('Require an automatic goal round to pass a check, run by the tool itself, before it marks the goal complete.'),
  completionCheckCommand: z.string()
    .description('Completion check run for every automatic goal completion (for example pnpm test); overrides the agent\'s command.'),
  completionCheckTimeoutSeconds: z.number().step(1).min(1).max(7_200).default(900)
    .description('Time limit for a completion check, in seconds.'),
})

/** Fully materialized tool policy. */
interface ResolvedConfig {
  readonly blockedAfterConsecutiveRounds: number
  readonly requireCompletionEvidence: boolean
  readonly completionCheckCommand: string | undefined
  readonly completionCheckTimeoutMs: number
}


type UpdateAction = 'edit' | 'pause' | 'resume' | 'complete' | 'blocked'

const UPDATE_ACTIONS: UpdateAction[] = ['edit', 'pause', 'resume', 'complete', 'blocked']

const CREATE_DESCRIPTION =
  'Create a persisted goal that keeps this session working across automatic continuation rounds. '
  + 'Use it when the direct human request is a long-running objective, even if the user did not say "goal"; '
  + 'not for single-turn work.'

const GET_DESCRIPTION = 'Read the current session goal, including the id and revision that update_goal requires.'

/** Canonical goal-tool output, matching the existing compact Native JSON. */
type GoalToolValue =
  | { goal: null }
  | {
    goal: {
      id: string
      revision: number
      objective: string
      phase: GoalView['phase']
      roundsStarted: number
      maxGoalRounds: number
      blockedReason?: { code: string; message: string }
      autoResume?: 'on-boot'
      budget?: { tokens?: number; usd?: number; minutes?: number }
    }
    activation: GoalView['activation']
  }

const GOAL_VALUE_SCHEMA = {
  oneOf: [
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        goal: { type: 'null', required: true },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        goal: {
          type: 'object',
          additionalProperties: false,
          required: true,
          properties: {
            id: { type: 'string', required: true },
            revision: { type: 'integer', required: true },
            objective: { type: 'string', required: true },
            phase: { type: 'string', required: true, enum: ['active', 'paused', 'blocked', 'complete'] },
            roundsStarted: { type: 'integer', required: true },
            maxGoalRounds: { type: 'integer', required: true },
            autoResume: { type: 'string', enum: ['on-boot'] },
            budget: {
              type: 'object',
              additionalProperties: false,
              properties: { tokens: { type: 'number' }, usd: { type: 'number' }, minutes: { type: 'number' } },
            },
            blockedReason: {
              type: 'object',
              additionalProperties: false,
              properties: {
                code: { type: 'string', required: true },
                message: { type: 'string', required: true },
              },
            },
          },
        },
        activation: { type: 'string', required: true, enum: ['armed', 'disarmed'] },
      },
    },
  ],
} as const

/** Render policy guidance with its deployment-selected blocked threshold. */
function guidance(blockedAfter: number): string {
  return 'create_goal may infer goal intent from a direct human request in any language. '
    + 'After session resume or fork, an active goal is disarmed: when '
    + 'a human asks to continue or resume in any wording or language, use update_goal action '
    + 'resume to rearm it. Mark complete only when the objective is actually achieved and you have checked it: run '
    + 'the task\'s tests, build or other checks first. During an automatic goal round, pass the command that proves '
    + 'it as check_command: the tool runs it itself and completes the goal only when it exits with code 0. Mark '
    + `blocked only after the same blocking condition persists for at least ${blockedAfter} `
    + 'consecutive goal rounds, and report that concrete condition in blocked_reason; difficulty, uncertainty, '
    + 'or useful remaining work is not blocked.'
}

/** Validate config even when apply is called directly outside Loader normalization. */
function resolveConfig(config: Config): ResolvedConfig {
  const blockedAfter = config.blockedAfterConsecutiveRounds ?? 3
  if (!Number.isSafeInteger(blockedAfter) || blockedAfter < 1) {
    throw new TypeError('blockedAfterConsecutiveRounds must be a positive safe integer')
  }
  const checkCommand = config.completionCheckCommand?.trim()
  return {
    blockedAfterConsecutiveRounds: blockedAfter,
    requireCompletionEvidence: config.requireCompletionEvidence ?? true,
    completionCheckCommand: checkCommand === undefined || checkCommand === '' ? undefined : checkCommand,
    completionCheckTimeoutMs: (config.completionCheckTimeoutSeconds ?? 900) * 1000,
  }
}

/** Whether optional text is meaningful rather than a strict-schema empty filler. */
function hasText(value: string | undefined): value is string {
  return value !== undefined && value !== ''
}

/** Whether an optional round cap is meaningful rather than a strict-schema zero filler. */
function hasRoundCap(value: number | undefined): value is number {
  return value !== undefined && value !== 0
}

/** Build the exact compare-and-set ref from model arguments. */
function goalRef(goalId: string, revision: number): GoalRef {
  if (goalId.length === 0 || goalId !== goalId.trim()
    || !Number.isSafeInteger(revision) || revision < 1) {
    throw new HarnessError(
      'goal_id must be non-empty and revision must be a positive safe integer',
      'GOAL_TOOL_INVALID_UPDATE',
    )
  }
  return { id: brandString<GoalId>(goalId), revision }
}

/** Budget limits the goal tools accept; a positive number sets a limit. */
const BUDGET_PARAMETERS = {
  budget_tokens: { type: 'number', description: 'Optional token budget; the goal is blocked once it has spent this many tokens.' },
  budget_usd: { type: 'number', description: 'Optional cost budget in USD, for priced models.' },
  budget_minutes: { type: 'number', description: 'Optional time budget in minutes from when the goal was created.' },
} as const

/** The budget named by the tool arguments, or undefined when they set no positive limit. */
function budgetOf(args: { budget_tokens?: number; budget_usd?: number; budget_minutes?: number }) {
  const budget = {
    ...args.budget_tokens !== undefined && args.budget_tokens > 0 ? { tokens: args.budget_tokens } : {},
    ...args.budget_usd !== undefined && args.budget_usd > 0 ? { usd: args.budget_usd } : {},
    ...args.budget_minutes !== undefined && args.budget_minutes > 0 ? { minutes: args.budget_minutes } : {},
  }
  return Object.keys(budget).length === 0 ? undefined : budget
}

/** The budget field of a goal request: present only when the arguments set a limit. */
function budgetField(args: { budget_tokens?: number; budget_usd?: number; budget_minutes?: number }) {
  const budget = budgetOf(args)
  return budget === undefined ? {} : { budget }
}

/** Stable compact model result; activation is an observation, not replay state. */
function goalValue(goal: GoalView | undefined): GoalToolValue {
  if (goal === undefined) return { goal: null }
  return {
    goal: {
      id: goal.id,
      revision: goal.revision,
      objective: goal.objective,
      phase: goal.phase,
      roundsStarted: goal.roundsStarted,
      maxGoalRounds: goal.maxGoalRounds,
      ...goal.autoResume === undefined ? {} : { autoResume: goal.autoResume },
      ...goal.budget === undefined ? {} : { budget: { ...goal.budget } },
      ...goal.blockedReason === undefined ? {} : {
        blockedReason: { code: goal.blockedReason.code, message: goal.blockedReason.message },
      },
    },
    activation: goal.activation,
  }
}

/** Reusable canonical output declaration for all three goal controls. */
const GOAL_OUTPUT = {
  schema: GOAL_VALUE_SCHEMA,
  render: (_args: unknown, value: GoalToolValue) => [{ type: 'text' as const, text: JSON.stringify(value) }],
}

/** Generic, args-only pending presentation shared by the goal tools. */
function present(title: string, kind: 'read' | 'other', rawInput?: unknown): GenericCallView {
  return { card: 'generic', title, kind, ...rawInput === undefined ? {} : { rawInput } }
}

/**
 * Register the open-turn projection, then the three Codex-shaped goal tools
 * that read it and their shared policy section. Invalid config rejects before
 * anything registers.
 * @param ctx - Plugin context carrying every {@link inject} service.
 * @param config - Goal-tool policy.
 * @returns after the projection, policy section, and tools are registered.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const resolved = resolveConfig(config)
  const turnProjection = await ctx.sessionProjections.register(goalToolTurnProjectionDefinition)
  const turnOf: GoalToolTurnReader = session => turnProjection.stateOf(session)
  ctx.systemPrompt.section({
    name: 'tool:goal',
    order: ctx.systemPrompt.getSectionOrder('TOOL_GOAL'),
    text: guidance(resolved.blockedAfterConsecutiveRounds),
    retirement: 'The goal-management tools are no longer available. Their guidance no longer applies.',
  })

  ctx.tools.register(defineTool({
    name: 'get_goal',
    host: 'independent',
    description: GET_DESCRIPTION,
    parameters: {},
    output: GOAL_OUTPUT,
    execute(_args, exec) {
      const execution = goalToolExecution(ctx, exec, turnOf)
      return Promise.resolve(goalValue(ctx.goals.get(execution.agent)))
    },
    presentCall: () => present('Read current goal', 'read'),
  }))

  ctx.tools.register(defineTool({
    name: 'create_goal',
    host: 'independent',
    description: CREATE_DESCRIPTION,
    parameters: {
      objective: {
        type: 'string',
        required: true,
        description: 'The concrete completion objective inferred from the direct human request.',
      },
      max_goal_rounds: {
        type: 'number',
        description: 'Optional positive safe-integer limit on automatic continuation rounds.',
      },
      auto_resume_on_restart: {
        type: 'boolean',
        description: 'Resume this goal automatically if the app restarts while it runs. Set it only when the user asks for that.',
      },
      ...BUDGET_PARAMETERS,
    },
    output: GOAL_OUTPUT,
    execute(args, exec) {
      const execution = goalToolExecution(ctx, exec, turnOf)
      requireDirectHuman(ctx, execution)
      const goal = ctx.goals.create(execution.agent, {
        objective: args.objective,
        ...args.max_goal_rounds === undefined ? {} : { maxGoalRounds: args.max_goal_rounds },
        ...args.auto_resume_on_restart === true ? { autoResume: 'on-boot' as const } : {},
        ...budgetField(args),
      })
      return Promise.resolve(goalValue(goal))
    },
    presentCall: args => present('Create goal', 'other', args.objective),
  }))

  ctx.tools.register(defineTool({
    name: 'update_goal',
    host: 'independent',
    description: 'Update the current goal.',
    parameters: {
      goal_id: { type: 'string', required: true, description: 'Exact id returned by get_goal.' },
      revision: { type: 'number', required: true, description: 'Exact positive revision returned by get_goal.' },
      action: {
        type: 'string',
        required: true,
        enum: UPDATE_ACTIONS,
        description: 'edit, pause, and resume require a direct top-level human request. complete and blocked are also allowed '
          + 'during an automatic continuation of this goal; blocked is rejected before the configured minimum round count.',
      },
      objective: { type: 'string', description: 'Replacement objective; valid only with action edit.' },
      max_goal_rounds: { type: 'number', description: 'Replacement cap; valid only with action edit.' },
      auto_resume_on_restart: {
        type: 'boolean', description: 'Turn automatic resume after an app restart on or off; valid only with action edit.',
      },
      ...BUDGET_PARAMETERS,
      blocked_reason: {
        type: 'string',
        description: 'Required only with action blocked: the concrete condition that persisted across rounds and blocks progress.',
      },
      check_command: {
        type: 'string',
        description: 'Required with action complete during an automatic goal round: the shell command that proves the '
          + 'objective is met (the tests or build). The tool runs it in the workspace and completes the goal only if it '
          + 'exits with code 0; a command that proves nothing, such as echo or true, is refused.',
      },
      completion_evidence: {
        type: 'string',
        description: 'Optional with action complete: what else you verified, such as files or outputs.',
      },
    },
    output: GOAL_OUTPUT,
    async execute(args, exec) {
      const execution = goalToolExecution(ctx, exec, turnOf)
      const ref = goalRef(args.goal_id, args.revision)
      if (args.action === 'edit') {
        requireDirectHuman(ctx, execution)
        let autoResume: 'on-boot' | 'manual' | undefined
        if (args.auto_resume_on_restart !== undefined) {
          autoResume = args.auto_resume_on_restart ? 'on-boot' : 'manual'
        }
        const goal = ctx.goals.edit(execution.agent, ref, {
          ...hasText(args.objective) ? { objective: args.objective } : {},
          ...hasRoundCap(args.max_goal_rounds) ? { maxGoalRounds: args.max_goal_rounds } : {},
          ...autoResume === undefined ? {} : { autoResume },
          ...budgetField(args),
        })
        return Promise.resolve(goalValue(goal))
      }
      if (args.action === 'pause' || args.action === 'resume') {
        requireDirectHuman(ctx, execution)
        const current = ctx.goals.get(execution.agent)
        if (args.action === 'resume' && current?.id === ref.id && current.revision === ref.revision
          && current.phase === 'paused') {
          throw new HarnessError(
            'the model cannot resume a paused goal; the user must resume it',
            'GOAL_TOOL_RESUME_PAUSED',
          )
        }
        const goal = args.action === 'pause'
          ? ctx.goals.pause(execution.agent, ref)
          : ctx.goals.resume(execution.agent, ref)
        return Promise.resolve(goalValue(goal))
      }
      const authority = completionAuthority(ctx, execution)
      if (args.action === 'blocked'
        && (args.blocked_reason === undefined || args.blocked_reason.trim().length === 0)) {
        throw new HarnessError('blocked_reason is required with action blocked', 'GOAL_TOOL_INVALID_UPDATE')
      }
      if (args.action === 'blocked' && authority.kind === 'goal-round'
        && authority.goal.roundsStarted < resolved.blockedAfterConsecutiveRounds) {
        throw new HarnessError(
          `blocked requires at least ${resolved.blockedAfterConsecutiveRounds} consecutive goal rounds; `
          + `current round is ${authority.goal.roundsStarted}`,
          'GOAL_TOOL_BLOCK_THRESHOLD',
        )
      }
      if (args.action === 'complete' && authority.kind === 'goal-round' && resolved.requireCompletionEvidence) {
        // The agent's own report proves nothing: the tool runs the check and reads its exit code.
        const command = resolved.completionCheckCommand ?? args.check_command?.trim()
        if (command === undefined || command === '') {
          throw new HarnessError(
            'complete needs check_command during an automatic goal round: name the command that proves the objective '
            + '(the tests or build); the tool runs it and completes the goal only if it exits with code 0.',
            'GOAL_TOOL_COMPLETION_UNVERIFIED',
          )
        }
        if (resolved.completionCheckCommand === undefined && isTrivialCheck(command)) {
          throw new HarnessError(
            `check_command "${command}" succeeds whatever the state of the work; name the tests or build that prove the objective.`,
            'GOAL_TOOL_CHECK_TRIVIAL',
          )
        }
        const workingDirectory = ctx.get('workingDirectory')
        const cwd = workingDirectory !== undefined && exec.agent !== undefined
          ? await workingDirectory.ensure(exec.agent, exec.signal)
          : process.cwd()
        const result = await runCompletionCheck(command, cwd, resolved.completionCheckTimeoutMs, exec.signal)
        if (result.exitCode !== 0) {
          const why = result.timedOut
            ? `timed out after ${String(resolved.completionCheckTimeoutMs / 1000)} s`
            : `exited with code ${String(result.exitCode)}`
          throw new HarnessError(
            `The completion check "${command}" ${why}, so the goal is not complete; fix the failures and try again.\n`
            + `Last output:\n${result.output}`,
            'GOAL_TOOL_CHECK_FAILED',
          )
        }
      }
      const goal = args.action === 'complete'
        ? ctx.goals.complete(execution.agent, ref)
        : ctx.goals.block(execution.agent, ref, {
          code: 'model-reported',
          message: args.blocked_reason as string,
        })
      if (authority.kind === 'goal-round') {
        exec.deferContext(createUserMessage({
          content: args.action === 'complete'
            ? renderWrapupContext(goal.objective)
            : renderWrapupContext(goal.objective, args.blocked_reason as string),
          source: {
            kind: 'tool-goal',
            form: 'notice',
            summary: boundContextSummary(`${args.action as string}: ${goal.objective}`),
          },
        }))
      }
      return Promise.resolve(goalValue(goal))
    },
    presentCall: args => present(
      `${args.action === 'blocked' ? 'Mark' : args.action.charAt(0).toUpperCase() + args.action.slice(1)} goal`,
      'other',
      args.action === 'blocked' && hasText(args.blocked_reason)
        ? args.blocked_reason
        : args.action === 'edit' && hasText(args.objective)
          ? args.objective
          : args.action === 'edit' && hasRoundCap(args.max_goal_rounds) ? args.max_goal_rounds : args.goal_id,
    ),
  }))
}
