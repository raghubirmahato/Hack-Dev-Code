/**
 * Configuration of the Lark / Feishu adapter.
 *
 * One product, two API hosts: `platform` selects the host and is also what the bot reports as its `platform`
 * (`id` is `lark:<appId>` while `platform` reports the configured `feishu` or `lark` and the adapter name is `lark`).
 *
 * `cardStreaming` decides whether the card mode edits its card message in place while states stream; `false` buffers
 * the states and sends one final `PATCH`, so a stream that needs a driver falls back to the `post` mode. Both modes are
 * always built, and core resolves one per message from what the message needs. Every mode is built from this
 * configuration, so a mode's operation table already reflects `callbacks` / `cardStreaming` and core never has to
 * consult those flags.
 *
 * The long-connection limits of the WS client live in `config.ws`, next to the core retry policy; the inbound ACK and
 * fragment rules that read them are in `ws.ts`.
 *
 * @module @hackdevcode/cordis-plugin-im-adapter-lark/config
 */

import z from '@hackdevcode/schemastery'
import { WsClientConfig } from '@hackdevcode/cordis-plugin-im-core'

/** OpenAPI hosts of the two products, with the trailing slash route resolution relies on. */
export const DEFAULT_BASE_URLS = {
  feishu: 'https://open.feishu.cn/open-apis/',
  lark: 'https://open.larksuite.com/open-apis/',
} as const

/** `feishu` (open.feishu.cn) or `lark` (open.larksuite.com): the same platform behind two hosts. */
export type LarkPlatform = keyof typeof DEFAULT_BASE_URLS

/**
 * Long-connection settings (`ws`).
 *
 * The retry policy is the core one (`WsClientConfig`), restated here so one `ws` object configures the whole
 * connection. The frame limits bound what a single socket may buffer before the adapter refuses work: complete
 * frames, fragments of one message, partial messages being reassembled, and events admitted but not yet accepted by
 * the intake gate.
 */
export interface LarkWsConfig extends WsClientConfig {
  /** Largest accepted frame, in bytes. */
  maxFrameBytes: number
  /** Largest number of fragments one message may be split into. */
  maxFrameParts: number
  /** Partial messages the reassembly cache keeps before refusing new ones. */
  maxPendingFrames: number
  /** Events admitted but not yet accepted by intake; exceeding it closes the socket (backpressure). */
  maxPendingEvents: number
  /** Lifetime of a partial message, in milliseconds. */
  frameTimeoutMs: number
  /** Longest wait (ms) for a gateway `pong` after a `ping` before the socket is treated as dead and reconnected. */
  pongTimeoutMs: number
}

export const WsConfig: z<LarkWsConfig> = z.object({
  retryTimes: z.natural().description('\u521d\u6b21\u8fde\u63a5\u65f6\u7684\u6700\u5927\u91cd\u8bd5\u6b21\u6570\u3002').default(6),
  retryInterval: z.natural().role('ms').description('\u521d\u6b21\u8fde\u63a5\u65f6\u7684\u91cd\u8bd5\u65f6\u95f4\u95f4\u9694\u3002').default(5 * 1000),
  retryLazy: z.natural().role('ms').description('\u8fde\u63a5\u5173\u95ed\u540e\u7684\u91cd\u8bd5\u65f6\u95f4\u95f4\u9694\u3002').default(60 * 1000),
  maxFrameBytes: z.natural().min(1).default(1024 * 1024).description('\u5355\u4e2a\u957f\u8fde\u63a5\u5e27\u7684\u6700\u5927\u5b57\u8282\u6570\u3002'),
  maxFrameParts: z.natural().min(1).default(128).description('\u5355\u6761\u6d88\u606f\u6700\u591a\u62c6\u5206\u7684\u5e27\u6570\u3002'),
  maxPendingFrames: z.natural().min(1).default(64).description('\u540c\u65f6\u91cd\u7ec4\u7684\u6d88\u606f\u4e0a\u9650\u3002'),
  maxPendingEvents: z.natural().min(1).default(64).description('\u5df2\u63a5\u6536\u4f46\u5c1a\u672a\u5165\u5e93\u7684\u4e8b\u4ef6\u4e0a\u9650\u3002'),
  frameTimeoutMs: z.natural().min(1).role('ms').default(30_000).description('\u672a\u5b8c\u6210\u6d88\u606f\u7684\u91cd\u7ec4\u8d85\u65f6\u3002'),
  pongTimeoutMs: z.natural().min(1).role('ms').default(30_000).description('\u5fc3\u8df3\u53d1\u51fa\u540e\u7b49\u5f85\u7f51\u5173 pong \u7684\u8d85\u65f6\u65f6\u95f4\u3002'),
}).description('\u957f\u8fde\u63a5\u8bbe\u7f6e')

