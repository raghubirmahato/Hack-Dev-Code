/** Refreshing a connector's tokens through the real MCP SDK flow, with the service's answers scripted. */
import { describe, expect, it, vi } from 'vitest'
import { StreamableHTTPClientTransport, UnauthorizedError } from '@modelcontextprotocol/client'
import type { FetchLike } from '@modelcontextprotocol/client'
import { ConnectorAuth } from '../src/oauth.ts'
import type { ConnectorGrant, GrantStore } from '../src/index.ts'

const SERVER = 'https://mcp.example.test/mcp'
const ISSUER = 'https://mcp.example.test'
const REDIRECT = 'http://127.0.0.1:3080/mcp/oauth/callback'

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function signIn(change: Partial<ConnectorGrant> = {}): ConnectorGrant {
  return {
    redirectUrl: REDIRECT, client: { client_id: 'client-1' },
    tokens: { access_token: 'old', refresh_token: 'refresh-1', token_type: 'Bearer' }, ...change,
  }
}

/** One connector whose service answers its token address with `token`. */
function connector(grant: ConnectorGrant, token: () => Response | Promise<Response>, redirect = REDIRECT) {
  const grants = new Map([['notion', grant]])
  const store: GrantStore = {
    read: id => Promise.resolve(grants.get(id)),
    write: (id, change) => { grants.set(id, change(grants.get(id))); return Promise.resolve() },
    remove: (id) => { grants.delete(id); return Promise.resolve() },
  }
  const changed = vi.fn<(id: string) => void>()
  const refreshes: string[] = []
  const fetchFn: FetchLike = async (url, init) => {
    const { pathname } = new URL(url)
    if (pathname === '/.well-known/oauth-authorization-server') {
      return json({
        issuer: ISSUER, authorization_endpoint: `${ISSUER}/authorize`, token_endpoint: `${ISSUER}/token`,
        response_types_supported: ['code'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'],
      })
    }
    if (pathname === '/token') {
      refreshes.push(new URLSearchParams(init?.body as URLSearchParams).get('refresh_token') ?? '')
      return token()
    }
    return new Response('', { status: 404 })
  }
  const auth = new ConnectorAuth(store, () => redirect, changed)
  const refused = () => ({ response: new Response('', { status: 401 }), serverUrl: new URL(SERVER), fetchFn })
  return { auth, grants, changed, refreshes, fetchFn, refused, stored: () => grants.get('notion') }
}

describe('ConnectorAuth.connection', () => {
  it.each(['invalid_grant', 'invalid_client'])('ends the sign-in when the service answers %s', async (error) => {
    const { auth, changed, refused, stored } = connector(signIn(), () => json({ error }, 400))
    const connection = auth.connection('notion')
    expect(await connection.token()).toBe('old')
    await expect(connection.onUnauthorized(refused())).rejects.toMatchObject({ code: error })
    expect(await auth.signedIn('notion')).toBe(false)
    expect(stored()?.client?.client_id).toBe(error === 'invalid_client' ? undefined : 'client-1')
    expect(changed).toHaveBeenCalledWith('notion')
  })

  it('keeps a client the person registered when the service answers invalid_client', async () => {
    const { auth, refused, stored } = connector(
      signIn({ preRegistered: true, redirectUrl: 'http://127.0.0.1:9/cb' }), () => json({ error: 'invalid_client' }, 401),
    )
    const connection = auth.connection('notion')
    await connection.token()
    await expect(connection.onUnauthorized(refused())).rejects.toThrow()
    expect(stored()).toMatchObject({ preRegistered: true, client: { client_id: 'client-1' } })
    expect(stored()?.tokens).toBeUndefined()
  })

  it.each([
    ['cannot be reached', () => Promise.reject(new TypeError('fetch failed'))],
    ['answers with a server error', () => json({ error: 'server_error' }, 503)],
    ['answers unauthorized_client', () => json({ error: 'unauthorized_client' }, 400)],
  ])('keeps the tokens when the service %s', async (_case, token) => {
    // The app now runs at another address: a refresh does not need the callback.
    const { auth, refused, stored } = connector(signIn(), token, 'http://127.0.0.1:4000/cb')
    const connection = auth.connection('notion')
    await connection.token()
    await expect(connection.onUnauthorized(refused())).rejects.toThrow()
    expect(stored()?.tokens).toMatchObject({ access_token: 'old', refresh_token: 'refresh-1' })
    expect(stored()?.client?.client_id).toBe('client-1')
    expect(await auth.signedIn('notion')).toBe(true)
  })

  it('refreshes once for two calls refused together, and both succeed', async () => {
    const { auth, refreshes, fetchFn, stored } = connector(
      signIn(), () => json({ access_token: 'new', refresh_token: 'refresh-2', token_type: 'Bearer' }),
    )
    let waiting = 0
    const both: PromiseWithResolvers<undefined> = Promise.withResolvers()
    const accepted = vi.fn()
    const transport = new StreamableHTTPClientTransport(new URL(SERVER), {
      authProvider: auth.connection('notion'),
      fetch: async (url, init) => {
        if (new URL(url).pathname !== '/mcp') return fetchFn(url, init)
        if (new Headers(init?.headers).get('authorization') === 'Bearer new') {
          accepted()
          return new Response(null, { status: 202 })
        }
        if (++waiting === 2) both.resolve(undefined)
        await both.promise
        return new Response('', { status: 401 })
      },
    })
    await transport.start()
    const send = (id: number) => transport.send({ jsonrpc: '2.0', id, method: 'ping' })
    await Promise.all([send(1), send(2)])
    expect(accepted).toHaveBeenCalledTimes(2)
    expect(refreshes).toEqual(['refresh-1'])
    expect(stored()?.tokens).toMatchObject({ access_token: 'new', refresh_token: 'refresh-2' })
    await transport.close()
  })

  it('ends a refused sign-in that has no refresh token, without asking the service', async () => {
    const { auth, refreshes, refused, stored } = connector(
      signIn({ tokens: { access_token: 'old', token_type: 'Bearer' } }), () => json({}),
    )
    const connection = auth.connection('notion')
    await connection.token()
    await expect(connection.onUnauthorized(refused())).rejects.toBeInstanceOf(UnauthorizedError)
    expect(stored()?.tokens).toBeUndefined()
    expect(stored()?.client?.client_id).toBe('client-1')
    expect(refreshes).toEqual([])
  })

  it('does not bring back a sign-in removed while the service answered', async () => {
    const setup = connector(signIn(), async () => {
      await setup.auth.forget('notion')
      return json({ access_token: 'new', token_type: 'Bearer' })
    })
    const connection = setup.auth.connection('notion')
    await connection.token()
    await connection.onUnauthorized(setup.refused())
    expect(setup.stored()).toBeUndefined()
  })
})
