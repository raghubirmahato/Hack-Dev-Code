/**
 * Default bounds for Cua Driver window snapshots.
 * @module @hackdevcode/dsh-computer-use-cua-driver-native/snapshot
 */

/** Accessibility nodes one window snapshot walks unless the model asks for more; the driver default is 5 000. */
const SNAPSHOT_MAX_ELEMENTS = 400
/** Long edge of a window snapshot's screenshot unless the model asks otherwise. */
const SNAPSHOT_MAX_DIMENSION = 1280

/**
 * Bound window snapshots by default. Every snapshot stays in the conversation, so a full 5 000-node tree with a
 * full-size screenshot on each step multiplies the cost of every later request; the model can still ask for more.
 * @param name - upstream tool name.
 * @param args - the model's arguments.
 * @returns the arguments sent to the driver.
 */
export function withSnapshotDefaults(name: string, args: unknown): unknown {
  if (name !== 'get_window_state' || typeof args !== 'object' || args === null || Array.isArray(args)) return args
  const record = args as Record<string, unknown>
  return {
    ...record,
    ...record['max_elements'] === undefined && record['query'] === undefined ? { max_elements: SNAPSHOT_MAX_ELEMENTS } : {},
    ...record['max_dimension'] === undefined ? { max_dimension: SNAPSHOT_MAX_DIMENSION } : {},
  }
}

/**
 * Put a snapshot's id in the text the model reads. The driver returns `snapshot_id` and each element's
 * `element_token` only in structured content, while the model sees the text rendering; without the id it cannot
 * address elements and guesses one, which the driver rejects as stale.
 * @param name - upstream tool name.
 * @param result - the driver's raw MCP result.
 * @returns the result with the id prepended to its first text block.
 */
export function withSnapshotIdentity(name: string, result: unknown): unknown {
  if (name !== 'get_window_state' || typeof result !== 'object' || result === null) return result
  const record = result as { content?: unknown; structuredContent?: { snapshot_id?: unknown } }
  const id = record.structuredContent?.snapshot_id
  if (typeof id !== 'string' || !Array.isArray(record.content)) return result
  const note = `snapshot_id=${id}. Address an element with element_token "${id}:<element_index>" (for example "${id}:5"), `
    + `or with snapshot_id "${id}" plus element_index. A newer snapshot of this window replaces these.\n`
  const content = record.content as { type?: unknown; text?: unknown }[]
  const first = content.findIndex(block => block.type === 'text' && typeof block.text === 'string')
  if (first < 0) return { ...record, content: [{ type: 'text', text: note }, ...content] }
  return { ...record, content: content.map((block, index) => index === first ? { ...block, text: note + String(block.text) } : block) }
}


/** Snapshots remembered per driver; older ones are forgotten first. */
const REMEMBERED_SNAPSHOTS = 64

/** Fields that name a window the older way, which the driver refuses beside `target`. */
const LEGACY_WINDOW_FIELDS: ReadonlySet<string> = new Set(['scope', 'pid', 'window_id'])

/**
 * Which window each recent snapshot came from, so a call that names an element only by its `element_token` (or
 * `snapshot_id`) still reaches the right window. The driver requires `pid` with a token and refuses the call
 * otherwise, which costs the model a whole step to repeat it.
 */
export class SnapshotWindows {
  private readonly windows = new Map<string, { readonly pid: number; readonly windowId?: number }>()

  /**
   * Note the window a `get_window_state` call read.
   * @param name - upstream tool name.
   * @param args - the arguments sent.
   * @param result - the driver's parsed result.
   */
  remember(name: string, args: unknown, result: unknown): void {
    if (name !== 'get_window_state' || !isRecord(args) || !isRecord(result)) return
    const id = isRecord(result['structuredContent']) ? result['structuredContent']['snapshot_id'] : undefined
    const pid = args['pid']
    if (typeof id !== 'string' || typeof pid !== 'number') return
    const windowId = args['window_id']
    this.windows.delete(id)
    this.windows.set(id, { pid, ...typeof windowId === 'number' ? { windowId } : {} })
    if (this.windows.size > REMEMBERED_SNAPSHOTS) {
      const oldest = this.windows.keys().next().value
      if (oldest !== undefined) this.windows.delete(oldest)
    }
  }

  /**
   * Add the snapshot's `pid` and `window_id` to a call that addresses an element only by token or snapshot id.
   * Calls that name a `pid` themselves are left alone. A `target` wins over the older `scope`, `pid` and `window_id`
   * fields, which the driver refuses beside it; fields that name another window than the target stay, so it still refuses.
   * @param args - the model's arguments.
   * @returns the arguments to send.
   */
  complete(args: unknown): unknown {
    if (!isRecord(args)) return args
    const target = args['target']
    if (target !== undefined) {
      const differs = (key: string): boolean =>
        isRecord(target) && args[key] !== undefined && target[key] !== undefined && target[key] !== args[key]
      if (differs('pid') || differs('window_id')) return args
      return Object.fromEntries(Object.entries(args).filter(([key]) => !LEGACY_WINDOW_FIELDS.has(key)))
    }
    if (args['pid'] !== undefined) return args
    const token = args['element_token']
    const id = typeof token === 'string' ? token.split(':')[0] : args['snapshot_id']
    if (typeof id !== 'string') return args
    const window = this.windows.get(id)
    if (window === undefined) return args
    return { ...args, pid: window.pid, ...window.windowId !== undefined && args['window_id'] === undefined ? { window_id: window.windowId } : {} }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
