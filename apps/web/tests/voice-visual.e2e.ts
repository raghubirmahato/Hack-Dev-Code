/**
 * Visual evidence in the real Web scaffold: the voice Live error alert, the New Session hero stack,
 * user message action spacing, and the voice plugin manager pages. Screenshots and measured geometry
 * land under `DSH_VISUAL_EVIDENCE_DIR` when set, otherwise in the OS temp folder.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type Locator, type Page } from 'playwright'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { SpeechInput, SpeechPreparationState, SpeechProviderId } from '@hackdevcode/dsh-experimental-speech-to-text/types'
import type {} from '@hackdevcode/dsh-experimental-speech-to-text'
import { fixtureUserPrompts, launchWebScaffold, watchConsole, type WebScaffold } from './scaffold.ts'
import { connectFreshWorkspace, newEnglishPage, openSettings } from './support.ts'

const fixture = fileURLToPath(new URL('../../../snapshots/web/fresh-round-trip/session.v3.jsonl', import.meta.url))
const bundle = fileURLToPath(new URL('../../../packages/experimental/voice-input-bundle', import.meta.url))
const evidenceDir = process.env.DSH_VISUAL_EVIDENCE_DIR ?? join(tmpdir(), 'hackdev-voice-visual-evidence')

const PERMISSION_TEXT = 'Microphone access is disabled. Allow it in browser and system settings.'
const LONG_ERROR_PREFIX = 'Live microphone capture failed: '
const LONG_ERROR_TAIL = 'TAIL_MUST_NOT_RENDER'
const LONG_ERROR = `${LONG_ERROR_PREFIX}${'the audio device could not be opened; choose another input or check the system privacy settings. '.repeat(4)}${LONG_ERROR_TAIL}`
const LONG_ERROR_VISIBLE = LONG_ERROR.slice(0, 240)

/** Viewport-space rectangle from a measured DOM box. */
interface Box {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly right: number
  readonly bottom: number
}

/** Geometry and computed styles of the rendered `.feedbackText` alert. */
interface AlertMetrics {
  readonly text: string | null
  readonly rect: Box
  readonly color: string
  readonly errorColor: string
  readonly fontSize: string
  readonly lineHeight: string
  readonly maxWidth: string
  readonly textOverflow: string
  readonly whiteSpace: string
  readonly overflowX: string
  readonly clientWidth: number
  readonly scrollWidth: number
  readonly clientHeight: number
  readonly scrollHeight: number
  readonly anchorDisplay: string
  readonly anchorGap: string
  readonly anchorRect: Box
  readonly viewport: { readonly width: number; readonly height: number }
  readonly documentScrollWidth: number
  readonly documentClientWidth: number
}

function toBox(rect: { x: number; y: number; width: number; height: number }): Box {
  return { ...rect, right: rect.x + rect.width, bottom: rect.y + rect.height }
}

function overlapArea(a: Box, b: Box): number {
  const width = Math.min(a.right, b.right) - Math.max(a.x, b.x)
  const height = Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y)
  return width > 0 && height > 0 ? width * height : 0
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => { requestAnimationFrame(() => { resolve() }) })
    })
  })
}

async function readControls(page: Page): Promise<Record<string, Box | null>> {
  const candidates: Record<string, Locator> = {
    live: page.getByRole('button', { name: 'Start live talk', exact: true }),
    mic: page.getByRole('button', { name: 'Start recording', exact: true }),
    send: page.getByRole('button', { name: 'Send message', exact: true }),
    model: page.getByRole('button', { name: /^Select model, current/ }),
    attach: page.getByRole('button', { name: 'Add files or run commands', exact: true }),
    card: page.locator('[data-composer-card]'),
  }
  const boxes: Record<string, Box | null> = {}
  for (const [name, locator] of Object.entries(candidates)) {
    const target = locator.first()
    boxes[name] = await target.count() === 0 ? null : toBox((await target.boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 })
  }
  return boxes
}

async function setMediaMode(page: Page, mode: 'permission' | 'long' | 'allow', message = ''): Promise<void> {
  await page.evaluate(({ nextMode, nextMessage }) => {
    const holder = window as Window & { voiceVisualMedia?: { mode: string; message: string } }
    holder.voiceVisualMedia = { mode: nextMode, message: nextMessage }
  }, { nextMode: mode, nextMessage: message })
}

