import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { linuxBackend } from '../src/displays.ts'
import type { CommandRunner } from '../src/displays.ts'
import { parseKeys } from '../src/keys.ts'
import {
  PORTAL_BUTTON_CODES,
  PORTAL_DEVICE_KEYBOARD,
  PORTAL_DEVICE_POINTER,
  PORTAL_PERSIST_UNTIL_REVOKED,
  WAYLAND_PORTAL_HELPER,
  WaylandPortalInput,
  charToKeysym,
  createFileRestoreTokenStore,
  detectXkbLayout,
  evdevCodesForXkbLayout,
  parseGnomeInputSources,
  parseHyprlandActiveKeymap,
  parseLocalectlStatus,
  parseSetxkbmapQuery,
  parseSwayActiveLayout,
  resolveX11Keysym,
  xkbKeyStrokeForChar,
  type PortalBus,
  type PortalSelectDevicesOptions,
} from '../src/wayland-portal.ts'

const WAYLAND_ENV = { XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0', XDG_CURRENT_DESKTOP: 'GNOME' }

interface RecordedPortalEvent {
  readonly op: string
  readonly args: readonly unknown[]
}

/** Deterministic in-memory fake of `org.freedesktop.portal.RemoteDesktop`. */
function createFakePortalBus(options: {
  readonly available?: boolean
  readonly validRestoreTokens?: Set<string>
  readonly rotatedTokens?: string[]
  readonly streamNodeId?: number
  readonly denyWithoutToken?: boolean
} = {}) {
  const events: RecordedPortalEvent[] = []
  const validTokens = options.validRestoreTokens ?? new Set<string>()
  const rotatedQueue = [...(options.rotatedTokens ?? ['restore-token-v1', 'restore-token-v2', 'restore-token-v3'])]
  const selectedTokens = new Map<string, string | undefined>()
  let sessionSeq = 0
  let promptsShown = 0
  const closedSessions: string[] = []

  const bus: PortalBus = {
    async isAvailable() {
      return options.available ?? true
    },
    async createSession(req) {
      sessionSeq += 1
      const handle = `/org/freedesktop/portal/desktop/session/test/s${String(sessionSeq)}`
      events.push({ op: 'CreateSession', args: [req.handle_token, req.session_handle_token] })
      return { response: 0, results: { session_handle: handle } }
    },
    async selectDevices(sessionHandle, req: PortalSelectDevicesOptions) {
      events.push({ op: 'SelectDevices', args: [sessionHandle, req.types, req.persist_mode, req.restore_token ?? null] })
      selectedTokens.set(sessionHandle, req.restore_token)
      return { response: 0, results: {} }
    },
    async start(sessionHandle, parentWindow, req) {
      events.push({ op: 'Start', args: [sessionHandle, parentWindow, req.handle_token] })
      const provided = selectedTokens.get(sessionHandle)
      if (provided !== undefined) {
        if (!validTokens.has(provided)) {
          return { response: 2, results: {} }
        }
        // Valid restore token skips the interactive user consent prompt.
        const nextToken = rotatedQueue.shift() ?? provided
        validTokens.add(nextToken)
        return {
          response: 0,
          results: {
            devices: PORTAL_DEVICE_KEYBOARD | PORTAL_DEVICE_POINTER,
            restore_token: nextToken,
            streams: [{ node_id: options.streamNodeId ?? 42, width: 1920, height: 1080 }],
          },
        }
      }
      promptsShown += 1
      if (options.denyWithoutToken === true) {
        return { response: 1, results: {} }
      }
      const issued = rotatedQueue.shift() ?? `restore-token-${String(sessionSeq)}`
      validTokens.add(issued)
      return {
        response: 0,
        results: {
          devices: PORTAL_DEVICE_KEYBOARD | PORTAL_DEVICE_POINTER,
          restore_token: issued,
          streams: [{ node_id: options.streamNodeId ?? 42, width: 1920, height: 1080 }],
        },
      }
    },
    async notifyPointerMotionAbsolute(sessionHandle, stream, x, y) {
      events.push({ op: 'NotifyPointerMotionAbsolute', args: [sessionHandle, stream, x, y] })
    },
    async notifyPointerMotion(sessionHandle, dx, dy) {
      events.push({ op: 'NotifyPointerMotion', args: [sessionHandle, dx, dy] })
    },
    async notifyPointerButton(sessionHandle, button, state) {
      events.push({ op: 'NotifyPointerButton', args: [sessionHandle, button, state] })
    },
    async notifyPointerAxisDiscrete(sessionHandle, axis, steps) {
      events.push({ op: 'NotifyPointerAxisDiscrete', args: [sessionHandle, axis, steps] })
    },
    async notifyKeyboardKeysym(sessionHandle, keysym, state) {
      events.push({ op: 'NotifyKeyboardKeysym', args: [sessionHandle, keysym, state] })
    },
    async notifyKeyboardKeycode(sessionHandle, keycode, state) {
      events.push({ op: 'NotifyKeyboardKeycode', args: [sessionHandle, keycode, state] })
    },
    async closeSession(sessionHandle) {
      closedSessions.push(sessionHandle)
      events.push({ op: 'CloseSession', args: [sessionHandle] })
    },
  }

  return {
    bus,
    events,
    closedSessions,
    getPromptsShown: () => promptsShown,
  }
}

const tempDirs: string[] = []

async function makeTempTokenPath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'hackdev-wayland-portal-'))
  tempDirs.push(dir)
  return join(dir, 'wayland-portal-token.json')
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) await rm(dir, { recursive: true, force: true })
  }
})

