/** Built settings controls share materials and adapt their geometry to the viewport and pointer. */
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { mkdir } from 'node:fs/promises'
import { chromium, type Locator } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import {
  compareOrRefreshGolden, launchWebScaffold, webSnapshotMode,
} from './scaffold.ts'
import { connectFreshWorkspaceZh, openSettings, ZH_BROWSER_LOCALE } from './support.ts'

const EXPECTED = fileURLToPath(new URL('./expected/settings-appearance', import.meta.url))

/** @param element - Rendered control or card. @returns Its visible geometry and material. */
function appearance(element: Locator) {
  return element.evaluate((node) => {
    const style = getComputedStyle(node)
    return {
      radius: style.borderRadius, border: style.borderTopWidth, stroke: style.borderTopColor,
      fill: style.backgroundColor, height: Math.round(node.getBoundingClientRect().height),
    }
  })
}

/** The font section draws one outer separator on its group; its final row draws none. */
function fontEndSeparators(expander: Locator) {
  return expander.evaluate((button) => {
    const details = document.getElementById(button.getAttribute('aria-controls')!)
    const row = details?.lastElementChild ?? button.parentElement!.parentElement!
    const group = (details ?? row).parentElement!
    return [row, group].filter(element => parseFloat(getComputedStyle(element).borderBottomWidth) > 0).length
  })
}

function rowGeometry(control: Locator) {
  return control.evaluate((node) => {
    const row = node.parentElement!
    const text = row.firstElementChild!
    const description = text.lastElementChild!.getBoundingClientRect()
    const rowBox = row.getBoundingClientRect()
    const textBox = text.getBoundingClientRect()
    const controlBox = node.getBoundingClientRect()
    return {
      widthDifference: rowBox.width - controlBox.width,
      leftDifference: controlBox.left - textBox.left,
      rightGap: rowBox.right - controlBox.right,
      afterText: controlBox.left - textBox.right,
      belowDescription: controlBox.top - description.bottom,
      centerDifference: (controlBox.top + controlBox.bottom - textBox.top - textBox.bottom) / 2,
      height: controlBox.height,
    }
  })
}

/** Every visible Settings control stays within its card's horizontal content box. */
function controlsOutsideCards(dialog: Locator) {
  return dialog.evaluate((node) => {
    const outside: { text: string; left: number; right: number; boundLeft: number; boundRight: number }[] = []
    for (const section of node.querySelectorAll('section')) {
      if (section.offsetParent === null) continue
      const card = section.querySelector<HTMLElement>(':scope > div')
      if (card === null) continue
      const box = card.getBoundingClientRect()
      const style = getComputedStyle(card)
      const boundLeft = box.left + parseFloat(style.paddingLeft)
      const boundRight = box.right - parseFloat(style.paddingRight)
      for (const control of card.querySelectorAll<HTMLElement>(
        'button, input, textarea, select, [role="combobox"]',
      )) {
        const rect = control.getBoundingClientRect()
        if (rect.width === 0 || rect.height === 0) continue
        if (rect.left >= boundLeft - 1 && rect.right <= boundRight + 1) continue
        const label = control.getAttribute('aria-label') ?? control.textContent ?? ''
        outside.push({
          text: label.trim().slice(0, 60),
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          boundLeft: Math.round(boundLeft),
          boundRight: Math.round(boundRight),
        })
      }
    }
    return outside
  })
}

/** Customize tab labels fit, and the strip scrolls when the narrow panel cannot hold them. */
function customizeTabsLayout(dialog: Locator) {
  return dialog.getByRole('tablist', { name: 'Customize pages', exact: true }).evaluate((tablist) => {
    const tabs = [...tablist.querySelectorAll<HTMLElement>('[role="tab"]')]
    const scroller = tablist.parentElement!
    return {
      labels: tabs.map(tab => ({
        text: tab.textContent?.trim() ?? '',
        clipped: tab.scrollWidth > tab.clientWidth + 1,
        width: Math.round(tab.getBoundingClientRect().width),
      })),
      scrollable: scroller.scrollWidth > scroller.clientWidth + 1,
      scrollerWidth: Math.round(scroller.clientWidth),
      trackWidth: Math.round(tablist.getBoundingClientRect().width),
    }
  })
}

