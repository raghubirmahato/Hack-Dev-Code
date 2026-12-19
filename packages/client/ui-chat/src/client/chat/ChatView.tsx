// An enclosing `[data-conversation-scroll]` owns scrolling when present;
// otherwise this view owns it. Each row subscribes to one stable node key.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type {
  NodeKey, RenderEntry,
} from '@hackdevcode/dsh-client-ui-conversation/client'
import type { InboxState } from '@hackdevcode/dsh-agent/types'
import type { PendingSubmission } from '@hackdevcode/dsh-api-session-controller/client'
import {
  Button, FenceCodeBlock, IconChevronDownOutlineRegular, MarkdownDelegateProvider, Modal,
  type MarkdownDelegateFenceInfo, type MarkdownMenuTarget,
} from '@hackdevcode/dsh-client-ui-primitives/client'
import { isAtOrOutside } from '../contract/group-tree.ts'
import type { ChatFlowHookContext, ChatViewSlotProps, OpenFileOptions } from '../contract/slots.ts'
import type { ChatSnapshot } from '../contract/snapshot.ts'
import { markdownLabels } from '../markdown-labels.ts'
import { ChatAside } from './ChatAside.tsx'
import { ChatTurnRail } from './ChatTurnRail.tsx'
import {
  CHAT_WINDOW_LIMIT, chatEntryIdentity, useChatWindow,
} from './chat-window.ts'
import { useTextInteraction } from './text-interaction.ts'
import { useChatScroll } from './use-chat-scroll.ts'
import type { TurnRailItem } from './turn-rail-items.ts'
import { fileMediaUrl, resolveWorkspacePath, sessionFileAddress } from '@hackdevcode/dsh-util-workspace-path'
import { selectSessionDirectory } from '@hackdevcode/dsh-api-session-controller/client/directories'
import css from './ChatView.module.css'

/** Host/OS refusal text for the file-open dialog; empty throws keep a locale fallback. */
function openFailureMessage(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : String(error)
  return message === '' ? fallback : message
}

/**
 * Durable input identities suppress matching echoes in the same render.
 * The last input's Turn also distinguishes an empty opening control from
 * one whose human input or trigger notice is already present.
 */
function observedInputs(
  order: readonly string[],
  nodes: ChatSnapshot['nodes'],
): { readonly rpcIds: ReadonlySet<string>; readonly lastInputTurn: number | undefined } {
  const observed = new Set<string>()
  let lastInputTurn: number | undefined
  for (const key of order) {
    const node = nodes.get(key)
    if (node === undefined || !isAtOrOutside(node, 'input')) continue
    if (node.location.kind === 'turn' || node.location.kind === 'step') lastInputTurn = node.location.turn.turn
    const data: unknown = node.data
    const source = typeof data === 'object' && data !== null && 'source' in data ? data.source : undefined
    if (typeof source === 'object' && source !== null && 'kind' in source && source.kind === 'user'
      && 'rpcId' in source && typeof source.rpcId === 'string') observed.add(source.rpcId)
  }
  return { rpcIds: observed, lastInputTurn }
}

/** The element that actually scrolls a Chat transcript, standalone or inside a Conversation host. */
function chatScroller(list: HTMLDivElement): HTMLElement {
  return list.closest<HTMLElement>('[data-conversation-scroll]') ?? list
}

/**
 * Align the rendered row with the given Chat anchor key to the transcript viewport's top edge.
 * @param list - Chat scroll element.
 * @param key - flow or anchor identity carried by the row.
 * @returns whether a matching rendered row was found.
 */
function alignChatRow(list: HTMLDivElement, key: string): boolean {
  const row = [...list.querySelectorAll<HTMLElement>('[data-chat-anchor-key], [data-chat-flow-key]')]
    .find(element => element.dataset.chatAnchorKey === key || element.dataset.chatFlowKey === key)
  if (row === undefined) return false
  const scroller = chatScroller(list)
  scroller.scrollTop += row.getBoundingClientRect().top - scroller.getBoundingClientRect().top
  return true
}

