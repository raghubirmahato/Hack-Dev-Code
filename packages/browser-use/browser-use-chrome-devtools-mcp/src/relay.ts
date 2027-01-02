/**
 * A local Chrome DevTools Protocol relay that keeps one connection to the person's own Chrome for the life of the
 * provider. Chrome 144 and later ask the person to allow every new remote-debugging connection made through
 * chrome://inspect/#remote-debugging; without the relay, each Session's MCP server opens its own connection and Chrome
 * asks again for every Session and subagent. With it, Chrome asks once, and each Session's server connects to the
 * relay instead.
 *
 * The question and the connection in use are two things. The person's Chrome is asked once for each time it runs, and
 * the question stays open until they answer. Work does not wait for that: after a short while it goes on in another
 * browser, and the allowed connection is kept aside until moving to it interrupts nobody.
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
import { basename, join } from 'node:path'
import { WebSocket, WebSocketServer } from 'ws'
import type { RawData } from 'ws'
import { BrowserSessionError } from '@hackdevcode/dsh-browser-use-runtime'
import { giveName } from './save-folder.ts'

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
  /** Whose server this is: the same for a server that was started again. */
  readonly key: string | undefined
}

/** How a relay serves its clients. */
export interface RelayOptions {
  /**
   * True (the default) opens each client's new tabs in its own private browser context; false opens them in the person's
   * own profile, with its sign-ins. A tab then belongs to the client that opened it, and every client can use the tabs
   * the person opened.
   */
  readonly isolateContexts?: boolean
  /**
   * The endpoint of the person's own Chrome, or undefined while it cannot be asked. With it, `endpoint` names the
   * browser that is used until the person allowed theirs; without it, `endpoint` is the person's Chrome itself.
   */
  readonly own?: () => Promise<string | undefined>
  /** How long work waits for the person's answer, once for each time their Chrome runs, in milliseconds. */
  readonly askMs?: number
  /** Whether tabs left behind in the other browser are closed: true for one that was started here. */
  readonly closesTabs?: () => boolean
  /** Test seam: how long the tabs of a Session that ended stay open there, in milliseconds. */
  readonly tabRestMs?: number
  /**
   * The folder for files when the connected browser would ask where to save each one, or undefined when it does not ask.
   * While a client works, its downloads then go there without that window.
   * @param own - whether the connected browser is the person's.
   */
  readonly saveFolder?: (own: boolean) => Promise<string | undefined>
  /** Test seam: how long after a client's last action downloads still go there, in milliseconds. */
  readonly directMs?: number
  /** Called when the relay closes, which waits for it. */
  readonly onClose?: () => void | Promise<void>
  /** Test seam: how long a tab may take to report its page before it is left out, in milliseconds. */
  readonly tabPatienceMs?: number
  /** Test seam: how long the browser has to answer the relay's own commands, in milliseconds. */
  readonly requestMs?: number
}

/** One open connection to a browser. */
interface Link {
  readonly url: string
  /** Whether it is the person's own Chrome. */
  readonly own: boolean
  readonly socket: WebSocket
}

/** How the person's Chrome answered: not yet, yes, no, or it could not be asked. */
export type QuestionState = 'open' | 'allowed' | 'refused' | 'unusable'

/** The question one run of the person's Chrome puts on their screen. */
interface Question {
  readonly url: string
  state: QuestionState
  /** Resolves once the state is no longer `open`. */
  answered: Promise<void>
  /** The connection they allowed. */
  link: Link | undefined
  /** Whether some work waited for the answer already. */
  waited: boolean
  /** From when an allowed Chrome that did not answer is tried again. */
  restUntil: number
}

/** One tab that an offer is attaching to. */
interface Offer {
  readonly client: ClientState
  /** Given up, because the tab did not answer in time. */
  withdrawn: boolean
}

