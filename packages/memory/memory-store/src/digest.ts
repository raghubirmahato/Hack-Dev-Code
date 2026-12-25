/**
 * Deterministic bounded Markdown digest formatter for fixed once-per-Session
 * system prompt injection.
 * @module @hackdevcode/dsh-memory-store/digest
 */

import { isStanding } from './preferences.ts'
import type { EpisodicMemory, ProceduralPlaybook } from './types.ts'

/** System prompt section name used for the cached once-per-Session memory digest. */
export const MEMORY_DIGEST_SECTION = 'memory:session-digest'

/**
 * Collapse multiline text into a single bounded line suitable for a digest bullet.
 * @param text - raw text to condense.
 * @param maxLen - maximum line length in UTF-16 code units.
 * @returns single-line trimmed excerpt.
 */
function condenseLine(text: string, maxLen: number): string {
  const single = text.replace(/\s+/gu, ' ').trim()
  if (single.length <= maxLen) return single
  return `${single.slice(0, Math.max(0, maxLen - 3)).trimEnd()}...`
}

/**
 * Format a deterministic, character-bounded Markdown digest from selected
 * episodic facts and procedural playbooks.
 * @param episodes - pre-ordered episodic memories to include.
 * @param playbooks - pre-ordered procedural playbooks to include.
 * @param maxChars - hard upper character limit for the rendered digest.
 * @returns Markdown digest text, or an empty string when both inputs are empty.
 */
export function formatMemoryDigest(
  episodes: readonly EpisodicMemory[],
  playbooks: readonly ProceduralPlaybook[],
  maxChars: number,
): string {
  if (episodes.length === 0 && playbooks.length === 0) return ''

  const lines: string[] = [
    '## Memory Digest',
    'Snapshot fixed at session start; use `memory_recall` for deeper lookups and `memory_store` to save new facts or playbook outcomes.',
  ]

  const standing = episodes.filter(isStanding), others = episodes.filter(episode => !standing.includes(episode))
  for (const [heading, facts] of [
    ['### The person\nCheck every answer and action against these, also when the request does not mention them:', standing],
    ['### Key Facts', others],
  ] as const) {
    if (facts.length === 0) continue
    lines.push('', heading)
    for (const episode of facts) {
      const tagPrefix = episode.tags.length > 0 ? `[${episode.tags.join(', ')}] ` : ''
      const scopeSuffix = episode.scope !== 'global' ? ` (scope: ${episode.scope})` : ''
      lines.push(`- ${tagPrefix}${condenseLine(episode.content, 220)}${scopeSuffix}`)
    }
  }

  if (playbooks.length > 0) {
    lines.push('', '### Procedural Playbooks')
    for (const playbook of playbooks) {
      const counts = `${playbook.successCount} ok / ${playbook.failureCount} fail`
      lines.push(`- **${playbook.name}** (${playbook.domain}, ${counts}): ${condenseLine(playbook.trigger, 160)}`)
      // Steps of a lesson for this folder are likely needed; those of the others come to mind when a request fits them.
      if (playbook.steps.length > 0 && playbook.domain.startsWith('folder:')) lines.push(`  Steps: ${condenseLine(playbook.steps.join('; '), 320)}`)
    }
  }

  if (maxChars <= 0) return ''
  const full = lines.join('\n')
  if (full.length <= maxChars) return full
  const suffix = '\n... (truncated; call memory_recall for more)'
  if (maxChars <= suffix.length) return full.slice(0, maxChars)
  const budget = maxChars - suffix.length
  return `${full.slice(0, budget).trimEnd()}${suffix}`
}
