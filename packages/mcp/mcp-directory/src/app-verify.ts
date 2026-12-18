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
import type { Interface } from 'node:readline'
import type { AppCheck, AppProfile } from './app-probe.ts'
import { McpDirectoryError } from './errors.ts'

/** One tool result as the server returned it. */
interface ToolResult {
  content: { type: string; text?: string; data?: string }[]
  isError?: boolean
}

/** Credential-shaped ambient variables that must not leak into verified child servers. */
const SENSITIVE_ENV = /KEY|PASSWORD|SECRET|TOKEN/iu

/**
 * Scrubbed parent environment matching mcp-client's spawn base, plus `ELECTRON_RUN_AS_NODE=1` so Desktop's Electron
 * executable runs `server.mjs` as plain Node.
 * @param base - parent environment; `process.env` when unset.
 * @returns child environment for {@link StdioMcp}.
 */
export function scrubbedVerifyEnv(base: Readonly<Record<string, string | undefined>> = process.env): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined) continue
    const upper = key.toUpperCase()
    if (upper === 'ELECTRON_RUN_AS_NODE' || upper.startsWith('DSH_') || SENSITIVE_ENV.test(key)) continue
    env[key] = value
  }
  env['ELECTRON_RUN_AS_NODE'] = '1'
  return env
}

/** Stop a child process and its descendants when graceful shutdown times out. */
function stopChildTree(child: ChildProcessWithoutNullStreams): void {
  const pid = child.pid
  if (pid === undefined) {
    child.kill()
    return
  }
  if (process.platform === 'win32') {
    spawn('taskkill', ['/T', '/F', '/PID', String(pid)], { windowsHide: true, stdio: 'ignore' }).on('error', () => {})
    return
  }
  child.kill('SIGKILL')
}

/** A connection to one server over standard input and output. */
export class StdioMcp {
  private readonly child: ChildProcessWithoutNullStreams
  private readonly lines: Interface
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
    this.child = spawn(command, [...args], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: scrubbedVerifyEnv(),
    })
    this.child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      if (this.stderr.length < 20_000) this.stderr += chunk
    })
    this.lines = createInterface({ input: this.child.stdout })
    this.lines.on('line', (line) => {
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
      if (message.error !== undefined) waiter.reject(new McpDirectoryError(message.error.message, 'MCP_DIRECTORY_VERIFY_FAILED'))
      else waiter.resolve(message.result)
    })
    const end = (why: string) => {
      if (this.exited !== undefined) return
      this.exited = why
      this.lines.close()
      const tail = this.stderr.trim().slice(0, 600)
      const detail = `the server stopped (${why})${tail === '' ? '' : `: ${tail}`}`
      for (const waiter of this.waiting.values()) waiter.reject(new McpDirectoryError(detail, 'MCP_DIRECTORY_VERIFY_FAILED'))
      this.waiting.clear()
    }
    this.child.on('error', (error) => { end(error.message) })
    // Listen on 'close' rather than 'exit' so final stdout lines and stderr diagnostics finish draining first.
    this.child.on('close', (code, signal) => { end(signal ?? `exit code ${String(code)}`) })
    this.child.stdin.on('error', () => {})
  }

  /**
   * Send one JSON-RPC notification without expecting an answer.
   * @param method - the MCP notification method.
   * @param params - optional parameters.
   */
  notify(method: string, params?: unknown): void {
    if (this.exited !== undefined || !this.child.stdin.writable) return
    const payload = params === undefined ? { jsonrpc: '2.0', method } : { jsonrpc: '2.0', method, params }
    this.child.stdin.write(`${JSON.stringify(payload)}\n`)
  }

  /**
   * Send one request and wait for its answer.
   * @param method - the MCP method.
   * @param params - its parameters.
   * @param timeoutMs - how long to wait.
   * @returns the result.
   */
  request(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    if (this.exited !== undefined) {
      return Promise.reject(new McpDirectoryError(`the server stopped (${this.exited})`, 'MCP_DIRECTORY_VERIFY_FAILED'))
    }
    if (!this.child.stdin.writable) {
      return Promise.reject(new McpDirectoryError('the server input stream is closed', 'MCP_DIRECTORY_VERIFY_FAILED'))
    }
    const id = this.next++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id)
        reject(new McpDirectoryError(`${method} did not answer within ${String(Math.round(timeoutMs / 1000))} s`, 'MCP_DIRECTORY_TIMEOUT'))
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
    this.lines.close()
    this.child.stdin.end()
    setTimeout(() => {
      if (this.exited === undefined) stopChildTree(this.child)
    }, 2_000).unref()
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