/** What a Session's server had open when it left. */
interface LeftTabs {
  readonly targets: Set<string>
  /** Set once the Session itself ended. */
  timer?: ReturnType<typeof setTimeout>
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
  readonly link: Link
  readonly timer: ReturnType<typeof setTimeout>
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

/** How long a call may wait for a browser before it reports so, below the time a tool call may take. */
const READY_MS = 40_000

/** How long work waits for the person's answer before it goes on in another browser. */
const ASK_MS = 10_000

/** How long a browser has to answer the relay itself. */
const REQUEST_MS = 10_000

/** How long a tab has to let a further client attach. */
const OFFER_MS = 5_000

/**
 * How long a browser may take to answer before it counts as hanging: at first, once more, and once more after the
 * computer slept or when it is the person's Chrome, which has their own pages to care for too.
 */
const ALIVE_MS = { first: 3_000, second: 6_000, patient: 20_000 } as const

/** How long an allowed Chrome that did not answer is left alone. */
const REST_MS = 60_000

/** How long a closing connection has to end politely. */
const CLOSE_MS = 1_000

/** How often the relay looks at the clock; a far longer step means the computer slept. */
const BEAT_MS = 10_000

/** How long after waking the browser may be slow. */
const WAKING_MS = 60_000

/** How long the tabs of a Session that ended stay open in a browser started here. */
const TAB_REST_MS = 3 * 60_000

/** How long a download without any progress still counts as running. */
const DOWNLOAD_REST_MS = 10 * 60_000

/** How many new tabs are remembered with the tab they came from. */
const MAX_OPENERS = 500

/** Commands by which a client works in a tab, as opposed to only knowing about it. */
const WORK = /^(?:Input\.|Page\.(?:navigate|reload|captureScreenshot|bringToFront)|Accessibility\.getFullAXTree)/u

/** Commands that can start a download. */
const MAY_DOWNLOAD = new RegExp(String.raw`^(?:Input\.(?:dispatch|insert|synthesize)|Page\.(?:navigate|reload)`
  + String.raw`|Runtime\.(?:evaluate|callFunctionOn)|Target\.createTarget)`, 'u')

/** How long after an action its download may take to begin: a site can take half a minute to prepare a file. */
const DIRECT_MS = 40_000

/** How long the browser's download settings are believed before they are read again. */
const SAVE_FOLDER_MS = 15_000

/** How long a browser that asks nobody has to accept a connection. */
const HANDSHAKE_MS = 10_000

/** What to do when a browser that is not the person's cannot be used now. */
const TRY_AGAIN = 'Make this call again; do not turn to the person\'s own Chrome or desktop instead'

/** What a refused connection tells the model. */
function declined(): BrowserSessionError {
  return new ChromeDeclinedError(
    'the person did not allow the connection to their Chrome, and is not asked again until Chrome restarts',
    'BROWSER_UNAVAILABLE',
  )
}

/** Holds one upstream Chrome connection and multiplexes concurrent local clients in isolated browser contexts. */
export class CdpRelay {
  private server: WebSocketServer | undefined
  /** The browser the clients work in. */
  private upstream: Link | undefined
  private opening: Promise<Link> | undefined
  /** Sockets that are being opened; one to the person's Chrome stays here while it asks. */
  private readonly dialled = new Set<WebSocket>()
  private question: Question | undefined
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
  private readonly offers = new Map<string, Offer[]>()
  /** What each attached session is attached to. */
  private readonly attachments = new Map<string, Attachment>()
  /** Tabs left out because they hang, by their session, which stays attached so that Chrome tells when they come back. */
  private readonly silent = new Map<string, { readonly client: ClientState; readonly tab: Attachment }>()
  /** Recently disposed context ids so late Target.attachedToTarget events are never handed to another client. */
  private readonly disposedContexts = new Set<string>()
  /** The address of each page that belongs to a client. */
  private readonly addresses = new Map<string, string>()
  /** Tabs of servers that left, by whose they are. */
  private readonly left = new Map<string, LeftTabs>()
  /** The addresses a Session had open when its browser was lost. */
  private readonly lost = new Map<string, string[]>()
  /** The tab each new tab was opened from, kept when it closes: a download can close its tab at once. */
  private readonly openers = new Map<string, string>()
  /** Downloads that run, by their id, with whose they are and when they last moved. */
  private readonly downloads = new Map<string, { readonly client: ClientState | undefined; at: number; readonly name: string }>()
  /** Whether the browser was asked to tell of downloads. */
  private tellsDownloads = false
  /** Where files go while a client works, when the browser would ask for each one; read at `at`. */
  private saving: { readonly folder: string | undefined; readonly at: number } = { folder: undefined, at: 0 }
  /** Ends the time in which downloads go there without a window. */
  private direct: NodeJS.Timeout | undefined
  private beat = Date.now()
  private wokeAt = 0
  private clock: ReturnType<typeof setInterval> | undefined
  /** The secret path segment a client must present. */
  private readonly token = randomBytes(24).toString('hex')
  /** Why the last attempt to connect to Chrome failed; undefined once one succeeds. */
  failure: string | undefined
  /** How many times Chrome was connected to; the person is asked once per connection. */
  connections = 0