/** Adapter configuration. */
export interface LarkConfig {
  /** `feishu` or `lark`: selects the OpenAPI host and the platform the bot reports. */
  platform: LarkPlatform
  /** Application (bot) id; also the `lark:<appId>` bot id. */
  appId: string
  /** Application secret, used only to obtain the tenant access token. */
  appSecret: string
  /** Override for the OpenAPI root; by default {@link DEFAULT_BASE_URLS}[`platform`]. */
  baseUrl?: string
  /** Edit the card message in place as states stream; `false` buffers them and sends one final `PATCH`. */
  cardStreaming: boolean
  /** Accept `card.action.trigger` over the long connection, i.e. interactive card buttons work. */
  callbacks: boolean
  /**
   * Longest wait (ms, from arrival) for a listener's `button.respond()` before a card callback is answered `{}`; the
   * platform discards an answer later than 3 s. Intake settling earlier answers at once.
   */
  callbackAnswerMs: number
  /** Declares `@all` mentions unless this is explicitly `false`, which renders an @all mention as text instead. */
  allowAtAll?: boolean
  /** Long-connection limits and retry policy. */
  ws: LarkWsConfig
}

export const Config: z<LarkConfig> = z.object({
  platform: z.union(['feishu', 'lark'] as const).default('feishu').description('\u5e73\u53f0\uff1afeishu \u6216 lark\u3002'),
  appId: z.string().required().description('\u673a\u5668\u4eba\u7684\u5e94\u7528 ID (App ID)\u3002'),
  appSecret: z.string().role('secret').required().description('\u673a\u5668\u4eba\u7684\u5e94\u7528\u5bc6\u94a5 (App Secret)\u3002'),
  baseUrl: z.string().role('url').description('OpenAPI \u6839\u5730\u5740\uff1b\u9ed8\u8ba4\u6309\u5e73\u53f0\u9009\u62e9\u3002'),
  cardStreaming: z.boolean().default(true).description('\u5361\u7247\u6a21\u5f0f\u4e0b\u968f\u72b6\u6001\u6d41\u5f0f\u7f16\u8f91\u540c\u4e00\u6761\u5361\u7247\u6d88\u606f\uff1b\u5173\u95ed\u540e\u7f13\u51b2\u72b6\u6001\uff0c\u7ed3\u675f\u53ea\u53d1\u4e00\u6b21 PATCH\u3002'),
  callbacks: z.boolean().default(true).description('\u63a5\u6536 card.action.trigger \u5361\u7247\u56de\u8c03\u3002'),
  callbackAnswerMs: z.natural().max(2_500).role('ms').default(1_500)
    .description('\u5361\u7247\u56de\u8c03\u7b49\u5f85\u76d1\u542c\u5668\u5e94\u7b54\uff08\u5982 toast\uff09\u7684\u6700\u957f\u65f6\u95f4\uff1b\u8d85\u65f6\u540e\u56de\u590d\u7a7a\u5e94\u7b54\u3002\u5e73\u53f0\u8981\u6c42 3 \u79d2\u5185\u5e94\u7b54\u3002'),
  allowAtAll: z.boolean().description('\u662f\u5426\u58f0\u660e @\u6240\u6709\u4eba \u63d0\u53ca\uff1b\u9ed8\u8ba4\u5f00\u542f\uff0c\u663e\u5f0f\u8bbe\u4e3a false \u65f6 @\u6240\u6709\u4eba \u964d\u7ea7\u4e3a\u6587\u672c\u3002'),
  ws: WsConfig,
}).description('\u98de\u4e66 / Lark \u9002\u914d\u5668\u8bbe\u7f6e')

/**
 * OpenAPI root actually used, ending in `/`.
 *
 * @param config - adapter configuration (or the platform/baseUrl pair).
 * @returns the base URL every route is resolved against.
 */
export function resolveBaseUrl(config: Pick<LarkConfig, 'platform' | 'baseUrl'>): string {
  return (config.baseUrl ?? DEFAULT_BASE_URLS[config.platform]).replace(/\/?$/, '/')
}
