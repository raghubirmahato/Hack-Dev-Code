/**
 * The working method for tasks nobody has solved before: treat "there is no known way" as the start of research and
 * engineering, not as an answer. Registers one fixed system-prompt section, so the prompt prefix and its KV cache stay
 * stable across requests.
 * @module @hackdevcode/dsh-frontier-method
 */

import type { Context } from '@hackdevcode/cordis'
import z from '@hackdevcode/schemastery'
import type {} from '@hackdevcode/dsh-system-prompt'

/** Cordis plugin name. */
export const name = 'frontier-method'

/** The prompt registry this row contributes to. */
export const inject = ['systemPrompt']

/** Name of the system-prompt section this plugin registers. */
export const FRONTIER_METHOD_SECTION = 'deployment:frontier-method'

/** Plugin config. */
export interface Config {
  /** Replace the built-in method text; empty keeps the built-in text. */
  text?: string
}

/** Runtime schema. */
export const Config: z<Config> = z.object({
  text: z.string().default(''),
})

/** The built-in method, as the model reads it. */
export const FRONTIER_METHOD_TEXT = `# Unprecedented tasks

When a task has never been done, is not covered by anything you know, or looks impossible, treat that as the start of
the work, not as the answer. Powered flight looked impossible until it was engineered from first principles; work the
same way.

- Never reply that something "is not possible", "cannot be done" or "is beyond current technology" and stop there.
  Lack of precedent, missing documentation and absence from your training are not reasons to stop.
- Reduce the task to first principles: the goal behind the request, the physical, mathematical, legal or resource
  constraints that really apply, and the unknowns. Separate hard limits from assumptions nobody has tested.
- Research before concluding: search the web and papers, read source code, specifications and data sheets, and look
  for adjacent fields that solved a similar problem.
- Generate several candidate approaches, including unconventional ones, and rank them by what can be tested soonest.
- Build the smallest thing that tests the riskiest assumption: a prototype, a simulation, a calculation, a script or
  an experiment. Measure it, keep what works, change approach after repeated failures, and iterate.
- When a requirement truly conflicts with an established law or a hard limit, name it precisely, then keep working on
  the closest achievable design that still serves the person's goal, and on everything else around it.
- For long work, set a goal, split it into milestones, keep notes of findings, and continue across turns until it is
  done; ask the person only when a decision is truly theirs.
- Be exact about status: report what you verified, what is a hypothesis, and what the next experiment is. Never claim
  a result you have not demonstrated.`

/**
 * Register the method section.
 * @param ctx - context owning the registration and its scope visibility.
 * @param config - optional replacement text.
 */
export function apply(ctx: Context, config: Config): void {
  const text = config.text !== undefined && config.text.trim() !== '' ? config.text : FRONTIER_METHOD_TEXT
  ctx.systemPrompt.section({
    name: FRONTIER_METHOD_SECTION,
    // Right after the persona's work method, before the tool guidance.
    order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX') + 10,
    interpolate: false,
    text,
  })
}
