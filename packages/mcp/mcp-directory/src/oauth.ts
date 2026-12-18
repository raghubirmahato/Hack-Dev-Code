/**
 * OAuth sign-in for connectors: remote MCP servers that authorize with OAuth 2.1, PKCE and dynamic client
 * registration, or with a client the person registered with the server beforehand. The MCP SDK runs the protocol;
 * this module keeps what it produces (the registered client and the tokens) in a grant store and carries one sign-in
 * attempt from the authorization link to the browser callback.
 * @module
 */

import { randomBytes } from 'node:crypto'
import { auth as sdkAuth } from '@modelcontextprotocol/client'
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthClientProvider, OAuthTokens } from '@modelcontextprotocol/client'
import { McpDirectoryError } from './errors.ts'

/** How long an unfinished sign-in attempt can be finished from its browser callback. */
export const OAUTH_ATTEMPT_TTL_MS = 10 * 60_000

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

/** Sign-ins for connectors: starts and finishes authorization, and hands a connection its stored tokens. */
export class ConnectorAuth {
  private readonly attempts = new Map<string, Attempt>()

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
   * The sign-in a connection to one connector authenticates with.
   * @param id - the connector id.
   * @returns the provider the MCP transport reads tokens from and refreshes them through.
   */
  provider(id: string): OAuthClientProvider {
    const redirect = (): string => {
      const url = this.redirectUrl()
      if (url === undefined) {
        throw new McpDirectoryError('signing in needs the Web UI, which is not running', 'MCP_DIRECTORY_UNAVAILABLE')
      }
      return url
    }
    const attemptOf = (): Attempt | undefined => this.attemptOf(id)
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
        await store.write(id, () => ({ redirectUrl: redirect(), client }))
      },
      async tokens() {
        return (await store.read(id))?.tokens
      },
      async saveTokens(tokens) {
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
