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
    return {
      mode,
      passed,
      total: rows.length,
      passRate: rows.length === 0 ? 0 : Math.round(passed / rows.length * 1000) / 1000,
      durationMs: rows.reduce((sum, row) => sum + row.durationMs, 0),
      inputTokens: rows.reduce((sum, row) => sum + row.usage.inputTokens, 0),
      outputTokens: rows.reduce((sum, row) => sum + row.usage.outputTokens, 0),
    }
  })
}

/**
 * A plain-text table of the summaries, for the console.
 * @param summary - per-mode totals.
 * @returns the table, one line per mode.
 */
export function renderSummary(summary: readonly EvalModeSummary[]): string {
  const lines = ['mode      passed  rate    time     input tokens  output tokens']
  for (const row of summary) {
    lines.push([
      row.mode.padEnd(9),
      `${row.passed}/${row.total}`.padEnd(7),
      `${(row.passRate * 100).toFixed(1)}%`.padEnd(7),
      `${Math.round(row.durationMs / 1000)}s`.padEnd(8),
      String(row.inputTokens).padEnd(13),
      String(row.outputTokens),
    ].join(' '))
  }
  return lines.join('\n')
}
