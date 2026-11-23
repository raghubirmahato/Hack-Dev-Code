/**
 * The MCP server every connected app runs. It is plain JavaScript on Node's built-in modules, written into the app's
 * folder beside its `profile.json`, so it starts with any Node and also works from other MCP clients. It reads the
 * profile when it starts and offers the app's command line first, its automation interfaces (COM on Windows, D-Bus
 * on Linux) next, and its windows last: UI Automation on Windows and AT-SPI on Linux read and operate them.
 *
 * The source is one string on purpose: it is copied, not imported, so it must not use backticks or `${`.
 * @module @hackdevcode/dsh-mcp-directory/app-server
 */

import { mkdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AppProfile } from './app-probe.ts'

/** Version of the generated server; a newer one is written over an older one when the directory starts. */
export const APP_SERVER_VERSION = 1

/** File names inside an app's folder. */
export const APP_FILES = { server: 'server.mjs', profile: 'profile.json', playbook: 'PLAYBOOK.md' } as const

/** The Windows window backend: UI Automation in PowerShell. The request arrives as JSON in `HDC_REQ`. */
export const WINDOWS_UI = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms, System.Drawing
if (-not ('HdcInput' -as [type])) {
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class HdcInput {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, UIntPtr e);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint f);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  public static void Click(int x, int y, int button, int count) {
    SetCursorPos(x, y);
    uint down = button == 2 ? 0x0008u : 0x0002u, up = button == 2 ? 0x0010u : 0x0004u;
    for (int i = 0; i < count; i++) { mouse_event(down, 0, 0, 0, UIntPtr.Zero); mouse_event(up, 0, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(60); }
  }
}
'@
}
$req = $env:HDC_REQ | ConvertFrom-Json
$A = [Windows.Automation.AutomationElement]
function Out-Json($value) { $value | ConvertTo-Json -Compress -Depth 6; exit 0 }
function Fail($message) { [ordered]@{ error = $message } | ConvertTo-Json -Compress; exit 0 }
function Get-AppPids {
  $ids = @()
  foreach ($p in Get-Process) {
    $path = $null; try { $path = $p.Path } catch {}
    if (($path -and $req.exe -and $path -ieq $req.exe) -or ($req.names -contains $p.ProcessName.ToLower())) { $ids += $p.Id }
  }
  $ids
}
function Get-AppWindows {
  $pids = @(Get-AppPids)
  $root = $A::RootElement
  $found = @()
  foreach ($w in $root.FindAll([Windows.Automation.TreeScope]::Children, [Windows.Automation.Condition]::TrueCondition)) {
    $owner = $w.Current.ProcessId
    $mine = $pids -contains $owner
    if (-not $mine -and $w.Current.ClassName -eq 'ApplicationFrameWindow') {
      foreach ($c in $w.FindAll([Windows.Automation.TreeScope]::Children, [Windows.Automation.Condition]::TrueCondition)) { if ($pids -contains $c.Current.ProcessId) { $mine = $true; $owner = $c.Current.ProcessId } }
    }
    if ($mine) { $found += [pscustomobject]@{ element = $w; pid = $owner } }
  }
  $found
}
function Describe-Window($entry) {
  $w = $entry.element; $r = $w.Current.BoundingRectangle; $h = [IntPtr]$w.Current.NativeWindowHandle
  [ordered]@{ handle = $w.Current.NativeWindowHandle; title = $w.Current.Name; pid = $entry.pid; x = [int]$r.X; y = [int]$r.Y; width = [int]$r.Width; height = [int]$r.Height; focused = ($h -eq [HdcInput]::GetForegroundWindow()); minimized = [HdcInput]::IsIconic($h) }
}
function Pick-Window {
  $all = @(Get-AppWindows)
  if ($all.Count -eq 0) { Fail 'The app has no open window. Start it with the launch tool first.' }
  if ($req.window) {
    $want = [string]$req.window
    foreach ($e in $all) { if ([string]$e.element.Current.NativeWindowHandle -eq $want) { return $e } }
    foreach ($e in $all) { if ($e.element.Current.Name -like "*$want*") { return $e } }
    Fail ("No window of the app matches '" + $want + "'. Its windows: " + (($all | ForEach-Object { $_.element.Current.Name }) -join ' | '))
  }
  foreach ($e in $all) { if ([IntPtr]$e.element.Current.NativeWindowHandle -eq [HdcInput]::GetForegroundWindow()) { return $e } }
  $all[0]
}
function Front($e) {
  $h = [IntPtr]$e.element.Current.NativeWindowHandle
  if ([HdcInput]::IsIconic($h)) { [void][HdcInput]::ShowWindow($h, 9) }
  [void][HdcInput]::SetForegroundWindow($h); Start-Sleep -Milliseconds 150
}
function Node-Line($el, $index, $depth) {
  $c = $el.Current
  $role = $c.ControlType.ProgrammaticName -replace '^ControlType\.', ''
  $parts = @(('[' + $index + ']'), ('  ' * $depth) + $role)
  if ($c.Name) { $parts += ('"' + ($c.Name -replace '\s+', ' ').Substring(0, [Math]::Min(80, $c.Name.Length)) + '"') }
  if ($c.AutomationId) { $parts += ('id=' + $c.AutomationId) }
  $p = $null
  if ($el.TryGetCurrentPattern([Windows.Automation.ValuePattern]::Pattern, [ref]$p)) { $v = [string]$p.Current.Value; if ($v) { $parts += ('value="' + $v.Substring(0, [Math]::Min(60, $v.Length)) + '"') } }
  if ($el.TryGetCurrentPattern([Windows.Automation.TogglePattern]::Pattern, [ref]$p)) { $parts += ('toggle=' + $p.Current.ToggleState) }
  if ($el.TryGetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$p)) { $parts += ('expand=' + $p.Current.ExpandCollapseState) }
  if ($el.TryGetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern, [ref]$p)) { if ($p.Current.IsSelected) { $parts += 'selected' } }
  if (-not $c.IsEnabled) { $parts += 'disabled' }
  if ($c.HasKeyboardFocus) { $parts += 'focused' }
  $r = $c.BoundingRectangle
  if (-not $r.IsEmpty -and -not $c.IsOffscreen) { $parts += ('at ' + [int]($r.X + $r.Width / 2) + ',' + [int]($r.Y + $r.Height / 2)) } elseif ($c.IsOffscreen) { $parts += 'offscreen' }
  $parts -join ' '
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
    $kids = @(); $k = $walker.GetFirstChild($el)
    while ($k -ne $null -and $kids.Count -lt 400) { $kids += $k; $k = $walker.GetNextSibling($k) }
    for ($i = $kids.Count - 1; $i -ge 0; $i--) { $stack.Push(@($kids[$i], ($d + 1))) }
  }
  $nodes
}
function Find-Target($e) {
  $nodes = Walk $e.element ([int]$req.depth) ([int]$req.max)
  if ($req.index -ne $null) {
    $i = [int]$req.index
    if ($i -lt 0 -or $i -ge $nodes.Count) { Fail ('No control [' + $i + ']; read the window again with ui_tree.') }
    return $nodes[$i][0]
  }
  $name = [string]$req.name; $role = [string]$req.role
  $best = $null; $score = 0
  foreach ($n in $nodes) {
    $c = $n[0].Current; $r = $c.ControlType.ProgrammaticName -replace '^ControlType\.', ''
    if ($role -and $r -notlike "*$role*") { continue }
    $s = 0
    if ($c.Name -ieq $name) { $s = 3 } elseif (($c.Name -replace '&', '') -ieq $name) { $s = 2 } elseif ($name -and $c.Name -like "*$name*") { $s = 1 } elseif ($c.AutomationId -ieq $name) { $s = 2 }
    if ($s -gt $score) { $best = $n[0]; $score = $s }
  }
  if (-not $best) { Fail ("No control named '" + $name + "'" + $(if ($role) { " with role " + $role } else { '' }) + ' in the window. Read it with ui_tree and pass index.') }
  $best
}
function Center($el) { $r = $el.Current.BoundingRectangle; if ($r.IsEmpty) { Fail 'The control has no position on screen; use an accessible action such as invoke instead.' }; @([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2)) }
switch ($req.op) {
  'windows' { Out-Json @{ windows = @(Get-AppWindows | ForEach-Object { Describe-Window $_ }) } }
  'tree' {
    $e = Pick-Window
    $nodes = Walk $e.element ([int]$req.depth) ([int]$req.max)
    $lines = New-Object System.Collections.ArrayList
    for ($i = 0; $i -lt $nodes.Count; $i++) { [void]$lines.Add((Node-Line $nodes[$i][0] $i $nodes[$i][1])) }
    Out-Json @{ window = (Describe-Window $e); lines = @($lines); truncated = ($nodes.Count -ge [int]$req.max) }
  }
  'act' {
    $e = Pick-Window
    $el = Find-Target $e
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
        if ($el.TryGetCurrentPattern([Windows.Automation.ValuePattern]::Pattern, [ref]$p) -and -not $p.Current.IsReadOnly) { $p.SetValue([string]$req.value) }
        else { Front $e; $el.SetFocus(); [Windows.Forms.SendKeys]::SendWait('^a'); Set-Clipboard -Value ([string]$req.value); [Windows.Forms.SendKeys]::SendWait('^v'); $done = 'set_value (typed)' }
      }
      'focus' { $el.SetFocus() }
      'click' { Front $e; $xy = Center $el; [HdcInput]::Click($xy[0], $xy[1], 1, 1) }
      'double_click' { Front $e; $xy = Center $el; [HdcInput]::Click($xy[0], $xy[1], 1, 2) }
      'right_click' { Front $e; $xy = Center $el; [HdcInput]::Click($xy[0], $xy[1], 2, 1) }
      default { Fail ('Unknown action ' + $action) }
    }
    Start-Sleep -Milliseconds 250
    $line = ''; try { $line = Node-Line $el 0 0 } catch { $line = '(the control is gone)' }
    Out-Json @{ done = $done; control = $line }
  }
  'keys' {
    $e = Pick-Window; Front $e
    if ($req.paste) { Set-Clipboard -Value ([string]$req.text); [Windows.Forms.SendKeys]::SendWait('^v') } else { [Windows.Forms.SendKeys]::SendWait([string]$req.sendkeys) }
    Out-Json @{ done = 'sent'; window = (Describe-Window $e) }
  }
  'close' {
    $closed = @()
    foreach ($id in @($req.pids)) {
      $p = Get-Process -Id $id
      if (-not $p) { continue }
      if ($req.force) { Stop-Process -Id $id -Force; $closed += $id }
      else {
        # A packaged app's window belongs to ApplicationFrameHost; closing it through UI Automation reaches the app.
        $done = $false
        foreach ($e in @(Get-AppWindows)) {
          if ($e.pid -ne $id) { continue }
          $p2 = $null
          if ($e.element.TryGetCurrentPattern([Windows.Automation.WindowPattern]::Pattern, [ref]$p2)) { $p2.Close(); $done = $true }
        }
        if (-not $done -and $p.MainWindowHandle -ne 0) { [void]$p.CloseMainWindow(); $done = $true }
        if ($done) { $closed += $id }
      }
    }
    Out-Json @{ closed = $closed }
  }
  'screenshot' {
    $e = Pick-Window; $h = [IntPtr]$e.element.Current.NativeWindowHandle
    $rect = New-Object HdcInput+RECT; [void][HdcInput]::GetWindowRect($h, [ref]$rect)
    $w = $rect.Right - $rect.Left; $hgt = $rect.Bottom - $rect.Top
    if ($w -le 0 -or $hgt -le 0) { Fail 'The window has no size (it may be minimized).' }
    $bmp = New-Object System.Drawing.Bitmap $w, $hgt; $g = [System.Drawing.Graphics]::FromImage($bmp); $dc = $g.GetHdc()
    [void][HdcInput]::PrintWindow($h, $dc, 2); $g.ReleaseHdc($dc); $g.Dispose()
    $ms = New-Object System.IO.MemoryStream; $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
    Out-Json @{ png = [Convert]::ToBase64String($ms.ToArray()); window = (Describe-Window $e) }
  }
  default { Fail ('Unknown operation ' + $req.op) }
}
`

/** The Linux window backend: AT-SPI through Python's GObject bindings. The request arrives as JSON in `HDC_REQ`. */
export const LINUX_UI = String.raw`
import json, os, sys, time
req = json.loads(os.environ['HDC_REQ'])
def out(value):
    print(json.dumps(value)); sys.exit(0)
