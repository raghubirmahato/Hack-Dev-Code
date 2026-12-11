/**
 * The page a paired phone opens at `/remote-approvals/app`: pair once with a code from the Host, then allow or deny
 * waiting calls, and turn on push notifications. The script and the service worker are separate files so the page
 * works under a strict script policy. A device keeps its token in its own `localStorage`.
 * @module
 */

/** The device page's HTML. */
export const DEVICE_PAGE_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Hack Dev Code approvals</title>
<style>
  body { font: 16px/1.45 system-ui, sans-serif; margin: 0 auto; max-width: 34rem; padding: 1rem; background: #111; color: #eee; }
  h1 { font-size: 1.2rem; }
  section { border: 1px solid #333; border-radius: 10px; padding: 0.8rem; margin: 0.8rem 0; }
  input, button { font: inherit; padding: 0.55rem 0.8rem; border-radius: 8px; border: 1px solid #444; background: #1c1c1c; color: #eee; }
  input { width: 100%; box-sizing: border-box; margin: 0.25rem 0 0.6rem; }
  button { cursor: pointer; margin-right: 0.4rem; }
  button.allow { background: #1f5f2c; border-color: #2c8a40; }
  button.deny { background: #6a1f1f; border-color: #933; }
  .muted { color: #999; font-size: 0.9rem; }
  .tier { text-transform: uppercase; font-size: 0.75rem; letter-spacing: 0.05em; color: #f0b44c; }
  [hidden] { display: none; }
</style>
</head>
<body>
<h1>Hack Dev Code approvals</h1>
<p id="status" class="muted" role="status"></p>
<section id="pair" hidden>
  <h2>Pair this device</h2>
  <p class="muted">On the computer running Hack Dev Code, open this page and choose New pairing code, then enter the code here.</p>
  <label>Pairing code <input id="code" autocomplete="one-time-code"></label>
  <label>Device name <input id="name" value="My phone"></label>
  <button id="pair-button" type="button">Pair</button>
</section>
<section id="waiting" hidden>
  <h2>Waiting calls</h2>
  <div id="list"></div>
  <button id="notify" type="button">Turn on notifications</button>
  <button id="forget" type="button">Unpair this device</button>
</section>
<section id="owner">
  <h2>On the Host computer</h2>
  <p class="muted">Signed in to Hack Dev Code in this browser? Create a single-use code for a new device.</p>
  <button id="new-code" type="button">New pairing code</button>
  <p id="new-code-result"></p>
</section>
<script src="/remote-approvals/app.js" defer></script>
</body>
</html>
`

/** The device page's script. */
export const DEVICE_PAGE_SCRIPT = `'use strict'
const tokenKey = 'hackdev-remote-approvals-token'
const $ = (id) => document.getElementById(id)
const status = (text) => { $('status').textContent = text }
const token = () => localStorage.getItem(tokenKey)

async function call(path, method, body, auth) {
  const headers = { 'Content-Type': 'application/json' }
  if (auth && token()) headers.Authorization = 'Bearer ' + token()
  const response = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin' })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error((data.error && data.error.message) || ('HTTP ' + response.status))
  return data
}

function render(items) {
  const list = $('list')
  list.replaceChildren()
  if (items.length === 0) {
    const empty = document.createElement('p')
    empty.className = 'muted'
    empty.textContent = 'Nothing is waiting.'
    list.append(empty)
    return
  }
  for (const item of items) {
    const box = document.createElement('section')
    box.id = 'approval-' + item.approvalId
    const tier = document.createElement('div')
    tier.className = 'tier'
    tier.textContent = item.riskTier + ' risk'
    const title = document.createElement('strong')
    title.textContent = item.tool
    const summary = document.createElement('p')
    summary.textContent = item.summary
    box.append(tier, title, summary)
    const decide = (decision) => async () => {
      try {
        await call('/remote-approvals/decision', 'POST', { approvalId: item.approvalId, decision }, true)
        status(decision === 'allow' ? 'Allowed.' : 'Denied.')
        refresh()
      } catch (error) { status(error.message) }
    }
    if (item.remoteApproveAllowed) {
      const allow = document.createElement('button')
      allow.className = 'allow'
      allow.textContent = 'Allow'
      allow.onclick = decide('allow')
      box.append(allow)
    } else {
      const local = document.createElement('p')
      local.className = 'muted'
      local.textContent = 'This risk level can only be allowed on the computer.'
      box.append(local)
    }
    const deny = document.createElement('button')
    deny.className = 'deny'
    deny.textContent = 'Deny'
    deny.onclick = decide('deny')
    box.append(deny)
    list.append(box)
  }
  const focus = location.hash.slice(1)
  if (focus !== '') document.getElementById('approval-' + focus)?.scrollIntoView()
}

async function refresh() {
  if (!token()) { $('pair').hidden = false; $('waiting').hidden = true; return }
  $('pair').hidden = true
  $('waiting').hidden = false
  try {
    render((await call('/remote-approvals/pending', 'GET', undefined, true)).pending)
  } catch (error) { status(error.message) }
}

$('pair-button').onclick = async () => {
  try {
    const result = await call('/remote-approvals/pair', 'POST', { code: $('code').value.trim(), deviceName: $('name').value.trim() }, false)
    localStorage.setItem(tokenKey, result.deviceToken)
    status('Paired.')
    refresh()
  } catch (error) { status(error.message) }
}

$('forget').onclick = () => { localStorage.removeItem(tokenKey); status('This device no longer holds its token.'); refresh() }

$('new-code').onclick = async () => {
  try {
    const result = await call('/remote-approvals/pairing-code', 'POST', {}, false)
    $('new-code-result').textContent = 'Code: ' + result.code + ' (expires ' + new Date(result.expiresAt).toLocaleTimeString() + ')'
  } catch (error) { $('new-code-result').textContent = error.message }
}

$('notify').onclick = async () => {
  try {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) throw new Error('This browser cannot receive push notifications.')
    const key = (await call('/remote-approvals/vapid-public-key', 'GET', undefined, false)).vapidPublicKey
    const raw = atob(key.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - key.length % 4) % 4))
    const applicationServerKey = Uint8Array.from(raw, (c) => c.charCodeAt(0))
    const registration = await navigator.serviceWorker.register('/remote-approvals/sw.js', { scope: '/remote-approvals/' })
    const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })
    await call('/remote-approvals/subscription', 'POST', { pushSubscription: subscription.toJSON() }, true)
    status('Notifications are on.')
  } catch (error) { status(error.message) }
}

refresh()
setInterval(refresh, 5000)
`

/** The push service worker: shows each approval request and opens the page on a tap. */
export const DEVICE_SERVICE_WORKER = `'use strict'
self.addEventListener('push', (event) => {
  let data = {}
  try { data = event.data ? event.data.json() : {} } catch { data = {} }
  const title = data.kind === 'approval_request' ? 'Approval needed: ' + data.tool : 'Hack Dev Code'
  const body = data.summary || data.message || ''
  const target = '/remote-approvals/app' + (data.approvalId ? '#' + data.approvalId : '')
  event.waitUntil(self.registration.showNotification(title, { body, tag: data.approvalId || 'status', data: { target } }))
})
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil(self.clients.openWindow(event.notification.data.target))
})
`
