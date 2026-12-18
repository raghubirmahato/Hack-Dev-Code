import { isVisibleChatNode } from '../contract/chat-visibility.ts'
import type { ChatNode } from '../contract/chat-nodes.ts'
import type { ChatLocationNodeIndex, ChatNodeStore, TurnNavigationItem } from '../contract/snapshot.ts'

/**
 * Preview budgets, sized to the rail card's clamps (one prompt line, up to
 * three response lines) and mirrored by the turnOutline projection so a turn
 * shows the same words before and after its events load. Anything past a
 * budget is invisible; copying whole transcripts into navigation state would
 * otherwise grow with the loaded window on every structural update.
 */
const PROMPT_PREVIEW_LIMIT = 50
const RESPONSE_PREVIEW_LIMIT = 120

/** Join rendered text, collapse whitespace, and cap at `limit` with a trailing ellipsis when clipped. */
// Deliberate mirror of the turnOutline projection's preview(): the wire
// boundary forbids sharing code with the host package.
/* jscpd:ignore-start */
function preview(parts: Iterable<string>, limit: number): string {
  let text = ''
  let unread = false
  for (const part of parts) {
    if (text.length >= limit * 2) {
      unread = true
      break
    }
    // Per-part bound: this runs on every structural rail update, so one huge
    // text block must not be concatenated (and regex-normalized) whole for a
    // preview this short.
    const clipped = part.length > limit * 2
    const chunk = clipped ? part.slice(0, limit * 2) : part
    text += text === '' ? chunk : ` ${chunk}`
    if (clipped) {
      unread = true
      break
    }
  }
  const normalized = text.replace(/\s+/g, ' ').trim()
  if (normalized.length > limit - 1) return `${normalized.slice(0, limit - 1).trimEnd()}…`
  return unread ? `${normalized}…` : normalized
}
/* jscpd:ignore-end */

function promptText(node: ChatNode): string {
  if (node.kind !== 'user') return ''
  return preview(node.data.content.flatMap(block => block.type === 'text' ? [block.text] : []), PROMPT_PREVIEW_LIMIT)
}

function responseText(node: ChatNode): string {
  if (node.kind !== 'assistant-step') return ''
  return preview(
    node.data.blocks.flatMap(block => block.kind === 'text' ? [block.text] : []),
    RESPONSE_PREVIEW_LIMIT,
  )
}

/**
 * Whether two items carry the same rail state, so the reader can keep its array.
 * @param left - previously published item, when the Turn had one.
 * @param right - freshly derived item, when the Turn still has one.
 * @returns whether both sides describe the same mark.
 */
export function sameTurnNavigationItem(
  left: TurnNavigationItem | undefined,
  right: TurnNavigationItem | undefined,
): boolean {
  if (left === undefined || right === undefined) return left === right
  return left.turn === right.turn && left.anchorKey === right.anchorKey
    && left.prompt === right.prompt && left.response === right.response
}

/**
 * One loaded Turn's rail item with the Node keys its previews came from, so a
 * content-only update can refresh the item without rescanning every Node in
 * the Turn.
 */
export interface TurnNavigationEntry {
  readonly item: TurnNavigationItem
  /** Visible user Node supplying the prompt preview, when the Turn has one. */
  readonly userKey: string | undefined
  /** Last visible assistant-step Node with response text, when the Turn has one. */
  readonly responseKey: string | undefined
}

/**
 * Project one loaded Turn into its rail item.
 * @param turn - Turn number the item addresses.
 * @param locations - live Location index supplying the Turn's node keys.
 * @param nodes - live Chat node store.
 * @returns the item, or undefined when the Turn has no visible loaded node.
 */
export function turnNavigationItem(
  turn: number,
  locations: ChatLocationNodeIndex,
  nodes: ChatNodeStore,
): TurnNavigationItem | undefined {
  return turnNavigationEntry(turn, locations, nodes)?.item
}

/**
 * Project one loaded Turn and remember the Nodes its previews read from.
 * @param turn - Turn number the item addresses.
 * @param locations - live Location index supplying the Turn's node keys.
 * @param nodes - live Chat node store.
 * @returns the entry, or undefined when the Turn has no visible loaded node.
 */
export function turnNavigationEntry(
  turn: number,
  locations: ChatLocationNodeIndex,
  nodes: ChatNodeStore,
): TurnNavigationEntry | undefined {
  const keys = locations.getTurn(turn)
  let first: ChatNode | undefined
  let user: ChatNode<'user'> | undefined
  for (const key of keys) {
    const raw = nodes.get(key)
    if (raw === undefined) continue
    const node = raw as ChatNode
    if (!isVisibleChatNode(node)) continue
    first ??= node
    if (user === undefined && node.kind === 'user') {
      user = node
      break
    }
  }
  const anchor = user ?? first
  if (anchor === undefined) return undefined
  let responseKey: string | undefined
  let response = ''
  for (let index = keys.length - 1; index >= 0; index--) {
    const raw = nodes.get(keys[index] as string)
    if (raw === undefined) continue
    const node = raw as ChatNode
    if (!isVisibleChatNode(node) || node.kind !== 'assistant-step') continue
    const text = responseText(node)
    if (text === '') continue
    responseKey = node.key
    response = text
    break
  }
  return {
    item: {
      turn,
      anchorKey: anchor.key,
      prompt: user === undefined ? '' : promptText(user),
      response,
    },
    userKey: user?.key,
    responseKey,
  }
}

/**
 * Refresh a Turn's entry for content-only Node changes. Membership, order,
 * visibility, and kinds are fixed on that path, so a changed preview source
 * updates directly; any change that could reorder or remove the preview
 * source falls back to a full Turn scan.
 * @param entry - cached entry from the last structural or preview update.
 * @param changed - content-only changed visible Nodes of this Turn.
 * @param locations - live Location index supplying the Turn's node keys.
 * @param nodes - live Chat node store.
 * @returns the updated entry, or the same entry when no preview moved.
 */
export function updateTurnNavigationEntry(
  entry: TurnNavigationEntry,
  changed: readonly ChatNode[],
  locations: ChatLocationNodeIndex,
  nodes: ChatNodeStore,
): TurnNavigationEntry {
  let item = entry.item
  let dirty = false
  for (const node of changed) {
    if (node.kind === 'user') {
      if (node.key !== entry.userKey) return recomputeTurnNavigationEntry(entry, locations, nodes)
      const prompt = promptText(node)
      if (prompt !== item.prompt) {
        item = { ...item, prompt }
        dirty = true
      }
      continue
    }
    if (node.kind !== 'assistant-step') continue
    const response = responseText(node)
    if (node.key === entry.responseKey) {
      if (response === '') return recomputeTurnNavigationEntry(entry, locations, nodes)
      if (response !== item.response) {
        item = { ...item, response }
        dirty = true
      }
      continue
    }
    // A different assistant step gained text; only the ordered Turn scan knows whether it is last.
    if (response !== '') return recomputeTurnNavigationEntry(entry, locations, nodes)
  }
  return dirty ? { item, userKey: entry.userKey, responseKey: entry.responseKey } : entry
}

function recomputeTurnNavigationEntry(
  previous: TurnNavigationEntry,
  locations: ChatLocationNodeIndex,
  nodes: ChatNodeStore,
): TurnNavigationEntry {
  const derived = turnNavigationEntry(previous.item.turn, locations, nodes)
  if (derived === undefined) return previous
  return sameTurnNavigationItem(previous.item, derived.item)
    ? { ...derived, item: previous.item }
    : derived
}
