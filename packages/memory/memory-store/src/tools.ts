/**
 * Model-facing `memory_store` and `memory_recall` tools registered on `ctx.tools`.
 * @module @hackdevcode/dsh-memory-store/tools
 */

import type { Context } from '@hackdevcode/cordis'
import { defineTool, ToolArgsError } from '@hackdevcode/dsh-tools'
import type {} from '@hackdevcode/dsh-tools'
import type { MemoryStoreService } from './index.ts'
import { untilTag } from './preferences.ts'

/** Share of the shorter fact's words that a longer one must hold to say much the same. */
const ALIKE_SHARE = 0.6

/** Whether two facts share most of their words, numbers aside: those are what changes. */
function muchAlike(one: string, other: string): boolean {
  const words = (text: string): Set<string> => new Set(text.normalize('NFC').toLowerCase().match(/[\p{L}\p{M}]{3,}/gu))
  const [a, b] = [words(one), words(other)]
  const least = Math.min(a.size, b.size)
  return least >= 3 && [...a].filter(word => b.has(word)).length >= least * ALIKE_SHARE
}

/** Facts about the person that a recall adds to what it found. */
const RELATED_FACTS = 12
/** Playbooks a recall shows with their steps; these can be long, and the text stays in the conversation. */
const PLAYBOOKS_IN_FULL = 3

/**
 * Register the `memory_store` and `memory_recall` tools on `ctx.tools`.
 * @param ctx - Cordis context with `tools` available.
 * @param service - backing {@link MemoryStoreService} instance.
 * @returns disposer that unregisters both tools.
 */