describe('Wayland RemoteDesktop portal restore token persistence', () => {
  it('persists the restore token on first authorization and reuses it without re-prompting', async () => {
    const tokenPath = await makeTempTokenPath()
    const fake = createFakePortalBus({ rotatedTokens: ['tok-initial', 'tok-rotated'] })
    const store = createFileRestoreTokenStore(tokenPath)

    const first = new WaylandPortalInput({ bus: fake.bus, tokenStore: store, env: WAYLAND_ENV, stepDelayMs: 0 })
    const session1 = await first.ensureSession()
    expect(session1.restored).toBe(false)
    expect(session1.streamId).toBe(42)
    expect(fake.getPromptsShown()).toBe(1)
    expect(fake.events.find(e => e.op === 'SelectDevices')?.args).toEqual([
      session1.sessionHandle,
      PORTAL_DEVICE_KEYBOARD | PORTAL_DEVICE_POINTER,
      PORTAL_PERSIST_UNTIL_REVOKED,
      null,
    ])
    const saved1 = JSON.parse(await readFile(tokenPath, 'utf8')) as { restoreToken: string; desktop?: string }
    expect(saved1.restoreToken).toBe('tok-initial')
    expect(saved1.desktop).toBe('GNOME')
    await first.close()

    // Second run loads tok-initial, skips permission prompt, and saves the rotated token.
    const second = new WaylandPortalInput({ bus: fake.bus, tokenStore: store, env: WAYLAND_ENV, stepDelayMs: 0 })
    const session2 = await second.ensureSession()
    expect(session2.restored).toBe(true)
    expect(fake.getPromptsShown()).toBe(1)
    const selectCalls = fake.events.filter(e => e.op === 'SelectDevices')
    expect(selectCalls[1]?.args).toEqual([
      session2.sessionHandle,
      PORTAL_DEVICE_KEYBOARD | PORTAL_DEVICE_POINTER,
      PORTAL_PERSIST_UNTIL_REVOKED,
      'tok-initial',
    ])
    const saved2 = JSON.parse(await readFile(tokenPath, 'utf8')) as { restoreToken: string }
    expect(saved2.restoreToken).toBe('tok-rotated')
    await second.close()
  })

  it('clears a stale restore token and retries once cleanly', async () => {
    const tokenPath = await makeTempTokenPath()
    const store = createFileRestoreTokenStore(tokenPath)
    await store.save('expired-token', 'GNOME')

    const fake = createFakePortalBus({ validRestoreTokens: new Set(), rotatedTokens: ['fresh-token'] })
    const portal = new WaylandPortalInput({ bus: fake.bus, tokenStore: store, env: WAYLAND_ENV, stepDelayMs: 0 })
    const session = await portal.ensureSession()
    expect(session.restored).toBe(false)
    expect(fake.getPromptsShown()).toBe(1)
    expect(fake.closedSessions).toHaveLength(1)
    expect(await store.load()).toBe('fresh-token')
    await portal.close()
  })

  it('reports user refusal clearly when permission is denied', async () => {
    const tokenPath = await makeTempTokenPath()
    const fake = createFakePortalBus({ denyWithoutToken: true })
    const portal = new WaylandPortalInput({
      bus: fake.bus,
      tokenStore: createFileRestoreTokenStore(tokenPath),
      env: WAYLAND_ENV,
      stepDelayMs: 0,
    })
    await expect(portal.ensureSession()).rejects.toThrow('declined the Wayland RemoteDesktop permission dialog')
  })
})

