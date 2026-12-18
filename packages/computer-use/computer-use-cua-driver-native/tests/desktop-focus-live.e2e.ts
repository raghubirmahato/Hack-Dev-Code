/**
 * Live check of Windows window activation through foreground blockers: a third-party always-on-top fixture window,
 * an already topmost target, and another shell flyout (Start). It creates only its own fixture windows, checks that
 * focus lands on the target and leaves topmost state correct, then closes the fixtures.
 * Run by hand with HACKDEV_LIVE_DESKTOP=1:
 * `npx vitest run --config vitest.e2e.config.ts packages/computer-use/computer-use-cua-driver-native/tests/desktop-focus-live.e2e.ts`.
 */
import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runCommand, windowsBackend } from '../src/displays.ts'
import type { DisplayBackend } from '../src/displays.ts'
import { parseKeys } from '../src/keys.ts'

const FIXTURE_PS = String.raw`param(
  [string]$Title,
  [string]$OutFile,
  [string]$StopFile,
  [int]$Seconds = 30,
  [switch]$TopMost,
  [switch]$Activate
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class FocusFixtureNative {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  public static void Activate(IntPtr h) {
    uint pid; uint fg = GetWindowThreadProcessId(GetForegroundWindow(), out pid);
    uint me = GetCurrentThreadId();
    bool attached = fg != 0 && fg != me && AttachThreadInput(me, fg, true);
    try { BringWindowToTop(h); SetForegroundWindow(h); }
    finally { if (attached) AttachThreadInput(me, fg, false); }
  }
}
'@
$form = New-Object System.Windows.Forms.Form
$form.Text = $Title
$form.StartPosition = 'Manual'
$form.Location = New-Object System.Drawing.Point(180, 160)
$form.Size = New-Object System.Drawing.Size(380, 220)
$form.TopMost = [bool]$TopMost
$form.Show()
[System.Windows.Forms.Application]::DoEvents()
if ($Activate) {
  [FocusFixtureNative]::Activate($form.Handle)
  [System.Windows.Forms.Application]::DoEvents()
}
Set-Content -LiteralPath $OutFile -Value (@{ handle = $form.Handle.ToInt64(); pid = $PID } | ConvertTo-Json -Compress) -Encoding ASCII
$deadline = [DateTime]::UtcNow.AddSeconds($Seconds)
while ([DateTime]::UtcNow -lt $deadline -and -not (Test-Path -LiteralPath $StopFile)) {
  [System.Windows.Forms.Application]::DoEvents()
  Start-Sleep -Milliseconds 30
}
$form.Close()
`

const INSPECT_PS = String.raw`param([Int64]$Handle)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class FocusInspectNative {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] public static extern int GetWindowLong(IntPtr h, int index);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  public static string[] Info(IntPtr h) {
    uint pid; GetWindowThreadProcessId(h, out pid);
    string name = ""; try { name = System.Diagnostics.Process.GetProcessById((int)pid).ProcessName; } catch { }
    StringBuilder title = new StringBuilder(256); GetWindowText(h, title, 256);
    return new string[] { h.ToInt64().ToString(), ((GetWindowLong(h, -20) & 0x8) != 0) ? "1" : "0", pid.ToString(), name, title.ToString() };
  }
}
'@
$fg = [FocusInspectNative]::Info([FocusInspectNative]::GetForegroundWindow())
$result = @{
  foregroundHandle = [int64]$fg[0]
  foregroundProcess = $fg[3]
  foregroundTitle = $fg[4]
  targetTopmost = $false
  targetExists = $false
}
if ($Handle -ne 0) {
  $target = [FocusInspectNative]::Info([IntPtr]$Handle)
  $result.targetExists = ([int64]$target[0] -ne 0)
  $result.targetTopmost = ($target[1] -eq '1')
  $result.targetTitle = $target[4]
}
$result | ConvertTo-Json -Compress
`

interface Inspected {
  foregroundHandle: number
  foregroundProcess: string
  foregroundTitle: string
  targetTopmost: boolean
  targetExists: boolean
  targetTitle?: string
}

interface Fixture {
  handle: number
  pid: number
  stop(): Promise<void>
}

interface LiveRun {
  backend: DisplayBackend
  inspect(handle: number): Promise<Inspected>
  fixture(name: string, options?: { topMost?: boolean; activate?: boolean }): Promise<Fixture>
  dispose(): Promise<void>
}

const SHELL_FLYOUT_PROCESSES = ['ShellHost', 'ShellExperienceHost', 'StartMenuExperienceHost', 'SearchHost', 'SearchApp', 'SearchUI']

function isShellFlyout(processName: string): boolean {
  return SHELL_FLYOUT_PROCESSES.some(name => name.toLowerCase() === processName.toLowerCase())
}

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

