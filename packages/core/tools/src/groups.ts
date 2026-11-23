/**
 * On-demand tool groups: large tool families (desktop control, a browser) stay out of every request until the
 * agent loads them, so a step does not pay for dozens of definitions it never uses.
 * @module @hackdevcode/dsh-tools/groups
 */

/** Name of the model-facing tool that loads a group. */
export const LOAD_TOOLS_NAME = 'load_tools'

/** The conversation shape {@link groupsLoadedIn} reads: assistant tool calls and the tool results answering them. */
interface ConversationMessage {
  readonly role: string
  readonly content?: unknown
  readonly callId?: unknown
  readonly isError?: unknown
}

/**
 * The groups a conversation loaded: each `load_tools` call answered by a result that is not an error.
 * @param messages - the conversation in order.
 * @returns the loaded group names.
 */
export function groupsLoadedIn(messages: readonly ConversationMessage[]): string[] {
  const requested = new Map<string, string>()
  const loaded: string[] = []
  for (const message of messages) {
    if (message.role === 'assistant' && Array.isArray(message.content)) {
      for (const block of message.content as readonly { type?: unknown; id?: unknown; name?: unknown; arguments?: unknown }[]) {
        if (block.type !== 'tool-call' || block.name !== LOAD_TOOLS_NAME || typeof block.id !== 'string' || typeof block.arguments !== 'string') continue
        let group: unknown
        try {
          group = (JSON.parse(block.arguments) as { group?: unknown }).group
        } catch {
          // A call whose arguments are not JSON was refused, so it loaded nothing.
          continue
        }
        if (typeof group === 'string' && group.trim() !== '') requested.set(block.id, group.trim())
      }
    } else if (message.role === 'tool' && typeof message.callId === 'string' && message.isError !== true) {
      const group = requested.get(message.callId)
      if (group !== undefined) loaded.push(group)
    }
  }
  return loaded
}

/** One declared group. */
interface GroupRecord {
  readonly description: string
  /** Registrations currently tagged with the group. */
  members: number
}

/** The groups declared in one tool runtime and which agents have loaded them. */
export class ToolGroups {
  private readonly groups = new Map<string, GroupRecord>()
  private readonly loaded = new WeakMap<object, Set<string>>()

  /**
   * @param restore - the groups an agent loaded earlier in its conversation, read the first time the agent is asked
   * about; a resumed or forked session gets a new agent object, and its history still holds those loads.
   */
  constructor(private readonly restore: (agent: object) => Iterable<string> = () => []) {}

  /** The agent's loaded set, rebuilt from its conversation the first time. */
  private loadedBy(agent: object): Set<string> {
    let set = this.loaded.get(agent)
    if (set === undefined) {
      set = new Set(this.restore(agent))
      this.loaded.set(agent, set)
    }
    return set
  }

  /**
   * Declare a group, or count one more member of an existing group.
   * @param name - group name, such as `desktop`.
   * @param description - what the group's tools do, shown to the model.
   * @returns the disposer that removes this member, and the group when it was the last.
   */
  join(name: string, description: string): () => void {
    const record = this.groups.get(name)
    if (record === undefined) this.groups.set(name, { description, members: 1 })
    else record.members += 1
    let joined = true
    return () => {
      if (!joined) return
      joined = false
      const current = this.groups.get(name)
      if (current === undefined) return
      current.members -= 1
      if (current.members <= 0) this.groups.delete(name)
    }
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
