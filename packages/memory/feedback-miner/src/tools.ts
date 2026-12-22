/**
 * Model-facing `feedback_proposals` tool: list the recurring failures mined from earlier Sessions, and close one once
 * it is fixed, so it leaves the known-pitfalls list of later Sessions.
 * @module @hackdevcode/dsh-feedback-miner/tools
 */

import type { Context } from '@hackdevcode/cordis'
import { defineTool, ToolArgsError } from '@hackdevcode/dsh-tools'
import type {} from '@hackdevcode/dsh-tools'
import type { FeedbackMinerService } from './index.ts'

/**
 * Register the `feedback_proposals` tool on `ctx.tools`.
 * @param ctx - Cordis context with `tools` available.
 * @param service - backing {@link FeedbackMinerService}.
 * @returns disposer that unregisters the tool.
 */
export function registerProposalTools(ctx: Context, service: FeedbackMinerService): () => void {
  return ctx.tools.register(defineTool({
    name: 'feedback_proposals',
    description: 'List recurring failures and negative feedback from earlier Sessions, or close one: "resolve" after you fixed '
      + 'its cause and stored a playbook for it with memory_store, "dismiss" when it is not a real problem. Closed items leave '
      + 'the known-pitfalls list of later Sessions.',
    parameters: {
      action: { type: 'string', required: true, enum: ['list', 'resolve', 'dismiss'], description: 'What to do.' },
      id: { type: 'string', description: 'Required for "resolve" and "dismiss": the proposal id from "list".' },
      note: { type: 'string', description: 'Required for "resolve": what fixed it. For "dismiss": why it is not a problem.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          text: { type: 'string', required: true },
        },
      },
      render: (_args, record) => [{ type: 'text', text: record.text }],
    },
    async execute(args, exec) {
      exec.signal.throwIfAborted()
      if (args.action === 'list') {
        const open = await service.listProposals({ status: 'pending', limit: 20 })
        if (open.length === 0) return { text: 'No open recurring failures.' }
        const lines = [...open]
          .sort((left, right) => right.evidence.length - left.evidence.length || left.id.localeCompare(right.id))
          .map(card => `- ${card.id} [${card.kind}] ${card.title} (seen ${String(card.evidence.length)} times): ${card.summary}`)
        return { text: lines.join('\n') }
      }
      const id = args.id?.trim() ?? ''
      if (id === '') throw new ToolArgsError([`"id" is required for action "${args.action}"`])
      const card = await service.getProposal(id)
      if (card === undefined) throw new ToolArgsError([`no proposal "${id}"; call feedback_proposals with action "list"`])
      const note = args.note?.trim()
      const hasNote = note !== undefined && note !== ''
      if (args.action === 'resolve') {
        // The note is shown if the failure returns, so a failure cannot be closed without saying what was done.
        if (!hasNote) throw new ToolArgsError(['"note" is required for action "resolve": say what fixed it'])
        const decided = await service.approveProposal(id, note)
        return { text: `Proposal ${decided.id} is now ${decided.status}.` }
      }
      const decided = await service.rejectProposal(id, hasNote ? note : 'dismissed by an agent')
      return { text: `Proposal ${decided.id} is now ${decided.status}.` }
    },
  }))
}
