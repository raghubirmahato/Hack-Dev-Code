/** Mount wiring for Live talk prefetch, Desktop overlay bridge controls, fallback controls, and disposal cleanup. */
import { afterEach, expect, it, vi } from 'vitest'
import { Context, Service } from '@hackdevcode/cordis'
import { LocaleRuntime } from '@hackdevcode/dsh-client-locale/client'
import { SlotRegistry } from '@hackdevcode/dsh-client-ui-renderer/client'
import type { TypertRemoteContribution } from '@hackdevcode/dsh-typert-protocol'
import { createSnapshotStore } from '@hackdevcode/dsh-client-store'
import type { SessionId } from '@hackdevcode/dsh-session/types'
import { mountVoiceInput, inject } from '../src/client/mount.ts'
import { VoiceInput, type VoiceInputInjected } from '../src/client/VoiceInput.tsx'
import { LiveOverlayFallback, type LiveOverlayFallbackFace } from '../src/client/LiveOverlayFallback.tsx'
import type {
  DesktopOverlayBridge,
  DesktopOverlayBridgeState,
  DesktopOverlayBridgeUpdate,
  DesktopOverlayControlEvent,
} from '../src/client/live-overlay.ts'
import type { LiveTalkOverlayControlState, LiveTalkOverlaySnapshot } from '@hackdevcode/dsh-live-talk/client'

const audio = vi.hoisted(() => {
  class FakeRecording {
    static instances: FakeRecording[] = []
    static startGate: Promise<void> | undefined
    static failStart: Error | undefined
    disposed = false
    speechStart: (() => void) | undefined
    onPhrase: ((wav: Uint8Array) => void) | undefined
    onError: ((error: Error) => void) | undefined
    echoCancellation: boolean | undefined

    constructor(private readonly onDispose: () => void, readonly microphoneId?: string) {
      FakeRecording.instances.push(this)
    }

    async start(onError: (error: Error) => void, options?: {
      readonly onPhrase?: (wav: Uint8Array) => void
      readonly segmenter?: { readonly onSpeechStart?: () => void }
      readonly echoCancellation?: boolean
    }): Promise<void> {
      if (FakeRecording.startGate !== undefined) await FakeRecording.startGate
      if (FakeRecording.failStart !== undefined) throw FakeRecording.failStart
      this.onError = onError
      this.speechStart = options?.segmenter?.onSpeechStart
      this.onPhrase = options?.onPhrase
      this.echoCancellation = options?.echoCancellation
    }

    async dispose(): Promise<void> {
      if (this.disposed) return
      this.disposed = true
      this.onDispose()
    }
  }
  return { FakeRecording }
})

vi.mock('../src/client/audio.ts', () => ({ Recording: audio.FakeRecording, audioBase64: () => '' }))
vi.mock('../src/client/readiness.ts', () => ({
  observeReadiness: () => ({
    state: createSnapshotStore({ catalog: null, connected: true, error: null }),
    dispose: async () => {},
  }),
}))

const REMOTE: TypertRemoteContribution = { package: '@hackdevcode/dsh-experimental-api-speech-to-text', descriptors: [] }
const SID = 's-live' as SessionId

function assertLiveTalkActions(value: Record<string, unknown>): asserts value is Record<string, unknown> & VoiceInputInjected {
  if (typeof value.toggleLiveTalk !== 'function') throw new Error('missing toggleLiveTalk action')
  if (typeof value.hooks !== 'object' || value.hooks === null) throw new Error('missing action hooks')
}

function assertFallbackFace(value: Record<string, unknown>): asserts value is Record<string, unknown> & LiveOverlayFallbackFace {
  if (typeof value.desktopOverlayAvailable !== 'boolean') throw new Error('missing desktopOverlayAvailable')
  if (typeof value.hooks !== 'object' || value.hooks === null) throw new Error('missing fallback hooks')
  if (typeof value.pauseLiveTalk !== 'function' || typeof value.resumeLiveTalk !== 'function'
    || typeof value.takeOverLiveTalk !== 'function' || typeof value.stopLiveTalk !== 'function') {
    throw new Error('missing fallback control actions')
  }
}

