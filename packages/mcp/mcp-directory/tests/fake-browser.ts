/** A stand-in for a Chromium browser started on a website session's profile: it answers DevTools' version request. */

import { writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import { join } from 'node:path'
import { onTestFinished } from 'vitest'
import type { BrowserLauncher, LaunchedBrowser } from '../src/index.ts'

/** A fake browser and the launcher that "starts" it. */
export interface FakeBrowser {
  /** Starts the fake: answers DevTools on a port and writes that port into the profile, as Chromium does. */
  launcher: BrowserLauncher
  /** Every launch, in order. */
  launches: { path: string; args: readonly string[]; logFile: string }[]
  /** Stop answering, as when the person closes the browser. */
  quit(): Promise<void>
  /** Whether it is answering now. */
  up(): boolean
}

/**
 * Make a fake browser. Each launch answers on a fresh port, like a real browser started with port 0.
 * @param behaviour - `answer` starts DevTools; `exit` ends at once without them (another instance took the window);
 * `relaunch` exits cleanly first and then starts DevTools, as Chrome does on Windows when it restarts de-elevated;
 * `hang` neither answers nor exits.
 * @returns the fake.
 */
export function fakeBrowser(behaviour: 'answer' | 'exit' | 'hang' | 'relaunch' = 'answer'): FakeBrowser {
  let server: Server | undefined
  const launches: FakeBrowser['launches'] = []
  const quit = async (): Promise<void> => {
    const current = server
    server = undefined
    if (current === undefined) return
    current.closeAllConnections()
    await new Promise<void>((resolve) => { current.close(() => { resolve() }) })
  }
  onTestFinished(quit)
  const launcher: BrowserLauncher = (path, args, logFile): LaunchedBrowser => {
    launches.push({ path, args, logFile })
    const profile = args.find(arg => arg.startsWith('--user-data-dir='))?.slice('--user-data-dir='.length) ?? ''
    if (behaviour === 'exit') return { exited: writeFile(logFile, 'Opening in existing browser session.\n').then(() => ({ code: 0 })) }
    if (behaviour === 'hang') return { exited: new Promise(() => {}) }
    const start = (): void => {
      const next = createServer((req, res) => {
        const port = (next.address() as { port: number }).port
        res.writeHead(req.url === '/json/version' ? 200 : 404, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ Browser: 'Chrome/142.0.0.0', webSocketDebuggerUrl: `ws://127.0.0.1:${String(port)}/devtools/browser/fake` }))
      })
      void quit().then(() => {
        server = next
        next.listen(0, '127.0.0.1', () => {
          const port = (next.address() as { port: number }).port
          void writeFile(join(profile, 'DevToolsActivePort'), `${String(port)}\n/devtools/browser/fake\n`)
        })
      })
    }
    if (behaviour === 'relaunch') {
      setTimeout(start, 250)
      return { exited: Promise.resolve({ code: 0 }) }
    }
    start()
    return { exited: new Promise(() => {}) }
  }
  return { launcher, launches, quit, up: () => server?.listening === true }
}
