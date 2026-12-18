/** Composer activity and usage read independent whole-Session projections. */

import { Fragment, memo, useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { IconDatabaseOutlineRegular, IconGaugeOutlineRegular, Tooltip } from '@hackdevcode/dsh-client-ui-primitives/client'
import type { UseProjection } from '@hackdevcode/dsh-api-session-controller/client'
import type { InjectFace, SnapshotSelectorHook } from '@hackdevcode/dsh-client-ui-slots/client'
import type { LlmSessionUsage } from '@hackdevcode/dsh-llm-usage-ledger/types'
import type { SessionStatsProjection } from '@hackdevcode/dsh-session-stats/client'
import type { TokenUsageProjection } from '@hackdevcode/dsh-token-meter/client'
import type { ChatViewSlotProps, PerformanceUsageInjected } from '../contract/slots.ts'
import { formatTokensPerSecond } from './message-chrome.ts'
import { formatCacheHitPercent, formatExactTokens, formatTokens, formatUsageCost } from './token-format.ts'
import { useStatDialog } from './stat-dialog.ts'
import css from './StatsPills.module.css'
import dialogCss from './stat-dialog.module.css'

/**
 * Compact duration: 45.2s under a minute, 2m42s from there on.
 * @param ms - duration in milliseconds.
 * @param t - Composer translations for the active locale.
 * @returns display string.
 */
export function formatDuration(ms: number, t: ChatViewSlotProps['t']): string {
  const s = ms / 1_000
  if (s < 60) return t('duration.compactSeconds', { seconds: Math.round(s * 10) / 10 })
  const whole = Math.round(s)
  return t('duration.compactMinutes', {
    minutes: Math.floor(whole / 60),
    seconds: whole % 60,
  })
}

/**
 * Display-ready cache-hit share of prompt-side input over the whole durable log.
 * @param usage - the session's token-usage projection value.
 * @returns integer text when integer rounding stays below 100, otherwise the
 * minimum decimal precision that still rounds below 100; a full hit returns
 * 100, and no billed input returns null.
 */
export function cacheHitPercent(usage: TokenUsageProjection): string | null {
  const denominator = billedInputTokens(usage)
  return formatCacheHitPercent(usage.cacheReadTokens, denominator)
}

/**
 * Sum the three disjoint prompt-side billing buckets.
 * @param usage - the session's token-usage projection value.
 * @returns billed input tokens.
 */
export function billedInputTokens(usage: TokenUsageProjection): number {
  return usage.uncachedInputTokens + usage.cacheReadTokens + usage.cacheWriteTokens
}

type Translate = ChatViewSlotProps['t']

/** Hooks and locale shared by composer statistics. */
export interface StatPillProps extends InjectFace<PerformanceUsageInjected> {
  useProjection: UseProjection
  /** Optional reactive revision bumped when `remote.llmUsage` mounts or unmounts. */
  useLlmUsageRevision?: SnapshotSelectorHook<number> | undefined
  /** Optional Host ledger lookup for the viewed Session's cost (including subagent roll-ups). */
  loadSessionUsage?: (() => Promise<LlmSessionUsage | undefined>) | undefined
  /** The owning dock's locale seat. */
  t: Translate
}

/** Dock entry id carried as `data-composer-stat` on each pill. */
type StatId = 'activity' | 'usage'

interface PillContent {
  stat: StatId
  icon: ReactNode
  label: ReactNode
  /** The full reading as plain text: the accessible name and the tooltip shown while the label is cut off. */
  text: string
}

function exactCount(value: number, t: Translate): string {
  return t('message.turnUsage.count', { count: formatExactTokens(value, t) })
}

/** One or more reading segments, visually joined by a separator glyph. */
function reading(...segments: (string | null)[]): Pick<PillContent, 'label' | 'text'> {
  const parts = segments.filter((part): part is string => part !== null)
  const first = parts[0] ?? ''
  if (parts.length <= 1) return { label: first, text: first }
  return {
    label: (
      <>
        {parts.map((part, index) => (
          <Fragment key={index}>
            {index > 0 && <span className={css.sep} aria-hidden>·</span>}
            {part}
          </Fragment>
        ))}
      </>
    ),
    text: parts.join(' · '),
  }
}

function decodeSpeed(stats: SessionStatsProjection, t: Translate): string {
  return t('message.tokensPerSecond', {
    tps: formatTokensPerSecond(stats.decodeTokens / (stats.decodeMs / 1_000)),
  })
}

/** The full reading above a pill, only while an ellipsis cuts its label; the delay matches the dock's context meter. */
const FULL_READING_TOOLTIP = { side: 'top', portal: true, delayMs: 200, onlyWhenClipped: true } as const

/** A static reading: used when the pill has no dialog rows or the mode is Compact. */
function PlainPill({ stat, icon, label, text }: PillContent) {
  return (
    <span className={css.anchor} data-composer-stat={stat}>
      {/* No dialog carries a static reading, so a tap also pins the full text. */}
      <Tooltip label={text} {...FULL_READING_TOOLTIP} openOnClick>
        <span className={css.pill}>
          {icon}
          <span className={css.label}>{label}</span>
        </span>
      </Tooltip>
    </span>
  )
}

/**
 * A pill button opening its own portaled dialog. Each pill owns its open
 * state; useStatDialog closes it on Escape or an outside pointerdown or click,
 * so at most one dialog is open across the dock.
 */
function DialogPill({ stat, icon, label, text, title, titleValue, children }: PillContent & {
  title: string
  titleValue?: string
  children: ReactNode
}) {
  const { open, setOpen, rootRef, panelRef, anchorName } = useStatDialog()
  return (
    <span ref={rootRef} style={{ anchorName }} className={css.anchor} data-composer-stat={stat}>
      {/* The open dialog already shows every figure; a tooltip would cover it. */}
      <Tooltip label={text} {...FULL_READING_TOOLTIP} disabled={open}>
        <button
          type="button"
          className={css.pill}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={text}
          onClick={() => { setOpen(!open) }}
        >
          {icon}
          <span className={css.label}>{label}</span>
        </button>
      </Tooltip>
      {open && createPortal(
        <div
          ref={panelRef}
          className={dialogCss.panel}
          role="dialog"
          aria-label={title}
          style={{ positionAnchor: anchorName }}
        >
          <div className={dialogCss.title}>
            <span className={dialogCss.titleLabel}>
              {icon}
              {title}
            </span>
            {titleValue !== undefined && <span className={dialogCss.titleValue}>{titleValue}</span>}
          </div>
          <div className={dialogCss.titleRule} aria-hidden />
          {children}
        </div>,
        document.body,
      )}
    </span>
  )
}

/**
 * Turn and step counts with whole-session speed, opening the time and speed
 * dialog; Compact keeps only the speed reading.
 */
export const ActivityPill = memo(function ActivityPill({ useProjection, usePerformanceUsage, t }: StatPillProps) {
  const mode = usePerformanceUsage(value => value)
  const stats = useProjection('sessionStats')
  if (stats === undefined || stats.steps === 0) return null
  const speed = stats.decodeMs > 0 ? decodeSpeed(stats, t) : null
  const icon = <IconGaugeOutlineRegular />
  if (mode === 'compact') {
    if (speed === null) return null
    return <PlainPill stat="activity" icon={icon} {...reading(speed, null)} />
  }
  const counts = t('stats.counts', { turns: stats.turns, steps: stats.steps })
  const content: PillContent = { stat: 'activity', icon, ...reading(counts, speed) }
  if (stats.llmMs <= 0 && stats.toolMs <= 0 && stats.ttftSteps <= 0 && speed === null) return <PlainPill {...content} />
  return (
    // The counts head the dialog, so a cut-off reading stays complete once the dialog opens.
    <DialogPill {...content} title={t('stats.dialog.title')} titleValue={counts}>
      <dl className={dialogCss.details} data-session-stats-details>
        {stats.llmMs > 0 && (
          <>
            <dt>{t('stats.dialog.llmTime')}</dt>
            <dd>{formatDuration(stats.llmMs, t)}</dd>
          </>
        )}
        {stats.toolMs > 0 && (
          <>
            <dt>{t('stats.dialog.toolTime')}</dt>
            <dd>{formatDuration(stats.toolMs, t)}</dd>
          </>
        )}
        {stats.ttftSteps > 0 && (
          <>
            <dt>{t('stats.dialog.ttft')}</dt>
            <dd>{formatDuration(stats.ttftMs / stats.ttftSteps, t)}</dd>
          </>
        )}
        {speed !== null && (
          <>
            <dt>{t('stats.dialog.speed')}</dt>
            <dd>{speed}</dd>
          </>
        )}
      </dl>
    </DialogPill>
  )
})

const STATIC_REVISION: SnapshotSelectorHook<number> = select => select(0)

/** Whole-log token total, cache hit, and optional ledger USD cost; Compact keeps only the cache hit. */
export const UsagePill = memo(function UsagePill({
  useProjection, usePerformanceUsage, useLlmUsageRevision = STATIC_REVISION, loadSessionUsage, t,
}: StatPillProps) {
  const mode = usePerformanceUsage(value => value)
  const llmUsageRevision = useLlmUsageRevision(value => value)
  const usage = useProjection('tokenUsage')
  const total = usage === undefined ? 0 : billedInputTokens(usage) + usage.outputTokens
  const [sessionUsage, setSessionUsage] = useState<LlmSessionUsage | undefined>(undefined)

  useEffect(() => {
    if (loadSessionUsage === undefined || total === 0 || mode === 'compact') {
      setSessionUsage(undefined)
      return
    }
    let cancelled = false
    void loadSessionUsage().then(
      (result) => { if (!cancelled) setSessionUsage(result) },
      (_loadError: unknown) => {
        // Ledger cost lookup is best-effort; token counts remain visible when the ledger is offline.
        if (!cancelled) setSessionUsage(undefined)
      },
    )
    return () => { cancelled = true }
  }, [loadSessionUsage, mode, total, llmUsageRevision])

  // Gated on actual token activity: a session whose steps all settled without
  // billing (e.g. every request failed) shows no usage pill.
  if (usage === undefined || (billedInputTokens(usage) === 0 && usage.outputTokens === 0)) return null
  const cacheHit = cacheHitPercent(usage)
  const cacheHitText = cacheHit !== null ? t('stats.cacheHit', { percent: cacheHit }) : null
  const icon = <IconDatabaseOutlineRegular />
  if (mode === 'compact') {
    return cacheHitText === null ? null : <PlainPill stat="usage" icon={icon} {...reading(cacheHitText, null)} />
  }
  // Same aggregate as the Turn pill's totalTokens: every prompt-side billing bucket plus output.
  const totalText = t('message.turnUsage.count', { count: formatTokens(total, t) })
  const costText = sessionUsage !== undefined && sessionUsage.total.requests > 0
    ? formatUsageCost(sessionUsage.total, t)
    : null
  return (
    <DialogPill
      stat="usage"
      icon={icon}
      {...reading(totalText, cacheHitText, costText)}
      title={t('stats.dialog.usageTitle')}
      titleValue={exactCount(total, t)}
    >
      {/* jscpd:ignore-start -- the session-total bucket rows deliberately mirror
          TurnUsagePanel's per-turn dl: same skin, different data contract (the
          buckets are always present here; per-turn fields are optional). A
          session that never wrote cache drops the row, as the per-turn panel
          drops its absent fields. */}
      <dl className={dialogCss.details} data-session-stats-usage>
        {costText !== null && (
          <>
            <dt>{t('stats.dialog.cost')}</dt>
            <dd>{costText}</dd>
          </>
        )}
        {cacheHit !== null && (
          <>
            <dt>{t('message.turnUsage.cacheHit')}</dt>
            <dd>{`${cacheHit}%`}</dd>
          </>
        )}
        <dt>{t('message.turnUsage.input')}</dt>
        <dd>{exactCount(usage.uncachedInputTokens, t)}</dd>
        <dt>{t('message.turnUsage.cacheRead')}</dt>
        <dd>{exactCount(usage.cacheReadTokens, t)}</dd>
        {usage.cacheWriteTokens !== 0 && (
          <>
            <dt>{t('message.turnUsage.cacheWrite')}</dt>
            <dd>{exactCount(usage.cacheWriteTokens, t)}</dd>
          </>
        )}
        <dt>{t('message.turnUsage.output')}</dt>
        <dd>{exactCount(usage.outputTokens, t)}</dd>
      </dl>
      {/* jscpd:ignore-end */}
    </DialogPill>
  )
})
