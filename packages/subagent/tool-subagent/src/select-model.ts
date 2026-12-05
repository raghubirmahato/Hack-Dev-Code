/** Model-facing choice of the model a subagent uses from its next step. */

import type { Context } from '@hackdevcode/cordis'
import { brandString } from '@hackdevcode/dsh-brand'
import type { ReasoningEffortId } from '@hackdevcode/dsh-llm/types'
import { parentAgentOptionsForDelegation } from '@hackdevcode/dsh-subagent'
import { defineTool, ToolArgsError, ToolContextUnavailableError } from '@hackdevcode/dsh-tools'
import { assertAllowedModelSelection, hasText } from './model-selection.ts'
import type {} from './model-selection-settings.ts'

/**
 * Register `select_agent_model`, which lets an agent choose the model a subagent below it uses from its next model
 * step. The choice is authorized exactly like an explicit route on a delegation tool: the Host setting's route list,
 * or only the caller's own route while the setting is off. The target keeps working on whatever step it is in; the
 * choice applies to the next one. Only an ancestor of the target may choose.
 * @param ctx - context carrying the tool registry, subagent runtime and the optional Host model-selection setting.
 */
export function registerSelectAgentModel(ctx: Context): void {
  ctx.tools.register(defineTool({
    name: 'select_agent_model',
    description:
      'Choose the model a subagent that you started uses from its next step, for example a stronger one for a hard part or a faster one '
      + 'for routine work. `agent` is its name from list_agents; `provider` and `model` must be a route list_subagent_models shows. '
      + 'The agent keeps the step it is on; the choice applies to the next one. Omit `reasoning_effort` for the model\'s default.',
    parameters: {
      agent: { type: 'string', required: true, description: 'The name of an agent below you in the subagent tree, as shown by list_agents.' },
      provider: { type: 'string', required: true, description: 'Provider id from list_subagent_models.' },
      model: { type: 'string', required: true, description: 'Exact model id of that provider.' },
      reasoning_effort: { type: 'string', description: 'A reasoning effort that model advertises; omitted selects its default.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          provider: { type: 'string', required: true },
          model: { type: 'string', required: true },
          reasoningEffort: { type: 'string' },
        },
      },
      render: (args, value) => [{
        type: 'text',
        text: `${args.agent} will use ${value.provider}/${value.model}${value.reasoningEffort === undefined ? '' : ` (reasoning effort ${value.reasoningEffort})`} from its next model step.`,
      }],
    },
    async execute(args, exec) {
      const caller = exec.agent
      if (caller === undefined) throw new ToolContextUnavailableError('select_agent_model requires a calling agent (exec.agent was undefined)')
      if (!hasText(args.provider) || !hasText(args.model)) throw new ToolArgsError(['`provider` and `model` must both be given.'])
      const routes = ctx.get('subagentModelSelection')?.allowedRoutes()
      assertAllowedModelSelection(routes === undefined ? undefined : { routes }, parentAgentOptionsForDelegation(caller), {
        provider: args.provider,
        model: args.model,
      })
      const target = await ctx.subagents.resolveName(caller, args.agent, exec.signal)
      const selected = await ctx.subagents.selectModel(target, {
        provider: args.provider,
        model: args.model,
        ...hasText(args.reasoning_effort) ? { reasoningEffort: brandString<ReasoningEffortId>(args.reasoning_effort) } : {},
      }, { kind: 'ancestor', agent: caller }, exec.signal)
      return {
        provider: selected.provider,
        model: selected.model,
        ...selected.reasoningEffort === undefined ? {} : { reasoningEffort: selected.reasoningEffort },
      }
    },
  }))
}
