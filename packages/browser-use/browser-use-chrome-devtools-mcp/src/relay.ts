/**
 * A local Chrome DevTools Protocol relay that keeps one connection to the person's own Chrome for the life of the
 * provider. Chrome 144 and later ask the person to allow every new remote-debugging connection made through
 * chrome://inspect/#remote-debugging; without the relay, each Session's MCP server opens its own connection and Chrome
 * asks again for every Session and subagent. With it, Chrome asks once, and each Session's server connects to the
 * relay instead.
 *
 * Multiple clients may connect concurrently over that single Chrome connection. Each client gets its own remapped CDP
 * message ids, its own lazily created isolated browser context for new targets, and scoped routing for responses,
 * target listings, session commands, and target/session lifecycle events so concurrent Sessions do not collide. When a
 * client leaves, the relay detaches only that client's sessions and disposes only its browser contexts; global
 * automatic attachment and target discovery are turned off only after the last client leaves.
 *
 * Only Hack Dev Code's own MCP servers may connect: the endpoint carries a random token, and a connection that carries
 * an Origin header (a web page) is refused, as Chrome's own endpoint refuses foreign origins.
 * @module @hackdevcode/dsh-browser-use-chrome-devtools-mcp/relay
 */

import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { IncomingMessage } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { WebSocket, WebSocketServer } from 'ws'
import type { RawData } from 'ws'
import { BrowserSessionError } from '@hackdevcode/dsh-browser-use-runtime'

/** Chrome release channels chrome-devtools-mcp accepts. */
export type ChromeChannel = 'stable' | 'beta' | 'dev' | 'canary'

/**
 * Chrome's default user data directory for a channel, where Chrome writes DevToolsActivePort when remote debugging is
 * allowed.
 * @param channel - release channel (default stable).
 * @param platform - Node platform name.
 * @param env - environment holding LOCALAPPDATA on Windows.
 * @param home - the person's home directory.
 * @returns the directory.
 */
export function chromeUserDataDir(
  channel: ChromeChannel = 'stable',
  platform: NodeJS.Platform = process.platform,
  env: Readonly<Record<string, string | undefined>> = process.env,
  home: string = homedir(),
): string {
  if (platform === 'win32') {
    const local = env['LOCALAPPDATA'] ?? join(home, 'AppData', 'Local')
    const folder = { stable: 'Chrome', beta: 'Chrome Beta', dev: 'Chrome Dev', canary: 'Chrome SxS' }[channel]
    return join(local, 'Google', folder, 'User Data')
  }
  if (platform === 'darwin') {
    const folder = { stable: 'Chrome', beta: 'Chrome Beta', dev: 'Chrome Dev', canary: 'Chrome Canary' }[channel]
    return join(home, 'Library', 'Application Support', 'Google', folder)
  }
  const config = env['XDG_CONFIG_HOME'] ?? join(home, '.config')
  const folder = { stable: 'google-chrome', beta: 'google-chrome-beta', dev: 'google-chrome-unstable', canary: 'google-chrome-canary' }[channel]
  return join(config, folder)
}

/**
 * The browser WebSocket endpoint Chrome publishes in DevToolsActivePort.
 * @param userDataDir - Chrome's user data directory.
 * @returns `ws://127.0.0.1:<port>/devtools/browser/<id>`.
 * @throws a model-readable error when Chrome is not running or remote debugging is off.
 */
export async function readChromeEndpoint(userDataDir: string): Promise<string> {
  let text: string
  try {
    text = await readFile(join(userDataDir, 'DevToolsActivePort'), 'utf8')
  } catch (error) {
    throw new BrowserSessionError(
      'Chrome is not running with remote debugging allowed; open chrome://inspect/#remote-debugging in Chrome and turn it on',
      'BROWSER_UNAVAILABLE',
      { cause: error },
    )
  }
  const [rawPort, path] = text.split('\n').map(line => line.trim()).filter(line => line.length > 0)
  const port = Number(rawPort)
  if (!Number.isInteger(port) || port <= 0 || port > 65_535 || path?.startsWith('/') !== true) {
    throw new BrowserSessionError(`Chrome's DevToolsActivePort is invalid: ${JSON.stringify(text)}`, 'BROWSER_UNAVAILABLE')
  }
  return `ws://127.0.0.1:${String(port)}${path}`
}

/**
 * The UTF-8 text of one WebSocket message, whichever buffer form it arrived in.
 * @param data - the message.
 * @returns its text.
 */
export function textOf(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8')
  return Buffer.from(data instanceof ArrayBuffer ? new Uint8Array(data) : data).toString('utf8')
}

/** Subset of Chrome's Target.TargetInfo inspected by the relay for context and target isolation. */
interface TargetInfo {
  targetId?: string
  browserContextId?: string
  /** The target that opened this one, such as the page a popup came from. */
  openerId?: string
  url?: string
  type?: string
  [key: string]: unknown
}

/** CDP error payload returned when a command fails or violates client isolation. */
interface CdpError {
  code: number
  message: string
  data?: unknown
}

/** One CDP message, as far as the relay reads and rewrites it. */
interface CdpMessage {
  id?: number
  method?: string
  sessionId?: string
  params?: Record<string, unknown> & {
    sessionId?: string
    targetId?: string
    browserContextId?: string
    targetInfo?: TargetInfo
    waitingForDebugger?: boolean
    autoAttach?: boolean
    discover?: boolean
  }
  result?: Record<string, unknown> & {
    sessionId?: string
    targetId?: string
    browserContextId?: string
    targetInfos?: TargetInfo[]
    browserContextIds?: string[]
  }
  error?: CdpError
}

/** Per-client state tracked by the relay over the shared upstream Chrome connection. */
interface ClientState {
  readonly socket: WebSocket
  /** Lazily created isolated browser context dedicated to this client. */
  browserContextId: string | undefined
  /** In-flight lazy browser context creation so concurrent commands share one context. */
  creatingContext: Promise<{ browserContextId?: string; error?: CdpError }> | undefined
  /** Target sessions owned by this client, detached when it leaves. */
  readonly sessions: Set<string>
  /** Browser contexts owned by this client (its isolated context plus any extra it created), disposed when it leaves. */
  readonly contexts: Set<string>
  /** Target ids owned by this client, used to scope target listings and lifecycle events. */
  readonly targets: Set<string>
  /** Inbound raw CDP messages preserved in FIFO order while opening upstream or creating a lazy context. */
  readonly queued: string[]
  /** Whether the upstream socket has opened for this client. */
  ready: boolean
  /** Whether a drain loop is currently forwarding queued messages for this client. */
  draining: boolean
  /** Whether this client enabled Target.setAutoAttach at the browser level. */
  autoAttach: boolean
  /** Whether this client enabled Target.setDiscoverTargets at the browser level. */
  discoverTargets: boolean
  /** Tabs of the person this client was given. */
  readonly offered: Set<string>
  /** Whether this client has been released and must receive no further messages or commands. */
  released: boolean
}

