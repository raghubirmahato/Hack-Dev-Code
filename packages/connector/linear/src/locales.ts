/** The Plugins page text that names Linear; the shared account copy comes from the account surfaces' dictionary. */
import type { McpAccountCopy } from '@hackdevcode/dsh-mcp-account'

/** Every language the Web app ships. */
type ShippedText = Readonly<Record<'en', string>>

/** Linear's account text in every shipped language. */
export const COPY: McpAccountCopy<ShippedText> = {
  title: {
    en: 'Linear account',
  },
  connect: {
    en: 'Connect Linear',
  },
  activation: {
    title: {
      en: 'Connect your Linear account',
    },
    body: {
      en: 'The Linear plugin is on. Connect your Linear account to use it in conversations.',
    },
  },
  detail: {
    disconnected: {
      en: 'Connect your Linear account to find, create, and update issues, projects, and comments right from a conversation.',
    },
    waitingBrowser: {
      en: 'The Linear authorization page is open. Confirm in Linear, then come back here to see the result.',
    },
    authorizing: {
      en: 'Finishing authorization with Linear.',
    },
    connecting: {
      en: 'Connecting to Linear.',
    },
    connected: {
      en: 'Ask the agent to use Linear directly in a conversation.',
    },
    rejected: {
      en: 'Linear no longer accepts the current authorization. Connect again.',
    },
    scope: {
      en: 'The current authorization lacks required permissions. Confirm them in Linear when you connect again.',
    },
  },
  signOut: {
    title: {
      en: 'Sign out of Linear?',
    },
    body: {
      en: 'This deletes the Linear authorization DSH saved, so conversations can no longer use Linear. To revoke the connection on Linear\'s side, use Linear\'s settings.',
    },
  },
  notice: {
    connected: {
      en: 'Linear connected',
    },
    signedOut: {
      en: 'Signed out of Linear',
    },
  },
}