try:
    import gi
    gi.require_version('Atspi', '2.0')
    from gi.repository import Atspi
except Exception as error:
    out({'error': 'AT-SPI is not available: %s. Install python3-gi and gir1.2-atspi-2.0.' % error})
pids = set(req.get('pids') or [])
names = set(n.lower() for n in (req.get('names') or []))
WINDOW_ROLES = ('frame', 'window', 'dialog', 'alert', 'file chooser')
def apps():
    desktop = Atspi.get_desktop(0)
    for i in range(desktop.get_child_count()):
        a = desktop.get_child_at_index(i)
        if a is None: continue
        try:
            if a.get_process_id() in pids or (a.get_name() or '').lower() in names: yield a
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
        e = node.get_extents(Atspi.CoordType.SCREEN)
        return e.x, e.y, e.width, e.height
    except Exception: return 0, 0, 0, 0
def windows():
    found = []
    for a in apps():
        for i in range(a.get_child_count()):
            w = a.get_child_at_index(i)
            if w is None: continue
            try: role = w.get_role_name()
            except Exception: continue
            if role in WINDOW_ROLES: found.append((w, a))
    return found
def describe(w, a):
    x, y, width, height = extents(w)
    st = states(w)
    return {'title': w.get_name() or '', 'role': w.get_role_name(), 'pid': a.get_process_id(), 'x': x, 'y': y, 'width': width, 'height': height, 'focused': 'active' in st}
