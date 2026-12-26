import { describe, expect, it, vi } from 'vitest'
import { blockedLaunch, blockedWindow, guardedBackend } from '../src/blocked-apps.ts'
import type { BlockedApp } from '../src/blocked-apps.ts'
import type { DisplayBackend, WindowInfo } from '../src/displays.ts'

const BANK: BlockedApp = { name: 'My Bank', executable: 'C:\\Program Files\\Bank\\BankApp.exe' }
const CALCULATOR: BlockedApp = { name: 'Calculator', packageId: 'Microsoft.WindowsCalculator_8wekyb3d8bbwe!App' }
const EDITOR: BlockedApp = { name: 'Text Editor', executable: '/usr/bin/gnome-text-editor', packageId: 'org.gnome.TextEditor.desktop' }

const window = (over: Partial<WindowInfo>): WindowInfo => ({
  handle: 1, pid: 1, process: 'notepad', title: 'Notes', x: 0, y: 0, width: 400, height: 300, minimized: false, foreground: false, ...over,
})

describe('apps agents must not use', () => {
  it('knows an app\'s windows by its program, its package or, where the system hides the program, its title', () => {
    const blocked = [BANK, CALCULATOR, EDITOR]
    expect(blockedWindow(blocked, window({ process: 'BankApp' }))).toBe(BANK)
    expect(blockedWindow(blocked, window({ process: 'ApplicationFrameHost', title: 'Calculator' }))).toBe(CALCULATOR)
    expect(blockedWindow(blocked, window({ process: 'ApplicationFrameHost', title: 'Settings' }))).toBeUndefined()
    // Linux: the whole name, one cut after 15 characters, a Wayland app id, and a program started by these tools.
    expect(blockedWindow(blocked, window({ process: 'gnome-text-editor' }))).toBe(EDITOR)
    expect(blockedWindow(blocked, window({ process: 'gnome-text-edit' }))).toBe(EDITOR)
    expect(blockedWindow(blocked, window({ process: 'org.gnome.TextEditor' }))).toBe(EDITOR)
    expect(blockedWindow(blocked, window({ process: 'x', app: 'text editor' }))).toBe(EDITOR)
    // A page about the app in another program is not the app.
    expect(blockedWindow(blocked, window({ process: 'chrome', title: 'Calculator' }))).toBeUndefined()
    expect(blockedWindow(blocked, window({ process: 'bankapphelper' }))).toBeUndefined()
  })

  it('knows a launch by name, command or path', () => {
    const blocked = [BANK, EDITOR]
    for (const asked of ['My Bank', 'bankapp.exe', 'C:\\Program Files\\Bank\\BankApp.exe', '"C:\\Program Files\\Bank\\BankApp.exe" --new', 'my bank']) {
      expect(blockedLaunch(blocked, asked), asked).toBe(BANK)
    }
    expect(blockedLaunch(blocked, 'gnome-text-editor --new-window')).toBe(EDITOR)
    expect(blockedLaunch(blocked, 'notepad')).toBeUndefined()
  })

  const bench = (windows: WindowInfo[], windowAt?: number) => {
    const backend = {
      windows: vi.fn(async () => windows),
      capture: vi.fn(async () => ({ width: 1, height: 1, scale: 1 })),
      pointer: vi.fn(async () => {}), keys: vi.fn(async () => {}), holdKeys: vi.fn(async () => {}), type: vi.fn(async () => {}),
      window: vi.fn(async () => {}), readText: vi.fn(async () => 'text'), launch: vi.fn(async () => 'Started'),
      ...windowAt === undefined ? {} : { windowAt: vi.fn(async () => windowAt) },
    }
    let blocked: readonly BlockedApp[] = [BANK]
    const guarded = guardedBackend(backend as unknown as DisplayBackend, () => blocked)
    return { backend, guarded, allow: () => { blocked = [] } }
  }
  const REFUSED = /does not let agents use My Bank/u

  it('neither reads, operates, starts nor types into it, and hides what its title tells', async () => {
    const { backend, guarded, allow } = bench([
      window({ handle: 7, process: 'BankApp', title: 'Account 1234 - My Bank', foreground: true }), window({ handle: 8, x: 500 }),
    ], 7)
    await expect(guarded.readText(7)).rejects.toThrow(REFUSED)
    await expect(guarded.window(7, 'focus')).rejects.toThrow(REFUSED)
    await expect(guarded.keys([])).rejects.toThrow(REFUSED)
    await expect(guarded.type('x')).rejects.toThrow(REFUSED)
    await expect(guarded.pointer(5, 5, 'left', 1)).rejects.toThrow(REFUSED)
    await expect(guarded.launch('My Bank')).rejects.toThrow(REFUSED)
    expect(backend.type).not.toHaveBeenCalled()
    expect(backend.launch).not.toHaveBeenCalled()
    expect((await guarded.windows())[0]!.title).not.toContain('1234')
    // Other windows work as before, and a key held down can always be let go.
    expect(await guarded.readText(8)).toBe('text')
    await guarded.holdKeys([] as never, false)
    expect(backend.holdKeys).toHaveBeenCalledOnce()
    // A changed rule counts at once.
    allow()
    expect(await guarded.readText(7)).toBe('text')
  })

  it('takes no picture that shows it, but any other', async () => {
    const bank = window({ handle: 7, process: 'BankApp', x: 100, y: 100, width: 200, height: 100 })
    const beside = bench([window({ handle: 8, foreground: true, x: 600 }), bank])
    await expect(beside.guarded.capture('p', undefined, 100)).rejects.toThrow(REFUSED)
    await expect(beside.guarded.capture('p', { x: 0, y: 0, width: 150, height: 150 }, 100)).rejects.toThrow(REFUSED)
    await beside.guarded.capture('p', { x: 600, y: 0, width: 400, height: 300 }, 100)
    // Behind the window in front, or minimized, it is not in the picture.
    await bench([window({ handle: 8, foreground: true }), bank]).guarded.capture('p', undefined, 100)
    await bench([window({ handle: 8, foreground: true, x: 600 }), { ...bank, minimized: true }]).guarded.capture('p', undefined, 100)
  })

  it('refuses a click where the system cannot tell which window is on top, unless the one in front is there', async () => {
    const bank = window({ handle: 7, process: 'BankApp' })
    await expect(bench([bank]).guarded.pointer(5, 5, 'left', 1)).rejects.toThrow(REFUSED)
    await bench([bank, window({ handle: 8, foreground: true })]).guarded.pointer(5, 5, 'left', 1)
  })
})
