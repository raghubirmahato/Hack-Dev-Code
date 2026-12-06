import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DAEMON_URL_FILE, findDaemonHost, signInUrlOf, staysOnDaemon } from '../src/daemon-attach.ts'

const homes: string[] = []
afterEach(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }) })

function home(text?: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'daemon-attach-'))
  homes.push(dir)
  if (text !== undefined) writeFileSync(join(dir, DAEMON_URL_FILE), text)
  return dir
}

const LINE = 'hackdev web: http://127.0.0.1:3080/?token=abc123\n'
const answering = (status: number) => vi.fn(() => Promise.resolve(new Response(null, { status })))

describe('signInUrlOf', () => {
  it('takes the first loopback URL that carries a token', () => {
    expect(signInUrlOf(`noise\n${LINE}`)).toBe('http://127.0.0.1:3080/?token=abc123')
    expect(signInUrlOf('hackdev web: http://127.0.0.1:3080/')).toBeUndefined()
    expect(signInUrlOf('hackdev web: https://example.com/?token=x')).toBeUndefined()
  })
})

describe('findDaemonHost', () => {
  it('attaches when the sign-in address answers with the token redirect', async () => {
    const fetchImpl = answering(303)
    expect(await findDaemonHost(home(LINE), fetchImpl as never)).toEqual({
      origin: 'http://127.0.0.1:3080', signInUrl: 'http://127.0.0.1:3080/?token=abc123',
    })
    expect(fetchImpl).toHaveBeenCalledWith('http://127.0.0.1:3080/?token=abc123', expect.objectContaining({ redirect: 'manual' }))
  })

  it('starts its own Host without a file, with a stale token, or when nothing listens', async () => {
    expect(await findDaemonHost(home(), answering(303) as never)).toBeUndefined()
    expect(await findDaemonHost(home(LINE), answering(401) as never)).toBeUndefined()
    const refused = vi.fn(() => Promise.reject(new TypeError('fetch failed')))
    expect(await findDaemonHost(home(LINE), refused as never)).toBeUndefined()
  })
})

describe('staysOnDaemon', () => {
  it('keeps the window on the daemon origin only', () => {
    const daemon = { origin: 'http://127.0.0.1:3080', signInUrl: 'http://127.0.0.1:3080/?token=x' }
    expect(staysOnDaemon(daemon, 'http://127.0.0.1:3080/sessions/1')).toBe(true)
    expect(staysOnDaemon(daemon, 'http://127.0.0.1:4000/')).toBe(false)
    expect(staysOnDaemon(daemon, 'https://example.com/')).toBe(false)
    expect(staysOnDaemon(daemon, 'not a url')).toBe(false)
  })
})