export function registerMemoryTools(ctx: Context, service: MemoryStoreService): () => void {
  const disposeStore = ctx.tools.register(defineTool({
    name: 'memory_store',
    description: 'Persist an episodic fact, create or update a procedural playbook, record that a playbook failed (one that works is counted by itself), or forget what the person wants forgotten.',
    parameters: {
      kind: {
        type: 'string',
        required: true,
        enum: ['episode', 'playbook', 'outcome', 'forget'],
        description: 'Operation kind: "episode" saves a fact, "playbook" creates or updates a reusable procedure, "outcome" increments a playbook success or failure count, "forget" removes the memories in ids for good.',
      },
      ids: {
        type: 'array',
        items: { type: 'string' },
        description: 'For kind "forget": ids of facts, or names of playbooks, from memory_recall. For kind "episode": ids of older facts that this one corrects; they are removed.',
      },
      content: {
        type: 'string',
        description: 'Required for kind "episode". Concise fact, user preference, or observation to remember across sessions, in English whatever language the person uses: facts about them as "The person ...", names unchanged.',
      },
      tags: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional keyword tags for kind "episode".',
      },
      until: {
        type: 'string',
        description: 'Optional for kind "episode": last day, as YYYY-MM-DD, of something that is over after it, such as an appointment. Not for lasting facts or yearly dates.',
      },
      scope: {
        type: 'string',
        description: 'Optional scope or workspace identifier for kind "episode"; defaults to "global".',
      },
      importance: {
        type: 'number',
        description: 'Optional priority from 0 to 1 for kind "episode"; defaults to 0.5.',
      },
      name: {
        type: 'string',
        description: 'Required for kind "playbook" and kind "outcome". Unique playbook identifier.',
      },
      domain: {
        type: 'string',
        description: 'Optional domain or category for kind "playbook"; defaults to "general".',
      },
      trigger: {
        type: 'string',
        description: 'Required for kind "playbook". Condition describing when the playbook applies.',
      },
      steps: {
        type: 'array',
        items: { type: 'string' },
        description: 'Required for kind "playbook". Non-empty ordered list of procedure steps.',
      },
      succeeded: {
        type: 'boolean',
        description: 'Required for kind "outcome". False when following the playbook failed. A playbook that works is counted by itself; record only one that failed.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          kind: { type: 'string', required: true, enum: ['episode', 'playbook', 'outcome', 'forget'] },
          id: { type: 'string', required: true },
          name: { type: 'string' },
          successCount: { type: 'integer' },
          failureCount: { type: 'integer' },
          removed: { type: 'array', items: { type: 'string' } },
          missing: { type: 'array', items: { type: 'string' } },
          similar: {
            type: 'array',
            description: 'Facts stored earlier that say much the same as the new one.',
            items: { type: 'object', additionalProperties: false, properties: { id: { type: 'string', required: true }, content: { type: 'string', required: true } } },
          },
        },
      },
      render: (_args, record) => {
        const removed = record.removed ?? []
        const missing = record.missing ?? []
        const gone = `${removed.length > 0 ? ` Removed for good: ${removed.join(', ')}.` : ''}${missing.length > 0 ? ` Not stored: ${missing.join(', ')}.` : ''}`
        if (record.kind === 'forget') return [{ type: 'text', text: gone.trim() }]
        if (record.kind === 'episode') {
          const similar = (record.similar ?? []).map(({ id, content }) => `\n- ${id}: ${content}`).join('')
          const note = similar === '' ? '' : `\nAlso stored, and much alike:${similar}\nIf the new fact replaces one, remove that one: kind "forget" with its id in ids. Do not store the new one again.`
          return [{ type: 'text', text: `Stored episodic memory ${record.id}.${gone}${note}` }]
        }
        if (record.kind === 'playbook') {
          return [{ type: 'text', text: `Saved procedural playbook "${record.name ?? record.id}" (${record.successCount ?? 0} ok / ${record.failureCount ?? 0} fail).` }]
        }
        return [{ type: 'text', text: `Recorded outcome for playbook "${record.name ?? record.id}" (${record.successCount ?? 0} ok / ${record.failureCount ?? 0} fail).` }]
      },
    },
    async execute(args, exec) {
      exec.signal.throwIfAborted()
      const sessionId = typeof (exec.agent?.session as { readonly id?: unknown } | undefined)?.id === 'string'
        ? (exec.agent?.session as { readonly id: string }).id
        : undefined

      const ids = [...new Set((args.ids ?? []).map(id => id.trim()).filter(id => id.length > 0))]

      if (args.kind === 'forget') {
        if (ids.length === 0) throw new ToolArgsError(['ids is required when kind is "forget"; find them with memory_recall'])
        return { kind: 'forget' as const, id: ids.join(', '), ...await service.forget(ids) }
      }

      if (args.kind === 'episode') {
        if (args.content === undefined || args.content.trim().length === 0) {
          throw new ToolArgsError(['content is required and must be non-empty when kind is "episode"'])
        }
        if (args.importance !== undefined && (!Number.isFinite(args.importance) || args.importance < 0 || args.importance > 1)) {
          throw new ToolArgsError(['importance must be a finite number between 0 and 1'])
        }
        // Models often fill in an optional text they do not need with nothing.
        const day = args.until?.trim() ?? ''
        const until = untilTag(day)
        if (day !== '' && until === undefined) throw new ToolArgsError(['until must be a date written as YYYY-MM-DD'])
        const tags = [...args.tags ?? [], ...until === undefined ? [] : [until]]
        const episode = await service.storeEpisode({
          content: args.content,
          tags,
          ...args.scope === undefined ? {} : { scope: args.scope },
          ...sessionId === undefined ? {} : { sessionId },
          ...args.importance === undefined ? {} : { importance: args.importance },
        })
        const replaced = ids.length === 0 ? {} : await service.forget(ids.filter(id => id !== episode.id))
        const similar = (await service.recallEpisodes(episode.content, { limit: 4 })).map(hit => hit.memory)
          .filter(({ id, content }) => id !== episode.id && muchAlike(content, episode.content)).map(({ id, content }) => ({ id, content }))
        return { kind: 'episode' as const, id: episode.id, ...replaced, ...similar.length === 0 ? {} : { similar } }
      }

      if (args.kind === 'playbook') {
        if (args.name === undefined || args.name.trim().length === 0) {
          throw new ToolArgsError(['name is required and must be non-empty when kind is "playbook"'])
        }
        if (args.trigger === undefined || args.trigger.trim().length === 0) {
          throw new ToolArgsError(['trigger is required and must be non-empty when kind is "playbook"'])
        }
        if (args.steps === undefined || args.steps.length === 0 || args.steps.every(step => step.trim().length === 0)) {
          throw new ToolArgsError(['steps must contain at least one non-empty string when kind is "playbook"'])
        }
        const given = {
          name: args.name,
          ...args.domain === undefined ? {} : { domain: args.domain },
          trigger: args.trigger,
          steps: args.steps,
        }
        const twin = await service.twinPlaybook(given)
        const playbook = await service.upsertPlaybook(twin === undefined ? given : { ...given, name: twin.name })
        return {
          kind: 'playbook' as const,
          id: playbook.id,
          name: playbook.name,
          successCount: playbook.successCount,
          failureCount: playbook.failureCount,
        }
      }

      if (args.name === undefined || args.name.trim().length === 0) {
        throw new ToolArgsError(['name is required and must be non-empty when kind is "outcome"'])
      }
      if (args.succeeded === undefined) {
        throw new ToolArgsError(['succeeded is required when kind is "outcome"'])
      }
      const playbook = await service.recordPlaybookOutcome(args.name, args.succeeded)
      return {
        kind: 'outcome' as const,
        id: playbook.id,
        name: playbook.name,
        successCount: playbook.successCount,
        failureCount: playbook.failureCount,
      }
    },
  }))

  const disposeRecall = ctx.tools.register(defineTool({
    name: 'memory_recall',
    description: 'Search stored episodic facts and procedural playbooks relevant to a query.',
    parameters: {
      query: {
        type: 'string',
        required: true,
        description: 'Keywords or phrase describing the fact or procedure to look up, in English whatever language the person uses, names unchanged.',
      },
      kind: {
        type: 'string',
        enum: ['all', 'episode', 'playbook'],
        description: 'Which memory store to search; defaults to "all".',
      },
      scope: {
        type: 'string',
        description: 'Optional scope filter for episodic facts.',
      },
      domain: {
        type: 'string',
        description: 'Optional domain filter for procedural playbooks.',
      },
      limit: {
        type: 'integer',
        description: 'Maximum results per memory kind, from 1 to 50; defaults to 10.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          episodes: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                content: { type: 'string', required: true },
                tags: { type: 'array', required: true, items: { type: 'string' } },
                scope: { type: 'string', required: true },
                importance: { type: 'number', required: true },
                score: { type: 'number', required: true },
                setAside: { type: 'string', description: 'Day on which it was set aside, because something newer replaced it or it was not needed for long.' },
              },
            },
          },
          related: {
            type: 'array',
            description: 'Other facts about the person, for a question that only makes sense with one of them.',
            items: { type: 'object', additionalProperties: false, properties: { id: { type: 'string', required: true }, content: { type: 'string', required: true } } },
          },
          playbooks: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                name: { type: 'string', required: true },
                domain: { type: 'string', required: true },
                trigger: { type: 'string', required: true },
                steps: { type: 'array', required: true, items: { type: 'string' } },
                successCount: { type: 'integer', required: true },
                failureCount: { type: 'integer', required: true },
              },
            },
          },
        },
      },
      render: (_args, result) => {
        const related = result.related ?? []
        if (result.episodes.length === 0 && result.playbooks.length === 0 && related.length === 0) {
          return [{ type: 'text', text: 'Nothing about this is stored; another wording finds nothing either. '
            + 'Do not look for it on the computer, in the person\'s files or in the memory databases. When the person just told you something, '
            + 'store it as it is now and answer. When they asked for something of theirs, say that you do not know it. '
            + 'For work on a project, go on without it.' }]
        }
        const lines: string[] = []
        if (result.episodes.length > 0) {
          lines.push('### Episodic Memories')
          for (const item of result.episodes) {
            const tags = item.tags.length > 0 ? ` [${item.tags.join(', ')}]` : ''
            const old = item.setAside === undefined ? '' : ` (set aside on ${item.setAside}: it may no longer hold)`
            lines.push(`- (${item.id}, score ${item.score.toFixed(2)})${tags} ${item.content}${old}`)
          }
        }
        if (related.length > 0) {
          if (lines.length > 0) lines.push('')
          lines.push('### Also known about the person (one of these may answer it indirectly)')
          for (const item of related) lines.push(`- (${item.id}) ${item.content}`)
        }
        if (result.playbooks.length > 0) {
          if (lines.length > 0) lines.push('')
          lines.push('### Procedural Playbooks')
          for (const [index, playbook] of result.playbooks.entries()) {
            lines.push(`- **${playbook.name}** (${playbook.domain}, ${playbook.successCount} ok / ${playbook.failureCount} fail) — ${playbook.trigger}`)
            if (index >= PLAYBOOKS_IN_FULL) continue
            for (let i = 0; i < playbook.steps.length; i += 1) {
              lines.push(`  ${i + 1}. ${playbook.steps[i]}`)
            }
          }
          if (result.playbooks.length > PLAYBOOKS_IN_FULL) {
            lines.push(`Steps are shown for the first ${String(PLAYBOOKS_IN_FULL)} only. To see those of another one, recall it by its name.`)
          }
        }
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args, exec) {
      exec.signal.throwIfAborted()
      const limit = args.limit ?? 10
      if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
        throw new ToolArgsError(['limit must be an integer between 1 and 50'])
      }
      const kind = args.kind ?? 'all'
      const episodeOptions = {
        limit,
        // Someone asks: what was set aside may be the answer.
        archived: true,
        ...args.scope === undefined ? {} : { scope: args.scope },
      }
      const rawEpisodes = kind === 'playbook'
        ? []
        : await service.recallEpisodes(args.query, episodeOptions)
      const episodes = rawEpisodes.map(hit => ({
        id: hit.memory.id,
        content: hit.memory.content,
        tags: [...hit.memory.tags],
        scope: hit.memory.scope,
        importance: hit.memory.importance,
        score: Number(hit.score.toFixed(4)),
        ...hit.memory.archivedAt === undefined ? {} : { setAside: new Date(hit.memory.archivedAt).toISOString().slice(0, 10) },
      }))
      const related = kind === 'playbook' || args.scope !== undefined
        ? []
        : (await service.aboutPerson(RELATED_FACTS, new Set(episodes.map(({ id }) => id)))).map(({ id, content }) => ({ id, content }))
      const playbookOptions = {
        query: args.query,
        limit,
        ...args.domain === undefined ? {} : { domain: args.domain },
      }
      const rawPlaybooks = kind === 'episode'
        ? []
        : await service.listPlaybooks(playbookOptions)
      const playbooks = rawPlaybooks.map(playbook => ({
        id: playbook.id,
        name: playbook.name,
        domain: playbook.domain,
        trigger: playbook.trigger,
        steps: [...playbook.steps],
        successCount: playbook.successCount,
        failureCount: playbook.failureCount,
      }))
      return { episodes, playbooks, ...related.length === 0 ? {} : { related } }
    },
  }))

  return () => {
    disposeRecall()
    disposeStore()
  }
}