async function readAlert(page: Page, expectedText: string): Promise<AlertMetrics> {
  const alert = page.locator('[data-composer-card] [role="alert"]')
  await expect.poll(async () => (await alert.count()) === 1 ? await alert.innerText() : null).toBe(expectedText)
  return await alert.evaluate((element) => {
    const node = element as HTMLElement
    const style = getComputedStyle(node)
    const box = node.getBoundingClientRect()
    const anchor = node.parentElement as HTMLElement
    const anchorStyle = getComputedStyle(anchor)
    const probe = document.createElement('span')
    probe.style.color = 'var(--dsw-alias-state-error-primary)'
    probe.style.visibility = 'hidden'
    probe.style.position = 'absolute'
    anchor.appendChild(probe)
    const errorColor = getComputedStyle(probe).color
    probe.remove()
    const anchorBox = anchor.getBoundingClientRect()
    return {
      text: node.textContent,
      rect: { x: box.x, y: box.y, width: box.width, height: box.height, right: box.right, bottom: box.bottom },
      color: style.color,
      errorColor,
      fontSize: style.fontSize,
      lineHeight: style.lineHeight,
      maxWidth: style.maxWidth,
      textOverflow: style.textOverflow,
      whiteSpace: style.whiteSpace,
      overflowX: style.overflowX,
      clientWidth: node.clientWidth,
      scrollWidth: node.scrollWidth,
      clientHeight: node.clientHeight,
      scrollHeight: node.scrollHeight,
      anchorDisplay: anchorStyle.display,
      anchorGap: anchorStyle.gap,
      anchorRect: {
        x: anchorBox.x, y: anchorBox.y, width: anchorBox.width, height: anchorBox.height,
        right: anchorBox.right, bottom: anchorBox.bottom,
      },
      viewport: { width: window.innerWidth, height: window.innerHeight },
      documentScrollWidth: document.documentElement.scrollWidth,
      documentClientWidth: document.documentElement.clientWidth,
    }
  })
}

function expectAlertSurface(
  label: string,
  measured: AlertMetrics,
  expectedText: string,
  before: Record<string, Box | null>,
  after: Record<string, Box | null>,
): void {
  expect(measured.text, `${label}: alert text`).toBe(expectedText)
  expect(measured.errorColor, `${label}: resolved error token`).not.toBe('')
  expect(measured.color, `${label}: alert text uses the error token`).toBe(measured.errorColor)
  expect(measured.fontSize, `${label}: alert font size`).toBe('12px')
  expect(measured.lineHeight, `${label}: line height stays on one text line`).toMatch(/^\d+(\.\d+)?px$/)
  expect(Number.parseFloat(measured.lineHeight), `${label}: line height bounded`).toBeLessThanOrEqual(24)
  expect(measured.maxWidth, `${label}: alert max width`).toBe('160px')
  expect(measured.textOverflow, `${label}: ellipsis override`).toBe('ellipsis')
  expect(measured.whiteSpace, `${label}: nowrap`).toBe('nowrap')
  expect(measured.overflowX, `${label}: hidden overflow`).toBe('hidden')
  expect(measured.rect.width, `${label}: visible width`).toBeGreaterThan(0)
  expect(measured.rect.width, `${label}: bounded width`).toBeLessThanOrEqual(160.5)
  expect(measured.clientWidth, `${label}: client width`).toBeLessThanOrEqual(160)
  expect(measured.rect.height, `${label}: visible height`).toBeGreaterThan(8)
  expect(measured.rect.height, `${label}: single-line height`).toBeLessThan(32)
  expect(measured.scrollWidth, `${label}: overflowing text is ellipsized`).toBeGreaterThan(measured.clientWidth)
  expect(measured.scrollHeight, `${label}: not wrapped`).toBeLessThanOrEqual(measured.clientHeight)
  expect(measured.rect.x, `${label}: inside left viewport edge`).toBeGreaterThanOrEqual(0)
  expect(measured.rect.y, `${label}: inside top viewport edge`).toBeGreaterThanOrEqual(0)
  expect(measured.rect.right, `${label}: inside right viewport edge`).toBeLessThanOrEqual(measured.viewport.width + 0.5)
  expect(measured.rect.bottom, `${label}: inside bottom viewport edge`).toBeLessThanOrEqual(measured.viewport.height + 0.5)
  expect(measured.documentScrollWidth, `${label}: no horizontal page overflow`).toBeLessThanOrEqual(measured.documentClientWidth + 1)
  // Inline-flex as authored; the composer's flex row blockifies it to flex.
  expect(measured.anchorDisplay, `${label}: anchor row stays a flex container`).toMatch(/^(inline-)?flex$/)
  expect(measured.anchorGap, `${label}: anchor row gap`).toBe('4px')
  const card = after.card
  expect(card, `${label}: composer card has a box`).not.toBeNull()
  const cardBox = card!
  expect(cardBox.x, `${label}: composer card inside left edge`).toBeGreaterThanOrEqual(-0.5)
  expect(cardBox.right, `${label}: composer card inside right edge`).toBeLessThanOrEqual(measured.viewport.width + 0.5)
  expect(measured.rect.x, `${label}: alert inside composer card left`).toBeGreaterThanOrEqual(cardBox.x - 0.5)
  expect(measured.rect.right, `${label}: alert inside composer card right`).toBeLessThanOrEqual(cardBox.right + 0.5)
  expect(measured.rect.y, `${label}: alert inside composer card top`).toBeGreaterThanOrEqual(cardBox.y - 0.5)
  expect(measured.rect.bottom, `${label}: alert inside composer card bottom`).toBeLessThanOrEqual(cardBox.bottom + 0.5)
  for (const name of ['live', 'mic', 'send', 'model', 'attach']) {
    const box = after[name]
    if (box === null || box === undefined) continue
    expect(overlapArea(measured.rect, box), `${label}: alert does not overlap ${name}`).toBe(0)
    expect(box.width, `${label}: ${name} keeps a non-zero width`).toBeGreaterThan(0)
    expect(box.height, `${label}: ${name} keeps a non-zero height`).toBeGreaterThan(0)
    expect(box.x, `${label}: ${name} stays inside composer card left`).toBeGreaterThanOrEqual(cardBox.x - 0.5)
    expect(box.right, `${label}: ${name} stays inside composer card right`).toBeLessThanOrEqual(cardBox.right + 0.5)
    expect(box.y, `${label}: ${name} stays inside composer card top`).toBeGreaterThanOrEqual(cardBox.y - 0.5)
    expect(box.bottom, `${label}: ${name} stays inside composer card bottom`).toBeLessThanOrEqual(cardBox.bottom + 0.5)
  }
  // The buttons keep their own hit-target size; only their positions may move to make room for the alert.
  for (const name of ['live', 'mic', 'send', 'attach']) {
    const prior = before[name]
    const next = after[name]
    if (prior === null || prior === undefined || next === null || next === undefined) continue
    expect(Math.abs(next.width - prior.width), `${label}: ${name} width stays stable`).toBeLessThanOrEqual(1)
    expect(Math.abs(next.height - prior.height), `${label}: ${name} height stays stable`).toBeLessThanOrEqual(1)
  }
}