/** Preset cards stay within the Settings dialog at narrow widths. */
function agentPresetCardsLayout(dialog: Locator) {
  return dialog.evaluate((node) => {
    const bounds = node.getBoundingClientRect()
    const cards = [...node.querySelectorAll<HTMLElement>('[data-agent-preset-id]')]
    return {
      outside: cards
        .map((card) => {
          const box = card.getBoundingClientRect()
          return { id: card.dataset.agentPresetId ?? '', left: box.left, right: box.right, width: box.width }
        })
        .filter(card => card.left < bounds.left - 1 || card.right > bounds.right + 1)
        .map(card => ({ id: card.id, left: Math.round(card.left), right: Math.round(card.right), width: Math.round(card.width) })),
      cardWidths: cards.map(card => Math.round(card.getBoundingClientRect().width)),
    }
  })
}

/** Model add-mode segments stay unclipped and reachable through their scroll strip at narrow widths. */
function addModesLayout(dialog: Locator) {
  return dialog.evaluate((node) => {
    const tablist = [...node.querySelectorAll<HTMLElement>('[role="tablist"]')]
      .find(el => el.getAttribute('aria-label') === 'How to add')
    if (tablist === undefined) return null
    const scroller = tablist.parentElement!
    const bounds = node.getBoundingClientRect()
    const scrollBounds = scroller.getBoundingClientRect()
    return {
      labels: [...tablist.querySelectorAll<HTMLElement>('[role="tab"]')].map(tab => ({
        text: tab.textContent?.trim() ?? '',
        clipped: tab.scrollWidth > tab.clientWidth + 1,
      })),
      scrollable: scroller.scrollWidth > scroller.clientWidth + 1,
      scrollerInsideDialog: scrollBounds.left >= bounds.left - 1 && scrollBounds.right <= bounds.right + 1,
      scrollerWidth: scroller.clientWidth,
      trackWidth: Math.round(tablist.getBoundingClientRect().width),
    }
  })
}

