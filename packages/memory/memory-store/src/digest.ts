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

/** A heading with its bullets, most important first. */
interface DigestSection {
  readonly heading: string
  readonly entries: readonly string[]
}

/** Shares of a digest that is too long which playbooks and facts that do not always hold may keep. */
const PLAYBOOKS_SHARE = 1 / 3
const FACTS_SHARE = 1 / 6
/** Fewest characters for which the start of an entry is worth showing. */
const LEAST_EXCERPT = 40

/** A section with as many whole entries as fit into a number of characters; of a first one that does not fit, its start. */
function renderSection({ heading, entries }: DigestSection, room: number = Infinity): string {
  const head = `\n\n${heading}`
  let text = head
  for (const entry of entries) {
    if (text.length + 1 + entry.length > room) {
      const left = room - head.length - 1
      if (text === head && left >= LEAST_EXCERPT) text += `\n${condenseLine(entry, left)}`
      break
    }
    text += `\n${entry}`
  }
  return text === head ? '' : text
}

/**
 * Format a deterministic, character-bounded Markdown digest from selected
 * episodic facts and procedural playbooks. When not everything fits, what always
 * holds for the person takes most of the room, and playbooks and other facts keep a share.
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
  if ((episodes.length === 0 && playbooks.length === 0) || maxChars <= 0) return ''

  const intro = '## Memory Digest\n'
    + 'Snapshot fixed at session start; use `memory_recall` for deeper lookups and `memory_store` to save new facts. A playbook that works is counted by itself; record only one that failed.'
  const bullets = (facts: readonly EpisodicMemory[]): string[] => facts.map((episode) => {
    const tagPrefix = episode.tags.length > 0 ? `[${episode.tags.join(', ')}] ` : ''
    const scopeSuffix = episode.scope !== 'global' ? ` (scope: ${episode.scope})` : ''
    return `- ${tagPrefix}${condenseLine(episode.content, 220)}${scopeSuffix}`
  })
  const person: DigestSection = {
    heading: '### The person\nCheck every answer and action against these, also when the request does not mention them:',
    entries: bullets(episodes.filter(isStanding)),
  }
  const others: DigestSection = { heading: '### Key Facts', entries: bullets(episodes.filter(episode => !isStanding(episode))) }
  const procedures: DigestSection = {
    heading: '### Procedural Playbooks',
    entries: playbooks.map((playbook) => {
      const counts = `${playbook.successCount} ok / ${playbook.failureCount} fail`
      const line = `- **${playbook.name}** (${playbook.domain}, ${counts}): ${condenseLine(playbook.trigger, 160)}`
      // Steps of a lesson for this folder are likely needed; those of the others come to mind when a request fits them.
      return playbook.steps.length > 0 && playbook.domain.startsWith('folder:')
        ? `${line}\n  Steps: ${condenseLine(playbook.steps.join('; '), 320)}`
        : line
    }),
  }

  const full = `${intro}${renderSection(person)}${renderSection(others)}${renderSection(procedures)}`
  if (full.length <= maxChars) return full
  const suffix = '\n... (truncated; call memory_recall for more)'
  if (maxChars <= suffix.length) return full.slice(0, maxChars)
  const room = maxChars - suffix.length - intro.length
  if (room <= 0) return `${full.slice(0, maxChars - suffix.length).trimEnd()}${suffix}`
  const forPlaybooks = Math.min(renderSection(procedures).length, Math.floor(room * PLAYBOOKS_SHARE))
  const forOthers = Math.min(renderSection(others).length, Math.floor(room * FACTS_SHARE))
  // What one section leaves unused goes to the next.
  const personText = renderSection(person, room - forPlaybooks - forOthers)
  const othersText = renderSection(others, room - forPlaybooks - personText.length)
  return `${intro}${personText}${othersText}${renderSection(procedures, room - personText.length - othersText.length)}${suffix}`
}
