/** Japanese package resources reach the real plugin manager through Host metadata and Client locale resolution. */
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser } from 'playwright'
import { expect, it, onTestFailed, onTestFinished } from 'vitest'
import { captureStableAria, compareOrRefreshGolden, launchWebScaffold, watchConsole, webSnapshotMode, type WebScaffold } from './scaffold.ts'
import { experimentalBundleDescription, openSettings, saveFailureShot } from './support.ts'

const { version: autoReviewVersion } = JSON.parse(await readFile(
  new URL('../../../packages/experimental/auto-review/package.json', import.meta.url), 'utf8',
)) as { version: string }

it('displays Japanese plugin titles and descriptions from package metadata', async () => {
  const resources: { scaffold?: WebScaffold; browser?: Browser } = {}
  onTestFinished(async () => {
    try { await resources.browser?.close() } finally { await resources.scaffold?.close() }
  })
  const scaffold = await launchWebScaffold()
  resources.scaffold = scaffold
  const browser = await chromium.launch()
  resources.browser = browser
  const page = await browser.newPage({ locale: 'ja-JP', viewport: { width: 1440, height: 960 } })
  const tripwire = watchConsole(page)
  onTestFailed(() => saveFailureShot(page, 'japanese-plugin-metadata'))
  await page.goto(scaffold.authenticatedUrl)
  await openSettings(page, 'en')
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
  await settings.getByRole('button', { name: 'Tools', exact: true }).click()
  await settings.getByRole('button', { name: 'Plugins Open', exact: true }).click()
  await settings.waitFor({ state: 'hidden' })
  const panel = page.locator('[data-plugin-panel]')
  const title = panel.getByRole('button', { name: '\u81ea\u52d5\u8a8d\u53ef\u30ec\u30d3\u30e5\u30fc', exact: true })
  await title.click()
  const detail = panel.locator('[data-plugin-detail="@hackdevcode/dsh-experimental-auto-review"]')
  await detail.getByText(experimentalBundleDescription('auto-review', 'ja'), { exact: true }).first().waitFor()
  const expected = fileURLToPath(new URL('./expected/japanese-plugin-metadata/card.expected.md', import.meta.url))
  await compareOrRefreshGolden(expected,
    await captureStableAria(
      page,
      '[data-plugin-detail="@hackdevcode/dsh-experimental-auto-review"]',
      scaffold.workspaceCwd,
      { replacements: [[autoReviewVersion, '{{version}}']] },
    ),
    webSnapshotMode())
  expect(tripwire.warnings).toEqual([])
  expect(tripwire.pageErrors).toEqual([])
})
