/**
 * OAuth sign-in for connectors: remote MCP servers that authorize with OAuth 2.1, PKCE and dynamic client
 * registration, or with a client the person registered with the server beforehand. The MCP SDK runs the protocol;
 * this module keeps what it produces (the registered client and the tokens) in a grant store and carries one sign-in
 * attempt from the authorization link to the browser callback.
 * @module
 */

import { randomBytes } from 'node:crypto'
import {
  auth as sdkAuth, extractWWWAuthenticateParams, OAuthError, OAuthErrorCode, UnauthorizedError,
} from '@modelcontextprotocol/client'
import type {
  AuthProvider, FetchLike, OAuthClientInformationMixed, OAuthClientMetadata, OAuthClientProvider, OAuthTokens,
} from '@modelcontextprotocol/client'
import { McpDirectoryError } from './errors.ts'

/** How long an unfinished sign-in attempt can be finished from its browser callback. */
export const OAUTH_ATTEMPT_TTL_MS = 10 * 60_000

/** Longest wait for each answer while tokens are refreshed, so that a silent service does not hold up later calls for good. */
const REFRESH_REQUEST_TIMEOUT_MS = 30_000

/** What one connector's sign-in left behind. */
export interface ConnectorGrant {
  /** The callback address the client was registered with; a client registered for another address is not reused. */
  redirectUrl: string
  /** The client the authorization server registered for this app, or the one the person registered beforehand. */
  client?: OAuthClientInformationMixed | undefined
  /** The client was registered by the person, for their own callback address; it is used whatever the address. */
  preRegistered?: true | undefined
  /** The access and refresh tokens. */
  tokens?: OAuthTokens | undefined
}

/** A client the person registered with the authorization server, for servers without dynamic registration. */
export interface PreRegisteredClient {
  clientId: string
  /** The client secret, for a confidential client; kept in the credential store, never in configuration files. */
  clientSecret?: string | undefined
}

/** Where grants are kept; the plugin backs it with the credential store. */
export interface GrantStore {
  /**
   * Read one connector's grant.
   * @param id - the connector id.
   * @returns the grant, or `undefined` when the connector never signed in.
   */
  read(id: string): Promise<ConnectorGrant | undefined>
  /**
   * Replace one connector's grant.
   * @param id - the connector id.
   * @param change - receives the current grant and returns its replacement.
   */
  write(id: string, change: (current: ConnectorGrant | undefined) => ConnectorGrant): Promise<void>
  /**
   * Delete one connector's grant.
   * @param id - the connector id.
   */
  remove(id: string): Promise<void>
}

/** What one step of the authorization flow needs. */
export interface AuthStep {
  /** The connector's MCP address. */
  serverUrl: string
  /** The code the browser returned; absent when the flow is only starting. */
  authorizationCode?: string
  /** Where the refused request said the server describes its authorization. */
  resourceMetadataUrl?: URL
  /** The scope the refused request asked for. */
  scope?: string
  /** Sends the flow's requests; the global `fetch` when unset. */
  fetchFn?: FetchLike
}

/** Runs one step of the authorization flow; the MCP SDK's `auth` in production. */
export type AuthRunner = (
  provider: OAuthClientProvider, options: AuthStep,
) => Promise<'AUTHORIZED' | 'REDIRECT'>

interface Attempt {
  readonly state: string
  readonly serverUrl: string
  readonly expiresAt: number
  verifier?: string
  authorizeUrl?: string
}

/** What the MCP transport tells about a refused request. */
type UnauthorizedContext = Parameters<Required<AuthProvider>['onUnauthorized']>[0]

const INVALID_CLIENT: string = OAuthErrorCode.InvalidClient
const SIGN_IN_ENDED = new Set<string>([OAuthErrorCode.InvalidGrant, INVALID_CLIENT])

