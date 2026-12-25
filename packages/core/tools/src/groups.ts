/**
 * On-demand tool groups: large tool families (desktop control, a browser) stay out of every request until the
 * agent loads them, so a step does not pay for dozens of definitions it never uses.
 * @module @hackdevcode/dsh-tools/groups
 */

import type { Message } from '@hackdevcode/dsh-llm'

/** One on-demand group a tool joins. */
export interface ToolGroup {
  /** Group name the model passes to `load_tools`, such as `desktop`. */
  readonly name: string
  /** What the group's tools do, shown to the model in the list of groups. */
  readonly description: string
  /** How to use the tools well, told once in the result of `load_tools`, so it costs nothing before. */
  readonly hint?: string | undefined
}

/** Options of one tool registration. */
export interface ToolRegistrationOptions {
  /**
   * Put the tool in an on-demand group: it stays out of an Agent's requests until that Agent calls `load_tools` with
   * the group's name. Use it for large tool families an Agent needs only for some tasks.
   */
  readonly group?: ToolGroup
}

/** Name of the model-facing tool that loads a group. */
export const LOAD_TOOLS_NAME = 'load_tools'

/** The line a tool result records the groups it loaded on; `tool_search` writes it, and so may tools named as recorders. */
const SEARCH_GROUPS_LINE = /^Loaded tool groups: (.+)\. Their other tools were added too\.$/mu

/**
 * The line a tool result uses to record the groups it loaded, so a resumed conversation loads them again.
 * @param groups - the loaded group names.
 * @returns the line.
 */
export function loadedGroupsLine(groups: readonly string[]): string {
  return `Loaded tool groups: ${groups.join(', ')}. Their other tools were added too.`
}

/**
 * The group names one `load_tools` call asks for: one name, or several separated by commas.
 * @param value - the call's `group` argument.
 * @returns the trimmed, distinct names.
 */
export function splitGroupNames(value: string): string[] {
  return [...new Set(value.split(',').map(name => name.trim()).filter(name => name.length > 0))]
}

/**
 * The groups a conversation loaded: each `load_tools` call answered by a result that is not an error, and each group a
 * successful result of a recorder tool (`tool_search` by default) names on its {@link loadedGroupsLine}.
 * @param messages - the conversation in order.
 * @param recorders - names of the tools whose results record loaded groups.
 * @returns the loaded group names.
 */
export function groupsLoadedIn(
  messages: readonly Message[], recorders: ReadonlySet<string> = new Set(['tool_search']),
): string[] {
  const requested = new Map<string, string>()
  const searches = new Set<string>()
  const loaded: string[] = []
  for (const message of messages) {
    if (message.role === 'assistant') {
      for (const block of message.content) {
        if (block.type !== 'tool-call') continue
        if (recorders.has(block.name)) searches.add(block.id)
        if (block.name !== LOAD_TOOLS_NAME) continue
        let group: unknown
        try {
          group = (JSON.parse(block.arguments) as { group?: unknown }).group
        } catch {
          // A call whose arguments are not JSON was refused, so it loaded nothing.
          continue
        }
        if (typeof group === 'string' && group.trim() !== '') requested.set(block.id, group.trim())
      }
    } else if (message.role === 'tool' && message.isError !== true) {
      if (searches.has(message.toolCallId)) {
        for (const block of message.content) {
          const match = block.type === 'text' ? SEARCH_GROUPS_LINE.exec(block.text) : null
          if (match?.[1] !== undefined) loaded.push(...splitGroupNames(match[1]))
        }
      }
      const group = requested.get(message.toolCallId)
      if (group !== undefined) loaded.push(...splitGroupNames(group))
    }
  }
  return loaded
}

/** What an agent's Session still shows of the groups it loaded before this agent object existed. */
export interface RestoredGroupLoads {
  /** Groups its conversation names as loaded. */
  readonly groups: Iterable<string>
  /** Tools its last request offered; the group of each one was loaded, also when no message records the load. */
  readonly tools: Iterable<string>
}

/** One agent's loaded groups. */
interface AgentGroups {
  readonly names: Set<string>
  /** Restored tool names no group holds yet; an MCP server may register its tools after the agent is first asked about. */
  readonly pending: Set<string>
}