/** How a relay serves its clients. */
export interface RelayOptions {
  /**
   * True (the default) opens each client's new tabs in its own private browser context; false opens them in the person's
   * own profile, with its sign-ins. A tab then belongs to the client that opened it, and every client can use the tabs
   * the person opened.
   */
  readonly isolateContexts?: boolean
  /** Whether a refusal leads to asking for the endpoint once more, because another browser can take over. */
  readonly afterRefusal?: 'fail' | 'ask-again'
  /** Whether the browser the endpoint named last asks the person, so that a refused connection is their answer; true by default. */
  readonly asksPerson?: () => boolean
  /** Called when the relay closes. */
  readonly onClose?: () => void
  /** Test seam: how long a tab may take to report its page before it is left out, in milliseconds. */
  readonly tabPatienceMs?: number
}

/** One in-flight client command awaiting a response from upstream Chrome. */
interface PendingCommand {
  readonly client: ClientState
  readonly id: number
  readonly method?: string
  readonly targetId?: string
  readonly sessionId?: string
  readonly browserContextId?: string
  readonly creation?: TabCreation
  /** The session the command went to, when not the browser itself. */
  readonly on?: string
}

/** One attached target, as reported to its client. */
interface Attachment {
  readonly targetId: string
  readonly type: string
  readonly info: TargetInfo | undefined
  /** For a tab: whether Chrome reported the page in it. */
  filled: boolean
}

/** One tab a client asked Chrome to open in the person's own profile, until Chrome reports the attached tab. */
interface TabCreation {
  readonly client: ClientState
  readonly url: string
  /** When Chrome answered the command; undefined while it is unanswered. */
  answeredAt?: number
}

/** One in-flight relay-originated command awaiting a response from upstream Chrome. */
interface RelayRequest {
  readonly resolve: (message: CdpMessage) => void
  readonly reject: (error: Error) => void
}

/** First id the relay uses for its own internal commands; client ids are remapped below it. */
const RELAY_IDS = 1_000_000_000

/** Maximum recently disposed context ids retained to suppress late attach races. */
const MAX_DISPOSED_CONTEXTS = 256

/** How long after Chrome's answer to `Target.createTarget` the attached tab may still be reported. */
const TAB_ATTACH_GRACE_MS = 1_000

/** How long a tab whose attachment Chrome confirmed has to report the page in it, which comes at once unless it hangs. */
const SILENT_TAB_MS = 2_000

/** The endpoint of the running Chrome whose person said no; a Chrome started anew has another one. */
export interface ChromeRefusal {
  by: string | undefined
}

/** The person clicked Cancel on Chrome's question. */
class ChromeDeclinedError extends BrowserSessionError {}

/** How long a connection may wait for the person before a call reports it, below the time a tool call may take. */
const ANSWER_MS = 40_000

/** How long a browser that asks nobody has to accept a connection. */
const HANDSHAKE_MS = 10_000

/** What to do when a browser that is not the person's cannot be used now. */
const TRY_AGAIN = 'Make this call again; do not turn to the person\'s own Chrome or desktop instead'

/** What a refused connection tells the model. */
function declined(): BrowserSessionError {
  return new ChromeDeclinedError(
    'the person did not allow the connection to their Chrome, and is not asked again until Chrome restarts; a new conversation uses a separate browser',
    'BROWSER_UNAVAILABLE',
  )
}

/** Holds one upstream Chrome connection and multiplexes concurrent local clients in isolated browser contexts. */
export class CdpRelay {
  private server: WebSocketServer | undefined
  private upstream: WebSocket | undefined
  private opening: Promise<WebSocket> | undefined
  /** The socket that is being opened. */
  private dialled: WebSocket | undefined
  private closed = false
  private nextId = 1
  private nextRelayId = RELAY_IDS
  /** Connected local clients keyed by their WebSocket. */
  private readonly clients = new Map<WebSocket, ClientState>()
  /** Upstream command id to the client that sent it and its local id. */
  private readonly pending = new Map<number, PendingCommand>()
  /** Relay-originated command id to its response handler. */
  private readonly relayPending = new Map<number, RelayRequest>()
  /** Attached CDP sessionId to its owning client. */
  private readonly sessionOwner = new Map<string, ClientState>()
  /** Owned browserContextId to its owning client. */
  private readonly contextOwner = new Map<string, ClientState>()
  /** Owned targetId to its owning client. */
  private readonly targetOwner = new Map<string, ClientState>()
  /** Tabs requested in the person's own profile that Chrome has not reported as attached yet, oldest first. */
  private creations: TabCreation[] = []
  /** Sessions on tabs the person opened, which several clients may use at once. */
  private readonly sharedSessions = new Set<string>()
  /** Clients for which the relay itself is attaching to a tab of the person, by target, in the order asked. */
  private readonly offers = new Map<string, ClientState[]>()
  /** What each attached session is attached to. */
  private readonly attachments = new Map<string, Attachment>()
  /** Tabs left out because they hang, by their session, which stays attached so that Chrome tells when they come back. */
  private readonly silent = new Map<string, { readonly client: ClientState; readonly tab: Attachment }>()
  /** Recently disposed context ids so late Target.attachedToTarget events are never handed to another client. */
  private readonly disposedContexts = new Set<string>()
  /** The secret path segment a client must present. */
  private readonly token = randomBytes(24).toString('hex')
  /** Why the last attempt to connect to Chrome failed; undefined once one succeeds. */
  failure: string | undefined
  /** How many times Chrome was connected to; the person is asked once per connection. */
  connections = 0

  /**
   * @param endpoint - resolves Chrome's browser WebSocket endpoint when the first client arrives.
   * @param connect - opens the upstream socket; replaceable in tests.
   * @param options - how clients are served.
   * @param refusal - where a refusal is remembered; shared by relays that follow one another.
   */
  constructor(
    private readonly endpoint: () => Promise<string>,
    private readonly connect: (url: string) => WebSocket = url =>
      new WebSocket(url, { perMessageDeflate: false, maxPayload: 256 * 1024 * 1024 }),
    private readonly options: RelayOptions = {},
    private readonly refusal: ChromeRefusal = { by: undefined },
  ) {}

