# IM bots

Connect messaging chats to Hack Dev Code agent sessions. This bundle is **opt-in and off by default**: enabling it mounts the Satori IM core, IM host (`im_read`, `im_send`, `im_reply`), slash commands (`/stop`, `/clear`, `/new`, `/status`, `/help`, `/compact`), the IM connector UI, the durable Telegram session store, and the Lark platform connector.

No bot runs until you create and enable one on the Bots page or through `ctx.imConnector`. China-only platform adapters (such as QQ) are intentionally excluded.
