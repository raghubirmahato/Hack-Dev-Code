/**
 * Configuration of the Telegram adapter.
 *
 * One row runs one Telegram account over MTProto: a bot (`account.type: 'bot'`, a BotFather token) or a user account
 * (`account.type: 'user'`, an exported session string). Every request and update goes through that one connection,
 * so there is no Bot API HTTP server in between.
 *
 * @module @hackdevcode/cordis-plugin-im-adapter-telegram/config
 */

import z from '@hackdevcode/schemastery'

/** A bot account, authorized with its BotFather token. */
export interface BotAccount {
  type: 'bot'
  /** `<bot id>:<secret>`; the part before the colon is the bot id. */
  token: string
}

/** A user account, authorized with a session string exported from an already logged-in client. */
export interface UserAccount {
  type: 'user'
  /** mtcute session string (`TelegramClient.exportSession()`); read only while no grant is stored yet. */
  session: string
}

export type TelegramAccount = BotAccount | UserAccount

/** Streaming settings. */
export interface StreamConfig {
  /**
   * Stream private chats of a bot through the platform's draft preview (`messages.setTyping` with a text or rich
   * draft action): the reader sees the answer grow without any message edit, and the final state is sent once as an
   * ordinary message. Groups, user accounts and a disabled `draft` stream by editing one published message instead.
   */
  draft: boolean
  /** Minimum interval between two draft updates. */
  draftIntervalMs: number
  /** Minimum interval between two edits of a published message; group edits are rate limited by the platform. */
  editIntervalMs: number
  /** Show the reader a button that stops the draft; a stopped draft stops intermediate publication. */
  canStop: boolean
}

/** Adapter configuration. */
export interface TelegramConfig {
  /** Application id of the MTProto client. */
  apiId: number
  /** Application hash paired with {@link apiId}. */
  apiHash: string
  /** The account this row logs in as. */
  account: TelegramAccount
  /** Connect to the test data centers instead of production. */
  testMode: boolean
  /**
   * Send rich messages (page blocks: headings, lists, tables, collapsible sections, inline button rows). `auto`
   * enables them for bot accounts only; a user account sends them only when this is `on`.
   */
  richMessages: 'auto' | 'on' | 'off'
  /** Streaming settings. */
  stream: StreamConfig
  /** Answer a button callback with an empty answer after this long unless a listener answered first; the platform waits about 15 s. */
  callbackAnswerMs: number
  /** Window in which messages of one album are collected into one inbound message. */
  messageGroupingMs: number
  /** Publish messages this account sent itself (user accounts; a bot never receives its own messages). */
  receiveOutgoing: boolean
  /** Show link previews of URLs in plain text messages. */
  linkPreview: boolean
}

export const BotAccount: z<BotAccount> = z.object({
  type: z.const('bot').required(),
  token: z.string().role('secret').required().description('BotFather \u7b7e\u53d1\u7684\u673a\u5668\u4eba token\uff08<bot id>:<secret>\uff09\u3002'),
})

export const UserAccount: z<UserAccount> = z.object({
  type: z.const('user').required(),
  session: z.string().role('secret').required().description('\u5df2\u767b\u5f55\u5ba2\u6237\u7aef\u5bfc\u51fa\u7684 mtcute session \u5b57\u7b26\u4e32\u3002'),
})

export const StreamConfig: z<StreamConfig> = z.object({
  draft: z.boolean().default(true).description('\u673a\u5668\u4eba\u79c1\u804a\u4f7f\u7528\u8349\u7a3f\u9884\u89c8\u6d41\u5f0f\u8f93\u51fa\u3002'),
  draftIntervalMs: z.natural().role('ms').default(300).description('\u4e24\u6b21\u8349\u7a3f\u66f4\u65b0\u7684\u6700\u5c0f\u95f4\u9694\u3002'),
  editIntervalMs: z.natural().role('ms').default(1000).description('\u4e24\u6b21\u6d88\u606f\u7f16\u8f91\u7684\u6700\u5c0f\u95f4\u9694\u3002'),
  canStop: z.boolean().default(false).description('\u8349\u7a3f\u4e0a\u663e\u793a\u505c\u6b62\u6309\u94ae\u3002'),
}).description('\u6d41\u5f0f\u8f93\u51fa\u8bbe\u7f6e')

export const Config: z<TelegramConfig> = z.object({
  apiId: z.natural().min(1).required().description('MTProto \u5e94\u7528 api_id\uff08\u5728 my.telegram.org \u7533\u8bf7\uff09\u3002'),
  apiHash: z.string().role('secret').required().description('MTProto \u5e94\u7528 api_hash\uff08\u5728 my.telegram.org \u7533\u8bf7\uff09\u3002'),
  account: z.union([BotAccount, UserAccount]).required().description('\u767b\u5f55\u7684\u8d26\u53f7\u3002'),
  testMode: z.boolean().default(false).description('\u8fde\u63a5\u6d4b\u8bd5\u6570\u636e\u4e2d\u5fc3\u3002'),
  richMessages: z.union(['auto', 'on', 'off'] as const).default('auto').description('\u53d1\u9001\u5bcc\u6587\u672c\u6d88\u606f\uff08auto\uff1a\u4ec5\u673a\u5668\u4eba\u8d26\u53f7\uff09\u3002'),
  stream: StreamConfig,
  callbackAnswerMs: z.natural().role('ms').max(14_000).default(1500).description('\u6309\u94ae\u56de\u8c03\u672a\u88ab\u5e94\u7b54\u65f6\u81ea\u52a8\u5e94\u7b54\u7684\u65f6\u9650\u3002'),
  messageGroupingMs: z.natural().role('ms').default(500).description('\u76f8\u518c\u6d88\u606f\u7684\u805a\u5408\u7a97\u53e3\u3002'),
  receiveOutgoing: z.boolean().default(false).description('\u63a5\u6536\u672c\u8d26\u53f7\u81ea\u5df1\u53d1\u51fa\u7684\u6d88\u606f\uff08\u4ec5\u7528\u6237\u8d26\u53f7\uff09\u3002'),
  linkPreview: z.boolean().default(false).description('\u7eaf\u6587\u672c\u6d88\u606f\u663e\u793a\u94fe\u63a5\u9884\u89c8\u3002'),
}).description('Telegram \u9002\u914d\u5668\u8bbe\u7f6e')

/**
 * Stable bot id of an account: `telegram:<bot id>` for a bot, `telegram:user:<user id>` for a user account.
 *
 * @param account - the configured account.
 * @param userId - the user id a user session belongs to (read from the session string).
 * @returns the configured bot id.
 */
export function accountId(account: TelegramAccount, userId?: number): string {
  if (account.type === 'bot') {
    const id = /^(\d+):[\w-]+$/.exec(account.token)?.[1]
    if (!id) throw new Error('telegram: account.token is not a BotFather token (<bot id>:<secret>)')
    return `telegram:${id}`
  }
  if (userId === undefined) throw new Error('telegram: the user id of a user session is required')
  return `telegram:user:${userId}`
}

/**
 * Whether rich messages are enabled for this configuration.
 *
 * @param config - adapter configuration.
 * @returns `true` when the `rich` mode is declared.
 */
export function richEnabled(config: Pick<TelegramConfig, 'richMessages' | 'account'>): boolean {
  if (config.richMessages === 'auto') return config.account.type === 'bot'
  return config.richMessages === 'on'
}