async function createRun(): Promise<LiveRun> {
  const dir = await mkdtemp(join(tmpdir(), 'hackdev-focus-live-'))
  const fixtureScript = join(dir, 'fixture.ps1')
  const inspectScript = join(dir, 'inspect.ps1')
  await writeFile(fixtureScript, FIXTURE_PS)
  await writeFile(inspectScript, INSPECT_PS)
  const backend: DisplayBackend = windowsBackend()
  let count = 0
  return {
    backend,
    async inspect(handle: number): Promise<Inspected> {
      const out = await runCommand('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', inspectScript, '-Handle', String(handle)], 15_000)
      return JSON.parse(out) as Inspected
    },
    async fixture(name: string, options: { topMost?: boolean; activate?: boolean } = {}): Promise<Fixture> {
      count += 1
      const outFile = join(dir, `${name}-${String(count)}.json`)
      const stopFile = join(dir, `${name}-${String(count)}.stop`)
      const args = ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', fixtureScript,
        '-Title', `HackDev Focus Fixture ${name}`, '-OutFile', outFile, '-StopFile', stopFile, '-Seconds', '45']
      if (options.topMost === true) args.push('-TopMost')
      if (options.activate === true) args.push('-Activate')
      const child: ChildProcess = spawn('powershell.exe', args, { windowsHide: true, stdio: 'ignore' })
      const deadline = Date.now() + 15_000
      let info: { handle: number; pid: number } | undefined
      while (Date.now() < deadline) {
        if (child.exitCode !== null) throw new Error(`fixture ${name} exited before it showed its window`)
        try {
          info = JSON.parse(await readFile(outFile, 'utf8')) as { handle: number; pid: number }
          break
        } catch {
          await sleep(100)
        }
      }
      if (info === undefined) throw new Error(`fixture ${name} did not show its window in time`)
      return {
        handle: info.handle,
        pid: info.pid,
        stop: async (): Promise<void> => {
          await writeFile(stopFile, 'stop')
          const exitBy = Date.now() + 3000
          while (child.exitCode === null && Date.now() < exitBy) await sleep(50)
          if (child.exitCode === null) child.kill()
        },
      }
    },
    async dispose(): Promise<void> {
      backend.close()
      await rm(dir, { recursive: true, force: true })
    },
  }
}

describe.runIf(process.platform === 'win32' && process.env['HACKDEV_LIVE_DESKTOP'] === '1')('live Windows focus blockers', () => {
  it('focuses a normal target while an always-on-top fixture holds the foreground', async () => {
    const run = await createRun()
    let top: Fixture | undefined
    let target: Fixture | undefined
    try {
      top = await run.fixture('TopMost', { topMost: true, activate: true })
      target = await run.fixture('Target')
      await run.backend.window(top.handle, 'focus')
      let state = await run.inspect(target.handle)
      expect(state.foregroundHandle).toBe(top.handle)
      expect((await run.inspect(top.handle)).targetTopmost).toBe(true)
      await run.backend.window(target.handle, 'focus')
      state = await run.inspect(target.handle)
      expect(state.foregroundHandle).toBe(target.handle)
      expect(state.targetTopmost).toBe(false)
      expect((await run.inspect(top.handle)).targetTopmost).toBe(true)
    } finally {
      await target?.stop()
      await top?.stop()
      await run.dispose()
    }
  }, 90_000)

  it('keeps an already topmost target topmost after focusing it', async () => {
    const run = await createRun()
    let target: Fixture | undefined
    let other: Fixture | undefined
    try {
      target = await run.fixture('TopMostTarget', { topMost: true, activate: true })
      other = await run.fixture('Other')
      await run.backend.window(other.handle, 'focus')
      let state = await run.inspect(target.handle)
      expect(state.foregroundHandle).toBe(other.handle)
      await run.backend.window(target.handle, 'focus')
      state = await run.inspect(target.handle)
      expect(state.foregroundHandle).toBe(target.handle)
      expect(state.targetTopmost).toBe(true)
    } finally {
      await other?.stop()
      await target?.stop()
      await run.dispose()
    }
  }, 90_000)

  it('dismisses another shell flyout (Start) and focuses the target', async () => {
    const run = await createRun()
    let target: Fixture | undefined
    let flyoutOpen = false
    try {
      target = await run.fixture('FlyoutTarget')
      await run.backend.window(target.handle, 'focus')
      await run.backend.keys(parseKeys('win'))
      let state = await run.inspect(target.handle)
      for (let i = 0; i < 20 && (state.foregroundHandle === target.handle || !isShellFlyout(state.foregroundProcess)); i++) {
        await sleep(100)
        state = await run.inspect(target.handle)
      }
      flyoutOpen = state.foregroundHandle !== target.handle && isShellFlyout(state.foregroundProcess)
      expect(flyoutOpen).toBe(true)
      expect(state.foregroundProcess).toMatch(/^(ShellHost|ShellExperienceHost|StartMenuExperienceHost|SearchHost|SearchApp|SearchUI)$/iu)
      await run.backend.window(target.handle, 'focus')
      state = await run.inspect(target.handle)
      expect(state.foregroundHandle).toBe(target.handle)
      flyoutOpen = false
    } finally {
      if (flyoutOpen) {
        const state = await run.inspect(target?.handle ?? 0).catch(() => undefined)
        if (state !== undefined && isShellFlyout(state.foregroundProcess)) await run.backend.keys(parseKeys('esc')).catch(() => {})
      }
      await target?.stop()
      await run.dispose()
    }
  }, 90_000)
})
