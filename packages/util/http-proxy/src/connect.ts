/**
 * Connections that are kept while an agent works, and that come about although one attempt or one address lookup gets
 * stuck. Nothing of a request is sent before its connection stands, so trying several ways at once repeats nothing.
 * @module @hackdevcode/dsh-http-proxy/connect
 */

import { lookup as systemLookup } from 'node:dns'
import type { LookupAddress, LookupOptions } from 'node:dns'
import type { LookupFunction } from 'node:net'
import type { Agent, buildConnector } from 'undici'

/**
 * How long an unused connection stays open. undici closes it after four seconds, so nearly every step after a tool call
 * needed a new one. Servers and routers keep idle ones for a minute and more; it stays well below that, because a request
 * over a connection that was lost without a word waits for minutes.
 */
const KEEP_IDLE_MS = 25_000
/** When the system starts asking whether an unused connection is still there. */
const PROBE_AFTER_MS = 8_000

/** When a further attempt starts while none has succeeded. The second goes to IPv4 only: IPv6 is what most often hangs. */
const ATTEMPTS: readonly { readonly afterMs: number; readonly ipv4: boolean }[] = [
  { afterMs: 0, ipv4: false }, { afterMs: 1_200, ipv4: true }, { afterMs: 5_000, ipv4: false },
]

/** An address lookup that takes longer than this is answered with what the name stood for last. */
const LOOKUP_PATIENCE_MS = 1_500
const MAX_NAMES = 200
/** After this time a name may stand for another machine, for example in another network. */
const REMEMBER_MS = 5 * 60_000

/** Failures of a line or a name server that a moment later may not happen again. */
const PASSING: ReadonlySet<string> = new Set([
  'UND_ERR_CONNECT_TIMEOUT', 'ETIMEDOUT', 'ECONNRESET', 'ENETUNREACH', 'EHOSTUNREACH', 'EAI_AGAIN', 'ENETDOWN', 'UND_ERR_SOCKET',
])

/** Failures of a lookup that say nothing about the name. */
const UNANSWERED: ReadonlySet<string> = new Set(['EAI_AGAIN', 'ETIMEOUT', 'ESERVFAIL', 'ECONNREFUSED'])

function codeOf(error: Error): string {
  return 'code' in error ? String(error.code) : ''
}

type Answer = [address: string | LookupAddress[], family: number]
/** The part of `dns.lookup` that connections use; a list of all addresses comes without a family. */
type Lookup = (
  name: string, options: LookupOptions, done: (error: NodeJS.ErrnoException | null, ...found: Answer) => void,
) => void

/**
 * A lookup that remembers what each name stood for and falls back on it when the name server is slow or silent.
 * @param lookup - the system's lookup.
 * @param patienceMs - how long the name server gets once an answer is remembered.
 * @returns the lookup for new connections.
 */
export function rememberingLookup(
  lookup: Lookup = systemLookup,
  patienceMs: number = LOOKUP_PATIENCE_MS,
): LookupFunction {
  const known = new Map<string, { readonly found: Answer; readonly at: number }>()
  return (name, options, done) => {
    const key = JSON.stringify([name, options.all, options.family, options.hints])
    const kept = known.get(key)
    const last = kept !== undefined && Date.now() - kept.at < REMEMBER_MS ? kept.found : undefined
    let answered = false
    const answer = (error: NodeJS.ErrnoException | null, found: Answer): void => {
      if (answered) return
      answered = true
      clearTimeout(patience)
      done(error, ...found)
    }
    const patience = last === undefined ? undefined : setTimeout(() => { answer(null, last) }, patienceMs)
    lookup(name, options, (error, address, family) => {
      if (error === null) {
        // The newest names stay.
        known.delete(key)
        known.set(key, { found: [address, family], at: Date.now() })
        const [oldest] = known.keys()
        if (known.size > MAX_NAMES && oldest !== undefined) known.delete(oldest)
        answer(null, [address, family])
      } else if (last !== undefined && UNANSWERED.has(codeOf(error))) answer(null, last)
      else {
        // The name server says that there is no such name: what it once stood for is somebody else's now.
        if (!UNANSWERED.has(codeOf(error))) known.delete(key)
        answer(error, [address, family])
      }
    })
  }
}

