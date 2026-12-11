/**
 * The MCP server every connected app runs. It is plain JavaScript on Node's built-in modules, written into the app's
 * folder beside its `profile.json`, so it starts with any Node and also works from other MCP clients. It reads the
 * profile when it starts and offers the app's command line first, its automation interfaces (COM on Windows, D-Bus
 * on Linux) next, and its windows last: UI Automation on Windows and AT-SPI on Linux read and operate them.
 *
 * The source is one string on purpose: it is copied, not imported, so it must not use backticks or `${`.
 * @module @hackdevcode/dsh-mcp-directory/app-server
 */

import { randomBytes } from 'node:crypto'
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AppProfile } from './app-probe.ts'

/** Version of the generated server; a newer one is written over an older one when the directory starts. */
export const APP_SERVER_VERSION = 7

/** File names inside an app's folder. */
export const APP_FILES = {
  server: 'server.mjs', ui: 'ui.json', winUi: 'ui.ps1', profile: 'profile.json', playbook: 'PLAYBOOK.md',
  recipes: 'recipes.json', guide: 'GUIDE.md', issues: 'issues.jsonl',
} as const

/**
 * The Windows window backend: UI Automation in one persistent PowerShell process speaking JSON lines on stdin/stdout
 * (or a single request from `HDC_REQ` when invoked one-shot).
 */
export const WINDOWS_UI = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$null = Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms, System.Drawing
if (-not ('HdcInput' -as [type])) {
$null = Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class HdcInput {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, UIntPtr e);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint f);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] private static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] private static extern bool SetProcessDPIAware();
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  public static void EnableDpi() {
    try { if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) SetProcessDPIAware(); }
    catch (Exception) { try { SetProcessDPIAware(); } catch (Exception) { } }
  }
  public static bool FocusWindow(IntPtr h) {
    if (IsIconic(h)) ShowWindow(h, 9);
    if (SetForegroundWindow(h) && GetForegroundWindow() == h) return true;
    uint cur = GetCurrentThreadId();
    IntPtr fg = GetForegroundWindow();
    uint dummy;
    uint fgThread = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out dummy) : 0;
    uint targetThread = GetWindowThreadProcessId(h, out dummy);
    bool attachedFg = fgThread != 0 && fgThread != cur && AttachThreadInput(cur, fgThread, true);
    bool attachedTarget = targetThread != 0 && targetThread != cur && targetThread != fgThread && AttachThreadInput(cur, targetThread, true);
    try {
      BringWindowToTop(h);
      ShowWindow(h, 5);
      SetForegroundWindow(h);
    } finally {
      if (attachedTarget) AttachThreadInput(cur, targetThread, false);
      if (attachedFg) AttachThreadInput(cur, fgThread, false);
    }
    return GetForegroundWindow() == h;
  }
  public static void Click(int x, int y, int button, int count) {
    SetCursorPos(x, y);
    uint down = button == 2 ? 0x0008u : 0x0002u, up = button == 2 ? 0x0010u : 0x0004u;
    for (int i = 0; i < count; i++) { mouse_event(down, 0, 0, 0, UIntPtr.Zero); mouse_event(up, 0, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(60); }
  }
}
'@
}
[HdcInput]::EnableDpi()
$script:req = $null
$script:hdcResult = $null
$A = [Windows.Automation.AutomationElement]
function Out-Json($value) { $script:hdcResult = $value }
function Fail($message) { throw [System.InvalidOperationException]::new('HDC_FAIL:' + $message) }
function Get-AppPids {
  $ids = New-Object System.Collections.ArrayList
  foreach ($p in Get-Process) {
    $path = $null; try { $path = $p.Path } catch {}
    if (($path -and $req.exe -and $path -ieq $req.exe) -or ($req.names -contains $p.ProcessName.ToLower())) { [void]$ids.Add($p.Id) }
  }
  @($ids)
}
function Get-AppWindows {
  $pids = @(Get-AppPids)
  $root = $A::RootElement
  $found = New-Object System.Collections.ArrayList
  $children = $null
  try { $children = $root.FindAll([Windows.Automation.TreeScope]::Children, [Windows.Automation.Condition]::TrueCondition) } catch { return @() }
  foreach ($w in $children) {
    try {
      $owner = $w.Current.ProcessId
      $mine = $pids -contains $owner
      if (-not $mine -and $w.Current.ClassName -eq 'ApplicationFrameWindow') {
        try {
          foreach ($c in $w.FindAll([Windows.Automation.TreeScope]::Children, [Windows.Automation.Condition]::TrueCondition)) {
            try {
              if ($pids -contains $c.Current.ProcessId) { $mine = $true; $owner = $c.Current.ProcessId; break }
            } catch {}
          }
        } catch {}
      }
      if ($mine) { [void]$found.Add([pscustomobject]@{ element = $w; pid = $owner }) }
    } catch {}
  }
  @($found)
}
function Describe-Window($entry) {
  $w = $entry.element; $r = $w.Current.BoundingRectangle; $h = [IntPtr]$w.Current.NativeWindowHandle
  $empty = $r.IsEmpty -or [Double]::IsInfinity($r.X) -or [Double]::IsInfinity($r.Y) -or [Double]::IsInfinity($r.Width) -or [Double]::IsInfinity($r.Height)
  $x = if ($empty) { 0 } else { [int]$r.X }
  $y = if ($empty) { 0 } else { [int]$r.Y }
  $wd = if ($empty) { 0 } else { [int]$r.Width }
  $ht = if ($empty) { 0 } else { [int]$r.Height }
  [ordered]@{ handle = $w.Current.NativeWindowHandle; title = $w.Current.Name; pid = $entry.pid; x = $x; y = $y; width = $wd; height = $ht; focused = ($h -eq [HdcInput]::GetForegroundWindow()); minimized = [HdcInput]::IsIconic($h) }
}
function Pick-Window {
  $all = @(Get-AppWindows)
  if ($all.Count -eq 0) { Fail 'The app has no open window. Start it with the launch tool first.' }
  if ($req.window) {
    $want = [string]$req.window
    foreach ($e in $all) { try { if ([string]$e.element.Current.NativeWindowHandle -eq $want) { return $e } } catch {} }
    foreach ($e in $all) { try { if ($e.element.Current.Name -and $e.element.Current.Name.IndexOf($want, [StringComparison]::OrdinalIgnoreCase) -ge 0) { return $e } } catch {} }
    $titles = @($all | ForEach-Object { try { $_.element.Current.Name } catch { '' } })
    Fail ("No window of the app matches '" + $want + "'. Its windows: " + ($titles -join ' | '))
  }
  $fg = [HdcInput]::GetForegroundWindow()
  foreach ($e in $all) { try { if ([IntPtr]$e.element.Current.NativeWindowHandle -eq $fg) { return $e } } catch {} }
  foreach ($e in $all) {
    try {
      $h = [IntPtr]$e.element.Current.NativeWindowHandle
      $r = $e.element.Current.BoundingRectangle
      if ($h -ne [IntPtr]::Zero -and [HdcInput]::IsWindowVisible($h) -and -not $r.IsEmpty -and $r.Width -gt 0 -and $r.Height -gt 0) { return $e }
    } catch {}
  }
  $all[0]
}
function Front($e) {
  $h = [IntPtr]$e.element.Current.NativeWindowHandle
  [void][HdcInput]::FocusWindow($h); Start-Sleep -Milliseconds 150
  $fg = [HdcInput]::GetForegroundWindow()
  if ($fg -ne $h) {
    $fgPid = [uint32]0; [void][HdcInput]::GetWindowThreadProcessId($fg, [ref]$fgPid)
    $wPid = [uint32]0; [void][HdcInput]::GetWindowThreadProcessId($h, [ref]$wPid)
    if ($fgPid -ne [uint32]$e.pid -and $fgPid -ne $wPid) {
      Fail 'Could not bring the app window to the foreground, so input was not sent to avoid typing into another window.'
    }
  }
}
function Paste-Text($text) {
  if ($text -eq '') { return }
  $hadText = $false; $prev = $null
  try { if ([Windows.Forms.Clipboard]::ContainsText()) { $hadText = $true; $prev = [Windows.Forms.Clipboard]::GetText() } } catch {}
  [Windows.Forms.Clipboard]::SetText($text)
  [Windows.Forms.SendKeys]::SendWait('^v')
  Start-Sleep -Milliseconds 120
  if ($hadText) { try { [Windows.Forms.Clipboard]::SetText($prev) } catch {} }
}
function Node-Line($el, $index, $depth) {
  $c = $el.Current
  $role = $c.ControlType.ProgrammaticName -replace '^ControlType\.', ''
  $parts = New-Object System.Collections.ArrayList
  [void]$parts.Add('[' + $index + ']')
  [void]$parts.Add(('  ' * $depth) + $role)
  if ($c.Name) {
    $n = ($c.Name -replace '\s+', ' ').Trim()
    if ($n) { [void]$parts.Add('"' + $n.Substring(0, [Math]::Min(80, $n.Length)) + '"') }
  }
  if ($c.AutomationId) { [void]$parts.Add('id=' + $c.AutomationId) }
  $p = $null
  if ($el.TryGetCurrentPattern([Windows.Automation.ValuePattern]::Pattern, [ref]$p)) {
    $v = (([string]$p.Current.Value) -replace '\s+', ' ').Trim()
    if ($v) { [void]$parts.Add('value="' + $v.Substring(0, [Math]::Min(60, $v.Length)) + '"') }
  }
  if ($el.TryGetCurrentPattern([Windows.Automation.TogglePattern]::Pattern, [ref]$p)) { [void]$parts.Add('toggle=' + $p.Current.ToggleState) }
  if ($el.TryGetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$p)) { [void]$parts.Add('expand=' + $p.Current.ExpandCollapseState) }
  if ($el.TryGetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern, [ref]$p)) { if ($p.Current.IsSelected) { [void]$parts.Add('selected') } }
  if (-not $c.IsEnabled) { [void]$parts.Add('disabled') }
  if ($c.HasKeyboardFocus) { [void]$parts.Add('focused') }
  $r = $c.BoundingRectangle
  if (-not $r.IsEmpty -and -not $c.IsOffscreen) { [void]$parts.Add('at ' + [int]($r.X + $r.Width / 2) + ',' + [int]($r.Y + $r.Height / 2)) } elseif ($c.IsOffscreen) { [void]$parts.Add('offscreen') }
  ($parts.ToArray()) -join ' '
}
function Walk($root, $maxDepth, $max) {
  $walker = [Windows.Automation.TreeWalker]::ControlViewWalker
  $nodes = New-Object System.Collections.ArrayList
  $stack = New-Object System.Collections.Stack
  $stack.Push(@($root, 0))
  while ($stack.Count -gt 0 -and $nodes.Count -lt $max) {
    $item = $stack.Pop(); $el = $item[0]; $d = $item[1]
    [void]$nodes.Add(@($el, $d))
    if ($d -ge $maxDepth) { continue }
    $kids = New-Object System.Collections.ArrayList
    $k = $null; try { $k = $walker.GetFirstChild($el) } catch {}
    while ($k -ne $null -and $kids.Count -lt 400) {
      [void]$kids.Add($k)
      $next = $null; try { $next = $walker.GetNextSibling($k) } catch {}
      $k = $next
    }
    for ($i = $kids.Count - 1; $i -ge 0; $i--) { $stack.Push(@($kids[$i], ($d + 1))) }
  }
  $nodes
}
function Find-Target($e) {
  $nodes = Walk $e.element ([int]$req.depth) ([int]$req.max)
  if ($req.index -ne $null) {
    $i = [int]$req.index
    if ($i -lt 0 -or $i -ge $nodes.Count) { Fail ('No control [' + $i + ']; read the window again with ui_tree.') }
    return @($nodes[$i][0], $i)
  }
  $name = [string]$req.name; $role = [string]$req.role
  $best = $null; $bestIdx = 0; $score = 0
  for ($idx = 0; $idx -lt $nodes.Count; $idx++) {
    try {
      $c = $nodes[$idx][0].Current; $r = $c.ControlType.ProgrammaticName -replace '^ControlType\.', ''
      if ($role -and $r.IndexOf($role, [StringComparison]::OrdinalIgnoreCase) -lt 0) { continue }
      $s = 0; $cn = [string]$c.Name; $aid = [string]$c.AutomationId
      if ($cn -ieq $name) { $s = 3 } elseif (($cn -replace '&', '') -ieq $name) { $s = 2 } elseif ($aid -ieq $name) { $s = 2 } elseif ($name -and $cn.IndexOf($name, [StringComparison]::OrdinalIgnoreCase) -ge 0) { $s = 1 }
      if ($s -gt $score) { $best = $nodes[$idx][0]; $bestIdx = $idx; $score = $s }
    } catch {}
  }
  if (-not $best) { Fail ("No control named '" + $name + "'" + $(if ($role) { " with role " + $role } else { '' }) + ' in the window. Read it with ui_tree and pass index.') }
  @($best, $bestIdx)
}
function Center($el) { $r = $el.Current.BoundingRectangle; if ($r.IsEmpty) { Fail 'The control has no position on screen; use an accessible action such as invoke instead.' }; @([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2)) }
function Invoke-UiRequest($request) {
$script:req = $request
$script:hdcResult = $null
switch ($req.op) {
  'ping' { Out-Json @{ pong = $true; pid = $PID } }
  'pids' { Out-Json @{ pids = @(Get-AppPids) } }
  'windows' {
    $described = New-Object System.Collections.ArrayList
    foreach ($e in @(Get-AppWindows)) { try { [void]$described.Add((Describe-Window $e)) } catch {} }
    Out-Json @{ windows = @($described) }
  }
  'tree' {
    $e = Pick-Window
    $nodes = Walk $e.element ([int]$req.depth) ([int]$req.max)
    $lines = New-Object System.Collections.ArrayList
    for ($i = 0; $i -lt $nodes.Count; $i++) {
      try { [void]$lines.Add((Node-Line $nodes[$i][0] $i $nodes[$i][1])) } catch { [void]$lines.Add('[' + $i + '] (control gone)') }
    }
    Out-Json @{ window = (Describe-Window $e); lines = @($lines); truncated = ($nodes.Count -ge [int]$req.max) }
  }
  'act' {
    $e = Pick-Window
    $found = Find-Target $e
    $el = $found[0]; $targetIndex = $found[1]
    $action = [string]$req.action; $p = $null; $done = $action
    switch ($action) {
      'invoke' {
        if ($el.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$p)) { $p.Invoke() }
        elseif ($el.TryGetCurrentPattern([Windows.Automation.TogglePattern]::Pattern, [ref]$p)) { $p.Toggle(); $done = 'toggle' }
        elseif ($el.TryGetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern, [ref]$p)) { $p.Select(); $done = 'select' }
        elseif ($el.TryGetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$p)) { $p.Expand(); $done = 'expand' }
        else { Front $e; $xy = Center $el; [HdcInput]::Click($xy[0], $xy[1], 1, 1); $done = 'click (no invoke pattern)' }
      }
      'toggle' { if (-not $el.TryGetCurrentPattern([Windows.Automation.TogglePattern]::Pattern, [ref]$p)) { Fail 'The control cannot be toggled.' }; $p.Toggle() }
      'expand' { if (-not $el.TryGetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$p)) { Fail 'The control cannot be expanded.' }; $p.Expand() }
      'collapse' { if (-not $el.TryGetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$p)) { Fail 'The control cannot be collapsed.' }; $p.Collapse() }
      'select' { if (-not $el.TryGetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern, [ref]$p)) { Fail 'The control cannot be selected.' }; $p.Select() }
      'set_value' {
        $val = if ($req.value -eq $null) { '' } else { [string]$req.value }
        if ($el.TryGetCurrentPattern([Windows.Automation.ValuePattern]::Pattern, [ref]$p) -and -not $p.Current.IsReadOnly) { $p.SetValue($val) }
        else {
          Front $e; $el.SetFocus(); [Windows.Forms.SendKeys]::SendWait('^a')
          if ($val -eq '') { [Windows.Forms.SendKeys]::SendWait('{BACKSPACE}') } else { Paste-Text $val }
          $done = 'set_value (typed)'
        }
      }
      'focus' { Front $e; $el.SetFocus() }
      'click' { Front $e; $xy = Center $el; [HdcInput]::Click($xy[0], $xy[1], 1, 1) }
      'double_click' { Front $e; $xy = Center $el; [HdcInput]::Click($xy[0], $xy[1], 1, 2) }
      'right_click' { Front $e; $xy = Center $el; [HdcInput]::Click($xy[0], $xy[1], 2, 1) }
      default { Fail ('Unknown action ' + $action) }
    }
    Start-Sleep -Milliseconds 250
    $line = ''; try { $line = Node-Line $el $targetIndex 0 } catch { $line = '(the control is gone)' }
    Out-Json @{ done = $done; control = $line }
  }
  'keys' {
    $e = Pick-Window; Front $e
    if ($req.paste) { Paste-Text ([string]$req.text) } elseif ([string]$req.sendkeys) { [Windows.Forms.SendKeys]::SendWait([string]$req.sendkeys) }
    Out-Json @{ done = 'sent'; window = (Describe-Window $e) }
  }
  'close' {
    $closed = New-Object System.Collections.ArrayList
    $wins = @(Get-AppWindows)
    foreach ($id in @($req.pids)) {
      $p = Get-Process -Id $id -ErrorAction SilentlyContinue
      if (-not $p) { continue }
      if ($req.force) { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue; [void]$closed.Add($id) }
      else {
        # A packaged app's window belongs to ApplicationFrameHost; closing it through UI Automation reaches the app.
        $done = $false
        foreach ($e in $wins) {
          if ($e.pid -ne $id) { continue }
          $p2 = $null
          try { if ($e.element.TryGetCurrentPattern([Windows.Automation.WindowPattern]::Pattern, [ref]$p2)) { $p2.Close(); $done = $true } } catch {}
        }
        if ($done) {
          Start-Sleep -Milliseconds 300
          try { $p.Refresh(); if (-not $p.HasExited -and $p.MainWindowHandle -ne 0) { [void]$p.CloseMainWindow() } } catch {}
        } elseif ($p.MainWindowHandle -ne 0) {
          [void]$p.CloseMainWindow(); $done = $true
        }
        if ($done) { [void]$closed.Add($id) }
      }
    }
    Out-Json @{ closed = @($closed) }
  }
  'screenshot' {
    $e = Pick-Window; $h = [IntPtr]$e.element.Current.NativeWindowHandle
    if ([HdcInput]::IsIconic($h)) { Fail 'The window is minimized; restore or focus it before taking a screenshot.' }
    $rect = New-Object HdcInput+RECT; [void][HdcInput]::GetWindowRect($h, [ref]$rect)
    $w = $rect.Right - $rect.Left; $hgt = $rect.Bottom - $rect.Top
    if ($w -le 0 -or $hgt -le 0) { Fail 'The window has no size (it may be minimized).' }
    $bmp = $null; $g = $null; $dc = [IntPtr]::Zero; $ms = $null
    try {
      $bmp = New-Object System.Drawing.Bitmap $w, $hgt
      $g = [System.Drawing.Graphics]::FromImage($bmp)
      $dc = $g.GetHdc()
      if (-not [HdcInput]::PrintWindow($h, $dc, 2)) { [void][HdcInput]::PrintWindow($h, $dc, 0) }
      $g.ReleaseHdc($dc); $dc = [IntPtr]::Zero
      $g.Dispose(); $g = $null
      $ms = New-Object System.IO.MemoryStream
      $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
      $b64 = [Convert]::ToBase64String($ms.ToArray())
      Out-Json @{ png = $b64; window = (Describe-Window $e) }
    } finally {
      if ($dc -ne [IntPtr]::Zero -and $g -ne $null) { try { $g.ReleaseHdc($dc) } catch {} }
      if ($g -ne $null) { $g.Dispose() }
      if ($ms -ne $null) { $ms.Dispose() }
      if ($bmp -ne $null) { $bmp.Dispose() }
    }
  }
  default { Fail ('Unknown operation ' + $req.op) }
}
}
if ($env:HDC_REQ) {
  try {
    $null = Invoke-UiRequest ($env:HDC_REQ | ConvertFrom-Json)
    [Console]::Out.WriteLine(($script:hdcResult | ConvertTo-Json -Compress -Depth 6))
  } catch {
    $msg = $_.Exception.Message
    if ($msg -and $msg.StartsWith('HDC_FAIL:')) { $msg = $msg.Substring(9) }
    [Console]::Out.WriteLine(([ordered]@{ error = $msg } | ConvertTo-Json -Compress))
  }
  [Console]::Out.Flush()
  exit 0
}
while (($hdcLine = [Console]::In.ReadLine()) -ne $null) {
  if ([string]::IsNullOrWhiteSpace($hdcLine)) { continue }
  $hdcId = $null
  try {
    $hdcFrame = $hdcLine | ConvertFrom-Json
    if ($hdcFrame.PSObject.Properties['id']) { $hdcId = $hdcFrame.id }
    $hdcPayload = if ($hdcFrame.PSObject.Properties['req']) { $hdcFrame.req } else { $hdcFrame }
    $null = Invoke-UiRequest $hdcPayload
    $hdcReply = [ordered]@{ id = $hdcId; result = $script:hdcResult }
    [Console]::Out.WriteLine(($hdcReply | ConvertTo-Json -Compress -Depth 6))
  } catch {
    $msg = $_.Exception.Message
    if ($msg -and $msg.StartsWith('HDC_FAIL:')) { $msg = $msg.Substring(9) }
    $hdcReply = [ordered]@{ id = $hdcId; error = [string]$msg }
    [Console]::Out.WriteLine(($hdcReply | ConvertTo-Json -Compress))
  }
  [Console]::Out.Flush()
}
`

/**
 * The Linux window backend: AT-SPI in one persistent Python process speaking JSON lines on stdin/stdout
 * (or a single request from `HDC_REQ` when invoked one-shot).
 */
export const LINUX_UI = String.raw`
import json, os, sys, time