  /**
   * @param endpoint - resolves the browser's WebSocket endpoint when it is needed.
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

  /** Whether a connection is being opened, or the person is being asked. */
  get connecting(): boolean {
    return this.opening !== undefined || this.question?.state === 'open'
  }

  /** Whether a browser is connected now. */
  get connected(): boolean {
    return this.upstream?.socket.readyState === WebSocket.OPEN
  }

  /** Whether a connection the person allowed would be lost by closing, in use or kept aside. */
  get allowed(): boolean {
    return this.question?.link !== undefined
  }

  /** Whether the browser connected now is the person's own Chrome. */
  get inOwn(): boolean {
    return this.upstream?.own === true
  }

  /** What became of the question to the person's Chrome that runs now; undefined when there was none. */
  get questionState(): QuestionState | undefined {
    return this.question?.state ?? (this.refusal.by === undefined ? undefined : 'refused')
  }

  /** How many downloads are on their way in the browser that is connected. */
  get downloading(): number {
    const oldest = Date.now() - DOWNLOAD_REST_MS
    return [...this.downloads.values()].filter(({ at }) => at >= oldest).length
  }

  /**
   * Whether the person refused the connection in the Chrome that runs now, so it is not to be asked for again.
   * @returns true until Chrome starts anew.
   */
  async refused(): Promise<boolean> {
    if (this.refusal.by === undefined) return false
    return await (this.options.own ?? this.endpoint)().catch(() => undefined) === this.refusal.by
  }

  /**
   * Connect to a browser before a client needs it.
   * @param timeoutMs - how long to wait.
   * @param signal - cancels the wait; a question to the person stays.
   * @returns resolves once a browser is connected.
   * @throws when none can be reached in time.
   */
  async ready(timeoutMs: number = READY_MS, signal?: AbortSignal): Promise<void> {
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
    if (this.dialled.size === 0 || this.options.own !== undefined) {
      throw new BrowserSessionError(`the browser of these tools is still starting. Nothing was done. ${TRY_AGAIN}`, 'BROWSER_UNAVAILABLE')
    }
    throw new BrowserSessionError(
      'Chrome is asking the person whether Hack Dev Code may connect, and they have not answered yet. Nothing was done. These tools are set to use only the person\'s Chrome: go on with other work, and make this call again once they clicked Allow',
      'BROWSER_UNAVAILABLE',
    )
  }

  /**
   * Put Chrome's question to the person while the work goes on in another browser. Nothing happens when this run of
   * their Chrome was asked before.
   * @returns resolves once the question is on its way, not when it is answered.
   */
  async askPerson(): Promise<void> {
    await this.ask()
  }

  /**
   * Go on in the person's Chrome, when they allowed it and it answers. Every client has to connect anew, so this is
   * for a moment in which nobody has work open.
   * @param free - whether that is still so; asked again once their Chrome answered, since work may begin meanwhile.
   * @returns whether the browser changed.
   */
  async moveToOwn(free: () => boolean = () => true): Promise<boolean> {
    if (this.upstream === undefined || this.upstream.own || this.question === undefined) return false
    const link = await this.usable(this.question)
    if (link?.socket.readyState !== WebSocket.OPEN || this.inOwn || this.isClosed() || !free()) return false
    this.disconnect()
    this.adopt(link)
    return true
  }

  /**
   * Whether the browser that is connected still works. It is asked over the connection that is open, so the person's
   * Chrome puts no new question.
   * @returns false when it failed to answer twice, so that one that is merely busy is kept.
   */
  async alive(): Promise<boolean> {
    const link = this.upstream
    if (link === undefined) return false
    const waking = Date.now() - this.beat > 3 * BEAT_MS || Date.now() - this.wokeAt < WAKING_MS
    const limit = this.options.requestMs
    if (await this.answers(link, limit ?? ALIVE_MS.first)) return true
    if (await this.answers(link, limit ?? (waking || link.own ? ALIVE_MS.patient : ALIVE_MS.second))) return true
    // Another Session may have moved everybody on meanwhile; the browser before says nothing about the one now.
    return this.upstream !== link && this.connected
  }

  /** Let go of the browser that is connected now, so that the next call chooses again. */
  disconnect(): void {
    const socket = this.upstream?.socket
    if (socket === undefined) return
    socket.close()
    // A browser that hangs would not take part in closing.
    setTimeout(() => { socket.terminate() }, CLOSE_MS).unref()
    this.loseUpstream()
  }

