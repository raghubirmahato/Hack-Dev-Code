import { describe, expect, it } from 'vitest'
import { DESK_CSHARP, WINDOWS_PRELUDE, WINDOWS_SHELL_FLYOUT_PROCESSES } from '../src/displays.ts'
import { PowerShellHost } from '../src/powershell.ts'

const shellFlyoutList = WINDOWS_SHELL_FLYOUT_PROCESSES.map(name => `"${name}"`).join(', ')
const focusSource = DESK_CSHARP.slice(DESK_CSHARP.indexOf('public static void Focus'), DESK_CSHARP.indexOf('public static void Act'))

describe('Windows focus fallback source', () => {
  it('allows Escape only for known Windows shell flyout hosts', () => {
    expect([...WINDOWS_SHELL_FLYOUT_PROCESSES]).toEqual([
      'ShellHost', 'ShellExperienceHost', 'StartMenuExperienceHost', 'SearchHost', 'SearchApp', 'SearchUI',
    ])
    for (const ordinary of ['explorer', 'LockApp', 'LogonUI', 'chrome', 'notepad', 'Code']) {
      expect(WINDOWS_SHELL_FLYOUT_PROCESSES).not.toContain(ordinary)
    }
    expect(DESK_CSHARP).toContain(`new HashSet<string>(StringComparer.OrdinalIgnoreCase) { ${shellFlyoutList} }`)
    expect(focusSource).toContain('if (ShellFlyout(ForegroundProcessName()))')
    expect(focusSource).toContain('EscapeTap();')
  })

  it('runs the activation attempts in bounded order with a safe topmost restore', () => {
    const stages = [
      'TryActivate(h);',
      'AltTap();',
      'if (ShellFlyout(ForegroundProcessName()))',
      'SwitchToThisWindow(h, true);',
      'SetWindowPos(h, HWND_TOPMOST',
      'if (raised && !wasTopmost && IsWindow(h))',
      'SetWindowPos(h, HWND_NOTOPMOST',
    ]
    let previous = -1
    for (const stage of stages) {
      const at = focusSource.indexOf(stage)
      expect(at, stage).toBeGreaterThan(previous)
      previous = at
    }
    expect(focusSource).toContain('if (SecureDesktop()) throw new Exception(Blocked());')
    expect(focusSource).toContain('bool wasTopmost = IsTopMost(h);')
    expect(focusSource).toContain('Windows kept another window in front of handle ')
    expect(focusSource).toContain('ForegroundLabel()')
    expect(focusSource).not.toMatch(/ShowWindow\(h,\s*6\)/u)
    expect(focusSource).not.toMatch(/PostMessage|DestroyWindow|TerminateProcess|\.Kill\(/u)
  })

  it.runIf(process.platform === 'win32')('compiles the Windows helper and reports a missing window clearly', async () => {
    const host = new PowerShellHost(WINDOWS_PRELUDE)
    try {
      await expect(host.run("[HackDev.Desk]::Act([IntPtr]2147483647, 'focus')", 30_000)).rejects.toThrow('no window with handle 2147483647')
    } finally {
      host.close()
    }
  }, 60_000)
})
