import { createDecipheriv, createECDH, hkdfSync } from 'node:crypto'
import { access, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import WebServer from '@hackdevcode/dsh-host-webserver'
import RemoteApprovalsService, {
  RemoteApprovalError,
  defaultRemoteApprovalsDir,
  encryptWebPushPayload,
  validatePublicBaseUrl,
  verifyVapidJwt,
  type PushSubscription,
  type WebPushRequest,
} from '../src/index.ts'

const contexts: Context[] = []
const roots: string[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function makeTempHome(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-remote-approvals-'))
  roots.push(dir)
  return dir
}

function makeSubscription(suffix = 'sub-1'): PushSubscription {
  return {
    endpoint: `https://push.browser.example/wpush/v2/${suffix}`,
    keys: {
      p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM',
      auth: 'tBHItJI5svbpez7KI4CCXg',
    },
  }
}

async function expectRejectCode(promise: Promise<unknown>, expectedCode: string): Promise<RemoteApprovalError> {
  let caught: unknown
  try {
    await promise
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(RemoteApprovalError)
  const err = caught as RemoteApprovalError
  expect(err.code).toBe(expectedCode)
  return err
}

function expectThrowCode(fn: () => unknown, expectedCode: string): RemoteApprovalError {
  let caught: unknown
  try {
    fn()
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(RemoteApprovalError)
  const err = caught as RemoteApprovalError
  expect(err.code).toBe(expectedCode)
  return err
}

describe('remote-approvals service', () => {
  it('stays off by default without writing keys or state files', async () => {
    const home = await makeTempHome()
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(RemoteApprovalsService, { home })

    expect(ctx.remoteApprovals.enabled).toBe(false)
    expectThrowCode(() => ctx.remoteApprovals.createPairingCode(), 'REMOTE_APPROVAL_DISABLED')
    await expectRejectCode(
      ctx.remoteApprovals.requestApproval({
        callId: 'call-disabled',
        tool: 'shell',
        summary: 'Run tests',
        riskTier: 'low',
      }),
      'REMOTE_APPROVAL_DISABLED',
    )
    await expectRejectCode(
      ctx.remoteApprovals.sendStatusNotification({ title: 'Status', body: 'Idle' }),
      'REMOTE_APPROVAL_DISABLED',
    )

    await expect(access(defaultRemoteApprovalsDir(home))).rejects.toThrow()
  })

  it('validates user tunnel URLs and rejects insecure remote HTTP or embedded credentials', () => {
    expect(validatePublicBaseUrl('https://my-host.tailnet.ts.net/')).toBe('https://my-host.tailnet.ts.net')
    expect(validatePublicBaseUrl('https://tunnel.example.com/dsh/')).toBe('https://tunnel.example.com/dsh')
    expect(validatePublicBaseUrl('http://127.0.0.1:3080/')).toBe('http://127.0.0.1:3080')
    expect(validatePublicBaseUrl('http://localhost:3080')).toBe('http://localhost:3080')

    expectThrowCode(() => validatePublicBaseUrl('http://remote.example.com:3080'), 'REMOTE_APPROVAL_INVALID_CONFIG')
    expectThrowCode(() => validatePublicBaseUrl('https://user:pass@tunnel.example.com'), 'REMOTE_APPROVAL_INVALID_CONFIG')
    expectThrowCode(() => validatePublicBaseUrl('https://tunnel.example.com?token=1'), 'REMOTE_APPROVAL_INVALID_CONFIG')
    expectThrowCode(() => validatePublicBaseUrl('ftp://tunnel.example.com'), 'REMOTE_APPROVAL_INVALID_CONFIG')
  })

  it('delivers signed Web Push to a paired device and resumes the waiting call on approval', async () => {
    const home = await makeTempHome()
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(RemoteApprovalsService, {
      enabled: true,
      home,
      publicBaseUrl: 'https://devbox.example.ts.net',
      vapidSubject: 'mailto:owner@example.com',
    })

    const sentPushes: WebPushRequest[] = []
    ctx.remoteApprovals.setTransport(async (request) => {
      sentPushes.push(request)
      return { ok: true, status: 201 }
    })

    const pairing = ctx.remoteApprovals.createPairingCode()
    const subscription = makeSubscription('device-alpha')
    const paired = await ctx.remoteApprovals.completePairing({
      code: pairing.code,
      deviceName: 'Pixel Phone',
      pushSubscription: subscription,
    })

    // Pairing code is single-use.
    await expectRejectCode(
      ctx.remoteApprovals.completePairing({ code: pairing.code, deviceName: 'Duplicate' }),
      'REMOTE_APPROVAL_INVALID_PAIRING_CODE',
    )

    // Plaintext bearer token must never be written to disk.
    const persistedRaw = await readFile(join(defaultRemoteApprovalsDir(home), 'devices.json'), 'utf8')
    expect(persistedRaw).not.toContain(paired.deviceToken)
    expect(persistedRaw).toContain(paired.deviceId)

    // Start a waiting tool-call approval.
    const waiting = ctx.remoteApprovals.requestApproval({
      callId: 'call-101',
      tool: 'edit_file',
      summary: 'Update README.md',
      riskTier: 'medium',
      sessionId: 'session-42',
      timeoutMs: 10_000,
    })

    expect(sentPushes).toHaveLength(1)
    const push = sentPushes[0]!
    // Sent directly to the browser push endpoint — no custom relay.
    expect(push.endpoint).toBe(subscription.endpoint)
    expect(push.payload.kind).toBe('approval_request')
    if (push.payload.kind !== 'approval_request') throw new Error('expected approval_request payload')
    expect(push.payload.callId).toBe('call-101')
    expect(push.payload.remoteApproveAllowed).toBe(true)
    expect(push.payload.approvalUrl).toBe(`https://devbox.example.ts.net/remote-approvals/app#${push.payload.approvalId}`)

    // Verify RFC 8292 VAPID ES256 signature against the auto-generated public key.
    const vapidCheck = verifyVapidJwt(
      push.headers.Authorization ?? '',
      'https://push.browser.example',
      ctx.remoteApprovals.getVapidPublicKey(),
    )
    expect(vapidCheck.valid).toBe(true)
    expect(vapidCheck.payload?.sub).toBe('mailto:owner@example.com')

    // Paired device submits allow -> resumes the waiting call.
    const submitted = ctx.remoteApprovals.submitDecision({
      approvalId: push.payload.approvalId,
      deviceToken: paired.deviceToken,
      decision: 'allow',
      reason: 'Looks safe',
    })
    const resumed = await waiting
    expect(resumed).toEqual(submitted)
    expect(resumed).toMatchObject({
      callId: 'call-101',
      decision: 'allow',
      deviceId: paired.deviceId,
      reason: 'Looks safe',
    })
    expect(ctx.remoteApprovals.listPendingApprovals()).toHaveLength(0)
  })

  it('refuses unpaired and revoked devices without resuming the waiting call', async () => {
    const home = await makeTempHome()
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(RemoteApprovalsService, { enabled: true, home })

    const code1 = ctx.remoteApprovals.createPairingCode()
    const paired = await ctx.remoteApprovals.completePairing({ code: code1.code, deviceName: 'Tablet' })
    const code2 = ctx.remoteApprovals.createPairingCode()
    const revoked = await ctx.remoteApprovals.completePairing({ code: code2.code, deviceName: 'Lost Phone' })
    expect(await ctx.remoteApprovals.revokeDevice(revoked.deviceId)).toBe(true)

    let settled = false
    const waiting = ctx.remoteApprovals.requestApproval({
      callId: 'call-unpaired',
      tool: 'bash',
      summary: 'Run unit tests',
      riskTier: 'low',
      timeoutMs: 10_000,
    }).then((outcome) => {
      settled = true
      return outcome
    })

    const approvalId = ctx.remoteApprovals.listPendingApprovals()[0]!.approvalId

    // Unpaired bearer token is refused.
    expectThrowCode(
      () => ctx.remoteApprovals.submitDecision({
        approvalId,
        deviceToken: 'unpaired-forged-token',
        decision: 'allow',
      }),
      'REMOTE_APPROVAL_UNAUTHORIZED',
    )

    // Revoked device bearer token is refused.
    expectThrowCode(
      () => ctx.remoteApprovals.submitDecision({
        approvalId,
        deviceToken: revoked.deviceToken,
        decision: 'allow',
      }),
      'REMOTE_APPROVAL_UNAUTHORIZED',
    )

    expect(settled).toBe(false)
    expect(ctx.remoteApprovals.listPendingApprovals()).toHaveLength(1)

    // Legitimate paired device can still resolve the waiting call.
    ctx.remoteApprovals.submitDecision({
      approvalId,
      deviceToken: paired.deviceToken,
      decision: 'allow',
    })
    const outcome = await waiting
    expect(settled).toBe(true)
    expect(outcome.deviceId).toBe(paired.deviceId)
  })

  it('enforces the sender allowlist on both decisions and outbound pushes', async () => {
    const home = await makeTempHome()
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(RemoteApprovalsService, {
      enabled: true,
      home,
      allowlist: ['dev_preexisting_only'],
    })

    const pushes: WebPushRequest[] = []
    ctx.remoteApprovals.setTransport(async (request) => {
      pushes.push(request)
      return { ok: true, status: 201 }
    })

    const pairing = ctx.remoteApprovals.createPairingCode()
    const device = await ctx.remoteApprovals.completePairing({
      code: pairing.code,
      deviceName: 'New Phone',
      pushSubscription: makeSubscription('unlisted'),
    })

    // Under explicit allowlist mode, newly paired devices are not allowed until explicitly added.
    expect(ctx.remoteApprovals.isDeviceAllowed(device.deviceId)).toBe(false)

    const waiting = ctx.remoteApprovals.requestApproval({
      callId: 'call-allowlist',
      tool: 'write_file',
      summary: 'Write config',
      riskTier: 'low',
      timeoutMs: 10_000,
    })
    expect(pushes).toHaveLength(0)

    const approvalId = ctx.remoteApprovals.listPendingApprovals()[0]!.approvalId
    expectThrowCode(
      () => ctx.remoteApprovals.submitDecision({
        approvalId,
        deviceToken: device.deviceToken,
        decision: 'allow',
      }),
      'REMOTE_APPROVAL_FORBIDDEN',
    )

    // Explicitly allow the device -> status pushes and decisions now succeed.
    await ctx.remoteApprovals.allowDevice(device.deviceId)
    expect(ctx.remoteApprovals.isDeviceAllowed(device.deviceId)).toBe(true)
    const statusDeliveries = await ctx.remoteApprovals.sendStatusNotification({
      title: 'Waiting',
      body: 'Approval pending',
    })
    expect(statusDeliveries).toHaveLength(1)
    expect(statusDeliveries[0]!.ok).toBe(true)

    ctx.remoteApprovals.submitDecision({
      approvalId,
      deviceToken: device.deviceToken,
      decision: 'allow',
    })
    expect((await waiting).decision).toBe('allow')

    // Disallowing again blocks subsequent approvals.
    await ctx.remoteApprovals.disallowDevice(device.deviceId)
    expect(ctx.remoteApprovals.isDeviceAllowed(device.deviceId)).toBe(false)
  })

  it('caps remote approvals by risk tier while allowing fail-safe remote deny', async () => {
    const home = await makeTempHome()
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(RemoteApprovalsService, {
      enabled: true,
      home,
      maxRemoteRiskTier: 'medium',
      allowRemoteDenyAboveCap: true,
    })

    const pushes: WebPushRequest[] = []
    ctx.remoteApprovals.setTransport(async (request) => {
      pushes.push(request)
      return { ok: true, status: 201 }
    })

    const code = ctx.remoteApprovals.createPairingCode()
    const device = await ctx.remoteApprovals.completePairing({
      code: code.code,
      deviceName: 'Approver',
      pushSubscription: makeSubscription('risk-cap'),
    })

    const highWait = ctx.remoteApprovals.requestApproval({
      callId: 'call-high',
      tool: 'bash',
      summary: 'git push origin main',
      riskTier: 'high',
      timeoutMs: 10_000,
    })

    expect(pushes).toHaveLength(1)
    const payload = pushes[0]!.payload
    expect(payload.kind).toBe('approval_request')
    if (payload.kind !== 'approval_request') throw new Error('expected approval_request')
    // Push still alerts the user, flagging that local approval is required.
    expect(payload.remoteApproveAllowed).toBe(false)

    // Remote allow on high risk is refused and leaves the call pending.
    expectThrowCode(
      () => ctx.remoteApprovals.submitDecision({
        approvalId: payload.approvalId,
        deviceToken: device.deviceToken,
        decision: 'allow',
      }),
      'REMOTE_APPROVAL_RISK_EXCEEDED',
    )
    expect(ctx.remoteApprovals.listPendingApprovals()).toHaveLength(1)

    // Fail-safe remote deny still resolves the waiting call as denied.
    ctx.remoteApprovals.submitDecision({
      approvalId: payload.approvalId,
      deviceToken: device.deviceToken,
      decision: 'deny',
      reason: 'Not now',
    })
    expect((await highWait).decision).toBe('deny')

    // Critical risk tier is also blocked from remote allow.
    const criticalWait = ctx.remoteApprovals.requestApproval({
      callId: 'call-critical',
      tool: 'bash',
      summary: 'rm -rf /tmp/workspace',
      riskTier: 'critical',
      timeoutMs: 10_000,
    })
    const criticalId = ctx.remoteApprovals.listPendingApprovals()[0]!.approvalId
    expectThrowCode(
      () => ctx.remoteApprovals.submitDecision({
        approvalId: criticalId,
        deviceToken: device.deviceToken,
        decision: 'allow',
      }),
      'REMOTE_APPROVAL_RISK_EXCEEDED',
    )
    ctx.remoteApprovals.submitDecision({
      approvalId: criticalId,
      deviceToken: device.deviceToken,
      decision: 'deny',
    })
    expect((await criticalWait).decision).toBe('deny')
  })

  it('enforces sliding-window rate limits for decisions and auth failures', async () => {
    const home = await makeTempHome()
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(RemoteApprovalsService, {
      enabled: true,
      home,
      maxDecisionsPerMinute: 2,
      maxAuthFailuresPerMinute: 2,
    })

    let nowMs = 1_700_000_000_000
    ctx.remoteApprovals.setClock(() => nowMs)

    const code = ctx.remoteApprovals.createPairingCode()
    const device = await ctx.remoteApprovals.completePairing({ code: code.code, deviceName: 'Fast Clicker' })

    for (let i = 1; i <= 2; i += 1) {
      const wait = ctx.remoteApprovals.requestApproval({
        callId: `call-rl-${String(i)}`,
        tool: 'edit_file',
        summary: `Edit #${String(i)}`,
        riskTier: 'low',
        timeoutMs: 10_000,
      })
      const approvalId = ctx.remoteApprovals.listPendingApprovals()[0]!.approvalId
      ctx.remoteApprovals.submitDecision({
        approvalId,
        deviceToken: device.deviceToken,
        decision: 'allow',
      })
      await wait
    }

    // Third decision within 60 seconds is rate-limited.
    const thirdWait = ctx.remoteApprovals.requestApproval({
      callId: 'call-rl-3',
      tool: 'edit_file',
      summary: 'Edit #3',
      riskTier: 'low',
      timeoutMs: 10_000,
    })
    const thirdId = ctx.remoteApprovals.listPendingApprovals()[0]!.approvalId
    expectThrowCode(
      () => ctx.remoteApprovals.submitDecision({
        approvalId: thirdId,
        deviceToken: device.deviceToken,
        decision: 'allow',
      }),
      'REMOTE_APPROVAL_RATE_LIMITED',
    )

    // Advance past the 60-second window -> decision succeeds again.
    nowMs += 61_000
    ctx.remoteApprovals.submitDecision({
      approvalId: thirdId,
      deviceToken: device.deviceToken,
      decision: 'allow',
    })
    expect((await thirdWait).decision).toBe('allow')

    // Repeated invalid bearer tokens trigger auth-failure rate limiting.
    expectThrowCode(
      () => ctx.remoteApprovals.submitDecision({ approvalId: 'apr_missing', deviceToken: 'bad-1', decision: 'allow' }, 'src-a'),
      'REMOTE_APPROVAL_UNAUTHORIZED',
    )
    expectThrowCode(
      () => ctx.remoteApprovals.submitDecision({ approvalId: 'apr_missing', deviceToken: 'bad-2', decision: 'allow' }, 'src-a'),
      'REMOTE_APPROVAL_UNAUTHORIZED',
    )
    expectThrowCode(
      () => ctx.remoteApprovals.submitDecision({ approvalId: 'apr_missing', deviceToken: 'bad-3', decision: 'allow' }, 'src-a'),
      'REMOTE_APPROVAL_RATE_LIMITED',
    )
  })

  it('keys authenticated auth failures per device behind one socket address while limiting unknown token floods', async () => {
    const home = await makeTempHome()
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(RemoteApprovalsService, {
      enabled: true,
      home,
      maxAuthFailuresPerMinute: 2,
      maxDecisionsPerMinute: 20,
    })
    let nowMs = 1_700_000_000_000
    ctx.remoteApprovals.setClock(() => nowMs)

    const pair = async (name: string) => ctx.remoteApprovals.completePairing({
      code: ctx.remoteApprovals.createPairingCode().code,
      deviceName: name,
    })
    const blocked = await pair('Blocked Phone')
    const allowed = await pair('Allowed Phone')
    await ctx.remoteApprovals.disallowDevice(blocked.deviceId)
    const sharedSocket = '203.0.113.10'

    // The blocked device's authenticated failures exhaust only its own bucket.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      expectThrowCode(
        () => ctx.remoteApprovals.submitDecision({ approvalId: 'apr_missing', deviceToken: blocked.deviceToken, decision: 'allow' }, sharedSocket),
        'REMOTE_APPROVAL_FORBIDDEN',
      )
    }
    expectThrowCode(
      () => ctx.remoteApprovals.submitDecision({ approvalId: 'apr_missing', deviceToken: blocked.deviceToken, decision: 'allow' }, sharedSocket),
      'REMOTE_APPROVAL_RATE_LIMITED',
    )

    // Another paired device on the same socket address still answers a waiting approval.
    const firstWait = ctx.remoteApprovals.requestApproval({
      callId: 'call-shared-1', tool: 'edit_file', summary: 'Edit behind tunnel', riskTier: 'low', timeoutMs: 10_000,
    })
    const firstId = ctx.remoteApprovals.listPendingApprovals()[0]!.approvalId
    ctx.remoteApprovals.submitDecision({ approvalId: firstId, deviceToken: allowed.deviceToken, decision: 'allow' }, sharedSocket)
    expect((await firstWait).decision).toBe('allow')

    // Unknown tokens still share the source bucket and flood attempts are cut off.
    expectThrowCode(
      () => ctx.remoteApprovals.submitDecision({ approvalId: 'apr_missing', deviceToken: 'forged-1', decision: 'allow' }, sharedSocket),
      'REMOTE_APPROVAL_UNAUTHORIZED',
    )
    expectThrowCode(
      () => ctx.remoteApprovals.submitDecision({ approvalId: 'apr_missing', deviceToken: 'forged-2', decision: 'allow' }, sharedSocket),
      'REMOTE_APPROVAL_UNAUTHORIZED',
    )
    expectThrowCode(
      () => ctx.remoteApprovals.submitDecision({ approvalId: 'apr_missing', deviceToken: 'forged-3', decision: 'allow' }, sharedSocket),
      'REMOTE_APPROVAL_RATE_LIMITED',
    )
    expectThrowCode(
      () => ctx.remoteApprovals.submitDecision({ approvalId: 'apr_missing', deviceToken: '', decision: 'allow' }, sharedSocket),
      'REMOTE_APPROVAL_RATE_LIMITED',
    )

    // The paired device keeps its own bucket even while the shared socket's unauthenticated bucket is full.
    const secondWait = ctx.remoteApprovals.requestApproval({
      callId: 'call-shared-2', tool: 'edit_file', summary: 'Edit after flood', riskTier: 'low', timeoutMs: 10_000,
    })
    const secondId = ctx.remoteApprovals.listPendingApprovals()[0]!.approvalId
    ctx.remoteApprovals.submitDecision({ approvalId: secondId, deviceToken: allowed.deviceToken, decision: 'deny' }, sharedSocket)
    expect((await secondWait).decision).toBe('deny')

    // Advancing past the window reopens the shared source bucket without touching device buckets.
    nowMs += 61_000
    expectThrowCode(
      () => ctx.remoteApprovals.submitDecision({ approvalId: 'apr_missing', deviceToken: 'forged-4', decision: 'allow' }, sharedSocket),
      'REMOTE_APPROVAL_UNAUTHORIZED',
    )
  })

  it('halts pending approvals, pairings, and status pushes immediately when the kill switch activates', async () => {
    const home = await makeTempHome()
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(RemoteApprovalsService, { enabled: true, home })

    const code = ctx.remoteApprovals.createPairingCode()
    const device = await ctx.remoteApprovals.completePairing({
      code: code.code,
      deviceName: 'Phone',
      pushSubscription: makeSubscription('kill-switch'),
    })

    const waiting = ctx.remoteApprovals.requestApproval({
      callId: 'call-kill',
      tool: 'edit_file',
      summary: 'Modify file',
      riskTier: 'low',
      timeoutMs: 10_000,
    })
    const waitingRejection = expectRejectCode(waiting, 'REMOTE_APPROVAL_KILL_SWITCH')
    const approvalId = ctx.remoteApprovals.listPendingApprovals()[0]!.approvalId

    const state = await ctx.remoteApprovals.activateKillSwitch('Phone misplaced')
    expect(state.active).toBe(true)
    expect(state.reason).toBe('Phone misplaced')
    expect(ctx.remoteApprovals.isKillSwitchActive()).toBe(true)

    // In-flight wait is rejected immediately.
    await waitingRejection

    // New decisions, pairings, and status pushes are blocked.
    expectThrowCode(
      () => ctx.remoteApprovals.submitDecision({ approvalId, deviceToken: device.deviceToken, decision: 'allow' }),
      'REMOTE_APPROVAL_KILL_SWITCH',
    )
    expectThrowCode(() => ctx.remoteApprovals.createPairingCode(), 'REMOTE_APPROVAL_KILL_SWITCH')
    await expectRejectCode(
      ctx.remoteApprovals.sendStatusNotification({ title: 'Ping', body: 'Blocked' }),
      'REMOTE_APPROVAL_KILL_SWITCH',
    )

    // Kill switch state persists across restart.
    const ctx2 = new Context()
    contexts.push(ctx2)
    await ctx2.plugin(RemoteApprovalsService, { enabled: true, home })
    expect(ctx2.remoteApprovals.isKillSwitchActive()).toBe(true)
    expect(ctx2.remoteApprovals.listDevices()).toHaveLength(1)

    await ctx2.remoteApprovals.deactivateKillSwitch()
    expect(ctx2.remoteApprovals.isKillSwitchActive()).toBe(false)
    expect(ctx2.remoteApprovals.createPairingCode().code.length).toBeGreaterThan(10)
  })

  it('rejects waiting approvals on timeout and AbortSignal cancellation', async () => {
    const home = await makeTempHome()
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(RemoteApprovalsService, { enabled: true, home })

    await expectRejectCode(
      ctx.remoteApprovals.requestApproval({
        callId: 'call-timeout',
        tool: 'bash',
        summary: 'Slow wait',
        riskTier: 'low',
        timeoutMs: 25,
      }),
      'REMOTE_APPROVAL_TIMEOUT',
    )

    const abort = new AbortController()
    const waitAborted = ctx.remoteApprovals.requestApproval({
      callId: 'call-abort',
      tool: 'bash',
      summary: 'Cancelled wait',
      riskTier: 'low',
      timeoutMs: 10_000,
      signal: abort.signal,
    })
    const abortExpectation = expectRejectCode(waitAborted, 'REMOTE_APPROVAL_ABORTED')
    abort.abort()
    await abortExpectation
    expect(ctx.remoteApprovals.listPendingApprovals()).toHaveLength(0)
  })

  it('mounts optional HTTP routes on webServer so paired devices can pair and approve over HTTP', async () => {
    const home = await makeTempHome()
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
    await ctx.plugin(RemoteApprovalsService, {
      enabled: true,
      home,
      publicBaseUrl: 'http://127.0.0.1:3080',
    })

    const origin = ctx.webServer.getOrigin()
    const pairing = ctx.remoteApprovals.createPairingCode()

    const pairRes = await fetch(`${origin}/remote-approvals/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: pairing.code,
        deviceName: 'PWA Client',
      }),
    })
    expect(pairRes.status).toBe(200)
    const paired = await pairRes.json() as { deviceId: string; deviceToken: string }
    expect(paired.deviceToken).toBeTruthy()

    const waiting = ctx.remoteApprovals.requestApproval({
      callId: 'call-http-1',
      tool: 'edit_file',
      summary: 'HTTP approved edit',
      riskTier: 'low',
      timeoutMs: 10_000,
    })
    const approvalId = ctx.remoteApprovals.listPendingApprovals()[0]!.approvalId

    // Unpaired token gets 401.
    const badRes = await fetch(`${origin}/remote-approvals/decision`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer invalid-token',
      },
      body: JSON.stringify({ approvalId, decision: 'allow' }),
    })
    expect(badRes.status).toBe(401)

    // Paired bearer token resumes the waiting call.
    const okRes = await fetch(`${origin}/remote-approvals/decision`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${paired.deviceToken}`,
      },
      body: JSON.stringify({ approvalId, decision: 'allow', reason: 'Approved from PWA' }),
    })
    expect(okRes.status).toBe(200)

    const outcome = await waiting
    expect(outcome).toMatchObject({
      approvalId,
      callId: 'call-http-1',
      decision: 'allow',
      deviceId: paired.deviceId,
      reason: 'Approved from PWA',
    })
  })

  it('rejects oversized HTTP bodies with 413, enforces unauthenticated 401 before payload validation, and rejects non-64-byte or over-24h VAPID JWTs', async () => {
    const home = await makeTempHome()
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
    await ctx.plugin(RemoteApprovalsService, {
      enabled: true,
      home,
      publicBaseUrl: 'http://127.0.0.1:3080',
    })

    const origin = ctx.webServer.getOrigin()

    // Missing Authorization header on /remote-approvals/decision returns 401 even if body has invalid decision.
    const noAuth = await fetch(`${origin}/remote-approvals/decision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approvalId: 'apr-1', decision: 'invalid' }),
    })
    expect(noAuth.status).toBe(401)

    // Oversized body (> 65_536 bytes) returns 413 Payload Too Large.
    const tooLarge = await fetch(`${origin}/remote-approvals/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'abc', deviceName: 'x'.repeat(70_000) }),
    })
    expect(tooLarge.status).toBe(413)

    // Verify VAPID JWT checks: IEEE P1363 64-byte signature length and <= 24h expiry.
    const { createVapidAuthorizationHeader, generateVapidKeyPair } = await import('../src/index.ts')
    const keys = generateVapidKeyPair()
    const nowMs = 1_700_000_000_000
    const auth = createVapidAuthorizationHeader({
      endpoint: 'https://push.browser.example/sub',
      subject: 'mailto:owner@example.com',
      vapidKeys: keys,
      nowMs,
    })
    const valid = verifyVapidJwt(auth, 'https://push.browser.example', keys.publicKey, nowMs)
    expect(valid.valid).toBe(true)

    const tokenPart = auth.split('t=')[1]!.split(',')[0]!
    const [hdr, pay, sig] = tokenPart.split('.')
    const sigBytes = Buffer.from(sig!, 'base64url')
    expect(sigBytes.length).toBe(64)

    const derLikeSig = Buffer.concat([sigBytes, Buffer.from([0x00, 0x01])]).toString('base64url')
    const badSigHeader = `vapid t=${hdr}.${pay}.${derLikeSig}, k=${keys.publicKey}`
    const derCheck = verifyVapidJwt(badSigHeader, 'https://push.browser.example', keys.publicKey, nowMs)
    expect(derCheck.valid).toBe(false)
    expect(derCheck.reason).toContain('64 raw IEEE P1363')

    const tooFarExp = Buffer.from(JSON.stringify({
      aud: 'https://push.browser.example',
      exp: Math.floor(nowMs / 1000) + 100_000,
      sub: 'mailto:owner@example.com',
    }), 'utf8').toString('base64url')
    const farHeader = `vapid t=${hdr}.${tooFarExp}.${sig}, k=${keys.publicKey}`
    const farCheck = verifyVapidJwt(farHeader, 'https://push.browser.example', keys.publicKey, nowMs)
    expect(farCheck.valid).toBe(false)
    expect(farCheck.reason).toContain('24-hour maximum')
  })

  it('exercises full live loopback HTTP end-to-end flow: pair + single-use replay, VAPID key & ES256 verification, allow resume, and every security refusal (401/403/413/429/503)', async () => {
    const home = await makeTempHome()
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
    await ctx.plugin(RemoteApprovalsService, {
      enabled: true,
      home,
      publicBaseUrl: 'https://host.example.ts.net',
      vapidSubject: 'mailto:audit@example.com',
      maxRemoteRiskTier: 'medium',
      maxDecisionsPerMinute: 3,
      maxAuthFailuresPerMinute: 10,
    })

    const pushes: WebPushRequest[] = []
    ctx.remoteApprovals.setTransport(async (request) => {
      pushes.push(request)
      return { ok: true, status: 201 }
    })

    const origin = ctx.webServer.getOrigin()

    // 1. Fetch VAPID public key over real HTTP GET /remote-approvals/vapid-public-key.
    const vapidRes = await fetch(`${origin}/remote-approvals/vapid-public-key`)
    expect(vapidRes.status).toBe(200)
    const vapidBody = await vapidRes.json() as { vapidPublicKey: string; maxRemoteRiskTier: string }
    expect(vapidBody.vapidPublicKey).toBe(ctx.remoteApprovals.getVapidPublicKey())
    expect(vapidBody.maxRemoteRiskTier).toBe('medium')

    // 2. Pair primary device with push subscription via POST /remote-approvals/pair, then verify single-use replay fails (401).
    const pairCode = ctx.remoteApprovals.createPairingCode()
    const sub = makeSubscription('live-http-device')
    const pairRes = await fetch(`${origin}/remote-approvals/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: pairCode.code, deviceName: 'Live Phone', pushSubscription: sub }),
    })
    expect(pairRes.status).toBe(200)
    const primary = await pairRes.json() as { deviceId: string; deviceToken: string }

    const replayRes = await fetch(`${origin}/remote-approvals/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: pairCode.code, deviceName: 'Replay Device' }),
    })
    expect(replayRes.status).toBe(401)

    // Pair a second device (to revoke) and a third device (to disallow via allowlist).
    const revokePair = await fetch(`${origin}/remote-approvals/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: ctx.remoteApprovals.createPairingCode().code, deviceName: 'Revoked Phone' }),
    })
    const revokedDev = await revokePair.json() as { deviceId: string; deviceToken: string }
    await ctx.remoteApprovals.revokeDevice(revokedDev.deviceId)

    const disallowedPair = await fetch(`${origin}/remote-approvals/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: ctx.remoteApprovals.createPairingCode().code, deviceName: 'Blocked Phone' }),
    })
    const disallowedDev = await disallowedPair.json() as { deviceId: string; deviceToken: string }
    await ctx.remoteApprovals.disallowDevice(disallowedDev.deviceId)

    // 3. Trigger requestApproval -> verify Web Push payload & ES256 VAPID JWT against GET /remote-approvals/vapid-public-key.
    let medSettled = false
    const medWait = ctx.remoteApprovals.requestApproval({
      callId: 'call-live-1',
      tool: 'edit_file',
      summary: 'Apply patch',
      riskTier: 'medium',
      timeoutMs: 10_000,
    }).then((outcome) => { medSettled = true; return outcome })

    expect(pushes).toHaveLength(1)
    const pushReq = pushes[0]!
    expect(pushReq.endpoint).toBe(sub.endpoint)
    const jwtCheck = verifyVapidJwt(
      pushReq.headers.Authorization ?? '',
      'https://push.browser.example',
      vapidBody.vapidPublicKey,
    )
    expect(jwtCheck.valid).toBe(true)
    expect(jwtCheck.payload?.sub).toBe('mailto:audit@example.com')
    if (pushReq.payload.kind !== 'approval_request') throw new Error('expected approval_request')
    const medApprovalId = pushReq.payload.approvalId

    // 4. Verify unpaired (401), revoked (401), non-allowlisted (403), and oversized body (413)
    // never resume the waiting call (and auth runs before body schema validation).
    const unpairedRes = await fetch(`${origin}/remote-approvals/decision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer totally-forged-token' },
      body: JSON.stringify({ approvalId: medApprovalId, decision: 'bogus-decision' }),
    })
    expect(unpairedRes.status).toBe(401)

    const revokedRes = await fetch(`${origin}/remote-approvals/decision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${revokedDev.deviceToken}` },
      body: JSON.stringify({ approvalId: medApprovalId, decision: 'allow' }),
    })
    expect(revokedRes.status).toBe(401)

    const nonAllowlistedRes = await fetch(`${origin}/remote-approvals/decision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${disallowedDev.deviceToken}` },
      body: JSON.stringify({ approvalId: medApprovalId, decision: 'allow' }),
    })
    expect(nonAllowlistedRes.status).toBe(403)

    const oversizedRes = await fetch(`${origin}/remote-approvals/decision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${primary.deviceToken}` },
      body: JSON.stringify({ approvalId: medApprovalId, decision: 'allow', reason: 'A'.repeat(70_000) }),
    })
    expect(oversizedRes.status).toBe(413)
    expect(medSettled).toBe(false)

    // 5. Approve via POST /remote-approvals/decision with paired allowlisted bearer token -> resumes with 'allow'.
    const allowRes = await fetch(`${origin}/remote-approvals/decision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${primary.deviceToken}` },
      body: JSON.stringify({ approvalId: medApprovalId, decision: 'allow', reason: 'Verified' }),
    })
    expect(allowRes.status).toBe(200)
    const medOutcome = await medWait
    expect(medSettled).toBe(true)
    expect(medOutcome).toMatchObject({ approvalId: medApprovalId, decision: 'allow', deviceId: primary.deviceId })

    // 6. Verify 'high' and 'critical' risk tiers exceeding 'medium' cap return 403 and NEVER resume waiting calls.
    let highSettled = false
    const highWait = ctx.remoteApprovals.requestApproval({
      callId: 'call-live-high',
      tool: 'bash',
      summary: 'git push --force',
      riskTier: 'high',
      timeoutMs: 10_000,
    }).then((o) => { highSettled = true; return o })
    const highId = ctx.remoteApprovals.listPendingApprovals()[0]!.approvalId

    const highRes = await fetch(`${origin}/remote-approvals/decision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${primary.deviceToken}` },
      body: JSON.stringify({ approvalId: highId, decision: 'allow' }),
    })
    expect(highRes.status).toBe(403)
    expect(highSettled).toBe(false)

    let critSettled = false
    const critWait = ctx.remoteApprovals.requestApproval({
      callId: 'call-live-crit',
      tool: 'bash',
      summary: 'rm -rf /',
      riskTier: 'critical',
      timeoutMs: 10_000,
    }).then((o) => { critSettled = true; return o })
    const critId = ctx.remoteApprovals.listPendingApprovals().find(p => p.callId === 'call-live-crit')!.approvalId

    const critRes = await fetch(`${origin}/remote-approvals/decision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${primary.deviceToken}` },
      body: JSON.stringify({ approvalId: critId, decision: 'allow' }),
    })
    expect(critRes.status).toBe(403)
    expect(critSettled).toBe(false)

    // 7. Rate limit exhaustion (3 decisions already consumed by primary: 1 allow + 2 cap-blocked attempts -> 4th returns 429).
    const rlRes = await fetch(`${origin}/remote-approvals/decision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${primary.deviceToken}` },
      body: JSON.stringify({ approvalId: critId, decision: 'deny' }),
    })
    expect(rlRes.status).toBe(429)
    expect(highSettled).toBe(false)
    expect(critSettled).toBe(false)

    // 8. Kill switch immediately rejects waiting calls and refuses HTTP decision/pair with 503.
    const highReject = expectRejectCode(highWait, 'REMOTE_APPROVAL_KILL_SWITCH')
    const critReject = expectRejectCode(critWait, 'REMOTE_APPROVAL_KILL_SWITCH')
    await ctx.remoteApprovals.activateKillSwitch('Emergency stop')
    await Promise.all([highReject, critReject])

    const ksDecision = await fetch(`${origin}/remote-approvals/decision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${primary.deviceToken}` },
      body: JSON.stringify({ approvalId: critId, decision: 'allow' }),
    })
    expect(ksDecision.status).toBe(503)

    const ksPair = await fetch(`${origin}/remote-approvals/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'any', deviceName: 'Blocked' }),
    })
    expect(ksPair.status).toBe(503)
  })
})