describe('XKB layout detection and keymap translation', () => {
  it('parses GNOME, Sway, Hyprland, localectl and setxkbmap outputs', () => {
    expect(parseGnomeInputSources("[('xkb', 'de+nodeadkeys'), ('xkb', 'us')]")).toEqual({
      layout: 'de', variant: 'nodeadkeys', source: 'gnome',
    })
    expect(parseSwayActiveLayout(JSON.stringify([
      { type: 'pointer', name: 'Mouse' },
      { type: 'keyboard', xkb_active_layout_name: 'French (AZERTY)' },
    ]))).toEqual({ layout: 'fr', source: 'sway' })
    expect(parseHyprlandActiveKeymap(JSON.stringify({
      keyboards: [
        { main: false, active_keymap: 'English (US)' },
        { main: true, active_keymap: 'German (no dead keys)' },
      ],
    }))).toEqual({ layout: 'de', source: 'hyprland' })
    expect(parseLocalectlStatus('   System Locale: LANG=en_US.UTF-8\n       VC Keymap: de\n      X11 Layout: us\n     X11 Variant: dvorak\n')).toEqual({
      layout: 'dvorak', variant: 'dvorak', source: 'localectl',
    })
    expect(parseSetxkbmapQuery('rules:      evdev\nlayout:     fr,us\nvariant:    oss,\n')).toEqual({
      layout: 'fr', variant: 'oss', source: 'setxkbmap',
    })
  })

  it('detects active layout from env or compositor command output', async () => {
    const noop: CommandRunner = async () => ''
    expect(await detectXkbLayout(noop, { XKB_DEFAULT_LAYOUT: 'fr', XKB_DEFAULT_VARIANT: 'oss' })).toEqual({
      layout: 'fr', variant: 'oss', source: 'env',
    })
    const gnomeRun: CommandRunner = async (file, args) =>
      file === 'gsettings' && args.includes('mru-sources') ? "[('xkb', 'de')]" : ''
    expect(await detectXkbLayout(gnomeRun, { XDG_CURRENT_DESKTOP: 'GNOME' })).toEqual({
      layout: 'de', source: 'gnome',
    })
  })

  it('maps characters and chords according to active XKB layouts (US, DE QWERTZ, FR AZERTY, Dvorak)', () => {
    // US vs German QWERTZ swap y and z, and place minus on keycode 53.
    expect(xkbKeyStrokeForChar('z', 'us')).toEqual({ keycode: 44 })
    expect(xkbKeyStrokeForChar('z', 'de')).toEqual({ keycode: 21 })
    expect(xkbKeyStrokeForChar('y', 'de')).toEqual({ keycode: 44 })
    expect(xkbKeyStrokeForChar('-', 'de')).toEqual({ keycode: 53 })
    expect(xkbKeyStrokeForChar('\u00FC', 'de')).toEqual({ keycode: 26 })

    // French AZERTY swaps a/q, z/w, requires Shift for digits, and AltGr for @.
    expect(xkbKeyStrokeForChar('a', 'fr')).toEqual({ keycode: 16 })
    expect(xkbKeyStrokeForChar('q', 'fr')).toEqual({ keycode: 30 })
    expect(xkbKeyStrokeForChar('1', 'fr')).toEqual({ keycode: 2, shift: true })
    expect(xkbKeyStrokeForChar('@', 'fr')).toEqual({ keycode: 11, altGr: true })

    // Dvorak layout places 'e' on keycode 32 and 't' on 37.
    expect(xkbKeyStrokeForChar('e', 'dvorak')).toEqual({ keycode: 32 })
    expect(xkbKeyStrokeForChar('t', 'dvorak')).toEqual({ keycode: 37 })

    // Layout-aware chord codes and X11 keysyms.
    expect(evdevCodesForXkbLayout('z', 'de')).toEqual([21])
    expect(evdevCodesForXkbLayout('1', 'fr')).toEqual([42, 2])
    expect(resolveX11Keysym('ctrl')).toBe(0xFFE3)
    expect(resolveX11Keysym('Return')).toBe(0xFF0D)
    expect(resolveX11Keysym('F10')).toBe(0xFFC7)
    expect(charToKeysym('\u00FC')).toBe(0x00FC)
    expect(charToKeysym('\u20AC')).toBe(0x010020AC)
  })

  it('dispatches layout-aware keycodes in keycode mode and Unicode keysyms in keysym mode', async () => {
    const tokenPath = await makeTempTokenPath()
    const fakeKeycode = createFakePortalBus()
    const keycodePortal = new WaylandPortalInput({
      bus: fakeKeycode.bus,
      tokenStore: createFileRestoreTokenStore(tokenPath),
      env: { ...WAYLAND_ENV, XKB_DEFAULT_LAYOUT: 'de' },
      keyboardMode: 'keycode',
      stepDelayMs: 0,
    })
    await keycodePortal.type('z\u00FC')
    await keycodePortal.keys(parseKeys('ctrl+z'))
    const keycodeEvents = fakeKeycode.events.filter(e => e.op === 'NotifyKeyboardKeycode')
    // 'z' -> 21 down/up, '\u00FC' -> 26 down/up, ctrl+z -> 29 down, 21 down, 21 up, 29 up
    expect(keycodeEvents.map(e => e.args.slice(1))).toEqual([
      [21, 1], [21, 0],
      [26, 1], [26, 0],
      [29, 1], [21, 1], [21, 0], [29, 0],
    ])

    const fakeKeysym = createFakePortalBus()
    const keysymPortal = new WaylandPortalInput({
      bus: fakeKeysym.bus,
      tokenStore: createFileRestoreTokenStore(tokenPath),
      env: { ...WAYLAND_ENV, XKB_DEFAULT_LAYOUT: 'fr' },
      keyboardMode: 'keysym',
      stepDelayMs: 0,
    })
    await keysymPortal.type('a\u20AC\n')
    const keysymEvents = fakeKeysym.events.filter(e => e.op === 'NotifyKeyboardKeysym')
    expect(keysymEvents.map(e => e.args.slice(1))).toEqual([
      [0x61, 1], [0x61, 0],
      [0x010020AC, 1], [0x010020AC, 0],
      [0xFF0D, 1], [0xFF0D, 0],
    ])
  })
})

