/** Registry of the on-demand tool groups' tools, which each Agent sees once it loaded their group. @module */
import type { ScopeKey } from '@hackdevcode/dsh-scope'
import type { ToolDefinition } from './contracts.ts'
import type { ToolGroups } from './groups.ts'
import { NativeToolRegistry } from './native-registry.ts'

/**
 * Registry whose tools belong to on-demand groups: an Agent sees a tool only after it loaded the tool's group with
 * `load_tools`. Included once in the global layer, so Agents inherit it and their restrictions still apply. The
 * unscoped view lists every grouped tool, so restrictions and catalogs can name a tool before an Agent loads it.
 */
export class GroupedToolRegistry extends NativeToolRegistry {
  /** @param groups - group membership and which Agents loaded each group. */
  constructor(private readonly groups: ToolGroups) {
    super('the on-demand tool groups')
  }

  override get(name: string, scope?: ScopeKey): ToolDefinition | undefined {
    const definition = super.get(name, scope)
    return definition === undefined || this.loaded(name, scope) ? definition : undefined
  }

  override getAll(scope?: ScopeKey): readonly ToolDefinition[] {
    const all = super.getAll(scope)
    return scope === undefined ? all : all.filter(tool => this.loaded(tool.name, scope))
  }

  /**
   * Whether the viewing scope loaded the tool's group; the unscoped view sees every tool.
   * @param name - tool name.
   * @param scope - the viewing Agent, or undefined for the unscoped view.
   * @returns true when the tool is offered to that view.
   */
  private loaded(name: string, scope: ScopeKey | undefined): boolean {
    if (scope === undefined) return true
    const group = this.groups.groupOf(name)
    return group !== undefined && this.groups.isLoaded(scope, group)
  }
}