it('shows complete English settings navigation across sidebar and narrow layouts', async () => {
  const scaffold = await launchWebScaffold({ developerTools: false })
  onTestFinished(() => scaffold.close())
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1200, height: 1000 }, locale: 'en-US' })
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  await openSettings(page, 'en')
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true })
  const navigation = dialog.getByRole('navigation')
  const entries = navigation.getByRole('button')
  const pluginsEntry = 'Plugins'
  const screenshots = process.env.DSH_SETTINGS_NAV_SCREENSHOTS
  if (screenshots) await mkdir(screenshots, { recursive: true })

  for (const palette of ['light', 'dark'] as const) {
    await page.setViewportSize({ width: 1200, height: 1000 })
    await navigation.getByRole('button', { name: 'General', exact: true }).click()
    await dialog.getByRole('button', { name: palette === 'light' ? 'Light' : 'Dark', exact: true }).click()
    await expect.poll(() => page.evaluate(() => document.body.hasAttribute('data-ds-dark-theme'))).toBe(palette === 'dark')
    const themeTops = await Promise.all(['Light', 'Dark', 'System'].map(name =>
      dialog.getByRole('button', { name, exact: true }).evaluate(button => button.getBoundingClientRect().top)))
    expect(Math.max(...themeTops) - Math.min(...themeTops), `${palette} desktop appearance row`).toBeLessThan(1)
    if (screenshots) await dialog.screenshot({ path: join(screenshots, `english-general-${palette}.png`) })
    await navigation.getByRole('button', { name: 'Remote connection', exact: true }).click()
    const selected = await navigation.getByRole('button', { name: 'Remote connection', exact: true }).elementHandle()

    for (const width of [1200, 768, 767, 390]) {
      await page.setViewportSize({ width, height: 1000 })
      expect(await selected!.evaluate(button => button.isConnected && button === document.activeElement)).toBe(true)
      expect(await selected!.getAttribute('aria-current')).toBe('true')
      if (screenshots) await dialog.screenshot({ path: join(screenshots, `english-${width}-${palette}.png`) })

      const labels = await entries.evaluateAll(buttons => buttons.map((button) => {
        const label = button.lastElementChild!
        const range = document.createRange()
        range.selectNodeContents(label)
        const text = range.getBoundingClientRect()
        const box = label.getBoundingClientRect()
        const style = getComputedStyle(button)
        const icon = button.querySelector('svg')!.getBoundingClientRect()
        return {
          label: label.textContent, available: label.clientWidth, full: label.scrollWidth,
          fits: label.scrollWidth <= label.clientWidth && text.left >= box.left - 1 && text.right <= box.right + 1,
          fontSize: style.fontSize, lineHeight: style.lineHeight, iconWidth: icon.width, iconHeight: icon.height,
        }
      }))
      expect(labels.filter(label => !label.fits), `${palette} ${width}px: ${JSON.stringify(labels)}`).toEqual([])
      for (const label of labels) {
        expect(label).toMatchObject({ fontSize: '14px', lineHeight: '22px', iconWidth: 16, iconHeight: 16 })
        const button = navigation.getByRole('button', { name: label.label, exact: true })
        if (label.label === pluginsEntry) await button.focus()
        else {
          await button.click()
          expect(await button.getAttribute('aria-current'), label.label).toBe('true')
        }
        const reachable = await button.evaluate((node) => {
          const nav = node.closest('nav')!.getBoundingClientRect()
          const text = document.createRange()
          text.selectNodeContents(node.lastElementChild!)
          const box = text.getBoundingClientRect()
          return box.left >= nav.left - 1 && box.right <= nav.right + 1
        })
        expect(reachable, `${palette} ${width}px ${label.label}`).toBe(true)
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
        if (screenshots && label.label === 'Agent presets' && width === 1200) {
          await dialog.screenshot({ path: join(screenshots, `english-presets-${palette}.png`) })
        }
      }
      await navigation.getByRole('button', { name: 'Remote connection', exact: true }).click()
    }
  }
  await navigation.getByRole('button', { name: pluginsEntry, exact: true }).click()
  await expect.poll(() => dialog.count()).toBe(0)
  const panel = page.locator('[data-plugin-panel]')
  await panel.waitFor({ timeout: 10_000 })
  await panel.getByRole('heading', { name: 'Plugins', exact: true }).waitFor({ timeout: 10_000 })
})

