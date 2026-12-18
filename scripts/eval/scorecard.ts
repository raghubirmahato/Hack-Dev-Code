/** Summarize eval results per mode and render them as a short text table. */

import type { EvalMode, EvalModeSummary, EvalResult } from './types.ts'

/**
 * Totals per mode, in the order the modes first appear in `results`.
 * @param results - every judged result of a run.
 * @returns one summary per mode.
 */
export function summarize(results: readonly EvalResult[]): EvalModeSummary[] {
  const modes: EvalMode[] = []
  for (const result of results) if (!modes.includes(result.mode)) modes.push(result.mode)
  return modes.map((mode) => {
    const rows = results.filter(result => result.mode === mode)
    const passed = rows.filter(result => result.passed).length
    const priced = rows.filter((row): row is EvalResult & { costUsd: number } => typeof row.costUsd === 'number' && Number.isFinite(row.costUsd))
    const costUsd = priced.length === 0
      ? undefined
      : Math.round(priced.reduce((sum, row) => sum + Math.round(row.costUsd * 1_000_000), 0)) / 1_000_000
    const withMembers = rows.filter((row): row is EvalResult & { memberUsage: NonNullable<EvalResult['memberUsage']> } =>
      row.memberUsage !== undefined)
    const memberInputTokens = withMembers.length === 0
      ? undefined
      : withMembers.reduce((sum, row) => sum + row.memberUsage.inputTokens, 0)
    const memberOutputTokens = withMembers.length === 0
      ? undefined
      : withMembers.reduce((sum, row) => sum + row.memberUsage.outputTokens, 0)
    const normalizedCost = costUsd === 0 ? 0 : costUsd
    return {
      mode,
      passed,
      total: rows.length,
      passRate: rows.length === 0 ? 0 : Math.round(passed / rows.length * 1000) / 1000,
      durationMs: rows.reduce((sum, row) => sum + row.durationMs, 0),
      inputTokens: rows.reduce((sum, row) => sum + row.usage.inputTokens, 0),
      outputTokens: rows.reduce((sum, row) => sum + row.usage.outputTokens, 0),
      ...memberInputTokens === undefined ? {} : { memberInputTokens },
      ...memberOutputTokens === undefined ? {} : { memberOutputTokens },
      ...normalizedCost === undefined ? {} : { costUsd: normalizedCost },
    }
  })
}

/**
 * A plain-text table of the summaries, for the console.
 * @param summary - per-mode totals.
 * @returns the table, one line per mode.
 */
export function renderSummary(summary: readonly EvalModeSummary[]): string {
  const showMembers = summary.some(row => row.memberInputTokens !== undefined || row.memberOutputTokens !== undefined)
  const header = showMembers
    ? 'mode      passed  rate    time     input tokens  output tokens  member in/out   cost'
    : 'mode      passed  rate    time     input tokens  output tokens  cost'
  const lines = [header]
  for (const row of summary) {
    let cost: string
    if (row.costUsd === undefined) {
      cost = 'unpriced'
    } else if (row.costUsd > 0 && row.costUsd < 0.0001) {
      cost = `$${row.costUsd.toFixed(6).replace(/0+$/u, '')}`
    } else {
      cost = `$${row.costUsd.toFixed(4)}`
    }
    const memberCol = `${row.memberInputTokens ?? 0}/${row.memberOutputTokens ?? 0}`.padEnd(15)
    lines.push([
      row.mode.padEnd(9),
      `${row.passed}/${row.total}`.padEnd(7),
      `${(row.passRate * 100).toFixed(1)}%`.padEnd(7),
      `${Math.round(row.durationMs / 1000)}s`.padEnd(8),
      String(row.inputTokens).padEnd(13),
      String(row.outputTokens).padEnd(14),
      ...showMembers ? [memberCol] : [],
      cost,
    ].join(' '))
  }
  return lines.join('\n')
}