interface Destroyable { destroy(): unknown }

function isDestroyable(value: unknown): value is Destroyable {
  return typeof value === 'object' && value !== null && 'destroy' in value && typeof value.destroy === 'function'
}

/** One attempt; undici's own connector hands back the socket it is connecting, which its types do not say. */
type Attempt = (options: buildConnector.Options, done: buildConnector.Callback) => unknown

/**
 * A connector that starts another attempt when the ones before it take long or fail in passing, and uses the first that
 * succeeds.
 * @param connect - makes one attempt, over any address or over IPv4 only.
 * @param attempts - when each attempt starts.
 * @returns the connector.
 */
export function persistentConnector(
  connect: Readonly<Record<'any' | 'ipv4', Attempt>>,
  attempts: readonly { readonly afterMs: number; readonly ipv4: boolean }[] = ATTEMPTS,
): buildConnector.connector {
  return (options, callback) => {
    let settled = false, running = 0, next = 0
    let failure: Error | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const pending = new Set<Destroyable>()
    const started = Date.now()
    const settle = (...result: Parameters<buildConnector.Callback>): void => {
      settled = true
      clearTimeout(timer)
      // The attempts that still hang would hold up the end of the process.
      for (const socket of pending) if (socket !== result[1]) socket.destroy()
      pending.clear()
      callback(...result)
    }
    const start = (): void => {
      clearTimeout(timer)
      const attempt = attempts[next++]
      if (attempt === undefined) return
      running++
      // A socket that is to be upgraded cannot be shared by two attempts.
      if (next < attempts.length && options.httpSocket === undefined) schedule()
      const done: buildConnector.Callback = (error, socket) => {
        running--
        if (settled) {
          // Another attempt was faster.
          socket?.destroy()
          return
        }
        if (error === null) {
          settle(null, socket)
          return
        }
        // An attempt over IPv4 alone may fail because the server has no such address, which says nothing about it.
        if (!attempt.ipv4 || failure === undefined) failure = error
        if (!attempt.ipv4 && !PASSING.has(codeOf(error))) settle(error, null)
        else if (running === 0 && (next >= attempts.length || options.httpSocket !== undefined)) settle(failure, null)
      }
      try {
        const socket = connect[attempt.ipv4 ? 'ipv4' : 'any'](options, done)
        if (!settled && isDestroyable(socket)) pending.add(socket)
      } catch (error) {
        // A wrong setting of the secure connection, which no further attempt changes.
        clearTimeout(timer)
        next = attempts.length
        running--
        settle(error instanceof Error ? error : new Error(String(error)), null)
      }
    }
    const schedule = (): void => {
      const due = attempts[next]
      if (due !== undefined) timer = setTimeout(start, Math.max(0, started + due.afterMs - Date.now()))
    }
    start()
  }
}

/**
 * What an undici agent needs for connections of this kind.
 * @param undici - the library, which its caller loads.
 * @param undici.buildConnector - makes the single attempts.
 * @param allowH2 - whether HTTP/2 may be negotiated.
 * @returns options for the agent or pool.
 */
export function steadyConnections(
  undici: { readonly buildConnector: typeof buildConnector }, allowH2?: boolean,
): Pick<Agent.Options, 'connect' | 'keepAliveTimeout'> {
  const lookup = rememberingLookup()
  const make = (family?: 4): buildConnector.connector => undici.buildConnector({
    lookup, keepAliveInitialDelay: PROBE_AFTER_MS, ...family === undefined ? {} : { family }, ...allowH2 === undefined ? {} : { allowH2 },
  })
  return { keepAliveTimeout: KEEP_IDLE_MS, connect: persistentConnector({ any: make(), ipv4: make(4) }) }
}