/** Whether the service itself said that this sign-in or this client is no longer good; nothing else ends a sign-in. */
function endsSignIn(error: unknown): error is OAuthError {
  return OAuthError.isInstance(error) && SIGN_IN_ENDED.has(error.code)
}

/** Sign-ins for connectors: starts and finishes authorization, and hands a connection its stored tokens. */
export class ConnectorAuth {
  private readonly attempts = new Map<string, Attempt>()
  /** The end of each connector's queue of refreshes. */
  private readonly refreshes = new Map<string, Promise<void>>()

  /**
   * @param store - where grants are kept.
   * @param redirectUrl - the browser callback address, or `undefined` while no Web server can receive it.
   * @param changed - called after a connector's tokens were saved or removed.
   * @param run - the authorization flow.
   */
  constructor(
    private readonly store: GrantStore,
    private readonly redirectUrl: () => string | undefined,
    private readonly changed: (id: string) => void,
    private readonly run: AuthRunner = sdkAuth,
  ) {}

  /**
   * The sign-in a connection to one connector authenticates with. Refused requests refresh the tokens one at a time
   * for all connections, because a service may end a sign-in whose refresh token is used twice. When the service says
   * the sign-in is over, its tokens are removed, so the connector asks for a new one.
   * @param id - the connector id.
   * @returns the provider the MCP transport reads tokens from and refreshes them through.
   */
  connection(id: string): Required<AuthProvider> {
    let handed: string | undefined
    return {
      token: async () => {
        handed = (await this.store.read(id))?.tokens?.access_token
        return handed
      },
      onUnauthorized: (context) => {
        const refused = handed
        const turn = (this.refreshes.get(id) ?? Promise.resolve()).then(() => this.refresh(id, refused, context))
        const settled = turn.then(() => {}, () => {})
        this.refreshes.set(id, settled)
        void settled.then(() => { if (this.refreshes.get(id) === settled) this.refreshes.delete(id) })
        return turn
      },
    }
  }

  /**
   * Replace the tokens of a refused request, unless an earlier refresh or a new sign-in already did.
   * @param id - the connector id.
   * @param refused - the access token the request carried.
   * @param context - the refusal, from the MCP transport.
   * @throws UnauthorizedError when only a new sign-in helps or the service could not be reached; the stored tokens are
   *   removed only in the first case.
   */
  private async refresh(id: string, refused: string | undefined, context: UnauthorizedContext): Promise<void> {
    const grant = await this.store.read(id)
    if (grant?.tokens === undefined) throw new UnauthorizedError()
    if (grant.tokens.access_token !== refused) return
    if (grant.tokens.refresh_token === undefined) {
      await this.endSignIn(id, grant, false)
      throw new UnauthorizedError()
    }
    const { resourceMetadataUrl, scope } = extractWWWAuthenticateParams(context.response)
    let result: 'AUTHORIZED' | 'REDIRECT'
    try {
      result = await this.run(this.provider(id, grant), {
        serverUrl: context.serverUrl.href,
        ...resourceMetadataUrl === undefined ? {} : { resourceMetadataUrl },
        ...scope === undefined ? {} : { scope },
        fetchFn: (url, init) => {
          const timeout = AbortSignal.timeout(REFRESH_REQUEST_TIMEOUT_MS)
          return context.fetchFn(url, { ...init, signal: init?.signal ? AbortSignal.any([timeout, init.signal]) : timeout })
        },
      })
    } catch (error) {
      if (endsSignIn(error)) await this.endSignIn(id, grant, error.code === INVALID_CLIENT)
      throw error
    }
    // The SDK also falls back to a new authorization after a network or server error, so this says nothing about the tokens.
    if (result !== 'AUTHORIZED') throw new UnauthorizedError()
  }

