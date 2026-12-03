// Web e2e scenario: connecting the Tencent Docs plugin from its page on the Plugins
// page. The section reads the MCP manager's real entry, the browser opens the
// loopback authorization server's page with the `docs:*` scopes and the
// endpoint's own query, the Host callback answers with its
// completion page, the connection reaches the manager, and sign-out returns the
// section to disconnected. Zero model calls.
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Browser, BrowserContext, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { startTencentDocsOAuthFixture, type TencentDocsOAuthFixture } from './tencent-docs-oauth-fixture.ts'
import { launchWebScaffold, watchConsole, type WebScaffold } from './scaffold.ts'
import { ZH_BROWSER_LOCALE, saveFailureShot } from './support.ts'

const TENCENT_DOCS_DIR = fileURLToPath(new URL('../../../packages/connector/tencent-docs', import.meta.url))

describe('web e2e: Tencent Docs plugin connection', () => {
  let fixture: TencentDocsOAuthFixture
  let overlayDir: string
  let scaffold: WebScaffold
  let browser: Browser
  let context: BrowserContext
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>

  beforeAll(async () => {
    fixture = await startTencentDocsOAuthFixture()
    overlayDir = await mkdtemp(join(tmpdir(), 'dsh-tencent-docs-e2e-'))
    const overlay = join(overlayDir, 'tencent-docs.overlay.yml')
    await writeFile(overlay, `- id: tencent-docs\n  config:\n    url: ${fixture.origin}/mcp\n`)
    scaffold = await launchWebScaffold({
      extraOverlayPath: [fileURLToPath(new URL('./pin-browse-picker.overlay.yml', import.meta.url)), overlay],
      profile: { packages: [{ dir: TENCENT_DOCS_DIR, enabled: true }] },
    })
    browser = await chromium.launch()
    context = await browser.newContext({ viewport: { width: 1680, height: 1000 }, locale: ZH_BROWSER_LOCALE })
    page = await context.newPage()
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
    await fixture?.close()
    if (overlayDir !== undefined) await rm(overlayDir, { recursive: true, force: true })
  })

  it('connects the account from the plugin page and signs out after confirmation', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-tencent-docs-connection'))
    await page.getByRole('navigation', { name: 'Global panels' }).getByRole('button', { name: '\u63d2\u4ef6', exact: true }).click()
    const panel = page.locator('[data-plugin-panel]')
    await panel.getByRole('button', { name: '\u67e5\u770b Tencent Docs', exact: true }).click({ timeout: 20_000 })
    const section = panel.locator('[data-connector-account]')
    await expect.poll(() => section.getAttribute('data-connector-account'), { timeout: 20_000 }).toBe('disconnected')
    expect(await panel.locator('[data-plugin-detail]').getByText('Not connected', { exact: true }).count()).toBe(2)

    const opened = context.waitForEvent('page')
    await section.getByRole('button', { name: '\u8fde\u63a5Tencent Docs', exact: true }).click()
    const authorization = await opened
    await expect.poll(async () => await authorization.locator('body').textContent(), { timeout: 20_000 })
      .toContain('\u5df2\u6536\u5230\u6388\u6743\u3002\u53ef\u4ee5\u5173\u95ed\u6b64\u9875\uff0c\u56de\u5230 DSH \u67e5\u770b\u8fde\u63a5Result\u3002')
    await expect.poll(() => section.getAttribute('data-connector-account'), { timeout: 20_000 }).toBe('connected')
    await page.getByText('Tencent DocsConnected', { exact: true }).waitFor({ timeout: 10_000 })
    expect(fixture.authorizations()).toBe(1)
    expect(fixture.authorizationQuery()?.get('authType')).toBe('2')
    expect(fixture.authorizationQuery()?.get('scope')).toBe('docs:read docs:write docs:manage')
    await authorization.close()

    await section.getByRole('button', { name: 'Sign out', exact: true }).click()
    await page.getByRole('dialog', { name: '\u9000\u51faTencent DocsSign in\uff1f' }).getByRole('button', { name: 'Sign out', exact: true }).click()
    await expect.poll(() => section.getAttribute('data-connector-account'), { timeout: 20_000 }).toBe('disconnected')
    expect(tripwire.pageErrors).toEqual([])
  })
})