/** One declared group. */
interface GroupRecord {
  readonly description: string
  readonly hint: string | undefined
  /** Registrations currently tagged with the group. */
  members: number
}

/** The groups declared in one tool runtime and which agents have loaded them. */
export class ToolGroups {
  private readonly groups = new Map<string, GroupRecord>()
  private readonly loaded = new WeakMap<object, AgentGroups>()
  /** The group of each grouped tool name, with how many registrations of that name the group holds. */
  private readonly tools = new Map<string, { group: string; count: number }>()

  /**
   * @param restore - the loads an agent's Session still shows, read once, the first time the agent is asked about; a
   * resumed or forked session gets a new agent object, and its log still holds those loads.
   */
  constructor(private readonly restore: (agent: object) => RestoredGroupLoads = () => ({ groups: [], tools: [] })) {}

  /** The agent's loaded set, rebuilt from its Session the first time and completed as restored tools register. */
  private loadedBy(agent: object): Set<string> {
    let state = this.loaded.get(agent)
    if (state === undefined) {
      const { groups, tools } = this.restore(agent)
      state = { names: new Set(groups), pending: new Set(tools) }
      this.loaded.set(agent, state)
    }
    for (const tool of state.pending) {
      const group = this.groupOf(tool)
      if (group === undefined) continue
      state.names.add(group)
      state.pending.delete(tool)
    }
    return state.names
  }

  /**
   * Declare a group, or count one more member of an existing group.
   * @param name - group name, such as `desktop`.
   * @param description - what the group's tools do, shown to the model.
   * @param tool - the member's tool name, when it has one.
   * @param hint - how to use the tools well, for the result of `load_tools`.
   * @returns the disposer that removes this member, and the group when it was the last.
   */
  join(name: string, description: string, tool?: string, hint?: string): () => void {
    const record = this.groups.get(name)
    if (record === undefined) this.groups.set(name, { description, hint, members: 1 })
    else record.members += 1
    if (tool !== undefined) {
      const entry = this.tools.get(tool)
      if (entry === undefined || entry.group !== name) this.tools.set(tool, { group: name, count: 1 })
      else entry.count += 1
    }
    let joined = true
    return () => {
      if (!joined) return
      joined = false
      const entry = tool === undefined ? undefined : this.tools.get(tool)
      if (entry !== undefined && entry.group === name && --entry.count <= 0) this.tools.delete(tool as string)
      const current = this.groups.get(name)
      if (current === undefined) return
      current.members -= 1
      if (current.members <= 0) this.groups.delete(name)
    }
  }

  /**
   * Whether a group is declared.
   * @param name - group name.
   * @returns true while at least one registration belongs to it.
   */
  has(name: string): boolean {
    return this.groups.has(name)
  }

  /**
   * The group a tool belongs to.
   * @param tool - the tool name.
   * @returns the group name, or undefined when no group holds it.
   */
  groupOf(tool: string): string | undefined {
    return this.tools.get(tool)?.group
  }

  /**
   * How to use a group's tools well.
   * @param name - group name.
   * @returns the hint, or undefined when the group has none.
   */
  hintOf(name: string): string | undefined {
    return this.groups.get(name)?.hint
  }

  /** Whether any group is declared. */
  get size(): number {
    return this.groups.size
  }

  /**
   * Whether an agent has loaded a group.
   * @param agent - the agent preparing a step.
   * @param name - group name.
   * @returns true once the agent loaded the group.
   */
  isLoaded(agent: object, name: string): boolean {
    return this.loadedBy(agent).has(name)
  }

  /**
   * Load a group for one agent.
   * @param agent - the calling agent.
   * @param name - group name.
   * @returns false when no such group is declared.
   */
  load(agent: object, name: string): boolean {
    if (!this.groups.has(name)) return false
    this.loadedBy(agent).add(name)
    return true
  }

  /**
   * Describe every group for the model, marking the ones an agent already loaded.
   * @param agent - the agent the description is for, when known.
   * @returns one line per group.
   */
  describe(agent?: object): string {
    return [...this.groups].map(([name, record]) =>
      `- ${name}${agent !== undefined && this.isLoaded(agent, name) ? ' (loaded)' : ''}: ${record.description}`).join('\n')
  }
}