class UiFail(Exception):
    pass

def fail(message):
    raise UiFail(message)

_atspi_loaded = False
_atspi_error = None
Atspi = None

def ensure_atspi():
    global _atspi_loaded, _atspi_error, Atspi
    if _atspi_loaded:
        if _atspi_error is not None: fail(_atspi_error)
        return
    _atspi_loaded = True
    try:
        import gi
        gi.require_version('Atspi', '2.0')
        from gi.repository import Atspi as _Atspi
        Atspi = _Atspi
        try: Atspi.set_timeout(800, 15000)
        except Exception: pass
    except Exception as error:
        _atspi_error = 'AT-SPI is not available: %s. Install python3-gi and gir1.2-atspi-2.0.' % error
        fail(_atspi_error)

WINDOW_ROLES = ('frame', 'window', 'dialog', 'alert', 'file chooser')
KEYSYMS = {'enter': 0xff0d, 'return': 0xff0d, 'tab': 0xff09, 'escape': 0xff1b, 'esc': 0xff1b, 'backspace': 0xff08, 'delete': 0xffff, 'del': 0xffff, 'home': 0xff50, 'end': 0xff57, 'pageup': 0xff55, 'pagedown': 0xff56, 'left': 0xff51, 'up': 0xff52, 'right': 0xff53, 'down': 0xff54, 'space': 0x20, 'insert': 0xff63, 'plus': 0x2b, 'ctrl': 0xffe3, 'control': 0xffe3, 'shift': 0xffe1, 'alt': 0xffe9, 'super': 0xffeb, 'win': 0xffeb, 'meta': 0xffeb}
for _n in range(1, 13): KEYSYMS['f%d' % _n] = 0xffbd + _n
MODS = {'ctrl', 'control', 'shift', 'alt', 'super', 'win', 'meta'}