it('captures the voice Live error alert, hero stack, message actions, and voice plugin pages', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-voice-visual-'))
  const resources: { scaffold?: WebScaffold; browser?: Browser } = {}
  onTestFinished(async () => {
    try { await resources.browser?.close() } finally {
      try { await resources.scaffold?.close() } finally {
        await rm(scratch, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
      }
    }
  })
  const overlay = join(scratch, 'voice-visual.patch.yml')
  // Pin the test-owned standby recognizer so shipped preparers cannot replace or prepare it.
  await writeFile(overlay, [
    '- id: speech-to-text',
    '  config:',
    '    defaultProvider: sensevoice-local',
    '    cleanup: false',
    '- id: speech-to-text-sensevoice',
    '  disabled: true',
    '- id: speech-to-text-deepseek',
    '  disabled: true',
    '',
  ].join('\n'))
  const promptText = fixtureUserPrompts(await readFile(fixture, 'utf8'))[0]!
  const scaffold = await launchWebScaffold({
    profile: { packages: [{ dir: bundle, enabled: true }] },
    extraOverlayPath: overlay,
    replayFixture: fixture,
    compareReplaySession: process.platform === 'win32' ? false : 'read-only',
  })
  resources.scaffold = scaffold
  const preparation: SpeechPreparationState = { phase: 'standby' }
  const readinessListeners = new Set<() => void>()
  const recognize = vi.fn(async (_input: SpeechInput) => ({ text: '', audioSeconds: 1, inferenceSeconds: 0.1 }))
  await scaffold.ctx.plugin({
    inject: ['speechToText'],
    apply(ctx) {
      ctx.effect(() => ctx.speechToText.register({
        info: { id: 'sensevoice-local' as SpeechProviderId, name: 'Recorded recognizer', location: 'host-local', languages: ['auto'] },
        preparation: {
          snapshot: () => preparation,
          subscribe: (listener) => { readinessListeners.add(listener); return () => { readinessListeners.delete(listener) } },
          prepare: () => { throw new Error('Standby provider must record without preparation') },
          cancel: async () => {},
        },
        transcribe: recognize,
      }))
    },
  })
  const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] })
  resources.browser = browser
  const page = await newEnglishPage(browser)
  const tripwire = watchConsole(page)
  await page.setViewportSize({ width: 1280, height: 900 })
  // The test controls microphone acquisition so capture fails deterministically without a permission prompt.
  await page.addInitScript(() => {
    const holder = window as Window & { voiceVisualMedia?: { mode: string; message: string } }
    holder.voiceVisualMedia = { mode: 'permission', message: '' }
    const granted = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      const setting = holder.voiceVisualMedia!
      if (setting.mode === 'allow') return await granted(constraints)
      if (setting.mode === 'long') throw new Error(setting.message)
      throw new DOMException('Permission denied by visual test', 'NotAllowedError')
    }
  })

  const metrics: {
    hero: Record<string, unknown>
    messageActions: Record<string, unknown>
    voiceAlert: Record<string, unknown>
    plugin: Record<string, unknown>
    screenshots: string[]
    run: Record<string, unknown>
  } = { hero: {}, messageActions: {}, voiceAlert: {}, plugin: {}, screenshots: [], run: {} }
  const flushMetrics = async (): Promise<void> => {
    await mkdir(evidenceDir, { recursive: true })
    await writeFile(join(evidenceDir, 'round113-geometry.json'), `${JSON.stringify(metrics, null, 2)}\n`)
  }
  const shot = async (name: string, target?: Locator): Promise<void> => {
    await mkdir(evidenceDir, { recursive: true })
    const path = join(evidenceDir, name)
    if (target === undefined) await page.screenshot({ path, animations: 'disabled' })
    else await target.screenshot({ path, animations: 'disabled' })
    metrics.screenshots.push(path.replaceAll('\\', '/'))
  }

  await page.goto(scaffold.authenticatedUrl)
  await connectFreshWorkspace(page, scaffold.workspaceCwd)
  const live = page.getByRole('button', { name: 'Start live talk', exact: true })
  const mic = page.getByRole('button', { name: 'Start recording', exact: true })
  await live.waitFor({ timeout: 30_000 })
  await mic.waitFor({ timeout: 30_000 })
  await expect.poll(() => live.isEnabled(), { timeout: 30_000 }).toBe(true)

  // 1. New Session hero `.stack` layout.
  const headline = page.getByText('Plan. Build. Verify.', { exact: true })
  await headline.waitFor()
  for (const width of [1280, 420] as const) {
    await page.setViewportSize({ width, height: 900 })
    await settle(page)
    const hero = await page.evaluate(() => {
      // The leaf span holds the title text; its ancestors also contain the same text and would measure the whole row.
      const headlineSpan = [...document.querySelectorAll('span')].find(element =>
        element.textContent === 'Plan. Build. Verify.' && element.children.length === 0)
      const stack = headlineSpan?.closest('[class*="_stack"]') as HTMLElement | null
      const headlineRow = headlineSpan?.parentElement?.parentElement as HTMLElement | null
      const fish = stack?.querySelector('[class*="_fishHitbox"]') as HTMLElement | null
      const titleGroup = headlineSpan?.parentElement as HTMLElement | null
      const subtitle = stack?.querySelector('p') as HTMLElement | null
      const root = stack?.parentElement as HTMLElement | null
      if (headlineSpan === null || headlineSpan === undefined || stack === null || root === null) return null
      const rectOf = (element: Element) => {
        const box = element.getBoundingClientRect()
        return { x: box.x, y: box.y, width: box.width, height: box.height, right: box.right, bottom: box.bottom }
      }
      const stackStyle = getComputedStyle(stack)
      const rootStyle = getComputedStyle(root)
      const headlineBox = rectOf(headlineRow ?? headlineSpan)
      const subtitleBox = subtitle === null ? null : rectOf(subtitle)
      const stackBox = rectOf(stack)
      const fishBox = fish === null || fish === undefined ? null : rectOf(fish)
      const titleGroupBox = titleGroup === null || titleGroup === undefined ? null : rectOf(titleGroup)
      const groupLeft = Math.min(fishBox?.x ?? Number.POSITIVE_INFINITY, titleGroupBox?.x ?? Number.POSITIVE_INFINITY)
      const groupRight = Math.max(fishBox?.right ?? 0, titleGroupBox?.right ?? 0)
      return {
        stack: {
          rect: stackBox,
          display: stackStyle.display,
          flexDirection: stackStyle.flexDirection,
          alignItems: stackStyle.alignItems,
          width: stackStyle.width,
          minWidth: stackStyle.minWidth,
          clientWidth: stack.clientWidth,
          scrollWidth: stack.scrollWidth,
        },
        root: {
          rect: rectOf(root),
          display: rootStyle.display,
          alignItems: rootStyle.alignItems,
          justifyContent: rootStyle.justifyContent,
          paddingLeft: rootStyle.paddingLeft,
          paddingRight: rootStyle.paddingRight,
        },
        headline: {
          text: headlineSpan.textContent,
          rect: headlineBox,
          centerX: headlineBox.x + headlineBox.width / 2,
          style: getComputedStyle(headlineSpan).fontSize,
        },
        headlineGroup: {
          fish: fishBox,
          titleGroup: titleGroupBox,
          x: groupLeft,
          width: groupRight - groupLeft,
          centerX: (groupLeft + groupRight) / 2,
        },
        subtitle: subtitleBox === null || subtitle === null ? null : {
          text: subtitle.textContent,
          rect: subtitleBox,
          centerX: subtitleBox.x + subtitleBox.width / 2,
        },
        stackCenterX: stackBox.x + stackBox.width / 2,
        viewport: { width: window.innerWidth, height: window.innerHeight },
        documentScrollWidth: document.documentElement.scrollWidth,
        documentClientWidth: document.documentElement.clientWidth,
      }
    })
    expect(hero, `hero at ${String(width)}: headline and stack found`).not.toBeNull()
    const found = hero!
    metrics.hero[String(width)] = found
    expect(found.stack.display, `hero ${String(width)}: stack display`).toBe('flex')
    expect(found.stack.flexDirection, `hero ${String(width)}: stack direction`).toBe('column')
    expect(found.stack.alignItems, `hero ${String(width)}: stack alignment`).toBe('stretch')
    expect(found.stack.rect.width, `hero ${String(width)}: stack width`).toBeGreaterThan(200)
    expect(found.stack.rect.x, `hero ${String(width)}: stack inside left edge`).toBeGreaterThanOrEqual(0)
    expect(found.stack.rect.right, `hero ${String(width)}: stack inside right edge`).toBeLessThanOrEqual(found.viewport.width + 0.5)
    expect(Math.abs(found.headline.centerX - found.stackCenterX), `hero ${String(width)}: headline centered in stack`).toBeLessThanOrEqual(2)
    expect(found.headlineGroup.fish, `hero ${String(width)}: brand fish present`).not.toBeNull()
    expect(found.headlineGroup.titleGroup, `hero ${String(width)}: title group present`).not.toBeNull()
    expect(found.headlineGroup.titleGroup!.width, `hero ${String(width)}: title group shrink-wraps the title`).toBeLessThan(found.stack.rect.width)
    expect(Math.abs(found.headlineGroup.centerX - found.stackCenterX), `hero ${String(width)}: fish and title group centered in stack`).toBeLessThanOrEqual(2)
    expect(
      Math.abs((found.headlineGroup.titleGroup!.x - found.headlineGroup.fish!.right) - 10),
      `hero ${String(width)}: fish sits 10px left of the title`,
    ).toBeLessThanOrEqual(1)
    expect(found.subtitle, `hero ${String(width)}: subtitle present`).not.toBeNull()
    expect(Math.abs(found.subtitle!.centerX - found.stackCenterX), `hero ${String(width)}: subtitle centered in stack`).toBeLessThanOrEqual(2)
    expect(found.headline.rect.right, `hero ${String(width)}: headline inside stack`).toBeLessThanOrEqual(found.stack.rect.right + 0.5)
    expect(found.subtitle!.rect.width, `hero ${String(width)}: subtitle width`).toBeGreaterThan(0)
    expect(found.documentScrollWidth, `hero ${String(width)}: no horizontal page overflow`).toBeLessThanOrEqual(found.documentClientWidth + 1)
    metrics.run[`heroAt${String(width)}`] = await readControls(page)
    await shot(`round113-hero-${String(width)}.png`)
    await flushMetrics()
  }
  await page.setViewportSize({ width: 1280, height: 900 })
  await settle(page)

  // 2. Chat user message action row offset and alignment.
  const input = page.locator('[data-composer-input]')
  await input.waitFor()
  await input.fill(promptText)
  const settled = scaffold.whenTurnSettled()
  await input.press('Enter')
  await settled
  await page.getByText('DONE', { exact: true }).waitFor()
  const userRow = page.locator('[data-chat-flow-kind="user"]').filter({ hasText: 'echo WEB_E2E_OK' }).first()
  await userRow.waitFor({ timeout: 15_000 })
  for (const width of [1280, 420] as const) {
    await page.setViewportSize({ width, height: 900 })
    await userRow.hover()
    await page.waitForTimeout(150)
    await settle(page)
    const message = await page.evaluate(() => {
      const row = document.querySelector('[data-chat-flow-kind="user"]') as HTMLElement | null
      const userRowBox = row?.querySelector('[class*="_userRow"]') as HTMLElement | null
      const bubble = row?.querySelector('[class*="_userStack"]') as HTMLElement | null
      const actions = row?.querySelector('[data-clock="start"]') as HTMLElement | null
      if (row === null || userRowBox === null || bubble === null || actions === null) return null
      const rectOf = (element: Element) => {
        const box = element.getBoundingClientRect()
        return { x: box.x, y: box.y, width: box.width, height: box.height, right: box.right, bottom: box.bottom }
      }
      const actionsStyle = getComputedStyle(actions)
      const userRowStyle = getComputedStyle(userRowBox)
      const buttons = [...actions.querySelectorAll('button')].map((button) => {
        const buttonBox = rectOf(button)
        const glyph = button.querySelector('svg')
        const glyphBox = glyph === null ? null : rectOf(glyph)
        return {
          label: button.getAttribute('aria-label'),
          rect: buttonBox,
          glyph: glyphBox,
          glyphCenterOffsetX: glyphBox === null ? null : (glyphBox.x + glyphBox.width / 2) - (buttonBox.x + buttonBox.width / 2),
          glyphCenterOffsetY: glyphBox === null ? null : (glyphBox.y + glyphBox.height / 2) - (buttonBox.y + buttonBox.height / 2),
        }
      })
      return {
        rowRect: rectOf(row),
        userRowRect: rectOf(userRowBox),
        bubbleRect: rectOf(bubble),
        actionsRect: rectOf(actions),
        actionsStyle: {
          marginRight: actionsStyle.marginRight,
          display: actionsStyle.display,
          alignItems: actionsStyle.alignItems,
          gap: actionsStyle.gap,
          height: actionsStyle.height,
          opacity: actionsStyle.opacity,
          visibility: actionsStyle.visibility,
        },
        userRowStyle: {
          display: userRowStyle.display,
          flexDirection: userRowStyle.flexDirection,
          alignItems: userRowStyle.alignItems,
          gap: userRowStyle.gap,
        },
        buttons,
        viewport: { width: window.innerWidth, height: window.innerHeight },
        documentScrollWidth: document.documentElement.scrollWidth,
        documentClientWidth: document.documentElement.clientWidth,
      }
    })
    expect(message, `message actions at ${String(width)}: user row rendered`).not.toBeNull()
    const found = message!
    metrics.messageActions[String(width)] = found
    expect(found.actionsStyle.marginRight, `message ${String(width)}: actions optical offset`).toBe('-6px')
    expect(found.actionsStyle.display, `message ${String(width)}: actions row display`).toBe('flex')
    expect(found.actionsStyle.opacity, `message ${String(width)}: actions row revealed`).toBe('1')
    expect(found.actionsStyle.visibility, `message ${String(width)}: actions row visible`).toBe('visible')
    expect(found.actionsRect.width, `message ${String(width)}: actions row has width`).toBeGreaterThan(20)
    expect(found.actionsRect.height, `message ${String(width)}: actions row height`).toBeCloseTo(28, 1)
    expect(found.actionsStyle.height, `message ${String(width)}: actions row CSS height`).toBe('28px')
    // The -6px trailing margin rebates the 28px hit target's 6px padding past the trailing glyph.
    expect(found.actionsRect.right - found.userRowRect.right, `message ${String(width)}: actions row overhangs the row edge by 6px`).toBeCloseTo(6, 1)
    expect(found.actionsRect.right - found.bubbleRect.right, `message ${String(width)}: actions row overhangs the bubble by 6px`).toBeCloseTo(6, 1)
    expect(found.buttons.length, `message ${String(width)}: action buttons present`).toBeGreaterThanOrEqual(1)
    for (const button of found.buttons) {
      expect(button.rect.width, `message ${String(width)}: ${String(button.label)} hit width`).toBeCloseTo(28, 1)
      expect(button.rect.height, `message ${String(width)}: ${String(button.label)} hit height`).toBeCloseTo(28, 1)
      expect(button.rect.x, `message ${String(width)}: ${String(button.label)} inside left edge`).toBeGreaterThanOrEqual(0)
      expect(button.rect.right, `message ${String(width)}: ${String(button.label)} inside right edge`).toBeLessThanOrEqual(found.viewport.width + 0.5)
      expect(button.glyph, `message ${String(width)}: ${String(button.label)} glyph present`).not.toBeNull()
      expect(Math.abs(button.glyphCenterOffsetX!), `message ${String(width)}: ${String(button.label)} glyph centered horizontally`).toBeLessThanOrEqual(1.5)
      expect(Math.abs(button.glyphCenterOffsetY!), `message ${String(width)}: ${String(button.label)} glyph centered vertically`).toBeLessThanOrEqual(1.5)
    }
    expect(found.documentScrollWidth, `message ${String(width)}: no horizontal page overflow`).toBeLessThanOrEqual(found.documentClientWidth + 1)
    await shot(`round113-message-actions-${String(width)}.png`)
    await flushMetrics()
  }
  await page.setViewportSize({ width: 1280, height: 900 })
  await settle(page)

  // 3. Voice Live error alert in the New Session composer.
  await page.getByRole('button', { name: 'New session', exact: true }).filter({ hasText: 'New Session' }).click()
  await input.waitFor()
  await expect.poll(() => live.isEnabled(), { timeout: 30_000 }).toBe(true)
  await expect.poll(() => page.locator('[data-composer-card] [role="alert"]').count()).toBe(0)

  const captureAlert = async (kind: string, expectedText: string, widths: readonly (1280 | 420)[]): Promise<void> => {
    const modes = kind === 'long' ? { mode: 'long' as const, message: LONG_ERROR } : { mode: 'permission' as const, message: '' }
    await setMediaMode(page, modes.mode, modes.message)
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 })
      await settle(page)
      const current = await readControls(page)
      // The permission capture is the first alert after a clean composer, so compare it with the hero baseline.
      // The long capture replaces an alert that is already visible and compares against that alert-bearing layout.
      const before = kind === 'permission'
        ? (metrics.run[`heroAt${String(width)}`] as Record<string, Box | null>)
        : current
      await live.click()
      const measured = await readAlert(page, expectedText)
      await page.mouse.move(3, 3)
      await expect.poll(() => page.getByRole('tooltip').count()).toBe(0)
      await settle(page)
      const after = await readControls(page)
      const shifts: Record<string, unknown> = {}
      for (const [name, prior] of Object.entries(before)) {
        const next = after[name]
        if (prior === null || prior === undefined || next === null || next === undefined) continue
        shifts[name] = {
          dx: Number((next.x - prior.x).toFixed(2)),
          dy: Number((next.y - prior.y).toFixed(2)),
          dw: Number((next.width - prior.width).toFixed(2)),
          dh: Number((next.height - prior.height).toFixed(2)),
        }
      }
      const entry = { alert: measured, before, after, shifts }
      const store = (metrics.voiceAlert[kind] ?? {}) as Record<string, unknown>
      store[String(width)] = entry
      metrics.voiceAlert[kind] = store
      await flushMetrics()
      expectAlertSurface(`${kind} ${String(width)}`, measured, expectedText, before, after)
      if (kind === 'long') {
        expect(measured.text?.length, `long ${String(width)}: capped at 240 UTF-16 units`).toBe(240)
        expect(measured.text, `long ${String(width)}: tail dropped`).not.toContain(LONG_ERROR_TAIL)
      }
      if (kind === 'permission') {
        const baseline = before
        const baselineCard = baseline.card!
        const afterCard = after.card!
        if (width === 1280) {
          // On the wide row the alert only makes room for itself: the card and trailing controls stay put.
          expect(Math.abs(afterCard.y - baselineCard.y), 'permission 1280: composer card top stays put').toBeLessThanOrEqual(0.5)
          expect(Math.abs(afterCard.height - baselineCard.height), 'permission 1280: composer card height stays put').toBeLessThanOrEqual(0.5)
          expect(Math.abs(after.send!.x - baseline.send!.x), 'permission 1280: send stays put').toBeLessThanOrEqual(0.5)
          expect(Math.abs(after.attach!.x - baseline.attach!.x), 'permission 1280: attach stays put').toBeLessThanOrEqual(0.5)
          expect(
            Math.abs((baseline.live!.x - after.live!.x) - (measured.rect.width + 4)),
            'permission 1280: model, microphone, and Live shift left by exactly the alert and gap width',
          ).toBeLessThanOrEqual(1)
        } else {
          // On the narrow row the composer wraps: the card keeps its width and center, growing for the extra row.
          expect(Math.abs(afterCard.x - baselineCard.x), 'permission 420: composer card left stays put').toBeLessThanOrEqual(0.5)
          expect(Math.abs(afterCard.width - baselineCard.width), 'permission 420: composer card width stays put').toBeLessThanOrEqual(0.5)
          expect(
            Math.abs((afterCard.y + afterCard.height / 2) - (baselineCard.y + baselineCard.height / 2)),
            'permission 420: composer card center stays put',
          ).toBeLessThanOrEqual(0.5)
          expect(afterCard.height - baselineCard.height, 'permission 420: composer grows for the wrapped alert row').toBeGreaterThanOrEqual(0)
          expect(afterCard.height - baselineCard.height, 'permission 420: composer growth stays bounded').toBeLessThanOrEqual(48)
        }
      }
      await shot(`round113-voice-alert-${kind}-${String(width)}.png`)
      await shot(`round113-voice-alert-${kind}-${String(width)}-composer.png`, page.locator('[data-composer-card]'))
      await flushMetrics()
    }
  }
  await setMediaMode(page, 'permission')
  await page.setViewportSize({ width: 1280, height: 900 })
  await settle(page)
  await captureAlert('permission', PERMISSION_TEXT, [1280, 420])
  await page.setViewportSize({ width: 1280, height: 900 })
  await settle(page)
  await captureAlert('long', LONG_ERROR_VISIBLE, [1280, 420])
  await page.setViewportSize({ width: 1280, height: 900 })
  await settle(page)

  // 4. Voice plugin manager list and detail pages, reachable through Settings > Tools > Plugins.
  await openSettings(page, 'en')
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
  await settings.getByRole('button', { name: 'Tools', exact: true }).click()
  await settings.getByRole('button', { name: 'Plugins Open', exact: true }).click()
  await settings.waitFor({ state: 'hidden' })
  const panel = page.locator('[data-plugin-panel]')
  await panel.waitFor({ timeout: 10_000 })
  await panel.getByRole('heading', { name: 'Plugins', exact: true }).waitFor({ timeout: 10_000 })
  const voiceCard = panel.locator('[data-plugin-package="@hackdevcode/dsh-experimental-voice-input-bundle"]')
  await voiceCard.waitFor({ timeout: 15_000 })
  await settle(page)
  const listMetrics = await panel.evaluate((element) => {
    const node = element as HTMLElement
    const box = node.getBoundingClientRect()
    const card = node.querySelector('[data-plugin-package="@hackdevcode/dsh-experimental-voice-input-bundle"]') as HTMLElement | null
    const cardBox = card?.getBoundingClientRect()
    return {
      panelRect: { x: box.x, y: box.y, width: box.width, height: box.height },
      panelScrollWidth: node.scrollWidth,
      panelClientWidth: node.clientWidth,
      cardRect: cardBox === undefined ? null : { x: cardBox.x, y: cardBox.y, width: cardBox.width, height: cardBox.height },
      cardText: card?.textContent ?? null,
      switchChecked: card?.querySelector('[role="switch"]')?.getAttribute('aria-checked') ?? null,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      documentScrollWidth: document.documentElement.scrollWidth,
      documentClientWidth: document.documentElement.clientWidth,
    }
  })
  metrics.plugin.list = listMetrics
  expect(listMetrics.panelRect.width, 'plugin manager: panel width').toBeGreaterThan(200)
  expect(listMetrics.cardRect, 'plugin manager: voice bundle card rendered').not.toBeNull()
  expect(listMetrics.switchChecked, 'plugin manager: voice bundle enabled').toBe('true')
  expect(listMetrics.documentScrollWidth, 'plugin manager: no horizontal page overflow').toBeLessThanOrEqual(listMetrics.documentClientWidth + 1)
  expect(listMetrics.panelScrollWidth, 'plugin manager: panel does not overflow horizontally').toBeLessThanOrEqual(listMetrics.panelClientWidth + 1)
  await shot('round113-plugin-manager-1280.png')
  await flushMetrics()

  // The device preview calls getUserMedia again; while the long-error mode is armed it shows the raw preview failure.
  await voiceCard.getByRole('button', { name: 'View Voice input', exact: true }).click()
  const detail = panel.locator('[data-plugin-detail="@hackdevcode/dsh-experimental-voice-input-bundle"]')
  await detail.waitFor({ timeout: 15_000 })
  await detail.getByText(/Speech recognition failed/).waitFor({ timeout: 15_000 })
  await settle(page)
  const historyErrorDetail = await detail.evaluate((element) => {
    const node = element as HTMLElement
    const box = node.getBoundingClientRect()
    return {
      rect: { x: box.x, y: box.y, width: box.width, height: box.height },
      alerts: [...node.querySelectorAll('[role="alert"]')].map(alert => alert.textContent),
      panelScrollWidth: node.scrollWidth,
      panelClientWidth: node.clientWidth,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      documentScrollWidth: document.documentElement.scrollWidth,
      documentClientWidth: document.documentElement.clientWidth,
    }
  })
  metrics.plugin.detailWithRawPreviewError = historyErrorDetail
  expect(historyErrorDetail.documentScrollWidth, 'voice plugin detail with preview error: no horizontal page overflow')
    .toBeLessThanOrEqual(historyErrorDetail.documentClientWidth + 1)
  expect(historyErrorDetail.alerts.length, 'voice plugin detail with preview error: alert is visible').toBeGreaterThan(0)
  for (const alert of historyErrorDetail.alerts) {
    expect(alert, 'bounded device-preview alert never exposes the raw error tail').not.toContain(LONG_ERROR_TAIL)
    expect(alert.length, 'bounded device-preview alert stays within 240 code units').toBeLessThanOrEqual(240)
  }
  await shot('round113-voice-plugin-detail-device-error-1280.png')
  await flushMetrics()

  // A granted fake microphone previews cleanly, so the settings controls screenshot has no failure text.
  await panel.getByRole('button', { name: 'Back to plugins' }).click()
  await panel.getByRole('heading', { name: 'Plugins', exact: true }).waitFor({ timeout: 10_000 })
  await setMediaMode(page, 'allow')
  await voiceCard.getByRole('button', { name: 'View Voice input', exact: true }).click()
  await detail.waitFor({ timeout: 15_000 })
  await detail.getByRole('img', { name: 'Microphone input level', exact: true }).waitFor({ timeout: 15_000 })
  await settle(page)
  const detailMetrics = await detail.evaluate((element) => {
    const node = element as HTMLElement
    const box = node.getBoundingClientRect()
    return {
      rect: { x: box.x, y: box.y, width: box.width, height: box.height },
      alerts: [...node.querySelectorAll('[role="alert"]')].map(alert => alert.textContent),
      deviceSelectText: node.querySelector('select')?.selectedOptions[0]?.textContent ?? null,
      panelScrollWidth: node.scrollWidth,
      panelClientWidth: node.clientWidth,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      documentScrollWidth: document.documentElement.scrollWidth,
      documentClientWidth: document.documentElement.clientWidth,
    }
  })
  metrics.plugin.detail = detailMetrics
  expect(detailMetrics.rect.width, 'voice plugin detail: width').toBeGreaterThan(200)
  expect(detailMetrics.alerts, 'voice plugin detail: no device preview alert while the microphone is granted').toEqual([])
  expect(detailMetrics.deviceSelectText, 'voice plugin detail: input device select rendered').toBeTruthy()
  expect(detailMetrics.documentScrollWidth, 'voice plugin detail: no horizontal page overflow').toBeLessThanOrEqual(detailMetrics.documentClientWidth + 1)
  await shot('round113-voice-plugin-detail-1280.png')
  await flushMetrics()

  expect(recognize).not.toHaveBeenCalled()
  expect(tripwire.warnings).toEqual([])
  expect(tripwire.pageErrors).toEqual([])
}, 180_000)
