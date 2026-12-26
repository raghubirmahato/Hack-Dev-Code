import { describe, expect, it, vi } from 'vitest'
import { blockedLaunch, blockedTarget, blockedWindow, guardedBackend } from '../src/blocked-apps.ts'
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
    expect(blockedWindow([CALCULATOR], window({ process: 'ApplicationFrameHost', title: 'Calculator' }))).toBe(CALCULATOR)
    // Linux: the whole name, one cut after 15 characters, a Wayland app id, and a program started by these tools.
    expect(blockedWindow(blocked, window({ process: 'gnome-text-editor' }))).toBe(EDITOR)
    expect(blockedWindow(blocked, window({ process: 'gnome-text-edit' }))).toBe(EDITOR)
    expect(blockedWindow(blocked, window({ process: 'org.gnome.TextEditor' }))).toBe(EDITOR)
    expect(blockedWindow(blocked, window({ process: 'x', app: 'text editor' }))).toBe(EDITOR)
    // A page about the app in another program is not the app.
    expect(blockedWindow(blocked, window({ process: 'chrome', title: 'Calculator' }))).toBeUndefined()
    expect(blockedWindow(blocked, window({ process: 'bankapphelper' }))).toBeUndefined()
  })

  it('knows starters by the programs they run, and tells apps of one host program apart by their titles', () => {
    const chrome: BlockedApp = { name: 'Google Chrome', executable: '/usr/bin/google-chrome-stable', packageId: 'google-chrome.desktop', programs: ['google-chrome', 'chrome'] }
    const writer: BlockedApp = { name: 'LibreOffice Writer', executable: '/usr/bin/libreoffice', packageId: 'libreoffice-writer.desktop', programs: ['libreoffice-writer'] }
    const prompt: BlockedApp = { name: 'Node.js command prompt', executable: 'C:\\Windows\\System32\\cmd.exe', programs: [] }
    const blocked = [chrome, writer, prompt]
    expect(blockedWindow(blocked, window({ process: 'chrome', title: 'Mail - Google Chrome' }))).toBe(chrome)
    expect(blockedWindow(blocked, window({ process: 'soffice.bin', appId: 'libreoffice-writer', title: 'Letter.odt' }))).toBe(writer)
    expect(blockedWindow(blocked, window({ process: 'soffice.bin', title: 'Letter.odt \u2014 LibreOffice Writer' }))).toBe(writer)
    expect(blockedWindow(blocked, window({ process: 'soffice.bin', title: 'Sums.ods \u2014 LibreOffice Calc' }))).toBeUndefined()
    expect(blockedWindow(blocked, window({ process: 'cmd', title: 'Node.js command prompt' }))).toBe(prompt)
    expect(blockedWindow(blocked, window({ process: 'cmd', title: 'Command Prompt' }))).toBeUndefined()
    expect(blockedLaunch(blocked, 'cmd')).toBeUndefined()
    expect(blockedLaunch(blocked, 'libreoffice --calc')).toBeUndefined()
    expect(blockedLaunch(blocked, 'google-chrome --new-window')?.app).toBe(chrome)
  })

  it('knows a launch by a part of the name, as launchers do, but not another app by its program file', () => {
    const blocked = [CALCULATOR, { name: 'Notepad++', executable: 'C:\\Notepad++\\notepad++.exe' }]
    expect(blockedLaunch(blocked, 'Calcul')?.app).toBe(CALCULATOR)
    expect(blockedLaunch(blocked, 'shell:AppsFolder\\Microsoft.WindowsCalculator_8wekyb3d8bbwe!App')?.app).toBe(CALCULATOR)
    expect(blockedLaunch(blocked, 'notepad.exe')).toBeUndefined()
    expect(blockedTarget(blocked, 'https://example.com/calculator')).toBeUndefined()
    expect(blockedTarget(blocked, 'shell:AppsFolder\\Microsoft.WindowsCalculator_8wekyb3d8bbwe!App')).toBe(CALCULATOR)
  })

  it('knows a launch by name, command or path', () => {
    const blocked = [BANK, EDITOR]
    for (const asked of ['My Bank', 'bankapp.exe', 'C:\\Program Files\\Bank\\BankApp.exe', '"C:\\Program Files\\Bank\\BankApp.exe" --new', 'my bank']) {
      expect(blockedLaunch(blocked, asked)?.app, asked).toBe(BANK)
    }
    expect(blockedLaunch(blocked, 'gnome-text-editor --new-window')?.app).toBe(EDITOR)
    expect(blockedLaunch(blocked, 'notepad')).toBeUndefined()
  })

  it('knows a terminal by its own program, and an entry saved before programs were listed by its file', () => {
    const terminal: BlockedApp = { name: 'Terminal', packageId: 'Microsoft.WindowsTerminal_8wekyb3d8bbwe!App', programs: [] }
    const shell: BlockedApp = { name: 'Windows PowerShell', executable: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', programs: ['powershell'] }
    expect(blockedWindow([terminal], window({ process: 'WindowsTerminal', title: 'PowerShell' }))).toBe(terminal)
    expect(blockedWindow([shell], window({ process: 'powershell', title: 'Administrator: Windows PowerShell' }))).toBe(shell)
    expect(blockedLaunch([shell], 'powershell.exe')?.app).toBe(shell)
    const old: BlockedApp = { name: 'Google Chrome', executable: 'C:\\Chrome\\chrome.exe' }
    expect(blockedWindow([old], window({ process: 'chrome', title: 'Mail - Google Chrome' }))).toBe(old)
  })

  it('tells a website installed as an app from the browser it runs in', () => {
    const site: BlockedApp = { name: 'YouTube', executable: 'C:\\Chrome\\chrome_proxy.exe', programs: [], webApp: true }
    expect(blockedWindow([site], window({ process: 'chrome', title: 'YouTube - Home' }))).toBe(site)
    expect(blockedWindow([site], window({ process: 'chrome', title: 'YouTube - Google Chrome' }))).toBeUndefined()
    expect(blockedWindow([site], window({ process: 'chrome', title: 'Mail - Google Chrome' }))).toBeUndefined()
    expect(blockedLaunch([site], 'chrome')).toBeUndefined()
  })

  it('opens files and folders whose way only passes a name like that of the app', () => {
    const music: BlockedApp = { name: 'Spotify', executable: 'C:\\Apps\\Spotify.exe', programs: ['spotify'] }
    for (const target of ['C:\\Users\\me\\Spotify Playlists\\list.txt', 'D:\\Music\\Spotify', '/home/me/Spotify', 'https://spotify.com']) {
      expect(blockedTarget([music], target), target).toBeUndefined()
    }
    for (const target of ['C:\\Apps\\Spotify.exe', 'C:\\Users\\me\\Desktop\\Spotify.lnk', '/usr/share/applications/spotify.desktop',
      'spotify', 'shell:AppsFolder\\Spotify']) {
      expect(blockedTarget([music], target), target).toBe(music)
    }
  })

  it('starts another app whose exact name is a part of a blocked one', async () => {
    const launch = vi.fn(async () => 'Started')
    const code: BlockedApp = { name: 'Visual Studio Code', executable: 'C:\\Code\\Code.exe', programs: ['code'] }
    const guarded = guardedBackend({ windows: async () => [], launch } as unknown as DisplayBackend, () => [code], async () => ['Visual Studio', 'Visual Studio Code', 'Visual Studio Code Insiders'])
    expect(await guarded.launch('Visual Studio')).toBe('Started')
    await expect(guarded.launch('Visual')).rejects.toThrow('give its full name')
    await expect(guarded.launch('code --new-window')).rejects.toThrow('does not let agents use Visual Studio Code')
    expect(launch).toHaveBeenCalledOnce()
  })

  const bench = (windows: WindowInfo[], windowAt?: number) => {
    const backend = {
      windows: vi.fn(async () => windows),
      capture: vi.fn(async () => ({ width: 1, height: 1, scale: 1 })),
      pointer: vi.fn(async () => {}), keys: vi.fn(async () => {}), holdKeys: vi.fn(async () => {}), type: vi.fn(async () => {}),
      window: vi.fn(async () => {}), readText: vi.fn(async () => 'text'), launch: vi.fn(async () => 'Started'),
      open: vi.fn(async () => {}), captureWindow: vi.fn(async () => undefined), ocrWindow: vi.fn(async () => []),
      hidesWindows: vi.fn(async () => false),
      ...windowAt === undefined ? {} : { windowAt: vi.fn(async () => windowAt) },
    }
    let blocked: readonly BlockedApp[] = [BANK, CALCULATOR]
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

  it('refuses a picture of the window whose title was hidden, and starting it by its file or address', async () => {
    const { backend, guarded } = bench([window({ handle: 7, process: 'ApplicationFrameHost', title: 'Calculator' }), window({ handle: 8, x: 900, foreground: true })])
    const [hidden] = await guarded.windows()
    expect(hidden!.title).toContain('does not let agents')
    await expect(guarded.captureWindow!('p', hidden!, 100)).rejects.toThrow('does not let agents use Calculator')
    await expect(guarded.ocrWindow!(hidden!)).rejects.toThrow('does not let agents use Calculator')
    await expect(guarded.open('C:\\Program Files\\Bank\\BankApp.exe')).rejects.toThrow(REFUSED)
    await guarded.open('C:\\Users\\me\\notes.txt')
    expect(backend.open).toHaveBeenCalledOnce()
    // The taskbar names every open window.
    backend.readText.mockResolvedValue('Button "Account 1234 - My Bank", Button "Notes"')
    backend.windows.mockResolvedValue([window({ handle: 7, process: 'BankApp', title: 'Account 1234 - My Bank' }), window({ handle: 9, process: 'explorer', title: 'Taskbar' })])
    expect(await guarded.readText(9)).toBe('Button "(hidden)", Button "Notes"')
  })

  it('treats a menu or an untitled window as part of the one in front, and does nothing where windows are hidden from it', async () => {
    const bank = window({ handle: 7, process: 'BankApp', foreground: true })
    await expect(bench([bank], 99).guarded.pointer(900, 5, 'left', 1)).rejects.toThrow(REFUSED)
    await bench([{ ...bank, foreground: false }, window({ handle: 8, foreground: true })], 99).guarded.pointer(900, 5, 'left', 1)
    // Something untitled has the keyboard while the blocked app is open.
    await expect(bench([{ ...bank, foreground: false }]).guarded.type('x')).rejects.toThrow(REFUSED)
    const blind = bench([window({ handle: 8, foreground: true })])
    blind.backend.hidesWindows.mockResolvedValue(true)
    await expect(blind.guarded.capture('p', undefined, 100)).rejects.toThrow('does not tell which windows')
    await expect(blind.guarded.keys([])).rejects.toThrow('does not tell which windows')
  })

  it('refuses a click where the system cannot tell which window is on top, unless the one in front is there', async () => {
    const bank = window({ handle: 7, process: 'BankApp' })
    await expect(bench([bank]).guarded.pointer(5, 5, 'left', 1)).rejects.toThrow(REFUSED)
    await bench([bank, window({ handle: 8, foreground: true })]).guarded.pointer(5, 5, 'left', 1)
  })
})
