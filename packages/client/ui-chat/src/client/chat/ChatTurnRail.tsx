/** Turn rail subscription isolated from ChatView so streaming previews redraw only the rail. */
import { useMemo } from 'react'
import type { ChatViewSlotProps } from '../contract/slots.ts'
import type { TurnRailItem } from './turn-rail-items.ts'
import { mergeTurnRailItems } from './turn-rail-items.ts'
import { TurnNavigator } from './TurnNavigator.tsx'

interface ChatTurnRailProps {
  readonly useChat: ChatViewSlotProps['useChat']
  readonly useProjection: ChatViewSlotProps['useProjection']
  readonly activeTurn: number | null
  readonly busyTurn: number | null
  readonly onNavigate: (item: TurnRailItem) => void
  /** Return focus to the transcript when the rail hides while it holds focus. */
  readonly onHiddenBlur: () => void
  /** A folded Conversation keeps the whole-log outline out: it points into the withheld history. */
  readonly inheritedFolded: boolean
  readonly t: ChatViewSlotProps['t']
}

/** Render the rail from its own preview and outline subscriptions. */
export function ChatTurnRail({
  useChat, useProjection, activeTurn, busyTurn, onNavigate, onHiddenBlur, inheritedFolded, t,
}: ChatTurnRailProps) {
  // The rail's items are accumulated in the Chat snapshot, so this selector is
  // both the data and its change signal: the array identity moves when a Turn
  // enters, leaves, or changes its preview.
  const turnNavigationItems = useChat(s => s.navigation.items())
  // Host-computed whole-log outline; the merge is view-layer only (the
  // conversation snapshot never carries projection values).
  const turnOutline = useProjection('turnOutline')
  const railItems = useMemo(
    () => mergeTurnRailItems(turnNavigationItems, inheritedFolded ? undefined : turnOutline),
    [turnNavigationItems, turnOutline, inheritedFolded],
  )
  return (
    <TurnNavigator
      items={railItems}
      activeTurn={activeTurn}
      busyTurn={busyTurn}
      onNavigate={onNavigate}
      onHiddenBlur={onHiddenBlur}
      t={t}
    />
  )
}
