/** The Models page block that shows how many tokens the model replies used, over time and by model. */

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import type { InjectFace, PropsLocale } from '@hackdevcode/dsh-client-ui-slots/client'
import type { LlmUsageCounts, LlmUsageSummary } from '@hackdevcode/dsh-llm-usage-ledger/types'
import styles from './ModelsSection.module.css'

/** What the row is given: a loader for the Host's usage summary. */
export interface TokenUsageFace {
  /** Read the current summary from the Host. */
  loadUsage: () => Promise<LlmUsageSummary>
}

/** Props the renderer binds for the row. */
export type TokenUsageRowProps = PropsLocale<'settings.models'> & InjectFace<TokenUsageFace>

/** Most model rows the block lists. */
const SHOWN_MODELS = 8

/**
 * Write a token count compactly: 950, 12.4K, 3.1M, 2.05B.
 * @param value - the count.
 * @returns the short form.
 */
export function compactTokens(value: number): string {
  const units: readonly [number, string][] = [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']]
  for (const [size, unit] of units) {
    if (value >= size) {
      const scaled = value / size
      let formatted: string
      if (scaled >= 100) formatted = scaled.toFixed(0)
      else if (scaled >= 10) formatted = scaled.toFixed(1)
      else formatted = scaled.toFixed(2)
      return `${formatted}${unit}`
    }
  }
  return String(value)
}

/** Full number with digit grouping, for the tooltip. */
const exact = (value: number): string => value.toLocaleString('en-US')

/** Format a priced USD amount without scientific notation or misleading rounding to `$0`. */
function formatUsd(costUsd: number): string {
  if (costUsd === 0) return '$0.00'
  if (costUsd < 0.0001) return `$${costUsd.toFixed(6).replace(/0+$/u, '')}`
  if (costUsd < 1) return `$${costUsd.toFixed(4).replace(/(\.\d\d)0+$/u, '$1').replace(/(\.\d\d[1-9])0$/u, '$1')}`
  return `$${costUsd.toFixed(2)}`
}

/**
 * Format ledger cost counts for the Models page, showing `"unpriced"` (never `$0`) when unconfigured.
 * @param counts - usage counts carrying optional `costUsd` and `unpricedRequests`.
 * @param t - locale translator.
 * @returns formatted USD string or unpriced label.
 */
export function formatUsageCost(counts: LlmUsageCounts, t: TokenUsageRowProps['t']): string {
  if (counts.costUsd === undefined) return t('usageUnpriced')
  const cost = formatUsd(counts.costUsd)
  return (counts.unpricedRequests ?? 0) > 0 ? t('usagePartialCost', { cost }) : cost
}

/**
 * Render the totals, the busiest models and a refresh control.
 * @param props - locale copy and the summary loader.
 * @returns the block.
 */
export function TokenUsageRow(props: TokenUsageRowProps) {
  const { t, loadUsage } = props
  const [summary, setSummary] = useState<LlmUsageSummary | undefined>(undefined)
  const [failed, setFailed] = useState(false)
  const [loading, setLoading] = useState(false)
  const load = useCallback(() => {
    setLoading(true)
    loadUsage().then((next) => {
      setSummary(next)
      setFailed(false)
    }, () => { setFailed(true) }).finally(() => { setLoading(false) })
  }, [loadUsage])
  useEffect(() => { load() }, [load])

  const window = (label: string, counts: LlmUsageCounts) => (
    <div className={styles['usageStat']}>
      <span className={styles['fieldLabel']}>{label}</span>
      <strong className={styles['usageValue']} title={exact(counts.totalTokens)}>{compactTokens(counts.totalTokens)}</strong>
      <span className={styles['intro']}>
        {t('usageReplies', { count: exact(counts.requests) })}
        {counts.requests > 0 ? ` · ${formatUsageCost(counts, t)}` : null}
      </span>
    </div>
  )

  let summaryContent: ReactNode = null
  if (summary !== undefined) {
    if (summary.allTime.requests === 0) {
      summaryContent = <p className={styles['intro']}>{t('usageNone')}</p>
    } else {
      summaryContent = (
        <>
          <div className={styles['usageStats']}>
            {window(t('usageToday'), summary.today)}
            {window(t('usageWeek'), summary.last7Days)}
            {window(t('usageMonth'), summary.last30Days)}
            {window(t('usageAllTime'), summary.allTime)}
          </div>
          {summary.since !== null && <p className={styles['intro']}>{t('usageSince', { date: summary.since })}</p>}
          <table className={styles['usageTable']} aria-label={t('usageModels')}>
            <thead>
              <tr>
                <th scope="col">{t('usageModelColumn')}</th>
                <th scope="col">{t('usageTotalColumn')}</th>
                <th scope="col">{t('usageInputColumn')}</th>
                <th scope="col">{t('usageCachedColumn')}</th>
                <th scope="col">{t('usageOutputColumn')}</th>
                <th scope="col">{t('usageCostColumn')}</th>
              </tr>
            </thead>
            <tbody>
              {summary.models.slice(0, SHOWN_MODELS).map(row => (
                <tr key={`${row.provider}/${row.model}`}>
                  <th scope="row">{`${row.provider} / ${row.model}`}</th>
                  <td title={exact(row.totalTokens)}>{compactTokens(row.totalTokens)}</td>
                  <td title={exact(row.inputTokens)}>{compactTokens(row.inputTokens)}</td>
                  <td title={exact(row.cacheReadTokens)}>{compactTokens(row.cacheReadTokens)}</td>
                  <td title={exact(row.outputTokens)}>{compactTokens(row.outputTokens)}</td>
                  <td>{formatUsageCost(row, t)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )
    }
  }

  return (
    <div className={styles['addBlock']} role="group" aria-label={t('usageTitle')}>
      <h3 className={styles['title']}>{t('usageTitle')}</h3>
      <p className={styles['intro']}>{t('usageHint')}</p>
      {failed ? <p className={styles['error']}>{t('usageError')}</p> : null}
      {summaryContent}
      <button type="button" className={styles['linkButton']} onClick={load} disabled={loading}>{t('usageRefresh')}</button>
    </div>
  )
}
