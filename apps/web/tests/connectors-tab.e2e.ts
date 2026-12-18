/**
 * The Connectors tab lists the official connectors, opens and switches an installed one, and installs a missing one in
 * the page's dialog.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { captureStableAria, compareOrRefreshGolden, launchWebScaffold, webSnapshotMode, type WebScaffold } from './scaffold.ts'
import { connectFreshWorkspace, openSettings } from './support.ts'

const BUNDLE = '@hackdevcode/dsh-client-ui-connectors'
const FEISHU = '@hackdevcode/dsh-feishu'
const WECOM = '@hackdevcode/dsh-wecom'
const EXPECTED = fileURLToPath(new URL('./expected/connectors-tab/connectors-tab.expected.md', import.meta.url))

/**
 * A stand-in connector bundle: its patch inserts its own row, an empty plugin. The workspace's connector package of the
 * same name resolves first as the bundle layer and inserts the same row, which imports this entry.
 */
const connectorFiles = (name: string, id: string, version: string) => ({
  'package.json': JSON.stringify({ name, version, type: 'module', main: 'index.js', dsh: { bundle: { patch: './cordis.patch.yml' } } }),
  'cordis.patch.yml': `- insert:\n    - id: ${id}\n      name: '${name}'\n`,
  'index.js': 'export function apply() {}\n',
})

it('lists the official connectors, opens and switches an installed one, and installs a missing one at the running DSH version', async () => {
  const root = await mkdtemp(join(tmpdir(), 'connectors-tab-web-'))
  const owned: { scaffold?: WebScaffold; browser?: Browser } = {}
  onTestFinished(async () => {
    try { await owned.browser?.close() } finally {
      try { await owned.scaffold?.close() } finally { await rm(root, { recursive: true, force: true }) }
    }
  })
  const { version } = JSON.parse(await readFile(new URL('../../../package.json', import.meta.url), 'utf8')) as { version: string }
  const feishuDir = join(root, 'feishu')
  await mkdir(feishuDir)
  for (const [file, text] of Object.entries(connectorFiles(FEISHU, 'feishu', '1.0.0'))) await writeFile(join(feishuDir, file), text)
  const overlay = join(root, 'cordis.patch.yml')
  await writeFile(overlay, `- id: plugin-manager\n  config: ${JSON.stringify({ pnpmCommand: process.execPath })}\n`)
  const scaffold = owned.scaffold = await launchWebScaffold({
    profile: { packages: [{ dir: feishuDir, enabled: true }], bundles: [BUNDLE] }, extraOverlayPath: overlay,
  })
  // Node stands in for pnpm and runs the profile directory's file named after the subcommand: `config` names the
  // registry, `view` answers with the WeCom bundle at the asked version, and `add` records its arguments and installs it.
  const profile = join(scaffold.harnessHome, 'profiles', 'scaffold')
  const wecom = connectorFiles(WECOM, 'wecom', version)
  await writeFile(join(profile, 'config'), 'console.log("https://registry.npmjs.org/")\n')
  await writeFile(join(profile, 'view'), `console.log(${JSON.stringify(wecom['package.json'])})\n`)
  await writeFile(join(profile, 'add'), `
    const fs = require('node:fs')
    fs.writeFileSync('.added', JSON.stringify(process.argv.slice(2)))
    fs.mkdirSync('node_modules/${WECOM}', { recursive: true })
    for (const [file, text] of Object.entries(${JSON.stringify(wecom)})) fs.writeFileSync('node_modules/${WECOM}/' + file, text)
    const manifest = JSON.parse(fs.readFileSync('package.json', 'utf8'))
    fs.writeFileSync('package.json', JSON.stringify({ ...manifest, dependencies: { ...manifest.dependencies, '${WECOM}': '${version}' } }))
  `)
  const browser = owned.browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'en-US', reducedMotion: 'reduce' })
  await page.goto(scaffold.authenticatedUrl)
  await connectFreshWorkspace(page, scaffold.workspaceCwd)
  await openSettings(page, 'en')
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
  await settings.getByRole('button', { name: 'Tools', exact: true }).click()
  await settings.getByRole('button', { name: 'Plugins Open', exact: true }).click()
  await settings.waitFor({ state: 'hidden' })
  const panel = page.locator('[data-plugin-panel]')
  const tab = panel.getByRole('tab', { name: 'Connectors', exact: true })
  await tab.waitFor()
  // An installed connector keeps its card on Installed.
  await panel.locator(`[data-plugin-package="${FEISHU}"]`).waitFor()

  await tab.click()
  const feishu = panel.locator('[data-connector="feishu"]')
  await feishu.getByRole('button', { name: 'Open Feishu', exact: true }).waitFor()
  const feishuSwitch = (checked: boolean) => feishu.getByRole('switch', { name: 'Feishu', exact: true, checked })
  await feishuSwitch(true).waitFor()
  await compareOrRefreshGolden(EXPECTED, await captureStableAria(page, '[data-connectors]', scaffold.workspaceCwd), webSnapshotMode())
  // The switch changes the bundle and leaves the tab open; the row shows the state the Host answers after each change.
  await feishuSwitch(true).click()
  await feishuSwitch(false).waitFor()
  await feishuSwitch(false).click()
  await feishuSwitch(true).waitFor()
  expect(await panel.locator(`[data-plugin-detail="${FEISHU}"]`).count()).toBe(0)
  // The row opens the page as an Installed card does: a click on its description reaches the name button.
  const description = (await feishu.getByText('Use Feishu documents, messages, and other authorized features in conversations.').boundingBox())!
  const rowBox = (await feishu.boundingBox())!
  const position = { x: description.x - rowBox.x + description.width / 2, y: description.y - rowBox.y + description.height / 2 }
  await feishu.click({ position })
  await panel.locator(`[data-plugin-detail="${FEISHU}"]`).waitFor()
  await panel.getByRole('button', { name: 'Back to plugins', exact: true }).click()
  await feishu.waitFor()

  // Install hands the page's dialog the connector at the running DSH version; the dialog names it by the tab's title.
  const wecomRow = panel.locator('[data-connector="wecom"]')
  await wecomRow.getByRole('button', { name: 'Install WeCom', exact: true }).click()
  const dialog = page.getByRole('dialog')
  const enableNow = dialog.getByRole('button', { name: 'Enable now', exact: true })
  await enableNow.waitFor({ timeout: 20_000 })
  await dialog.getByText('WeCom', { exact: true }).waitFor()
  expect(JSON.parse(await readFile(join(profile, '.added'), 'utf8'))).toContain(`${WECOM}@${version}`)
  await enableNow.click()
  await wecomRow.getByRole('button', { name: 'Open WeCom', exact: true }).waitFor()
  await wecomRow.getByRole('switch', { name: 'WeCom', exact: true, checked: true }).waitFor()

  // Switching the bundle off removes only the tab: the connectors stay installed and listed.
  await panel.getByRole('tab', { name: 'Installed', exact: true }).click()
  await panel.locator(`[data-plugin-package="${BUNDLE}"]`).getByRole('switch').click()
  await tab.waitFor({ state: 'detached' })
  expect(await panel.locator(`[data-plugin-package="${FEISHU}"]`).count()).toBe(1)
  expect(await panel.locator(`[data-plugin-package="${WECOM}"]`).count()).toBe(1)
})