it('stacks font fields at narrow widths while keeping font-size controls on the right', async () => {
  const scaffold = await launchWebScaffold({ developerTools: false })
  onTestFinished(() => scaffold.close())
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())

  for (const platform of ['web', 'darwin', 'win32'] as const) {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 }, locale: ZH_BROWSER_LOCALE, hasTouch: platform === 'web',
    })
    try {
      const page = await context.newPage()
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await openSettings(page, 'zh')
      const dialog = page.getByRole('dialog', { name: 'Settings', exact: true })
      const expander = dialog.getByRole('button', { name: 'More font settings', exact: true })
      expect(await fontEndSeparators(expander)).toBe(1)
      await expander.click()
      await page.evaluate((platform) => {
        document.documentElement.toggleAttribute('data-windows-titlebar', platform === 'win32')
        if (platform === 'darwin') document.documentElement.setAttribute('data-platform', platform)
      }, platform)

      for (const width of platform === 'web' ? [390, 767, 768] : [520, 767, 768]) {
        await page.setViewportSize({ width, height: 844 })
        expect(await controlsOutsideCards(dialog), `${platform} ${width}px controls`).toEqual([])
        for (const name of ['Text font', 'Code font', 'Terminal font']) {
          const geometry = await rowGeometry(dialog.getByRole('textbox', { name, exact: true }).locator('..'))
          if (width <= 767) {
            expect(Math.abs(geometry.widthDifference), `${platform} ${width}px ${name} width`).toBeLessThan(1)
            expect(Math.abs(geometry.leftDifference), `${platform} ${width}px ${name} alignment`).toBeLessThan(1)
            expect(geometry.belowDescription, `${platform} ${width}px ${name} placement`).toBeGreaterThanOrEqual(0)
            expect(geometry.height, `${platform} ${width}px ${name} height`).toBeLessThan(60)
          } else {
            expect(geometry.afterText, `${platform} ${width}px ${name} placement`).toBeGreaterThanOrEqual(0)
          }
        }
        for (const name of ['Increase font size', 'Increase code font size', 'Increase terminal font size']) {
          const geometry = await rowGeometry(dialog.getByRole('button', { name, exact: true }).locator('../../..'))
          expect(geometry.afterText, `${platform} ${width}px ${name} placement`).toBeGreaterThanOrEqual(0)
          // A narrow panel can reserve a scrollbar gutter beside the row.
          expect(Math.abs(geometry.rightGap), `${platform} ${width}px ${name} alignment`).toBeLessThan(8)
          expect(Math.abs(geometry.centerDifference), `${platform} ${width}px ${name} centering`).toBeLessThan(1)
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      }

      expect(await fontEndSeparators(expander)).toBe(1)
      const field = dialog.getByRole('textbox', { name: 'Text font', exact: true })
      await field.fill('Uncommitted font draft')
      const original = await field.elementHandle()
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 844 })
        expect(await original!.evaluate(input => input === document.activeElement && input.isConnected)).toBe(true)
        expect(await field.inputValue()).toBe('Uncommitted font draft')
      }

      await dialog.getByRole('button', { name: 'Customize', exact: true }).click()
      for (const width of [platform === 'web' ? 390 : 520, 768]) {
        await page.setViewportSize({ width, height: 844 })
        const tabs = await customizeTabsLayout(dialog)
        expect(tabs.labels.map(label => label.text)).toEqual(['Skills', 'Connectors', 'MCP servers', 'App Control'])
        expect(tabs.labels.filter(label => label.clipped), `${platform} ${width}px tab labels`).toEqual([])
        expect(tabs.scrollable, `${platform} ${width}px tab strip`).toBe(width < 768)
        if (width < 768) {
          const appControl = dialog.getByRole('tab', { name: 'App Control', exact: true })
          await appControl.click()
          expect(await appControl.getAttribute('aria-selected')).toBe('true')
          const scrolled = await dialog.getByRole('tablist', { name: 'Customize pages', exact: true })
            .evaluate(tablist => tablist.parentElement!.scrollLeft)
          expect(scrolled).toBeGreaterThan(0)
        }
      }

      await dialog.getByRole('button', { name: 'Agent presets', exact: true }).click()
      await dialog.locator('[data-agent-preset-id]').first().waitFor()
      for (const width of [platform === 'web' ? 390 : 520, 768]) {
        await page.setViewportSize({ width, height: 844 })
        const cards = await agentPresetCardsLayout(dialog)
        expect(cards.outside, `${platform} ${width}px preset cards outside dialog`).toEqual([])
        expect(cards.cardWidths.every(width => width >= 200), `${platform} ${width}px preset card widths`).toBe(true)
      }
    } finally {
      await context.close()
    }
  }
})

it('uses 16px text for coarse-pointer font fields and preserves compact fine-pointer fields', async () => {
  const scaffold = await launchWebScaffold({ developerTools: false })
  onTestFinished(() => scaffold.close())
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())

  for (const hasTouch of [true, false]) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: ZH_BROWSER_LOCALE, hasTouch })
    try {
      const page = await context.newPage()
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await openSettings(page, 'zh')
      const dialog = page.getByRole('dialog', { name: 'Settings', exact: true })
      await dialog.getByRole('button', { name: 'More font settings', exact: true }).click()
      expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(hasTouch)
      for (const name of ['Text font', 'Code font', 'Terminal font']) {
        const fontSize = await dialog.getByRole('textbox', { name, exact: true })
          .evaluate(input => getComputedStyle(input).fontSize)
        expect(fontSize, name).toBe(hasTouch ? '16px' : '14px')
      }
    } finally {
      await context.close()
    }
  }
})

