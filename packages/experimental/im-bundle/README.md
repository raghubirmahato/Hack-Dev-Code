---
description: "Opt-in IM automation bundle mounting the IM host, slash commands, connector UI, Telegram session store, and Lark connector."
kind: "package-bundle"
---

# @hackdevcode/dsh-im-bundle

## Summary

Opt-in experimental IM automation bundle for Hack Dev Code. It is shipped disabled by default in **Plugins -> More -> Experimental plugins** and excluded from every default profile template. When enabled, it mounts the isolated IM HTTP client, Satori IM core, markdown renderer, IM host (`@hackdevcode/dsh-im`), chat slash commands, the IM connector and Bots UI, durable Telegram session storage (`@hackdevcode/dsh-im-telegram-store`), and the Lark connector (`@hackdevcode/dsh-im-connector-lark`). China-only integrations (such as QQ) are not ported or mounted.

## Use this package

Enable **IM bots** from **Plugins -> More** in the Web app, or run `hackdev plugin --profile web add @hackdevcode/dsh-im-bundle`. No network traffic or adapter starts until you configure a bot on the Bots page or via `ctx.imConnector`.

### Create bots

Create, edit, check and remove bots on the Bots page in the sidebar, which this bundle's page in the plugin manager also links to, served by [`@hackdevcode/dsh-client-ui-im-connector`](../client-ui-im-connector/README.md), or through `ctx.imConnector`. With [`@hackdevcode/dsh-im-connector-lark`](../im-connector-lark/README.md), scanning a QR code with the Feishu or Lark app creates a new application. A bot whose credentials already exist is created from its application id and secret. The secret is stored in the profile's credential store.

A bot's `access` decides which chats and senders it admits, whether hosted sessions may publish into those chats, and which dispatcher session its messages reach (`dispatch`: agent preset, model route and absolute working directory). A bot without `dispatch` admits and stores its messages but hands them to no agent until one is set. After a bot is created, `ctx.imConnector.check(id)` reports what its platform application still lacks.

### Converse in a chat

Each message delivered to a dispatcher session carries an `<im-chat key="…" />` header naming its chat, and the session answers in that chat with `im_reply` or `im_send`. The session publishes nothing else: no turn renderer is mounted, so a user sees an answer only when the agent calls `im_send`, `im_reply`, or `im_send_file`. `delivery: steer` (the default) delivers messages that arrive during a running turn into that turn's next step, `followup` queues a new turn, and `inject` adds context without waking an idle session. Users in the chat can send `/stop` to cancel the running turn, `/clear` or `/new` to reset the session from its home chat, `/status` to inspect session state, `/help` to list commands, and `/compact` to compact the session history (all handled by [`session-commands`](../im-session-commands/README.md)).

Keep `$DSH_HOME` on persistent storage across restarts so Session logs, bot records and the `im_*` storage domains recover together. The profile's sandbox and approval policies apply to every dispatcher session; an approval request waits for the profile's own approval surface. When the `im` row activates, it recovers pending deliveries from its storage domains before it admits new messages. Disposing the profile shuts down the adapters, agents, and storage domains.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The [bundle patch](cordis.patch.yml) inserts HTTP (`im-http`), Satori core (`im-core`), the fallback `<markdown>` element plugin (`im-markdown`), the IM host (`im`), slash commands (`im-session-commands`), the connector (`im-connector`), its Bots page (`im-connector-ui`), the durable Telegram session store (`im-telegram-store`), and the Lark platform (`im-connector-lark`). Answers published through `@hackdevcode/dsh-im` have `<markdown>` expanded by `dsh-im` (`ctx.im.markdown`) before entering `im/publish`; `im-markdown` remains in the bundle only as a fallback for callers publishing `<markdown>` directly through Satori core outside `dsh-im`, so custom profiles that publish solely through `dsh-im` do not need the `im-markdown` row. `im-http`, the IM rows, the connector and its platforms isolate `http` under `isolate: { http: im }`, so the bundle's transport does not collide with another `http` service on the profile, and every adapter a platform starts uses it. It declares no application entry and overrides no row of the profile. A platform runs no adapter until a bot of it exists; the connector runs one adapter per enabled bot under the platform's row. Because `dsh-im` registers the `im_*` tools globally, a dispatcher session's preset needs no plugin rows of its own.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [IM connector](../im-connector/README.md) — bot records, provisioning, readiness and admission rules.
- [IM host service](../im/README.md) — admission rules, hosted sessions, dispatchers, and `im_*` tools.
- [IM subsystem](../../../docs/subsystems/im.md) — public types, storage domains, and Cordis API catalog.
- [Experimental group](../README.md) — experimental status and the other experimental packages.

-----

<a id="model-experience"></a>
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