  /**
   * Remove tokens that no longer work; a newer sign-in is left alone.
   * @param id - the connector id.
   * @param ended - the grant holding the refused tokens.
   * @param dropClient - also remove the client, unless the person registered it.
   */
  private async endSignIn(id: string, ended: ConnectorGrant, dropClient: boolean): Promise<void> {
    if ((await this.store.read(id))?.tokens?.access_token !== ended.tokens?.access_token) return
    await this.store.write(id, (current = ended) => {
      if (current.tokens?.access_token !== ended.tokens?.access_token) return current
      const { tokens: _tokens, client, ...rest } = current
      return { ...rest, ...client === undefined || dropClient && current.preRegistered !== true ? {} : { client } }
    })
    this.changed(id)
  }

  /**
   * What the authorization flow reads and stores for one connector.
   * @param id - the connector id.
   * @param refreshing - the grant whose tokens are being refreshed. The flow then takes no part in an open sign-in
   *   attempt and cannot replace the grant's client or a newer sign-in; unset for a sign-in.
   * @returns the provider for one run of the flow.
   */
  provider(id: string, refreshing?: ConnectorGrant): OAuthClientProvider {
    const redirect = (): string => {
      const url = refreshing?.redirectUrl ?? this.redirectUrl()
      if (url === undefined) {
        throw new McpDirectoryError('signing in needs the Web UI, which is not running', 'MCP_DIRECTORY_UNAVAILABLE')
      }
      return url
    }
    const attemptOf = (): Attempt | undefined => refreshing === undefined ? this.attemptOf(id) : undefined
    const store = this.store
    const changed = this.changed
    return {
      get redirectUrl(): string { return redirect() },
      get clientMetadata(): OAuthClientMetadata {
        return {
          client_name: 'Hack Dev Code', redirect_uris: [redirect()], grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'], token_endpoint_auth_method: 'none',
        }
      },
      state: () => attemptOf()?.state ?? '',
      async clientInformation() {
        const grant = await store.read(id)
        if (grant === undefined) return undefined
        return grant.preRegistered === true || grant.redirectUrl === redirect() ? grant.client : undefined
      },
      async saveClientInformation(client) {
        await store.write(id, (current) => {
          // The SDK also saves the client it was given, to note which service it belongs to.
          if (current?.client?.client_id === client.client_id) return { ...current, client }
          return refreshing === undefined || current === undefined ? { redirectUrl: redirect(), client } : current
        })
      },
      async tokens() {
        return (await store.read(id))?.tokens
      },
      async saveTokens(tokens) {
        if (refreshing !== undefined) {
          // Signed out, or signed in anew, while the service answered.
          const current = (await store.read(id))?.tokens?.access_token
          if (current !== refreshing.tokens?.access_token) return
        }
        await store.write(id, current => ({
          redirectUrl: current?.redirectUrl ?? redirect(), client: current?.client,
          ...current?.preRegistered === true ? { preRegistered: true as const } : {}, tokens,
        }))
        changed(id)
      },
      redirectToAuthorization(url) {
        const attempt = attemptOf()
        if (attempt !== undefined) attempt.authorizeUrl = url.href
      },
      saveCodeVerifier(verifier) {
        const attempt = attemptOf()
        if (attempt !== undefined) attempt.verifier = verifier
      },
      codeVerifier() {
        const verifier = attemptOf()?.verifier
        if (verifier === undefined) {
          throw new McpDirectoryError('this sign-in was not started here; start it again', 'MCP_DIRECTORY_OAUTH_INVALID_STATE')
        }
        return verifier
      },
    }
  }

  /** Remove attempts whose callback can no longer finish them. */
  private pruneAttempts(now = Date.now()): void {
    for (const [id, attempt] of this.attempts) {
      if (attempt.expiresAt <= now) this.attempts.delete(id)
    }
  }

  /** One live attempt, discarding it once its callback TTL elapsed. */
  private attemptOf(id: string): Attempt | undefined {
    const attempt = this.attempts.get(id)
    if (attempt === undefined) return undefined
    if (attempt.expiresAt <= Date.now()) {
      this.attempts.delete(id)
      return undefined
    }
    return attempt
  }