type PendingInput = PendingSubmission | InboxState['next-step'][number]

/** How long fold transitions stay enabled after a Turn stops running. */
const MOTION_TAIL_MS = 800
/** Loaded chat nodes past which a chat following its live tail drops back to the last page of history. */
const RELEASE_OLDER_AT_NODES = 400

/**
 * The chat view slot entry: pure component over the composed props; each
 * ordered business Node crosses the keyed renderer seat.
 */
export function ChatView({
  useSession, useChat, useConversation, useSessions, renderSlot,
  sessionId, openFile, openExternalLink, resolveFilePath, useContextMenu,
  loadOlder, consumeOlder, releaseOlder, loadThrough, loadImage, inspectCall, inspectRequest, chatScroll, forkAt, continueTask,
  undoLastPrompt, usePresentation, useProjection, useInteractionIds, dispatchInteraction, t, fileDrag,
}: ChatViewSlotProps) {
  const { getTriggerProps } = useContextMenu()
  const getMarkdownTriggerProps = useCallback((target: MarkdownMenuTarget) => getTriggerProps(() => {
    switch (target.kind) {
      case 'file': return { kind: 'file', value: { sessionId, path: resolveFilePath(target.path),
        ...(target.line === undefined ? {} : { line: target.line }) } }
      case 'url': return { kind: 'url', value: { sessionId, url: target.url } }
      case 'image': return { kind: 'image', value: { sessionId, url: target.url,
        ...(target.name === undefined ? {} : { name: target.name }),
        ...(target.mediaType === undefined ? {} : { mediaType: target.mediaType }),
        ...(target.path === undefined ? {} : { path: resolveFilePath(target.path) }) } }
    }
  }), [getTriggerProps, resolveFilePath, sessionId])
  const order = useChat(s => s.order)
  const groupedEntries = useConversation(snapshot => snapshot.views.grouped('chat')?.entries)
  const entries = useMemo<readonly RenderEntry[]>(() => groupedEntries
    ?? order.map(key => ({ kind: 'node', key: key as NodeKey })), [groupedEntries, order])
  const nodeStore = useChat(s => s.nodes)
  // A folded Conversation withholds inherited history: the Chat requests no older pages and shows no history control.
  const inheritedFolded = useConversation(snapshot => snapshot.inheritedHistoryFolded === true)
  const hasMore = useSession(s => s.hasMore) && !inheritedFolded
  const savedScrollKey = chatScroll.read()?.anchorKey
  const chatWindow = useChatWindow(entries, savedScrollKey)
  const loadedTurns = useMemo(() => {
    let count = 0
    for (const entry of entries) {
      if (entry.kind === 'node' && nodeStore.get(entry.key)?.kind === 'turn-tail') count += 1
    }
    return count
  }, [entries, nodeStore])
  const deferCompletedTurns = usePresentation(policy => policy.collapseTiming === 'next-input')
  const transcriptView = usePresentation(policy => policy.mode)
  // Scroll reconciliation reads turn identities and anchors, never preview text:
  // the anchors array keeps its identity while only a streaming preview moves.
  const scrollTurns = useChat(s => (
    s.navigation.anchors === undefined ? s.navigation.items() : s.navigation.anchors()
  ))
  const inbox = useProjection('inbox') as InboxState | undefined
  // Workspace root off the session list row: path summaries display relative to it.
  const cwd = useSessions(s => s.byId[sessionId]?.cwd)
  // The directory the Session works in now: a relative image target resolves from it, as a relative link does.
  const directory = useSessions(s => selectSessionDirectory(s, sessionId))
  const fileImages = useMemo(() => ({
    fileDrag,
    resolve: (path: string) => fileMediaUrl(document.baseURI, resolveWorkspacePath(directory, path)),
    resourceAddress: (path: string) => sessionFileAddress(sessionId, resolveWorkspacePath(directory, path)),
    labels: {
      open: t('image.open'), loading: t('image.loading'), failed: t('image.failed'),
      dialog: t('image.dialog'), close: t('image.close'),
    },
  }), [directory, t, fileDrag, sessionId])
  const codeLabels = useMemo(() => markdownLabels(t).code, [t])
  // Every fence in the flow dispatches by language; the content is the plain
  // code block, so a language without a layer renders as code without diff rows.
  const renderCode = useCallback((fence: MarkdownDelegateFenceInfo) => renderSlot('conversation.chat.markdown.fence', fence, {
    entryKey: fence.lang,
    children: (
      <FenceCodeBlock lang={fence.lang} code={fence.code} streaming={fence.streaming} labels={codeLabels} diff={false} />
    ),
  }), [renderSlot, codeLabels])
  const running = useSession(s => s.running)
  // Fold transitions run while a Turn is live, while an input is pending, and briefly after settling.
  const [motionTail, setMotionTail] = useState(false)
  useEffect(() => {
    if (!deferCompletedTurns) {
      setMotionTail(false)
      return
    }
    if (running) {
      setMotionTail(true)
      return
    }
    const timer = setTimeout(() => { setMotionTail(false) }, MOTION_TAIL_MS)
    return () => { clearTimeout(timer) }
  }, [running, deferCompletedTurns])
  const openState = useSession(s => s.openState)
  const openError = useSession(s => s.openError)
  const loadingOlder = useSession(s => s.loadingOlder)
  const historyLoadStatus = useSession(s => s.historyLoadStatus)
  const historyWasPartial = useSession(s => s.historyWasPartial)
  const [fileOpenError, setFileOpenError] = useState<{ path: string; message: string } | null>(null)
  const [fileOpenBusy, setFileOpenBusy] = useState(false)
  // Close/retry must ignore a settlement that started before the latest
  // gesture; otherwise a cancelled in-flight refusal reopens the dialog.
  const fileOpenRequest = useRef(0)

  const requestOpenFile = useCallback((path: string, options?: OpenFileOptions) => {
    const id = ++fileOpenRequest.current
    setFileOpenBusy(true)
    void (options === undefined ? openFile(path) : openFile(path, options)).then(
      () => {
        if (id !== fileOpenRequest.current) return
        setFileOpenError(null)
        setFileOpenBusy(false)
      },
      (error: unknown) => {
        if (id !== fileOpenRequest.current) return
        setFileOpenError({
          path,
          message: openFailureMessage(
            error,
            t('fileOpen.unknown'),
          ),
        })
        setFileOpenBusy(false)
      },
    )
  }, [openFile, t])

  const closeFileOpenError = useCallback(() => {
    fileOpenRequest.current += 1
    setFileOpenError(null)
    setFileOpenBusy(false)
  }, [])

  const retryFileOpen = useCallback(() => {
    if (fileOpenError !== null) requestOpenFile(fileOpenError.path)
  }, [fileOpenError, requestOpenFile])

  const inboxSteering = useMemo(
    () => inbox?.['next-step'].filter(message => message.source.kind === 'user') ?? [],
    [inbox],
  )
  const pendingSubmissions = useSession(s => s.pendingSubmissions)
  // Submission echoes still awaiting their durable counterpart. `order` is the
  // recompute trigger: durable user material always arrives as an append, and
  // every append replaces the order array.
  const [visibleSubmissions, lastInputTurn] = useMemo(() => {
    if (pendingSubmissions.length === 0) return [pendingSubmissions, undefined] as const
    const observed = observedInputs(order, nodeStore)
    return [pendingSubmissions.filter(submission => (
      submission.placement !== 'queued' && !observed.rpcIds.has(submission.requestId)
    )), observed.lastInputTurn] as const
  }, [pendingSubmissions, order, nodeStore])
  const pendingInputs = useMemo(() => {
    const local = new Map(visibleSubmissions.map(submission => [submission.requestId, submission]))
    // Admitted local identities outlive their bubbles until the Inbox claim watermark.
    const localIds = new Set(pendingSubmissions.filter(submission => submission.placement !== 'queued')
      .map(submission => submission.requestId))
    const pending = inboxSteering.flatMap<PendingInput>((item) => {
      const source = item.source
      if (source.kind !== 'user' || !('rpcId' in source)) return [item]
      const submission = local.get(source.rpcId)
      if (submission === undefined) return localIds.has(source.rpcId) ? [] : [item]
      local.delete(source.rpcId)
      return [submission]
    })
    return [...pending, ...local.values()]
  }, [inboxSteering, pendingSubmissions, visibleSubmissions])
  const deferCollapse = deferCompletedTurns
    && !pendingInputs.some(item => 'requestId' in item && item.placement === 'transcript')

  const firstKey = order[0]
  const firstSeq = firstKey === undefined ? null : nodeStore.get(firstKey)?.anchorSeq ?? null
  const lastKey = order.at(-1) ?? null
  const latestSteering = pendingInputs.findLast(item => 'source' in item)
  const steeringId = latestSteering?.source.kind === 'user' && 'rpcId' in latestSteering.source
    ? latestSteering.source.rpcId : latestSteering?.id ?? null
  const scroll = useChatScroll({
    isOpen: openState === 'open',
    order, firstSeq, lastKey, running, loadingOlder, historyLoadStatus, hasMore, chatScroll,
    loadOlder, consumeOlder, loadThrough, deferCompletedTurns,
    windowKey: chatWindow.windowKey,
    lastIsUser: lastKey !== null && nodeStore.get(lastKey)?.kind === 'user',
    steeringId,
    submissionId: visibleSubmissions.at(-1)?.requestId ?? null,
    submissionSteers: visibleSubmissions.at(-1)?.placement === 'steering',
    loadedTurns: scrollTurns,
    transcriptView,
  })
  const { listRef } = scroll
  const focusTranscript = useCallback(() => { listRef.current?.focus({ preventScroll: true }) }, [listRef])
  const [pendingNavigation, setPendingNavigation] = useState<TurnRailItem | null>(null)
  const isAnchorVisible = useCallback((anchorKey: string): boolean => (
    chatWindow.visibleEntries.some(entry => chatEntryIdentity(entry) === anchorKey
      || (entry.kind === 'node' && entry.key === anchorKey))
  ), [chatWindow.visibleEntries])
  const showEarlierLoaded = useCallback((): void => {
    scroll.shiftWindow()
    chatWindow.showEarlier()
  }, [chatWindow, scroll])
  const showLaterLoaded = useCallback((): void => {
    scroll.shiftWindow()
    chatWindow.showLater()
  }, [chatWindow, scroll])
  const navigateToTurn = useCallback((item: TurnRailItem): void => {
    if (item.anchor.kind === 'loaded') {
      if (isAnchorVisible(item.anchor.key)) {
        chatWindow.clearManualHistoryLoad()
        scroll.navigateToTurn(item)
        return
      }
      if (chatWindow.revealEntry(item.anchor.key)) {
        scroll.shiftWindow()
        setPendingNavigation(item)
        return
      }
      scroll.navigateToTurn(item)
      return
    }
    chatWindow.prepareRemoteJump()
    scroll.shiftWindow()
    scroll.navigateToTurn(item)
  }, [chatWindow, isAnchorVisible, scroll])
  useLayoutEffect(() => {
    if (pendingNavigation === null) return
    const anchor = pendingNavigation.anchor
    if (anchor.kind !== 'loaded' || !isAnchorVisible(anchor.key)) return
    setPendingNavigation(null)
    scroll.navigateToTurn(pendingNavigation)
  }, [isAnchorVisible, pendingNavigation, scroll])
  useLayoutEffect(() => {
    if (scroll.busyTurn === null) return
    const anchor = scrollTurns.find(item => item.turn === scroll.busyTurn)
    if (anchor !== undefined) chatWindow.revealEntry(anchor.anchorKey)
  }, [chatWindow, scroll.busyTurn, scrollTurns])
  useEffect(() => {
    if (scroll.followingTail && chatWindow.anchor.kind !== 'tail') chatWindow.resetTail()
  }, [chatWindow, scroll.followingTail])
  // A chat followed at its live tail for hours sheds old history instead of keeping every event: past the cap it
  // drops back to the last page, and scrolling up loads the rest again.
  useEffect(() => {
    if (scroll.followingTail && !loadingOlder && order.length > RELEASE_OLDER_AT_NODES) releaseOlder?.()
  }, [loadingOlder, order.length, releaseOlder, scroll.followingTail])
  useLayoutEffect(() => {
    const pending = chatWindow.pendingScroll.current
    if (pending === null) return
    const list = scroll.listRef.current
    if (pending.kind === 'top') {
      if (chatWindow.range.start !== pending.start || list === null) return
      chatScroller(list).scrollTop = 0
      chatWindow.pendingScroll.current = null
      return
    }
    if (pending.kind === 'tail') {
      if (chatWindow.range.end !== pending.end) return
      chatWindow.pendingScroll.current = null
      scroll.returnToBottom()
      return
    }
    if (chatWindow.range.start !== pending.start || list === null) return
    if (alignChatRow(list, pending.key)) chatWindow.pendingScroll.current = null
  }, [chatWindow, scroll])
  const interactionSurfaceRef = useRef<HTMLDivElement>(null)
  const interactionIds = useInteractionIds(ids => ids)
  const textInteraction = useTextInteraction(scroll.columnRef, interactionSurfaceRef, dispatchInteraction, interactionIds)
  const flowContext = useMemo<ChatFlowHookContext>(() => ({ motion: scroll.motion }), [scroll.motion])

  return (
    <div className={css.frame}>
      {scroll.initialized && (
        <ChatTurnRail
          useChat={useChat}
          useProjection={useProjection}
          activeTurn={scroll.activeTurn}
          busyTurn={scroll.busyTurn}
          onNavigate={navigateToTurn}
          onHiddenBlur={focusTranscript}
          inheritedFolded={inheritedFolded}
          t={t}
        />
      )}
      <ChatAside renderSlot={renderSlot} />
      <div className={css.root} data-chat-following-tail={scroll.followingTail ? '' : undefined}
        data-conversation-overscroll="none" data-conversation-scroll-anchor={scroll.followingTail ? 'none' : undefined}>
        <div ref={listRef} className={css.scroll} tabIndex={-1}>
          <div ref={scroll.columnRef} className={css.column} data-chat-flow=""
            data-chat-loaded-turns={String(loadedTurns)}
            data-chat-window-start={String(chatWindow.range.start)}
            data-chat-window-end={String(chatWindow.range.end)}
            data-chat-window-total={String(chatWindow.range.total)}
            data-chat-window-hidden-earlier={chatWindow.range.hiddenEarlier > 0 ? '' : undefined}
            data-chat-window-hidden-later={chatWindow.range.hiddenLater > 0 ? '' : undefined}
            data-chat-motion={deferCompletedTurns && scroll.initialized
              && (running || motionTail || pendingInputs.length > 0) ? '' : undefined}>
            {openState === 'loading' && <div className={css.hint}>{t('chat.loadingHistory')}</div>}
            {openState === 'error' && openError !== null && (
              <div className={css.openError}>
                {t('chat.loadError', { message: openError.message, code: openError.code })}
              </div>
            )}
            {chatWindow.range.total > CHAT_WINDOW_LIMIT && (
              <div className={css.windowNav} data-chat-window-earlier="">
                <Button variant="ghost" size="sm" disabled={chatWindow.range.hiddenEarlier === 0}
                  onClick={showEarlierLoaded}>
                  {t('chat.showEarlierLoaded')}
                </Button>
              </div>
            )}
            {!inheritedFolded && (hasMore || (historyWasPartial && chatWindow.range.hiddenEarlier === 0)) && (
              <div className={css.older} ref={scroll.historyEdgeRef} data-chat-history={historyLoadStatus}>
                <button type="button" disabled={!hasMore}
                  onClick={() => {
                    if (chatWindow.range.hiddenEarlier > 0) chatWindow.noteManualHistoryLoad()
                    scroll.loadEarlier()
                  }}>
                  {([
                    ['more', t('chat.loadOlder')],
                    ['loading', t('chat.loadingOlder')],
                    ['processing', t('chat.processingOlder')],
                    ['error', t('chat.retryOlder')],
                    ['start', t('chat.historyStart')],
                  ] as const).map(([state, label]) => {
                    const current = !hasMore ? 'start' : loadingOlder ? 'loading'
                      : historyLoadStatus === 'error' ? 'error'
                        : scroll.historyInputHeld ? 'more'
                          : scroll.historyProcessing ? 'processing' : 'more'
                    return <span key={state} aria-hidden={state !== current}
                      className={state === current ? undefined : css.historyHidden}>{label}</span>
                  })}
                </button>
              </div>
            )}
            <MarkdownDelegateProvider
              getTriggerProps={getMarkdownTriggerProps}
              openFile={requestOpenFile}
              openExternalLink={openExternalLink}
              fileImages={fileImages}
              renderCode={renderCode}
            >
              {renderSlot('conversation.chat.flow', {
                entries: chatWindow.visibleEntries, pendingInputs, lastInputTurn, deferCollapse,
                cwd, openFile: requestOpenFile, inspectCall, inspectRequest, forkAt, continueTask, undoLastPrompt, loadImage,
              }, { hookContext: flowContext })}
            </MarkdownDelegateProvider>
            {chatWindow.range.total > CHAT_WINDOW_LIMIT && (
              <div className={css.windowNav} data-chat-window-later="">
                <Button variant="ghost" size="sm" disabled={chatWindow.range.hiddenLater === 0}
                  onClick={showLaterLoaded}>
                  {t('chat.showLaterLoaded')}
                </Button>
              </div>
            )}
            <div ref={interactionSurfaceRef} className={css.textInteraction} data-text-interaction-surface=""
              aria-hidden={textInteraction.active === null}>
              {textInteraction.active !== null && renderSlot('conversation.chat.text-interaction', {
                trigger: textInteraction.active.trigger, readText: textInteraction.readText,
                dismiss: textInteraction.dismiss, clearSelection: textInteraction.clearSelection,
              }, { entryKey: textInteraction.active.id })}
            </div>
            {/* No pending placeholders: questions (ui-user-questions) and approvals
                (ApprovalPanel) both take over the composer, so a flow card would
                double-render the same wait. */}
          </div>
          {/* Fold room is reclaimed by viewport scroll, content-growth, and display-mode policies. */}
          <div className={css.turnSpacer} data-chat-turn-spacer aria-hidden="true" />
        </div>
      </div>
      {!scroll.followingTail && (
        <div className={css.toBottomSlot}>
          <button
            type="button"
            className={css.toBottom}
            aria-label={t('chat.toBottom')}
            onClick={scroll.returnToBottom}
          >
            <IconChevronDownOutlineRegular size={16} />
          </button>
        </div>
      )}
      {fileOpenError !== null && (
        <FileOpenErrorDialog
          message={fileOpenError.message}
          busy={fileOpenBusy}
          onClose={closeFileOpenError}
          onRetry={retryFileOpen}
          t={t}
        />
      )}
    </div>
  )
}

/** In-page Host open-path refusal: the wire reason plus a retry of the same path. */
function FileOpenErrorDialog({
  message, busy, onClose, onRetry, t,
}: {
  message: string
  busy: boolean
  onClose: () => void
  onRetry: () => void
  t: ChatViewSlotProps['t']
}) {
  return (
    <Modal
      open
      onClose={onClose}
      closeLabel={t('close')}
      title={t('fileOpen.title')}
      description={message}
      footer={(
        <>
          <Button variant="outline" className={css.modalAction} onClick={onClose}>{t('cancel')}</Button>
          <Button variant="primary" className={css.modalAction} disabled={busy} onClick={onRetry}>{t('retry')}</Button>
        </>
      )}
    />
  )
}
