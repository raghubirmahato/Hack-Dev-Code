import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { linuxBackend, type CommandRunner } from '../src/displays.ts'
import {
  GNOME_EXTENSION_METADATA, GNOME_EXTENSION_SOURCE, GNOME_EXTENSION_UUID, installGnomeExtension, withExtensionEnabled,
} from '../src/gnome-extension.ts'
import { GnomeShellDesktop } from '../src/gnome-shell.ts'
import { parseKeys } from '../src/keys.ts'
import { gvariantString } from '../src/wayland.ts'

const GNOME = { XDG_SESSION_TYPE: 'wayland', XDG_CURRENT_DESKTOP: 'GNOME', DISPLAY: ':0', WAYLAND_DISPLAY: 'wayland-0' }

/** What gdbus prints for a string reply. */
function printed(value: object): string {
  const text = JSON.stringify(value).replaceAll('\\', '\\\\')
  return text.includes('\'') ? `("${text.replaceAll('"', '\\"')}",)\n` : `('${text}',)\n`
}

const EDITOR = {
  id: 7, pid: 42, wm_class: 'org.gnome.TextEditor', title: 'Bob\'s notes', x: 100, y: 80, width: 600, height: 400, bufferX: 75, bufferY: 55,
  focus: true, minimized: false, wayland: true,
}

/** A shell whose extension answers with fixed windows, and the calls it got. */
function fakeShell(state: { token: string; off?: boolean } = { token: 'one' }) {
  const calls: Array<{ method: string; args: unknown }> = []
  const others: string[][] = []
  const run: CommandRunner = async (file, args) => {
    if (file !== 'gdbus') {
      others.push([file, ...args])
      return ''
    }
    if (state.off === true) throw new Error('GDBus.Error:org.freedesktop.DBus.Error.UnknownMethod: Object does not exist at path')
    const [token, method, json] = args.slice(-3).map(arg => arg.slice(1, -1).replace(/\\(.)/gsu, '$1'))
    if (token !== state.token) return printed({ error: 'wrong token' })
    if (method === 'ping') return printed({ ok: { version: 1 } })
    calls.push({ method: method ?? '', args: JSON.parse(json ?? '{}') })
    if (method === 'list') return printed({ ok: [EDITOR] })
    if (method === 'monitors') return printed({ ok: [{ name: 'monitor 1', primary: true, x: 0, y: 0, width: 1280, height: 800 }] })
    if (method === 'windowAt') return printed({ ok: 7 })
    return printed({ ok: null })
  }
  const shell = new GnomeShellDesktop(run, {}, async () => {
    if (state.off === true) throw new Error('ENOENT')
    return state.token
  })
  return { state, calls, others, shell, backend: linuxBackend(run, GNOME, { shell }) }
}

describe('gvariantString', () => {
  it('reads strings printed between either kind of quotes, with their escapes', () => {
    expect(JSON.parse(gvariantString(printed({ ok: 'it\'s "here"\n\\' })))).toEqual({ ok: 'it\'s "here"\n\\' })
    expect(gvariantString('(\'a\\u200bb\\tc\',)')).toBe('a\u200bb\tc')
  })
})