def handle_request(req):
    op = req.get('op')
    if op == 'ping':
        return {'pong': True, 'pid': os.getpid()}
    if op == 'bus_names':
        want = set(int(p) for p in (req.get('pids') or []))
        owned = []
        try:
            import gi
            from gi.repository import Gio, GLib
            bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
            names = bus.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'ListNames', None, None, Gio.DBusCallFlags.NONE, 3000, None).unpack()[0]
            for name in names:
                if name.startswith(':') or '.' not in name or name.startswith('org.freedesktop.'): continue
                try:
                    pid = bus.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'GetConnectionUnixProcessID', GLib.Variant('(s)', (name,)), None, Gio.DBusCallFlags.NONE, 1000, None).unpack()[0]
                    if pid in want: owned.append(name)
                except Exception: pass
        except Exception as error:
            fail(str(error))
        return {'names': owned}
    ensure_atspi()
    pids = set(req.get('pids') or [])
    only_pids = set(int(p) for p in req['only_pids']) if req.get('only_pids') is not None else None
    names = set(n.lower() for n in (req.get('names') or []))
    flatpak_id = (req.get('flatpak') or '').lower()
    flatpak_names = set()
    if flatpak_id:
        flatpak_names.add(flatpak_id)
        flatpak_names.add(flatpak_id.split('.')[-1])
        if req.get('appName'): flatpak_names.add(str(req['appName']).lower())
    def apps():
        desktop = Atspi.get_desktop(0)
        for i in range(desktop.get_child_count()):
            a = desktop.get_child_at_index(i)
            if a is None: continue
            try:
                apid = a.get_process_id()
                aname = (a.get_name() or '').lower()
                if only_pids is not None:
                    if apid in only_pids: yield a
                    continue
                if apid in pids or aname in names or (flatpak_names and aname in flatpak_names): yield a
            except Exception: pass
    def states(node):
        try: s = node.get_state_set()
        except Exception: return []
        found = []
        for label, state in (('focused', Atspi.StateType.FOCUSED), ('checked', Atspi.StateType.CHECKED), ('expanded', Atspi.StateType.EXPANDED), ('selected', Atspi.StateType.SELECTED), ('active', Atspi.StateType.ACTIVE)):
            if s.contains(state): found.append(label)
        if not s.contains(Atspi.StateType.SENSITIVE) and not s.contains(Atspi.StateType.ENABLED): found.append('disabled')
        if not s.contains(Atspi.StateType.SHOWING): found.append('hidden')
        return found
    def extents(node):
        try:
            comp = node.get_component_iface()
            e = Atspi.Component.get_extents(comp, Atspi.CoordType.SCREEN) if comp is not None else node.get_extents(Atspi.CoordType.SCREEN)
            return e.x, e.y, e.width, e.height
        except Exception: return 0, 0, 0, 0
    def window_title(w):
        try: t = (w.get_name() or '').strip()
        except Exception: t = ''
        if t: return t
        stack = [(w, 0)]
        seen = 0
        while stack and seen < 40:
            node, depth = stack.pop()
            seen += 1
            try:
                role = node.get_role_name()
                if role == 'label':
                    txt = (node.get_name() or '').strip()
                    if txt and 'hidden' not in states(node): return txt
            except Exception: pass
            if depth >= 5: continue
            try: count = min(node.get_child_count(), 20)
            except Exception: count = 0
            kids = []
            for i in range(count):
                try: k = node.get_child_at_index(i)
                except Exception: k = None
                if k is not None: kids.append(k)
            for k in reversed(kids): stack.append((k, depth + 1))
        return ''
    def windows():
        found = []
        for a in apps():
            try: count = a.get_child_count()
            except Exception: count = 0
            for i in range(count):
                try: w = a.get_child_at_index(i)
                except Exception: w = None
                if w is None: continue
                try: role = w.get_role_name()
                except Exception: continue
                if role in WINDOW_ROLES: found.append((w, a))
        return found
    def describe(w, a):
        x, y, width, height = extents(w)
        st = states(w)
        return {'title': window_title(w), 'role': w.get_role_name(), 'pid': a.get_process_id(), 'x': x, 'y': y, 'width': width, 'height': height, 'focused': 'active' in st}
    def pick():
        all_windows = windows()
        if not all_windows: fail('The app has no open window. Start it with the launch tool first.')
        want = req.get('window')
        if want:
            for w, a in all_windows:
                if str(want).lower() in window_title(w).lower(): return w, a
            fail("No window of the app matches '%s'. Its windows: %s" % (want, ' | '.join(window_title(w) for w, _ in all_windows)))
        for w, a in all_windows:
            if 'active' in states(w): return w, a
        return all_windows[0]
    def value_of(node):
        try:
            text = node.get_text_iface()
            if text is not None:
                n = Atspi.Text.get_character_count(text)
                if n > 0: return Atspi.Text.get_text(text, 0, min(n, 60))
        except Exception: pass
        try:
            v = node.get_value_iface()
            if v is not None: return str(Atspi.Value.get_current_value(v))
        except Exception: pass
        return ''
    def walk(root, max_depth, limit):
        nodes = []
        stack = [(root, 0)]
        while stack and len(nodes) < limit:
            node, depth = stack.pop()
            nodes.append((node, depth))
            if depth >= max_depth: continue
            try: count = min(node.get_child_count(), 400)
            except Exception: count = 0
            kids = []
            for i in range(count):
                try: k = node.get_child_at_index(i)
                except Exception: k = None
                if k is not None: kids.append(k)
            for k in reversed(kids): stack.append((k, depth + 1))
        return nodes
    RELATIVE = [False]
    def mark_relative(w):
        x, y, width, height = extents(w)
        RELATIVE[0] = bool(os.environ.get('WAYLAND_DISPLAY')) and x == 0 and y == 0
    def line(node, index, depth):
        try: role = node.get_role_name()
        except Exception: role = '?'
        parts = ['[%d]' % index, '  ' * depth + role]
        name = (node.get_name() or '').replace('\n', ' ').replace('\r', ' ').strip()
        if name: parts.append('"%s"' % name[:80])
        value = value_of(node)
        if value and value != name: parts.append('value="%s"' % value.replace('\n', ' ').replace('\r', ' ')[:60])
        parts.extend(states(node))
        x, y, width, height = extents(node)
        if width > 0 and height > 0 and not RELATIVE[0]: parts.append('at %d,%d' % (x + width // 2, y + height // 2))
        return ' '.join(parts)
    def target(w):
        nodes = walk(w, int(req.get('depth') or 25), int(req.get('max') or 400))
        if req.get('index') is not None:
            i = int(req['index'])
            if i < 0 or i >= len(nodes): fail('No control [%d]; read the window again with ui_tree.' % i)
            return nodes[i][0], i
        name = (req.get('name') or '').lower(); role = (req.get('role') or '').lower()
        best, best_idx, score = None, 0, 0
        for idx, (node, _) in enumerate(nodes):
            try: n = (node.get_name() or '').lower(); r = node.get_role_name()
            except Exception: continue
            if role and role not in r: continue
            s = 3 if n == name else (2 if n.replace('_', '') == name else (1 if name and name in n else 0))
            if s > score: best, best_idx, score = node, idx, s
        if best is None: fail("No control named '%s' in the window. Read it with ui_tree and pass index." % req.get('name'))
        return best, best_idx
    def do_action(node, wanted):
        try: action = node.get_action_iface()
        except Exception: action = None
        if action is None: return False
        n = Atspi.Action.get_n_actions(action)
        for i in range(n):
            if Atspi.Action.get_action_name(action, i) in wanted:
                Atspi.Action.do_action(action, i); return True
        if n > 0 and 'any' in wanted:
            Atspi.Action.do_action(action, 0); return True
        return False
    def click(node, button, count):
        x, y, width, height = extents(node)
        if width <= 0: fail('The control has no position on screen; use invoke instead.')
        if RELATIVE[0]: fail('This window does not know its position on screen (a Wayland window), so it cannot be clicked by position; use invoke, set_value, focus or keys.')
        kind = {1: 'b1c', 3: 'b3c'}.get(button, 'b1c') if count == 1 else 'b1d'
        Atspi.generate_mouse_event(x + width // 2, y + height // 2, kind)
    def keysym(name):
        low = name.lower()
        if low in KEYSYMS: return KEYSYMS[low]
        if len(name) == 1:
            cp = ord(name)
            return cp if 0x20 <= cp <= 0x7e else (0x01000000 | cp)
        fail('Unknown key %s' % name)
    def parse_chord(chord):
        mods = []
        rest = chord
        while True:
            at = rest.find('+')
            if at <= 0: break
            head = rest[:at].lower()
            if head in MODS and len(rest) > at + 1:
                mods.append(keysym(head))
                rest = rest[at + 1:]
            else:
                break
        if not rest: fail('Empty key in chord %s' % chord)
        return mods, keysym(rest)
    def send_keys(spec):
        for chord in spec.split():
            mods, key = parse_chord(chord)
            pressed = []
            try:
                for m in mods:
                    Atspi.generate_keyboard_event(m, None, Atspi.KeySynthType.SYM | Atspi.KeySynthType.PRESS)
                    pressed.append(m)
                Atspi.generate_keyboard_event(key, None, Atspi.KeySynthType.SYM | Atspi.KeySynthType.PRESSRELEASE)
            finally:
                for m in reversed(pressed):
                    try: Atspi.generate_keyboard_event(m, None, Atspi.KeySynthType.SYM | Atspi.KeySynthType.RELEASE)
                    except Exception: pass
            time.sleep(0.05)
    if op == 'windows':
        return {'windows': [describe(w, a) for w, a in windows()]}
    if op == 'pick':
        w, a = pick()
        return {'window': describe(w, a)}
    if op == 'tree':
        w, a = pick()
        mark_relative(w)
        nodes = walk(w, int(req.get('depth') or 25), int(req.get('max') or 400))
        return {'window': describe(w, a), 'lines': [line(n, i, d) for i, (n, d) in enumerate(nodes)], 'truncated': len(nodes) >= int(req.get('max') or 400)}
    if op == 'act':
        w, a = pick()
        mark_relative(w)
        node, target_index = target(w)
        action = req.get('action'); done = action
        if action == 'invoke':
            if not do_action(node, ('click', 'press', 'activate', 'jump', 'toggle', 'any')): click(node, 1, 1); done = 'click (no accessible action)'
        elif action in ('toggle', 'select', 'expand', 'collapse'):
            names_for = {'toggle': ('toggle', 'click', 'press', 'activate'), 'select': ('select', 'click', 'activate', 'press'), 'expand': ('expand or contract', 'expand', 'activate', 'click'), 'collapse': ('expand or contract', 'collapse', 'activate', 'click')}
            if not do_action(node, names_for[action]): fail('The control has no %s action.' % action)
        elif action == 'set_value':
            value = '' if req.get('value') is None else str(req.get('value'))
            try: editable = node.get_editable_text_iface()
            except Exception: editable = None
            if editable is not None: Atspi.EditableText.set_text_contents(editable, value)
            else:
                try: Atspi.Value.set_current_value(node.get_value_iface(), float(value))
                except Exception: fail('The control takes no value.')
        elif action == 'focus':
            try: Atspi.Component.grab_focus(node.get_component_iface())
            except Exception: fail('The control cannot take focus.')
        elif action == 'click': click(node, 1, 1)
        elif action == 'double_click': click(node, 1, 2)
        elif action == 'right_click': click(node, 3, 1)
        else: fail('Unknown action %s' % action)
        time.sleep(0.25)
        try: shown = line(node, target_index, 0)
        except Exception: shown = '(the control is gone)'
        return {'done': done, 'control': shown}
    if op == 'keys':
        w, a = pick()
        try: Atspi.Component.grab_focus(w.get_component_iface())
        except Exception: pass
        if req.get('text') is not None and req.get('paste') is not None:
            Atspi.generate_keyboard_event(0, req['text'], Atspi.KeySynthType.STRING)
        else:
            send_keys(req.get('keys') or '')
        return {'done': 'sent', 'window': describe(w, a)}
    if op == 'close_button':
        closed = []
        for w, a in windows():
            apid = a.get_process_id()
            for node, _ in walk(w, 25, 300):
                try:
                    role = node.get_role_name()
                    n = (node.get_name() or '').strip().lower()
                    if role in ('button', 'push button') and n == 'close' and 'hidden' not in states(node):
                        if do_action(node, ('click', 'press', 'activate', 'any')):
                            closed.append(apid); break
                except Exception: pass
        return {'closed': closed}
    fail('Unknown operation %s' % op)

if os.environ.get('HDC_REQ'):
    try:
        print(json.dumps(handle_request(json.loads(os.environ['HDC_REQ']))))
    except UiFail as err:
        print(json.dumps({'error': str(err)}))
    except Exception as err:
        print(json.dumps({'error': str(err)}))
    sys.stdout.flush()
    sys.exit(0)

for _raw in sys.stdin:
    _raw = _raw.strip()
    if not _raw: continue
    _rid = None
    try:
        _frame = json.loads(_raw)
        if isinstance(_frame, dict) and 'id' in _frame: _rid = _frame.get('id')
        _payload = _frame.get('req', _frame) if isinstance(_frame, dict) else {}
        _res = handle_request(_payload)
        sys.stdout.write(json.dumps({'id': _rid, 'result': _res}) + '\n')
    except UiFail as err:
        sys.stdout.write(json.dumps({'id': _rid, 'error': str(err)}) + '\n')
    except Exception as err:
        sys.stdout.write(json.dumps({'id': _rid, 'error': str(err)}) + '\n')
    sys.stdout.flush()
`

/**
 * The server's source. It reads `profile.json` beside it, speaks MCP over standard input and output (one JSON-RPC
 * message per line), and offers the tools the profile supports.
 */
export const APP_SERVER_SOURCE = String.raw`// Hack Dev Code App Control MCP server. Generated: do not edit; reconnecting the app writes it again.
import { AsyncLocalStorage } from 'node:async_hooks'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFileSync, statSync, existsSync, appendFileSync, writeFileSync, unlinkSync, readdirSync, readlinkSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, basename, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'

const HERE = dirname(fileURLToPath(import.meta.url))
const PROFILE = JSON.parse(readFileSync(join(HERE, 'profile.json'), 'utf8'))
const UI = JSON.parse(readFileSync(join(HERE, 'ui.json'), 'utf8'))
const WIN = process.platform === 'win32'
const APP = PROFILE.app
const EXE = APP.executable
const REAL_EXE = (() => { if (!EXE) return ''; try { return realpathSync(EXE) } catch { return EXE } })()
const MAX_TEXT = 40000
const PLAYBOOK = join(HERE, 'PLAYBOOK.md')
const GUIDE = join(HERE, 'GUIDE.md')
const ISSUES = join(HERE, 'issues.jsonl')
/** How the app is controlled: cli (no windows), gui (no command line) or hybrid. */
const MODE = PROFILE.mode === 'cli' || PROFILE.mode === 'gui' ? PROFILE.mode : 'hybrid'
/** Operations an App Control builder agent built and tested, offered as do_<name> tools. */
const RECIPES = (() => {
  const file = join(HERE, 'recipes.json')
  if (!existsSync(file)) return { recipes: [], summary: '' }
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    return { recipes: Array.isArray(saved.recipes) ? saved.recipes : [], summary: typeof saved.summary === 'string' ? saved.summary : '' }
  } catch (error) {
    return { recipes: [], summary: '', error: 'recipes.json could not be read: ' + String(error && error.message || error) }
  }
})()
let TEMP_WIN_UI = null
/** Processes launch started in this session: the only ones close touches without a pid or all. */
const LAUNCHED = new Set()
/** Active helper/CLI child PIDs per JSON-RPC request id, stopped on cancellation or server shutdown. */
const ACTIVE_BY_REQ = new Map()
const ACTIVE_ALL = new Set()
const REQ_STORAGE = new AsyncLocalStorage()
let IN_FLIGHT = 0
let CLOSING = false

/** Generic shells/interpreters/wrappers that must never be matched by bare process name across the OS. */
const GENERIC_RUNTIMES = new Set([
  'flatpak', 'sh', 'bash', 'dash', 'zsh', 'python', 'python3', 'pythonw', 'node', 'java', 'javaw',
  'cmd', 'powershell', 'pwsh', 'env', 'explorer', 'pkexec', 'sudo', 'doas', 'exec-in-shell',
  'x-terminal-emulator', 'gnome-terminal', 'xfce4-terminal', 'konsole', 'xterm', 'qterminal',
])

function childEnv(extra) {
  const env = {}
  for (const key of Object.keys(process.env)) {
    if (key.toUpperCase() === 'ELECTRON_RUN_AS_NODE') continue
    if (process.env[key] !== undefined) env[key] = process.env[key]
  }
  if (extra) {
    for (const key of Object.keys(extra)) {
      if (extra[key] === undefined) delete env[key]
      else env[key] = extra[key]
    }
  }
  return env
}

function clip(text, max) {
  if (text.length <= max) return text
  return text.slice(0, max) + '\n[... ' + (text.length - max) + ' more characters cut; narrow the command to see them]'
}

function normalizeText(text) {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
}

function quoteForCmd(arg) {
  const value = String(arg)
  if (/[\r\n\0]/.test(value)) throw new Error('Arguments to Windows .cmd/.bat scripts cannot contain newlines or NUL bytes.')
  if (value === '') return '""'
  if (/^[\w.:\\/-]+$/.test(value)) return value
  return '"' + value.replace(/(\\*)"/g, '$1$1""').replace(/(\\*)(%)/g, '$1$1"^%"').replace(/(\\+)$/, '$1$1') + '"'
}

function stopTree(pid) {
  if (pid === undefined) return
  if (WIN) { spawn('taskkill', ['/T', '/F', '/PID', String(pid)], { windowsHide: true, stdio: 'ignore' }).on('error', () => {}); return }
  try { process.kill(-pid, 'SIGKILL') } catch { try { process.kill(pid, 'SIGKILL') } catch {} }
}

async function stopTreeWait(pid) {
  if (pid === undefined) return
  if (WIN) {
    const killed = await run(['taskkill', '/T', '/F', '/PID', String(pid)], { timeoutMs: 10000 })
    if (killed.code !== 0) {
      try { process.kill(pid, 'SIGKILL') } catch {}
    }
    return
  }
  try { process.kill(-pid, 'SIGKILL') } catch { try { process.kill(pid, 'SIGKILL') } catch {} }
}

function trackChild(reqId, pid) {
  if (pid === undefined) return () => {}
  ACTIVE_ALL.add(pid)
  if (reqId !== null && reqId !== undefined) {
    let set = ACTIVE_BY_REQ.get(reqId)
    if (!set) { set = new Set(); ACTIVE_BY_REQ.set(reqId, set) }
    set.add(pid)
  }
  return () => {
    ACTIVE_ALL.delete(pid)
    if (reqId !== null && reqId !== undefined) {
      const set = ACTIVE_BY_REQ.get(reqId)
      if (set) { set.delete(pid); if (set.size === 0) ACTIVE_BY_REQ.delete(reqId) }
    }
  }
}

function run(argv, options) {
  options = options || {}
  const reqId = options.requestId !== undefined ? options.requestId : REQ_STORAGE.getStore()
  return new Promise((resolve) => {
    const started = Date.now()
    const command = argv[0]
    const args = argv.slice(1)
    const script = WIN && /\.(cmd|bat)$/i.test(command)
    const maxStdout = options.maxStdout || (4 * MAX_TEXT)
    const spawnOptions = { cwd: options.cwd, env: childEnv(options.env), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }
    let child
    try {
      child = script
        ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', '"' + [command].concat(args).map(quoteForCmd).join(' ') + '"'], Object.assign(spawnOptions, { windowsVerbatimArguments: true }))
        : spawn(command, args, Object.assign(spawnOptions, { detached: !WIN }))
    } catch (error) {
      resolve({ stdout: '', stdoutBuffer: Buffer.alloc(0), stderr: String(error && error.message || error), code: null, timedOut: false, ms: 0 })
      return
    }
    const untrack = trackChild(reqId, child.pid)
    let stdout = ''
    const chunks = []
    let bytes = 0
    let stderr = ''
    let timedOut = false
    let done = false
    let killFallback = null
    const finish = (code) => {
      if (done) return
      done = true
      clearTimeout(timer)
      if (killFallback !== null) clearTimeout(killFallback)
      untrack()
      resolve({ stdout, stdoutBuffer: options.binary ? Buffer.concat(chunks) : Buffer.alloc(0), stderr, code, timedOut, ms: Date.now() - started })
    }
    const timer = setTimeout(() => {
      timedOut = true
      stopTree(child.pid)
      killFallback = setTimeout(() => finish(null), 1000)
      if (killFallback.unref) killFallback.unref()
    }, options.timeoutMs || 60000)
    if (options.binary) {
      child.stdout.on('data', (chunk) => {
        if (bytes < maxStdout) {
          const take = bytes + chunk.length <= maxStdout ? chunk : chunk.subarray(0, maxStdout - bytes)
          chunks.push(take)
          bytes += take.length
        }
      })
    } else {
      child.stdout.setEncoding('utf8').on('data', (chunk) => {
        if (stdout.length < maxStdout) stdout += chunk.slice(0, maxStdout - stdout.length)
      })
    }
    child.stderr.setEncoding('utf8').on('data', (chunk) => { if (stderr.length < 4 * MAX_TEXT) stderr += chunk })
    child.on('error', (error) => { stderr += error.message; finish(null) })
    child.on('close', (code) => finish(code))
    child.stdin.on('error', () => {})
    child.stdin.end(options.input || '')
  })
}

/**
 * A launcher that is a shell script can hand its work to another binary (exec -a "$0" "$HERE/chrome" "$@"):
 * Google Chrome's /usr/bin/google-chrome-stable does exactly that, so the running process is
 * /opt/google/chrome/chrome and never carries the launcher's name. Read the script for the binaries it execs
 * from its own folder, so the process matcher looks for the binary that really runs.
 */
function wrapperExecTargets(file) {
  const targets = []
  try {
    const stat = statSync(file)
    if (!stat.isFile() || stat.size === 0 || stat.size > 256 * 1024) return targets
    const text = readFileSync(file, 'utf8')
    if (!text.startsWith('#!') || text.includes('\0')) return targets
    const base = dirname(realpathSync(file))
    for (const match of text.matchAll(/\bexec\b[^\n]*?"\$HERE\/([^"\s]+)"/g)) targets.push(join(base, match[1]))
  } catch {}
  return Array.from(new Set(targets)).filter((target) => { try { return statSync(target).isFile() } catch { return false } })
}

/** Every binary a launcher of the app execs, as written and with links resolved, the way /proc/PID/exe names it. */
const EXE_TARGETS = (() => {
  const targets = []
  for (const file of [EXE, REAL_EXE, (APP.launch || [])[0]].filter(Boolean)) {
    for (const target of wrapperExecTargets(file)) {
      targets.push(target)
      try { targets.push(realpathSync(target)) } catch {}
    }
  }
  return Array.from(new Set(targets))
})()

function exeNames() {
  const names = []
  const take = (file) => {
    const stem = basename(file).replace(/\.(exe|cmd|bat|com)$/i, '').toLowerCase()
    if (stem && !GENERIC_RUNTIMES.has(stem)) names.push(stem)
  }
  if (EXE) take(EXE)
  for (const cli of PROFILE.clis) if (cli.command && cli.command[0]) take(cli.command[0])
  for (const target of EXE_TARGETS) take(target)
  return Array.from(new Set(names))
}

/**
 * A Chromium-family binary starts one process per renderer, GPU, utility and zygote, each marked --type=.
 * Only the process without it owns the windows, so those helpers are left out of a launcher target's processes.
 */
function isHelperProcess(argv, realExe) {
  return EXE_TARGETS.includes(realExe) && argv.some(arg => arg.startsWith('--type='))
}

function linuxPids() {
  const pids = []
  const names = exeNames()
  const exeStem = EXE ? basename(EXE).toLowerCase() : ''
  const exactExeMatch = EXE && !GENERIC_RUNTIMES.has(exeStem)
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue
    try {
      const argv = readFileSync('/proc/' + name + '/cmdline', 'utf8').split('\0').filter(Boolean)
      const program = argv[0] || ''
      const firstToken = program.split(/\s+/)[0] || ''
      const progBase = basename(firstToken).toLowerCase()
      let real = ''
      try { real = readlinkSync('/proc/' + name + '/exe') } catch {}
      if (real && isHelperProcess(argv, real)) continue
      let matched = false
      if (exactExeMatch && (program === EXE || firstToken === EXE || argv[1] === EXE)) matched = true
      if (!matched && names.includes(progBase)) matched = true
      if (!matched && real) {
        const realBase = basename(real).toLowerCase()
        if ((exactExeMatch && real === REAL_EXE) || names.includes(realBase) || EXE_TARGETS.includes(real)) matched = true
      }
      if (!matched) {
        try {
          const comm = readFileSync('/proc/' + name + '/comm', 'utf8').trim().toLowerCase()
          if (comm && names.includes(comm)) matched = true
        } catch {}
      }
      if (matched) pids.push(Number(name))
    } catch {}
  }
  if (APP.kind === 'flatpak' && APP.packageId) {
    for (const name of readdirSync('/proc')) {
      if (!/^\d+$/.test(name)) continue
      try {
        const info = readFileSync('/proc/' + name + '/root/.flatpak-info', 'utf8')
        if (info.includes('name=' + APP.packageId)) { pids.push(Number(name)); continue }
      } catch {}
      try {
        const raw = readFileSync('/proc/' + name + '/cmdline', 'utf8')
        if (raw.includes(APP.packageId) && !raw.includes('server.mjs')) pids.push(Number(name))
      } catch {}
    }
  }
  return Array.from(new Set(pids)).filter(pid => pid !== process.pid)
}

function windowsUiScriptPath() {
  const local = join(HERE, 'ui.ps1')
  try {
    if (existsSync(local) && readFileSync(local, 'utf8').replace(/^\ufeff/, '') === UI.windows) return local
  } catch {}
  if (TEMP_WIN_UI && existsSync(TEMP_WIN_UI)) return TEMP_WIN_UI
  TEMP_WIN_UI = join(tmpdir(), 'hdc-ui-' + process.pid + '-' + randomBytes(6).toString('hex') + '.ps1')
  writeFileSync(TEMP_WIN_UI, '\ufeff' + UI.windows, { encoding: 'utf8', mode: 0o600 })
  return TEMP_WIN_UI
}

function cleanupTempFiles() {
  const err = new Error('Server is shutting down')
  if (UI_HELPER.current) {
    const active = UI_HELPER.current
    UI_HELPER.current = null
    clearTimeout(active.timer)
    active.reject(err)
  }
  while (UI_HELPER.queue.length > 0) {
    UI_HELPER.queue.shift().reject(err)
  }
  stopUiHelper()
  if (TEMP_WIN_UI) {
    try { unlinkSync(TEMP_WIN_UI) } catch {}
    TEMP_WIN_UI = null
  }
}

/** One persistent UI helper process (PowerShell on Windows, Python on Linux) speaking JSON lines. */
const UI_HELPER = {
  proc: null,
  rl: null,
  pid: undefined,
  stderr: '',
  nextId: 1,
  current: null,
  queue: [],
}

function stopUiHelper() {
  const rl = UI_HELPER.rl
  UI_HELPER.rl = null
  if (rl) { try { rl.close() } catch {} }
  const proc = UI_HELPER.proc
  const pid = UI_HELPER.pid
  UI_HELPER.proc = null
  UI_HELPER.pid = undefined
  if (pid !== undefined) {
    ACTIVE_ALL.delete(pid)
    stopTree(pid)
  } else if (proc) {
    try { proc.kill() } catch {}
  }
}

function cancelUiRequest(reqId) {
  if (reqId === null || reqId === undefined) return
  for (let i = UI_HELPER.queue.length - 1; i >= 0; i--) {
    if (UI_HELPER.queue[i].reqId === reqId) {
      const removed = UI_HELPER.queue.splice(i, 1)[0]
      removed.reject(new Error('Cancelled'))
    }
  }
  if (UI_HELPER.current && UI_HELPER.current.reqId === reqId) {
    const active = UI_HELPER.current
    UI_HELPER.current = null
    clearTimeout(active.timer)
    stopUiHelper()
    active.reject(new Error('Cancelled'))
    pumpUiHelper()
  }
}

function ensureUiHelper() {
  if (UI_HELPER.proc && UI_HELPER.proc.exitCode === null && !UI_HELPER.proc.killed) return UI_HELPER.proc
  const argv = WIN
    ? ['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', windowsUiScriptPath()]
    : ['python3', '-u', '-c', UI.linux]
  UI_HELPER.stderr = ''
  const proc = spawn(argv[0], argv.slice(1), {
    env: childEnv({ HDC_PERSISTENT: '1' }),
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: !WIN,
  })
  UI_HELPER.proc = proc
  UI_HELPER.pid = proc.pid
  if (proc.pid !== undefined) ACTIVE_ALL.add(proc.pid)
  proc.stderr.setEncoding('utf8').on('data', (chunk) => {
    if (UI_HELPER.stderr.length < 16384) UI_HELPER.stderr += chunk
  })
  const rl = createInterface({ input: proc.stdout })
  UI_HELPER.rl = rl
  rl.on('line', (line) => {
    if (UI_HELPER.proc !== proc) return
    const trimmed = line.trim()
    if (!trimmed.startsWith('{')) return
    let parsed
    try { parsed = JSON.parse(trimmed) } catch { return }
    const active = UI_HELPER.current
    if (!active) return
    const hasId = typeof parsed.id === 'number'
    if (hasId && parsed.id !== active.id) return
    UI_HELPER.current = null
    clearTimeout(active.timer)
    if (parsed.error) active.reject(new Error(String(parsed.error)))
    else if (hasId && parsed.result !== undefined) active.resolve(parsed.result)
    else active.resolve(parsed)
    pumpUiHelper()
  })
  const onDead = (reason) => {
    if (proc.pid !== undefined) ACTIVE_ALL.delete(proc.pid)
    if (UI_HELPER.proc !== proc) return
    UI_HELPER.proc = null
    UI_HELPER.pid = undefined
    if (UI_HELPER.rl === rl) UI_HELPER.rl = null
    try { rl.close() } catch {}
    const active = UI_HELPER.current
    if (active) {
      UI_HELPER.current = null
      clearTimeout(active.timer)
      const diag = clip(normalizeText(UI_HELPER.stderr).trim(), 1500)
      active.reject(new Error('The window backend gave no answer (' + reason + ')' + (diag ? ': ' + diag : '')))
      pumpUiHelper()
    }
  }
  proc.on('error', (error) => onDead(error.message))
  proc.on('close', (code) => onDead('exit code ' + String(code)))
  proc.stdin.on('error', () => {})
  return proc
}

function pumpUiHelper() {
  if (CLOSING || UI_HELPER.current !== null || UI_HELPER.queue.length === 0) return
  const item = UI_HELPER.queue.shift()
  UI_HELPER.current = item
  let proc
  try {
    proc = ensureUiHelper()
  } catch (error) {
    UI_HELPER.current = null
    item.reject(error)
    pumpUiHelper()
    return
  }
  item.timer = setTimeout(() => {
    if (UI_HELPER.current !== item) return
    UI_HELPER.current = null
    stopUiHelper()
    item.reject(new Error('The window backend gave no answer in time (timed out after ' + item.timeoutMs + ' ms)'))
    pumpUiHelper()
  }, item.timeoutMs)
  const frame = JSON.stringify({ id: item.id, req: item.payload }) + '\n'
  proc.stdin.write(frame, (error) => {
    if (error && UI_HELPER.current === item) {
      clearTimeout(item.timer)
      UI_HELPER.current = null
      stopUiHelper()
      item.reject(new Error('The window backend write failed: ' + error.message))
      pumpUiHelper()
    }
  })
}

const UI_SUPPORTS_PERSISTENT = WIN
  ? (typeof UI.windows === 'string' && UI.windows.indexOf('ReadLine') >= 0)
  : (typeof UI.linux === 'string' && UI.linux.indexOf('sys.stdin') >= 0)

async function uiOneShot(payload, timeoutMs) {
  let result
  if (WIN) {
    result = await run(['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', windowsUiScriptPath()], {
      timeoutMs: timeoutMs || 45000, maxStdout: 16 * 1024 * 1024, env: { HDC_REQ: JSON.stringify(payload) },
    })
  } else {
    result = await run(['python3', '-c', UI.linux], {
      timeoutMs: timeoutMs || 45000, maxStdout: 16 * 1024 * 1024, env: { HDC_REQ: JSON.stringify(payload) },
    })
  }
  const text = result.stdout.trim().split(/\r?\n/).filter(line => line.startsWith('{')).pop()
  if (!text) throw new Error('The window backend gave no answer' + (result.timedOut ? ' in time' : '') + ': ' + clip(normalizeText(result.stderr || result.stdout).trim(), 1500))
  const answer = JSON.parse(text)
  if (answer.error) throw new Error(answer.error)
  return answer
}

async function ui(request, timeoutMs) {
  const payload = Object.assign({
    exe: EXE || '', names: exeNames(), depth: 25, max: 400,
    flatpak: APP.kind === 'flatpak' ? (APP.packageId || '') : '',
    appName: PROFILE.name,
  }, request)
  if (!WIN) payload.pids = linuxPids()
  if (!UI_SUPPORTS_PERSISTENT) return uiOneShot(payload, timeoutMs)
  if (CLOSING) throw new Error('Server is shutting down')
  const reqId = REQ_STORAGE.getStore()
  return new Promise((resolve, reject) => {
    UI_HELPER.queue.push({
      id: UI_HELPER.nextId++,
      reqId,
      payload,
      timeoutMs: timeoutMs || 45000,
      resolve,
      reject,
      timer: null,
    })
    pumpUiHelper()
  })
}

async function wmctrlWindows(pids) {
  if (WIN || pids.length === 0) return []
  const listed = await run(['wmctrl', '-lp'], { timeoutMs: 5000 })
  if (listed.code !== 0) return []
  const found = []
  for (const raw of listed.stdout.split('\n')) {
    const line = raw.trim()
    if (!line) continue
    const cols = line.split(/\s+/)
    if (cols.length < 4) continue
    const pid = Number(cols[2])
    if (!pids.includes(pid)) continue
    found.push({ handle: cols[0], title: cols.slice(4).join(' '), pid, x: 0, y: 0, width: 0, height: 0, focused: false })
  }
  return found
}

async function listWindows(timeoutMs) {
  let windows = []
  let err = null
  try { windows = (await ui({ op: 'windows' }, timeoutMs)).windows } catch (error) { err = error }
  if (!WIN && windows.length === 0) {
    const fallback = await wmctrlWindows(linuxPids())
    if (fallback.length > 0) return fallback
  }
  if (err && windows.length === 0) throw err
  return windows
}

function cliOf(name, forHelp) {
  if (PROFILE.clis.length === 0) {
    const winGui = WIN && (!PROFILE.binary || PROFILE.binary.subsystem !== 'console') && !(EXE && /\.(cmd|bat|com)$/i.test(EXE))
    if (forHelp || winGui || APP.kind === 'store') {
      throw new Error(PROFILE.name + ' has no command-line interface; use launch and the window tools instead.')
    }
    if (EXE) return { command: [EXE], label: basename(EXE) }
    if (APP.kind === 'flatpak' && APP.packageId) return { command: ['flatpak', 'run', APP.packageId], label: APP.packageId }
    throw new Error('This app has no command line; use launch and the window tools.')
  }
  if (!name) return PROFILE.clis[0]
  const found = PROFILE.clis.find(cli => cli.label === name || basename(cli.command[0]) === name)
  if (!found) throw new Error('No command line named ' + name + '; this app has ' + PROFILE.clis.map(cli => cli.label).join(', '))
  return found
}

function formatRun(result, argv) {
  const out = normalizeText(result.stdout)
  const err = normalizeText(result.stderr)
  const parts = ['$ ' + argv.join(' '), 'exit code: ' + (result.timedOut ? 'stopped at the time limit' : result.code) + ' (' + result.ms + ' ms)']
  if (out.trim()) parts.push('stdout:\n' + clip(out.replace(/\s+$/, ''), MAX_TEXT))
  if (err.trim()) parts.push('stderr:\n' + clip(err.replace(/\s+$/, ''), MAX_TEXT / 2))
  return parts.join('\n')
}

function sendKeysFor(spec) {
  const special = { enter: '{ENTER}', return: '{ENTER}', tab: '{TAB}', escape: '{ESC}', esc: '{ESC}', backspace: '{BACKSPACE}', delete: '{DELETE}', del: '{DELETE}', home: '{HOME}', end: '{END}', pageup: '{PGUP}', pagedown: '{PGDN}', left: '{LEFT}', up: '{UP}', right: '{RIGHT}', down: '{DOWN}', space: ' ', insert: '{INSERT}', plus: '{+}' }
  for (let n = 1; n <= 12; n++) special['f' + n] = '{F' + n + '}'
  const mods = { ctrl: '^', control: '^', alt: '%', shift: '+' }
  return spec.split(/\s+/).filter(Boolean).map((chord) => {
    let rest = chord
    let prefix = ''
    while (true) {
      const at = rest.indexOf('+')
      if (at <= 0) break
      const head = rest.slice(0, at).toLowerCase()
      if (head === 'win' || head === 'super' || head === 'meta') {
        throw new Error('Windows keys does not support the Win/Super modifier; use Ctrl/Alt/Shift shortcuts or ui_act instead.')
      }
      if (mods[head] && rest.length > at + 1) {
        prefix += mods[head]
        rest = rest.slice(at + 1)
      } else {
        break
      }
    }
    const low = rest.toLowerCase()
    if (low === 'win' || low === 'super' || low === 'meta') {
      throw new Error('Windows keys does not support the Win/Super key; use Ctrl/Alt/Shift shortcuts or ui_act instead.')
    }
    const body = special[low] || (rest.length === 1 ? ('+^%~(){}[]'.includes(rest) ? '{' + rest + '}' : low) : '{' + low.toUpperCase() + '}')
    return prefix + body
  }).join('')
}

function escapeSendKeys(text) {
  return text.replace(/[+^%~(){}\[\]]/g, (c) => '{' + c + '}').replace(/\r?\n/g, '{ENTER}')
}

const commandsList = () => PROFILE.clis.map((cli) => {
  const commands = cli.commands.slice(0, 60).map(c => c.name).join(', ')
  return cli.label + (cli.version ? ' (' + cli.version + ')' : '') + (commands ? ': ' + commands : '')
}).join('; ')

function infoText() {
  const lines = ['# ' + PROFILE.name, '']
  lines.push('Kind: ' + APP.kind + (APP.version ? ', version ' + APP.version : '') + (APP.publisher ? ', by ' + APP.publisher : ''))
  if (EXE) lines.push('Program: ' + EXE + (PROFILE.binary && PROFILE.binary.subsystem ? ' (' + PROFILE.binary.subsystem + ' program)' : ''))
  lines.push('Starts with: ' + APP.launch.join(' '))
  if (APP.location) lines.push('Installed in: ' + APP.location)
  if (PROFILE.clis.length) {
    lines.push('', '## Command line (use the cli tool first)')
    for (const cli of PROFILE.clis) {
      lines.push('- ' + cli.label + ' — ' + cli.command.join(' ') + (cli.version ? ' — ' + cli.version : ''))
      if (cli.commands.length) lines.push('  Commands: ' + cli.commands.map(c => c.name + (c.description ? ' (' + c.description.slice(0, 60) + ')' : '')).join('; '))
      if (cli.options.length) lines.push('  Options: ' + cli.options.slice(0, 80).map(o => o.flags).join('  '))
    }
  } else {
    lines.push('', 'No command line answered --help; use launch (with arguments or a file) and the window tools.')
  }
  if (PROFILE.com.length) lines.push('', 'COM automation (com tool): ' + PROFILE.com.join(', '))
  if (PROFILE.dbus.length) lines.push('', 'D-Bus (dbus tool): ' + PROFILE.dbus.join(', '))
  if (PROFILE.fileTypes.length) lines.push('', 'Opens: ' + PROFILE.fileTypes.slice(0, 80).join(' '))
  if (PROFILE.protocols.length) lines.push('Links: ' + PROFILE.protocols.join(', '))
  if (PROFILE.dataDirs.length) lines.push('Settings and data: ' + PROFILE.dataDirs.join(', '))
  if (PROFILE.manual) lines.push('', '## Manual', PROFILE.manual.slice(0, 3000))
  lines.push('', 'Windows: ' + PROFILE.accessibility.note)
  if (PROFILE.gui) lines.push('', '## Window map (' + PROFILE.gui.window + ')', PROFILE.gui.controls.slice(0, 120).join('\n'))
  if (PROFILE.notes.length) lines.push('', '## Notes', PROFILE.notes.map(n => '- ' + n).join('\n'))
  if (RECIPES.recipes.length) {
    lines.push('', '## Tested operations (do_ tools; prefer them)')
    for (const recipe of RECIPES.recipes) lines.push('- do_' + recipe.name + '(' + (recipe.params || []).map(p => p.name + (p.required ? '' : '?')).join(', ') + '): ' + recipe.description)
  }
  if (RECIPES.error) lines.push('', RECIPES.error)
  if (existsSync(GUIDE)) lines.push('', '## Guide', readFileSync(GUIDE, 'utf8').slice(0, 30000))
  if (existsSync(PLAYBOOK)) lines.push('', '## Playbook', readFileSync(PLAYBOOK, 'utf8').slice(0, 20000))
  return lines.join('\n')
}

const windowParam = { type: 'string', description: 'Which window: part of its title or its handle from windows. Default: the focused window of the app, else its first one.' }
const TOOLS = []
const HANDLERS = {}
/** A command-line program has no windows to drive, and a window-only app has no command line. */
const WINDOW_TOOLS = ['launch', 'windows', 'ui_tree', 'ui_act', 'keys', 'type', 'screenshot', 'close']
function offered(name) {
  if (MODE === 'cli' && WINDOW_TOOLS.indexOf(name) >= 0) return false
  if (MODE === 'gui' && (name === 'cli' || name === 'help')) return false
  return true
}
function tool(name, description, properties, required, handler) {
  if (!offered(name)) return
  TOOLS.push({ name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false } })
  HANDLERS[name] = handler
}

/** Record a problem with this app's tools, so the person can have it fixed with Update in Settings. */
function logIssue(kind, toolName, args, text) {
  try {
    let argsText = ''
    try { argsText = clip(JSON.stringify(args || {}), 600) } catch { argsText = '(arguments could not be shown)' }
    appendFileSync(ISSUES, JSON.stringify({
      at: new Date().toISOString(), kind, tool: toolName, args: argsText, error: clip(String(text || ''), 1500),
      appVersion: APP.version || '', mode: MODE,
    }) + '\n')
    // Keep the newest 200 entries.
    const all = readFileSync(ISSUES, 'utf8').split('\n').filter(line => line.trim())
    if (all.length > 200) writeFileSync(ISSUES, all.slice(-200).join('\n') + '\n')
  } catch {}
}

function resultText(value) {
  if (typeof value === 'string') return value
  if (value && typeof value.text === 'string') return value.text
  if (value && Array.isArray(value.content)) return value.content.filter(c => c && c.type === 'text').map(c => c.text).join('\n')
  return ''
}

/** Whether a failed call is the tool's problem rather than the task's: a recipe that fails, or a program that will not start. */
function isToolIssue(name, text) {
  if (name.startsWith('do_')) return true
  if (name === 'cli' || name === 'help') return /exit code: null/.test(text)
  return false
}

tool('info', 'Everything known about ' + PROFILE.name + ': its command line (commands and options), automation interfaces, file types, settings folders, window map, notes and the playbook of what worked before. Read it first.', {}, [], async () => infoText())

tool('cli', 'Run ' + PROFILE.name + '\'s command line with arguments (no shell: pass each argument separately) and get its output and exit code. Prefer this over the window tools whenever the task can be done from the command line. ' + (PROFILE.clis.length ? 'Available: ' + commandsList() + '.' : 'This app answered no --help; use launch and window tools for GUI apps.'), {
  args: { type: 'array', items: { type: 'string' }, description: 'Arguments after the program, such as ["status", "--short"].' },
  cli: { type: 'string', description: 'Which command line, by label, when the app has several (see info). Default: the first.' },
  cwd: { type: 'string', description: 'Working folder.' },
  stdin: { type: 'string', description: 'Text sent to its standard input.' },
  timeout_ms: { type: 'number', description: 'Time limit, default 120000, at most 1800000.' },
}, ['args'], async (input) => {
  const cli = cliOf(input.cli, false)
  const argv = cli.command.concat(Array.isArray(input.args) ? input.args.map(String) : [])
  const result = await run(argv, { cwd: input.cwd, input: input.stdin, timeoutMs: Math.min(Math.max(Number(input.timeout_ms) || 120000, 1000), 1800000) })
  return { text: formatRun(result, argv), isError: result.code !== 0 }
})

tool('help', 'Read the live help of ' + PROFILE.name + '\'s command line or of one of its subcommands, such as ["commit"].', {
  command: { type: 'array', items: { type: 'string' }, description: 'Subcommand path; empty for the top level.' },
  cli: { type: 'string', description: 'Which command line, by label.' },
}, [], async (input) => {
  const cli = cliOf(input.cli, true)
  const sub = Array.isArray(input.command) ? input.command.map(String) : []
  // For a subcommand the short usage comes first: some tools (git on Windows) answer --help by opening a browser.
  const flags = sub.length > 0 ? Array.from(new Set(['-h', cli.helpFlag || '--help'])) : [cli.helpFlag || '--help']
  const headless = WIN ? null : { DISPLAY: undefined, WAYLAND_DISPLAY: undefined, DBUS_SESSION_BUS_ADDRESS: undefined, XDG_SESSION_TYPE: undefined, NO_AT_BRIDGE: '1' }
  let last = { text: '', isError: true }
  for (const flag of flags) {
    const argv = cli.command.concat(sub, [flag])
    const result = await run(argv, { timeoutMs: 20000, env: headless })
    const combined = normalizeText(result.stdout + '\n' + result.stderr)
    const lines = combined.split('\n').filter(line => line.trim())
    const looksHelp = lines.length >= 2 && (/\busage\b|\boptions?\b|\bcommands?\b|\bsyntax\b/i.test(combined) || lines.filter(l => /^\s*(?:--?|\/)\w/.test(l)).length >= 2)
    last = { text: formatRun(result, argv), isError: result.timedOut || (result.code !== 0 && !looksHelp) }
    if (looksHelp || (result.code === 0 && lines.length >= 2)) return last
  }
  return last
})

tool('launch', 'Start ' + PROFILE.name + ', optionally with arguments or a file to open, and wait for its window. Use when the task needs its windows; the command line runs without starting it.', {
  args: { type: 'array', items: { type: 'string' }, description: 'Extra arguments, such as a file path or a switch.' },
  wait_seconds: { type: 'number', description: 'How long to wait for a window, default 20; 0 does not wait.' },
}, [], async (input) => {
  const argv = APP.launch.concat(Array.isArray(input.args) ? input.args.map(String) : [])
  // A program that is gone fails at once, before the window listing that can take seconds.
  if (isAbsolute(argv[0]) && !existsSync(argv[0])) {
    throw new Error('Failed to start ' + argv[0] + ': the file does not exist. The app may have moved or been uninstalled; connect it again.')
  }
  let before = []
  const beforeHandles = new Set()
  let beforeKnown = false
  try {
    const existing = await listWindows(30000)
    before = existing.map(w => w.pid)
    for (const w of existing) if (w.handle) beforeHandles.add(String(w.handle))
    beforeKnown = true
  } catch {}
  let beforePids = []
  let beforePidsKnown = false
  if (WIN) {
    try { beforePids = (await ui({ op: 'pids' }, 15000)).pids; beforePidsKnown = true } catch {}
  } else {
    beforePids = linuxPids()
    beforePidsKnown = true
  }
  const env = childEnv(WIN ? null : { ACCESSIBILITY_ENABLED: '1', GNOME_ACCESSIBILITY: '1' })
  const script = WIN && /\.(cmd|bat)$/i.test(argv[0])
  let child
  try {
    child = script
      ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', '"' + argv.map(quoteForCmd).join(' ') + '"'], { detached: true, stdio: 'ignore', windowsHide: false, windowsVerbatimArguments: true, env })
      : spawn(argv[0], argv.slice(1), { detached: true, stdio: 'ignore', windowsHide: false, env })
  } catch (error) {
    throw new Error('Failed to start ' + argv[0] + ': ' + String(error && error.message || error))
  }
  let spawnError = null
  child.on('error', (error) => { spawnError = error })
  child.unref()
  if (child.pid !== undefined && APP.kind !== 'store') LAUNCHED.add(child.pid)
  const wait = input.wait_seconds === undefined ? 20 : Number(input.wait_seconds)
  if (wait <= 0) {
    await new Promise(resolve => setTimeout(resolve, 100))
    if (spawnError) throw new Error('Failed to start ' + argv[0] + ': ' + spawnError.message)
    return 'Started: ' + argv.join(' ')
  }
  const started = Date.now()
  const deadline = started + wait * 1000
  const existingGrace = Math.min(wait * 1000, 3000)
  let splashSeenAt = 0
  let windows = []
  while (Date.now() < deadline) {
    if (spawnError) throw new Error('Failed to start ' + argv[0] + ': ' + spawnError.message)
    try { windows = await listWindows(30000) } catch { windows = [] }
    const hasNew = windows.some(w => !before.includes(w.pid) || (w.handle && !beforeHandles.has(String(w.handle))))
    if (hasNew) {
      const onlySplash = windows.every(w => !w.title || /^Opening\s*[-—]/i.test(w.title))
      if (onlySplash) {
        if (splashSeenAt === 0) splashSeenAt = Date.now()
        if (Date.now() - splashSeenAt < 4000 && Date.now() + 700 < deadline) {
          await new Promise(resolve => setTimeout(resolve, 700))
          continue
        }
      }
      break
    }
    // If an instance was already open, wait briefly before concluding it reused the existing window.
    if (windows.length > 0 && before.length > 0 && Date.now() - started >= existingGrace) break
    await new Promise(resolve => setTimeout(resolve, 700))
  }
  if (spawnError) throw new Error('Failed to start ' + argv[0] + ': ' + spawnError.message)
  if (beforeKnown) {
    for (const w of windows) if (!before.includes(w.pid)) LAUNCHED.add(w.pid)
  }
  if (beforePidsKnown) {
    try {
      const afterPids = WIN ? (await ui({ op: 'pids' }, 15000)).pids : linuxPids()
      for (const pid of afterPids) if (!beforePids.includes(pid)) LAUNCHED.add(pid)
    } catch {}
  }
  if (windows.length === 0) return 'Started ' + argv.join(' ') + ', but no window of the app appeared within ' + wait + ' s. It may still be loading (call windows), run in the background, or show its window under another process.'
  return 'Started. Windows:\n' + windows.map(w => '- "' + w.title + '" (pid ' + w.pid + (w.handle ? ', handle ' + w.handle : '') + ')' + (w.focused ? ' focused' : '') + (before.includes(w.pid) ? ' (was already open)' : '')).join('\n')
})

tool('windows', 'List the open windows of ' + PROFILE.name + ' with their titles, handles, positions and which one is focused.', {}, [], async () => {
  const windows = await listWindows()
  if (windows.length === 0) return 'No window of the app is open. Start it with launch.'
  return windows.map(w => '- "' + w.title + '" pid ' + w.pid + (w.handle ? ' handle ' + w.handle : '') + ' at ' + w.x + ',' + w.y + ' size ' + w.width + 'x' + w.height + (w.focused ? ' focused' : '') + (w.minimized ? ' minimized' : '')).join('\n')
})

tool('ui_tree', 'Read one window of ' + PROFILE.name + ' as numbered accessible controls: [n] role "name" value, states and screen centre. Act on them with ui_act by index. Read again after anything changes the window: the numbers follow the window as it is now.', {
  window: windowParam,
  depth: { type: 'number', description: 'How deep to read, default 25, at most 50 (the read stops at max controls).' },
  max: { type: 'number', description: 'Most controls to list, default 400, at most 2000.' },
}, [], async (input) => {
  const depth = Math.min(Math.max(Math.floor(Number(input.depth) || 25), 1), 50)
  const max = Math.min(Math.max(Math.floor(Number(input.max) || 400), 1), 2000)
  const answer = await ui({ op: 'tree', window: input.window, depth, max })
  return 'Window "' + answer.window.title + '":\n' + answer.lines.join('\n') + (answer.truncated ? '\n[more controls exist; raise max or depth]' : '')
})

tool('ui_act', 'Operate one control of a ' + PROFILE.name + ' window, found by index from ui_tree (same window, depth and max) or by name and role. invoke presses buttons and menu items through accessibility; click, double_click and right_click use the real mouse at its centre; set_value replaces the text of a field; toggle, expand, collapse, select and focus do what they say.', {
  action: { type: 'string', enum: ['invoke', 'click', 'double_click', 'right_click', 'toggle', 'expand', 'collapse', 'select', 'set_value', 'focus'], description: 'What to do.' },
  index: { type: 'number', description: 'The control number from ui_tree.' },
  name: { type: 'string', description: 'Or: the control\'s visible name.' },
  role: { type: 'string', description: 'With name: its role, such as Button or MenuItem (or lowercase AT-SPI role on Linux, such as button).' },
  value: { type: 'string', description: 'For set_value: the new text.' },
  window: windowParam,
  depth: { type: 'number', description: 'The depth used for ui_tree, when it was not the default.' },
  max: { type: 'number', description: 'The max used for ui_tree, when it was not the default.' },
}, ['action'], async (input) => {
  if (input.index === undefined && !input.name) throw new Error('Pass index from ui_tree, or name.')
  const depth = Math.min(Math.max(Math.floor(Number(input.depth) || 25), 1), 50)
  const max = Math.min(Math.max(Math.floor(Number(input.max) || 400), 1), 2000)
  const answer = await ui({ op: 'act', action: input.action, index: input.index, name: input.name, role: input.role, value: input.value, window: input.window, depth, max })
  return 'Done: ' + answer.done + '. The control now: ' + answer.control
})

tool('keys', 'Press keys in a ' + PROFILE.name + ' window: chords separated by spaces, such as "ctrl+s", "alt+f4" or "ctrl+shift+n tab enter".', {
  keys: { type: 'string', description: 'The chords.' },
  window: windowParam,
}, ['keys'], async (input) => {
  const answer = WIN ? await ui({ op: 'keys', sendkeys: sendKeysFor(String(input.keys || '')), window: input.window }) : await ui({ op: 'keys', keys: String(input.keys || ''), window: input.window })
  return 'Pressed ' + input.keys + ' in "' + answer.window.title + '".'
})

tool('type', 'Type text into the focused control of a ' + PROFILE.name + ' window (a newline presses Enter). Focus the field first with ui_act focus or click.', {
  text: { type: 'string', description: 'The text.' },
  paste: { type: 'boolean', description: 'Paste through the clipboard instead of typing; default for text over 200 characters.' },
  window: windowParam,
}, ['text'], async (input) => {
  const text = String(input.text || '')
  const paste = input.paste === undefined ? text.length > 200 : Boolean(input.paste)
  const answer = WIN
    ? await ui({ op: 'keys', paste, text, sendkeys: escapeSendKeys(text), window: input.window })
    : await ui({ op: 'keys', paste: true, text, window: input.window })
  return 'Typed ' + text.length + ' characters into "' + answer.window.title + '".'
})

tool('screenshot', 'Capture one ' + PROFILE.name + ' window as an image. Read ui_tree first: it is cheaper and gives exact controls; use the image when layout, colours or pictures matter.', {
  window: windowParam,
}, [], async (input) => {
  if (!WIN) {
    let picked = null
    try { picked = (await ui({ op: 'pick', window: input.window })).window } catch {}
    if (!picked) {
      const fallback = await wmctrlWindows(linuxPids())
      if (fallback.length > 0) {
        picked = input.window
          ? (fallback.find(w => w.handle === input.window || w.title.toLowerCase().includes(String(input.window).toLowerCase())) || fallback[0])
          : fallback[0]
      }
    }
    if (!picked) throw new Error('The app has no open window. Start it with the launch tool first.')
    let winId = picked.handle && /^0x[0-9a-f]+$/i.test(String(picked.handle)) ? String(picked.handle) : ''
    if (!winId && picked.pid) {
      let ids = (await run(['xdotool', 'search', '--onlyvisible', '--pid', String(picked.pid)], { timeoutMs: 5000 })).stdout.trim().split('\n').filter(s => /^\d+$/.test(s))
      if (ids.length === 0) ids = (await run(['xdotool', 'search', '--pid', String(picked.pid)], { timeoutMs: 5000 })).stdout.trim().split('\n').filter(s => /^\d+$/.test(s))
      if (ids.length > 0) winId = ids[ids.length - 1]
    }
    if (!winId) throw new Error('This desktop does not let a program capture one window (no xdotool window for it); use the desktop_screenshot tool instead.')
    const shot = await run(['import', '-window', winId, 'png:-'], { binary: true, maxStdout: 16 * 1024 * 1024, timeoutMs: 15000 })
    if (shot.code !== 0 || shot.stdoutBuffer.length === 0) throw new Error('The window could not be captured: ' + clip(normalizeText(shot.stderr).trim(), 500))
    return { content: [{ type: 'image', data: shot.stdoutBuffer.toString('base64'), mimeType: 'image/png' }, { type: 'text', text: 'Window "' + picked.title + '".' }] }
  }
  const answer = await ui({ op: 'screenshot', window: input.window })
  return { content: [{ type: 'image', data: answer.png, mimeType: 'image/png' }, { type: 'text', text: 'Window "' + answer.window.title + '" at ' + answer.window.x + ',' + answer.window.y + ' (' + answer.window.width + 'x' + answer.window.height + ').' }] }
})

async function runningAppPids() {
  const found = new Set()
  if (!WIN) {
    for (const pid of linuxPids()) found.add(pid)
    for (const pid of Array.from(LAUNCHED)) {
      try { process.kill(pid, 0); found.add(pid) } catch {}
    }
    try { for (const w of await listWindows(15000)) if (w.pid) found.add(w.pid) } catch {}
    return Array.from(found)
  }
  try { for (const pid of (await ui({ op: 'pids' }, 20000)).pids) found.add(pid) } catch {}
  try { for (const w of (await ui({ op: 'windows' }, 30000)).windows) found.add(w.pid) } catch {}
  for (const pid of Array.from(LAUNCHED)) {
    try { process.kill(pid, 0); found.add(pid) } catch {}
  }
  return Array.from(found)
}

tool('close', 'Close ' + PROFILE.name + ': ask its windows to close (it may then ask to save, which you answer with ui_tree and ui_act), or with force stop its processes without saving. By default it closes only what launch started in this session; instances the person opened themselves are closed only by pid or with all.', {
  pid: { type: 'number', description: 'Close this process (see windows).' },
  all: { type: 'boolean', description: 'Close every running instance, including ones the person opened. Only when they asked for it.' },
  force: { type: 'boolean', description: 'Stop the processes at once, losing unsaved work. Only when the person agreed or the app is stuck.' },
}, [], async (input) => {
  const running = await runningAppPids()
  // Prune processes that have already exited; keep live launched PIDs until confirmed gone.
  for (const pid of Array.from(LAUNCHED)) if (!running.includes(pid)) LAUNCHED.delete(pid)
  let pids
  if (input.pid !== undefined) {
    const targetPid = Number(input.pid)
    if (!Number.isInteger(targetPid) || (!running.includes(targetPid) && !LAUNCHED.has(targetPid))) {
      throw new Error('Process ' + input.pid + ' does not belong to ' + PROFILE.name + '. Call windows to see its process ids.')
    }
    pids = [targetPid]
  } else {
    pids = input.all ? Array.from(new Set(running)) : Array.from(LAUNCHED).filter(pid => running.includes(pid))
  }
  if (pids.length === 0) {
    return running.length === 0
      ? 'The app has no open window.'
      : 'Nothing was closed: the open instances (pid ' + Array.from(new Set(running)).join(', ') + ') were not started by launch in this session. Pass pid, or all when the person asked to close them.'
  }
  if (input.force) {
    for (const pid of pids) { await stopTreeWait(pid); LAUNCHED.delete(pid) }
    return 'Stopped process ' + pids.join(', ') + '.'
  }
  if (WIN) {
    const answer = await ui({ op: 'close', pids, force: false })
    return answer.closed.length ? 'Asked to close process ' + answer.closed.join(', ') + '.' : 'No window of those processes could be closed.'
  }
  // Ask each window to close the way its close button does, so the app can save or ask; a signal would lose work.
  const listed = await run(['wmctrl', '-lp'], { timeoutMs: 5000 })
  const windows = listed.code === 0 ? listed.stdout.split('\n').map(line => line.trim().split(/\s+/)).filter(cols => cols.length > 2 && pids.includes(Number(cols[2]))) : []
  for (const cols of windows) await run(['wmctrl', '-i', '-c', cols[0]], { timeoutMs: 5000 })
  if (windows.length > 0) {
    return 'Asked ' + windows.length + ' window' + (windows.length === 1 ? '' : 's') + ' of process ' + pids.join(', ') + ' to close. If the app asks to save, answer it with ui_tree and ui_act.'
  }
  // Native Wayland windows are invisible to wmctrl; a GTK app quits through the quit action it exports on D-Bus.
  for (const name of await busNamesOf(pids)) {
    const quit = await run(['gdbus', 'call', '--session', '--dest', name, '--object-path', '/' + name.replace(/\./g, '/'), '--method', 'org.gtk.Actions.Activate', 'quit', '[]', '{}'], { timeoutMs: 10000 })
    if (quit.code === 0) {
      return 'Asked ' + PROFILE.name + ' to quit through its application interface (' + name + '). If it asks to save, answer it with ui_tree and ui_act.'
    }
  }
  // Client-side decorated Wayland windows (e.g. GNOME Calculator, Atril) expose an invocable Close button in AT-SPI.
  try {
    const csd = await ui({ op: 'close_button', only_pids: pids }, 15000)
    if (csd.closed && csd.closed.length > 0) {
      return 'Pressed the Close button of process ' + Array.from(new Set(csd.closed)).join(', ') + '. If the app asks to save, answer it with ui_tree and ui_act.'
    }
  } catch {}
  // A program that handles the stop signal itself (Chromium, Firefox) shuts down cleanly on it, as it does when the
  // session ends; one that does not would be killed by it, so it is never sent to those.
  const handlers = topLevelPids(pids).filter(handlesStopSignal)
  if (handlers.length > 0) {
    for (const pid of handlers) { try { process.kill(pid, 'SIGTERM') } catch {} }
    return 'Asked process ' + handlers.join(', ') + ' to quit with the stop signal it handles itself, the way it quits when the session ends.'
  }
  // Synthesized keys reach X11 sessions; GNOME on Wayland holds them, so they are not sent there.
  if (!process.env.WAYLAND_DISPLAY) {
    try {
      await ui({ op: 'keys', keys: 'alt+f4', only_pids: pids })
      return 'Pressed Alt+F4 in the app\'s window. If it asks to save, answer it with ui_tree and ui_act.'
    } catch {}
  }
  throw new Error('No window of process ' + pids.join(', ') + ' could be asked to close on this desktop, and the app offers no quit action. Quit it from its own menu (ui_tree, then ui_act on its Quit item), or use force, which loses unsaved work.')
})

/** The processes among these whose parent is not among them: a browser's main process, not its renderers. */
function topLevelPids(pids) {
  return pids.filter((pid) => {
    try {
      const parent = /^PPid:\s*(\d+)/m.exec(readFileSync('/proc/' + pid + '/status', 'utf8'))
      return !parent || !pids.includes(Number(parent[1]))
    } catch { return false }
  })
}

/** Whether a Linux process catches SIGTERM (bit 15 of SigCgt) instead of dying on it. */
function handlesStopSignal(pid) {
  try {
    const caught = /^SigCgt:\s*([0-9a-f]+)/mi.exec(readFileSync('/proc/' + pid + '/status', 'utf8'))
    return Boolean(caught) && (BigInt('0x' + caught[1]) & (BigInt(1) << BigInt(14))) !== BigInt(0)
  } catch { return false }
}

/** Session bus names owned by these processes, such as org.gnome.Calculator. */
async function busNamesOf(pids) {
  try {
    const fast = await ui({ op: 'bus_names', pids }, 10000)
    if (Array.isArray(fast.names)) return fast.names
  } catch {}
  const bus = ['gdbus', 'call', '--session', '--dest', 'org.freedesktop.DBus', '--object-path', '/org/freedesktop/DBus', '--method']
  const listed = await run(bus.concat(['org.freedesktop.DBus.ListNames']), { timeoutMs: 5000 })
  const names = (listed.stdout.match(/'([^']+)'/g) || []).map(text => text.slice(1, -1)).filter(name => !name.startsWith(':') && name.includes('.') && !name.startsWith('org.freedesktop.'))
  const owned = []
  for (const name of names) {
    const owner = await run(bus.concat(['org.freedesktop.DBus.GetConnectionUnixProcessID', name]), { timeoutMs: 3000 })
    const match = /uint32 (\d+)/.exec(owner.stdout)
    if (match && pids.includes(Number(match[1]))) owned.push(name)
  }
  return owned
}

if (WIN && PROFILE.com.length) {
  tool('com', 'Automate ' + PROFILE.name + ' through COM, its programming interface, when the command line cannot do the task: runs PowerShell with $app bound to a new ' + PROFILE.com[0] + ' object (or the ProgID you name), for example "$wb = $app.Workbooks.Open(\'C:\\a.xlsx\'); $wb.Sheets(1).Range(\'A1\').Value2". Whatever the script outputs is returned.', {
    script: { type: 'string', description: 'PowerShell that uses $app.' },
    progid: { type: 'string', enum: PROFILE.com, description: 'Which COM class; default ' + PROFILE.com[0] + '.' },
    timeout_ms: { type: 'number', description: 'Time limit, default 120000, at most 1800000.' },
  }, ['script'], async (input) => {
    const progid = input.progid || PROFILE.com[0]
    if (!PROFILE.com.includes(progid)) throw new Error('Unknown COM class ' + progid + '; allowed: ' + PROFILE.com.join(', '))
    const body = [
      '$ErrorActionPreference = "Stop"',
      '$ProgressPreference = "SilentlyContinue"',
      '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
      '$app = New-Object -ComObject $env:HDC_PROGID',
      // Some servers (Word) hand out the instance the person already has open; only a hidden one is this call's own.
      '$hdcOwn = $true',
      'try { $hdcOwn = -not [bool]$app.Visible } catch {}',
      '$hdcFailed = $false',
      'try {',
      '  & {',
      String(input.script || ''),
      '  }',
      '} catch { $hdcFailed = $true; throw } finally {',
      '  if ($app -ne $null) {',
      '    $shouldQuit = $hdcOwn -and $hdcFailed',
      '    if ($hdcOwn -and -not $shouldQuit) { try { if ($app.Visible -eq $false) { $shouldQuit = $true } } catch {} }',
      '    $comProc = $null',
      '    if ($shouldQuit) {',
      '      $comPid = [uint32]0',
      '      $hwnd = [IntPtr]::Zero',
      '      try { if ($app.Hwnd) { $hwnd = [IntPtr][int64]$app.Hwnd } } catch {}',
      '      if ($hwnd -ne [IntPtr]::Zero) {',
      '        try {',
      '          if (-not ("Hdc.HdcComWin" -as [type])) {',
      '            Add-Type -Namespace Hdc -Name HdcComWin -MemberDefinition \'[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);\'',
      '          }',
      '          [void][Hdc.HdcComWin]::GetWindowThreadProcessId($hwnd, [ref]$comPid)',
      '        } catch {}',
      '      }',
      '      if ($comPid -gt 0 -and $comPid -ne $PID) {',
      '        $comProc = Get-Process -Id ([int]$comPid) -ErrorAction SilentlyContinue',
      '      }',
      '      try { $app.DisplayAlerts = $false } catch {}',
      '      try { $app.Quit() } catch {}',
      '    }',
      '    try { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($app) } catch {}',
      '    $app = $null',
      '    [GC]::Collect()',
      '    [GC]::WaitForPendingFinalizers()',
      '    [GC]::Collect()',
      '    if ($comProc -ne $null) {',
      '      try {',
      '        if (-not $comProc.WaitForExit(500)) {',
      '          try { $comProc.Kill(); [void]$comProc.WaitForExit(5000) } catch {}',
      '        }',
      '      } finally {',
      '        try { $comProc.Dispose() } catch {}',
      '      }',
      '    }',
      '  }',
      '}',
    ].join('\n')
    const timeoutMs = Math.min(Math.max(Number(input.timeout_ms) || 120000, 1000), 1800000)
    const scriptFile = join(tmpdir(), 'hdc-com-' + process.pid + '-' + randomBytes(6).toString('hex') + '.ps1')
    writeFileSync(scriptFile, '\ufeff' + body, { encoding: 'utf8', mode: 0o600 })
    let result
    try {
      result = await run(['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptFile], {
        timeoutMs, env: { HDC_PROGID: progid },
      })
    } finally {
      try { unlinkSync(scriptFile) } catch {}
    }
    return { text: formatRun(result, ['powershell', '(com script with ' + progid + ')']), isError: result.code !== 0 }
  })
}

if (!WIN && PROFILE.dbus.length) {
  tool('dbus', 'Talk to ' + PROFILE.name + ' over D-Bus when the command line cannot do the task: introspect a path to see its methods, or call one.', {
    action: { type: 'string', enum: ['introspect', 'call'], description: 'introspect or call.' },
    name: { type: 'string', enum: PROFILE.dbus, description: 'Bus name; default ' + PROFILE.dbus[0] + '.' },
    path: { type: 'string', description: 'Object path, such as /org/gnome/Calculator; default derived from the name.' },
    method: { type: 'string', description: 'For call: interface.Method, such as org.freedesktop.Application.Activate.' },
    args: { type: 'array', items: { type: 'string' }, description: 'For call: arguments in GVariant text form, such as "[]" or "@a{sv} {}".' },
  }, ['action'], async (input) => {
    const name = input.name || PROFILE.dbus[0]
    if (!PROFILE.dbus.includes(name)) throw new Error('Unknown D-Bus name ' + name + '; allowed: ' + PROFILE.dbus.join(', '))
    const path = input.path || '/' + name.replace(/\./g, '/')
    if (input.action === 'call' && (!input.method || !String(input.method).trim())) {
      throw new Error('dbus call requires method, such as org.freedesktop.Application.Activate.')
    }
    const callArgs = Array.isArray(input.args) ? input.args.map(String) : []
    const argv = input.action === 'introspect'
      ? ['gdbus', 'introspect', '--session', '--dest', name, '--object-path', path]
      : ['gdbus', 'call', '--session', '--dest', name, '--object-path', path, '--method', String(input.method).trim()].concat(callArgs.length ? ['--'].concat(callArgs) : [])
    const result = await run(argv, { timeoutMs: 30000 })
    return { text: formatRun(result, argv), isError: result.code !== 0 }
  })
}

tool('learn', 'Record in ' + PROFILE.name + '\'s playbook how a task is done (the command, the window and controls, what to wait for, pitfalls), so later sessions repeat it without rediscovering it. info shows the playbook.', {
  notes: { type: 'string', description: 'Markdown notes.' },
  replace: { type: 'boolean', description: 'Replace the whole playbook with notes.' },
}, ['notes'], async (input) => {
  const trimmed = String(input.notes || '').trim()
  if (!trimmed) throw new Error('learn needs non-empty notes.')
  const before = existsSync(PLAYBOOK) && !input.replace ? readFileSync(PLAYBOOK, 'utf8').trim() : ''
  const next = before ? before + '\n\n' + trimmed : trimmed
  if (next.length > 20000) throw new Error('The playbook would be ' + next.length + ' characters; the limit is 20000. Call learn with replace and a condensed playbook.')
  if (input.replace || !before) writeFileSync(PLAYBOOK, next + '\n')
  else appendFileSync(PLAYBOOK, '\n' + trimmed + '\n')
  return 'Recorded in the playbook.'
})

tool('report_issue', 'Report a problem with ' + PROFILE.name + '\'s tools or instructions: a tool that fails or gives a wrong result, a feature you needed that no tool offers, or guidance that misled you. The person sees it in Settings and can have an agent fix it with Update.', {
  problem: { type: 'string', description: 'What went wrong, with the exact error or the wrong result.' },
  tool: { type: 'string', description: 'The tool involved, if any.' },
  expected: { type: 'string', description: 'What you expected or needed instead.' },
}, ['problem'], async (input) => {
  const problem = String(input.problem || '').trim()
  if (!problem) throw new Error('report_issue needs the problem.')
  logIssue('reported', String(input.tool || ''), {}, problem + (input.expected ? '\nExpected: ' + String(input.expected) : ''))
  return 'Reported. Carry on with the best workaround you have.'
})

// ------------------------------------------------------------------ Recipes
const PLACEHOLDER = /\{([a-z][a-z0-9_]*)\}/g

function missing(value) { return value === undefined || value === null || value === '' }

/** One argument of a recipe's template: left out when it names an absent optional parameter. */
function expandArg(template, input, params) {
  const names = []
  template.replace(PLACEHOLDER, (m, name) => { names.push(name); return m })
  for (const name of names) {
    const param = params[name]
    if (missing(input[name]) || (param && param.type === 'boolean' && !input[name])) return []
  }
  if (names.length === 1 && template === '{' + names[0] + '}' && params[names[0]] && params[names[0]].type === 'boolean') return [params[names[0]].flag]
  return [template.replace(PLACEHOLDER, (m, name) => String(input[name]))]
}

/** A step's arguments with the recipe's parameters filled in; a value naming an absent optional parameter is left out. */
function expandValue(value, input) {
  if (typeof value === 'string') {
    const whole = /^\{([a-z][a-z0-9_]*)\}$/.exec(value)
    if (whole) return missing(input[whole[1]]) ? { drop: true } : { value: input[whole[1]] }
    let dropped = false
    const text = value.replace(PLACEHOLDER, (m, name) => { if (missing(input[name])) dropped = true; return String(input[name]) })
    return dropped ? { drop: true } : { value: text }
  }
  if (Array.isArray(value)) {
    const out = []
    for (const item of value) { const expanded = expandValue(item, input); if (!expanded.drop) out.push(expanded.value) }
    return { value: out }
  }
  if (value && typeof value === 'object') {
    const out = {}
    for (const key of Object.keys(value)) { const expanded = expandValue(value[key], input); if (!expanded.drop) out[key] = expanded.value }
    return { value: out }
  }
  return { value }
}

async function runRecipe(recipe, input) {
  const params = {}
  for (const param of recipe.params || []) {
    params[param.name] = param
    if (param.required && missing(input[param.name])) throw new Error('do_' + recipe.name + ' needs ' + param.name + '.')
    if (param.type === 'number' && !missing(input[param.name]) && !Number.isFinite(Number(input[param.name]))) throw new Error(param.name + ' must be a number.')
  }
  if (recipe.cli) {
    const cli = cliOf(recipe.cli.cli, false)
    const args = []
    for (const template of recipe.cli.args) for (const arg of expandArg(template, input, params)) args.push(arg)
    const argv = cli.command.concat(args)
    const stdin = recipe.cli.stdin ? recipe.cli.stdin.replace(PLACEHOLDER, (m, name) => missing(input[name]) ? '' : String(input[name])) : undefined
    const result = await run(argv, { input: stdin, timeoutMs: recipe.cli.timeout_ms || 120000 })
    return { text: formatRun(result, argv), isError: result.code !== 0 }
  }
  const lines = []
  const images = []
  const steps = Array.isArray(recipe.steps) ? recipe.steps : []
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]
    const handler = HANDLERS[step.tool]
    if (!handler) return { text: lines.concat('Step ' + (i + 1) + ' uses ' + step.tool + ', which this app does not offer.').join('\n'), isError: true }
    const args = expandValue(step.args || {}, input).value || {}
    let value
    try {
      value = await handler(args)
    } catch (error) {
      return { text: lines.concat('## ' + (i + 1) + '. ' + step.tool + ' failed', String(error && error.message || error)).join('\n'), isError: true }
    }
    lines.push('## ' + (i + 1) + '. ' + step.tool, clip(resultText(value), 4000))
    if (value && Array.isArray(value.content)) for (const c of value.content) if (c && c.type === 'image') images.push(c)
    if (value && value.isError) return { text: lines.concat('Stopped: step ' + (i + 1) + ' failed.').join('\n'), isError: true }
  }
  if (images.length) return { content: images.concat([{ type: 'text', text: lines.join('\n') }]) }
  return lines.join('\n')
}

