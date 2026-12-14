/**
 * The `worktree` projection: every checkout this service recorded creating for a Session, which of them the
 * Session created itself, and the existing checkouts it entered. The service records them as the typed Session events
 * `worktree/created` and `worktree/entered`; the `plugin:worktree/*` records earlier releases wrote are still read.
 */

import { pluginRecordOf } from '@hackdevcode/dsh-session-store'
import type { SessionEvent } from '@hackdevcode/dsh-session'
import type { ProjectionDefinition } from '@hackdevcode/dsh-session-projection'
import { z } from 'zod'
import type { CreatedWorktree, EnteredWorktree, WorktreeCreation } from './types.ts'

/** Session event of a checkout this service created for the Session, recorded after the Session entered it. */
export const CREATED_EVENT = 'worktree/created'

/** Session event of an existing checkout the Session entered, recorded after the Session entered it. */
export const ENTERED_EVENT = 'worktree/entered'

/**
 * Plugin record type earlier releases wrote for a created checkout, read so their Sessions keep their checkouts.
 * Nothing writes it any more; the service records {@link CREATED_EVENT}.
 */
export const CREATED_RECORD = 'plugin:worktree/created'

/**
 * Plugin record type earlier releases wrote for an entered checkout, read so their Sessions keep their entries.
 * Nothing writes it any more; the service records {@link ENTERED_EVENT}.
 */
export const ENTERED_RECORD = 'plugin:worktree/entered'

declare module '@hackdevcode/dsh-session/types' {
  interface SessionEventMap {
    /** A checkout the worktree service created for the Session, which entered it in the same operation. */
    'worktree/created': CreatedWorktree
    /** An existing checkout the Session entered, and the checkout it entered from. */
    'worktree/entered': EnteredWorktree
  }
  interface PluginRecordMap {
    /** A checkout the worktree service created for the Session, which entered it in the same operation. */
    'plugin:worktree/created': CreatedWorktree
    /** An existing checkout the Session entered, and the checkout it entered from. */
    'plugin:worktree/entered': EnteredWorktree
  }
}

declare module '@hackdevcode/dsh-session-projection/types' {
  interface SessionProjectionMap {
    /** Checkouts recorded in the Session's log, in creation order. */
    worktree: readonly WorktreeCreation[]
  }
}

/**
 * Host state of the `worktree` unit: creations so far, the fork boundary that decides ownership, and the
 * entered checkouts, one entry per directory.
 */
export interface WorktreeProjectionState {
  readonly created: readonly WorktreeCreation[]
  readonly entered: readonly EnteredWorktree[]
  readonly inheritedEventCount: number
}

/** Validates a `plugin:worktree/created` payload; a reader of the record applies it before trusting the data. */
export const createdWorktreeSchema: z.ZodType<CreatedWorktree> = z.object({
  path: z.string().min(1),
  branch: z.string().min(1),
  baseCommit: z.string().min(1),
  repositoryRoot: z.string().min(1),
}).strict()

/** Validates a `plugin:worktree/entered` payload before the fold trusts it. */
const enteredWorktreeSchema: z.ZodType<EnteredWorktree> = z.object({
  path: z.string().min(1),
  branch: z.string().min(1).exactOptional(),
  repositoryRoot: z.string().min(1),
}).strict()

const creationSchema: z.ZodType<WorktreeCreation> = z.object({
  worktree: createdWorktreeSchema,
  owned: z.boolean(),
}).strict()

const stateSchema: z.ZodType<WorktreeProjectionState> = z.object({
  created: z.array(creationSchema),
  entered: z.array(enteredWorktreeSchema),
  inheritedEventCount: z.number().int().nonnegative(),
}).strict()

/** The kind and payload of a worktree event, typed or one of the plugin records earlier releases wrote. */
function worktreeEventOf(event: SessionEvent): { kind: 'created' | 'entered'; data: unknown } | undefined {
  if (event.type === CREATED_EVENT) return { kind: 'created', data: event.data }
  if (event.type === ENTERED_EVENT) return { kind: 'entered', data: event.data }
  const record = pluginRecordOf(event)
  if (record?.type === CREATED_RECORD) return { kind: 'created', data: record.data }
  if (record?.type === ENTERED_RECORD) return { kind: 'entered', data: record.data }
  return undefined
}

/**
 * Fold `worktree/created` and `worktree/entered` events, and the `plugin:worktree/*` records earlier releases
 * wrote; one whose payload fails validation is skipped, as a restored event
 * carries whatever an earlier build wrote. A creation whose seq lies inside
 * the fork-inherited prefix is a reference the fork carries, not a checkout it
 * created, so `owned` is false there and true for the Session's own records.
 * A later entry of one directory replaces the earlier one, so the entered
 * list grows with the directories entered, not with the entries.
 */
export const worktreeProjection = {
  key: 'worktree',
  stateVersion: 2,
  stateSchema,
  init: (_header, inheritedEventCount) => ({ created: [], entered: [], inheritedEventCount }),
  apply: (state, event: SessionEvent) => {
    const found = worktreeEventOf(event)
    if (found?.kind === 'entered') {
      const parsed = enteredWorktreeSchema.safeParse(found.data)
      if (!parsed.success) return state
      return { ...state, entered: [...state.entered.filter(entered => entered.path !== parsed.data.path), parsed.data] }
    }
    if (found?.kind !== 'created') return state
    const parsed = createdWorktreeSchema.safeParse(found.data)
    if (!parsed.success) return state
    return { ...state, created: [...state.created, { worktree: parsed.data, owned: event.seq >= state.inheritedEventCount }] }
  },
  wire: { viewSchema: z.array(creationSchema), view: state => state.created },
} satisfies ProjectionDefinition<'worktree', WorktreeProjectionState>
