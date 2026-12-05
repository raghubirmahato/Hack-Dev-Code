/**
 * `fork_agent`: start a new subagent from the conversation of another member of the tree, such as a reviewer that has
 * already read half the codebase, instead of from the caller's own. The child still belongs to the caller. The tool
 * exists while the fork provider is present, and only a live member that has finished at least one turn can be forked.
 */

import type { Context } from '@hackdevcode/cordis'
import type { ContentBlock } from '@hackdevcode/dsh-llm'
import { SubagentError } from '@hackdevcode/dsh-subagent'
import type { SubagentProvider } from '@hackdevcode/dsh-subagent'
import { defineTool, ToolContextUnavailableError } from '@hackdevcode/dsh-tools'

/**
 * Register `fork_agent` while the named fork provider is present and can seed from another member.
 * @param ctx - context carrying tools, subagents, and live Agents.
 * @param providerName - the registered fork provider; no tool exists without it.
 */
export function registerForkAgent(ctx: Context, providerName: string): void {
  let disposeTool: (() => void) | undefined
  const definition = defineTool({
    name: 'fork_agent',
    description:
      'Start a new agent that begins with the conversation of another member of your subagent tree, up to its last finished turn, '
      + 'and then gets your prompt. Use it to give a second agent everything a teammate already read and decided, without '
      + 'repeating it. The member keeps running; its current turn is not part of the copy. The new agent is yours: you are told when it finishes. '
      + 'The member must be live and have finished a turn; list_agents shows the names.',
    parameters: {
      agent: { type: 'string', required: true, description: 'The name of the member whose conversation to start from, as shown by list_agents.' },
      prompt: { type: 'string', required: true, description: 'What the new agent should do. It already has the member\'s conversation, so say only what is new.' },
      description: { type: 'string', required: true, description: 'A short label for the new agent.' },
      name: { type: 'string', description: 'Optional name for the new agent: lower-case letters, digits or hyphens, starting with a letter.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { name: { type: 'string', required: true } } },
      render: (args, value) => [{ type: 'text', text: `Started ${value.name}, forked from ${args.agent}; you are told when it finishes.` }],
    },
    async execute(args, exec) {
      const caller = exec.agent
      if (caller === undefined) throw new ToolContextUnavailableError('fork_agent requires a calling agent (exec.agent was undefined)')
      const provider = ctx.subagents.getProvider(providerName)
      if (provider?.capabilities.forkSource !== true) {
        throw new SubagentError(`subagent provider "${providerName}" cannot start from another agent's conversation`, 'UNSUPPORTED_CAPABILITY')
      }
      const sourceId = await ctx.subagents.resolveName(caller, args.agent, exec.signal)
      const source = ctx.agents.get(sourceId)
      if (source === undefined) {
        throw new SubagentError(`agent "${args.agent}" is not running, so there is no live conversation to fork; message it to wake it first`, 'CONTINUATION_UNAVAILABLE')
      }
      // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
      if (!source.session.snapshotEvents().some(event => event.type === 'turn/end')) {
        throw new SubagentError(`agent "${args.agent}" has not finished a turn yet, so it has no conversation to fork`, 'CONTINUATION_UNAVAILABLE')
      }
      const maxDepth = ctx.subagents.resolveMaxDepth()
      const started = await ctx.subagents.startActivation({
        provider: providerName,
        label: args.description,
        ...args.name === undefined || args.name === '' ? {} : { name: args.name },
        prompt: [{ type: 'text', text: args.prompt }] satisfies ContentBlock[],
        parent: caller,
        forkSource: source,
        ...maxDepth === undefined ? {} : { maxDepth },
        signal: exec.signal,
        delivery: 'parent',
      })
      return { name: started.name }
    },
  })
  const mount = (provider: SubagentProvider): void => {
    if (provider.name !== providerName || disposeTool !== undefined || provider.capabilities.forkSource !== true) return
    // oxlint-disable-next-line typescript/no-misused-promises -- Tool disposal is synchronous.
    disposeTool = ctx.effect(() => ctx.tools.register(definition))
  }
  // Register listeners before checking presence so no synchronous change is missed.
  ctx.on('subagent/provider-added', mount)
  ctx.on('subagent/provider-removed', (name) => {
    if (name !== providerName || disposeTool === undefined) return
    disposeTool()
    disposeTool = undefined
  })
  const present = ctx.subagents.getProvider(providerName)
  if (present !== undefined) mount(present)
}
