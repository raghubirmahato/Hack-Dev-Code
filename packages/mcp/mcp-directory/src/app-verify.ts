/**
 * App Control verification: the first run of a connected app's MCP server, made before the app is offered to agents.
 * It starts the server the way mcp-client will, speaks MCP to it, and calls its tools: the summary, the command line
 * with `--version`, and, when the person asked for the app to be mapped, its launch, window and control tools. What
 * worked and what did not goes into the profile, and the controls of its main window become the profile's window map.
 * @module @hackdevcode/dsh-mcp-directory/app-verify
 */

import { spawn } from 'node:child_process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import type { AppCheck, AppProfile } from './app-probe.ts'

/** One tool result as the server returned it. */
interface ToolResult {
  content: { type: string; text?: string; data?: string }[]
  isError?: boolean
}

/** A connection to one server over standard input and output. */
export class StdioMcp {
  private readonly child: ChildProcessWithoutNullStreams
  private readonly waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
  private next = 1
  private stderr = ''
  private exited: string | undefined

  /**
   * Start a server.
   * @param command - the program, usually this Node.
   * @param args - its arguments, usually the server file.
   */
  constructor(command: string, args: readonly string[]) {
    this.child = spawn(command, [...args], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    this.child.stderr.setEncoding('utf8').on('data', (chunk: string) => { if (this.stderr.length < 20_000) this.stderr += chunk })
    createInterface({ input: this.child.stdout }).on('line', (line) => {
      let message: { id?: number; result?: unknown; error?: { message: string } }
      try {
        message = JSON.parse(line) as typeof message
      } catch (error) {
        // A server writes only JSON-RPC lines; anything else is a stray print the protocol ignores.
        void error
        return
      }
      const waiter = message.id === undefined ? undefined : this.waiting.get(message.id)
      if (waiter === undefined || message.id === undefined) return
      this.waiting.delete(message.id)
      if (message.error !== undefined) waiter.reject(new Error(message.error.message))
      else waiter.resolve(message.result)
    })
    const end = (why: string) => {
      this.exited = why
      for (const waiter of this.waiting.values()) waiter.reject(new Error(`the server stopped (${why})${this.stderr === '' ? '' : `: ${this.stderr.trim().slice(0, 600)}`}`))
      this.waiting.clear()
    }
    this.child.on('error', (error) => { end(error.message) })
    this.child.on('exit', (code, signal) => { end(signal ?? `exit code ${String(code)}`) })
    this.child.stdin.on('error', () => {})
  }

  /**
   * Send one request and wait for its answer.
   * @param method - the MCP method.
   * @param params - its parameters.
   * @param timeoutMs - how long to wait.
   * @returns the result.
   */
  request(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    if (this.exited !== undefined) return Promise.reject(new Error(`the server stopped (${this.exited})`))
    const id = this.next++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id)
        reject(new Error(`${method} did not answer within ${String(Math.round(timeoutMs / 1000))} s`))
      }, timeoutMs)
      this.waiting.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value) },
        reject: (error) => { clearTimeout(timer); reject(error) },
      })
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  }

  /**
   * Call one tool.
   * @param name - the tool.
   * @param args - its arguments.
   * @param timeoutMs - how long to wait.
   * @returns the text it returned and whether it reported an error.
   */
  async call(name: string, args: Record<string, unknown>, timeoutMs: number): Promise<{ text: string; isError: boolean; images: number }> {
    const result = await this.request('tools/call', { name, arguments: args }, timeoutMs) as ToolResult
    return {
      text: result.content.filter(part => part.type === 'text').map(part => part.text ?? '').join('\n'),
      isError: result.isError === true,
      images: result.content.filter(part => part.type === 'image').length,
    }
  }

  /** Stop the server. */
  close(): void {
    this.child.stdin.end()
    setTimeout(() => { if (this.exited === undefined) this.child.kill() }, 2_000).unref()
  }
}

/** Options of {@link verifyApp}. */
export interface VerifyOptions {
  /** The server file. */
  server: string
  /** Program that runs it: this Node when unset. */
  node?: string | undefined
  /** Open the app once to map its main window, and close it again. */
  map: boolean
}