it('shares settings card materials and control sizes in both palettes', async () => {
  const scaffold = await launchWebScaffold({})
  onTestFinished(() => scaffold.close())
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: ZH_BROWSER_LOCALE })
  await page.addInitScript(() => { Object.defineProperty(globalThis, 'dshDesktop', { value: { protocolVersion: 1 } }) })
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  await openSettings(page, 'zh')
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true })

  for (const [palette, label] of [['light', 'Light'], ['dark', 'Dark']] as const) {
    await dialog.getByRole('button', { name: 'General', exact: true }).click()
    await dialog.getByRole('button', { name: label, exact: true }).click()
    await expect.poll(() => page.evaluate(() => document.body.hasAttribute('data-ds-dark-theme'))).toBe(palette === 'dark')
    const selectedChoice = await appearance(dialog.getByRole('button', { name: label, exact: true }))
    const unselectedChoice = await appearance(dialog.getByRole('button', { name: palette === 'light' ? 'Dark' : 'Light', exact: true }))
    expect(selectedChoice.radius).toBe('22px')
    expect(selectedChoice.height).toBeGreaterThanOrEqual(82)
    expect(unselectedChoice).toMatchObject({ radius: '22px', height: selectedChoice.height, stroke: 'rgba(0, 0, 0, 0)' })
    expect(unselectedChoice.fill).not.toBe('rgba(0, 0, 0, 0)')
    expect(selectedChoice.fill).not.toBe(unselectedChoice.fill)
    expect(selectedChoice.stroke).not.toBe(unselectedChoice.stroke)
    const selector = await appearance(dialog.getByRole('button', { name: 'English', exact: true }))
    expect(selector).toMatchObject({ radius: '14px', height: 36 })
    expect((await appearance(dialog)).radius).toBe('28px')
    const preferences = dialog.locator('section').filter({
      has: page.getByRole('heading', { name: 'Preferences', exact: true }),
    })
    const card = await appearance(preferences.locator(':scope > div'))
    expect(card).toMatchObject({ radius: '22px', border: '1px' })
    expect(card.fill).not.toBe('rgba(0, 0, 0, 0)')
    for (const other of await dialog.locator('section:visible > div').all()) {
      expect(await appearance(other)).toMatchObject({
        radius: card.radius, border: card.border, stroke: card.stroke, fill: card.fill,
      })
    }
    const openConfig = await appearance(dialog.getByRole('button', { name: 'Open configuration file', exact: true }))
    expect(openConfig).toMatchObject({ radius: '999px', height: 30 })
    const customSave = await appearance(dialog.getByRole('button', { name: 'Save', exact: true }))
    expect(customSave).toMatchObject({ radius: '999px', height: 30 })
    const customDiscard = await appearance(dialog.getByRole('button', { name: 'Discard', exact: true }))
    expect(customDiscard).toMatchObject({ radius: '999px', height: 30 })

    await dialog.getByRole('button', { name: 'Agent presets', exact: true }).click()
    const preset = dialog.locator('li').first()
    await preset.waitFor()
    expect((await appearance(preset)).radius).toBe('22px')

    await dialog.getByRole('button', { name: 'Models', exact: true }).click()
    await dialog.getByRole('button', { name: 'Add model provider', exact: true }).click()
    const field = dialog.getByLabel('Provider', { exact: true })
    await field.waitFor()
    expect(await appearance(field)).toMatchObject({ radius: '14px', height: 32 })
    const save = await appearance(dialog.getByRole('button', { name: 'Apply', exact: true }))
    expect(save).toMatchObject({ radius: '14px', height: 36 })
    await compareOrRefreshGolden(join(EXPECTED, `${palette}.expected.md`),
      JSON.stringify({ card, selector, selectedChoice, unselectedChoice, openConfig, customSave, customDiscard, save }, null, 2),
      webSnapshotMode())
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  }
})