describe('linuxBackend Wayland portal integration', () => {
  it('routes pointer, drag, scroll, keys, holdKeys, pressButton, type and close through the RemoteDesktop portal', async () => {
    const tokenPath = await makeTempTokenPath()
    const fake = createFakePortalBus({ streamNodeId: 7 })
    const shellCalls: string[][] = []
    const run: CommandRunner = async (file, args) => {
      shellCalls.push([file, ...args])
      if (file === 'gsettings' && args.includes('mru-sources')) return "[('xkb', 'fr')]"
      if (file === 'sh' && args.some(arg => arg.includes('wl-copy'))) return 'COPIED\n'
      return ''
    }

    const backend = linuxBackend(run, WAYLAND_ENV, {
      portalBus: fake.bus,
      tokenStore: createFileRestoreTokenStore(tokenPath),
    })

    await backend.pointer(120, 340, 'left', 2, parseKeys('ctrl')[0])
    await backend.drag(10, 20, 210, 20, 'left')
    await backend.scroll(50, 60, 3, false)
    await backend.scroll(50, 60, 2, true)
    await backend.pressButton(80, 90, 'right', true)
    const shiftChord = parseKeys('shift')[0]
    if (shiftChord === undefined) throw new Error('expected shift chord')
    await backend.holdKeys(shiftChord, true)
    await backend.keys(parseKeys('alt+tab'))
    await backend.type('hello', false)
    await backend.type('pasted text', true)
    backend.close()

    // Never invoked ydotool or xdotool.
    expect(shellCalls.some(call => call[0] === 'ydotool' || call[0] === 'xdotool')).toBe(false)

    // Verify portal pointer clicks, drag release, scroll axes, and ctrl+v paste.
    expect(fake.events.some(e => e.op === 'NotifyPointerMotionAbsolute' && e.args[1] === 7 && e.args[2] === 120 && e.args[3] === 340)).toBe(true)
    const leftClicks = fake.events.filter(e => e.op === 'NotifyPointerButton' && e.args[1] === PORTAL_BUTTON_CODES.left)
    expect(leftClicks.length).toBeGreaterThanOrEqual(6) // 2 double-clicks + drag down/up
    expect(fake.events.some(e => e.op === 'NotifyPointerAxisDiscrete' && e.args[1] === 0 && e.args[2] === -3)).toBe(true)
    expect(fake.events.some(e => e.op === 'NotifyPointerAxisDiscrete' && e.args[1] === 1 && e.args[2] === 2)).toBe(true)
    expect(fake.events.some(e => e.op === 'NotifyPointerButton' && e.args[1] === PORTAL_BUTTON_CODES.right && e.args[2] === 1)).toBe(true)
    // Paste sent Ctrl (0xFFE3) + 'v' (0x76) via portal keysyms.
    const keysyms = fake.events.filter(e => e.op === 'NotifyKeyboardKeysym').map(e => e.args.slice(1))
    expect(keysyms.slice(-4)).toEqual([
      [0xFFE3, 1], [0x76, 1], [0x76, 0], [0xFFE3, 0],
    ])
  })

  it('pastes into a terminal through the portal with ctrl+shift+v', async () => {
    const fake = createFakePortalBus()
    const run: CommandRunner = async (file, args) => {
      if (file === 'gdbus' && args.some(arg => arg.endsWith('Windows.List'))) {
        const place = { x: 0, y: 0, width: 640, height: 480 }
        const terminal = { id: 7, pid: 50, wm_class: 'org.gnome.Terminal', title: 'Shell', ...place, focus: true }
        return `('${JSON.stringify([terminal])}',)\n`
      }
      return file === 'sh' && args.some(arg => arg.includes('wl-copy')) ? 'COPIED\n' : ''
    }
    const tokenStore = createFileRestoreTokenStore(await makeTempTokenPath())
    const backend = linuxBackend(run, WAYLAND_ENV, { portalBus: fake.bus, tokenStore })
    await backend.type('pasted text', true)
    backend.close()
    const keysyms = fake.events.filter(e => e.op === 'NotifyKeyboardKeysym').map(e => e.args.slice(1))
    expect(keysyms.map(([, down]) => down)).toEqual([1, 1, 1, 0, 0, 0])
    expect(keysyms.slice(0, 2)).toEqual([[0xFFE3, 1], [0xFFE1, 1]])
  })

  it('falls back to ydotool when the portal bus reports unavailable', async () => {
    const fake = createFakePortalBus({ available: false })
    const calls: string[][] = []
    const run: CommandRunner = async (file, args) => {
      calls.push([file, ...args])
      return ''
    }
    const backend = linuxBackend(run, WAYLAND_ENV, { portalBus: fake.bus })
    await backend.keys(parseKeys('enter'))
    expect(calls.filter(call => call[0] !== 'sh')).toEqual([['ydotool', 'key', '28:1', '28:0']])
  })

  it('leaves the portal alone while ydotoold runs, since GNOME refuses its pointer positions', async () => {
    const fake = createFakePortalBus()
    const calls: string[][] = []
    const run: CommandRunner = async (file, args) => {
      calls.push([file, ...args])
      return file === 'sh' && String(args[1]).startsWith('pgrep -x ydotoold') ? 'yes' : ''
    }
    await linuxBackend(run, WAYLAND_ENV, { portalBus: fake.bus }).pointer(30, 40, 'left', 1)
    expect(calls.some(call => call[0] === 'ydotool' && call[1] === 'mousemove')).toBe(true)
    expect(fake.events).toEqual([])
  })

  it('deduplicates concurrent ensureSession calls and closes sessions opened during close()', async () => {
    const tokenPath = await makeTempTokenPath()
    const fake = createFakePortalBus()
    let releaseStart: (() => void) | undefined
    const slowBus: PortalBus = {
      ...fake.bus,
      async start(sessionHandle, parentWindow, req) {
        await new Promise<void>((resolve) => { releaseStart = resolve })
        return fake.bus.start(sessionHandle, parentWindow, req)
      },
    }
    const store = createFileRestoreTokenStore(tokenPath)
    const portal = new WaylandPortalInput({ bus: slowBus, tokenStore: store, env: WAYLAND_ENV, stepDelayMs: 0 })

    const p1 = portal.ensureSession()
    const p2 = portal.ensureSession()
    await new Promise(resolve => setTimeout(resolve, 10))
    releaseStart?.()
    const [s1, s2] = await Promise.all([p1, p2])
    expect(s1.sessionHandle).toBe(s2.sessionHandle)
    expect(fake.events.filter(e => e.op === 'CreateSession')).toHaveLength(1)
    // Atomic save should leave only the target JSON file and no leftover .tmp files.
    expect(await readdir(dirname(tokenPath))).toEqual(['wayland-portal-token.json'])
    await portal.close()

    // Now test close() racing with an in-flight ensureSession().
    let releaseStart2: (() => void) | undefined
    const racingBus: PortalBus = {
      ...fake.bus,
      async start(sessionHandle, parentWindow, req) {
        await new Promise<void>((resolve) => { releaseStart2 = resolve })
        return fake.bus.start(sessionHandle, parentWindow, req)
      },
    }
    const portal2 = new WaylandPortalInput({ bus: racingBus, tokenStore: store, env: WAYLAND_ENV, stepDelayMs: 0 })
    const opening = portal2.ensureSession()
    await new Promise(resolve => setTimeout(resolve, 10))
    const closing = portal2.close()
    releaseStart2?.()
    await expect(opening).rejects.toThrow('closed while opening')
    await closing
    expect(portal2.currentSession()).toBeUndefined()
    expect(fake.closedSessions.length).toBeGreaterThanOrEqual(2)
  })

  it('closes the portal session handle if selectDevices throws an error', async () => {
    const tokenPath = await makeTempTokenPath()
    const fake = createFakePortalBus()
    const failingBus: PortalBus = {
      ...fake.bus,
      async selectDevices() {
        throw new Error('D-Bus transport disconnected')
      },
    }
    const portal = new WaylandPortalInput({
      bus: failingBus,
      tokenStore: createFileRestoreTokenStore(tokenPath),
      env: WAYLAND_ENV,
      stepDelayMs: 0,
    })
    await expect(portal.ensureSession()).rejects.toThrow('D-Bus transport disconnected')
    expect(fake.closedSessions).toHaveLength(1)
  })

  it('subscribes to portal Response with match rules before call_sync in Python helper', () => {
    expect(WAYLAND_PORTAL_HELPER).not.toContain('NO_MATCH_RULE')
    expect(WAYLAND_PORTAL_HELPER).toContain('Gio.DBusSignalFlags.NONE')
    const subIdx = WAYLAND_PORTAL_HELPER.indexOf('signal_subscribe(BUS_NAME, REQ_IFACE')
    const callIdx = WAYLAND_PORTAL_HELPER.indexOf('bus.call_sync(BUS_NAME, OBJ_PATH, RD_IFACE, method')
    expect(subIdx).toBeGreaterThan(0)
    expect(callIdx).toBeGreaterThan(subIdx)
    expect(xkbKeyStrokeForChar('^', 'de')).toEqual({ keycode: 41 })
    expect(xkbKeyStrokeForChar('~', 'fr')).toEqual({ keycode: 3, altGr: true })
    expect(xkbKeyStrokeForChar('[', 'es')).toEqual({ keycode: 26, altGr: true })
    expect(WAYLAND_PORTAL_HELPER).toContain('normalize_results')
  })

  it('exercises full linuxBackend portal lifecycle across sessions, stale token recovery, and all 5 XKB layouts', async () => {
    const tokenPath = await makeTempTokenPath()
    const store = createFileRestoreTokenStore(tokenPath)
    const noop: CommandRunner = async () => ''

    // Session 1: first prompt -> saves restore token.
    const fake = createFakePortalBus({ rotatedTokens: ['tok-1', 'tok-2', 'tok-3'] })
    const b1 = linuxBackend(noop, { ...WAYLAND_ENV, XKB_DEFAULT_LAYOUT: 'de' }, {
      portalBus: fake.bus,
      tokenStore: store,
      portalKeyboardMode: 'keycode',
    })
    await b1.type('zY')
    await b1.keys(parseKeys('ctrl+z'))
    b1.close()
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(fake.getPromptsShown()).toBe(1)
    expect(await store.load()).toBe('tok-1')

    // Session 2: zero prompt + rotated token saved.
    const b2 = linuxBackend(noop, { ...WAYLAND_ENV, XKB_DEFAULT_LAYOUT: 'fr' }, {
      portalBus: fake.bus,
      tokenStore: store,
      portalKeyboardMode: 'keycode',
    })
    await b2.type('a@')
    await b2.keys(parseKeys('ctrl+a'))
    b2.close()
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(fake.getPromptsShown()).toBe(1)
    expect(await store.load()).toBe('tok-2')

    // Stale token recovery: corrupt stored token -> retries once, prompts once, saves fresh token.
    await store.save('revoked-stale-token', 'GNOME')
    const b3 = linuxBackend(noop, { ...WAYLAND_ENV, XKB_DEFAULT_LAYOUT: 'es' }, {
      portalBus: fake.bus,
      tokenStore: store,
      portalKeyboardMode: 'keycode',
    })
    await b3.type('\u00F1[')
    b3.close()
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(fake.getPromptsShown()).toBe(2)
    expect(await store.load()).toBe('tok-3')

    // Verify Dvorak and Colemak typing + chord keycodes end-to-end.
    const layouts: ReadonlyArray<{ layout: string; text: string; chord: string; expectedCodes: readonly number[] }> = [
      { layout: 'de', text: 'z', chord: 'ctrl+z', expectedCodes: [21, 21, 29, 21, 21, 29] },
      { layout: 'fr', text: 'a', chord: 'ctrl+a', expectedCodes: [16, 16, 29, 16, 16, 29] },
      { layout: 'es', text: '\u00F1', chord: 'ctrl+minus', expectedCodes: [39, 39, 29, 53, 53, 29] },
      { layout: 'dvorak', text: 'e', chord: 'ctrl+e', expectedCodes: [32, 32, 29, 32, 32, 29] },
      { layout: 'colemak', text: 'f', chord: 'ctrl+f', expectedCodes: [18, 18, 29, 18, 18, 29] },
    ]
    for (const tc of layouts) {
      const f = createFakePortalBus()
      const p = new WaylandPortalInput({
        bus: f.bus,
        tokenStore: createFileRestoreTokenStore(await makeTempTokenPath()),
        env: { ...WAYLAND_ENV, XKB_DEFAULT_LAYOUT: tc.layout },
        keyboardMode: 'keycode',
        stepDelayMs: 0,
      })
      await p.type(tc.text)
      await p.keys(parseKeys(tc.chord))
      const codes = f.events.filter(e => e.op === 'NotifyKeyboardKeycode').map(e => e.args[1])
      expect(codes).toEqual(tc.expectedCodes)
      await p.close()
    }
  })

  it('normalizes raw D-Bus tuple streams and releases pressed modifiers when mid-chord dispatch fails', async () => {
    const tokenPath = await makeTempTokenPath()
    const fake = createFakePortalBus()
    let keyCalls = 0
    const tupleAndFailBus: PortalBus = {
      ...fake.bus,
      async start(sessionHandle, parentWindow, req) {
        const res = await fake.bus.start(sessionHandle, parentWindow, req)
        return {
          ...res,
          results: {
            ...res.results,
            // Raw D-Bus a(ua{sv}) tuple shape emitted by xdg-desktop-portal.
            streams: [[99, { size: [2560, 1440] }]],
          },
        }
      },
      async notifyKeyboardKeycode(sessionHandle, keycode, state) {
        keyCalls += 1
        if (keyCalls === 2 && state === 1) throw new Error('D-Bus transient error on second key')
        await fake.bus.notifyKeyboardKeycode(sessionHandle, keycode, state)
      },
    }
    const portal = new WaylandPortalInput({
      bus: tupleAndFailBus,
      tokenStore: createFileRestoreTokenStore(tokenPath),
      env: { ...WAYLAND_ENV, XKB_DEFAULT_LAYOUT: 'de' },
      keyboardMode: 'keycode',
      stepDelayMs: 0,
    })
    const session = await portal.ensureSession()
    expect(session.streamId).toBe(99)
    await expect(portal.keys(parseKeys('ctrl+z'))).rejects.toThrow('D-Bus transient error')
    // Ctrl (29) was pressed down then released in finally so it is not stuck.
    const kcEvents = fake.events.filter(e => e.op === 'NotifyKeyboardKeycode').map(e => e.args.slice(1))
    expect(kcEvents).toEqual([[29, 1], [29, 0]])
    await portal.close()
  })
})

describe('RemoteDesktop portal helper', () => {
  it('passes the options dictionary second in every Notify call, as the portal interface declares', async () => {
    const { WAYLAND_PORTAL_HELPER } = await import('../src/wayland-portal.ts')
    const calls = WAYLAND_PORTAL_HELPER.matchAll(/'(Notify\w+)', GLib\.Variant\('(\([^']+\))'/gu)
    const signatures = [...calls].map(match => [match[1], match[2]])
    expect(Object.fromEntries(signatures)).toEqual({
      NotifyPointerMotionAbsolute: '(oa{sv}udd)',
      NotifyPointerMotion: '(oa{sv}dd)',
      NotifyPointerButton: '(oa{sv}iu)',
      NotifyPointerAxisDiscrete: '(oa{sv}ui)',
      NotifyKeyboardKeysym: '(oa{sv}iu)',
      NotifyKeyboardKeycode: '(oa{sv}iu)',
    })
  })
})
