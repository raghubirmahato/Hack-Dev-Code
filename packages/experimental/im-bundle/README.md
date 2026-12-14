---
description: "Opt-in IM automation bundle mounting the IM host, slash commands, connector UI, Telegram session store, and Lark connector."
kind: "package-bundle"
---

# @hackdevcode/dsh-im-bundle

## Summary

Opt-in experimental IM automation bundle for Hack Dev Code. It is shipped disabled by default in **Plugins -> More -> Experimental plugins** and excluded from every default profile template. When enabled, it mounts the isolated IM HTTP client, Satori IM core, markdown renderer, IM host (`@hackdevcode/dsh-im`), chat slash commands, the IM connector and Bots UI, durable Telegram session storage (`@hackdevcode/dsh-im-telegram-store`), and the Lark connector (`@hackdevcode/dsh-im-connector-lark`). China-only integrations (such as QQ) are not ported or mounted.

## Use this package

Enable **IM bots** from **Plugins -> More** in the Web app, or run `hackdev plugin --profile web add @hackdevcode/dsh-im-bundle`. No network traffic or adapter starts until you configure a bot on the Bots page or via `ctx.imConnector`.

## Model Experience

### IM tools and chat delivery

#### What the model sees

When the bundle is enabled, `@hackdevcode/dsh-im` registers the IM tools (`im_send`, `im_reply`, `im_read`, `im_read_file`, `im_send_file`) and delivers inbound chat messages prefixed with `<im-chat key="..." />` to the configured dispatcher Session. When the bundle is off (default), nothing is added to model requests.

#### Token effect

Zero tokens when off. When enabled, the IM tool definitions add a fixed tool-schema footprint to dispatcher Sessions; each inbound chat message adds its `<im-chat />` header and message body.

#### KV Cache effect

Independent when off. When enabled, the IM tool definitions remain stable across turns in a dispatcher Session so the prompt prefix stays cacheable.

## Known Limitations and Deferred Work

- **Opt-in only** — disabled by default in every shipped profile; requires explicit user activation and bot credentials.
- **QQ intentionally omitted** — `@hackdevcode/dsh-im-connector-qq` and its QQ adapter are not ported in Hack Dev Code.
- **Telegram UI registration** — `@hackdevcode/dsh-im-telegram-store` provides durable Telegram credential and cursor storage; Telegram bot registration still requires configuring a Telegram adapter entry.