it('keeps model add-mode choices reachable at narrow widths', async () => {
  const scaffold = await launchWebScaffold({})
  onTestFinished(() => scaffold.close())
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'en-US' })
  onTestFinished(() => context.close())
  const page = await context.newPage()
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  await openSettings(page, 'en')
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true })
  await page.evaluate(() => { document.documentElement.setAttribute('data-platform', 'darwin') })
  await page.setViewportSize({ width: 520, height: 844 })

  await dialog.getByRole('button', { name: 'Models', exact: true }).click()
  await dialog.getByRole('button', { name: 'Add model provider', exact: true }).click()
  const modes = dialog.getByRole('tablist', { name: 'How to add', exact: true })
  await modes.waitFor()
  const layout = await addModesLayout(dialog)
  expect(layout).not.toBeNull()
  expect(layout!.labels.map(label => label.text)).toEqual([
    'Third-party model provider', 'Custom model API', 'Ollama (local models)',
  ])
  expect(layout!.labels.filter(label => label.clipped)).toEqual([])
  expect(layout!.scrollerInsideDialog).toBe(true)
  expect(layout!.scrollable).toBe(true)

  const ollama = dialog.getByRole('tab', { name: 'Ollama (local models)', exact: true })
  await ollama.click()
  expect(await ollama.getAttribute('aria-selected')).toBe('true')
  const scrolled = await modes.evaluate(tablist => tablist.parentElement!.scrollLeft)
  expect(scrolled).toBeGreaterThan(0)
  expect(await dialog.getByRole('tabpanel', { name: 'Ollama (local models)' }).isVisible()).toBe(true)
})

it('keeps the Subagent default-model selector readable at narrow widths', async () => {
  const scaffold = await launchWebScaffold({})
  onTestFinished(() => scaffold.close())
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: ZH_BROWSER_LOCALE })
  onTestFinished(() => context.close())
  const page = await context.newPage()
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  await connectFreshWorkspaceZh(page, scaffold.workspaceCwd)
  await openSettings(page, 'zh')
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
  await settings.getByRole('button', { name: 'Plugins', exact: true }).click()
  await settings.waitFor({ state: 'hidden' })
  const panel = page.locator('[data-plugin-panel]')
  await panel.getByRole('heading', { name: 'Built-in plugin settings', exact: true }).waitFor()
  await page.evaluate(() => { document.documentElement.setAttribute('data-platform', 'darwin') })
  await page.setViewportSize({ width: 520, height: 844 })
  await panel.locator('[data-plugin-item="subagent"]').getByRole('button').first().click()
  const config = panel.locator('[data-plugin-config]')
  await config.waitFor()

  const selectorLayout = () => config.evaluate((node) => {
    const button = node.querySelector<HTMLElement>('button[aria-haspopup="menu"]')
    const value = button?.querySelector<HTMLElement>('span[id$="-value"]')
    if (button === null || button === undefined || value === null || value === undefined) return null
    const panelBounds = node.getBoundingClientRect()
    const buttonBounds = button.getBoundingClientRect()
    return {
      buttonWidth: Math.round(buttonBounds.width),
      valueText: value.textContent?.trim() ?? '',
      valueClipped: value.scrollWidth > value.clientWidth + 1,
      valueWidth: Math.round(value.getBoundingClientRect().width),
      buttonInsidePanel: buttonBounds.left >= panelBounds.left - 1 && buttonBounds.right <= panelBounds.right + 1,
    }
  })

  const darwin = await selectorLayout()
  expect(darwin).not.toBeNull()
  expect(darwin).toMatchObject({
    valueText: 'Same as parent agent', valueClipped: false, buttonInsidePanel: true,
  })
  expect(darwin!.buttonWidth).toBeGreaterThanOrEqual(darwin!.valueWidth)

  await page.evaluate(() => { document.documentElement.removeAttribute('data-platform') })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(250)
  const web = await selectorLayout()
  expect(web).not.toBeNull()
  expect(web).toMatchObject({
    valueText: 'Same as parent agent', valueClipped: false, buttonInsidePanel: true,
  })
})