describe('the desktop through the GNOME Shell extension', () => {
  it('sends pointer, keys, text, drags and wheel turns through the shell and nothing else', async () => {
    const { backend, calls, others } = fakeShell()
    await backend.pointer(10.4, 20.6, 'left', 2, parseKeys('ctrl')[0])
    await backend.keys(parseKeys('ctrl+shift+t'))
    await backend.type('say "hi" C:\\x\n#$%', false)
    await backend.drag(1, 2, 3, 4, 'left')
    await backend.scroll(5, 6, -3, false)
    expect(calls).toEqual([
      { method: 'pointer', args: { x: 10, y: 21, button: 'left', count: 2, hold: ['ctrl'] } },
      { method: 'keys', args: { chords: [['ctrl', 'shift', 't']] } },
      { method: 'type', args: { text: 'say "hi" C:\\x\n#$%', paste: false } },
      { method: 'drag', args: { fromX: 1, fromY: 2, toX: 3, toY: 4, button: 'left' } },
      { method: 'scroll', args: { x: 5, y: 6, clicks: -3, horizontal: false } },
    ])
    expect(others).toEqual([])
  })

  it('names a window by the program it runs, also when its path has spaces', async () => {
    const files: Record<string, string | undefined> = { spaced: '/opt/Hack Dev Code/hack-dev-code', updated: '/usr/bin/mousepad (deleted)', script: '/usr/bin/python3.13', hidden: undefined }
    const seen: string[] = []
    for (const file of Object.values(files)) {
      const { shell } = fakeShell()
      seen.push((await linuxBackend(async () => '', GNOME, { shell, programFile: async () => file }).windows())[0]?.process ?? '')
    }
    // An interpreter says nothing about the app, and neither does a process that cannot be seen: its app id stays.
    expect(seen).toEqual(['hack-dev-code', 'mousepad', 'org.gnome.TextEditor', 'org.gnome.TextEditor'])
  })

  it('lists native windows and displays, tells the window under a point and manages windows', async () => {
    const { backend, calls } = fakeShell()
    expect(await backend.windows()).toEqual([expect.objectContaining({ handle: 7, pid: 42, title: 'Bob\'s notes', foreground: true, x: 100 })])
    expect(await backend.list()).toEqual([{ index: 0, name: 'monitor 1', primary: true, x: 0, y: 0, width: 1280, height: 800 }])
    expect(await backend.windowAt?.(300, 200)).toBe(7)
    await backend.window(7, 'maximize')
    await backend.place(7, 0, 0, 640, 480)
    expect(calls.slice(-2)).toEqual([
      { method: 'act', args: { id: 7, action: 'maximize' } },
      { method: 'place', args: { id: 7, x: 0, y: 0, width: 640, height: 480 } },
    ])
  })

  it('gives the accessibility helper the rectangles of a native window, which cannot know its own position', async () => {
    const { backend, others } = fakeShell()
    await backend.readText(7)
    expect(others.at(-1)?.at(-1)).toBe('\u0001100,80,600,75,55')
  })

  it('reads the new token after the extension restarted', async () => {
    const { state, backend, calls } = fakeShell()
    await backend.keys(parseKeys('a'))
    state.token = 'two'
    await backend.keys(parseKeys('b'))
    expect(calls).toHaveLength(2)
  })

  it('refuses input while the screen is locked instead of typing into the lock screen another way', async () => {
    const { state, backend, others } = fakeShell()
    await backend.keys(parseKeys('a'))
    state.off = true
    await expect(backend.type('secret', false)).rejects.toThrow('screen is locked')
    await expect(backend.pointer(1, 1, 'left', 1)).rejects.toThrow('screen is locked')
    expect(others).toEqual([])
  })

  it('uses the earlier routes while the extension was never loaded', async () => {
    const { state, backend, others } = fakeShell()
    state.off = true
    await backend.pointer(1, 1, 'none', 0).catch(() => {})
    expect(others.length).toBeGreaterThan(0)
  })
})

describe('installGnomeExtension', () => {
  const folders: string[] = []
  afterEach(async () => { await Promise.all(folders.splice(0).map(folder => rm(folder, { recursive: true, force: true }))) })

  it('adds the extension to the enabled list once', () => {
    expect(withExtensionEnabled('@as []', 'x@y')).toBe('[\'x@y\']')
    expect(withExtensionEnabled('[\'a@b\']', 'x@y')).toBe('[\'a@b\', \'x@y\']')
    expect(withExtensionEnabled('[\'x@y\']', 'x@y')).toBeUndefined()
  })

  it('installs once, updates an older copy, and leaves one the person switched off alone', async () => {
    const dataHome = await mkdtemp(join(tmpdir(), 'hackdev-ext-'))
    folders.push(dataHome)
    let enabled = '[\'a@b\']'
    const run = async (_file: string, args: readonly string[]): Promise<string> => {
      if (args[0] === 'set') enabled = String(args[3])
      return enabled
    }
    const options = { env: { XDG_CURRENT_DESKTOP: 'kali:GNOME' }, run, dataHome }
    expect(await installGnomeExtension(options)).toBe('installed')
    expect(enabled).toBe(`['a@b', '${GNOME_EXTENSION_UUID}']`)
    const script = join(dataHome, 'gnome-shell', 'extensions', GNOME_EXTENSION_UUID, 'extension.js')
    expect(await readFile(script, 'utf8')).toBe(GNOME_EXTENSION_SOURCE)
    enabled = '[\'a@b\']'
    expect(await installGnomeExtension(options)).toBe('current')
    expect(enabled).toBe('[\'a@b\']')
    await writeFile(script, 'old')
    expect(await installGnomeExtension(options)).toBe('installed')
    expect(await installGnomeExtension({ ...options, env: { XDG_CURRENT_DESKTOP: 'KDE' } })).toBe('not-gnome')
  })

  it('stays off on the lock screen', () => {
    // Session modes default to the person's own session; naming unlock-dialog would keep it running while locked.
    expect(GNOME_EXTENSION_METADATA).not.toContain('session-modes')
  })
})