for (const recipe of RECIPES.recipes) {
  if (!recipe || typeof recipe.name !== 'string' || HANDLERS['do_' + recipe.name]) continue
  const properties = {}
  const required = []
  for (const param of recipe.params || []) {
    properties[param.name] = { type: param.type === 'number' || param.type === 'boolean' ? param.type : 'string', description: param.description || '' }
    if (param.required) required.push(param.name)
  }
  tool('do_' + recipe.name, String(recipe.description || '') + ' (built and tested for this app)', properties, required, (input) => runRecipe(recipe, input))
}

const INSTRUCTIONS = [
  'Full control of ' + PROFILE.name + ' (' + APP.kind + (APP.version ? ' ' + APP.version : '') + '), ' + (MODE === 'cli' ? 'a command-line program' : MODE === 'gui' ? 'driven through its windows' : 'driven through its command line and its windows') + '.',
  RECIPES.recipes.length ? 'Prefer its tested operations, the do_ tools: ' + RECIPES.recipes.map(r => 'do_' + r.name).join(', ').slice(0, 2000) + '.' : '',
  MODE === 'cli'
    ? 'Use the cli tool' + (PROFILE.clis.length ? ' (' + commandsList() + ')' : '') + ' and help for any subcommand.'
    : MODE === 'gui'
      ? 'Work in this order: 1) ' + (PROFILE.com.length ? 'the com tool (COM: ' + PROFILE.com.slice(0, 5).join(', ') + ')' : PROFILE.dbus.length ? 'the dbus tool (' + PROFILE.dbus.slice(0, 5).join(', ') + ')' : 'launch arguments and files') + '; 2) the window tools: launch or windows, then ui_tree, then ui_act, keys and type, reading ui_tree again after each change.'
      : 'Work in this order: 1) the cli tool, whenever the task can be done from its command line' + (PROFILE.clis.length ? ' (' + commandsList() + ')' : '') + '; ' +
        '2) ' + (PROFILE.com.length ? 'the com tool (COM: ' + PROFILE.com.slice(0, 5).join(', ') + ')' : PROFILE.dbus.length ? 'the dbus tool (' + PROFILE.dbus.slice(0, 5).join(', ') + ')' : 'launch arguments and files') + '; ' +
        '3) the window tools only when neither can: launch or windows, then ui_tree, then ui_act, keys and type, reading ui_tree again after each change.',
  'Call info first: it lists every command, option, file type, the guide and the playbook. Record what worked with learn; report a tool that fails or a missing feature with report_issue.',
].filter(line => line).join('\n').slice(0, 8000)

