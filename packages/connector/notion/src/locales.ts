/** The Plugins page text that names Notion; the shared account copy comes from the account surfaces' dictionary. */
import type { McpAccountCopy } from '@hackdevcode/dsh-mcp-account'

/** Every language the Web app ships. */
type ShippedText = Readonly<Record<'en', string>>

/** Notion's account text in every shipped language. */
export const COPY: McpAccountCopy<ShippedText> = {
  title: {
    en: 'Notion account',
  },
  connect: {
    en: 'Connect Notion',
  },
  activation: {
    title: {
      en: 'Connect your Notion account',
    },
    body: {
      en: 'The Notion plugin is on. Connect your Notion account to use it in conversations.',
    },
  },
  detail: {
    disconnected: {
      en: 'Connect your Notion account to search, read, and edit the pages and databases you authorize, right from a conversation.',
    },
    waitingBrowser: {
      en: 'The Notion authorization page is open. Confirm in Notion, then come back here to see the result.',
    },
    authorizing: {
      en: 'Finishing authorization with Notion.',
    },
    connecting: {
      en: 'Connecting to Notion.',
    },
    connected: {
      en: 'Ask the agent to use Notion directly in a conversation.',
    },
    rejected: {
      en: 'Notion no longer accepts the current authorization. Connect again.',
    },
    scope: {
      en: 'The current authorization lacks required permissions. Confirm them in Notion when you connect again.',
    },
  },
  signOut: {
    title: {
      en: 'Sign out of Notion?',
    },
    body: {
      en: 'This deletes the Notion authorization DSH saved, so conversations can no longer use Notion. To revoke the connection on Notion\'s side, use Notion\'s settings.',
    },
  },
  notice: {
    connected: {
      en: 'Notion connected',
    },
    signedOut: {
      en: 'Signed out of Notion',
    },
  },
}
