// @vitest-environment jsdom
/** The token-usage block as the Models page renders it in its footer. */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LlmUsageCounts, LlmUsageSummary } from '@hackdevcode/dsh-llm-usage-ledger/types'
import { compactTokens, TokenUsageRow, type TokenUsageRowProps } from '../src/client/TokenUsageRow.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

const t = (key: keyof typeof en, params: Record<string, string> = {}) =>
  en[key].replace(/\{(\w+)\}/gu, (_match, name: string) => params[name] ?? '')

const counts = (totalTokens: number, requests = 1, costUsd?: number, unpricedRequests?: number): LlmUsageCounts => ({
  requests,
  inputTokens: totalTokens,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  reasoningTokens: 0,
  totalTokens,
  ...costUsd === undefined ? {} : { costUsd },
  ...unpricedRequests === undefined ? {} : { unpricedRequests },
})

const summary: LlmUsageSummary = {
  since: '2026-11-02',
  today: counts(1_234, 3, 0.042),
  last7Days: counts(45_600, 20, 0.5),
  last30Days: counts(2_500_000, 90, 4.25),
  allTime: counts(3_100_000_000, 1_200, 12.34, 200),
  models: [
    { provider: 'deepseek-official', model: 'deepseek-flash', ...counts(3_000_000_000, 1_000, 12.34) },
    { provider: 'ollama', model: 'qwen3', ...counts(100_000_000, 200, undefined, 200) },
  ],
  days: [],
}

function renderRow(loadUsage: () => Promise<LlmUsageSummary>) {
  const props = { t, loadUsage } as unknown as TokenUsageRowProps
  return render(<TokenUsageRow {...props} />)
}

describe('TokenUsageRow', () => {
  it('writes counts compactly', () => {
    expect([950, 12_400, 3_100_000, 2_050_000_000, 123_456].map(compactTokens)).toEqual(['950', '12.4K', '3.10M', '2.05B', '123K'])
  })

  it('shows the four totals and the busiest models, and refreshes on request', async () => {
    const loadUsage = vi.fn(() => Promise.resolve(summary))
    renderRow(loadUsage)
    expect(await screen.findByText('3.10B')).toBeTruthy()
    expect(screen.getByText(en.usageToday)).toBeTruthy()
    expect(screen.getByText('1.23K')).toBeTruthy()
    expect(screen.getByText('45.6K')).toBeTruthy()
    expect(screen.getByText('2.50M')).toBeTruthy()
    expect(screen.getByText(t('usageSince', { date: '2026-11-02' }))).toBeTruthy()
    expect(screen.getByRole('rowheader', { name: 'deepseek-official / deepseek-flash' })).toBeTruthy()
    expect(screen.getByRole('rowheader', { name: 'ollama / qwen3' })).toBeTruthy()
    expect(screen.getByText('$12.34')).toBeTruthy()
    expect(screen.getByText(en.usageUnpriced)).toBeTruthy()
    const ollamaRow = screen.getByRole('rowheader', { name: 'ollama / qwen3' }).closest('tr')
    expect(ollamaRow?.textContent).toContain('unpriced')
    expect(ollamaRow?.textContent).not.toContain('$0')
    fireEvent.click(screen.getByRole('button', { name: en.usageRefresh }))
    await waitFor(() => { expect(loadUsage).toHaveBeenCalledTimes(2) })
  })

  it('says when nothing was counted yet, and when the Host could not answer', async () => {
    renderRow(() => Promise.resolve({ ...summary, since: null, allTime: counts(0, 0), models: [] }))
    expect(await screen.findByText(en.usageNone)).toBeTruthy()
    cleanup()
    renderRow(() => Promise.reject(new Error('offline')))
    expect(await screen.findByText(en.usageError)).toBeTruthy()
  })
})