  /** Whether a connection is being opened, possibly while the person is asked. */
  get connecting(): boolean {
    return this.opening !== undefined
  }

  /** Whether Chrome is connected now, which the person allowed. */
  get connected(): boolean {
    return this.upstream?.readyState === WebSocket.OPEN
  }

  /**
   * Whether the person refused the connection in the Chrome that runs now, so it is not to be asked for again.
   * @returns true until Chrome starts anew.
   */
  async refused(): Promise<boolean> {
    if (this.refusal.by === undefined) return false
    return await this.endpoint().catch(() => undefined) === this.refusal.by
  }

  /**
   * Connect to Chrome before a client needs it, so that a question on the person's screen is reported as such.
   * @param timeoutMs - how long to wait for the person.
   * @param signal - cancels the wait; the question stays.
   * @returns resolves once Chrome is connected.
   * @throws when it cannot be reached, was declined, or the person has not answered yet.
   */
  async ready(timeoutMs: number = ANSWER_MS, signal?: AbortSignal): Promise<void> {
    if (this.connected) return
    const opening = this.open()
    opening.then(() => { this.failure = undefined }, (error: unknown) => {
      this.failure = error instanceof Error ? error.message : String(error)
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    let abort: (() => void) | undefined
    try {
      const waited = await Promise.race([
        opening.then(() => 'open' as const),
        new Promise<'waiting'>((resolve) => { timer = setTimeout(() => { resolve('waiting') }, timeoutMs) }),
        new Promise<'waiting'>((resolve) => { abort = () => { resolve('waiting') }; signal?.addEventListener('abort', abort, { once: true }) }),
      ])
      signal?.throwIfAborted()
      if (waited === 'open') return
    } finally {
      clearTimeout(timer)
      if (abort !== undefined) signal?.removeEventListener('abort', abort)
    }
    if (this.dialled === undefined || this.options.asksPerson?.() === false) {
      throw new BrowserSessionError(`the browser of these tools is still starting. Nothing was done. ${TRY_AGAIN}`, 'BROWSER_UNAVAILABLE')
    }
    throw new BrowserSessionError(
      'Chrome is asking the person whether Hack Dev Code may connect, and they have not answered yet. Nothing was done. Ask them to click Allow in Chrome, then make this call again',
      'BROWSER_UNAVAILABLE',
    )
  }

  /** Let go of the browser that is connected now, so that the next call chooses again. */
  disconnect(): void {
    this.upstream?.close()
  }

  /** Give up a browser that hangs: it would not take part in closing the connection. */
  drop(): void {
    this.upstream?.terminate()
  }

  /**
   * Number of local clients currently connected to the relay.
   * @returns active client count.
   */
  get clientCount(): number {
    return this.clients.size
  }

  /**
   * Listen on a loopback port.
   * @returns the endpoint clients connect to.
   */
  async start(): Promise<string> {
    const path = `/devtools/browser/${this.token}`
    const expectedPath = Buffer.from(path, 'utf8')
    const server = new WebSocketServer({
      host: '127.0.0.1',
      port: 0,
      perMessageDeflate: false,
      maxPayload: 256 * 1024 * 1024,
      // Only a client that knows the token, and no web page (browsers always send Origin), may drive the person's Chrome.
      verifyClient: ({ req }: { req: IncomingMessage }) => {
        if (req.headers.origin !== undefined || typeof req.url !== 'string') return false
        const actual = Buffer.from(req.url, 'utf8')
        return actual.length === expectedPath.length && timingSafeEqual(actual, expectedPath)
      },
    })
    this.server = server
    await new Promise<void>((resolve, reject) => {
      server.once('listening', resolve)
      server.once('error', reject)
    })
    server.on('connection', (socket) => { this.accept(socket) })
    const address = server.address()
    if (address === null || typeof address === 'string') {
      throw new BrowserSessionError('the Chrome relay did not get a port', 'BROWSER_UNAVAILABLE')
    }
    return `ws://127.0.0.1:${String(address.port)}${path}`
  }

  /**
   * Close the relay, all connected clients, and the Chrome connection.
   * @returns resolves once the local WebSocket server has closed.
   */
  async close(): Promise<void> {
    if (!this.closed) this.options.onClose?.()
    this.closed = true
    this.rejectRelayPending('Chrome relay closed')
    for (const state of [...this.clients.values()]) {
      state.released = true
      state.queued.length = 0
      state.sessions.clear()
      state.contexts.clear()
      state.targets.clear()
      state.socket.close()
    }
    this.clients.clear()
    this.pending.clear()
    this.sessionOwner.clear()
    this.contextOwner.clear()
    this.targetOwner.clear()
    this.creations = []
    this.disposedContexts.clear()
    this.upstream?.close()
    this.upstream = undefined
    // A question that is still open goes away with the socket that asked it.
    this.dialled?.terminate()
    const server = this.server
    this.server = undefined
    if (server !== undefined) await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  }

  private accept(socket: WebSocket): void {
    const state: ClientState = {
      socket,
      browserContextId: undefined,
      creatingContext: undefined,
      sessions: new Set(),
      contexts: new Set(),
      targets: new Set(),
      queued: [],
      ready: false,
      draining: false,
      autoAttach: false,
      discoverTargets: false,
      offered: new Set(),
      released: false,
    }
    this.clients.set(socket, state)
    socket.on('message', (data: RawData) => {
      if (state.released) return
      state.queued.push(textOf(data))
      if (state.ready) void this.drain(state)
    })
    socket.on('close', () => { this.release(state) })
    socket.on('error', () => { socket.close() })
    this.open().then(() => {
      this.failure = undefined
      if (state.released || !this.clients.has(socket)) return
      state.ready = true
      void this.drain(state)
    }, (error: unknown) => {
      this.failure = String(error instanceof Error ? error.message : error)
      const reason = this.failure.slice(0, 120)
      this.release(state, 1011, reason)
    })
  }

  private isClosed(): boolean {
    return this.closed
  }

  /** The upstream connection, opened once and reused until Chrome closes it. */
  private open(): Promise<WebSocket> {
    if (this.isClosed()) return Promise.reject(new BrowserSessionError('Chrome relay closed', 'BROWSER_CLOSED'))
    if (this.upstream?.readyState === WebSocket.OPEN) return Promise.resolve(this.upstream)
    this.opening ??= this.dial().catch((error: unknown) => {
      if (this.options.afterRefusal !== 'ask-again' || this.isClosed() || !(error instanceof ChromeDeclinedError)) throw error
      return this.dial()
    }).finally(() => { this.opening = undefined })
    return this.opening
  }

  /** Open one upstream connection to the browser the endpoint names now. */
  private async dial(): Promise<WebSocket> {
    // The endpoint is read again on every connection: Chrome publishes a new port each time it starts.
    const url = await this.endpoint()
    if (this.isClosed()) throw new BrowserSessionError('Chrome relay closed', 'BROWSER_CLOSED')
    // Asking again on every try would put the question back on the screen of a person who just answered it.
    if (url === this.refusal.by) throw declined()
    const socket = this.connect(url)
    this.dialled = socket
    // The person's own Chrome opens the connection only when they answer, so there is no limit for it.
    const limit = this.options.asksPerson?.() === false ? setTimeout(() => { socket.terminate() }, HANDSHAKE_MS) : undefined
    await new Promise<void>((resolve, reject) => {
      const cleanup = (): void => {
        clearTimeout(limit)
        socket.off('open', onOpen)
        socket.off('error', onError)
        socket.off('close', onClose)
      }
      const onOpen = (): void => { cleanup(); resolve() }
      // A port file left by a Chrome that has quit points at nothing: say what to do rather than how it failed.
      const onError = (error: Error): void => {
        cleanup()
        if (/Unexpected server response/iu.test(error.message)) {
          reject(this.turnedAway(url))
          return
        }
        reject(new BrowserSessionError(
          this.options.asksPerson?.() === false
            // This browser is not the person's, so nothing about their Chrome helps.
            ? `the separate browser of these tools did not answer. ${TRY_AGAIN}`
            : 'Chrome is not running or remote debugging is off; open Chrome and allow it at chrome://inspect/#remote-debugging',
          'BROWSER_UNAVAILABLE',
          { cause: error },
        ))
      }
      const onClose = (): void => {
        cleanup()
        reject(this.turnedAway(url))
      }
      socket.once('open', onOpen)
      socket.once('error', onError)
      socket.once('close', onClose)
    }).finally(() => { this.dialled = undefined })
    if (this.isClosed()) {
      socket.close()
      throw new BrowserSessionError('Chrome relay closed', 'BROWSER_CLOSED')
    }
    this.connections++
    socket.on('message', (data: RawData) => { this.deliver(textOf(data)) })
    socket.on('close', () => {
      if (this.upstream !== socket) return
      // Chrome quit or revoked the connection: the next client connects (and asks) again.
      this.upstream = undefined
      this.pending.clear()
      this.rejectRelayPending('Chrome closed the connection')
      this.sessionOwner.clear()
      this.contextOwner.clear()
      this.targetOwner.clear()
      this.creations = []
      this.disposedContexts.clear()
      this.sharedSessions.clear()
      this.offers.clear()
      this.attachments.clear()
      this.silent.clear()
      for (const state of [...this.clients.values()]) {
        state.released = true
        state.queued.length = 0
        state.sessions.clear()
        state.contexts.clear()
        state.targets.clear()
        state.socket.close(1011, 'Chrome closed the connection')
      }
      this.clients.clear()
    })
    socket.on('error', () => { socket.close() })
    this.upstream = socket
    return socket
  }

  /** What a connection that was closed before it opened means. */
  private turnedAway(url: string): BrowserSessionError {
    if (this.options.asksPerson?.() === false) {
      return new BrowserSessionError('the browser did not accept the connection; make this call again', 'BROWSER_UNAVAILABLE')
    }
    this.refusal.by = url
    return declined()
  }

  /** Drain one client's inbound messages in strict FIFO order without blocking other clients. */
  private async drain(state: ClientState): Promise<void> {
    if (!state.ready || state.draining || state.released) return
    state.draining = true
    try {
      while (state.queued.length > 0 && this.clients.has(state.socket)) {
        const text = state.queued.shift()
        if (text === undefined) break
        const pending = this.forward(state, text)
        if (pending !== undefined) await pending
      }
    } finally {
      state.draining = false
    }
  }

  private forward(state: ClientState, text: string): Promise<void> | undefined {
    const upstream = this.upstream
    if (upstream?.readyState !== WebSocket.OPEN || state.released || !this.clients.has(state.socket)) return undefined
    let message: CdpMessage
    try { message = JSON.parse(text) as CdpMessage } catch { return undefined }

    // Block cross-client session commands.
    if (typeof message.sessionId === 'string') {
      const owner = this.sessionOwner.get(message.sessionId)
      if (owner !== undefined && owner !== state) {
        this.replyError(state, message.id, -32001, 'Session belongs to another client')
        return undefined
      }
    }

    // Keep global Target.setAutoAttach / Target.setDiscoverTargets enabled while another client still uses them.
    if (message.method === 'Target.setAutoAttach' && message.sessionId === undefined) {
      const enabled = message.params?.autoAttach === true
      const joining = enabled && !state.autoAttach && this.anyOtherClient(state, other => other.autoAttach)
      state.autoAttach = enabled
      if (!enabled && this.anyOtherClient(state, other => other.autoAttach)) {
        this.replyResult(state, message.id, {})
        return undefined
      }
      // Chrome attaches each tab once for the whole connection, so a client that joins later is given the open tabs here.
      if (joining && this.options.isolateContexts === false) {
        return this.offerOpenTabs(state).then(() => { this.sendToUpstream(state, message) })
      }
    }
    if (message.method === 'Target.setDiscoverTargets' && message.sessionId === undefined) {
      const enabled = message.params?.discover === true
      state.discoverTargets = enabled
      if (!enabled && this.anyOtherClient(state, other => other.discoverTargets)) {
        this.replyResult(state, message.id, {})
        return undefined
      }
    }

    // Prevent one client from attaching to, activating, inspecting, messaging, closing, detaching, or disposing another client's resources.
    if (
      message.method === 'Target.attachToTarget'
      || message.method === 'Target.closeTarget'
      || message.method === 'Target.activateTarget'
      || message.method === 'Target.getTargetInfo'
      || message.method === 'Target.exposeDevToolsProtocol'
      || message.method === 'Target.sendMessageToTarget'
      || message.method === 'Target.detachFromTarget'
    ) {
      const targetId = message.params?.targetId
      if (typeof targetId === 'string') {
        const owner = this.targetOwner.get(targetId)
        if (owner !== undefined && owner !== state) {
          this.replyError(state, message.id, -32001, 'Target belongs to another client')
          return undefined
        }
      }
    }
    if (message.method === 'Target.detachFromTarget' || message.method === 'Target.sendMessageToTarget') {
      const sessionId = message.params?.sessionId
      if (typeof sessionId === 'string') {
        const owner = this.sessionOwner.get(sessionId)
        if (owner !== undefined && owner !== state) {
          this.replyError(state, message.id, -32001, 'Session belongs to another client')
          return undefined
        }
      }
    }
    if (message.method === 'Target.disposeBrowserContext') {
      const browserContextId = message.params?.browserContextId
      if (typeof browserContextId === 'string') {
        const owner = this.contextOwner.get(browserContextId)
        if (owner !== undefined && owner !== state) {
          this.replyError(state, message.id, -32001, 'Browser context belongs to another client')
          return undefined
        }
      }
    }

    // Default Target.createTarget to this client's isolated browser context when none was specified.
    if (message.method === 'Target.createTarget') {
      const explicitContext = message.params?.browserContextId
      if (typeof explicitContext === 'string') {
        const owner = this.contextOwner.get(explicitContext)
        if (owner !== undefined && owner !== state) {
          this.replyError(state, message.id, -32001, 'Browser context belongs to another client')
          return undefined
        }
      } else if (this.options.isolateContexts === false) {
        // The person's own profile: the tab gets their sign-ins and is recorded as this client's when created.
      } else if (state.browserContextId !== undefined) {
        message.params = { ...message.params, browserContextId: state.browserContextId }
      } else {
        return this.ensureBrowserContext(state).then(({ browserContextId, error }) => {
          if (state.released || !this.clients.has(state.socket)) return
          if (error !== undefined || browserContextId === undefined) {
            this.replyError(state, message.id, error?.code ?? -32000, error?.message ?? 'Failed to create isolated browser context')
            return
          }
          message.params = { ...message.params, browserContextId }
          this.sendToUpstream(state, message)
        })
      }
    }

    this.sendToUpstream(state, message)
    return undefined
  }

  /** Remap a client command id and send it on the shared upstream Chrome connection. */
  private sendToUpstream(state: ClientState, message: CdpMessage): void {
    const upstream = this.upstream
    if (upstream?.readyState !== WebSocket.OPEN || state.released || !this.clients.has(state.socket)) return
    if (typeof message.id === 'number') {
      const id = this.nextId++
      if (this.nextId >= RELAY_IDS) this.nextId = 1
      const targetId = typeof message.params?.targetId === 'string' ? message.params.targetId : undefined
      const sessionId = typeof message.params?.sessionId === 'string' ? message.params.sessionId : undefined
      const browserContextId = typeof message.params?.browserContextId === 'string' ? message.params.browserContextId : undefined
      // A tab in a client's private context is recognized by that context.
      const inPersonsProfile = message.method === 'Target.createTarget' && this.options.isolateContexts === false
        && (browserContextId === undefined || !this.contextOwner.has(browserContextId))
      const creation: TabCreation | undefined = inPersonsProfile
        ? { client: state, url: typeof message.params?.url === 'string' ? message.params.url : '' }
        : undefined
      if (creation !== undefined) this.creations.push(creation)
      const on = message.sessionId
      this.pending.set(id, {
        client: state,
        id: message.id,
        ...message.method === undefined ? {} : { method: message.method },
        ...targetId === undefined ? {} : { targetId },
        ...sessionId === undefined ? {} : { sessionId },
        ...browserContextId === undefined ? {} : { browserContextId },
        ...creation === undefined ? {} : { creation },
        ...on === undefined ? {} : { on },
      })
      message.id = id
    }
    upstream.send(JSON.stringify(message))
  }

  /** Lazily create one dedicated browser context on Chrome for this client. */
  private ensureBrowserContext(state: ClientState): Promise<{ browserContextId?: string; error?: CdpError }> {
    if (state.browserContextId !== undefined) return Promise.resolve({ browserContextId: state.browserContextId })
    if (state.creatingContext !== undefined) return state.creatingContext
    const creation = (async (): Promise<{ browserContextId?: string; error?: CdpError }> => {
      let response: CdpMessage
      try {
        response = await this.request('Target.createBrowserContext', {})
      } catch (error) {
        return { error: { code: -32000, message: error instanceof Error ? error.message : String(error) } }
      }
      if (response.error !== undefined) return { error: response.error }
      const browserContextId = response.result?.browserContextId
      if (typeof browserContextId !== 'string' || browserContextId.length === 0) {
        return { error: { code: -32000, message: 'Chrome did not return a browserContextId' } }
      }
      if (state.released || !this.clients.has(state.socket)) {
        // The client disconnected while its context was being created: dispose the orphan immediately.
        this.rememberDisposedContext(browserContextId)
        this.send('Target.disposeBrowserContext', { browserContextId })
        return { error: { code: -32000, message: 'Client disconnected while creating browser context' } }
      }
      state.browserContextId = browserContextId
      state.contexts.add(browserContextId)
      this.contextOwner.set(browserContextId, state)
      return { browserContextId }
    })().finally(() => {
      if (state.creatingContext === creation) state.creatingContext = undefined
    })
    state.creatingContext = creation
    return creation
  }

  private deliver(text: string): void {
    let message: CdpMessage
    try { message = JSON.parse(text) as CdpMessage } catch { return }
    if (typeof message.id === 'number') {
      if (message.id >= RELAY_IDS) {
        const relayRequest = this.relayPending.get(message.id)
        if (relayRequest !== undefined) {
          this.relayPending.delete(message.id)
          relayRequest.resolve(message)
        }
        return
      }
      this.deliverResponse(message)
      return
    }
    this.deliverEvent(message, text)
  }

  private deliverResponse(message: CdpMessage): void {
    const upstreamId = message.id
    if (upstreamId === undefined) return
    const owner = this.pending.get(upstreamId)
    this.pending.delete(upstreamId)
    if (owner === undefined) return
    if (owner.method === 'Target.setAutoAttach' && owner.on !== undefined && this.attachments.get(owner.on)?.type === 'tab') {
      // Chrome reports the page of a tab before it confirms this, or right after.
      const tab = owner.on
      setTimeout(() => {
        if (this.attachments.get(tab)?.filled === false) this.leaveOut(tab)
      }, this.options.tabPatienceMs ?? SILENT_TAB_MS).unref()
    }
    if (owner.creation !== undefined) {
      if (message.error === undefined) owner.creation.answeredAt = Date.now()
      else this.creations = this.creations.filter(creation => creation !== owner.creation)
    }

    const client = owner.client
    if (client.released || !this.clients.has(client.socket) || client.socket.readyState !== WebSocket.OPEN) {
      // Clean up any session or browser context whose creation completed after the client left.
      if (typeof message.result?.sessionId === 'string') {
        this.send('Target.detachFromTarget', { sessionId: message.result.sessionId })
      }
      if (owner.method === 'Target.createBrowserContext' && typeof message.result?.browserContextId === 'string') {
        this.rememberDisposedContext(message.result.browserContextId)
        this.send('Target.disposeBrowserContext', { browserContextId: message.result.browserContextId })
      }
      if (owner.method === 'Target.createTarget' && typeof message.result?.targetId === 'string') {
        this.send('Target.closeTarget', { targetId: message.result.targetId })
      }
      return
    }

    if (typeof message.result?.sessionId === 'string') {
      client.sessions.add(message.result.sessionId)
      this.sessionOwner.set(message.result.sessionId, client)
      if (owner.targetId !== undefined && this.targetOwner.get(owner.targetId) !== client) {
        if (this.options.isolateContexts === false) this.sharedSessions.add(message.result.sessionId)
        else {
          client.targets.add(owner.targetId)
          this.targetOwner.set(owner.targetId, client)
        }
      }
    }
    if (owner.method === 'Target.createBrowserContext' && typeof message.result?.browserContextId === 'string') {
      client.contexts.add(message.result.browserContextId)
      this.contextOwner.set(message.result.browserContextId, client)
    }
    if (owner.method === 'Target.disposeBrowserContext' && owner.browserContextId !== undefined && message.error === undefined) {
      client.contexts.delete(owner.browserContextId)
      if (this.contextOwner.get(owner.browserContextId) === client) this.contextOwner.delete(owner.browserContextId)
      if (client.browserContextId === owner.browserContextId) client.browserContextId = undefined
      this.rememberDisposedContext(owner.browserContextId)
    }
    if (owner.method === 'Target.detachFromTarget' && owner.sessionId !== undefined && message.error === undefined) {
      client.sessions.delete(owner.sessionId)
      if (this.sessionOwner.get(owner.sessionId) === client) this.sessionOwner.delete(owner.sessionId)
    }
    if (owner.method === 'Target.createTarget' && typeof message.result?.targetId === 'string') {
      client.targets.add(message.result.targetId)
      this.targetOwner.set(message.result.targetId, client)
    }
    if (owner.method === 'Target.getTargets' && Array.isArray(message.result?.targetInfos)) {
      message.result.targetInfos = message.result.targetInfos.filter(info => this.targetVisibleTo(client, info))
    }
    if (owner.method === 'Target.getBrowserContexts' && Array.isArray(message.result?.browserContextIds)) {
      message.result.browserContextIds = message.result.browserContextIds.filter((ctxId) => {
        if (client.browserContextId !== undefined) return client.contexts.has(ctxId)
        const ctxOwner = this.contextOwner.get(ctxId)
        return ctxOwner === undefined || ctxOwner === client
      })
    }

    message.id = owner.id
    client.socket.send(JSON.stringify(message))
  }

  private deliverEvent(message: CdpMessage, text: string): void {
    // Handle Target.attachedToTarget before generic sessionId routing so child attaches also register ownership.
    if (message.method === 'Target.attachedToTarget' && typeof message.params?.sessionId === 'string') {
      const attachedSessionId = message.params.sessionId
      const targetInfo = message.params.targetInfo
      const ctxId = targetInfo?.browserContextId
      const targetId = targetInfo?.targetId
      if (this.clients.size === 0) {
        // An attach that crossed the last client's departure belongs to nobody: let the tab run and let it go.
        this.free(attachedSessionId, message.params.waitingForDebugger === true)
        return
      }
      const back = message.sessionId === undefined ? undefined : this.silent.get(message.sessionId)
      if (back !== undefined && message.sessionId !== undefined) {
        // The tab no longer hangs: its client gets it as a new one.
        this.silent.delete(message.sessionId)
        this.free(attachedSessionId, message.params.waitingForDebugger === true)
        this.send('Target.detachFromTarget', { sessionId: message.sessionId })
        if (back.client.released) return
        this.sendToClient(back.client, JSON.stringify({ method: 'Target.targetCreated', params: { targetInfo: { ...back.tab.info, attached: false } } }))
        back.client.offered.delete(back.tab.targetId)
        void this.offer(back.tab.targetId, back.client)
        return
      }
      let owner: ClientState | undefined = typeof message.sessionId === 'string'
        ? this.sessionOwner.get(message.sessionId)
        : undefined
      // What a tab of the person contains is as shared as the tab.
      let shared = typeof message.sessionId === 'string' && this.sharedSessions.has(message.sessionId)
      if (owner === undefined && message.sessionId === undefined && typeof targetId === 'string') {
        const offered = this.offers.get(targetId)?.shift()
        if (this.offers.get(targetId)?.length === 0) this.offers.delete(targetId)
        if (offered?.released === true) {
          this.free(attachedSessionId, message.params.waitingForDebugger === true)
          return
        }
        if (offered !== undefined) {
          owner = offered
          // One of its own that was left out for a while stays its own.
          shared = this.targetOwner.get(targetId) !== offered
        }
      }
      if (owner === undefined && typeof ctxId === 'string') owner = this.contextOwner.get(ctxId)
      if (owner === undefined && typeof targetId === 'string') owner = this.targetOwner.get(targetId)
      if (owner === undefined && this.options.isolateContexts === false && message.sessionId === undefined) {
        owner = this.openerOf(targetInfo)
      }
      if (owner === undefined && this.options.isolateContexts === false && message.sessionId === undefined
        && !(typeof ctxId === 'string' && this.disposedContexts.has(ctxId))) {
        // The person's own tab, new or already open: Chrome attaches it once, and every further client gets its own session.
        const [first, ...others] = [...this.clients.values()].filter(client => client.autoAttach && !client.released)
        if (first !== undefined && (targetInfo?.type === 'tab' || targetInfo?.type === 'page' || others.length === 0)) {
          owner = first
          shared = true
          if (typeof targetId === 'string') first.offered.add(targetId)
          if (typeof targetId === 'string') for (const other of others) void this.offer(targetId, other)
        }
      }
      if (owner === undefined && this.options.isolateContexts !== false && this.clients.size === 1) {
        const only = this.clients.values().next().value as ClientState
        const disposedForeign = typeof ctxId === 'string' && this.disposedContexts.has(ctxId)
        if (!disposedForeign && only.browserContextId === undefined) owner = only
      }
      if (owner === undefined) {
        this.free(attachedSessionId, message.params.waitingForDebugger === true)
        return
      }
      owner.sessions.add(attachedSessionId)
      this.sessionOwner.set(attachedSessionId, owner)
      if (typeof targetId === 'string') {
        this.attachments.set(attachedSessionId, { targetId, type: targetInfo?.type ?? '', info: targetInfo, filled: false })
      }
      const holder = message.sessionId === undefined ? undefined : this.attachments.get(message.sessionId)
      if (holder !== undefined) holder.filled = true
      if (shared) this.sharedSessions.add(attachedSessionId)
      else if (typeof targetId === 'string') {
        owner.targets.add(targetId)
        this.targetOwner.set(targetId, owner)
      }
      this.sendToClient(owner, text)
      return
    }

    if (message.method === 'Target.detachedFromTarget' && typeof message.params?.sessionId === 'string') {
      const detachedSessionId = message.params.sessionId
      // Its client was told already.
      if (this.silent.delete(detachedSessionId)) return
      let owner = this.sessionOwner.get(detachedSessionId)
      if (owner === undefined && typeof message.sessionId === 'string') owner = this.sessionOwner.get(message.sessionId)
      if (owner === undefined && typeof message.params.targetId === 'string') owner = this.targetOwner.get(message.params.targetId)
      this.sessionOwner.delete(detachedSessionId)
      this.sharedSessions.delete(detachedSessionId)
      this.attachments.delete(detachedSessionId)
      if (owner !== undefined) {
        owner.sessions.delete(detachedSessionId)
        this.sendToClient(owner, text)
      } else if (this.clients.size === 1) {
        const only = this.clients.values().next().value as ClientState
        if (only.browserContextId === undefined) this.sendToClient(only, text)
      }
      return
    }

    // Session-scoped events route strictly to the owning client.
    if (typeof message.sessionId === 'string') {
      const owner = this.sessionOwner.get(message.sessionId)
      if (owner !== undefined) this.sendToClient(owner, text)
      return
    }

    // Target lifecycle events route to the owning client, or only non-isolated clients for unowned targets.
    if (message.method === 'Target.targetCreated' || message.method === 'Target.targetInfoChanged') {
      const targetInfo = message.params?.targetInfo
      const ctxId = targetInfo?.browserContextId
      const targetId = targetInfo?.targetId
      const owner = (typeof ctxId === 'string' ? this.contextOwner.get(ctxId) : undefined)
        ?? (typeof targetId === 'string' ? this.targetOwner.get(targetId) : undefined)
      if (owner !== undefined) {
        if (typeof targetId === 'string') {
          owner.targets.add(targetId)
          this.targetOwner.set(targetId, owner)
        }
        this.sendToClient(owner, text)
        return
      }
      if (typeof ctxId === 'string' && this.disposedContexts.has(ctxId)) return
      for (const client of this.clients.values()) {
        if (client.browserContextId === undefined) this.sendToClient(client, text)
      }
      return
    }

    if (message.method === 'Target.targetDestroyed' || message.method === 'Target.targetCrashed') {
      const targetId = message.params?.targetId
      const owner = typeof targetId === 'string' ? this.targetOwner.get(targetId) : undefined
      if (owner !== undefined) {
        if (message.method === 'Target.targetDestroyed' && typeof targetId === 'string') {
          owner.targets.delete(targetId)
          this.targetOwner.delete(targetId)
        }
        this.sendToClient(owner, text)
        return
      }
      for (const client of this.clients.values()) {
        if (client.browserContextId === undefined) this.sendToClient(client, text)
      }
      return
    }

    // Other global browser-level events broadcast to all open clients.
    for (const client of this.clients.values()) this.sendToClient(client, text)
  }

  /**
   * The client that opened a tab in the person's own profile. Chrome reports a `tab` target, whose id differs from the
   * page id that answers `Target.createTarget`, so the tab is matched to the request it came from. A tab that fits no
   * request is the person's own and belongs to nobody.
   */
  private openerOf(targetInfo: TargetInfo | undefined): ClientState | undefined {
    // Auto-attach reports service workers and other targets too; none of them answers a request for a tab.
    if (targetInfo?.type !== 'tab' && targetInfo?.type !== 'page') return undefined
    if (typeof targetInfo.openerId === 'string') return this.targetOwner.get(targetInfo.openerId)
    const oldest = Date.now() - TAB_ATTACH_GRACE_MS
    this.creations = this.creations.filter(creation => !creation.client.released
      && (creation.answeredAt === undefined || creation.answeredAt >= oldest))
    const url = targetInfo.url ?? ''
    const index = this.creations.findIndex(creation => url === '' || url === creation.url)
    return index < 0 ? undefined : this.creations.splice(index, 1)[0]?.client
  }

  /** Attach one client to a tab of the person that another client is attached to as well. */
  private async offer(targetId: string, client: ClientState): Promise<void> {
    // Joining clients and new tabs can cross; one session for each tab is enough.
    if (client.offered.has(targetId)) return
    client.offered.add(targetId)
    this.offers.set(targetId, [...this.offers.get(targetId) ?? [], client])
    // A tab that closed meanwhile is offered to nobody.
    const answer = await this.request('Target.attachToTarget', { targetId, flatten: true }).catch(() => undefined)
    if (answer?.error !== undefined || answer === undefined) {
      this.offers.delete(targetId)
      client.offered.delete(targetId)
    }
  }

  /** Give a client that joined later every open tab that belongs to no other client. */
  private async offerOpenTabs(client: ClientState): Promise<void> {
    let answer: CdpMessage
    try {
      answer = await this.request('Target.getTargets', { filter: [{ type: 'tab' }, { exclude: true }] })
    } catch (_connectionClosed) {
      // The client is told of the lost connection by its own socket.
      return
    }
    await Promise.all((answer.result?.targetInfos ?? []).map(async (info) => {
      const { targetId, type } = info
      if (type !== 'tab' || typeof targetId !== 'string' || this.targetOwner.has(targetId) || !this.targetVisibleTo(client, info)) return
      await this.offer(targetId, client)
    }))
  }

  /** Determine whether a target entry from Target.getTargets is visible to a specific client. */
  private targetVisibleTo(client: ClientState, targetInfo: TargetInfo): boolean {
    const ctxId = targetInfo.browserContextId
    const targetId = targetInfo.targetId
    if (typeof ctxId === 'string') {
      const owner = this.contextOwner.get(ctxId)
      if (owner !== undefined) return owner === client
      if (this.disposedContexts.has(ctxId)) return false
    }
    if (typeof targetId === 'string') {
      const owner = this.targetOwner.get(targetId)
      if (owner !== undefined) return owner === client
    }
    return client.browserContextId === undefined
  }

  /** Forget one client and undo only what it set up in Chrome, keeping other clients and Chrome connected. */
  private release(state: ClientState, closeCode?: number, closeReason?: string): void {
    if (state.released) return
    state.released = true
    this.clients.delete(state.socket)

    const sessions = [...state.sessions]
    const contexts = [...state.contexts]
    for (const sessionId of sessions) {
      if (this.sessionOwner.get(sessionId) === state) this.sessionOwner.delete(sessionId)
      this.sharedSessions.delete(sessionId)
      this.attachments.delete(sessionId)
    }
    for (const [sessionId, { client }] of this.silent) {
      if (client !== state) continue
      this.silent.delete(sessionId)
      this.send('Target.detachFromTarget', { sessionId })
    }
    for (const browserContextId of contexts) {
      if (this.contextOwner.get(browserContextId) === state) this.contextOwner.delete(browserContextId)
    }
    for (const targetId of state.targets) {
      if (this.targetOwner.get(targetId) === state) this.targetOwner.delete(targetId)
    }
    state.sessions.clear()
    state.contexts.clear()
    state.targets.clear()
    state.queued.length = 0
    state.browserContextId = undefined

    if (state.socket.readyState === WebSocket.OPEN || state.socket.readyState === WebSocket.CONNECTING) {
      if (closeCode !== undefined) state.socket.close(closeCode, closeReason)
      else state.socket.close()
    }

    const upstream = this.upstream
    if (upstream?.readyState !== WebSocket.OPEN) {
      for (const [id, owner] of this.pending) if (owner.client === state) this.pending.delete(id)
      return
    }

    // Turn off global auto-attach and target discovery when the last client (or last client using them) disconnects.
    if (this.clients.size === 0) {
      this.send('Target.setAutoAttach', { autoAttach: false, waitForDebuggerOnStart: false, flatten: true })
      this.send('Target.setDiscoverTargets', { discover: false })
    } else {
      if (state.autoAttach && !this.anyOtherClient(state, other => other.autoAttach)) {
        this.send('Target.setAutoAttach', { autoAttach: false, waitForDebuggerOnStart: false, flatten: true })
      }
      if (state.discoverTargets && !this.anyOtherClient(state, other => other.discoverTargets)) {
        this.send('Target.setDiscoverTargets', { discover: false })
      }
    }
    for (const sessionId of sessions) this.send('Target.detachFromTarget', { sessionId })
    // A direct connection's private contexts close with it; the relay's connection stays, so it closes them itself.
    for (const browserContextId of contexts) {
      this.rememberDisposedContext(browserContextId)
      this.send('Target.disposeBrowserContext', { browserContextId })
    }
  }

  /**
   * Take a tab that hangs away from its client: the client waits for the page of every tab it knows before it does
   * anything, so one that never reports it would stop the work in all the others.
   * @param sessionId - the client's session on the tab.
   */
  private leaveOut(sessionId: string): void {
    const client = this.sessionOwner.get(sessionId), tab = this.attachments.get(sessionId)
    if (client === undefined || tab === undefined || client.released) return
    client.sessions.delete(sessionId)
    this.sessionOwner.delete(sessionId)
    this.sharedSessions.delete(sessionId)
    this.attachments.delete(sessionId)
    this.silent.set(sessionId, { client, tab })
    const { targetId } = tab
    // Told as Chrome tells that a tab was closed, which ends every wait for it.
    this.sendToClient(client, JSON.stringify({ method: 'Target.detachedFromTarget', params: { sessionId, targetId } }))
    this.sendToClient(client, JSON.stringify({ method: 'Target.targetDestroyed', params: { targetId } }))
  }

  /** Resume a target that waits for a debugger, then detach from it. */
  private free(sessionId: string, waiting: boolean): void {
    if (waiting) this.send('Runtime.runIfWaitingForDebugger', {}, sessionId)
    this.send('Target.detachFromTarget', { sessionId })
  }

  /** Send a relay-owned command and await its CDP response. */
  private request(method: string, params: Record<string, unknown>): Promise<CdpMessage> {
    const upstream = this.upstream
    if (upstream?.readyState !== WebSocket.OPEN) {
      return Promise.reject(new BrowserSessionError('Chrome connection is not open', 'BROWSER_CLOSED'))
    }
    const id = this.nextRelayId++
    return new Promise<CdpMessage>((resolve, reject) => {
      this.relayPending.set(id, { resolve, reject })
      upstream.send(JSON.stringify({ id, method, params }))
    })
  }

  /** Send the relay's own fire-and-forget command; its answer is dropped. */
  private send(method: string, params: Record<string, unknown>, sessionId?: string): void {
    if (this.upstream?.readyState !== WebSocket.OPEN) return
    this.upstream.send(JSON.stringify({ id: this.nextRelayId++, method, params, ...sessionId === undefined ? {} : { sessionId } }))
  }

  private sendToClient(client: ClientState, text: string): void {
    if (!client.released && client.socket.readyState === WebSocket.OPEN) client.socket.send(text)
  }

  private replyResult(client: ClientState, id: number | undefined, result: Record<string, unknown>): void {
    if (id === undefined) return
    this.sendToClient(client, JSON.stringify({ id, result }))
  }

  private replyError(client: ClientState, id: number | undefined, code: number, message: string): void {
    if (id === undefined) return
    this.sendToClient(client, JSON.stringify({ id, error: { code, message } }))
  }

  private anyOtherClient(excluded: ClientState, predicate: (client: ClientState) => boolean): boolean {
    for (const client of this.clients.values()) {
      if (client !== excluded && !client.released && predicate(client)) return true
    }
    return false
  }

  private rememberDisposedContext(browserContextId: string): void {
    this.disposedContexts.add(browserContextId)
    if (this.disposedContexts.size > MAX_DISPOSED_CONTEXTS) {
      const oldest = this.disposedContexts.values().next().value
      if (oldest !== undefined) this.disposedContexts.delete(oldest)
    }
  }

  private rejectRelayPending(reason: string): void {
    const error = new BrowserSessionError(reason, 'BROWSER_CLOSED')
    for (const pending of this.relayPending.values()) pending.reject(error)
    this.relayPending.clear()
  }
}