afterEach(() => {
  audio.FakeRecording.instances.length = 0
  audio.FakeRecording.startGate = undefined
  audio.FakeRecording.failStart = undefined
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function snapshot(control?: Partial<LiveTalkOverlayControlState>): LiveTalkOverlaySnapshot {
  return {
    sessionId: SID,
    active: true,
    revision: 0,
    phase: 'listening',
    control: { sessionId: SID, paused: false, takeover: false, stopped: false, revision: 0, changedAt: 0, ...control },
    annotations: { highlights: [], ripples: [], pointers: [], callouts: [], pills: [], guides: [] },
    updatedAt: 0,
  }
}

function liveTalkRemote() {
  let revision = 0
  const setActive = vi.fn(async (request: { sessionId: SessionId; active: boolean }) => ({
    ok: true as const, value: { sessionId: request.sessionId, active: request.active },
  }))
  const controlOverlay = vi.fn(async (request: { sessionId: SessionId; action: string; source?: string }) => {
    revision += 1
    const paused = request.action !== 'resume'
    const takeover = request.action === 'takeover'
    const stopped = request.action === 'stop' || request.action === 'emergency-stop'
    return { ok: true as const, value: snapshot({ paused, takeover, stopped, revision, changedAt: revision }) }
  })
  return {
    setActive,
    isActive: vi.fn(async (request: { sessionId: SessionId }) => ({
      ok: true as const, value: { sessionId: request.sessionId, active: true },
    })),
    latestReply: vi.fn(async () => ({ ok: true as const, value: null })),
    reportTurnOutcome: vi.fn(async () => ({ ok: true as const, value: undefined })),
    prefetch: vi.fn(async (_request: { sessionId: SessionId }) => ({
      ok: true as const, value: { readOnly: true as const, summary: 'Latest reply: Inbox', active: true, at: 1 },
    })),
    overlayState: vi.fn(async () => ({ ok: true as const, value: snapshot() })),
    controlOverlay,
  }
}

async function fixture(liveTalk: ReturnType<typeof liveTalkRemote>) {
  const ctx = new Context()
  const unmount = vi.fn(async () => {})
  class Remote extends Service {
    constructor() { super(ctx, 'remote') }
    async $mount(contribution: TypertRemoteContribution) {
      expect(contribution).toBe(REMOTE)
      return unmount
    }
  }
  new Remote()
  ctx.provide('remote.speech', {
    configure: vi.fn(async () => ({ ok: true, value: {} })),
    prepare: vi.fn(async () => ({ ok: true, value: {} })),
    cancelPreparation: vi.fn(async () => ({ ok: true, value: {} })),
    transcribe: vi.fn(async () => ({ ok: true, value: {} })),
  })
  ctx.provide('remote.liveTalk', liveTalk)
  ctx.provide('locale', new LocaleRuntime(ctx))
  await ctx.plugin(SlotRegistry)
  ctx.slots.register({ name: 'root', children: {
    'conversation.input.activity': { kind: 'single', scope: 'session' },
    'plugins.bundle.activation': { kind: 'keyed', scope: 'root' },
    'plugins.bundle.config': { kind: 'keyed', scope: 'root' },
    'shell.overlay': { kind: 'list', scope: 'root' },
  } } as never, () => null)
  const fiber = ctx.plugin({ inject: [...inject], apply: scope => mountVoiceInput(scope, REMOTE) })
  await fiber
  const actions = ctx.slots.entries('conversation.input.activity').find(item => item.component === VoiceInput)!.inject!()
  assertLiveTalkActions(actions)
  return { ctx, fiber, actions }
}

it('wires prefetch and fallback DOM controls through the Host overlay contract', async () => {
  const liveTalk = liveTalkRemote()
  const b = await fixture(liveTalk)
  try {
    const fallback = b.ctx.slots.entries('shell.overlay').find(item => item.component === LiveOverlayFallback)
    expect(fallback).toBeDefined()
    const face = fallback!.inject!()
    assertFallbackFace(face)
    expect(face.desktopOverlayAvailable).toBe(false)
    expect(b.actions.toggleLiveTalk).toBeTypeOf('function')

    await expect(b.actions.toggleLiveTalk!(SID)).resolves.toBeUndefined()
    expect(b.actions.hooks.liveTalk.getSnapshot()).toMatchObject({ active: true, phase: 'listening', paused: false })
    expect(audio.FakeRecording.instances).toHaveLength(1)
    expect(audio.FakeRecording.instances[0]!.echoCancellation).toBe(true)
    expect(liveTalk.setActive).toHaveBeenLastCalledWith({ sessionId: SID, active: true })

    audio.FakeRecording.instances[0]!.speechStart?.()
    expect(liveTalk.prefetch).toHaveBeenCalledWith({ sessionId: SID })
    await vi.waitFor(() => {
      expect(b.actions.hooks.liveTalk.getSnapshot()).toMatchObject({
        speculation: 'ready', prefetchSummary: 'Latest reply: Inbox',
      })
    })

    await face.pauseLiveTalk()
    expect(liveTalk.controlOverlay).toHaveBeenLastCalledWith({ sessionId: SID, action: 'pause', source: 'fallback' })
    await vi.waitFor(() => { expect(b.actions.hooks.liveTalk.getSnapshot().paused).toBe(true) })

    await face.resumeLiveTalk()
    expect(liveTalk.controlOverlay).toHaveBeenLastCalledWith({ sessionId: SID, action: 'resume', source: 'fallback' })
    await vi.waitFor(() => { expect(b.actions.hooks.liveTalk.getSnapshot().paused).toBe(false) })
    expect(audio.FakeRecording.instances).toHaveLength(2)

    await face.takeOverLiveTalk()
    expect(liveTalk.controlOverlay).toHaveBeenLastCalledWith({ sessionId: SID, action: 'takeover', source: 'fallback' })
    await vi.waitFor(() => { expect(b.actions.hooks.liveTalk.getSnapshot().takeover).toBe(true) })

    await face.stopLiveTalk()
    expect(liveTalk.controlOverlay).toHaveBeenLastCalledWith({ sessionId: SID, action: 'stop', source: 'fallback' })
    await vi.waitFor(() => { expect(b.actions.hooks.liveTalk.getSnapshot().active).toBe(false) })
    expect(liveTalk.setActive).toHaveBeenLastCalledWith({ sessionId: SID, active: false })
    expect(audio.FakeRecording.instances.at(-1)?.disposed).toBe(true)
  } finally {
    await b.ctx.fiber.dispose()
  }
})

it('shows the native Desktop overlay, forwards control events, and cleans up on stop and disposal', async () => {
  let controlListener: ((event: DesktopOverlayControlEvent) => void) | undefined
  const unsubscribeControl = vi.fn()
  const show = vi.fn(async (_state: DesktopOverlayBridgeState) => {})
  const hide = vi.fn(async () => {})
  const update = vi.fn(async (_patch: DesktopOverlayBridgeUpdate) => {})
  const subscribeControl = vi.fn((listener: (event: DesktopOverlayControlEvent) => void) => {
    controlListener = listener
    return unsubscribeControl
  })
  const desktop: DesktopOverlayBridge = { show, hide, update, subscribeControl }
  vi.stubGlobal('dshDesktop', { overlay: desktop })
  const liveTalk = liveTalkRemote()
  const b = await fixture(liveTalk)
  try {
    await b.actions.toggleLiveTalk!(SID)
    expect(show).toHaveBeenCalledTimes(1)
    expect(show.mock.calls[0]?.[0]).toMatchObject({
      visible: true, sessionId: 's-live', phase: 'listening', paused: false, takeover: false, stopped: false,
    })
    expect(controlListener).toBeDefined()

    controlListener?.({
      kind: 'pause', source: 'control-bar', at: 1, paused: true, takeover: false, stopped: false, sessionId: 's-live',
    })
    await vi.waitFor(() => {
      expect(liveTalk.controlOverlay).toHaveBeenLastCalledWith({ sessionId: SID, action: 'pause', source: 'control-bar' })
    })
    await vi.waitFor(() => { expect(b.actions.hooks.liveTalk.getSnapshot().paused).toBe(true) })

    controlListener?.({
      kind: 'emergency-stop', source: 'double-escape', at: 2, paused: true, takeover: false, stopped: true, sessionId: 's-live',
    })
    await vi.waitFor(() => {
      expect(liveTalk.controlOverlay).toHaveBeenLastCalledWith({
        sessionId: SID, action: 'emergency-stop', source: 'double-escape',
      })
    })
    await vi.waitFor(() => { expect(b.actions.hooks.liveTalk.getSnapshot().active).toBe(false) })
    expect(hide).toHaveBeenCalled()
    expect(unsubscribeControl).toHaveBeenCalled()
    expect(audio.FakeRecording.instances[0]?.disposed).toBe(true)
    expect(liveTalk.setActive).toHaveBeenLastCalledWith({ sessionId: SID, active: false })
  } finally {
    await b.ctx.fiber.dispose()
  }
})

it('stops active Live talk overlay polling and capture when the Client plugin is disposed', async () => {
  const show = vi.fn(async () => {})
  const hide = vi.fn(async () => {})
  const update = vi.fn(async () => {})
  const subscribeControl = vi.fn(() => vi.fn())
  const desktop: DesktopOverlayBridge = { show, hide, update, subscribeControl }
  vi.stubGlobal('dshDesktop', { overlay: desktop })
  const liveTalk = liveTalkRemote()
  const b = await fixture(liveTalk)
  await b.actions.toggleLiveTalk!(SID)
  expect(b.actions.hooks.liveTalk.getSnapshot().active).toBe(true)
  await b.fiber.dispose()
  await vi.waitFor(() => { expect(b.actions.hooks.liveTalk.getSnapshot().active).toBe(false) })
  expect(hide).toHaveBeenCalled()
  expect(audio.FakeRecording.instances[0]?.disposed).toBe(true)
  expect(liveTalk.setActive).toHaveBeenLastCalledWith({ sessionId: SID, active: false })
  await b.ctx.fiber.dispose()
})

it('surfaces a mid-session microphone failure instead of silently ending Live talk', async () => {
  const liveTalk = liveTalkRemote()
  const b = await fixture(liveTalk)
  try {
    await b.actions.toggleLiveTalk!(SID)
    audio.FakeRecording.instances[0]!.onError?.(new Error('microphone unplugged'))
    await vi.waitFor(() => {
      expect(b.actions.hooks.liveTalk.getSnapshot()).toMatchObject({ active: false, error: 'microphone unplugged' })
    })
    expect(audio.FakeRecording.instances[0]?.disposed).toBe(true)
    expect(liveTalk.setActive).toHaveBeenLastCalledWith({ sessionId: SID, active: false })
  } finally {
    await b.ctx.fiber.dispose()
  }
})

it('does not publish a late start failure after the person stops Live talk while starting', async () => {
  const liveTalk = liveTalkRemote()
  const b = await fixture(liveTalk)
  try {
    const gate = Promise.withResolvers<undefined>()
    audio.FakeRecording.startGate = gate.promise
    audio.FakeRecording.failStart = new Error('permission')
    const starting = b.actions.toggleLiveTalk!(SID)
    await vi.waitFor(() => { expect(audio.FakeRecording.instances).toHaveLength(1) })
    await b.actions.toggleLiveTalk!(SID)
    expect(b.actions.hooks.liveTalk.getSnapshot()).toMatchObject({ active: false })
    gate.resolve(undefined)
    await starting
    expect(b.actions.hooks.liveTalk.getSnapshot()).toMatchObject({ active: false })
    expect(b.actions.hooks.liveTalk.getSnapshot().error).toBeUndefined()
    expect(liveTalk.setActive).toHaveBeenLastCalledWith({ sessionId: SID, active: false })
  } finally {
    await b.ctx.fiber.dispose()
  }
})