  /**
   * Start signing in to a connector.
   * @param id - the connector id.
   * @param serverUrl - the connector's MCP address.
   * @param client - a client the person registered with the server, used instead of dynamic registration. A
   *   different client than the stored one drops the stored tokens.
   * @returns the link the person opens to approve access, or nothing when stored tokens already work.
   */
  async begin(id: string, serverUrl: string, client?: PreRegisteredClient): Promise<{ authorizeUrl?: string }> {
    if (client !== undefined) {
      const clientId = client.clientId.trim()
      if (clientId === '') {
        throw new McpDirectoryError('a pre-registered client needs its client id', 'MCP_DIRECTORY_INVALID_ARGUMENT')
      }
      const secret = client.clientSecret?.trim()
      const information: OAuthClientInformationMixed = { client_id: clientId, ...secret === undefined || secret === '' ? {} : { client_secret: secret } }
      const redirect = this.redirectUrl()
      if (redirect === undefined) {
        throw new McpDirectoryError('signing in needs the Web UI, which is not running', 'MCP_DIRECTORY_UNAVAILABLE')
      }
      await this.store.write(id, (current) => {
        const same = current?.preRegistered === true && current.client?.client_id === information.client_id
          && (current.client as { client_secret?: string }).client_secret === information.client_secret
        const kept = same && current.tokens !== undefined ? { tokens: current.tokens } : {}
        return { redirectUrl: redirect, client: information, preRegistered: true, ...kept }
      })
    }
    const now = Date.now()
    this.pruneAttempts(now)
    const attempt: Attempt = { state: randomBytes(24).toString('base64url'), serverUrl, expiresAt: now + OAUTH_ATTEMPT_TTL_MS }
    this.attempts.set(id, attempt)
    let result: 'AUTHORIZED' | 'REDIRECT'
    try {
      result = await this.run(this.provider(id), { serverUrl })
    } catch (error) {
      this.attempts.delete(id)
      throw error
    }
    if (result === 'AUTHORIZED') {
      this.attempts.delete(id)
      return {}
    }
    if (attempt.authorizeUrl === undefined) {
      this.attempts.delete(id)
      throw new McpDirectoryError('the server did not give an authorization link', 'MCP_DIRECTORY_OAUTH_FAILED')
    }
    return { authorizeUrl: attempt.authorizeUrl }
  }

  /**
   * Finish a sign-in from the browser callback.
   * @param state - the `state` the callback carried.
   * @param code - the authorization code the callback carried.
   * @returns the id of the connector that is now signed in.
   */
  async finish(state: string, code: string): Promise<string> {
    this.pruneAttempts()
    const found = [...this.attempts].find(([, attempt]) => attempt.state === state)
    if (found === undefined) {
      throw new McpDirectoryError('this sign-in link is no longer valid; start again', 'MCP_DIRECTORY_OAUTH_INVALID_STATE')
    }
    const [id, attempt] = found
    let result: 'AUTHORIZED' | 'REDIRECT'
    try {
      result = await this.run(this.provider(id), { serverUrl: attempt.serverUrl, authorizationCode: code })
    } finally {
      this.attempts.delete(id)
    }
    if (result !== 'AUTHORIZED') {
      throw new McpDirectoryError('the server did not accept the authorization code', 'MCP_DIRECTORY_OAUTH_FAILED')
    }
    return id
  }

  /**
   * Whether a connector has tokens.
   * @param id - the connector id.
   * @returns true once a sign-in finished and was not removed.
   */
  async signedIn(id: string): Promise<boolean> {
    return (await this.store.read(id))?.tokens !== undefined
  }

  /**
   * Sign out of a connector: drop its attempt, registered client and tokens.
   * @param id - the connector id.
   */
  async forget(id: string): Promise<void> {
    this.attempts.delete(id)
    await this.store.remove(id)
    this.changed(id)
  }
}
