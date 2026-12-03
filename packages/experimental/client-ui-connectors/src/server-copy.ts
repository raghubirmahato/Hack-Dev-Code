/** The account copy of a custom MCP server, which names the server where a connector names its service. */
import type { LocalizedText } from '@hackdevcode/dsh-package-manifest'
import type { McpAccountCopy } from '@hackdevcode/dsh-mcp-account'

type Templates = McpAccountCopy<string>

/** The English copy, the only product language; `{name}` stands for the server name. */
const TEMPLATES = {
  en: {
    title: 'Account',
    connect: 'Connect',
    activation: { title: 'Connect {name}', body: 'Connect an account to use the tools of {name} in conversations.' },
    detail: {
      disconnected: 'Connect an account to use the tools of {name} in conversations.',
      waitingBrowser: 'The authorization page of {name} is open. Confirm there, then come back here to see the result.',
      authorizing: 'Finishing authorization with {name}.',
      connecting: 'Connecting to {name}.',
      connected: 'Ask the agent to use the tools of {name} in a conversation.',
      rejected: '{name} no longer accepts the current authorization. Connect again.',
      scope: 'The current authorization lacks permissions {name} requires. Confirm them when you connect again.',
    },
    signOut: { title: 'Sign out of {name}?', body: 'This deletes the authorization of {name} that Hack Dev Code saved, so conversations can no longer use its tools.' },
    notice: { connected: '{name} connected', signedOut: 'Signed out of {name}' },
  },
} satisfies Record<'en', Templates>

/**
 * Build the copy of one configured server's account.
 * @param name - the server name the copy shows.
 * @returns the account copy, which the Plugins page resolves to the active language.
 */
export function serverCopy(name: string): McpAccountCopy {
  const text = (pick: (copy: Templates) => string): LocalizedText => ({ en: pick(TEMPLATES.en).replaceAll('{name}', name) })
  return {
    title: text(copy => copy.title),
    connect: text(copy => copy.connect),
    activation: { title: text(copy => copy.activation.title), body: text(copy => copy.activation.body) },
    detail: {
      disconnected: text(copy => copy.detail.disconnected),
      waitingBrowser: text(copy => copy.detail.waitingBrowser),
      authorizing: text(copy => copy.detail.authorizing),
      connecting: text(copy => copy.detail.connecting),
      connected: text(copy => copy.detail.connected),
      rejected: text(copy => copy.detail.rejected),
      scope: text(copy => copy.detail.scope),
    },
    signOut: { title: text(copy => copy.signOut.title), body: text(copy => copy.signOut.body) },
    notice: { connected: text(copy => copy.notice.connected), signedOut: text(copy => copy.notice.signedOut) },
  }
}