def pick():
    all_windows = windows()
    if not all_windows: out({'error': 'The app has no open window. Start it with the launch tool first.'})
    want = req.get('window')
    if want:
        for w, a in all_windows:
            if str(want).lower() in (w.get_name() or '').lower(): return w, a
        out({'error': "No window of the app matches '%s'. Its windows: %s" % (want, ' | '.join(w.get_name() or '' for w, _ in all_windows))})
    for w, a in all_windows:
        if 'active' in states(w): return w, a
    return all_windows[0]
def value_of(node):
    try:
        text = node.get_text_iface()
        if text is not None:
            n = text.get_character_count()
            if n: return text.get_text(0, min(n, 60))
    except Exception: pass
    try:
        v = node.get_value_iface()
        if v is not None: return str(v.get_current_value())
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
# Under Wayland a window cannot know where it is on screen (GTK 4 reports 0,0), so its controls' positions are
# relative to the window and must not be offered as screen points.
RELATIVE = [False]
def mark_relative(w):
    x, y, width, height = extents(w)
    RELATIVE[0] = bool(os.environ.get('WAYLAND_DISPLAY')) and x == 0 and y == 0
def line(node, index, depth):
    try: role = node.get_role_name()
    except Exception: role = '?'
    parts = ['[%d]' % index, '  ' * depth + role]
    name = (node.get_name() or '').replace('\n', ' ')
    if name: parts.append('"%s"' % name[:80])
    value = value_of(node)
    if value and value != name: parts.append('value="%s"' % value.replace('\n', ' ')[:60])
    parts.extend(states(node))
    x, y, width, height = extents(node)
    if width > 0 and height > 0 and not RELATIVE[0]: parts.append('at %d,%d' % (x + width // 2, y + height // 2))
    return ' '.join(parts)
def target(w):
    nodes = walk(w, int(req.get('depth') or 25), int(req.get('max') or 400))
    if req.get('index') is not None:
        i = int(req['index'])
        if i < 0 or i >= len(nodes): out({'error': 'No control [%d]; read the window again with ui_tree.' % i})
        return nodes[i][0]
    name = (req.get('name') or '').lower(); role = (req.get('role') or '').lower()
    best, score = None, 0
    for node, _ in nodes:
        try: n = (node.get_name() or '').lower(); r = node.get_role_name()
        except Exception: continue
        if role and role not in r: continue
        s = 3 if n == name else (2 if n.replace('_', '') == name else (1 if name and name in n else 0))
        if s > score: best, score = node, s
    if best is None: out({'error': "No control named '%s' in the window. Read it with ui_tree and pass index." % req.get('name')})
    return best
def do_action(node, wanted):
    try: action = node.get_action_iface()
    except Exception: action = None
    if action is None: return False
    for i in range(action.get_n_actions()):
        if action.get_action_name(i) in wanted:
            action.do_action(i); return True
    if action.get_n_actions() > 0 and 'any' in wanted:
        action.do_action(0); return True
    return False
def click(node, button, count):
    x, y, width, height = extents(node)
    if width <= 0: out({'error': 'The control has no position on screen; use invoke instead.'})
    if RELATIVE[0]: out({'error': 'This window does not know its position on screen (a Wayland window), so it cannot be clicked by position; use invoke, set_value, focus or keys.'})
    kind = {1: 'b1c', 3: 'b3c'}.get(button, 'b1c') if count == 1 else 'b1d'
    Atspi.generate_mouse_event(x + width // 2, y + height // 2, kind)
KEYSYMS = {'enter': 0xff0d, 'return': 0xff0d, 'tab': 0xff09, 'escape': 0xff1b, 'esc': 0xff1b, 'backspace': 0xff08, 'delete': 0xffff, 'del': 0xffff, 'home': 0xff50, 'end': 0xff57, 'pageup': 0xff55, 'pagedown': 0xff56, 'left': 0xff51, 'up': 0xff52, 'right': 0xff53, 'down': 0xff54, 'space': 0x20, 'insert': 0xff63, 'ctrl': 0xffe3, 'control': 0xffe3, 'shift': 0xffe1, 'alt': 0xffe9, 'super': 0xffeb, 'win': 0xffeb, 'meta': 0xffeb}
for n in range(1, 13): KEYSYMS['f%d' % n] = 0xffbd + n
def keysym(name):
    name = name.lower()
    if name in KEYSYMS: return KEYSYMS[name]
    if len(name) == 1: return ord(name)
    out({'error': 'Unknown key %s' % name})
def send_keys(spec):
    for chord in spec.split():
        parts = [keysym(p) for p in chord.split('+') if p]
        mods, key = parts[:-1], parts[-1]
        for m in mods: Atspi.generate_keyboard_event(m, None, Atspi.KeySynthType.SYM | Atspi.KeySynthType.PRESS)
        Atspi.generate_keyboard_event(key, None, Atspi.KeySynthType.SYM | Atspi.KeySynthType.PRESSRELEASE)
        for m in reversed(mods): Atspi.generate_keyboard_event(m, None, Atspi.KeySynthType.SYM | Atspi.KeySynthType.RELEASE)
        time.sleep(0.05)
op = req.get('op')
if op == 'windows':
    out({'windows': [describe(w, a) for w, a in windows()]})
if op == 'tree':
    w, a = pick()
    mark_relative(w)
    nodes = walk(w, int(req.get('depth') or 25), int(req.get('max') or 400))
    out({'window': describe(w, a), 'lines': [line(n, i, d) for i, (n, d) in enumerate(nodes)], 'truncated': len(nodes) >= int(req.get('max') or 400)})
if op == 'act':
    w, a = pick()
    mark_relative(w)
    node = target(w)
    action = req.get('action'); done = action
    if action == 'invoke':
        if not do_action(node, ('click', 'press', 'activate', 'jump', 'toggle', 'any')): click(node, 1, 1); done = 'click (no accessible action)'
    elif action in ('toggle', 'select', 'expand', 'collapse'):
        names_for = {'toggle': ('toggle', 'click', 'press', 'activate'), 'select': ('select', 'click', 'activate', 'press'), 'expand': ('expand or contract', 'expand', 'activate', 'click'), 'collapse': ('expand or contract', 'collapse', 'activate', 'click')}
        if not do_action(node, names_for[action]): out({'error': 'The control has no %s action.' % action})
    elif action == 'set_value':
        value = str(req.get('value') or '')
        try: editable = node.get_editable_text_iface()
        except Exception: editable = None
        if editable is not None: editable.set_text_contents(value)
        else:
            try: node.get_value_iface().set_current_value(float(value))
            except Exception: out({'error': 'The control takes no value.'})
    elif action == 'focus':
        try: node.get_component_iface().grab_focus()
        except Exception: out({'error': 'The control cannot take focus.'})
    elif action == 'click': click(node, 1, 1)
    elif action == 'double_click': click(node, 1, 2)
    elif action == 'right_click': click(node, 3, 1)
    else: out({'error': 'Unknown action %s' % action})
    time.sleep(0.25)
    try: shown = line(node, 0, 0)
    except Exception: shown = '(the control is gone)'
    out({'done': done, 'control': shown})
if op == 'keys':
    w, a = pick()
    try: w.get_component_iface().grab_focus()
    except Exception: pass
    if req.get('text') is not None and req.get('paste') is not None:
        Atspi.generate_keyboard_event(0, req['text'], Atspi.KeySynthType.STRING)
    else:
        send_keys(req.get('keys') or '')
    out({'done': 'sent', 'window': describe(w, a)})
out({'error': 'Unknown operation %s' % op})
`

/**
 * The server's source. It reads `profile.json` beside it, speaks MCP over standard input and output (one JSON-RPC
 * message per line), and offers the tools the profile supports.
 */
export const APP_SERVER_SOURCE = String.raw`// Hack Dev Code App Control MCP server. Generated: do not edit; reconnecting the app writes it again.
import { spawn } from 'node:child_process'
import { readFileSync, existsSync, appendFileSync, writeFileSync, readdirSync } from 'node:fs'
import { dirname, join, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'

const HERE = dirname(fileURLToPath(import.meta.url))
const PROFILE = JSON.parse(readFileSync(join(HERE, 'profile.json'), 'utf8'))
const UI = JSON.parse(readFileSync(join(HERE, 'ui.json'), 'utf8'))
const WIN = process.platform === 'win32'
const APP = PROFILE.app
const EXE = APP.executable
const MAX_TEXT = 40000
const PLAYBOOK = join(HERE, 'PLAYBOOK.md')
/** Processes launch started in this session: the only ones close touches without a pid or all. */
const LAUNCHED = new Set()

function clip(text, max) {
  if (text.length <= max) return text
  return text.slice(0, max) + '\n[... ' + (text.length - max) + ' more characters cut; narrow the command to see them]'
}

function quoteForCmd(arg) {
  return /^[\w.:\\/=-]+$/.test(arg) ? arg : '"' + arg.replace(/"/g, '""') + '"'
}

function stopTree(pid) {
  if (pid === undefined) return
  if (WIN) { spawn('taskkill', ['/T', '/F', '/PID', String(pid)], { windowsHide: true, stdio: 'ignore' }).on('error', () => {}); return }
  try { process.kill(-pid, 'SIGKILL') } catch { try { process.kill(pid, 'SIGKILL') } catch {} }
}

function run(argv, options) {
  options = options || {}
  return new Promise((resolve) => {
    const started = Date.now()
    const command = argv[0]
    const args = argv.slice(1)
    const script = WIN && /\.(cmd|bat)$/i.test(command)
    const spawnOptions = { cwd: options.cwd, env: options.env || process.env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }
    let child
    try {
      child = script
        ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', '"' + [command].concat(args).map(quoteForCmd).join(' ') + '"'], Object.assign(spawnOptions, { windowsVerbatimArguments: true }))
        : spawn(command, args, Object.assign(spawnOptions, { detached: !WIN }))
    } catch (error) {
      resolve({ stdout: '', stderr: String(error && error.message || error), code: null, timedOut: false, ms: 0 })
      return
    }
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let done = false
    const finish = (code) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve({ stdout, stderr, code, timedOut, ms: Date.now() - started })
    }
    const timer = setTimeout(() => { timedOut = true; stopTree(child.pid); setTimeout(() => finish(null), 1000) }, options.timeoutMs || 60000)
    child.stdout.setEncoding('utf8').on('data', (chunk) => { if (stdout.length < 4 * MAX_TEXT) stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', (chunk) => { if (stderr.length < 4 * MAX_TEXT) stderr += chunk })
    child.on('error', (error) => { stderr += error.message; finish(null) })
    child.on('close', (code) => finish(code))
    child.stdin.on('error', () => {})
    child.stdin.end(options.input || '')
  })
}

function exeNames() {
  const names = []
  if (EXE) names.push(basename(EXE).replace(/\.exe$/i, '').toLowerCase())
  for (const cli of PROFILE.clis) names.push(basename(cli.command[0]).replace(/\.(exe|cmd|bat|com)$/i, '').toLowerCase())
  return Array.from(new Set(names))
}

function linuxPids() {
  const pids = []
  const names = exeNames()
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue
    try {
      const argv = readFileSync('/proc/' + name + '/cmdline', 'utf8').split('\0')
      const program = argv[0] || ''
      if ((EXE && (program === EXE || argv[1] === EXE)) || names.includes(basename(program).toLowerCase())) pids.push(Number(name))
    } catch {}
  }
  if (APP.kind === 'flatpak' && APP.packageId) {
    for (const name of readdirSync('/proc')) {
      if (!/^\d+$/.test(name)) continue
      try { if (readFileSync('/proc/' + name + '/cmdline', 'utf8').includes(APP.packageId)) pids.push(Number(name)) } catch {}
    }
  }
  return Array.from(new Set(pids)).filter(pid => pid !== process.pid)
}

async function ui(request, timeoutMs) {
  const payload = Object.assign({ exe: EXE || '', names: exeNames(), depth: 25, max: 400 }, request)
  let result
  if (WIN) {
    result = await run(['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(UI.windows, 'utf16le').toString('base64')], {
      timeoutMs: timeoutMs || 45000, env: Object.assign({}, process.env, { HDC_REQ: JSON.stringify(payload) }),
    })
  } else {
    payload.pids = linuxPids()
    result = await run(['python3', '-c', UI.linux], { timeoutMs: timeoutMs || 45000, env: Object.assign({}, process.env, { HDC_REQ: JSON.stringify(payload) }) })
  }
  const text = result.stdout.trim().split('\n').filter(line => line.startsWith('{')).pop()
  if (!text) throw new Error('The window backend gave no answer' + (result.timedOut ? ' in time' : '') + ': ' + clip((result.stderr || result.stdout).trim(), 1500))
  const answer = JSON.parse(text)
  if (answer.error) throw new Error(answer.error)
  return answer
}

function cliOf(name) {
  if (PROFILE.clis.length === 0) {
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
  const parts = ['$ ' + argv.join(' '), 'exit code: ' + (result.timedOut ? 'stopped at the time limit' : result.code) + ' (' + result.ms + ' ms)']
  if (result.stdout.trim()) parts.push('stdout:\n' + clip(result.stdout.replace(/\s+$/, ''), MAX_TEXT))
  if (result.stderr.trim()) parts.push('stderr:\n' + clip(result.stderr.replace(/\s+$/, ''), MAX_TEXT / 2))
  return parts.join('\n')
}

async function waitForWindow(seconds) {
  const deadline = Date.now() + seconds * 1000
  let last = []
  while (Date.now() < deadline) {
    try { last = (await ui({ op: 'windows' }, 30000)).windows } catch { last = [] }
    if (last.length > 0) return last
    await new Promise(resolve => setTimeout(resolve, 700))
  }
  return last
}

function sendKeysFor(spec) {
  const special = { enter: '{ENTER}', return: '{ENTER}', tab: '{TAB}', escape: '{ESC}', esc: '{ESC}', backspace: '{BACKSPACE}', delete: '{DELETE}', del: '{DELETE}', home: '{HOME}', end: '{END}', pageup: '{PGUP}', pagedown: '{PGDN}', left: '{LEFT}', right: '{RIGHT}', up: '{UP}', down: '{DOWN}', space: ' ', insert: '{INSERT}' }
  for (let n = 1; n <= 12; n++) special['f' + n] = '{F' + n + '}'
  return spec.split(/\s+/).filter(Boolean).map((chord) => {
    const parts = chord.toLowerCase().split('+')
    const key = parts.pop()
    let prefix = ''
    for (const mod of parts) prefix += mod === 'ctrl' || mod === 'control' ? '^' : mod === 'alt' ? '%' : mod === 'shift' ? '+' : ''
    const body = special[key] || (key.length === 1 ? ('+^%~(){}[]'.includes(key) ? '{' + key + '}' : key) : '{' + key.toUpperCase() + '}')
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
  if (existsSync(PLAYBOOK)) lines.push('', '## Playbook', readFileSync(PLAYBOOK, 'utf8').slice(0, 20000))
  return lines.join('\n')
}

const windowParam = { type: 'string', description: 'Which window: part of its title or its handle from windows. Default: the focused window of the app, else its first one.' }
const TOOLS = []
const HANDLERS = {}
function tool(name, description, properties, required, handler) {
  TOOLS.push({ name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false } })
  HANDLERS[name] = handler
}

tool('info', 'Everything known about ' + PROFILE.name + ': its command line (commands and options), automation interfaces, file types, settings folders, window map, notes and the playbook of what worked before. Read it first.', {}, [], async () => infoText())

tool('cli', 'Run ' + PROFILE.name + '\'s command line with arguments (no shell: pass each argument separately) and get its output and exit code. Prefer this over the window tools whenever the task can be done from the command line. ' + (PROFILE.clis.length ? 'Available: ' + commandsList() + '.' : 'This app answered no --help; arguments go to its program.'), {
  args: { type: 'array', items: { type: 'string' }, description: 'Arguments after the program, such as ["status", "--short"].' },
  cli: { type: 'string', description: 'Which command line, by label, when the app has several (see info). Default: the first.' },
  cwd: { type: 'string', description: 'Working folder.' },
  stdin: { type: 'string', description: 'Text sent to its standard input.' },
  timeout_ms: { type: 'number', description: 'Time limit, default 120000, at most 1800000.' },
}, ['args'], async (input) => {
  const cli = cliOf(input.cli)
  const argv = cli.command.concat(input.args || [])
  const result = await run(argv, { cwd: input.cwd, input: input.stdin, timeoutMs: Math.min(Math.max(Number(input.timeout_ms) || 120000, 1000), 1800000) })
  return { text: formatRun(result, argv), isError: result.code !== 0 }
})

tool('help', 'Read the live help of ' + PROFILE.name + '\'s command line or of one of its subcommands, such as ["commit"].', {
  command: { type: 'array', items: { type: 'string' }, description: 'Subcommand path; empty for the top level.' },
  cli: { type: 'string', description: 'Which command line, by label.' },
}, [], async (input) => {
  const cli = cliOf(input.cli)
  const sub = input.command || []
  // For a subcommand the short usage comes first: some tools (git on Windows) answer --help by opening a browser.
  const flags = sub.length > 0 ? Array.from(new Set(['-h', cli.helpFlag || '--help'])) : [cli.helpFlag || '--help']
  let last
  for (const flag of flags) {
    const argv = cli.command.concat(sub, [flag])
    const result = await run(argv, { timeoutMs: 20000 })
    last = formatRun(result, argv)
    if ((result.stdout + result.stderr).split('\n').filter(line => line.trim()).length >= 2) return last
  }
  return last
})

tool('launch', 'Start ' + PROFILE.name + ', optionally with arguments or a file to open, and wait for its window. Use when the task needs its windows; the command line runs without starting it.', {
  args: { type: 'array', items: { type: 'string' }, description: 'Extra arguments, such as a file path or a switch.' },
  wait_seconds: { type: 'number', description: 'How long to wait for a window, default 20; 0 does not wait.' },
}, [], async (input) => {
  const argv = APP.launch.concat(input.args || [])
  let before = []
  try { before = (await ui({ op: 'windows' }, 30000)).windows.map(w => w.pid) } catch {}
  const child = spawn(argv[0], argv.slice(1), { detached: true, stdio: 'ignore', windowsHide: false })
  child.on('error', () => {})
  child.unref()
  if (child.pid !== undefined && APP.kind !== 'store') LAUNCHED.add(child.pid)
  const wait = input.wait_seconds === undefined ? 20 : Number(input.wait_seconds)
  if (wait <= 0) return 'Started: ' + argv.join(' ')
  const deadline = Date.now() + wait * 1000
  let windows = []
  while (Date.now() < deadline) {
    try { windows = (await ui({ op: 'windows' }, 30000)).windows } catch { windows = [] }
    // An app that was already open may show the new document in its existing window, so any window counts.
    if (windows.some(w => !before.includes(w.pid)) || (windows.length > 0 && before.length > 0)) break
    await new Promise(resolve => setTimeout(resolve, 700))
  }
  for (const w of windows) if (!before.includes(w.pid)) LAUNCHED.add(w.pid)
  if (windows.length === 0) return 'Started ' + argv.join(' ') + ', but no window of the app appeared within ' + wait + ' s. It may still be loading (call windows), run in the background, or show its window under another process.'
  return 'Started. Windows:\n' + windows.map(w => '- "' + w.title + '" (pid ' + w.pid + (w.handle ? ', handle ' + w.handle : '') + ')' + (w.focused ? ' focused' : '') + (before.includes(w.pid) ? ' (was already open)' : '')).join('\n')
})

tool('windows', 'List the open windows of ' + PROFILE.name + ' with their titles, handles, positions and which one is focused.', {}, [], async () => {
  const answer = await ui({ op: 'windows' })
  if (answer.windows.length === 0) return 'No window of the app is open. Start it with launch.'
  return answer.windows.map(w => '- "' + w.title + '" pid ' + w.pid + (w.handle ? ' handle ' + w.handle : '') + ' at ' + w.x + ',' + w.y + ' size ' + w.width + 'x' + w.height + (w.focused ? ' focused' : '') + (w.minimized ? ' minimized' : '')).join('\n')
})

tool('ui_tree', 'Read one window of ' + PROFILE.name + ' as numbered accessible controls: [n] role "name" value, states and screen centre. Act on them with ui_act by index. Read again after anything changes the window: the numbers follow the window as it is now.', {
  window: windowParam,
  depth: { type: 'number', description: 'How deep to read, default 25 (the read stops at max controls).' },
  max: { type: 'number', description: 'Most controls to list, default 400.' },
}, [], async (input) => {
  const answer = await ui({ op: 'tree', window: input.window, depth: input.depth || 25, max: input.max || 400 })
  return 'Window "' + answer.window.title + '":\n' + answer.lines.join('\n') + (answer.truncated ? '\n[more controls exist; raise max or depth]' : '')
})

tool('ui_act', 'Operate one control of a ' + PROFILE.name + ' window, found by index from ui_tree (same window, depth and max) or by name and role. invoke presses buttons and menu items through accessibility; click, double_click and right_click use the real mouse at its centre; set_value replaces the text of a field; toggle, expand, collapse, select and focus do what they say.', {
  action: { type: 'string', enum: ['invoke', 'click', 'double_click', 'right_click', 'toggle', 'expand', 'collapse', 'select', 'set_value', 'focus'], description: 'What to do.' },
  index: { type: 'number', description: 'The control number from ui_tree.' },
  name: { type: 'string', description: 'Or: the control\'s visible name.' },
  role: { type: 'string', description: 'With name: its role, such as Button or MenuItem.' },
  value: { type: 'string', description: 'For set_value: the new text.' },
  window: windowParam,
  depth: { type: 'number', description: 'The depth used for ui_tree, when it was not the default.' },
  max: { type: 'number', description: 'The max used for ui_tree, when it was not the default.' },
}, ['action'], async (input) => {
  if (input.index === undefined && !input.name) throw new Error('Pass index from ui_tree, or name.')
  const answer = await ui({ op: 'act', action: input.action, index: input.index, name: input.name, role: input.role, value: input.value, window: input.window, depth: input.depth || 25, max: input.max || 400 })
  return 'Done: ' + answer.done + '. The control now: ' + answer.control
})

tool('keys', 'Press keys in a ' + PROFILE.name + ' window: chords separated by spaces, such as "ctrl+s", "alt+f4" or "ctrl+shift+n tab enter".', {
  keys: { type: 'string', description: 'The chords.' },
  window: windowParam,
}, ['keys'], async (input) => {
  const answer = WIN ? await ui({ op: 'keys', sendkeys: sendKeysFor(input.keys), window: input.window }) : await ui({ op: 'keys', keys: input.keys, window: input.window })
  return 'Pressed ' + input.keys + ' in "' + answer.window.title + '".'
})

tool('type', 'Type text into the focused control of a ' + PROFILE.name + ' window (a newline presses Enter). Focus the field first with ui_act focus or click.', {
  text: { type: 'string', description: 'The text.' },
  paste: { type: 'boolean', description: 'Paste through the clipboard instead of typing; default for text over 200 characters.' },
  window: windowParam,
}, ['text'], async (input) => {
  const paste = input.paste === undefined ? input.text.length > 200 : Boolean(input.paste)
  const answer = WIN
    ? await ui({ op: 'keys', paste, text: input.text, sendkeys: escapeSendKeys(input.text), window: input.window })
    : await ui({ op: 'keys', paste: true, text: input.text, window: input.window })
  return 'Typed ' + input.text.length + ' characters into "' + answer.window.title + '".'
})

tool('screenshot', 'Capture one ' + PROFILE.name + ' window as an image. Read ui_tree first: it is cheaper and gives exact controls; use the image when layout, colours or pictures matter.', {
  window: windowParam,
}, [], async (input) => {
  if (!WIN) {
    const windows = (await ui({ op: 'windows' })).windows
    const pid = windows[0] && windows[0].pid
    const ids = pid ? (await run(['xdotool', 'search', '--pid', String(pid)], { timeoutMs: 5000 })).stdout.trim().split('\n').filter(Boolean) : []
    if (ids.length === 0) throw new Error('This desktop does not let a program capture one window (no xdotool window for it); use the desktop_screenshot tool instead.')
    const shot = await run(['sh', '-c', 'import -window ' + ids[ids.length - 1] + ' png:- | base64 -w0'], { timeoutMs: 15000 })
    if (!shot.stdout.trim()) throw new Error('The window could not be captured: ' + clip(shot.stderr, 500))
    return { content: [{ type: 'image', data: shot.stdout.trim(), mimeType: 'image/png' }] }
  }
  const answer = await ui({ op: 'screenshot', window: input.window })
  return { content: [{ type: 'image', data: answer.png, mimeType: 'image/png' }, { type: 'text', text: 'Window "' + answer.window.title + '" at ' + answer.window.x + ',' + answer.window.y + ' (' + answer.window.width + 'x' + answer.window.height + ').' }] }
})

tool('close', 'Close ' + PROFILE.name + ': ask its windows to close (it may then ask to save, which you answer with ui_tree and ui_act), or with force stop its processes without saving. By default it closes only what launch started in this session; instances the person opened themselves are closed only by pid or with all.', {
  pid: { type: 'number', description: 'Close this process (see windows).' },
  all: { type: 'boolean', description: 'Close every running instance, including ones the person opened. Only when they asked for it.' },
  force: { type: 'boolean', description: 'Stop the processes at once, losing unsaved work. Only when the person agreed or the app is stuck.' },
}, [], async (input) => {
  let running = []
  if (WIN) { try { running = (await ui({ op: 'windows' }, 30000)).windows.map(w => w.pid) } catch {} } else running = linuxPids()
  const pids = input.pid !== undefined ? [Number(input.pid)] : input.all ? Array.from(new Set(running)) : Array.from(LAUNCHED).filter(pid => running.includes(pid))
  if (pids.length === 0) {
    return running.length === 0
      ? 'The app has no open window.'
      : 'Nothing was closed: the open instances (pid ' + Array.from(new Set(running)).join(', ') + ') were not started by launch in this session. Pass pid, or all when the person asked to close them.'
  }
  if (WIN) {
    const answer = await ui({ op: 'close', pids, force: Boolean(input.force) })
    for (const pid of answer.closed) LAUNCHED.delete(pid)
    return answer.closed.length ? (input.force ? 'Stopped' : 'Asked to close') + ' process ' + answer.closed.join(', ') + '.' : 'No window of those processes could be closed.'
  }
  if (input.force) {
    for (const pid of pids) { try { process.kill(pid, 'SIGKILL'); LAUNCHED.delete(pid) } catch {} }
    return 'Stopped process ' + pids.join(', ') + '.'
  }
  // Ask each window to close the way its close button does, so the app can save or ask; a signal would lose work.
  const listed = await run(['wmctrl', '-lp'], { timeoutMs: 5000 })
  const windows = listed.code === 0 ? listed.stdout.split('\n').map(line => line.trim().split(/\s+/)).filter(cols => cols.length > 2 && pids.includes(Number(cols[2]))) : []
  for (const cols of windows) await run(['wmctrl', '-i', '-c', cols[0]], { timeoutMs: 5000 })
  if (windows.length > 0) {
    for (const pid of pids) LAUNCHED.delete(pid)
    return 'Asked ' + windows.length + ' window' + (windows.length === 1 ? '' : 's') + ' of process ' + pids.join(', ') + ' to close. If the app asks to save, answer it with ui_tree and ui_act.'
  }
  // Native Wayland windows are invisible to wmctrl; a GTK app quits through the quit action it exports on D-Bus.
  for (const name of await busNamesOf(pids)) {
    const quit = await run(['gdbus', 'call', '--session', '--dest', name, '--object-path', '/' + name.replace(/\./g, '/'), '--method', 'org.gtk.Actions.Activate', 'quit', '[]', '{}'], { timeoutMs: 10000 })
    if (quit.code === 0) {
      for (const pid of pids) LAUNCHED.delete(pid)
      return 'Asked ' + PROFILE.name + ' to quit through its application interface (' + name + '). If it asks to save, answer it with ui_tree and ui_act.'
    }
  }
  // Synthesized keys reach X11 sessions; GNOME on Wayland holds them, so they are not sent there.
  if (!process.env.WAYLAND_DISPLAY) {
    try {
      await ui({ op: 'keys', keys: 'alt+f4' })
      for (const pid of pids) LAUNCHED.delete(pid)
      return 'Pressed Alt+F4 in the app\'s window. If it asks to save, answer it with ui_tree and ui_act.'
    } catch {}
  }
  throw new Error('No window of process ' + pids.join(', ') + ' could be asked to close on this desktop, and the app offers no quit action. Quit it from its own menu (ui_tree, then ui_act on its Quit item), or use force, which loses unsaved work.')
})

/** Session bus names owned by these processes, such as org.gnome.Calculator. */
async function busNamesOf(pids) {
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
    timeout_ms: { type: 'number', description: 'Time limit, default 120000.' },
  }, ['script'], async (input) => {
    const progid = input.progid || PROFILE.com[0]
    const body = '$ErrorActionPreference = "Stop"\n$app = New-Object -ComObject ' + progid + '\ntry {\n' + input.script + '\n} finally { }'
    const result = await run(['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(body, 'utf16le').toString('base64')], { timeoutMs: Number(input.timeout_ms) || 120000 })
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
    const path = input.path || '/' + name.replace(/\./g, '/')
    const argv = input.action === 'introspect'
      ? ['gdbus', 'introspect', '--session', '--dest', name, '--object-path', path]
      : ['gdbus', 'call', '--session', '--dest', name, '--object-path', path, '--method', input.method || ''].concat(input.args || [])
    const result = await run(argv, { timeoutMs: 30000 })
    return { text: formatRun(result, argv), isError: result.code !== 0 }
  })
}

tool('learn', 'Record in ' + PROFILE.name + '\'s playbook how a task is done (the command, the window and controls, what to wait for, pitfalls), so later sessions repeat it without rediscovering it. info shows the playbook.', {
  notes: { type: 'string', description: 'Markdown notes.' },
  replace: { type: 'boolean', description: 'Replace the whole playbook with notes.' },
}, ['notes'], async (input) => {
  const before = existsSync(PLAYBOOK) && !input.replace ? readFileSync(PLAYBOOK, 'utf8').trim() : ''
  const next = before ? before + '\n\n' + input.notes.trim() : input.notes.trim()
  if (next.length > 20000) throw new Error('The playbook would be ' + next.length + ' characters; the limit is 20000. Call learn with replace and a condensed playbook.')
  if (input.replace || !before) writeFileSync(PLAYBOOK, next + '\n')
  else appendFileSync(PLAYBOOK, '\n' + input.notes.trim() + '\n')
  return 'Recorded in the playbook.'
})

const INSTRUCTIONS = [
  'Full control of ' + PROFILE.name + ' (' + APP.kind + (APP.version ? ' ' + APP.version : '') + ').',
  'Work in this order: 1) the cli tool, whenever the task can be done from its command line' + (PROFILE.clis.length ? ' (' + commandsList() + ')' : '') + '; ' +
  '2) ' + (PROFILE.com.length ? 'the com tool (COM: ' + PROFILE.com.slice(0, 5).join(', ') + ')' : PROFILE.dbus.length ? 'the dbus tool (' + PROFILE.dbus.join(', ') + ')' : 'launch arguments and files') + '; ' +
  '3) the window tools only when neither can: launch or windows, then ui_tree, then ui_act, keys and type, reading ui_tree again after each change.',
  'Call info first: it lists every command, option, file type and the playbook. Record what worked with learn.',
].join('\n')

function reply(id, result) { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n') }
function fail(id, code, message) { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\n') }

async function handle(message) {
  const { id, method, params } = message
  if (method === 'initialize') {
    return reply(id, {
      protocolVersion: (params && params.protocolVersion) || '2025-06-18',
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'app-' + PROFILE.id, title: PROFILE.name + ' (App Control)', version: '1.0.0' },
      instructions: INSTRUCTIONS,
    })
  }
  if (method === 'ping') return reply(id, {})
  if (method === 'tools/list') return reply(id, { tools: TOOLS })
  if (method === 'tools/call') {
    const handler = HANDLERS[params && params.name]
    if (!handler) return reply(id, { content: [{ type: 'text', text: 'Unknown tool ' + (params && params.name) }], isError: true })
    try {
      const value = await handler((params && params.arguments) || {})
      if (typeof value === 'string') return reply(id, { content: [{ type: 'text', text: value }] })
      if (value.content) return reply(id, { content: value.content, isError: Boolean(value.isError) })
      return reply(id, { content: [{ type: 'text', text: value.text }], isError: Boolean(value.isError) })
    } catch (error) {
      return reply(id, { content: [{ type: 'text', text: String(error && error.message || error) }], isError: true })
    }
  }
  if (id !== undefined) fail(id, -32601, 'Method not found: ' + method)
}

const lines = createInterface({ input: process.stdin })
lines.on('line', (line) => {
  if (!line.trim()) return
  let message
  try { message = JSON.parse(line) } catch { return fail(null, -32700, 'Parse error') }
  void handle(message)
})
lines.on('close', () => process.exit(0))
`

/**
 * Write an app's server, its window backends and its profile into its folder. Each file is written beside its final
 * name and renamed into place, so a server starting at the same moment never reads half a file.
 * @param dir - the app's folder.
 * @param profile - the app's profile.
 */
export async function writeAppServer(dir: string, profile: AppProfile): Promise<void> {
  await mkdir(dir, { recursive: true })
  const files: [string, string][] = [
    [APP_FILES.server, APP_SERVER_SOURCE],
    ['ui.json', JSON.stringify({ version: APP_SERVER_VERSION, windows: WINDOWS_UI, linux: LINUX_UI })],
    [APP_FILES.profile, `${JSON.stringify(profile, null, 2)}\n`],
  ]
  for (const [name, text] of files) {
    const temporary = join(dir, `.${name}.${String(process.pid)}.tmp`)
    await writeFile(temporary, text)
    await rename(temporary, join(dir, name))
  }
}
