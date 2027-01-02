/** Browsers that exist only as a debugging port, for tests of the question Chrome puts to the person. */
import { createServer, type IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocket, WebSocketServer } from 'ws'
import type { RawData } from 'ws'
import { textOf } from '../src/relay.ts'

/** One command a browser received. */
export interface Command {
  readonly id: number
  readonly method: string
  readonly sessionId?: string
  readonly params?: Record<string, unknown>
}

/** A browser that answers commands, and opens a connection only when the test says so. */
export interface TestBrowser {
  readonly url: string
  readonly port: number
  /** Questions put so far. */
  asked(): number
  /** The person clicks Allow on the last question. */
  readonly allow: () => void
  /** The person clicks Cancel. */
  readonly refuse: () => void
  /** The browser ends the last question without an answer. */
  readonly hangUp: () => void
  readonly received: Command[]
  event(message: object): void
  /** Stop and go on answering. */
  hang(on: boolean): void
  /** Answer a command in the test's own way; undefined for none at all. */
  reply: (command: Command) => object | undefined
  /** End every open connection. */
  drop(): void
  readonly close: () => Promise<void>
}

/**
 * Start one.
 * @param asks - whether it waits for the person; otherwise it accepts every connection.
 * @param path - the browser's id in its address.
 * @returns the browser.
 */
export async function testBrowser(asks: boolean, path = 'browser'): Promise<TestBrowser> {
  const questions: Array<{ request: IncomingMessage; socket: Duplex; head: Buffer }> = []
  let asked = 0
  let hangs = false
  const received: Command[] = []
  const accepting = new WebSocketServer({ noServer: true })
  const http = createServer((_request, response) => {
    response.end(JSON.stringify({ webSocketDebuggerUrl: url }))
  })
  const accept = ({ request, socket, head }: typeof questions[number]): void => {
    accepting.handleUpgrade(request, socket, head, (connection) => {
      connection.on('message', (data: RawData) => {
        const command = JSON.parse(textOf(data)) as Command
        received.push(command)
        const result = browser.reply(command)
        if (!hangs && result !== undefined) connection.send(JSON.stringify({ id: command.id, result }))
      })
    })
  }
  http.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    asked++
    socket.on('error', () => {})
    if (asks) questions.push({ request, socket, head })
    else accept({ request, socket, head })
  })
  await new Promise<void>((resolve) => { http.listen(0, '127.0.0.1', resolve) })
  const { port } = http.address() as { port: number }
  const url = `ws://127.0.0.1:${String(port)}/devtools/browser/${path}`
  const last = (): typeof questions[number] => {
    const question = questions.pop()
    if (question === undefined) throw new Error('nothing was asked')
    return question
  }
  const browser: TestBrowser = {
    url, port, received,
    asked: () => asked,
    allow: () => { accept(last()) },
    refuse: () => { last().socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n') },
    hangUp: () => { last().socket.destroy() },
    event: (message) => { for (const client of accepting.clients) client.send(JSON.stringify(message)) },
    hang: (on) => { hangs = on },
    reply: ({ method }) => ({ echo: method }),
    drop: () => { for (const client of accepting.clients) client.close() },
    close: async () => {
      for (const client of accepting.clients) client.terminate()
      for (const { socket } of questions) socket.destroy()
      http.closeAllConnections()
      await new Promise<void>((resolve) => { http.close(() => { resolve() }) })
    },
  }
  return browser
}

/** One message the relay sent to a test client. */
export interface Message {
  id?: number
  method?: string
  params?: Record<string, unknown>
  result?: Record<string, unknown>
  error?: { message: string }
}

/** A client of a relay, as an MCP server is one. */
export async function testClient(url: string) {
  const socket = new WebSocket(url)
  const inbox: Message[] = []
  socket.on('message', (data: RawData) => { inbox.push(JSON.parse(textOf(data)) as Message) })
  await new Promise<void>((resolve, reject) => { socket.once('open', () => { resolve() }); socket.once('error', reject) })
  let id = 0
  const closed = new Promise<void>((resolve) => { socket.once('close', () => { resolve() }) })
  return {
    inbox,
    closed,
    isOpen: () => socket.readyState === WebSocket.OPEN,
    ask: async (method: string, params: object = {}, sessionId?: string) => {
      const mine = ++id
      socket.send(JSON.stringify({ id: mine, method, params, ...sessionId === undefined ? {} : { sessionId } }))
      for (let i = 0; i < 300; i++) {
        const answer = inbox.find(message => message.id === mine)
        if (answer !== undefined) return answer
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      throw new Error(`${method} was not answered`)
    },
    close: () => {
      socket.close()
      return closed
    },
  }
}
