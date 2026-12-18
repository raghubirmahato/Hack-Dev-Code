---
description: "Opt-in remote status notifications and tool-call approvals over Web Push through the user's own tunnel."
kind: "package-reference"
---

# @hackdevcode/dsh-remote-approvals

## Summary

This opt-in plugin delivers remote status notifications and tool-call approval requests from the installable Web app over direct RFC 8292 Web Push (`ES256` VAPID) with no custom relay server. Remote devices pair through short-lived single-use codes, authenticate with SHA-256-hashed bearer tokens, and are bounded by a sender allowlist, a configurable risk-tier approval cap, sliding-window rate limits, and a persistent immediate kill switch.

## Use this package

This plugin complements `@hackdevcode/dsh-device-hub` and `@hackdevcode/dsh-client-ui-device-info`: Device Hub tracks live connected browser peers and remote logout inside the Host with no external push transport, whereas Remote Approvals delivers out-of-band Web Push notifications and phone-side tool-call decisions through the user's own HTTPS tunnel when enabled.

The Web app bundle mounts `@hackdevcode/dsh-remote-approvals` disabled by default (`disabled: true`), and `enabled` also defaults to `false` inside the plugin configuration. Enable it in a profile patch and supply your own HTTPS tunnel URL (for example Tailscale Funnel, Cloudflare Tunnel, or a reverse proxy):

```yaml
- id: remote-approvals
  disabled: false
  config:
    enabled: true
    publicBaseUrl: https://host.example.ts.net
    maxRemoteRiskTier: medium
```

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `enabled` | `false` | Turns remote status notifications and approvals on. Off by default. |
| `publicBaseUrl` | unset | User-managed `https://` (or loopback `http://`) base URL reaching this Host through the user's own tunnel. |
| `vapidPublicKey` | auto-generated | Optional base64url uncompressed P-256 VAPID public key override. |
| `vapidPrivateKeyPem` | auto-generated | Optional PKCS#8 PEM P-256 VAPID private key paired with `vapidPublicKey`. |
| `vapidSubject` | `mailto:remote-approvals@localhost` | RFC 8292 VAPID contact URI (`mailto:` or `https:`). |
| `allowlist` | `[]` | Explicit sender allowlist of paired device IDs; when non-empty, newly paired devices stay disallowed until explicitly added. |
| `maxRemoteRiskTier` | `medium` | Highest risk tier (`low`, `medium`, `high`, `critical`) eligible for remote approval; higher tiers must be approved locally. |
| `requestRiskTier` | `high` | Risk tier given to a tool call that waits for the person's approval, since an approval request carries none. With the default cap a device can deny such a call but not allow it; raise `maxRemoteRiskTier` to `high` to allow from a phone. |
| `allowRemoteDenyAboveCap` | `true` | Allows paired devices to deny calls above `maxRemoteRiskTier` as a fail-safe while still blocking remote approval. |
| `maxDecisionsPerMinute` | `20` | Sliding-window limit on remote decisions per device per minute. |
| `maxAuthFailuresPerMinute` | `5` | Sliding-window limit on failed pairing or unauthenticated bearer-token checks per caller source, and failed authenticated-device checks per device, per minute. |
| `defaultApprovalTimeoutMs` | `300000` | Default timeout in milliseconds before a waiting remote approval rejects. |
| `defaultPairingTtlMs` | `300000` | Default lifetime in milliseconds for single-use device pairing codes. |
| `storageDir` | `<DSH_HOME>/remote-approvals` | Directory holding `devices.json` and auto-generated `vapid.json` (`0600`). |
| `home` | Hack Dev Code home | Test seam overriding the home folder when `storageDir` is unset. |
| `mountHttpRoutes` | `true` | Mounts `/remote-approvals/*` routes when `@hackdevcode/dsh-host-webserver` is present. |

### Approvals from a phone

With the plugin enabled and at least one device paired and allowed, every tool call that waits for the person's approval (`approval/request`) is also sent to the paired devices. The first answer wins: the person's answer in the app, or a device's. A device that times out, or is cut off by the kill switch, leaves the decision to the app. When no window of the app is open (a background `hackdev daemon` Host), the device's answer is the only one.

1. On the computer running Hack Dev Code, open `<your Host address>/remote-approvals/app` in the browser that is signed in, and choose **New pairing code**.
2. On the phone, open the same page through your tunnel (`<publicBaseUrl>/remote-approvals/app`), enter the code, and choose **Pair**. The page keeps the device token in the phone's own browser storage.
3. Choose **Turn on notifications** to receive each request as a push notification; tapping it opens the waiting call with **Allow** and **Deny**.

| Route | Access | Purpose |
|---|---|---|
| `GET /remote-approvals/app`, `/app.js`, `/sw.js` | anyone | The device page, its script and its push service worker. |
| `GET /remote-approvals/vapid-public-key` | anyone | The public key a browser subscribes with. |
| `POST /remote-approvals/pairing-code` | the signed-in person | A single-use pairing code. |
| `POST /remote-approvals/pair` | a pairing code | Pairs a device and returns its token once. |
| `GET /remote-approvals/pending` | a paired device | The calls waiting for a decision. |
| `POST /remote-approvals/subscription` | a paired device | Registers the device's push subscription. |
| `POST /remote-approvals/decision` | a paired device | Allows or denies one waiting call. |
| `GET /remote-approvals/status` | the signed-in person | Kill switch, cap, paired device count and waiting calls. |
### Security Model

- **Off by default.** When `enabled` is `false`, the plugin creates no keys or files, mounts no HTTP routes, and rejects all operational calls with `REMOTE_APPROVAL_DISABLED`.
- **No custom relay, encrypted payloads.** Outbound Web Push requests are signed locally with a P-256 VAPID key pair (`node:crypto`), their payloads are encrypted for the receiving browser (RFC 8291, `aes128gcm`), and they are posted directly to the browser push endpoint. Inbound approval replies reach the Host solely through the user's own tunnel (`publicBaseUrl`).
- **One-time pairing and hashed secrets.** Pairing codes carry 128 bits of entropy, expire quickly, and are consumed on first use. Paired device bearer tokens (256 bits) are returned once and persisted only as SHA-256 hashes verified in constant time.
- **Allowlist, risk cap, rate limits, and kill switch.** Unpaired or revoked senders are rejected with `REMOTE_APPROVAL_UNAUTHORIZED` (HTTP 401), and paired devices outside the allowlist are rejected with `REMOTE_APPROVAL_FORBIDDEN` (HTTP 403). Calls above `maxRemoteRiskTier` cannot be approved remotely (`REMOTE_APPROVAL_RISK_EXCEEDED`, HTTP 403). Sliding-window rate limits enforce per-device decision caps, per-device auth-failure caps once a bearer token matches a device, and a separate auth-failure cap for unauthenticated attempts per caller source (`REMOTE_APPROVAL_RATE_LIMITED`, HTTP 429), so devices behind a shared tunnel address do not share one bucket. Activating the kill switch immediately halts all remote operations and rejects every waiting remote approval (`REMOTE_APPROVAL_KILL_SWITCH`, HTTP 503).

## Model Experience

None, as phone approvals answer the same waiting approval requests the app shows and add no tools, prompts or messages to model requests.

#### KV Cache effect

Independent: it never alters a request prefix.

## Known Limitations and Deferred Work

- **No app settings page.** Pairing, notifications and decisions use the device page; the kill switch, the allowlist and revoking a device are service methods without a settings screen yet.
- **Single-Host in-memory waits.** Pending approval promises live in the Host process memory; restarting the Host rejects waiting approvals with `REMOTE_APPROVAL_ABORTED` rather than replaying them.