/**
 * Run a connected app's server once and call its tools.
 * @param profile - the probed profile; its checks and window map are filled in.
 * @param options - the server and whether to map the window.
 * @returns the profile with its checks.
 */
export async function verifyApp(profile: AppProfile, options: VerifyOptions): Promise<AppProfile> {
  const checks: AppCheck[] = []
  const server = new StdioMcp(options.node ?? process.execPath, [options.server])
  const check = async (name: string, step: () => Promise<string>): Promise<boolean> => {
    try {
      checks.push({ name, ok: true, detail: (await step()).slice(0, 300) })
      return true
    } catch (error) {
      checks.push({ name, ok: false, detail: (error instanceof Error ? error.message : String(error)).slice(0, 300) })
      return false
    }
  }
  try {
    const started = await check('start', async () => {
      const init = await server.request('initialize', {
        protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'hack-dev-code-app-control', version: '1' },
      }, 15_000) as { serverInfo?: { name?: string } }
      const tools = await server.request('tools/list', {}, 15_000) as { tools: { name: string }[] }
      return `${init.serverInfo?.name ?? 'server'} offers ${String(tools.tools.length)} tools: ${tools.tools.map(tool => tool.name).join(', ')}`
    })
    if (!started) return { ...profile, checks }
    await check('info', async () => {
      const info = await server.call('info', {}, 30_000)
      if (info.isError) throw new Error(info.text)
      return `${String(info.text.split('\n').length)} lines`
    })
    if (profile.clis.length > 0) {
      await check('cli', async () => {
        const result = await server.call('cli', { args: ['--version'], timeout_ms: 20_000 }, 40_000)
        // Some command lines have no --version; an answer that is not a crash still shows the command line runs.
        if (/exit code: (?:null|stopped)/u.test(result.text)) throw new Error(result.text.slice(0, 300))
        return result.text.split('\n').slice(2, 4).join(' ').trim() || 'ran'
      })
    }
    if (options.map) {
      const launched = await check('launch', async () => {
        const result = await server.call('launch', { wait_seconds: 25 }, 60_000)
        if (result.isError || /no window of the app appeared/u.test(result.text)) throw new Error(result.text)
        return result.text.split('\n').slice(0, 3).join(' ')
      })
      if (launched) {
        await check('windows', async () => {
          const result = await server.call('windows', {}, 45_000)
          if (result.isError) throw new Error(result.text)
          return result.text.split('\n')[0] ?? ''
        })
        let tree = ''
        const read = await check('ui_tree', async () => {
          const result = await server.call('ui_tree', { depth: 25, max: 300 }, 90_000)
          if (result.isError) throw new Error(result.text)
          tree = result.text
          return `${String(result.text.split('\n').length - 1)} controls`
        })
        if (read) {
          const [title = '', ...controls] = tree.split('\n')
          profile = { ...profile, gui: { window: title.replace(/^Window "|":$/gu, ''), controls: controls.slice(0, 250) } }
        }
        await check('close', async () => {
          const count = async () => {
            const listed = await server.call('windows', {}, 45_000)
            return listed.isError ? 0 : listed.text.split('\n').filter(line => line.startsWith('- ')).length
          }
          const before = await count()
          const result = await server.call('close', {}, 45_000)
          if (result.isError) {
            // No graceful close on this desktop: the instance opened for this check holds nothing, so stop it rather
            // than leave it open, and report the check as failed so agents know to quit it from its menu or force it.
            await server.call('close', { force: true }, 45_000)
            throw new Error(`${result.text} The instance opened for this check was stopped.`)
          }
          // An instance the person opened themselves is left alone, so there is nothing to wait for.
          if (/not started by launch/u.test(result.text)) return result.text
          // The close must take effect: a reply alone does not show that the window went away.
          const deadline = Date.now() + 10_000
          let after = before
          while (Date.now() < deadline) {
            after = await count()
            if (after < before) return result.text
            await new Promise(resolve => setTimeout(resolve, 500))
          }
          throw new Error(`${result.text} The window was still open ${String(10)} seconds later.`)
        })
      }
    }
  } finally {
    server.close()
  }
  return { ...profile, checks }
}
