/** The patched server as a process of its own, for tests with a real browser. */
import { spawn, type ChildProcess } from 'node:child_process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { chromeArgs } from '../src/index.ts'

interface ToolResult { content: Array<{ text?: string }>; isError?: boolean }

/** One patched server, spoken to as the MCP client does. */
export class Tools {
  private next = 1
  private readonly waiting = new Map<number, (result: ToolResult) => void>()
  private constructor(private readonly child: ChildProcess) {
    createInterface({ input: child.stdout! }).on('line', (line) => {
      const { id, result } = JSON.parse(line) as { id?: number; result: ToolResult }
      if (id !== undefined) this.waiting.get(id)?.(result)
    })
  }

  static async start(endpoint: string, folder: string): Promise<Tools> {
    const cli = fileURLToPath(import.meta.resolve('chrome-devtools-mcp/build/src/bin/chrome-devtools-mcp.js'))
    const args = [cli, ...chromeArgs({ mode: 'connect' }, endpoint), '--workspace', folder]
    const tools = new Tools(spawn(process.execPath, args, { cwd: folder, stdio: ['pipe', 'pipe', 'ignore'] }))
    await tools.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
    tools.child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`)
    return tools
  }

  private request(method: string, params: object): Promise<ToolResult> {
    const id = this.next++
    return new Promise((resolve) => {
      this.waiting.set(id, resolve)
      this.child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  }

  /** The page most calls are for. */
  page = 0

  async call(name: string, args: object = {}): Promise<{ text: string; failed: boolean; ms: number }> {
    const began = Date.now()
    const { content, isError } = await this.request('tools/call', { name, arguments: { ...['click', 'take_snapshot', 'navigate_page'].includes(name) ? { pageId: this.page } : {}, ...args } })
    return { text: content.map(({ text }) => text ?? '').join('\n'), failed: isError === true, ms: Date.now() - began }
  }

  /** The uid of an element in a new snapshot. */
  async uid(name: string): Promise<string> {
    const { text } = await this.call('take_snapshot')
    const found = new RegExp(`uid=(\\S+) (?:link|button) "${name}"`, 'u').exec(text)?.[1]
    if (found === undefined) throw new Error(`no ${name} in ${text}`)
    return found
  }

  async stop(): Promise<void> {
    const ended = new Promise((resolve) => { this.child.once('exit', resolve) })
    this.child.kill()
    await ended
  }
}