function send(payload) {
  try { process.stdout.write(JSON.stringify(payload) + '\n') } catch {}
}
function reply(id, result) { send({ jsonrpc: '2.0', id, result }) }
function fail(id, code, message) { send({ jsonrpc: '2.0', id, error: { code, message } }) }

const SERVER_NAME = PROFILE.id.startsWith('app-') ? PROFILE.id : 'app-' + PROFILE.id

async function handle(message) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    return fail(null, -32600, 'Invalid Request')
  }
  const { id, method, params } = message
  if (method === 'notifications/cancelled') {
    const reqId = params && params.requestId
    cancelUiRequest(reqId)
    const pids = reqId !== undefined ? ACTIVE_BY_REQ.get(reqId) : null
    if (pids) for (const pid of Array.from(pids)) stopTree(pid)
    return
  }
  if (method === 'initialize') {
    return reply(id, {
      protocolVersion: (params && params.protocolVersion) || '2025-06-18',
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: SERVER_NAME, title: PROFILE.name + ' (App Control)', version: '1.0.0' },
      instructions: INSTRUCTIONS,
    })
  }
  if (method === 'ping') return reply(id, {})
  if (method === 'tools/list') return reply(id, { tools: TOOLS })
  if (method === 'tools/call') {
    const name = String(params && params.name)
    const handler = HANDLERS[name]
    if (!handler) return reply(id, { content: [{ type: 'text', text: 'Unknown tool ' + name }], isError: true })
    const args = (params && params.arguments) || {}
    try {
      const value = await REQ_STORAGE.run(id, () => handler(args))
      if (value && typeof value === 'object' && value.isError && isToolIssue(name, resultText(value))) logIssue('error', name, args, resultText(value))
      if (typeof value === 'string') return reply(id, { content: [{ type: 'text', text: value }] })
      if (value.content) return reply(id, { content: value.content, isError: Boolean(value.isError) })
      return reply(id, { content: [{ type: 'text', text: value.text }], isError: Boolean(value.isError) })
    } catch (error) {
      const text = String(error && error.message || error)
      // A refusal of bad arguments (a missing parameter, a pid that is not the app's) is the caller's to fix, not a tool fault.
      if (!/ needs | must be |does not belong|^Pass |non-empty/.test(text)) logIssue('error', name, args, text)
      return reply(id, { content: [{ type: 'text', text }], isError: true })
    }
  }
  if (id !== undefined) fail(id, -32601, 'Method not found: ' + method)
}