  /**
   * Stop using a browser that hangs. The connection to the person's Chrome is kept aside, since a new one would mean
   * a new question; it is used again when it answers.
   */
  setAside(): void {
    const link = this.upstream
    if (link === undefined) return
    if (link.own && this.question?.link === link) {
      this.question.restUntil = Date.now() + REST_MS
      // Read by Chrome once it goes on: nobody is attached to its tabs any more.
      for (const client of [...this.clients.values()]) this.release(client, 1011, 'the browser does not answer')
    } else link.socket.terminate()
    this.loseUpstream()
  }

  /**
   * How many pages a Session has open.
   * @param key - whose.
   * @returns the number of pages that belong to it.
   */
  openPages(key: string): number {
    let count = 0
    for (const target of this.targetsOf(key)) if (this.addresses.has(target)) count++
    return count
  }

  /**
   * The addresses a Session had open in the browser that was lost; told once.
   * @param key - whose.
   * @returns the addresses, without blank pages.
   */
  takeLost(key: string): string[] {
    const addresses = this.lost.get(key) ?? []
    this.lost.delete(key)
    return addresses
  }

  /**
   * A Session ended for good. In a browser started here its tabs are closed a little later, unless another Session
   * works in them by then; in the person's Chrome they stay, since they may be what the person wanted.
   * @param key - whose tabs.
   */
  retire(key: string): void {
    this.lost.delete(key)
    const left = this.left.get(key) ?? { targets: new Set<string>() }
    this.left.set(key, left)
    clearTimeout(left.timer)
    left.timer = setTimeout(() => { void this.closeTabs(key) }, this.options.tabRestMs ?? TAB_REST_MS)
    left.timer.unref()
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
    this.clock = setInterval(() => {
      const now = Date.now()
      if (now - this.beat > 3 * BEAT_MS) this.wokeAt = now
      this.beat = now
    }, BEAT_MS)
    this.clock.unref()
    const server = new WebSocketServer({
      host: '127.0.0.1',
      port: 0,
      perMessageDeflate: false,
      maxPayload: 256 * 1024 * 1024,
      // Only a client that knows the token, and no web page (browsers always send Origin), may drive the person's Chrome.
      verifyClient: ({ req }: { req: IncomingMessage }) => {
        if (req.headers.origin !== undefined || typeof req.url !== 'string') return false
        const actual = Buffer.from(req.url.replace(/\?client=\w+$/u, ''), 'utf8')
        return actual.length === expectedPath.length && timingSafeEqual(actual, expectedPath)
      },
    })
    this.server = server
    await new Promise<void>((resolve, reject) => {
      server.once('listening', resolve)
      server.once('error', reject)
    })
    server.on('connection', (socket, request) => { this.accept(socket, /\?client=(\w+)$/u.exec(request.url ?? '')?.[1]) })
    const address = server.address()
    if (address === null || typeof address === 'string') {
      throw new BrowserSessionError('the Chrome relay did not get a port', 'BROWSER_UNAVAILABLE')
    }
    return `ws://127.0.0.1:${String(address.port)}${path}`
  }

  /**
   * Close the relay, all connected clients, and the Chrome connection.
   * @returns resolves once the local WebSocket server has closed and a browser started here has ended.
   */
  async close(): Promise<void> {
    const ended = this.closed ? undefined : this.options.onClose?.()
    this.closed = true
    clearInterval(this.clock)
    for (const { timer } of this.left.values()) clearTimeout(timer)
    const upstream = this.upstream?.socket
    const parked = this.question?.link?.socket
    this.loseUpstream()
    this.question = undefined
    upstream?.close()
    parked?.close()
    // A question that is still open goes away with the socket that asked it.
    for (const socket of this.dialled) socket.terminate()
    for (const [id, { reject }] of this.relayPending) {
      reject(new BrowserSessionError('Chrome relay closed', 'BROWSER_CLOSED'))
      this.relayPending.delete(id)
    }
    const server = this.server
    this.server = undefined
    if (server !== undefined) await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    await ended
  }

