// Real-composition acceptance for cloud dictation. The scaffold boots the shipped Web Loader tree with the voice
// bundle and one loopback double playing an OpenAI-compatible `/audio/transcriptions` service. The real Settings-backed
// speech service, OpenAI-compatible cloud recognizer, credential reference, Remote and browser UI run end to end.
import { createServer, type Server } from 'node:http'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed, onTestFinished } from 'vitest'
import { captureStableAria, compareOrRefreshGolden, launchWebScaffold, watchConsole, webSnapshotMode, type WebScaffold } from './scaffold.ts'
import { connectFreshWorkspace, saveFailureShot } from './support.ts'

const OVERLAY_TEMPLATE = fileURLToPath(new URL('./fixtures/voice-input-cloud/cordis.patch.yml', import.meta.url))
const BUNDLE = fileURLToPath(new URL('../../../packages/experimental/voice-input-bundle', import.meta.url))
const RECORDING_EXPECTED = fileURLToPath(new URL('./expected/voice-input-cloud/recording.expected.md', import.meta.url))
const MODE = webSnapshotMode()
const ENV_REF = 'DSH_WEB_E2E_CLOUD_SPEECH_KEY'
const CLOUD_KEY = 'sk-cloud-speech-e2e'
const TEXT = 'Open get hub and summarize the latest pull request'
const EXPECTED_TEXT = 'Open GitHub and summarize the latest pull request'

/** One recognition request as the double received it. */
interface RecognitionRequest {
  readonly authorization: string | undefined
  readonly fields: readonly string[]
  readonly header: string
  readonly bytes: number
}

/** Loopback OpenAI-compatible transcription double; `rejectNext` makes the next request reject the key. */
async function mockServices() {
  const recognitions: RecognitionRequest[] = []
  const control = { rejectNext: false }
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => { chunks.push(chunk) })
    req.on('end', () => {
      void (async () => {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        if (req.method !== 'POST' || url.pathname !== '/v1/audio/transcriptions') { res.writeHead(404).end(); return }
        const body = Buffer.concat(chunks)
        const form = await new Response(body, { headers: { 'content-type': req.headers['content-type'] ?? '' } }).formData()
        const file = form.get('file')
        const audio = file instanceof File ? Buffer.from(await file.arrayBuffer()) : Buffer.alloc(0)
        const authorization = req.headers.authorization
        recognitions.push({
          authorization: typeof authorization === 'string' ? authorization : undefined,
          fields: [...form.keys()],
          header: audio.toString('ascii', 0, 4),
          bytes: audio.length,
        })
        res.writeHead(control.rejectNext ? 401 : 200, { 'content-type': 'application/json' })
        if (control.rejectNext) {
          control.rejectNext = false
          res.end(JSON.stringify({ error: { message: 'Incorrect API key', type: 'invalid_request_error', code: 'invalid_api_key' } }))
        } else res.end(JSON.stringify({ text: TEXT, duration: 0.3 }))
      })().catch((_mockFailure: unknown) => {
        // A malformed mock request answers with a server error so the UI surfaces a recognition failure instead of hanging.
        if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'Malformed mock request' } }))
      })
    })
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('cloud dictation: missing mock listener')
  const origin = `http://127.0.0.1:${String(address.port)}`
  return {
    origin, recognitions, control,
    close: () => new Promise<void>((resolve) => { server.close(() => { resolve() }); server.closeAllConnections() }),
  }
}

describe.skipIf(MODE === 'record')('web e2e: cloud dictation through an OpenAI-compatible provider', () => {
  let root: string | undefined
  let scaffold: WebScaffold
  let browser: Browser
  let services: Awaited<ReturnType<typeof mockServices>>
  let previousKey: string | undefined
  beforeAll(async () => {
    previousKey = process.env[ENV_REF]
    process.env[ENV_REF] = CLOUD_KEY
    services = await mockServices()
    root = await mkdtemp(join(tmpdir(), 'dsh-web-voice-cloud-'))
    const overlay = join(root, 'voice-cloud.overlay.yml')
    await writeFile(overlay, (await readFile(OVERLAY_TEMPLATE, 'utf8')).replaceAll('{{origin}}', services.origin))
    scaffold = await launchWebScaffold({ profile: { packages: [{ dir: BUNDLE, enabled: true }] }, extraOverlayPath: overlay })
    browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] })
  })
  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
    await services?.close()
    if (root !== undefined) await rm(root, { recursive: true, force: true })
    if (previousKey === undefined) delete process.env.DSH_WEB_E2E_CLOUD_SPEECH_KEY
    else process.env[ENV_REF] = previousKey
  })

  it('dictates through the configured cloud provider and reports a rejected API key', async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: 'en-US' })
    onTestFinished(() => context.close())
    const page = await context.newPage()
    const tripwire = watchConsole(page)
    onTestFailed(() => saveFailureShot(page, 'web-e2e-voice-input-cloud'))
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await connectFreshWorkspace(page, scaffold.workspaceCwd)
    const input = page.locator('[data-composer-input]')

    const mic = page.getByRole('button', { name: 'Start recording', exact: true })
    await mic.waitFor({ timeout: 30_000 })
    await mic.hover()
    await page.getByRole('tooltip', { name: 'Dictate · cloud recognition', exact: true }).waitFor()
    await mic.click()
    const stop = page.getByRole('button', { name: 'Stop and transcribe', exact: true })
    await stop.waitFor()
    await compareOrRefreshGolden(RECORDING_EXPECTED, await captureStableAria(page, '[data-composer-card]', scaffold.workspaceCwd), MODE)
    // Controlled fake microphone audio occupies this recording interval; it is not a readiness wait.
    await page.waitForTimeout(300)
    await stop.click()
    await expect.poll(() => input.innerText(), { timeout: 30_000 }).toBe(EXPECTED_TEXT)
    expect(services.recognitions).toHaveLength(1)
    const [first] = services.recognitions
    // The credential reference authenticates the request, and the recording travels unchanged as the `file` field.
    expect(first).toMatchObject({ authorization: `Bearer ${CLOUD_KEY}`, fields: ['file', 'model', 'response_format'], header: 'RIFF' })
    expect(first!.bytes).toBeGreaterThan(44)

    services.control.rejectNext = true
    await mic.click()
    await stop.waitFor()
    await page.waitForTimeout(300)
    await stop.click()
    await page.getByText('The speech provider API key was rejected. Check it in Settings -> Models.', { exact: true }).waitFor({ timeout: 30_000 })
    expect(services.recognitions).toHaveLength(2)
    expect(services.recognitions[1]!.authorization).toBe(`Bearer ${CLOUD_KEY}`)
    expect(await input.innerText()).toBe(EXPECTED_TEXT)
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await page.getByRole('button', { name: 'Start recording', exact: true }).waitFor({ timeout: 10_000 })
    expect(tripwire.pageErrors).toEqual([])
  }, 120_000)
})