describe('remote-approvals in the approval flow', () => {
  it('encrypts each push with RFC 8291 aes128gcm so the receiving browser can decrypt it', () => {
    const receiver = createECDH('prime256v1')
    const receiverPublic = receiver.generateKeys()
    const auth = Buffer.alloc(16, 7)
    const plaintext = Buffer.from(JSON.stringify({ kind: 'approval_request', tool: 'bash' }), 'utf8')
    const body = Buffer.from(encryptWebPushPayload(plaintext, {
      p256dh: receiverPublic.toString('base64url'), auth: auth.toString('base64url'),
    }))

    const salt = body.subarray(0, 16)
    expect(body.readUInt32BE(16)).toBe(4096)
    const keyLength = body.readUInt8(20)
    const senderPublic = body.subarray(21, 21 + keyLength)
    const shared = receiver.computeSecret(senderPublic)
    const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'latin1'), receiverPublic, senderPublic])
    const ikm = Buffer.from(hkdfSync('sha256', shared, auth, keyInfo, 32))
    const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'latin1'), 16))
    const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'latin1'), 12))
    const record = body.subarray(21 + keyLength)
    const decipher = createDecipheriv('aes-128-gcm', cek, nonce)
    decipher.setAuthTag(record.subarray(record.length - 16))
    const padded = Buffer.concat([decipher.update(record.subarray(0, record.length - 16)), decipher.final()])
    expect(padded.at(-1)).toBe(2)
    expect(padded.subarray(0, padded.length - 1).toString('utf8')).toBe(plaintext.toString('utf8'))
  })

  async function pairedService(): Promise<{ ctx: Context; deviceToken: string; pushes: WebPushRequest[] }> {
    const home = await makeTempHome()
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(RemoteApprovalsService, { enabled: true, home, maxRemoteRiskTier: 'high', mountHttpRoutes: false })
    const pushes: WebPushRequest[] = []
    ctx.remoteApprovals.setTransport(async (request) => {
      pushes.push(request)
      return { ok: true, status: 201 }
    })
    const pairing = ctx.remoteApprovals.createPairingCode()
    const paired = await ctx.remoteApprovals.completePairing({
      code: pairing.code, deviceName: 'Phone', pushSubscription: makeSubscription('flow'),
    })
    return { ctx, deviceToken: paired.deviceToken, pushes }
  }

  const agent = { session: { id: 'session-remote' } } as never

  it('resumes a waiting call when a paired device allows it before the person answers in the app', async () => {
    const { ctx, deviceToken, pushes } = await pairedService()
    const local = Promise.withResolvers<'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'>()
    const answer = ctx.waterfall('approval/request', { agent, toolName: 'bash', callId: 'call-1' as never, reason: 'git push --force' }, () => local.promise)
    await Promise.resolve()
    const pending = ctx.remoteApprovals.listPendingApprovals()
    expect(pending).toHaveLength(1)
    expect(pending[0]).toMatchObject({ tool: 'bash', summary: 'git push --force', riskTier: 'high', remoteApproveAllowed: true })
    expect(pushes[0]?.headers['Content-Encoding']).toBe('aes128gcm')
    ctx.remoteApprovals.submitDecision({ approvalId: pending[0]!.approvalId, deviceToken, decision: 'allow' })
    expect(await answer).toBe('allowed-once')
    local.resolve('rejected')
  })

  it('keeps the person in charge when they answer first, and withdraws the device request', async () => {
    const { ctx } = await pairedService()
    const answer = ctx.waterfall('approval/request', { agent, toolName: 'bash', callId: 'call-2' as never }, async () => 'rejected' as const)
    expect(await answer).toBe('rejected')
    expect(ctx.remoteApprovals.listPendingApprovals()).toHaveLength(0)
  })

  it('waits for the device when no answerer is attached in the app', async () => {
    const { ctx, deviceToken } = await pairedService()
    const answer = ctx.waterfall('approval/request', { agent, toolName: 'bash', callId: 'call-3' as never }, async () => 'unavailable' as const)
    await new Promise(resolve => setImmediate(resolve))
    const pending = ctx.remoteApprovals.listPendingApprovals()
    expect(pending).toHaveLength(1)
    ctx.remoteApprovals.submitDecision({ approvalId: pending[0]!.approvalId, deviceToken, decision: 'deny' })
    expect(await answer).toBe('rejected')
  })

  it('leaves approvals to the app when no device is paired', async () => {
    const home = await makeTempHome()
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(RemoteApprovalsService, { enabled: true, home, mountHttpRoutes: false })
    expect(await ctx.waterfall('approval/request', { agent, toolName: 'bash' }, async () => 'unavailable' as const)).toBe('unavailable')
    expect(ctx.remoteApprovals.listPendingApprovals()).toHaveLength(0)
  })

  it('serves the device page, lists waiting calls to a paired device only, and creates pairing codes for the signed-in person only', async () => {
    const home = await makeTempHome()
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
    await ctx.plugin(RemoteApprovalsService, { enabled: true, home })
    const origin = ctx.webServer.getOrigin()

    const page = await fetch(`${origin}/remote-approvals/app`)
    expect(page.status).toBe(200)
    expect(await page.text()).toContain('/remote-approvals/app.js')
    expect((await fetch(`${origin}/remote-approvals/sw.js`)).headers.get('content-type')).toContain('javascript')

    // Without the Host's sign-in the route refuses (401 when sign-in is configured, 503 in this bare server).
    expect((await fetch(`${origin}/remote-approvals/pairing-code`, { method: 'POST' })).status).toBeGreaterThanOrEqual(401)
    expect((await fetch(`${origin}/remote-approvals/pending`)).status).toBe(401)

    const pairing = ctx.remoteApprovals.createPairingCode()
    const paired = await ctx.remoteApprovals.completePairing({ code: pairing.code, deviceName: 'Phone' })
    const waiting = ctx.remoteApprovals.requestApproval({ callId: 'c', tool: 'bash', summary: 'deploy', riskTier: 'low', timeoutMs: 10_000 })
    const listed = await fetch(`${origin}/remote-approvals/pending`, { headers: { Authorization: `Bearer ${paired.deviceToken}` } })
    expect(listed.status).toBe(200)
    expect((await listed.json() as { pending: Array<{ summary: string }> }).pending.map(item => item.summary)).toEqual(['deploy'])

    const subscribed = await fetch(`${origin}/remote-approvals/subscription`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${paired.deviceToken}` },
      body: JSON.stringify({ pushSubscription: makeSubscription('page') }),
    })
    expect(subscribed.status).toBe(200)
    ctx.remoteApprovals.submitDecision({ approvalId: ctx.remoteApprovals.listPendingApprovals()[0]!.approvalId, deviceToken: paired.deviceToken, decision: 'deny' })
    await expect(waiting).resolves.toMatchObject({ decision: 'deny' })
  })})
