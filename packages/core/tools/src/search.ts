/**
 * `tool_search`: one tool that finds deferred tools by keyword and adds them, so a large set of on-demand tools
 * (the core tool groups, MCP servers that opt in) costs one schema and one short section instead of a loader and
 * a catalog each.
 * @module @hackdevcode/dsh-tools/search
 */

/** Name of the model-facing search tool. */
export const TOOL_SEARCH_NAME = 'tool_search'

/** One tool the search can find and add. */
export interface ToolSearchEntry {
  /** The tool's model-facing name. */
  readonly name: string
  /** The tool's description; its first line is shown in results. */
  readonly description: string
  /** Where the tool comes from, such as `group desktop` or `MCP server github`; listed in the search guidance. */
  readonly source: string
  /** The core tool group the entry loads, when it comes from one; recorded so a resumed Session restores it. */
  readonly group?: string
  /**
   * Add the tool to the agent's tool list from its next step.
   * @param agent - the calling agent.
   */
  load(agent: object): void
}

/** A source of searchable entries, read at each search. */
export type ToolSearchProvider = (agent: object) => readonly ToolSearchEntry[]

/** Most results one search returns. */
export const MAX_SEARCH_RESULTS = 20
/** Results a search returns when the model gives no limit. */
export const DEFAULT_SEARCH_RESULTS = 8

/** Lower-case words of at least two characters or with a digit, split on anything that is not a letter or digit. */
function words(text: string): string[] {
  return text.toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter(word => word.length >= 2 || /\p{N}/u.test(word))
}

/**
 * Rank entries against a query: each query word found in the name counts 3, in the description 1, and an entry must
 * match at least one word. Ties keep name order so results are stable.
 * @param entries - the searchable entries.
 * @param query - the model's keywords.
 * @param limit - most results.
 * @returns the best entries, best first.
 */
export function rankToolSearch(entries: readonly ToolSearchEntry[], query: string, limit: number): ToolSearchEntry[] {
  const wanted = [...new Set(words(query))]
  if (wanted.length === 0) return []
  const scored: { entry: ToolSearchEntry; score: number }[] = []
  for (const entry of entries) {
    const name = entry.name.toLowerCase()
    const description = entry.description.toLowerCase()
    const source = entry.source.toLowerCase()
    let score = 0
    for (const word of wanted) {
      if (name.includes(word)) score += 3
      else if (description.includes(word) || source.includes(word)) score += 1
    }
    if (score > 0) scored.push({ entry, score })
  }
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    if (a.entry.name < b.entry.name) return -1
    return a.entry.name > b.entry.name ? 1 : 0
  })
  return scored.slice(0, limit).map(item => item.entry)
}

/**
 * The first description line with whitespace collapsed, capped for a result line.
 * @param description - a tool description.
 * @returns at most 160 characters.
 */
export function searchSummary(description: string): string {
  const [first = ''] = description.trim().split('\n', 1)
  const line = first.replaceAll(/\s+/gu, ' ').trim()
  return line.length <= 160 ? line : `${line.slice(0, 157)}...`
}