process.stdout.on('error', () => {
  for (const pid of Array.from(ACTIVE_ALL)) stopTree(pid)
  cleanupTempFiles()
  process.exit(0)
})

const lines = createInterface({ input: process.stdin })
lines.on('line', (line) => {
  if (!line.trim()) return
  let message
  try { message = JSON.parse(line) } catch { return fail(null, -32700, 'Parse error') }
  IN_FLIGHT += 1
  handle(message)
    .catch((error) => {
      if (message && typeof message === 'object' && message.id !== undefined) {
        fail(message.id, -32603, String(error && error.message || error))
      }
    })
    .finally(() => {
      IN_FLIGHT -= 1
      if (CLOSING && IN_FLIGHT <= 0) { cleanupTempFiles(); process.exit(0) }
    })
})
lines.on('close', () => {
  CLOSING = true
  for (const pid of Array.from(ACTIVE_ALL)) stopTree(pid)
  if (IN_FLIGHT <= 0) { cleanupTempFiles(); process.exit(0); return }
  setTimeout(() => { cleanupTempFiles(); process.exit(0) }, 2000).unref()
})
`

/**
 * Write an app's window backends, profile and server into its folder. Each file is written beside its final name
 * with a unique temporary suffix and renamed into place (with `server.mjs` written last), so concurrent writes never
 * collide and a server starting at the same moment never reads half a file or mismatched backend code.
 * @param dir - the app's folder.
 * @param profile - the app's profile.
 */
export async function writeAppServer(dir: string, profile: AppProfile): Promise<void> {
  await mkdir(dir, { recursive: true })
  const files: [string, string][] = [
    [APP_FILES.winUi, `\ufeff${WINDOWS_UI}`],
    [APP_FILES.ui, JSON.stringify({ version: APP_SERVER_VERSION, windows: WINDOWS_UI, linux: LINUX_UI })],
    [APP_FILES.profile, `${JSON.stringify(profile, null, 2)}\n`],
    [APP_FILES.server, APP_SERVER_SOURCE],
  ]
  const nonce = randomBytes(6).toString('hex')
  for (const [name, text] of files) {
    const temporary = join(dir, `.${name}.${String(process.pid)}.${nonce}.tmp`)
    try {
      await writeFile(temporary, text)
      await rename(temporary, join(dir, name))
    } catch (error) {
      await unlink(temporary).catch(() => undefined)
      throw error
    }
  }
}