/** Force-stop any instance opened for verification and return a short verified disposition suffix. */
async function forceStopForVerify(server: StdioMcp): Promise<string> {
  try {
    const forced = await server.call('close', { force: true }, 45_000)
    if (forced.isError) return ` Force-stop also failed: ${forced.text.slice(0, 120)}`
    if (/not started by launch/u.test(forced.text)) return ' No verification-launched process remained to stop.'
    return ' The instance opened for this check was stopped.'
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    return ` Force-stop could not be confirmed: ${detail.slice(0, 120)}`
  }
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
      server.notify('notifications/initialized', {})
      const tools = await server.request('tools/list', {}, 15_000) as { tools: { name: string }[] }
      return `${init.serverInfo?.name ?? 'server'} offers ${String(tools.tools.length)} tools: ${tools.tools.map(tool => tool.name).join(', ')}`
    })
    if (!started) return { ...profile, checks }
    await check('info', async () => {
      const info = await server.call('info', {}, 30_000)
      if (info.isError) throw new McpDirectoryError(info.text, 'MCP_DIRECTORY_VERIFY_FAILED')
      return `${String(info.text.split('\n').length)} lines`
    })
    if (profile.clis.length > 0) {
      await check('cli', async () => {
        const result = await server.call('cli', { args: ['--version'], timeout_ms: 20_000 }, 40_000)
        if (/exit code: (?:null|stopped)/u.test(result.text)) {
          throw new McpDirectoryError(result.text.slice(0, 300), 'MCP_DIRECTORY_VERIFY_FAILED')
        }
        if (result.isError) {
          // Tools such as 7z, john, aircrack-ng, arping and The Sleuth Kit's blk* have no --version flag; fall back to
          // their probed help flag. Many of those also reject that flag ("invalid option") yet print their usage, which
          // still proves the command line runs; only an answer without any usage text fails the check.
          const helpFlag = profile.clis[0]?.helpFlag ?? '--help'
          const fallback = await server.call('cli', { args: [helpFlag], timeout_ms: 20_000 }, 40_000)
          const nonEmpty = fallback.text.split('\n').slice(2).filter(line => line.trim() !== '')
          const looksLikeUsage = nonEmpty.length >= 3 && /\busage\b|\boptions?\b|\bcommands?\b|\bsyntax\b/iu.test(fallback.text)
          if (/exit code: (?:null|stopped)/u.test(fallback.text) || (fallback.isError && !looksLikeUsage)) {
            throw new McpDirectoryError(fallback.text.slice(0, 300), 'MCP_DIRECTORY_VERIFY_FAILED')
          }
          const usage = nonEmpty.find(line => /\busage\b/iu.test(line))
          return usage === undefined ? fallback.text.split('\n').slice(2, 4).join(' ').trim() || 'ran' : `prints its usage: ${usage.trim().slice(0, 160)}`
        }
        return result.text.split('\n').slice(2, 4).join(' ').trim() || 'ran'
      })
    }
    // A command-line program has no window to map; its server does not offer the window tools.
    if (options.map && profile.mode !== 'cli') {
      const launched = await check('launch', async () => {
        const result = await server.call('launch', { wait_seconds: 25 }, 60_000)
        if (result.isError || /no window of the app appeared/u.test(result.text)) {
          throw new McpDirectoryError(result.text, 'MCP_DIRECTORY_VERIFY_FAILED')
        }
        return result.text.split('\n').slice(0, 3).join(' ')
      })
      if (!launched) {
        // Launch may still have spawned processes whose window never appeared (e.g. headless/XWayland browser); clean them up.
        await server.call('close', { force: true }, 20_000).catch(() => undefined)
      } else {
        await check('windows', async () => {
          const result = await server.call('windows', {}, 45_000)
          if (result.isError) throw new McpDirectoryError(result.text, 'MCP_DIRECTORY_VERIFY_FAILED')
          return result.text.split('\n')[0] ?? ''
        })
        let tree = ''
        const read = await check('ui_tree', async () => {
          const result = await server.call('ui_tree', { depth: 25, max: 300 }, 90_000)
          if (result.isError) throw new McpDirectoryError(result.text, 'MCP_DIRECTORY_VERIFY_FAILED')
          tree = result.text
          const controlCount = result.text.split('\n').slice(1).filter(line => !line.startsWith('[more controls exist')).length
          return `${String(controlCount)} controls`
        })
        if (read) {
          const [title = '', ...rest] = tree.split('\n')
          const controls = rest.filter(line => !line.startsWith('[more controls exist'))
          profile = { ...profile, gui: { window: title.replace(/^Window "|":$/gu, ''), controls: controls.slice(0, 250) } }
        }
        await check('close', async () => {
          const count = async () => {
            const listed = await server.call('windows', {}, 45_000)
            if (listed.isError) throw new McpDirectoryError(listed.text, 'MCP_DIRECTORY_VERIFY_FAILED')
            return listed.text.split('\n').filter(line => line.startsWith('- ')).length
          }
          const before = await count()
          const result = await server.call('close', {}, 45_000)
          if (result.isError) {
            // No graceful close on this desktop: stop the instance opened for this check and report verified status.
            const stopped = await forceStopForVerify(server)
            throw new McpDirectoryError(`${result.text}${stopped}`, 'MCP_DIRECTORY_VERIFY_FAILED')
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
          const stopped = await forceStopForVerify(server)
          throw new McpDirectoryError(`${result.text} The window was still open 10 seconds later.${stopped}`, 'MCP_DIRECTORY_TIMEOUT')
        })
      }
    }
  } finally {
    server.close()
  }
  return { ...profile, checks }
}