  private accept(socket: WebSocket, key: string | undefined): void {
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
      key,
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
      this.giveBack(state)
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

  /** The upstream connection, opened once and reused until the browser closes it. */
  private open(): Promise<Link> {
    if (this.isClosed()) return Promise.reject(new BrowserSessionError('Chrome relay closed', 'BROWSER_CLOSED'))
    if (this.upstream?.socket.readyState === WebSocket.OPEN) return Promise.resolve(this.upstream)
    this.opening ??= this.choose().finally(() => { this.opening = undefined })
    return this.opening
  }

  /** The person's Chrome when they allow it soon enough, else the other browser. */
  private async choose(): Promise<Link> {
    const question = await this.ask()
    if (question !== undefined) {
      if (question.state === 'open' && !question.waited) {
        question.waited = true
        let timer: ReturnType<typeof setTimeout> | undefined
        await Promise.race([question.answered, new Promise((resolve) => { timer = setTimeout(resolve, this.options.askMs ?? ASK_MS) })])
        clearTimeout(timer)
      }
      const own = await this.usable(question)
      if (own !== undefined) return this.adopt(own)
    }
    return this.adopt(await this.dial(await this.endpoint(), this.options.own === undefined))
  }

  /** Ask the person's Chrome for a connection, once for each time it runs. The question stays until they answer. */
  private async ask(): Promise<Question | undefined> {
    const url = await this.options.own?.()
    if (url === undefined || this.isClosed() || url === this.refusal.by) return undefined
    if (this.question?.url === url) return this.question
    // Chrome was started anew, so the one that was asked before is gone.
    this.question?.link?.socket.terminate()
    const question: Question = { url, state: 'open', answered: Promise.resolve(), link: undefined, waited: false, restUntil: 0 }
    question.answered = this.dial(url, true).then((link) => {
      question.state = 'allowed'
      question.link = link
    }, (error: unknown) => {
      // Anything but their "no" says nothing about what they want; this run of Chrome is left alone either way.
      question.state = error instanceof ChromeDeclinedError ? 'refused' : 'unusable'
    })
    this.question = question
    return question
  }

  /** The connection the person allowed, when it is open and answers. */
  private async usable(question: Question): Promise<Link | undefined> {
    const { link } = question
    if (link === undefined || Date.now() < question.restUntil) return undefined
    if (await this.answers(link, this.options.requestMs ?? ALIVE_MS.first)) return link
    question.restUntil = Date.now() + REST_MS
    return undefined
  }

  /** Let every client work in a browser from now on. */
  private adopt(link: Link): Link {
    if (link.socket.readyState !== WebSocket.OPEN) {
      throw new BrowserSessionError(`the browser of these tools closed the connection. Nothing was done. ${TRY_AGAIN}`, 'BROWSER_UNAVAILABLE')
    }
    this.connections++
    this.upstream = link
    void this.readSaveFolder(link)
    return link
  }

  /**
   * Open one connection.
   * @param url - the browser's endpoint; read anew every time, since a browser gets a new port each time it starts.
   * @param own - whether it is the person's Chrome, which opens the connection only when they allow it.
   */
  private async dial(url: string, own: boolean): Promise<Link> {
    if (this.isClosed()) throw new BrowserSessionError('Chrome relay closed', 'BROWSER_CLOSED')
    // Asking again on every try would put the question back on the screen of a person who just answered it.
    if (url === this.refusal.by) throw declined()
    const socket = this.connect(url)
    this.dialled.add(socket)
    const limit = own ? undefined : setTimeout(() => { socket.terminate() }, HANDSHAKE_MS)
    await new Promise<void>((resolve, reject) => {
      const cleanup = (): void => {
        clearTimeout(limit)
        socket.off('open', onOpen)
        socket.off('error', onError)
      }
      const onOpen = (): void => { cleanup(); resolve() }
      // Every way a connection fails to open ends here, also one that is closed without an answer.
      const onError = (error: Error): void => {
        cleanup()
        // Terminating a socket that is not open reports an error once more.
        socket.on('error', () => {})
        // Only an answer is a "no"; a connection that just ends may mean that Chrome quit.
        if (own && /Unexpected server response/iu.test(error.message)) {
          this.refusal.by = url
          reject(declined())
          return
        }
        reject(new BrowserSessionError(
          own
            ? 'Chrome is not running or remote debugging is off; open Chrome and allow it at chrome://inspect/#remote-debugging'
            // This browser is not the person's, so nothing about their Chrome helps.
            : `the separate browser of these tools did not answer. ${TRY_AGAIN}`,
          'BROWSER_UNAVAILABLE',
          { cause: error },
        ))
      }
      socket.once('open', onOpen)
      socket.once('error', onError)
    }).finally(() => { this.dialled.delete(socket) })
    if (this.isClosed()) {
      socket.close()
      throw new BrowserSessionError('Chrome relay closed', 'BROWSER_CLOSED')
    }
    const link: Link = { url, own, socket }
    socket.on('message', (data: RawData) => { this.deliver(link, textOf(data)) })
    socket.on('close', () => {
      // Chrome quit or revoked the connection: what was allowed is gone, and it may be asked again.
      if (this.question?.link === link) this.question = undefined
      if (this.upstream === link) this.loseUpstream()
      else this.rejectRelayPending(link)
    })
    socket.on('error', () => { socket.close() })
    return link
  }

  /** Forget everything about the browser in use and send its clients away; they come back to the next one. */
  private loseUpstream(): void {
    const link = this.upstream
    this.upstream = undefined
    // A Session that ended will not ask for its addresses any more.
    const waiting = [...this.left].filter(([, { timer }]) => timer === undefined).map(([key]) => key)
    const keys = new Set([...waiting, ...[...this.clients.values()].map(({ key }) => key)])
    for (const key of keys) {
      if (key === undefined) continue
      const open = [...this.targetsOf(key)].map(target => this.addresses.get(target) ?? '').filter(url => /^(?:https?|file):/iu.test(url))
      if (open.length > 0) this.lost.set(key, [...new Set(open)])
    }
    for (const { timer } of this.left.values()) clearTimeout(timer)
    this.left.clear()
    this.pending.clear()
    if (link !== undefined) this.rejectRelayPending(link)
    this.sessionOwner.clear()
    this.contextOwner.clear()
    this.targetOwner.clear()
    this.creations = []
    this.disposedContexts.clear()
    this.sharedSessions.clear()
    this.offers.clear()
    this.attachments.clear()
    this.silent.clear()
    this.addresses.clear()
    this.openers.clear()
    this.downloads.clear()
    this.tellsDownloads = false
    clearTimeout(this.direct)
    this.direct = undefined
    for (const state of [...this.clients.values()]) {
      state.released = true
      state.queued.length = 0
      state.sessions.clear()
      state.contexts.clear()
      state.targets.clear()
      state.socket.close(1011, 'Chrome closed the connection')
    }
    this.clients.clear()
  }

  /** Every target that belongs to a Session, also while its server is being started again. */
  private targetsOf(key: string): Set<string> {
    const targets = new Set(this.left.get(key)?.targets)
    for (const client of this.clients.values()) if (client.key === key) for (const target of client.targets) targets.add(target)
    return targets
  }

  /** A server that was started again gets the tabs back that it had. */
  private giveBack(state: ClientState): void {
    if (state.key === undefined) return
    const left = this.left.get(state.key)
    if (left === undefined) return
    clearTimeout(left.timer)
    this.left.delete(state.key)
    for (const target of left.targets) {
      if (this.targetOwner.has(target)) continue
      state.targets.add(target)
      this.targetOwner.set(target, state)
    }
  }

  /** Close what a Session that ended left open in a browser started here. */
  private async closeTabs(key: string): Promise<void> {
    const left = this.left.get(key)
    this.left.delete(key)
    if (left === undefined || this.inOwn || this.options.closesTabs?.() !== true) return
    const answer = await this.request('Target.getTargets', { filter: [{ type: 'page' }, { exclude: true }] }).catch(() => undefined)
    const pages = (answer?.result?.targetInfos ?? []).flatMap(({ targetId, type }) => type === 'page' && targetId !== undefined ? [targetId] : [])
    const old = pages.filter(target => left.targets.has(target) && !this.targetOwner.has(target))
    // A browser without a tab would end.
    if (old.length === pages.length) old.shift()
    for (const targetId of old) {
      this.addresses.delete(targetId)
      this.send('Target.closeTarget', { targetId })
    }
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
    const upstream = this.upstream?.socket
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

    // Downloads are told to everybody, and where they go is the person's setting: one client must not change it for all.
    if (message.method === 'Browser.setDownloadBehavior' || message.method === 'Page.setDownloadBehavior') {
      const context = message.params?.browserContextId
      if (message.params?.['behavior'] !== 'default' && (typeof context !== 'string' || this.contextOwner.get(context) !== state)) {
        this.replyError(state, message.id, -32001, 'The download folder belongs to the person')
        return undefined
      }
      if (message.params?.['eventsEnabled'] === true) this.tellsDownloads = true
      // It would bring the window back while another client's download is about to begin. A client may also name the
      // person's profile by its id.
      if (this.direct !== undefined && (typeof context !== 'string' || this.contextOwner.get(context) !== state)) {
        this.sendToClient(state, JSON.stringify({ id: message.id, result: {} }))
        return undefined
      }
    }
    if (message.method !== undefined && MAY_DOWNLOAD.test(message.method)) this.saveDirectly()

    // A tab that another Session works in is not closed after the one that opened it.
    if (message.sessionId !== undefined && message.method !== undefined && WORK.test(message.method)) {
      const worked = this.attachments.get(message.sessionId)?.targetId
      if (worked !== undefined) for (const [key, left] of this.left) if (key !== state.key) left.targets.delete(worked)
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
    const upstream = this.upstream?.socket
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

  private deliver(link: Link, text: string): void {
    let message: CdpMessage
    try { message = JSON.parse(text) as CdpMessage } catch { return }
    if (typeof message.id === 'number' && message.id >= RELAY_IDS) {
      const relayRequest = this.relayPending.get(message.id)
      if (relayRequest !== undefined) {
        this.relayPending.delete(message.id)
        clearTimeout(relayRequest.timer)
        relayRequest.resolve(message)
      }
      return
    }
    // A browser that is kept aside serves nobody.
    if (link !== this.upstream) return
    if (typeof message.id === 'number') {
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
      if (!this.addresses.has(message.result.targetId)) this.addresses.set(message.result.targetId, owner.creation?.url ?? '')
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
    if (message.method === 'Browser.downloadWillBegin' || message.method === 'Browser.downloadProgress') {
      this.deliverDownload(message, text)
      return
    }
    const about = message.params?.targetInfo
    if (about?.targetId !== undefined && about.openerId !== undefined && !this.openers.has(about.targetId)) {
      this.openers.set(about.targetId, about.openerId)
      if (this.openers.size > MAX_OPENERS) for (const oldest of this.openers.keys()) { this.openers.delete(oldest); break }
    }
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
        const offer = this.offers.get(targetId)?.shift()
        const offered = offer?.client
        if (this.offers.get(targetId)?.length === 0) this.offers.delete(targetId)
        if (offer?.withdrawn === true || offered?.released === true) {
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
        this.noteAddress(targetInfo)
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
          this.noteAddress(targetInfo)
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
      // Also the page of a Session whose server is being started again, or that ended: it is not open any more.
      if (message.method === 'Target.targetDestroyed' && typeof targetId === 'string') this.addresses.delete(targetId)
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

  /** Remember where a client's page is, so that it can be told when the browser is lost. */
  private noteAddress(info: TargetInfo | undefined): void {
    if (info?.type === 'page' && info.targetId !== undefined) this.addresses.set(info.targetId, info.url ?? '')
  }

  /** Learn whether the browser would ask where to save a file. */
  private async readSaveFolder(link: Link): Promise<void> {
    this.saving = { folder: this.saving.folder, at: Date.now() }
    const folder = await this.options.saveFolder?.(link.own).catch(() => undefined)
    if (this.upstream === link) this.saving = { folder, at: Date.now() }
  }

  /** Have the files of the work that goes on saved without a window, when the browser would show one. */
  private saveDirectly(): void {
    const link = this.upstream
    if (link === undefined || !this.tellsDownloads) return
    if (Date.now() - this.saving.at > SAVE_FOLDER_MS) void this.readSaveFolder(link)
    const { folder } = this.saving
    if (folder === undefined) return
    // Under its id no file can replace another one; it gets its name when it is complete.
    if (this.direct === undefined) this.send('Browser.setDownloadBehavior', { behavior: 'allowAndName', downloadPath: folder, eventsEnabled: true })
    clearTimeout(this.direct)
    this.direct = setTimeout(() => { this.endDirect() }, this.options.directMs ?? DIRECT_MS)
    this.direct.unref()
  }

  /** Give downloads back to the person's own setting; those on their way are not disturbed. */
  private endDirect(): void {
    if (this.direct === undefined) return
    clearTimeout(this.direct)
    this.direct = undefined
    if (this.connected) this.send('Browser.setDownloadBehavior', { behavior: 'default', eventsEnabled: true })
  }

  /**
   * Tell of a download only the client whose page it came from. One from a tab several clients share, or from a frame
   * Chrome does not name, goes to all: each server keeps only what its own work started, and drops the rest unseen.
   */
  private deliverDownload(message: CdpMessage, text: string): void {
    const guid = message.params?.['guid']
    if (typeof guid !== 'string') return
    let client = this.downloads.get(guid)?.client
    if (message.method === 'Browser.downloadWillBegin') {
      let target = message.params?.['frameId'] as string | undefined
      for (let step = 0; step < 5 && target !== undefined && client === undefined; step++) {
        client = this.targetOwner.get(target)
        target = this.openers.get(target)
      }
      const name = message.params?.['suggestedFilename']
      this.downloads.set(guid, { client, at: Date.now(), name: typeof name === 'string' ? name : '' })
    } else if (message.params?.['state'] === 'inProgress') {
      const running = this.downloads.get(guid)
      if (running !== undefined) running.at = Date.now()
    } else {
      const name = this.downloads.get(guid)?.name
      this.downloads.delete(guid)
      const file = message.params?.['filePath']
      if (message.params?.['state'] === 'completed' && name !== undefined && typeof file === 'string' && basename(file) === guid) {
        void giveName(file, name).then((filePath) => {
          this.tellDownload(client, JSON.stringify({ ...message, params: { ...message.params, filePath } }))
        })
        return
      }
    }
    this.tellDownload(client, text)
  }

  private tellDownload(client: ClientState | undefined, text: string): void {
    if (client !== undefined) this.sendToClient(client, text)
    else for (const other of this.clients.values()) this.sendToClient(other, text)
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
    const offer: Offer = { client, withdrawn: false }
    this.offers.set(targetId, [...this.offers.get(targetId) ?? [], offer])
    // A tab that closed meanwhile is offered to nobody.
    const asked = this.request('Target.attachToTarget', { targetId, flatten: true }, this.upstream, 10 * REQUEST_MS).catch(() => undefined).then((answer) => {
      if (answer !== undefined && answer.error === undefined) return
      const rest = (this.offers.get(targetId) ?? []).filter(other => other !== offer)
      if (rest.length > 0) this.offers.set(targetId, rest)
      else this.offers.delete(targetId)
      client.offered.delete(targetId)
    })
    // One that hangs must not hold up the others. If it attaches later after all, the session is let go.
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([asked, new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        offer.withdrawn = true
        client.offered.delete(targetId)
        resolve()
      }, this.options.requestMs ?? OFFER_MS)
    })])
    clearTimeout(timer)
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
      if (type !== 'tab' || typeof targetId !== 'string' || !this.targetVisibleTo(client, info)) return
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
    if (state.key !== undefined && state.targets.size > 0) {
      const left = this.left.get(state.key) ?? { targets: new Set<string>() }
      for (const targetId of state.targets) left.targets.add(targetId)
      this.left.set(state.key, left)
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

    if (!this.connected) {
      for (const [id, owner] of this.pending) if (owner.client === state) this.pending.delete(id)
      return
    }

    // Turn off global auto-attach and target discovery when the last client (or last client using them) disconnects.
    if (this.clients.size === 0) {
      this.endDirect()
      this.send('Target.setAutoAttach', { autoAttach: false, waitForDebuggerOnStart: false, flatten: true })
      this.send('Target.setDiscoverTargets', { discover: false })
      // Nobody is left to tell, and the person's own downloads are no business of the relay.
      if (this.tellsDownloads && this.downloading === 0) {
        this.tellsDownloads = false
        this.send('Browser.setDownloadBehavior', { behavior: 'default', eventsEnabled: false })
      }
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

  /** Whether a browser answers over its open connection. */
  private async answers(link: Link, timeoutMs: number): Promise<boolean> {
    return this.request('Browser.getVersion', {}, link, timeoutMs).then(() => true, () => false)
  }

  /** Send a relay-owned command and await its CDP response, for a limited time. */
  private request(
    method: string, params: Record<string, unknown>, link: Link | undefined = this.upstream,
    timeoutMs: number = this.options.requestMs ?? REQUEST_MS,
  ): Promise<CdpMessage> {
    if (link?.socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new BrowserSessionError('Chrome connection is not open', 'BROWSER_CLOSED'))
    }
    const id = this.nextRelayId++
    return new Promise<CdpMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.relayPending.delete(id)
        reject(new BrowserSessionError(`the browser did not answer ${method}`, 'BROWSER_UNAVAILABLE'))
      }, timeoutMs)
      timer.unref()
      this.relayPending.set(id, { link, timer, resolve, reject })
      link.socket.send(JSON.stringify({ id, method, params }))
    })
  }

  /** Send the relay's own fire-and-forget command; its answer is dropped. */
  private send(method: string, params: Record<string, unknown>, sessionId?: string): void {
    const socket = this.upstream?.socket
    if (socket?.readyState !== WebSocket.OPEN) return
    socket.send(JSON.stringify({ id: this.nextRelayId++, method, params, ...sessionId === undefined ? {} : { sessionId } }))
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

  private rejectRelayPending(link: Link): void {
    for (const [id, pending] of this.relayPending) {
      if (pending.link !== link) continue
      this.relayPending.delete(id)
      clearTimeout(pending.timer)
      pending.reject(new BrowserSessionError('Chrome closed the connection', 'BROWSER_CLOSED'))
    }
  }
}
