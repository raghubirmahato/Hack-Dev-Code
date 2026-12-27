/**
 * Whole-desktop control with real input, beside the window-targeted Cua Driver tools: every connected display,
 * screen-level pointer, drag and wheel input, real keyboard chords and typing into the foreground window (the
 * Start menu, taskbar, shell shortcuts and apps that ignore posted messages), top-level window management, and
 * opening files, folders, URLs and settings pages.
 * @module @hackdevcode/dsh-computer-use-cua-driver-native/displays
 */

import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, rmSync } from 'node:fs'
import { mkdtemp, readFile, readlink, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@hackdevcode/cordis'
import { createMcpToolDefinition } from '@hackdevcode/dsh-mcp-client'
import { defineTool } from '@hackdevcode/dsh-tools'
import { holdsKey, replaceUnknownKeys, SECRET_PATTERNS } from '@hackdevcode/dsh-llm'
import type { ToolDefinition, ToolExecution } from '@hackdevcode/dsh-tools'
import {
  dateOrder, findField, formFields, isChosen, isoDate, isOn, namesPath, pathBox, shows, tellsDateOrder, wantsOn, type FormField,
} from './fill.ts'
import { parseKeys } from './keys.ts'
import type { Chord } from './keys.ts'
import {
  holdsWhole, formatMatchNote, LINE_BREAK, oneLine, parseControlLines, rankControlMatches, selectControlMatch, stripAccelerators,
} from './match.ts'
import { desktopApps, matchApps, sharedDataDirs, similarApps } from './desktop-apps.ts'
import { menuArea, nameItems, unnamedItems, type NamedItem } from './menu-names.ts'
import type { ControlCandidate, ScoredControlMatch } from './match.ts'
import { elementRoutePlan, reResolveFromRead } from './heal.ts'
import type { ElementRoute } from './heal.ts'
import { guardedBackend } from './blocked-apps.ts'
import type { BlockedApp } from './blocked-apps.ts'
import { assertSafeOpenTarget, namesApp } from './open-target.ts'
import {
  defaultPlaybooksDir, deletePlaybook, listPlaybooks, loadPlaybook,
  PLAYBOOK_MAX_STEPS, savePlaybook, substitutePlaybookSteps, validatePlaybookSteps,
} from './playbook.ts'
import { checkedExpectation, describeExpectation, waitForChange, waitForStable } from './verify.ts'
import { ATSPI_FOCUSED_TEXT, ATSPI_HELPERS, atspiArgs, PORTAL_PROMPT } from './atspi.ts'
import type { AtspiMode } from './atspi.ts'
import { formatSetup, LINUX_PROBE, linuxSetup, parseProbe, WINDOWS_PROBE, windowsSetup } from './setup.ts'
import type { SetupReport } from './setup.ts'
import type { CheckedExpectation, Expectation } from './verify.ts'
import { PowerShellHost } from './powershell.ts'
import type { ScriptRunner } from './powershell.ts'
import { ElevatedInput, opScript } from './elevated.ts'
import type { HelperLauncher, InputOp } from './elevated.ts'
import { CuaDriverError } from './error.ts'
import type { CuaDriverErrorCode } from './error.ts'
import { observeToolActions } from './events.ts'
import {
  gvariantString, parseKdotoolGeometry, parseWindowCalls,
  NO_TEXT_TYPES, PORTAL_SCREENSHOT, TERMINAL_PASTE_KEYS, TERMINALS, TYPED_TERMINALS, WAYLAND_HELPERS, WAYLAND_PASTE,
  WAYLAND_SCREENSHOT, isWaylandSession, parseHyprClients, parseSwayTree, parseWlrRandr,
  ydotoolClickCode, ydotoolHoldArgs, ydotoolKeyArgs, ydotoolMoveArgs,
} from './wayland.ts'
import { GnomeShellDesktop, type ShellWindow } from './gnome-shell.ts'
import {
  WaylandPortalInput,
  type PortalBus,
  type PortalKeyboardMode,
  type PortalRestoreTokenStore,
} from './wayland-portal.ts'

/** One monitor in virtual-desktop pixels; a display left of or above the primary has negative coordinates. */
export interface DisplayInfo {
  /** Zero-based index used by the other display tools. */
  index: number
  /** Platform name of the output, such as `\\.\DISPLAY2` or `HDMI-1`. */
  name: string
  primary: boolean
  x: number
  y: number
  width: number
  height: number
}

/** One top-level window. */
export interface WindowInfo {
  /** Native window handle (HWND on Windows, X11 window id on Linux). */
  handle: number
  pid: number
  /** Process name when the platform reports it. */
  process: string
  title: string
  x: number
  y: number
  width: number
  height: number
  minimized: boolean
  foreground: boolean
  /** The window's app runs as administrator (Windows); real input to it goes through the administrator helper. */
  elevated?: boolean
  /** The app these tools started that opened the window, by the name it was started with. */
  app?: string
  /** The window's own name for its app, such as `org.gnome.Calculator`, where the desktop tells it beside the program. */
  appId?: string
}

/** Window operations that `desktop_window` performs. */
export type WindowAction = 'focus' | 'minimize' | 'maximize' | 'restore' | 'close'

/** Pointer button for screen-level input. */
export type PointerButton = 'left' | 'right' | 'middle'

/** A rectangle of the virtual desktop to capture, such as one display or one window. */
export type CaptureArea = Pick<DisplayInfo, 'x' | 'y' | 'width' | 'height'>

/** Size of a saved capture after any downscale. */
export interface CaptureResult {
  width: number
  height: number
  /** Saved pixels per screen pixel; 1 when the capture was not reduced. */
  scale: number
  /**
   * Desktop position of the image's top-left corner, when it is not that of the area asked for (a window's content
   * without its title bar).
   */
  x?: number
  y?: number
}

/** Runs one helper program and returns its standard output, within `timeoutMs` (default 30 s). */
export type CommandRunner = (file: string, args: readonly string[], timeoutMs?: number) => Promise<string>

/**
 * Default runner: no shell, bounded time, Windows console window hidden.
 * @param file - the program to run.
 * @param args - its arguments.
 * @param timeoutMs - how long it may run (default 30 s).
 * @returns its standard output.
 */
export const runCommand: CommandRunner = (file, args, timeoutMs = 30_000) => new Promise((resolve, reject) => {
  execFile(file, [...args], { timeout: timeoutMs, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => {
    if (error !== null) {
      // The message of a failed command repeats all of its arguments, a whole script among them.
      const why = error.killed === true ? `timed out after ${String(timeoutMs)} ms` : stderr.trim() || (error.code === undefined ? error.message : `exit ${String(error.code)}`)
      reject(new CuaDriverError(`${file} failed: ${why}`, 'CUA_DRIVER_FAILED', { cause: error }))
    } else resolve(stdout)
  })
})

/** Desktop operations of one platform. */
export interface DisplayBackend {
  list(): Promise<DisplayInfo[]>
  /** Capture one display, or the whole virtual desktop, into a PNG no larger than `maxDimension` on its long side. */
  capture(path: string, area: CaptureArea | undefined, maxDimension: number): Promise<CaptureResult>
  /** Move the real pointer, then press the button `count` times unless `button` is `none`, holding `modifiers` while clicking. */
  pointer(x: number, y: number, button: PointerButton | 'none', count: number, modifiers?: Chord, signal?: AbortSignal): Promise<void>
  /** Press at one point, move in steps, release at another. */
  drag(fromX: number, fromY: number, toX: number, toY: number, button: PointerButton, signal?: AbortSignal): Promise<void>
  /** Turn the wheel at a point; positive `clicks` scroll up or right. */
  scroll(x: number, y: number, clicks: number, horizontal: boolean, signal?: AbortSignal): Promise<void>
  /** Press each chord in order with real keyboard input to the foreground window. */
  keys(chords: readonly Chord[], signal?: AbortSignal): Promise<void>
  /** Press (`down`) or release (`up`) one mouse button at a point and leave it so, for drags and holds over several steps. */
  pressButton(x: number | undefined, y: number | undefined, button: PointerButton, down: boolean, signal?: AbortSignal): Promise<void>
  /** Press (`down`) or release (`up`) the keys of one chord and leave them so. */
  holdKeys(chord: Chord, down: boolean, signal?: AbortSignal): Promise<void>
  /**
   * Type text with real keyboard input to the foreground window; newlines press Enter. With `paste`, put the text on
   * the clipboard, press ctrl+v and restore the earlier clipboard text, which is much faster for long text.
   */
  type(text: string, paste?: boolean, signal?: AbortSignal): Promise<void>
  windows(): Promise<WindowInfo[]>
  window(handle: number, action: WindowAction, signal?: AbortSignal): Promise<void>
  /** Open a file, folder, URL or settings page with its default handler. */
  open(target: string): Promise<void>
  /** The visible text of one window: control types, names and values, indented by depth and bounded in size. */
  readText(handle: number): Promise<string>
  /** How many tabs a window holds, counted over its whole accessibility tree; absent where the platform cannot count them. */
  tabCount?(handle: number): Promise<number>
  /** Move and resize one window in virtual-desktop pixels. */
  place(handle: number, x: number, y: number, width: number, height: number, signal?: AbortSignal): Promise<void>
  /**
   * Start an installed app by its name (as in the Start menu or application menu) or by its command, with `file` opened
   * in it when given; returns what was started.
   */
  launch(app: string, file?: string): Promise<string>
  /** Elements of one window by name, type and automation id (numbered lines), where the platform has element access. */
  findElements?(handle: number, query: ElementQuery): Promise<string>
  /** Operate a numbered element; returns its line afterwards, or `CLICK x y` / `TYPE x y` when real input is needed. */
  elementAction?(handle: number, index: number, action: ElementPatternAction, value?: string): Promise<string>
  /**
   * One numbered control as it is now, as `Button "Save" @(x,y)`, for a platform where another read of the window gives
   * its controls new numbers.
   */
  elementLine?(handle: number, index: number): Promise<string>
  /**
   * `count` characters of a numbered element's text from character `from` on, with up to `margin` characters around
   * them; a password field is refused.
   */
  elementText?(handle: number, index: number, from: number, count: number, margin: number): Promise<ElementText>
  /** The centre of a numbered element in virtual-desktop pixels. */
  elementPoint?(handle: number, index: number): Promise<ControlPoint>
  /** Recognize the text shown in one area of the screen, where the platform has text recognition. */
  ocr?(area: CaptureArea): Promise<OcrLine[]>
  /** Recognize the text of one window as it draws itself, even behind others; undefined when it cannot draw itself so. */
  ocrWindow?(window: WindowInfo): Promise<OcrLine[] | undefined>
  /** Capture one window as it draws itself, even behind others; undefined when it cannot draw itself so. */
  captureWindow?(path: string, window: WindowInfo, maxDimension: number): Promise<CaptureResult | undefined>
  /**
   * The handle of the top-level window under a desktop point (0 for none), or undefined when this session cannot tell
   * (a Wayland compositor that keeps its window stacking private).
   */
  windowAt?(x: number, y: number): Promise<number | undefined>
  /** True where the desktop keeps some windows to itself, so that not every window on the screen is listed. */
  hidesWindows?(): Promise<boolean>
  /** Which desktop features work in this session and what is missing for the rest. */
  setup?(): Promise<SetupReport>
  /**
   * Why sent input may not have arrived, where the desktop can hold it back (GNOME's remote interaction permission),
   * or undefined.
   */
  inputHint?(): Promise<string | undefined>
  /** Stop helper processes. */
  close(): void
}

/** What `desktop_element` looks for in a window. */
export interface ElementQuery {
  /** Visible name or value, matched exactly first, then as a case-insensitive fragment. */
  name?: string | undefined
  /** Control type such as Button, Edit, CheckBox, MenuItem, ListItem or Hyperlink. */
  role?: string | undefined
  /** Automation id of the control. */
  automationId?: string | undefined
  /**
   * Also tell how far a named entry of a long list is from those in view, as a last line `AWAY <entries>`, negative
   * for one before them. A backend that cannot tell leaves the line out.
   */
  distance?: boolean | undefined
}

/** Element operations that go through accessibility patterns rather than real input. */
export type ElementPatternAction = 'invoke' | 'toggle' | 'expand' | 'collapse' | 'select' | 'set_value' | 'focus'

/** A part of the text of one control. Its offsets count characters the way the platform does. */
export interface ElementText {
  /** The control's line as a read shows it, without its number. */
  readonly line: string
  /** Where the part starts and ends. */
  readonly from: number
  readonly to: number
  /** Length of the whole text, or undefined when it is longer than was looked at. */
  readonly total: number | undefined
  readonly text: string
  /** The text right before and after the part, to recognize a key that lies across its border. */
  readonly before: string
  readonly after: string
}

/** One line of recognized screen text in virtual-desktop pixels. */
export interface OcrLine {
  text: string
  x: number
  y: number
  width: number
  height: number
  /** The line's words with their own boxes, in the same desktop pixels, when the OCR engine reports them. */
  words?: OcrWord[]
}

/** One recognized word and its box in desktop pixels. */
export interface OcrWord {
  text: string
  x: number
  y: number
  width: number
  height: number
}

/** Fewest and most words a line may have for {@link formatOcr} to list each word's centre point. */
const LISTED_WORDS = [2, 8] as const

/**
 * Windows shell host processes whose foreground flyout (Start, Search, Quick settings, notification center) window
 * activation may dismiss with one Escape. Ordinary applications are never included, so Escape never goes to the
 * person's own work.
 */
export const WINDOWS_SHELL_FLYOUT_PROCESSES = [
  'ShellHost', 'ShellExperienceHost', 'StartMenuExperienceHost', 'SearchHost', 'SearchApp', 'SearchUI',
] as const

/** C# string literals for {@link WINDOWS_SHELL_FLYOUT_PROCESSES}, compiled into the Windows helper. */
const WINDOWS_SHELL_FLYOUT_CSHARP = WINDOWS_SHELL_FLYOUT_PROCESSES.map(name => `"${name}"`).join(', ')

/** Native helper compiled once per PowerShell session; physical pixels across mixed-DPI monitors. */
/**
 * Native input and window helper, compiled once per PowerShell session and also by the administrator helper.
 * Coordinates are physical pixels across mixed-DPI monitors.
 */
export const DESK_CSHARP = String.raw`using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
namespace HackDev {
public class Monitor { public string name; public bool primary; public int x; public int y; public int width; public int height; }
public class Win { public long handle; public int pid; public string process; public string title; public int x; public int y; public int width; public int height; public bool minimized; public bool foreground; public bool elevated; }
public static class Desk {
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION u; }
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [StructLayout(LayoutKind.Sequential)] struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct MONITORINFOEX { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string szDevice; }
  delegate bool MonitorProc(IntPtr monitor, IntPtr hdc, IntPtr rect, IntPtr data);
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  /** Draw a window, even one behind others, into a device context (PW_RENDERFULLCONTENT). */
  public static bool PrintTo(long handle, IntPtr hdc) { return IsWindow(new IntPtr(handle)) && PrintWindow(new IntPtr(handle), hdc, 2); }
  static string ClassName(IntPtr h) { StringBuilder s = new StringBuilder(256); GetClassName(h, s, s.Capacity); return s.ToString(); }
  /** Titles for the untitled shell windows a person uses every day. */
  static string ShellName(string className) {
    if (className == "Shell_TrayWnd") return "Taskbar";
    if (className == "Shell_SecondaryTrayWnd") return "Taskbar (other display)";
    if (className == "NotifyIconOverflowWindow" || className == "TopLevelWindowForOverflowXamlIsland") return "Hidden tray icons";
    return "";
  }
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] static extern void SwitchToThisWindow(IntPtr h, bool altTab);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] static extern int GetWindowLong(IntPtr h, int index);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll", SetLastError = true)] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int width, int height, uint flags);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  const int GWL_EXSTYLE = -20;
  const int WS_EX_TOPMOST = 0x00000008;
  const int SWP_NOSIZE = 0x0001;
  const int SWP_NOMOVE = 0x0002;
  const int SWP_NOACTIVATE = 0x0010;
  static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);
  static readonly IntPtr HWND_NOTOPMOST = new IntPtr(-2);
  static readonly HashSet<string> ShellFlyoutProcesses = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { ${WINDOWS_SHELL_FLYOUT_CSHARP} };
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool GetTokenInformation(IntPtr token, int infoClass, out int info, int length, out int returned);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr clip, MonitorProc proc, IntPtr data);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetMonitorInfo(IntPtr monitor, ref MONITORINFOEX info);
  [DllImport("kernel32.dll", SetLastError = true)] public static extern bool GetNamedPipeServerProcessId(IntPtr pipe, out uint pid);
  [DllImport("kernel32.dll", SetLastError = true)] public static extern bool GetNamedPipeClientProcessId(IntPtr pipe, out uint pid);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attribute, out int value, int size);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attribute, out RECT value, int size);
  /** Visible window frame without the invisible Windows 10/11 resize border; falls back to GetWindowRect when minimized or when DWM fails. */
  static bool VisibleRect(IntPtr h, bool minimized, out RECT r) {
    if (!minimized && DwmGetWindowAttribute(h, 9, out r, Marshal.SizeOf(typeof(RECT))) == 0 && r.Right > r.Left && r.Bottom > r.Top) return true;
    return GetWindowRect(h, out r);
  }
  /** Invisible resize-border widths between GetWindowRect and the visible DWM extended frame. */
  static void FrameInsets(IntPtr h, out int left, out int top, out int right, out int bottom) {
    RECT raw; RECT vis;
    if (GetWindowRect(h, out raw) && VisibleRect(h, IsIconic(h), out vis)) {
      left = Math.Max(0, vis.Left - raw.Left);
      top = Math.Max(0, vis.Top - raw.Top);
      right = Math.Max(0, raw.Right - vis.Right);
      bottom = Math.Max(0, raw.Bottom - vis.Bottom);
      return;
    }
    left = 0; top = 0; right = 0; bottom = 0;
  }
  /** Full GetWindowRect size and visible crop [rawW, rawH, cropX, cropY, visW, visH] for PrintWindow, or null if invalid. */
  public static int[] CaptureBounds(long handle) {
    IntPtr h = new IntPtr(handle);
    if (!IsWindow(h) || IsIconic(h)) return null;
    RECT raw; RECT vis;
    if (!GetWindowRect(h, out raw)) return null;
    int rawW = raw.Right - raw.Left, rawH = raw.Bottom - raw.Top;
    if (rawW <= 0 || rawH <= 0) return null;
    if (!VisibleRect(h, false, out vis)) vis = raw;
    int cropX = Math.Max(0, Math.Min(rawW, vis.Left - raw.Left));
    int cropY = Math.Max(0, Math.Min(rawH, vis.Top - raw.Top));
    int visW = Math.Max(0, Math.Min(vis.Right - vis.Left, rawW - cropX));
    int visH = Math.Max(0, Math.Min(vis.Bottom - vis.Top, rawH - cropY));
    if (visW <= 0 || visH <= 0) return new int[] { rawW, rawH, 0, 0, rawW, rawH };
    return new int[] { rawW, rawH, cropX, cropY, visW, visH };
  }
  static readonly HashSet<ushort> Extended = new HashSet<ushort> { 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2C, 0x2D, 0x2E, 0x5B, 0x5C, 0x5D, 0x6F, 0x90 };
  public static void Init() { SetProcessDpiAwarenessContext(new IntPtr(-4)); }
  [DllImport("user32.dll", SetLastError = true)] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr h, int index, StringBuilder info, int length, out int needed);
  [DllImport("kernel32.dll")] static extern uint SetThreadExecutionState(uint flags);
  /** Whether the lock screen or a UAC prompt holds the input desktop (the secure desktop), which no program may drive. */
  public static bool SecureDesktop() {
    IntPtr desk = OpenInputDesktop(0, false, 0x0001);
    if (desk == IntPtr.Zero) return true;
    try {
      StringBuilder s = new StringBuilder(256); int needed;
      GetUserObjectInformation(desk, 2, s, s.Capacity * 2, out needed);
      return !s.ToString().Equals("Default", StringComparison.OrdinalIgnoreCase);
    } finally { CloseDesktop(desk); }
  }
  static string Blocked() {
    return SecureDesktop()
      ? "The lock screen or a UAC prompt is showing. Windows keeps them on the secure desktop, which no program can operate: ask the person to unlock the computer or answer the prompt, then try again."
      : "The foreground window may belong to an app running as administrator, or may hold the mouse and keyboard (a virtual machine or remote desktop window that captured input): bring another window forward, then try again.";
  }
  /** Keep the display awake and reset the idle timer with a zero-distance pointer move, so an idle lock does not interrupt work; false lets it sleep again. */
  public static void KeepAwake(bool on) {
    SetThreadExecutionState(on ? 0x80000003u : 0x80000000u);
    if (on && !SecureDesktop()) SendInput(1, new INPUT[] { Mouse(1, 0) }, Marshal.SizeOf(typeof(INPUT)));
  }
  static void Send(INPUT[] inputs) {
    if (SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT))) != inputs.Length)
      throw new Exception("Windows blocked the input (error " + Marshal.GetLastWin32Error() + "). " + Blocked());
  }
  static INPUT Key(ushort vk, ushort scan, uint flags) { INPUT i = new INPUT(); i.type = 1; i.u.ki.wVk = vk; i.u.ki.wScan = scan; i.u.ki.dwFlags = flags; return i; }
  static INPUT Mouse(uint flags, uint data) { INPUT i = new INPUT(); i.type = 0; i.u.mi.dwFlags = flags; i.u.mi.mouseData = data; return i; }
  static uint Ext(ushort vk) { return Extended.Contains(vk) ? 1u : 0u; }
  public static void Chord(ushort[] keys) {
    List<INPUT> list = new List<INPUT>();
    foreach (ushort vk in keys) list.Add(Key(vk, 0, Ext(vk)));
    for (int j = keys.Length - 1; j >= 0; j--) list.Add(Key(keys[j], 0, Ext(keys[j]) | 2u));
    Send(list.ToArray());
  }
  /**
   * Type text one character at a time. A burst of many characters in one SendInput call loses everything after a
   * word break in WinUI editors such as Windows 11 Notepad, whose text suggestions take input for a moment after a
   * space; pausing briefly after each character, and longer after a space or line break, keeps every character.
   */
  public static void Text(string text) {
    List<INPUT> list = new List<INPUT>();
    foreach (char c in text) {
      if (c == '\r') continue;
      if (c == '\n') { list.Add(Key(0x0D, 0, 0)); list.Add(Key(0x0D, 0, 2)); }
      else { list.Add(Key(0, c, 4)); list.Add(Key(0, c, 6)); }
      if (char.IsHighSurrogate(c)) continue;
      Send(list.ToArray()); list.Clear();
      Thread.Sleep(c == ' ' || c == '\n' || c == '\t' ? 25 : 4);
    }
    if (list.Count > 0) Send(list.ToArray());
  }
  public static void Move(int x, int y) {
    if (!SetCursorPos(x, y)) throw new Exception("Windows refused to move the pointer to " + x + ", " + y + ". " + Blocked());
  }
  /** Press modifier keys, click, then release the modifiers in reverse order (ctrl+click, shift+click). */
  public static void ClickWith(ushort[] modifiers, uint down, uint up, int count) {
    List<INPUT> press = new List<INPUT>();
    foreach (ushort vk in modifiers) press.Add(Key(vk, 0, Ext(vk)));
    if (press.Count > 0) { Send(press.ToArray()); Thread.Sleep(30); }
    try { Click(down, up, count); }
    finally {
      List<INPUT> release = new List<INPUT>();
      for (int j = modifiers.Length - 1; j >= 0; j--) release.Add(Key(modifiers[j], 0, Ext(modifiers[j]) | 2u));
      if (release.Count > 0) Send(release.ToArray());
    }
  }
  /** Whether a process runs elevated; a token this process may not open belongs to an elevated or protected process. */
  public static bool Elevated(uint pid) {
    IntPtr process = OpenProcess(0x1000, false, pid);
    if (process == IntPtr.Zero) return false;
    try {
      IntPtr token;
      if (!OpenProcessToken(process, 0x0008, out token)) return Marshal.GetLastWin32Error() == 5;
      try { int value, returned; return GetTokenInformation(token, 20, out value, 4, out returned) && value != 0; }
      finally { CloseHandle(token); }
    } finally { CloseHandle(process); }
  }
  public static bool SelfElevated() { return Elevated((uint)Process.GetCurrentProcess().Id); }
  static bool NeedsElevation(IntPtr h) {
    if (h == IntPtr.Zero || SelfElevated()) return false;
    uint pid; GetWindowThreadProcessId(h, out pid);
    return pid != 0 && Elevated(pid);
  }
  /** Whether messages to one window need an elevated sender. */
  public static bool WindowNeedsElevation(long h) { return NeedsElevation(new IntPtr(h)); }
  /** Whether real input to the foreground window needs an elevated sender. */
  public static bool ForegroundNeedsElevation() { return NeedsElevation(GetForegroundWindow()); }
  /**
   * Whether pointer input at a desktop point needs an elevated sender: the window under the point belongs to an
   * elevated app, or an elevated window is in front, which makes Windows refuse to move the pointer anywhere.
   */
  public static bool PointNeedsElevation(int x, int y) {
    if (ForegroundNeedsElevation()) return true;
    POINT p = new POINT(); p.X = x; p.Y = y;
    return NeedsElevation(GetAncestor(WindowFromPoint(p), 2));
  }
  /** The top-level window under a desktop point, or 0 when there is none. */
  public static long TopAt(int x, int y) {
    POINT p = new POINT(); p.X = x; p.Y = y;
    return GetAncestor(WindowFromPoint(p), 2).ToInt64();
  }
  /** Press keys and keep them down (a held modifier, a held game key) until KeysUp. */
  public static void KeysDown(ushort[] keys) {
    List<INPUT> list = new List<INPUT>();
    foreach (ushort vk in keys) list.Add(Key(vk, 0, Ext(vk)));
    Send(list.ToArray());
  }
  /** Release keys pressed with KeysDown, last first. */
  public static void KeysUp(ushort[] keys) {
    List<INPUT> list = new List<INPUT>();
    for (int j = keys.Length - 1; j >= 0; j--) list.Add(Key(keys[j], 0, Ext(keys[j]) | 2u));
    Send(list.ToArray());
  }
  /** Send one mouse button event (down or up) at the pointer. */
  public static void Button(uint flag) { Send(new INPUT[] { Mouse(flag, 0) }); }
  public static void Click(uint down, uint up, int count) { for (int n = 0; n < count; n++) { Send(new INPUT[] { Mouse(down, 0), Mouse(up, 0) }); Thread.Sleep(60); } }
  public static void Drag(int x1, int y1, int x2, int y2, uint down, uint up) {
    Move(x1, y1); Thread.Sleep(60); Send(new INPUT[] { Mouse(down, 0) }); Thread.Sleep(60);
    int steps = Math.Max(8, Math.Min(40, (Math.Abs(x2 - x1) + Math.Abs(y2 - y1)) / 25));
    for (int s = 1; s <= steps; s++) { Move(x1 + (x2 - x1) * s / steps, y1 + (y2 - y1) * s / steps); Thread.Sleep(12); }
    Thread.Sleep(80); Send(new INPUT[] { Mouse(up, 0) });
  }
  public static void Wheel(int x, int y, int clicks, bool horizontal) { Move(x, y); Thread.Sleep(40); Send(new INPUT[] { Mouse(horizontal ? 0x1000u : 0x0800u, unchecked((uint)(clicks * 120))) }); }
  static string Title(IntPtr h) { StringBuilder s = new StringBuilder(512); GetWindowText(h, s, s.Capacity); return s.ToString(); }
  static bool Cloaked(IntPtr h) { int value; return DwmGetWindowAttribute(h, 14, out value, 4) == 0 && value != 0; }
  /** Every monitor, read from Windows on each call so plugging in or rearranging displays is seen at once. */
  public static List<Monitor> Monitors() {
    List<Monitor> result = new List<Monitor>();
    EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate (IntPtr monitor, IntPtr hdc, IntPtr rect, IntPtr data) {
      MONITORINFOEX info = new MONITORINFOEX(); info.cbSize = Marshal.SizeOf(typeof(MONITORINFOEX));
      if (GetMonitorInfo(monitor, ref info)) {
        Monitor m = new Monitor(); m.name = info.szDevice; m.primary = (info.dwFlags & 1) != 0;
        m.x = info.rcMonitor.Left; m.y = info.rcMonitor.Top; m.width = info.rcMonitor.Right - info.rcMonitor.Left; m.height = info.rcMonitor.Bottom - info.rcMonitor.Top;
        result.Add(m);
      }
      return true;
    }, IntPtr.Zero);
    result.Sort(delegate (Monitor a, Monitor b) { return a.primary != b.primary ? (a.primary ? -1 : 1) : (a.x != b.x ? a.x.CompareTo(b.x) : a.y.CompareTo(b.y)); });
    return result;
  }
  public static List<Win> Windows() {
    List<Win> result = new List<Win>();
    IntPtr fg = GetForegroundWindow();
    Dictionary<uint, string> names = new Dictionary<uint, string>();
    Dictionary<uint, bool> elevated = new Dictionary<uint, bool>();
    EnumWindows(delegate (IntPtr h, IntPtr l) {
      // Owned windows stay listed: Run, Save As, Open and other dialogs are owned by their app.
      if (!IsWindowVisible(h) || Cloaked(h)) return true;
      string title = Title(h);
      // The taskbar and the tray overflow have no title; name them so they can be read and operated like windows.
      if (title.Length == 0) title = ShellName(ClassName(h));
      if (title.Length == 0) return true;
      bool minimized = IsIconic(h);
      RECT r;
      if (!VisibleRect(h, minimized, out r)) return true;
      if (r.Right - r.Left <= 0 || r.Bottom - r.Top <= 0) return true;
      uint pid; GetWindowThreadProcessId(h, out pid);
      string name;
      if (!names.TryGetValue(pid, out name)) { try { name = Process.GetProcessById((int)pid).ProcessName; } catch { name = ""; } names[pid] = name; }
      Win w = new Win(); w.handle = h.ToInt64(); w.pid = (int)pid; w.process = name; w.title = title;
      w.x = r.Left; w.y = r.Top; w.width = r.Right - r.Left; w.height = r.Bottom - r.Top; w.minimized = minimized; w.foreground = h == fg;
      bool high;
      if (!elevated.TryGetValue(pid, out high)) { high = Elevated(pid); elevated[pid] = high; }
      w.elevated = high;
      result.Add(w); return true;
    }, IntPtr.Zero);
    return result;
  }
  public static string Foreground() { IntPtr h = GetForegroundWindow(); uint pid; GetWindowThreadProcessId(h, out pid); return h.ToInt64() + "|" + pid + "|" + Title(h); }
  static string ForegroundProcessName() {
    uint pid; GetWindowThreadProcessId(GetForegroundWindow(), out pid);
    if (pid == 0) return "";
    try { return Process.GetProcessById((int)pid).ProcessName; } catch { return ""; }
  }
  static string ForegroundLabel() {
    IntPtr fg = GetForegroundWindow();
    if (fg == IntPtr.Zero) return "no window";
    uint pid; GetWindowThreadProcessId(fg, out pid);
    string name = "";
    try { name = Process.GetProcessById((int)pid).ProcessName; } catch { name = "unknown"; }
    string title = Title(fg).Replace("\r", " ").Replace("\n", " ");
    if (title.Length > 120) title = title.Substring(0, 120) + "...";
    return "handle " + fg.ToInt64() + " (" + name + (title.Length > 0 ? ", \"" + title + "\"" : "") + ")";
  }
  static bool ShellFlyout(string name) { return name.Length > 0 && ShellFlyoutProcesses.Contains(name); }
  static bool IsTopMost(IntPtr h) { return IsWindow(h) && (GetWindowLong(h, GWL_EXSTYLE) & WS_EX_TOPMOST) != 0; }
  static bool WaitForeground(IntPtr h, int attempts) {
    for (int i = 0; i < attempts; i++) {
      if (GetForegroundWindow() == h) return true;
      Thread.Sleep(25);
    }
    return GetForegroundWindow() == h;
  }
  static void TryActivate(IntPtr h) {
    uint ignored; uint fgThread = GetWindowThreadProcessId(GetForegroundWindow(), out ignored); uint me = GetCurrentThreadId();
    bool attached = fgThread != 0 && fgThread != me && AttachThreadInput(me, fgThread, true);
    try { BringWindowToTop(h); SetForegroundWindow(h); }
    finally { if (attached) AttachThreadInput(me, fgThread, false); }
  }
  static void AltTap() { Send(new INPUT[] { Key(0x12, 0, 0), Key(0x12, 0, 2) }); }
  static void EscapeTap() { Send(new INPUT[] { Key(0x1B, 0, 0), Key(0x1B, 0, 2) }); }
  /**
   * Bring a window to the foreground with a bounded, deterministic sequence of standard attempts: attaching to the
   * foreground thread, an Alt tap, one Escape for a known Windows shell flyout, SwitchToThisWindow, and finally a
   * temporary topmost raise (restoring the target's original topmost state afterwards). It never minimizes, closes or
   * kills other windows, and refuses to act while the lock screen or a UAC prompt owns the secure desktop.
   */
  public static void Focus(IntPtr h) {
    if (!IsWindow(h)) throw new Exception("no window with handle " + h.ToInt64());
    if (SecureDesktop()) throw new Exception(Blocked());
    if (IsIconic(h)) ShowWindow(h, 9);
    TryActivate(h);
    if (WaitForeground(h, 20)) return;
    AltTap();
    SetForegroundWindow(h);
    if (WaitForeground(h, 12)) return;
    if (ShellFlyout(ForegroundProcessName())) {
      // A shell flyout (Start, Search, Quick settings) owns the foreground; one Escape dismisses it.
      EscapeTap();
      for (int i = 0; i < 10 && ShellFlyout(ForegroundProcessName()); i++) Thread.Sleep(25);
      TryActivate(h);
      if (WaitForeground(h, 12)) return;
    }
    SwitchToThisWindow(h, true);
    if (WaitForeground(h, 12)) return;
    // Last resort: temporarily raise the target above always-on-top blockers, then restore its original topmost state.
    bool wasTopmost = IsTopMost(h);
    bool raised = SetWindowPos(h, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE);
    Exception failure = null;
    try {
      TryActivate(h);
      if (!WaitForeground(h, 12)) {
        AltTap();
        SetForegroundWindow(h);
        if (!WaitForeground(h, 12)) {
          SwitchToThisWindow(h, true);
          WaitForeground(h, 8);
        }
      }
    } catch (Exception error) {
      failure = error;
    }
    int restoreError = 0;
    bool restoreFailed = false;
    if (raised && !wasTopmost && IsWindow(h)) {
      for (int i = 0; i < 3 && IsTopMost(h); i++) {
        if (!SetWindowPos(h, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE)) restoreError = Marshal.GetLastWin32Error();
        if (IsTopMost(h)) Thread.Sleep(25);
      }
      restoreFailed = IsTopMost(h);
    }
    if (restoreFailed) {
      string detail = "Windows brought handle " + h.ToInt64() + " forward, but could not restore its ordinary (non-topmost) window state" + (restoreError != 0 ? " (error " + restoreError + ")" : "") + "; the window was left always-on-top. Move or restore it, then try again.";
      if (failure != null) throw new Exception(detail + " The earlier activation failure: " + failure.Message, failure);
      throw new Exception(detail);
    }
    if (failure != null) System.Runtime.ExceptionServices.ExceptionDispatchInfo.Capture(failure).Throw();
    if (!IsWindow(h)) throw new Exception("window with handle " + h.ToInt64() + " closed while it was being focused");
    if (GetForegroundWindow() != h) {
      if (SecureDesktop()) throw new Exception(Blocked());
      throw new Exception("Windows kept another window in front of handle " + h.ToInt64() + ": the foreground window is " + ForegroundLabel() + ". It may be an always-on-top window, an elevated app, or hold the foreground lock; dismiss it, then try again.");
    }
  }
  public static void Act(IntPtr h, string action) {
    if (!IsWindow(h)) throw new Exception("no window with handle " + h.ToInt64());
    if (action == "focus") Focus(h);
    else if (action == "minimize") ShowWindow(h, 6);
    else if (action == "maximize") ShowWindow(h, 3);
    else if (action == "restore") ShowWindow(h, 9);
    else if (action == "close") PostMessage(h, 0x0010, IntPtr.Zero, IntPtr.Zero);
    else throw new Exception("unknown window action " + action);
  }
  /** Move and resize a window so its visible frame lands at (x, y, width, height) in physical pixels; restores first if minimized or maximized. */
  public static void Place(IntPtr h, int x, int y, int width, int height) {
    if (!IsWindow(h)) throw new Exception("no window with handle " + h.ToInt64());
    if (IsIconic(h) || IsZoomed(h)) { ShowWindow(h, 9); Thread.Sleep(150); }
    int left, top, right, bottom;
    FrameInsets(h, out left, out top, out right, out bottom);
    if (!SetWindowPos(h, IntPtr.Zero, x - left, y - top, width + left + right, height + top + bottom, 0x0014))
      throw new Exception("Windows refused to move the window (error " + Marshal.GetLastWin32Error() + ")");
    // Crossing onto a monitor with a different DPI scale changes the invisible border width; adjust once if it changed.
    int left2, top2, right2, bottom2;
    FrameInsets(h, out left2, out top2, out right2, out bottom2);
    if (left2 != left || top2 != top || right2 != right || bottom2 != bottom)
      SetWindowPos(h, IntPtr.Zero, x - left2, y - top2, width + left2 + right2, height + top2 + bottom2, 0x0014);
  }
}
}`

/** PowerShell run once per helper session: loads the window, input and screen helpers the desktop tools call. */
export const WINDOWS_PRELUDE = String.raw`
$env:PSModulePath = [IO.Path]::Combine($PSHOME, 'Modules')
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
if (-not ('HackDev.Desk' -as [type])) {
Add-Type -TypeDefinition @'
${DESK_CSHARP}
'@
}
[HackDev.Desk]::Init()
if (-not ('HackDev.Uia' -as [type])) {
  try {
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
    $uiaRefs = @([System.Windows.Automation.AutomationElement].Assembly.Location, [System.Windows.Automation.ControlType].Assembly.Location, [System.Windows.Rect].Assembly.Location)
    Add-Type -ReferencedAssemblies $uiaRefs -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Text;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Automation.Text;
namespace HackDev {
public static class Uia {
  static readonly Dictionary<long, List<AutomationElement>> Numbered = new Dictionary<long, List<AutomationElement>>();
  /** Windows in the order they were last read; only the most recent ones keep their numbered elements. */
  static readonly List<long> Recent = new List<long>();
  /** Keep a window's numbered elements, dropping those of the least recently read windows beyond sixteen. */
  static void Remember(long handle, List<AutomationElement> numbered) {
    Numbered[handle] = numbered;
    Recent.Remove(handle);
    Recent.Add(handle);
    while (Recent.Count > 16) { Numbered.Remove(Recent[0]); Recent.RemoveAt(0); }
  }
  static readonly HashSet<string> Controls = new HashSet<string> { "Edit", "Document", "ComboBox", "Button", "CheckBox", "RadioButton", "Slider", "Spinner", "SplitButton", "MenuItem", "TabItem", "ListItem", "TreeItem", "Hyperlink" };
  /** So much of a document is fetched to show its start and its end; a book open in Word can be far longer. */
  const int TextLimit = 200000;
  static string Clean(string text) { return (text ?? "").Replace("\r", " ").Replace("\n", " ").Trim(); }
  /** The text of a document or a box of several lines, with a sign for each line break, or one with their number for a run of them. */
  static string Lined(string text) {
    string[] lines = (text ?? "").Replace("\r\n", "\n").Replace("\r", "\n").Split('\n');
    StringBuilder shown = new StringBuilder();
    int breaks = 0;
    for (int at = 0; at < lines.Length; at++) {
      if (at > 0) breaks++;
      string line = lines[at].TrimEnd();
      if (line.Length == 0 && at + 1 < lines.Length) continue;
      if (breaks > 2) shown.Append(" \u21B5x").Append(breaks);
      else for (int one = 0; one < breaks; one++) shown.Append(" \u21B5");
      breaks = 0;
      if (line.Length > 0) shown.Append(' ').Append(line);
    }
    return shown.ToString().Trim();
  }
  static string Quote(string text) { return Quote(text, 200); }
  /** A value in quotes; a long one keeps its start and its end, where new typing usually lands. */
  static string Quote(string text, int limit) {
    if (text.Length > limit) text = text.Substring(0, limit / 2) + " ... " + text.Substring(text.Length - limit / 2);
    return "\"" + text.Replace("\"", "'") + "\"";
  }
  /**
   * Everything a line says about a control. Asking for it together with the control costs one message to the program;
   * asking for each part by itself cost fifteen, and a window of forty controls took most of a second.
   */
  static readonly CacheRequest Whole = MakeWhole();
  static CacheRequest MakeWhole() {
    CacheRequest request = new CacheRequest();
    request.TreeScope = TreeScope.Element;
    request.TreeFilter = Automation.ControlViewCondition;
    foreach (AutomationProperty property in new AutomationProperty[] {
      AutomationElement.NameProperty, AutomationElement.ControlTypeProperty, AutomationElement.AutomationIdProperty, AutomationElement.IsOffscreenProperty,
      AutomationElement.BoundingRectangleProperty, AutomationElement.NativeWindowHandleProperty, AutomationElement.FrameworkIdProperty,
      AutomationElement.ProcessIdProperty, AutomationElement.IsEnabledProperty, AutomationElement.HasKeyboardFocusProperty, ValuePattern.ValueProperty,
      ValuePattern.IsReadOnlyProperty, TogglePattern.ToggleStateProperty, ExpandCollapsePattern.ExpandCollapseStateProperty, SelectionItemPattern.IsSelectedProperty }) request.Add(property);
    foreach (AutomationPattern pattern in new AutomationPattern[] { ValuePattern.Pattern, TogglePattern.Pattern, ExpandCollapsePattern.Pattern, SelectionItemPattern.Pattern }) request.Add(pattern);
    return request;
  }
  /** The next control of a walk with everything about it, or bare where the program cannot answer all at once. */
  static AutomationElement Step(AutomationElement from, bool child) { return Step(from, child, Whole); }
  static AutomationElement Step(AutomationElement from, bool child, CacheRequest request) {
    TreeWalker walker = TreeWalker.ControlViewWalker;
    try { return child ? walker.GetFirstChild(from, request) : walker.GetNextSibling(from, request); }
    catch (ElementNotAvailableException) { throw; }
    catch { return child ? walker.GetFirstChild(from) : walker.GetNextSibling(from); }
  }
  /** What tells whether an entry far down a list is wanted; asking for more would make the way there slow. */
  static readonly CacheRequest Glance = MakeGlance();
  static CacheRequest MakeGlance() {
    CacheRequest request = new CacheRequest();
    request.TreeScope = TreeScope.Element;
    request.TreeFilter = Automation.ControlViewCondition;
    request.Add(AutomationElement.NameProperty);
    request.Add(AutomationElement.IsOffscreenProperty);
    return request;
  }
  static bool InView(AutomationElement e) {
    try { return !e.Cached.IsOffscreen; } catch { }
    try { return !e.Current.IsOffscreen; } catch { return false; }
  }
  static bool Named(AutomationElement e, string needle) {
    if (needle.Length == 0) return false;
    try { return Clean(e.Cached.Name).ToLowerInvariant().Contains(needle); } catch { }
    try { return Clean(e.Current.Name).ToLowerInvariant().Contains(needle); } catch { return false; }
  }
  /** The most children of a container that are looked at. */
  const int MostChildren = 5000;
  /**
   * The children of a control: the first ones, and of a longer list also those in view, wherever it is scrolled, and
   * those whose name holds the needle. Where others are left out, those in view or named come first, so that they are
   * not what a limit cuts; a list that is complete keeps its order, which tells how far away an entry is.
   * Each step is a message to the program, so looking further down a list takes at most half of the time left.
   * @param first - how many children are taken wherever they are.
   * @param needle - part of a name in lower case, or "" for none.
   * @param limit - the clock's milliseconds at which the walk ends.
   * @param cut - set when children were left out.
   */
  static List<AutomationElement> Children(AutomationElement parent, int first, string needle, Stopwatch clock, long limit, ref bool cut) {
    List<AutomationElement> kept = new List<AutomationElement>();
    int around; Inside.TryGetValue(parent, out around);
    bool further = false, left = false;
    try {
      long half = 0;
      bool passing = false;
      AutomationElement child = Step(parent, true);
      for (int at = 0; child != null; at++) {
        if (at == first) {
          further = true;
          half = clock.ElapsedMilliseconds + (limit - clock.ElapsedMilliseconds) / 2;
          // The rows in view stand together: once they are passed, only a name is worth going on for. A header or a
          // scroll bar is always in view and is no row.
          ControlType row = Info(kept[first - 1]).ControlType;
          foreach (AutomationElement one in kept) if (InView(one) && Info(one).ControlType == row) passing = true;
        }
        if (at >= MostChildren || clock.ElapsedMilliseconds >= (further ? half : limit)) { left = true; break; }
        if (!further) {
          kept.Add(child);
          try { Inside[child] = OwnWindow(child, around); } catch { }
          child = Step(child, false);
          continue;
        }
        bool shows = InView(child);
        if (shows || Named(child, needle)) {
          AutomationElement whole = Fresh(child);
          kept.Add(whole);
          try { Inside[whole] = OwnWindow(whole, around); } catch { }
        } else {
          left = true;
          if (passing && needle.Length == 0) break;
        }
        if (shows) passing = true;
        child = Step(child, false, Glance);
      }
    } catch { }
    if (left) cut = true;
    if (!further || !left) return kept;
    List<AutomationElement> ordered = new List<AutomationElement>(), rest = new List<AutomationElement>();
    foreach (AutomationElement one in kept) (InView(one) || Named(one, needle) ? ordered : rest).Add(one);
    ordered.AddRange(rest);
    return ordered;
  }
  /** The control as it is now. */
  static AutomationElement Fresh(AutomationElement e) { try { return e.GetUpdatedCache(Whole); } catch (ElementNotAvailableException) { throw; } catch { return e; } }
  static bool IsWhole(AutomationElement e) { try { return e.Cached.ControlType != null; } catch { return false; } }
  static AutomationElement.AutomationElementInformation Info(AutomationElement e) { return IsWhole(e) ? e.Cached : e.Current; }
  static bool Has(AutomationElement e, AutomationPattern pattern, out object found) {
    return IsWhole(e) ? e.TryGetCachedPattern(pattern, out found) : e.TryGetCurrentPattern(pattern, out found);
  }
  /** Centre of an element in physical desktop pixels, or false when it is off screen or has no size. */
  static bool Centre(AutomationElement e, out int x, out int y) {
    x = 0; y = 0;
    try {
      AutomationElement.AutomationElementInformation info = Info(e);
      if (info.IsOffscreen) return false;
      Rect r = info.BoundingRectangle;
      if (r.IsEmpty || r.Width <= 0 || r.Height <= 0) return false;
      x = (int)Math.Round(r.X + r.Width / 2); y = (int)Math.Round(r.Y + r.Height / 2);
      Rescale(e, ref x, ref y);
      return true;
    } catch { return false; }
  }
  [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)] struct Edges { public int Left; public int Top; public int Right; public int Bottom; }
  [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Edges edges);
  [System.Runtime.InteropServices.DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint which);
  [System.Runtime.InteropServices.DllImport("user32.dll")] static extern IntPtr GetWindowDpiAwarenessContext(IntPtr window);
  [System.Runtime.InteropServices.DllImport("user32.dll")] static extern int GetAwarenessFromDpiAwarenessContext(IntPtr context);
  [System.Runtime.InteropServices.DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  /** Whether each process knows nothing of display scaling, so that Windows enlarges its windows. */
  static readonly Dictionary<int, bool> Enlarged = new Dictionary<int, bool>();
  /** By reference, for the controls of the walk going on: the window each is drawn in, or -1 in a title or scroll bar. */
  static readonly Dictionary<AutomationElement, int> Inside = new Dictionary<AutomationElement, int>(new Same());
  sealed class Same : IEqualityComparer<AutomationElement> {
    public bool Equals(AutomationElement a, AutomationElement b) { return ReferenceEquals(a, b); }
    public int GetHashCode(AutomationElement e) { return System.Runtime.CompilerServices.RuntimeHelpers.GetHashCode(e); }
  }
  /**
   * Windows Forms draws menus, tool bars and table cells without windows of their own and reports where they are in the
   * program's own coordinates. In a program that Windows enlarges for the display those are not the screen's, so they
   * are carried over from the window as the program knows it to the window as it is on screen. Title and scroll bars
   * are drawn by Windows, which reports the screen's.
   */
  static int OwnWindow(AutomationElement e, int around) {
    AutomationElement.AutomationElementInformation info = Info(e);
    if (info.NativeWindowHandle != 0) return info.NativeWindowHandle;
    return info.ControlType == ControlType.TitleBar || info.ControlType == ControlType.ScrollBar ? -1 : around;
  }
  static void Rescale(AutomationElement e, ref int x, ref int y) {
    try {
      AutomationElement.AutomationElementInformation info = Info(e);
      if (info.NativeWindowHandle != 0 || !(string.IsNullOrEmpty(info.FrameworkId) || info.FrameworkId == "WinForm")) return;
      bool enlarged;
      if (Enlarged.TryGetValue(info.ProcessId, out enlarged) && !enlarged) return;
      int inside;
      if (!Inside.TryGetValue(e, out inside)) {
        AutomationElement host = e;
        while (host != null && inside == 0) {
          inside = OwnWindow(host, 0);
          if (inside == 0) host = TreeWalker.RawViewWalker.GetParent(host, Whole);
        }
      }
      if (inside <= 0) return;
      IntPtr window = GetAncestor(new IntPtr(inside), 2);
      enlarged = GetAwarenessFromDpiAwarenessContext(GetWindowDpiAwarenessContext(window)) == 0;
      Enlarged[info.ProcessId] = enlarged;
      if (!enlarged) return;
      Edges shown, known;
      if (!GetWindowRect(window, out shown)) return;
      IntPtr before = SetThreadDpiAwarenessContext(new IntPtr(-1));
      bool read;
      try { read = GetWindowRect(window, out known); } finally { SetThreadDpiAwarenessContext(before); }
      if (!read || known.Right <= known.Left || known.Bottom <= known.Top) return;
      x = shown.Left + (int)Math.Round((x - known.Left) * (double)(shown.Right - shown.Left) / (known.Right - known.Left));
      y = shown.Top + (int)Math.Round((y - known.Top) * (double)(shown.Bottom - shown.Top) / (known.Bottom - known.Top));
    } catch { }
  }
  static string States(AutomationElement e) {
    List<string> states = new List<string>();
    try {
      bool whole = IsWhole(e);
      AutomationElement.AutomationElementInformation info = whole ? e.Cached : e.Current;
      if (!info.IsEnabled) states.Add("disabled");
      if (info.HasKeyboardFocus) states.Add("focused");
      object p;
      if (Has(e, TogglePattern.Pattern, out p)) { ToggleState s = whole ? ((TogglePattern)p).Cached.ToggleState : ((TogglePattern)p).Current.ToggleState; states.Add(s == ToggleState.On ? "checked" : s == ToggleState.Off ? "unchecked" : "mixed"); }
      if (Has(e, ExpandCollapsePattern.Pattern, out p)) { ExpandCollapseState s = whole ? ((ExpandCollapsePattern)p).Cached.ExpandCollapseState : ((ExpandCollapsePattern)p).Current.ExpandCollapseState; if (s == ExpandCollapseState.Expanded) states.Add("expanded"); else if (s == ExpandCollapseState.Collapsed || s == ExpandCollapseState.PartiallyExpanded) states.Add("collapsed"); }
      if (Has(e, SelectionItemPattern.Pattern, out p) && (whole ? ((SelectionItemPattern)p).Cached.IsSelected : ((SelectionItemPattern)p).Current.IsSelected)) states.Add("selected");
      if (info.ControlType == ControlType.Edit && Has(e, ValuePattern.Pattern, out p) && (whole ? ((ValuePattern)p).Cached.IsReadOnly : ((ValuePattern)p).Current.IsReadOnly)) states.Add("read-only");
    } catch { }
    return states.Count == 0 ? "" : " (" + string.Join(", ", states.ToArray()) + ")";
  }
  /** The text of a document, for Quote to shorten: one longer than the limit comes as its start and its very end. */
  static string DocumentText(TextPattern pattern) {
    TextPatternRange all = pattern.DocumentRange;
    string text = all.GetText(TextLimit + 1);
    if (text.Length <= TextLimit) return text;
    TextPatternRange end = all.Clone();
    end.MoveEndpointByRange(TextPatternRangeEndpoint.Start, all, TextPatternRangeEndpoint.End);
    end.MoveEndpointByUnit(TextPatternRangeEndpoint.Start, TextUnit.Character, -1000);
    return text + " ... " + end.GetText(2000);
  }
  /** One line for an element: type, name, value, centre point and states. */
  static string Describe(AutomationElement e, out bool useful) {
    string name = "", type = "", text = "", value = "", automationId = "";
    useful = false;
    try {
      AutomationElement.AutomationElementInformation info = Info(e);
      name = Clean(info.Name);
      type = info.ControlType.ProgrammaticName.Replace("ControlType.", "");
      automationId = info.AutomationId ?? "";
      object pattern;
      if (Has(e, ValuePattern.Pattern, out pattern)) text = IsWhole(e) ? ((ValuePattern)pattern).Cached.Value : ((ValuePattern)pattern).Current.Value;
      value = Clean(text);
      // Rich editors such as Windows 11 Notepad expose their text only through TextPattern; without it a read cannot
      // show what was typed, and the title (which lags behind typing) becomes the only, misleading, evidence.
      if (value.Length == 0 && (type == "Document" || type == "Edit") && e.TryGetCurrentPattern(TextPattern.Pattern, out pattern)) {
        text = DocumentText((TextPattern)pattern);
        value = Clean(text);
      }
    } catch { return ""; }
    useful = name.Length > 0 || value.Length > 0 || Controls.Contains(type);
    StringBuilder line = new StringBuilder(type);
    if (name.Length > 0) line.Append(' ').Append(Quote(name));
    else if (automationId.Length > 0 && Controls.Contains(type)) line.Append(" id=").Append(automationId.Length > 60 ? automationId.Substring(0, 60) : automationId);
    bool several = type == "Edit" || type == "Document";
    if (value.Length > 0 && value != name) line.Append(" = ").Append(Quote(several ? Lined(text) : value, several ? 2000 : 200));
    int x, y;
    if (Centre(e, out x, out y)) line.Append(" @(").Append(x).Append(',').Append(y).Append(')');
    line.Append(States(e));
    return line.ToString();
  }
  /**
   * The text of one window as numbered lines [n] Type "name" = "value" @(x,y) (states), indented by depth. The
   * numbers stay valid for Act and Find on this window until the next Read of it.
   */
  public static string Read(long handle, int maxItems, int maxChars, int maxMs) {
    AutomationElement root = Fresh(AutomationElement.FromHandle(new IntPtr(handle)));
    Inside.Clear(); Inside[root] = (int)handle;
    StringBuilder text = new StringBuilder();
    List<AutomationElement> numbered = new List<AutomationElement>();
    numbered.Add(null);
    HashSet<string> seen = new HashSet<string>();
    bool cut = false;
    Stopwatch clock = Stopwatch.StartNew();
    Stack<KeyValuePair<AutomationElement, int>> stack = new Stack<KeyValuePair<AutomationElement, int>>();
    stack.Push(new KeyValuePair<AutomationElement, int>(root, 0));
    foreach (AutomationElement menu in OpenMenus(root)) { try { Inside[menu] = menu.Current.NativeWindowHandle; } catch { } stack.Push(new KeyValuePair<AutomationElement, int>(menu, 0)); }
    while (stack.Count > 0 && numbered.Count <= maxItems && text.Length < maxChars && clock.ElapsedMilliseconds < maxMs) {
      KeyValuePair<AutomationElement, int> next = stack.Pop();
      bool useful;
      string line = Describe(next.Key, out useful);
      if (useful && seen.Add(line)) {
        text.Append(new string(' ', Math.Min(next.Value, 8) * 2)).Append('[').Append(numbered.Count).Append("] ").Append(line).Append('\n');
        numbered.Add(next.Key);
      }
      List<AutomationElement> children = Children(next.Key, 200, "", clock, maxMs, ref cut);
      for (int i = children.Count - 1; i >= 0; i--) stack.Push(new KeyValuePair<AutomationElement, int>(children[i], next.Value + 1));
    }
    if (stack.Count > 0) text.Append("... more elements were not read\n");
    if (cut) text.Append("... entries of a long list that are out of view were not read\n");
    Remember(handle, numbered);
    return text.ToString();
  }
  /**
   * Find elements of one window by name, control type and automation id, up to 2000 elements and 5 seconds. Exact
   * name matches come first. Each match gets a number for Act. Returns lines [n] description, or "" for none.
   */
  public static string Find(long handle, string name, string role, string automationId, int limit) {
    AutomationElement root = Fresh(AutomationElement.FromHandle(new IntPtr(handle)));
    Inside.Clear(); Inside[root] = (int)handle;
    List<AutomationElement> numbered;
    if (!Numbered.TryGetValue(handle, out numbered)) { numbered = new List<AutomationElement>(); numbered.Add(null); }
    Remember(handle, numbered);
    string needle = Clean(name).ToLowerInvariant();
    string kind = (role ?? "").Trim().ToLowerInvariant();
    string id = (automationId ?? "").Trim();
    List<AutomationElement> exact = new List<AutomationElement>(), partial = new List<AutomationElement>();
    Stopwatch clock = Stopwatch.StartNew();
    Stack<AutomationElement> stack = new Stack<AutomationElement>();
    stack.Push(root);
    foreach (AutomationElement menu in OpenMenus(root)) { try { Inside[menu] = menu.Current.NativeWindowHandle; } catch { } stack.Push(menu); }
    int visited = 0;
    bool cut = false;
    while (stack.Count > 0 && visited < 2000 && clock.ElapsedMilliseconds < 5000 && exact.Count < limit) {
      AutomationElement e = stack.Pop(); visited++;
      try {
        AutomationElement.AutomationElementInformation info = Info(e);
        string type = info.ControlType.ProgrammaticName.Replace("ControlType.", "").ToLowerInvariant();
        bool typeOk = kind.Length == 0 || type == kind;
        bool idOk = id.Length == 0 || info.AutomationId == id;
        if (typeOk && idOk && e != root) {
          string n = Clean(info.Name).ToLowerInvariant();
          string v = "";
          object pattern;
          if (needle.Length > 0 && n != needle && Has(e, ValuePattern.Pattern, out pattern)) v = Clean(IsWhole(e) ? ((ValuePattern)pattern).Cached.Value : ((ValuePattern)pattern).Current.Value).ToLowerInvariant();
          if (needle.Length == 0 || n == needle) exact.Add(e);
          else if (n.Contains(needle) || (v.Length > 0 && v.Contains(needle))) partial.Add(e);
        }
      } catch { }
      List<AutomationElement> children = Children(e, 300, needle, clock, 5000, ref cut);
      for (int i = children.Count - 1; i >= 0; i--) stack.Push(children[i]);
    }
    exact.AddRange(partial);
    StringBuilder text = new StringBuilder();
    int shown = 0;
    foreach (AutomationElement e in exact) {
      if (shown >= limit) break;
      bool useful;
      string line = Describe(e, out useful);
      if (line.Length == 0) continue;
      int index = numbered.IndexOf(e);
      if (index < 1) { numbered.Add(e); index = numbered.Count - 1; }
      text.Append(shown < exact.Count - partial.Count ? "=" : "~").Append('[').Append(index).Append("] ").Append(line).Append('\n');
      shown++;
    }
    return text.ToString();
  }
  static AutomationElement Element(long handle, int index) {
    List<AutomationElement> numbered;
    if (!Numbered.TryGetValue(handle, out numbered) || index < 1 || index >= numbered.Count || numbered[index] == null)
      throw new Exception("element [" + index + "] is unknown for this window; read the window or find the element first");
    return numbered[index];
  }
  /** The line of a numbered control as it is now. A read would number the window anew, this does not. */
  public static string Line(long handle, int index) {
    bool useful;
    return Describe(Fresh(Element(handle, index)), out useful);
  }
  /**
   * Characters start to end of the text of a numbered control, a line each: the control's own line, the length of its
   * whole text (-1 when that is longer than was looked at) and the part as base64 of UTF-16, which keeps line ends.
   */
  public static string TextOf(long handle, int index, int start, int end) {
    AutomationElement e = Element(handle, index);
    string text = null, line = "";
    bool all = true;
    try {
      if (e.Current.IsPassword) throw new Exception("element [" + index + "] holds a password, which is not read");
      bool useful;
      line = Describe(Fresh(e), out useful);
      object p;
      if (e.TryGetCurrentPattern(ValuePattern.Pattern, out p)) text = ((ValuePattern)p).Current.Value;
      if (string.IsNullOrEmpty(text) && e.TryGetCurrentPattern(TextPattern.Pattern, out p)) {
        int most = Math.Max(end, TextLimit) + 1;
        text = ((TextPattern)p).DocumentRange.GetText(most);
        all = text.Length < most;
      }
    } catch (ElementNotAvailableException) {
      throw new Exception("element [" + index + "] no longer exists; read the window again");
    }
    if (text == null) throw new Exception("element [" + index + "] has no text to read in parts");
    int from = Math.Min(start, text.Length), to = Math.Min(end, text.Length);
    return line + "\n" + (all ? text.Length : -1) + "\n" + Convert.ToBase64String(Encoding.Unicode.GetBytes(text.Substring(from, to - from)));
  }
  /** Tab items anywhere in a window, including WinUI tab strips that the numbered read does not reach. */
  public static int CountTabs(long handle) {
    AutomationElement root = AutomationElement.FromHandle(new IntPtr(handle));
    return root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.TabItem)).Count;
  }
  /** Scroll an element of a list, tree or page into view, when its container can. */
  static bool Reveal(AutomationElement e) {
    try {
      object scroll;
      if (!e.TryGetCurrentPattern(ScrollItemPattern.Pattern, out scroll)) return false;
      ((ScrollItemPattern)scroll).ScrollIntoView();
      System.Threading.Thread.Sleep(150);
      return true;
    } catch { return false; }
  }
  /** The menus that the program of a window has open: Windows shows classic ones in windows of their own. */
  static List<AutomationElement> OpenMenus(AutomationElement root) {
    List<AutomationElement> menus = new List<AutomationElement>();
    try {
      Condition open = new AndCondition(new PropertyCondition(AutomationElement.ClassNameProperty, "#32768"),
        new PropertyCondition(AutomationElement.ProcessIdProperty, root.Current.ProcessId));
      foreach (AutomationElement menu in AutomationElement.RootElement.FindAll(TreeScope.Children, open)) menus.Add(Fresh(menu));
    } catch { }
    return menus;
  }
  /** The centre of a numbered element as x y, for a real click. */
  public static string Point(long handle, int index) {
    AutomationElement e = Fresh(Element(handle, index));
    int x, y;
    if (!Centre(e, out x, out y) && !(Reveal(e) && Centre(Fresh(Element(handle, index)), out x, out y))) throw new Exception("element [" + index + "] is off screen or hidden; scroll it into view or expand its parent first");
    return x + " " + y;
  }
  /**
   * Operate a numbered element through UI Automation: invoke, toggle, expand, collapse, select, set_value, focus.
   * Returns the element's line afterwards, or CLICK x y when the element supports no such pattern and a real
   * click at its centre should be used instead.
   */
  public static string Act(long handle, int index, string action, string value) {
    AutomationElement e = Element(handle, index);
    object p;
    try {
      if (action == "invoke") {
        if (e.TryGetCurrentPattern(InvokePattern.Pattern, out p)) ((InvokePattern)p).Invoke();
        else if (e.TryGetCurrentPattern(TogglePattern.Pattern, out p)) ((TogglePattern)p).Toggle();
        else if (e.TryGetCurrentPattern(SelectionItemPattern.Pattern, out p)) ((SelectionItemPattern)p).Select();
        else if (e.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out p)) ((ExpandCollapsePattern)p).Expand();
        else return "CLICK " + Point(handle, index);
      } else if (action == "toggle") {
        if (e.TryGetCurrentPattern(TogglePattern.Pattern, out p)) ((TogglePattern)p).Toggle(); else return "CLICK " + Point(handle, index);
      } else if (action == "expand" || action == "collapse") {
        if (!e.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out p)) return "CLICK " + Point(handle, index);
        if (action == "expand") ((ExpandCollapsePattern)p).Expand(); else ((ExpandCollapsePattern)p).Collapse();
      } else if (action == "select") {
        if (e.TryGetCurrentPattern(SelectionItemPattern.Pattern, out p)) ((SelectionItemPattern)p).Select(); else return "CLICK " + Point(handle, index);
      } else if (action == "set_value") {
        // A standard Win32 dialog (Save As, Open, Run) reads its edit boxes from typed input: a value set through UI
        // Automation shows in the box but the dialog does not notice it, and Save As then saves under the old name.
        // Typing goes through the keyboard, which the dialog does notice.
        if (e.Current.ControlType == ControlType.Edit && AutomationElement.FromHandle(new IntPtr(handle)).Current.ClassName == "#32770") return "TYPE " + Point(handle, index);
        if (e.TryGetCurrentPattern(ValuePattern.Pattern, out p) && !((ValuePattern)p).Current.IsReadOnly) ((ValuePattern)p).SetValue(value ?? "");
        else if (e.TryGetCurrentPattern(RangeValuePattern.Pattern, out p) && !((RangeValuePattern)p).Current.IsReadOnly) ((RangeValuePattern)p).SetValue(double.Parse(value ?? "0", System.Globalization.CultureInfo.InvariantCulture));
        else return "TYPE " + Point(handle, index);
      } else if (action == "focus") {
        e.SetFocus();
      } else throw new Exception("unknown element action " + action);
    } catch (ElementNotAvailableException) {
      throw new Exception("element [" + index + "] no longer exists; read the window again");
    } catch (InvalidOperationException error) {
      throw new Exception("the app refused " + action + " on element [" + index + "] (" + error.Message + "); try a click instead");
    }
    System.Threading.Thread.Sleep(150);
    bool useful;
    string line;
    try { line = Describe(Fresh(e), out useful); } catch { line = ""; }
    return line.Length == 0 ? "done; the element is gone now (a dialog or menu may have closed)" : line;
  }
}
}
'@
  } catch { }
}
`

/** Copy every clipboard format into a session variable, retrying while another app holds the clipboard open. */
const CLIPBOARD_SAVE = '$global:hackdevClipboard = $null; $global:hackdevClipboardSaved = $false; $missed = 0; for ($i = 0; $i -lt 10; $i++) { try { '
  + '$missed = 0; $d = [System.Windows.Forms.Clipboard]::GetDataObject(); if ($null -ne $d) { $c = New-Object System.Windows.Forms.DataObject; '
  + 'foreach ($f in $d.GetFormats($false)) { try { $v = $d.GetData($f, $false); if ($null -ne $v) { $c.SetData($f, $false, $v) } else { $missed++ } } catch { $missed++ } }; '
  + 'if ($c.GetFormats().Length -gt 0) { $global:hackdevClipboard = $c } }; '
  // A format that could not be copied would be lost by the paste, so the clipboard counts as unsaved and the text is typed instead.
  + '$global:hackdevClipboardSaved = $missed -eq 0; break } catch { Start-Sleep -Milliseconds 50 } }; '
  + "if ($global:hackdevClipboardSaved) { 'SAVED' } elseif ($missed -gt 0) { 'PARTIAL' } else { 'BUSY' }"

/** Put the saved clipboard back, or clear it when it held nothing; only after a successful save. */
const CLIPBOARD_RESTORE = '$r = $false; if ($global:hackdevClipboardSaved) { for ($i = 0; $i -lt 10; $i++) { try { if ($null -ne $global:hackdevClipboard) { '
  + '[System.Windows.Forms.Clipboard]::SetDataObject($global:hackdevClipboard, $true) } else { [System.Windows.Forms.Clipboard]::Clear() }; '
  + '$global:hackdevClipboard = $null; $r = $true; break } catch { Start-Sleep -Milliseconds 50 } } }; $global:hackdevClipboardSaved = $false; '
  + "if ($r) { 'RESTORED' } else { 'LOST' }"

/**
 * PowerShell that captures one area of the screen and reads its text with the OCR engine built into Windows 10 and
 * 11, printing one tab-separated `x y width height text` line per text line in desktop pixels. Areas up to 1600
 * pixels are enlarged twice first, which helps the engine read small interface text.
 * @param area - the area in virtual-desktop pixels.
 * @param handle - a window to capture as it draws itself instead of the screen copy, when it is behind others.
 * @returns the script.
 */
export function ocrScript(area: CaptureArea, handle?: number): string {
  const int = (value: number): string => String(Math.round(value))
  const scale = Math.max(area.width, area.height) <= 1600 ? 2 : 1
  return String.raw`if ($null -eq $global:hackdevAsTask) { Add-Type -AssemblyName System.Runtime.WindowsRuntime; `
    + String.raw`$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]; `
    + String.raw`$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]; `
    + String.raw`$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]; `
    + String.raw`$global:hackdevAsTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation*' })[0] }; `
    + String.raw`$await = { param($op, [Type]$type) $task = $global:hackdevAsTask.MakeGenericMethod($type).Invoke($null, @($op)); if (-not $task.Wait(15000)) { throw 'text recognition timed out' }; $task.Result }; `
    + String.raw`$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages(); `
    + String.raw`if ($null -eq $engine) { throw 'Windows has no text recognition language: add a language with the Optical character recognition feature in Settings > Time & language > Language & region' }; `
    + `$s = ${String(scale)}; $bx = ${int(area.x)}; $by = ${int(area.y)}; $bw = ${int(area.width)}; $bh = ${int(area.height)}; `
    + (handle === undefined ? SCREEN_CAPTURE : windowCapture(handle))
    + String.raw`if ($s -ne 1) { $big = New-Object System.Drawing.Bitmap(($bw * $s), ($bh * $s)); $bg = [System.Drawing.Graphics]::FromImage($big); `
    + String.raw`$bg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic; $bg.DrawImage($bmp, 0, 0, $big.Width, $big.Height); $bg.Dispose(); $bmp.Dispose(); $bmp = $big }; `
    + String.raw`$path = [IO.Path]::Combine([IO.Path]::GetTempPath(), 'hackdev-ocr-' + [Guid]::NewGuid().ToString('N') + '.png'); $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose(); `
    + String.raw`try { $file = & $await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($path)) ([Windows.Storage.StorageFile]); `
    + String.raw`$stream = & $await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream]); `
    + String.raw`try { $decoder = & $await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder]); `
    + String.raw`$soft = & $await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap]); `
    + String.raw`$result = & $await ($engine.RecognizeAsync($soft)) ([Windows.Media.Ocr.OcrResult]); $soft.Dispose() } finally { $stream.Dispose() } `
    + String.raw`} finally { Remove-Item -LiteralPath $path -ErrorAction SilentlyContinue }; `
    + String.raw`foreach ($line in $result.Lines) { $l = [double]::MaxValue; $t = [double]::MaxValue; $r = 0.0; $b = 0.0; `
    + String.raw`foreach ($word in $line.Words) { $wr = $word.BoundingRect; $l = [Math]::Min($l, $wr.X); $t = [Math]::Min($t, $wr.Y); $r = [Math]::Max($r, $wr.X + $wr.Width); $b = [Math]::Max($b, $wr.Y + $wr.Height) }; `
    + String.raw`$ws = @($line.Words | ForEach-Object { $wr = $_.BoundingRect; @([int]($bx + $wr.X / $s), [int]($by + $wr.Y / $s), [int]($wr.Width / $s), [int]($wr.Height / $s), ($_.Text -replace '\s+', '')) -join ',' }) -join [char]31; `
    + String.raw`@([int]($bx + $l / $s), [int]($by + $t / $s), [int](($r - $l) / $s), [int](($b - $t) / $s), (($line.Text -replace '\s+', ' ') + [char]30 + $ws)) -join [char]9 }`
}

/** The last non-empty line of script output. */
function lastLine(out: string): string {
  return out.trim().split(/\r?\n/u).at(-1)?.trim() ?? ''
}

/** Copy the area from the screen into $bmp. */
const SCREEN_CAPTURE = String.raw`$bmp = New-Object System.Drawing.Bitmap($bw, $bh); $g = [System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($bx, $by, 0, 0, $bmp.Size); $g.Dispose(); `

/**
 * Have one window draw itself into $bmp, so a window behind others is captured as it looks without moving it to the
 * front. A window that cannot draw itself this way (some GPU-rendered apps come out as one flat colour) prints BLANK
 * and ends the script.
 * @param handle - the window.
 * @returns the script fragment.
 */
export function windowCapture(handle: number): string {
  const id = String(Math.trunc(handle))
  return `$cb = [HackDev.Desk]::CaptureBounds(${id}); if ($null -eq $cb) { 'BLANK'; return }; `
    + String.raw`$full = New-Object System.Drawing.Bitmap($cb[0], $cb[1]); $g = [System.Drawing.Graphics]::FromImage($full); $hdc = $g.GetHdc(); `
    + `$ok = [HackDev.Desk]::PrintTo(${id}, $hdc); `
    + String.raw`$g.ReleaseHdc($hdc); $g.Dispose(); if (-not $ok) { $full.Dispose(); 'BLANK'; return }; `
    + String.raw`if ($cb[2] -gt 0 -or $cb[3] -gt 0 -or $cb[4] -lt $cb[0] -or $cb[5] -lt $cb[1]) { `
    + String.raw`$bmp = $full.Clone((New-Object System.Drawing.Rectangle($cb[2], $cb[3], $cb[4], $cb[5])), $full.PixelFormat); $full.Dispose() `
    + String.raw`} else { $bmp = $full }; $bw = $bmp.Width; $bh = $bmp.Height; $first = $bmp.GetPixel(0, 0).ToArgb(); $flat = $true; `
    + String.raw`for ($i = 1; $i -le 12 -and $flat; $i++) { for ($j = 1; $j -le 12; $j++) { `
    + String.raw`if ($bmp.GetPixel([Math]::Min($bw - 1, [int]($bw * $i / 13)), [Math]::Min($bh - 1, [int]($bh * $j / 13))).ToArgb() -ne $first) { $flat = $false; break } } }; `
    + String.raw`if ($flat) { $bmp.Dispose(); 'BLANK'; return }; `
}

/** Words after the line text: `x,y,width,height,text` records split by U+001F. */
function parseOcrWords(field: string): OcrWord[] {
  const words: OcrWord[] = []
  for (const record of field.split('\u001f')) {
    const [x, y, width, height, ...rest] = record.split(',')
    const text = rest.join(',').trim()
    const numbers = [x, y, width, height].map(Number)
    if (text.length === 0 || numbers.some(value => !Number.isFinite(value))) continue
    words.push({ text, x: numbers[0] ?? 0, y: numbers[1] ?? 0, width: numbers[2] ?? 0, height: numbers[3] ?? 0 })
  }
  return words
}

/**
 * Parse tab-separated OCR lines: x, y, width, height, text, and optionally the line's word boxes after a U+001E.
 * @param out - script output.
 * @returns the lines with text.
 */
export function parseOcrLines(out: string): OcrLine[] {
  const lines: OcrLine[] = []
  for (const row of out.split(/\r?\n/u)) {
    const [x, y, width, height, ...rest] = row.split('\t')
    const [rawText = '', wordField] = rest.join(' ').split('\u001e')
    const text = rawText.trim()
    if (text.length === 0 || x === undefined || y === undefined || width === undefined || height === undefined) continue
    const numbers = [x, y, width, height].map(Number)
    if (numbers.some(value => !Number.isFinite(value))) continue
    const words = wordField === undefined ? [] : parseOcrWords(wordField)
    lines.push({
      text, x: numbers[0] ?? 0, y: numbers[1] ?? 0, width: numbers[2] ?? 0, height: numbers[3] ?? 0,
      ...words.length > 0 ? { words } : {},
    })
  }
  return lines
}

/**
 * Group `tesseract ... tsv` word rows into lines in desktop pixels.
 * @param tsv - tesseract TSV output (level, page, block, paragraph, line, word, left, top, width, height, conf, text).
 * @param originX - desktop x of the image's left edge.
 * @param originY - desktop y of the image's top edge.
 * @returns the recognized lines in reading order.
 */
export function parseTesseractTsv(tsv: string, originX: number, originY: number): OcrLine[] {
  const lines = new Map<string, { words: string[]; boxes: OcrWord[]; left: number; top: number; right: number; bottom: number }>()
  for (const row of tsv.split(/\r?\n/u).slice(1)) {
    const cells = row.split('\t')
    if (cells.length < 12 || cells[0] !== '5') continue
    const text = (cells.slice(11).join(' ')).trim()
    if (text.length === 0 || Number(cells[10]) < 0) continue
    const [left, top, width, height] = cells.slice(6, 10).map(Number)
    if (left === undefined || top === undefined || width === undefined || height === undefined) continue
    const key = cells.slice(1, 5).join('.')
    const line = lines.get(key)
    const box: OcrWord = { text, x: originX + left, y: originY + top, width, height }
    if (line === undefined) lines.set(key, { words: [text], boxes: [box], left, top, right: left + width, bottom: top + height })
    else {
      line.words.push(text)
      line.boxes.push(box)
      line.left = Math.min(line.left, left)
      line.top = Math.min(line.top, top)
      line.right = Math.max(line.right, left + width)
      line.bottom = Math.max(line.bottom, top + height)
    }
  }
  return [...lines.values()].map(line => ({
    text: line.words.join(' '), x: originX + line.left, y: originY + line.top, width: line.right - line.left, height: line.bottom - line.top,
    words: line.boxes,
  }))
}

/**
 * PowerShell that starts an installed app by its Start-menu name (exact, then prefix, then fragment, shortest name
 * first), or else runs the name as a command such as `notepad` or `winword`, and prints what it started.
 * @param app - app name or command.
 * @returns the script.
 */
export function launchScript(app: string): string {
  return `$q = ${psQuote(app.trim())}; $all = @(); try { $all = @(Get-StartApps) } catch { }; `
    + '$m = @($all | Where-Object { $_.Name -eq $q }); '
    + 'if ($m.Count -eq 0) { $m = @($all | Where-Object { $_.Name -like ($q + \'*\') } | Sort-Object { $_.Name.Length }) }; '
    + 'if ($m.Count -eq 0) { $m = @($all | Where-Object { $_.Name -like (\'*\' + $q + \'*\') } | Sort-Object { $_.Name.Length }) }; '
    + 'if ($m.Count -gt 0) { Start-Process -FilePath (\'shell:AppsFolder\\\' + $m[0].AppID); \'Started \' + $m[0].Name + \' from the Start menu\' } '
    + 'else { try { Start-Process -FilePath $q -ErrorAction Stop; \'Started the command \' + $q } catch { '
    + '$near = @($all | Where-Object { $n = $_.Name; @($q -split \'\\s+\' | Where-Object { $_.Length -gt 2 -and $n -like (\'*\' + $_ + \'*\') }).Count -gt 0 } | Select-Object -First 8 -ExpandProperty Name); '
    + 'throw (\'no installed app is named like "\' + $q + \'" and it is not a command\' + $(if ($near.Count -gt 0) { \'; similar apps: \' + ($near -join \', \') } else { \'; check the name in the Start menu\' })) } }'
}

/** Programs of Windows whose command is not their name. */
const WINDOWS_COMMANDS: Readonly<Record<string, string>> = { paint: 'mspaint', wordpad: 'write', 'file explorer': 'explorer', word: 'winword', powerpoint: 'powerpnt' }

/**
 * PowerShell that opens a file in one installed app. The Start menu starts apps without a file, so the program behind
 * the entry is started, or for a packaged app its command.
 * @param app - app name or command.
 * @param file - path or address to open.
 * @returns the script.
 */
export function openWithScript(app: string, file: string): string {
  const command = WINDOWS_COMMANDS[app.trim().toLowerCase()] ?? app.trim()
  return `$q = ${psQuote(app.trim())}; $c = ${psQuote(command)}; $f = ${psQuote(file)}; $exe = ''; `
    + 'try { $items = @((New-Object -ComObject Shell.Application).NameSpace(\'shell:AppsFolder\').Items()); '
    + '$m = @($items | Where-Object { $_.Name -eq $q }) + @($items | Where-Object { $_.Name -like ($q + \'*\') } | Sort-Object { $_.Name.Length }); '
    + 'foreach ($i in $m) { $t = [string]$i.ExtendedProperty(\'System.Link.TargetParsingPath\'); if ($t -like \'*.exe\' -and (Test-Path -LiteralPath $t)) { $exe = $t; break } } } catch { }; '
    + 'if ($exe -eq \'\') { if ($c -notlike \'*.exe\') { $c += \'.exe\' }; $g = Get-Command -Name $c -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1; if ($g) { $exe = $g.Source } }; '
    + 'if ($exe -eq \'\') { throw (\'no program was found for "\' + $q + \'" that takes a file; start the app and use its own Open command\') }; '
    + 'Start-Process -FilePath $exe -ArgumentList (\'"\' + $f + \'"\') -ErrorAction Stop; \'Opened \' + $f + \' in \' + $q'
}

/** Every monitor as JSON, read fresh from Windows: device name, whether primary, and bounds in physical pixels. */
const LIST_SCREENS = '@([HackDev.Desk]::Monitors()) | ConvertTo-Json -Compress'

/**
 * Quote a value for a single-quoted PowerShell string.
 * @param value - the text to quote.
 * @returns the quoted literal.
 */
export function psQuote(value: string): string {
  // PowerShell also ends a single-quoted string at the curly single quotes U+2018 to U+201B, so each is doubled too;
  // otherwise text such as "don’t" from a web page would close the string and run the rest as code.
  return `'${value.replace(/['‘’‚‛]/gu, quote => quote + quote)}'`
}

/** Parse JSON that PowerShell writes for one object or an array of them. */
function jsonList<T>(out: string): T[] {
  const text = out.trim()
  if (text.length === 0) return []
  const parsed = JSON.parse(text) as T | T[]
  return Array.isArray(parsed) ? parsed : [parsed]
}

/**
 * Scale that fits `width` x `height` inside `maxDimension`.
 * @param width - the image width.
 * @param height - the image height.
 * @param maxDimension - the longest side allowed.
 * @returns the scale, at most 1.
 */
export function fitScale(width: number, height: number, maxDimension: number): number {
  const longest = Math.max(width, height)
  return longest <= maxDimension ? 1 : maxDimension / longest
}

/** SendInput mouse flags for pressing and releasing each button. */
const BUTTON_FLAGS: Readonly<Record<PointerButton, readonly [number, number]>> = {
  left: [0x2, 0x4], right: [0x8, 0x10], middle: [0x20, 0x40],
}

/** How the Windows backend reaches windows of apps that run as administrator. */
export interface WindowsBackendOptions {
  /** `ask` (default) starts the administrator helper when needed, after the person approves the UAC prompt; `off` refuses. */
  elevation?: 'ask' | 'off'
  /** Starts the helper; replaceable in tests. Defaults to "Run as administrator" through the PowerShell session. */
  launchHelper?: HelperLauncher
  /** Helper connection settings. */
  helper?: { connectTimeoutMs?: number }
  /**
   * How long after the last input the display is kept awake and the idle lock held off, in milliseconds. Defaults to
   * 10 minutes with the built-in PowerShell session and 0 (off) with a replaced script runner.
   */
  keepAwakeMs?: number
}

/** Model-facing message for a declined UAC prompt. */
const DECLINED = 'the person declined the administrator prompt, so input to the administrator window was not sent'

/** Model-facing message for a UAC prompt nobody answered in time. */
const UNANSWERED = 'nobody answered the administrator prompt in time, so input to the administrator window was not sent'

/**
 * Load PowerShell modules only from the system folder, which only administrators can change. A module in the user's
 * own module folder could otherwise stand in for a built-in command such as Start-Process.
 */
const SYSTEM_MODULES = "$env:PSModulePath = [IO.Path]::Combine($PSHOME, 'Modules')"

/**
 * The command that starts the helper process and prints its id, or `DECLINED` when the person declines the UAC
 * prompt. A declined prompt is recognized by Win32 error 1223 (ERROR_CANCELLED), whatever language Windows shows
 * its message in.
 * @param encoded - the bootstrap as a base64 UTF-16 `-EncodedCommand` value.
 * @param verb - `RunAs` for the UAC prompt; `Open` starts the helper unelevated, for tests.
 * @returns the PowerShell command.
 */
export function helperStartCommand(encoded: string, verb: 'RunAs' | 'Open'): string {
  return `${SYSTEM_MODULES}; try { (Start-Process -PassThru -FilePath powershell.exe${verb === 'RunAs' ? ' -Verb RunAs' : ''} -WindowStyle Hidden `
    + `-ArgumentList '-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand','${encoded}').Id } catch { `
    + '$e = $_.Exception; while ($null -ne $e -and -not ($e -is [System.ComponentModel.Win32Exception])) { $e = $e.InnerException }; '
    + "if ($null -ne $e -and $e.NativeErrorCode -eq 1223) { 'DECLINED' } else { throw } }"
}

/** How long the person has to answer the UAC prompt for the administrator helper. */
const ELEVATION_PROMPT_MS = 120_000

/** Marker the normal session prints instead of acting when the target window needs the administrator helper. */
const NEEDS_ELEVATION = 'HACKDEV_NEEDS_ELEVATION'

/**
 * The short command that starts the administrator helper. It runs the helper script only when the file's SHA-256
 * matches, from the very bytes it checked. Hardened for an elevated start: before any command runs, modules load
 * only from the system folder (a same-user module folder could otherwise shadow a cmdlet), and compilation uses a
 * temporary folder only administrators and SYSTEM can write to (the user's %TEMP% would let another process swap
 * the compiled helper).
 * @param file - path of the helper script.
 * @param hash - uppercase hex SHA-256 of its bytes.
 * @param harden - lock down modules and the compile folder; off only for unelevated test starts.
 * @returns the PowerShell command.
 */
export function helperBootstrap(file: string, hash: string, harden: boolean): string {
  const lockdown = harden
    ? "$env:PSModulePath = [IO.Path]::Combine($PSHOME, 'Modules'); "
      + "$t = [IO.Path]::Combine([Environment]::GetFolderPath('Windows'), 'Temp', 'hackdev-' + [Guid]::NewGuid().ToString('N')); "
      + '$a = [System.Security.AccessControl.DirectorySecurity]::new(); $a.SetAccessRuleProtection($true, $false); '
      + "foreach ($id in 'S-1-5-32-544', 'S-1-5-18') { $a.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new("
      + "[System.Security.Principal.SecurityIdentifier]::new($id), 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow')) }; "
      + '[void][IO.Directory]::CreateDirectory($t, $a); $env:TMP = $t; $env:TEMP = $t; '
    : '$t = $null; '
  return lockdown
    + `$b = [IO.File]::ReadAllBytes(${psQuote(file)}); `
    + `if (([BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($b)) -replace '-', '') -ne '${hash}') { exit 1 }; `
    + 'try { & ([scriptblock]::Create([Text.Encoding]::UTF8.GetString($b))) } finally { if ($null -ne $t) { try { [IO.Directory]::Delete($t, $true) } catch { } } }'
}

/**
 * Start the administrator helper through Windows' own "Run as administrator" prompt. The helper script goes to a
 * temporary file and a short bootstrap runs it only when its SHA-256 matches, from the bytes it checked, so a file
 * swapped after writing is refused. The wait for the person's answer runs in its own short-lived PowerShell
 * process, so it never holds up other desktop steps and cancelling it stops nothing but that wait.
 * @param verb - `RunAs` for the UAC prompt; `Open` starts the same helper unelevated, for tests.
 * @returns the launcher.
 */
export function uacLauncher(verb: 'RunAs' | 'Open' = 'RunAs'): HelperLauncher {
  return async (script, signal) => {
    signal?.throwIfAborted()
    const directory = await mkdtemp(join(tmpdir(), 'hackdev-admin-'))
    const file = join(directory, 'helper.ps1')
    const bytes = Buffer.from(script, 'utf8')
    await writeFile(file, bytes)
    // Removed shortly after the helper starts, and in any case when this process exits.
    const removeOnExit = (): void => { rmSync(directory, { recursive: true, force: true }) }
    process.once('exit', removeOnExit)
    const hash = createHash('sha256').update(bytes).digest('hex').toUpperCase()
    const bootstrap = helperBootstrap(file, hash, verb === 'RunAs')
    const encoded = Buffer.from(bootstrap, 'utf16le').toString('base64')
    const start = helperStartCommand(encoded, verb)
    try {
      const id = await new Promise<string>((resolve, reject) => {
        execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', start], {
          timeout: ELEVATION_PROMPT_MS, windowsHide: true, ...signal === undefined ? {} : { signal },
        }, (error, stdout, stderr) => {
          if (error === null) resolve(stdout)
          else if (error.killed && signal?.aborted !== true) reject(new CuaDriverError(UNANSWERED, 'CUA_DRIVER_REJECTED', { cause: error }))
          // The command line holds the whole encoded helper bootstrap, so only stderr or the exit code is reported.
          else reject(new CuaDriverError(stderr.trim() || `the administrator helper did not start (exit code ${String(error.code)})`, 'CUA_DRIVER_FAILED', { cause: error }))
        })
      })
      if (id.trim() === 'DECLINED') throw new CuaDriverError(DECLINED, 'CUA_DRIVER_REJECTED')
      return Number(id.trim())
    } catch (error) {
      if (signal?.aborted === true) {
        if (signal.reason instanceof Error) throw signal.reason
        throw /* plain-error: Fallback cancellation Error when AbortSignal carries a non-Error reason. */ new Error(
          'the administrator prompt wait was cancelled',
        )
      }
      throw error
    } finally {
      // The helper reads the script once at start; give it a moment, then remove the file.
      setTimeout(() => {
        process.off('exit', removeOnExit)
        void rm(directory, { recursive: true, force: true }).catch(() => {})
      }, 30_000).unref()
    }
  }
}

/**
 * Windows backend through one reused Windows PowerShell session and .NET, which every Windows 10 and 11 has. Real
 * input for a window of an app that runs as administrator goes through the administrator helper.
 * @param run - script runner; defaults to a persistent session with the native helper loaded.
 * @param options - administrator helper settings.
 * @returns the backend.
 */
export function windowsBackend(run?: ScriptRunner, options: WindowsBackendOptions = {}): DisplayBackend {
  const host = run === undefined ? new PowerShellHost(WINDOWS_PRELUDE) : undefined
  const ps = (script: string, timeoutMs?: number, signal?: AbortSignal): Promise<string> => {
    if (run !== undefined) {
      signal?.throwIfAborted()
      return run(script)
    }
    return (host as PowerShellHost).run(script, timeoutMs, signal)
  }
  const int = (value: number): string => String(Math.round(value))
  let elevated: ElevatedInput | undefined
  let pasting: Promise<void> = Promise.resolve()
  // While the agent operates the desktop the screen must not lock under it: every 50 seconds, until keepAwakeMs after
  // the last input, the session asks Windows to keep the display on and resets the idle timer.
  const keepAwakeMs = options.keepAwakeMs ?? (run === undefined ? 10 * 60_000 : 0)
  let awakeUntil = 0
  let awakeTimer: NodeJS.Timeout | undefined
  const stayAwake = (): void => {
    if (keepAwakeMs <= 0) return
    awakeUntil = Date.now() + keepAwakeMs
    if (awakeTimer !== undefined) return
    const tick = (): void => {
      const on = Date.now() < awakeUntil
      void ps(`[HackDev.Desk]::KeepAwake(${String(on)})`).catch(() => {})
      if (!on) {
        clearInterval(awakeTimer)
        awakeTimer = undefined
      }
    }
    awakeTimer = setInterval(tick, 50_000)
    awakeTimer.unref()
    tick()
  }
  /**
   * Perform input in the normal session, or through the administrator helper when the window that receives it
   * (the foreground window, or the one under `at`) belongs to an app running as administrator.
   */
  const input = async (
    ops: readonly InputOp[],
    at?: { x: number; y: number } | { handle: number },
    signal?: AbortSignal,
  ): Promise<void> => {
    // Typing paces each character (a few milliseconds, longer after a word break), so long text needs more time.
    const typed = ops.reduce((sum, op) => sum + (op.op === 'text' ? op.text.length : 0), 0)
    let check: string
    if (at === undefined) check = '[HackDev.Desk]::ForegroundNeedsElevation()'
    else if ('handle' in at) check = `[HackDev.Desk]::WindowNeedsElevation(${int(at.handle)})`
    else check = `[HackDev.Desk]::PointNeedsElevation(${int(at.x)}, ${int(at.y)})`
    stayAwake()
    const out = await ps(`if (${check}) { '${NEEDS_ELEVATION}' } else { ${ops.map(opScript).join('; ')} }`, 30_000 + typed * 30, signal)
    if (out.trim() !== NEEDS_ELEVATION) return
    await helper().run(ops, signal)
  }
  /** The administrator helper client, or a refusal when the helper is turned off. */
  const helper = (): ElevatedInput => {
    if (options.elevation === 'off') {
      throw new CuaDriverError(
        'the target window belongs to an app running as administrator, and the administrator helper is turned off; '
        + 'ask the person to do this step or to run Hack Dev Code as administrator',
        'CUA_DRIVER_REJECTED',
      )
    }
    elevated ??= new ElevatedInput(DESK_CSHARP, options.launchHelper ?? uacLauncher(), ps, options.helper)
    return elevated
  }
  const buttons = (button: PointerButton): { down: number; up: number } => ({ down: BUTTON_FLAGS[button][0], up: BUTTON_FLAGS[button][1] })
  return {
    async list() {
      return jsonList<Omit<DisplayInfo, 'index'>>(await ps(LIST_SCREENS)).map((display, index) => ({ index, ...display }))
    },
    async capture(path, area, maxDimension) {
      const bounds = area === undefined ? '[System.Windows.Forms.SystemInformation]::VirtualScreen' : `New-Object System.Drawing.Rectangle(${int(area.x)}, ${int(area.y)}, ${int(area.width)}, ${int(area.height)})`
      const out = await ps(`$b = ${bounds}; $bmp = New-Object System.Drawing.Bitmap($b.Width, $b.Height); $g = [System.Drawing.Graphics]::FromImage($bmp); `
        + '$g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size); $g.Dispose(); '
        + `$s = [Math]::Min(1.0, ${int(maxDimension)} / [double][Math]::Max($b.Width, $b.Height)); $w = [int][Math]::Round($b.Width * $s); $h = [int][Math]::Round($b.Height * $s); `
        + 'if ($s -lt 1.0) { $small = New-Object System.Drawing.Bitmap($w, $h); $sg = [System.Drawing.Graphics]::FromImage($small); '
        + '$sg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic; $sg.DrawImage($bmp, 0, 0, $w, $h); $sg.Dispose(); $bmp.Dispose(); $bmp = $small }; '
        + `$bmp.Save(${psQuote(path)}, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose(); "$w $h $s"`)
      const [width, height, scale] = out.trim().split(/\s+/u).map(Number)
      return { width: width ?? 0, height: height ?? 0, scale: scale ?? 1 }
    },
    async pointer(x, y, button, count, modifiers, signal) {
      const ops: InputOp[] = [{ op: 'move', x, y }, { op: 'sleep', ms: 40 }]
      if (button !== 'none') ops.push({ op: 'click', mods: modifiers?.vk ?? [], ...buttons(button), count })
      await input(ops, { x, y }, signal)
    },
    async drag(fromX, fromY, toX, toY, button, signal) {
      await input([{ op: 'drag', x1: fromX, y1: fromY, x2: toX, y2: toY, ...buttons(button) }], { x: fromX, y: fromY }, signal)
    },
    async scroll(x, y, clicks, horizontal, signal) {
      await input([{ op: 'wheel', x, y, clicks, horizontal }], { x, y }, signal)
    },
    async pressButton(x, y, pressed, down, signal) {
      const [downFlag, upFlag] = BUTTON_FLAGS[pressed]
      const flag = { op: 'button' as const, flag: down ? downFlag : upFlag }
      // Without a point the button changes where the pointer already is.
      if (x === undefined || y === undefined) await input([flag], undefined, signal)
      else await input([{ op: 'move', x, y }, { op: 'sleep', ms: 40 }, flag], { x, y }, signal)
    },
    async holdKeys(chord, down, signal) {
      await input([{ op: down ? 'keys-down' : 'keys-up', vks: chord.vk }], undefined, signal)
    },
    async keys(chords, signal) {
      const ops = chords.flatMap((chord, index): InputOp[] => index === 0 ? [{ op: 'chord', vks: chord.vk }] : [{ op: 'sleep', ms: 60 }, { op: 'chord', vks: chord.vk }])
      await input(ops, undefined, signal)
    },
    type(text, paste, signal) {
      if (paste !== true) return input([{ op: 'text', text }], undefined, signal)
      // Pastes run one at a time: each one saves, replaces and restores the same clipboard.
      const next = pasting.then(async () => {
        // Everything that can wait or be cancelled happens while the clipboard is still untouched: choosing the route
        // and, for an administrator window, starting the helper with its UAC prompt.
        const route = await ps(`if ([HackDev.Desk]::ForegroundNeedsElevation()) { '${NEEDS_ELEVATION}' }`, undefined, signal)
        if (route.trim() === NEEDS_ELEVATION) await helper().prepare(signal)
        signal?.throwIfAborted()
        // The clipboard belongs to the person: copy every format it holds, and put them back (or clear it) after the
        // paste. The copy stays inside the PowerShell session; it never passes through this process or the model.
        // When the clipboard cannot be fully read (another app holds it, or a format cannot be copied), type instead
        // rather than risk losing its content. From here on nothing is cancelled, so the restore always runs.
        const saved = await ps(`${CLIPBOARD_SAVE}; if ($global:hackdevClipboardSaved) { `
          + `[System.Windows.Forms.Clipboard]::SetText([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(text, 'utf8').toString('base64')}'))) }`)
        if (saved.trim() !== 'SAVED') {
          await input([{ op: 'text', text }], undefined, signal)
          return
        }
        let failure: Error | undefined
        try {
          // Slow apps (Electron, remote sessions, large pastes) read the clipboard after the key press returns.
          await input([{ op: 'chord', vks: [0x11, 0x56] }, { op: 'sleep', ms: 600 + Math.min(2400, Math.round(text.length / 20)) }])
        } catch (error) {
          failure = error instanceof Error
            ? error
            : /* plain-error: Normalize non-Error thrown value into an Error. */ new Error(String(error))
        }
        const restored = (await ps(CLIPBOARD_RESTORE).catch(() => '')).trim() === 'RESTORED'
        if (failure !== undefined) {
          throw new CuaDriverError(
            `the paste failed (${failure.message})${restored ? '' : ', and the clipboard\'s earlier content could not be put back'}`,
            'CUA_DRIVER_FAILED',
            { cause: failure },
          )
        }
        if (!restored) {
          throw new CuaDriverError(
            'the text was pasted, but the clipboard\'s earlier content could not be put back',
            'CUA_DRIVER_FAILED',
          )
        }
      })
      pasting = next.catch(() => {})
      return next
    },
    async windows() {
      return jsonList<WindowInfo>(await ps('@([HackDev.Desk]::Windows()) | ConvertTo-Json -Compress'))
    },
    async windowAt(x, y) {
      return Number((await ps(`[HackDev.Desk]::TopAt(${int(x)}, ${int(y)})`)).trim()) || 0
    },
    async setup() {
      return windowsSetup(parseProbe(await ps(WINDOWS_PROBE, 30_000)))
    },
    async window(handle, action, signal) {
      await input([{ op: 'act', handle, action }], { handle }, signal)
    },
    async open(target) {
      const safe = assertSafeOpenTarget(target)
      await ps(`Start-Process -FilePath ${psQuote(safe)}`)
    },
    async readText(handle) {
      return ps(`${UIA_CHECK}[HackDev.Uia]::Read(${int(handle)}, 300, 8000, 4000)`)
    },
    async tabCount(handle) {
      return Number((await ps(`${UIA_CHECK}[HackDev.Uia]::CountTabs(${int(handle)})`)).trim())
    },
    async place(handle, x, y, width, height, signal) {
      await input([{ op: 'place', handle, x, y, width, height }], { handle }, signal)
    },
    async launch(app, file) {
      return ps(file === undefined ? launchScript(app) : openWithScript(app, file), 20_000)
    },
    async findElements(handle, query) {
      return ps(`${UIA_CHECK}[HackDev.Uia]::Find(${int(handle)}, ${psQuote(query.name ?? '')}, ${psQuote(query.role ?? '')}, ${psQuote(query.automationId ?? '')}, 15)`, 15_000)
    },
    async elementAction(handle, index, action, value) {
      return ps(`${UIA_CHECK}[HackDev.Uia]::Act(${int(handle)}, ${int(index)}, '${action}', ${psQuote(value ?? '')})`, 15_000)
    },
    async elementLine(handle, index) {
      return (await ps(`${UIA_CHECK}[HackDev.Uia]::Line(${int(handle)}, ${int(index)})`, 15_000)).trim()
    },
    async elementText(handle, index, from, count, margin) {
      const start = Math.max(0, from - margin)
      const out = await ps(`${UIA_CHECK}[HackDev.Uia]::TextOf(${int(handle)}, ${int(index)}, ${int(start)}, ${int(from + count + margin)})`, 15_000)
      const [line = '', length = '', data = ''] = out.split(/\r?\n/u)
      const wide = Buffer.from(data, 'base64').toString('utf16le')
      const at = Math.min(from - start, wide.length)
      let end = Math.min(at + count, wide.length)
      // A character of two units stays whole.
      if (end < wide.length && end > at && (wide.charCodeAt(end - 1) & 0xFC00) === 0xD800) end -= 1
      const total = Number(length)
      return {
        line, from: start + at, to: start + end, total: total >= 0 ? total : undefined,
        text: wide.slice(at, end), before: wide.slice(0, at), after: wide.slice(end),
      }
    },
    async elementPoint(handle, index) {
      const [x, y] = (await ps(`${UIA_CHECK}[HackDev.Uia]::Point(${int(handle)}, ${int(index)})`)).trim().split(/\s+/u).map(Number)
      if (x === undefined || y === undefined || !Number.isFinite(x) || !Number.isFinite(y)) {
        throw new CuaDriverError(`element [${String(index)}] has no position on screen`, 'CUA_DRIVER_UNAVAILABLE')
      }
      return { x, y }
    },
    async ocr(area) {
      return parseOcrLines(await ps(ocrScript(area), 30_000))
    },
    async ocrWindow(window) {
      const out = await ps(ocrScript(window, window.handle), 30_000)
      return lastLine(out) === 'BLANK' ? undefined : parseOcrLines(out)
    },
    async captureWindow(path, window, maxDimension) {
      const out = await ps(`$bw = ${int(window.width)}; $bh = ${int(window.height)}; ${windowCapture(window.handle)}`
        + `$s = [Math]::Min(1.0, ${int(maxDimension)} / [double][Math]::Max($bw, $bh)); $w = [int][Math]::Round($bw * $s); $h = [int][Math]::Round($bh * $s); `
        + 'if ($s -lt 1.0) { $small = New-Object System.Drawing.Bitmap($w, $h); $sg = [System.Drawing.Graphics]::FromImage($small); '
        + '$sg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic; $sg.DrawImage($bmp, 0, 0, $w, $h); $sg.Dispose(); $bmp.Dispose(); $bmp = $small }; '
        + `$bmp.Save(${psQuote(path)}, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose(); "$w $h $s"`)
      const last = lastLine(out)
      if (last === 'BLANK') return undefined
      // Only the last line is the size; drawing calls can print before it.
      const [width, height, scale] = last.split(/\s+/u).map(Number)
      return { width: width ?? 0, height: height ?? 0, scale: scale ?? 1 }
    },
    close() {
      if (awakeTimer !== undefined) clearInterval(awakeTimer)
      awakeTimer = undefined
      elevated?.close()
      host?.close()
    },
  }
}

/** Script prefix that fails with a readable message where UI Automation could not be loaded. */
const UIA_CHECK = "if (-not ('HackDev.Uia' -as [type])) { throw 'UI Automation is not available on this system' }; "

/**
 * Parse `xrandr --query` monitor lines such as `HDMI-1 connected primary 1920x1080+1920+0 ...`.
 * @param text - xrandr output.
 * @returns the active displays.
 */
export function parseXrandr(text: string): DisplayInfo[] {
  const displays: DisplayInfo[] = []
  for (const line of text.split(/\r?\n/u)) {
    const [, name, primary, width, height, x, y] = /^(\S+) connected (primary )?(\d+)x(\d+)\+(-?\d+)\+(-?\d+)/u.exec(line) ?? []
    if (name === undefined || width === undefined || height === undefined || x === undefined || y === undefined) continue
    displays.push({
      index: displays.length, name, primary: primary !== undefined,
      x: Number(x), y: Number(y), width: Number(width), height: Number(height),
    })
  }
  return displays
}

/**
 * Parse `wmctrl -lpG` lines: id, desktop, pid, x, y, width, height, host, title.
 * @param text - wmctrl output.
 * @param active - X11 id of the focused window, or undefined.
 * @returns the windows on a desktop (sticky panels with desktop -1 are left out).
 */
export function parseWmctrl(text: string, active?: number): WindowInfo[] {
  const windows: WindowInfo[] = []
  for (const line of text.split(/\r?\n/u)) {
    const match = /^(0x[0-9a-f]+)\s+(-?\d+)\s+(\d+)\s+(-?\d+)\s+(-?\d+)\s+(\d+)\s+(\d+)\s+\S+\s*(.*)$/iu.exec(line)
    if (match === null || match[2] === '-1') continue
    const handle = Number.parseInt(match[1] ?? '0', 16)
    windows.push({
      handle, pid: Number(match[3]), process: '', title: (match[8] ?? '').trim(),
      x: Number(match[4]), y: Number(match[5]), width: Number(match[6]), height: Number(match[7]),
      minimized: false, foreground: handle === active,
    })
  }
  return windows
}

/**
 * Shell script that prints `id x y left right top bottom` for each X11 window id it is given: where the window's
 * content really is (xwininfo) and the frame the window manager draws around it (_NET_FRAME_EXTENTS). wmctrl and
 * xdotool add the frame's offset inside its parent a second time under reparenting window managers such as Mutter.
 */
export const X11_GEOMETRY = 'for id in "$@"; do '
  + 'g=$(xwininfo -id "$id" 2>/dev/null | awk \'/Absolute upper-left X/{x=$4} /Absolute upper-left Y/{y=$4} END{print x" "y}\'); '
  + 'e=$(xprop -id "$id" _NET_FRAME_EXTENTS 2>/dev/null | sed -n \'s/.*= *//p\' | tr -d \',\'); '
  + 'echo "$id $g $e"; done'

/**
 * Put X11 windows where they really are: each window's rectangle becomes its frame (content plus title bar and
 * borders), and its content area is kept for captures.
 * @param windows - windows from wmctrl.
 * @param geometry - X11_GEOMETRY output; a window it does not cover keeps wmctrl's numbers.
 * @returns the windows, and the content area and frame extents of each corrected one.
 */
export function applyX11Geometry(
  windows: readonly WindowInfo[], geometry: string,
): { windows: WindowInfo[]; clients: Map<number, CaptureArea>; frames: Map<number, FrameExtents> } {
  const found = new Map<number, number[]>()
  for (const line of geometry.split(/\r?\n/u)) {
    const [id, ...numbers] = line.trim().split(/\s+/u)
    const values = numbers.map(Number)
    const position = values.slice(0, 2)
    if (id === undefined || !/^0x[0-9a-f]+$/iu.test(id) || position.length < 2 || position.some(value => !Number.isFinite(value))) continue
    found.set(Number.parseInt(id, 16), values)
  }
  const clients = new Map<number, CaptureArea>()
  const frames = new Map<number, FrameExtents>()
  const placed = windows.map((window) => {
    const values = found.get(window.handle)
    if (values === undefined) return window
    const [x = 0, y = 0, left = 0, right = 0, top = 0, bottom = 0] = values.map(value => Number.isFinite(value) ? value : 0)
    clients.set(window.handle, { x, y, width: window.width, height: window.height })
    frames.set(window.handle, { left, right, top, bottom })
    return { ...window, x: x - left, y: y - top, width: window.width + left + right, height: window.height + top + bottom }
  })
  return { windows: placed, clients, frames }
}

/** The title bar and borders a window manager draws around a window's content, in pixels. */
export interface FrameExtents {
  left: number
  right: number
  top: number
  bottom: number
}

/**
 * Parse `ps -o pid=,args=` lines into process names by id: the file name of each command.
 * @param text - ps output.
 * @returns the names.
 */
export function parsePsNames(text: string): Map<number, string> {
  const names = new Map<number, string>()
  for (const line of text.split(/\r?\n/u)) {
    const match = /^\s*(\d+)\s+(\S+)/u.exec(line)
    if (match?.[1] !== undefined && match[2] !== undefined) names.set(Number(match[1]), match[2].split('/').at(-1) ?? match[2])
  }
  return names
}

/** Turns of the wheel to bring one control into view, each up to ten notches. */
const MAX_SCROLL_TURNS = 15

/** About how far one notch of the wheel moves a list. */
const PIXELS_PER_NOTCH = 90

/** How long a list takes to come to rest after the wheel. */
const SCROLL_SETTLE_MS = 200

/** A control this close to the edge of its window may still be half hidden. */
const VIEW_MARGIN = 12

/** How long after the last input a window is read at the earliest. */
const READ_SETTLE_MS = 250

/** How long the names read off a menu stand for its items; a menu is used right after it is read. */
const MENU_NAMES_MS = 20_000

/** Farthest a menu item's text may be from where the app puts the item. */
const MENU_SHIFT = 40

/**
 * Put the names read off the screen into the rows of a read or find, with the positions of their text.
 * @param text - the rows.
 * @param names - names by item number.
 * @returns the rows, without the sizes that were only needed to find the names.
 */
function withMenuNames(text: string, names: ReadonlyMap<number, NamedItem>): string {
  return text.replace(/\[(\d+)\] MenuItem @\((-?\d+),(-?\d+)\) \{\d+x\d+\}/gu, (_all, index: string, x: string, y: string) => {
    const item = names.get(Number(index))
    return item === undefined ? `[${index}] MenuItem @(${x},${y})`
      : `[${index}] MenuItem "${item.name.replaceAll('"', '\'')}" @(${String(item.x)},${String(item.y)})`
  })
}

/** Programs that run other apps, so their name says nothing about the window. */
const INTERPRETERS = /^(?:python[\d.]*|gjs(?:-console)?|java|node|electron[\d]*|perl|ruby|mono|wine.*|bwrap|sh|bash|env)$/u

/**
 * The words that identify an app in a launch command, for finding its window: the command's name split on
 * punctuation (gnome-calculator gives gnome and calculator), without its options or paths.
 * @param command - what was launched.
 * @returns lower-case words of three letters or more.
 */
export function launchWords(command: string): string[] {
  const [program = '', ...rest] = command.trim().split(/\s+/u)
  const names = [program.split('/').at(-1) ?? program, ...rest.filter(part => !part.startsWith('-') && !part.includes('/'))]
  return [...new Set(names.flatMap(name => name.toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u)).filter(word => word.length > 2))]
}

/**
 * Parse `xprop -root -notype _NET_CLIENT_LIST_STACKING`: the X11 window ids from bottom to top.
 * @param text - xprop output, such as `_NET_CLIENT_LIST_STACKING: window id # 0x1e00003, 0x2200007`.
 * @returns the ids, bottom first.
 */
export function parseStacking(text: string): number[] {
  const list = /#\s*(.*)$/mu.exec(text)?.[1] ?? ''
  return [...list.matchAll(/0x[0-9a-f]+/giu)].map(match => Number.parseInt(match[0], 16))
}

/**
 * The topmost window containing a point, from the windows and their stacking order.
 * @param windows - the windows with their geometry.
 * @param stacking - window ids from bottom to top.
 * @param x - desktop x.
 * @param y - desktop y.
 * @returns the handle, or 0 when no window contains the point.
 */
export function topWindowAt(windows: readonly WindowInfo[], stacking: readonly number[], x: number, y: number): number {
  for (const id of stacking.toReversed()) {
    const window = windows.find(candidate => candidate.handle === id)
    const inside = window !== undefined && x >= window.x && x < window.x + window.width && y >= window.y && y < window.y + window.height
    if (inside && !window.minimized) return id
  }
  return 0
}

/**
 * Wait for an operation, but let the caller stop waiting when its signal aborts; the operation itself goes on.
 * @param operation - the operation.
 * @param signal - the caller's signal.
 * @returns the operation's result, unless the signal aborts first.
 */
function untilCancelled<T>(operation: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal === undefined) return operation
  return new Promise<T>((resolve, reject) => {
    const abort = (): void => {
      const reason = signal.reason instanceof Error
        ? signal.reason
        : /* plain-error: Fallback cancellation Error when AbortSignal carries a non-Error reason. */ new Error('the desktop step was cancelled')
      reject(reason)
    }
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
    operation.then(
      (value) => { signal.removeEventListener('abort', abort); resolve(value) },
      (error: unknown) => {
        signal.removeEventListener('abort', abort)
        const failure = error instanceof Error
          ? error
          : /* plain-error: Normalize non-Error rejection value into an Error. */ new Error(String(error))
        reject(failure)
      },
    )
  })
}

/** Packages that provide the Linux helpers on Debian and Ubuntu. */
export const LINUX_HELPERS = 'sudo apt-get install -y x11-xserver-utils xdotool imagemagick wmctrl xdg-utils'

export { ATSPI_HELPERS } from './atspi.ts'

const X11_BUTTONS: Readonly<Record<PointerButton, string>> = { left: '1', middle: '2', right: '3' }

/**
 * xdotool arguments for a drag that moves in steps like a hand, so drop targets see the pointer travel.
 * @param fromX - start x.
 * @param fromY - start y.
 * @param toX - end x.
 * @param toY - end y.
 * @param button - X11 button number.
 * @returns the arguments.
 */
export function linuxDragArgs(fromX: number, fromY: number, toX: number, toY: number, button: string): string[] {
  const steps = Math.max(8, Math.min(40, Math.round((Math.abs(toX - fromX) + Math.abs(toY - fromY)) / 25)))
  const path: string[] = []
  for (let step = 1; step <= steps; step++) {
    path.push('mousemove', String(Math.round(fromX + (toX - fromX) * step / steps)), String(Math.round(fromY + (toY - fromY) * step / steps)), 'sleep', '0.012')
  }
  return ['mousemove', '--sync', String(Math.round(fromX)), String(Math.round(fromY)), 'mousedown', button, 'sleep', '0.06', ...path, 'sleep', '0.08', 'mouseup', button]
}

/**
 * Shell lines that run "$@", a program that starts an app and ends. The app inherits its output, so with ours the call
 * would last until the app closes: it gets a file, which is printed when starting fails. One that is still running
 * after 8 s is the app itself.
 */
const STARTER = 'out=$(mktemp); setsid "$@" >"$out" 2>&1 </dev/null & pid=$!; n=0; '
  + 'while kill -0 $pid 2>/dev/null; do n=$((n+1)); [ $n -gt 80 ] && { rm -f "$out"; exit 0; }; sleep 0.1; done; '
  + 'wait $pid; code=$?; [ $code = 0 ] || cat "$out" >&2; rm -f "$out"; [ $code = 0 ] || exit $code'

/**
 * Shell script that starts $1 detached from this process: a command on PATH with its arguments (split on spaces with
 * globbing off, never run through a shell), else a desktop entry id through gtk-launch. Later arguments are
 * NAME=value settings for the app's environment.
 */
export const LAUNCH_SCRIPT = 'app="$1"; shift; vars="$*"; set -f; set -- $app; '
  + 'if command -v "$1" >/dev/null 2>&1; then env $vars setsid -f "$@" >/dev/null 2>&1; else set -- env $vars gtk-launch "$app"; '
  + `${STARTER}; fi`

/**
 * Shell script that opens the file or address $2 in the app $1, a command on PATH or a desktop entry id; later arguments
 * as in {@link LAUNCH_SCRIPT}.
 */
export const OPEN_WITH_SCRIPT = 'app="$1"; file="$2"; shift 2; '
  + 'if command -v "$app" >/dev/null 2>&1; then env "$@" setsid -f "$app" "$file" >/dev/null 2>&1; else set -- env "$@" gtk-launch "$app" "$file"; '
  + `${STARTER}; fi`

/** Shell script that opens $1 with its default app; later arguments are NAME=value settings for that app's environment. */
export const OPEN_SCRIPT = `target="$1"; shift; set -- env "$@" xdg-open "$target"; ${STARTER}`

/**
 * Settings that make apps open as X11 apps under XWayland: GTK, Qt, SDL and Firefox through their own switches, and
 * Chromium-based browsers and Electron apps, which follow the session, by hiding the Wayland display from them.
 * Without the Wayland display, GTK apps pick the IBus input method, which on GNOME drops plain keys sent through
 * XWayland (GNOME Calculator received `*` but none of the digits of `123*45`), so they get GTK's own simple one.
 */
export const X11_APP_ENV: readonly string[] = [
  '-u', 'WAYLAND_DISPLAY', 'XDG_SESSION_TYPE=x11', 'GDK_BACKEND=x11', 'QT_QPA_PLATFORM=xcb', 'SDL_VIDEODRIVER=x11', 'MOZ_ENABLE_WAYLAND=0',
  'ELECTRON_OZONE_PLATFORM_HINT=x11', 'GTK_IM_MODULE=gtk-im-context-simple',
]

/** Marks a control in a read whose place in a scrolled area is not visible: something else is there. */
const OUT_OF_VIEW = '(scrolled out of view)'

/** Where to click a control. */
export interface ControlPoint {
  readonly x: number
  readonly y: number
  /** The visible part of the scrolled area the point lies outside of, when it does: something else is at that point. */
  readonly view?: { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number }
}

/** Settings that make Chromium-based and Qt apps expose their controls through AT-SPI, which they skip unless asked. */
export const ACCESSIBLE_APP_ENV: readonly string[] = ['ACCESSIBILITY_ENABLED=1', 'QT_ACCESSIBILITY=1', 'QT_LINUX_ACCESSIBILITY_ALWAYS_ON=1']

/**
 * Qt exposes the controls of its apps under X11 only, so in a Wayland session they start there when they can. Not on KDE,
 * where X11 apps count in the pixels of a scaled screen, so that their controls would be clicked beside.
 */
export const QT_X11_ENV = 'QT_QPA_PLATFORM=xcb;wayland'

/** Chromium-based browsers, which expose web page contents to AT-SPI only with --force-renderer-accessibility. */
const CHROMIUM_BROWSERS = new RegExp(`^(?:${[
  'google-chrome(?:-stable|-beta|-unstable)?', 'chromium(?:-browser)?', 'brave(?:-browser)?', 'microsoft-edge(?:-stable|-beta|-dev)?',
  'vivaldi(?:-stable)?', 'opera',
].join('|')})$`, 'u')

/**
 * The launch command with what makes its windows readable: Chromium-based browsers get --force-renderer-accessibility.
 * @param command - the command as asked for.
 * @returns the command to run.
 */
export function accessibleLaunch(command: string): string {
  const program = command.trim().split(/\s+/u)[0]?.split('/').at(-1) ?? ''
  return CHROMIUM_BROWSERS.test(program) && !command.includes('--force-renderer-accessibility') ? `${command.trim()} --force-renderer-accessibility` : command.trim()
}

/**
 * Shell script that pastes $1 through the clipboard and restores the earlier clipboard text; prints PASTED. Terminals
 * keep ctrl+v for themselves and paste with ctrl+shift+v; those without a key for the clipboard leave it to typing.
 */
export const LINUX_PASTE = 'command -v xclip >/dev/null 2>&1 || exit 3; '
  + 'class=$(xprop -id "$(xdotool getactivewindow 2>/dev/null)" WM_CLASS 2>/dev/null | tr "[:upper:]" "[:lower:]"); keys=ctrl+v; '
  + `if printf %s "$class" | grep -qE '"(${TYPED_TERMINALS})"'; then exit 3; fi; `
  + `if printf %s "$class" | grep -qE '${TERMINALS}'; then keys=ctrl+shift+v; fi; `
  + `xclip -o -selection clipboard -t TARGETS 2>/dev/null | grep -qE '${NO_TEXT_TYPES}' && exit 3; `
  + 'old=$(xclip -o -selection clipboard 2>/dev/null); had=$?; '
  + 'printf %s "$1" | xclip -selection clipboard || exit 4; '
  + 'xdotool key --clearmodifiers "$keys"; sleep 0.6; '
  + 'if [ "$had" = 0 ]; then printf %s "$old" | xclip -selection clipboard; fi; echo PASTED'

/** Put text on a Wayland clipboard that holds no picture or files, and print what it held before. */
const PORTAL_COPY = 'command -v wl-copy >/dev/null 2>&1 || exit 3; '
  + `wl-paste --list-types 2>/dev/null | grep -qE '${NO_TEXT_TYPES}' && exit 3; `
  + 'old=$(wl-paste --no-newline 2>/dev/null) || old=; '
  + 'printf %s "$1" | wl-copy || exit 4; printf "COPIED\\n%s" "$old"'

/** How the program of the window in front takes a paste: terminals have keys of their own, and some have none. */
function pasteKeys(program: string): 'ctrl+v' | 'ctrl+shift+v' | undefined {
  const name = program.trim().toLowerCase()
  if (new RegExp(`^(?:${TYPED_TERMINALS})$`, 'u').test(name)) return undefined
  return new RegExp(TERMINALS, 'u').test(name) ? 'ctrl+shift+v' : 'ctrl+v'
}

/** How long an app gets to take a paste before the earlier clipboard comes back. */
const PASTE_SETTLE_MS = 600

/** xdotool and ydotool commands that send input, which keep the desktop session from going idle. */
const INPUT_COMMANDS = new Set(['key', 'keydown', 'keyup', 'type', 'mousemove', 'mousemove_relative', 'click', 'mousedown', 'mouseup'])

/** Optional configuration for {@link linuxBackend}, including Wayland RemoteDesktop portal input. */
export interface LinuxBackendOptions {
  /** The GNOME Shell extension client; by default one is made for the built-in command runner only. */
  readonly shell?: GnomeShellDesktop
  /** Pre-configured Wayland RemoteDesktop portal input driver. */
  readonly portal?: WaylandPortalInput
  /** Injectable D-Bus portal transport used to construct a {@link WaylandPortalInput}. */
  readonly portalBus?: PortalBus
  /** Injectable restore-token store for persisting RemoteDesktop portal authorization. */
  readonly tokenStore?: PortalRestoreTokenStore
  /** Override whether Wayland input should attempt the RemoteDesktop portal before ydotool/xdotool. */
  readonly usePortal?: boolean
  /** Keyboard dispatch mode when using the Wayland RemoteDesktop portal. */
  readonly portalKeyboardMode?: PortalKeyboardMode
  /**
   * How long after the last input the desktop session is kept from going idle, in milliseconds: no dimming, screen
   * blanking or idle lock while the agent works. Defaults to 10 minutes with the built-in command runner and 0 (off)
   * with a replaced runner.
   */
  readonly keepAwakeMs?: number
  /** Starts the idle inhibitor process; replaceable in tests. */
  readonly spawnInhibitor?: (command: string, args: readonly string[]) => ChildProcess
  /** Gives the file a process runs, or undefined when it cannot be seen; tests with their own `run` pass their own. */
  readonly programFile?: (pid: number) => Promise<string | undefined>
}

/** The control's line, the length of its text and the part asked for, as the AT-SPI script prints them. */
function parseTextPart(out: string): [line: string, total: number, text: string] {
  let parsed: unknown
  try {
    parsed = JSON.parse(out)
  } catch (error) {
    throw new CuaDriverError('the accessibility helper gave no readable answer; read the window again', 'CUA_DRIVER_FAILED', { cause: error })
  }
  if (Array.isArray(parsed)) {
    const [line, total, text] = parsed as readonly unknown[]
    if (typeof line === 'string' && typeof total === 'number' && typeof text === 'string') return [line, total, text]
  }
  throw new CuaDriverError('the accessibility helper gave no readable answer; read the window again', 'CUA_DRIVER_FAILED')
}

/** How long a position found by an element search is used for a click without asking again. */
const FOUND_POINT_MS = 1000

/** The rectangle around every display. */
function boundsOf(displays: readonly DisplayInfo[]): CaptureArea {
  const x = Math.min(...displays.map(display => display.x)), y = Math.min(...displays.map(display => display.y))
  return {
    x, y,
    width: Math.max(...displays.map(display => display.x + display.width)) - x,
    height: Math.max(...displays.map(display => display.y + display.height)) - y,
  }
}

/** The file a process runs, when this account may see it. */
async function programFile(pid: number): Promise<string | undefined> {
  return readlink(`/proc/${String(pid)}/exe`).catch(() => undefined)
}

/**
 * Linux backend: on GNOME through the Hack Dev Code shell extension, when it is loaded; on X11 through xrandr,
 * ImageMagick, xdotool, wmctrl and xdg-open; on Wayland through the
 * `xdg-desktop-portal` RemoteDesktop portal when available (with persistent restore token and XKB-aware keys),
 * falling back to ydotool/xdotool, the compositor's screenshot tool, wl-clipboard, and Sway/Hyprland/GNOME/KDE.
 * @param run - helper runner.
 * @param env - environment used to tell Wayland apart.
 * @param options - optional Wayland portal overrides.
 * @returns the backend.
 */
export function linuxBackend(
  run: CommandRunner = runCommand,
  env: Readonly<Record<string, string | undefined>> = process.env,
  options: LinuxBackendOptions = {},
): DisplayBackend {
  const wayland = isWaylandSession(env)
  const portalDisabled = options.usePortal === false || env['HACKDEV_WAYLAND_PORTAL'] === '0'
  let portalCandidate: WaylandPortalInput | undefined
  if (wayland && !portalDisabled) {
    if (options.portal !== undefined) {
      portalCandidate = options.portal
    } else if (
      options.portalBus !== undefined
      || options.usePortal === true
      || env['HACKDEV_WAYLAND_PORTAL'] === '1'
      || run === runCommand
    ) {
      portalCandidate = new WaylandPortalInput({
        bus: options.portalBus,
        tokenStore: options.tokenStore,
        run,
        env,
        keyboardMode: options.portalKeyboardMode,
      })
    }
  }
  const shellCandidate = options.shell ?? (wayland && run === runCommand && (env['XDG_CURRENT_DESKTOP'] ?? '').toLowerCase().includes('gnome')
    ? new GnomeShellDesktop(run, env) : undefined)
  /** The GNOME Shell extension when it is loaded: exact input, every window and captures, without permission prompts. */
  const gnomeShell = async (): Promise<GnomeShellDesktop | undefined> =>
    shellCandidate !== undefined && await shellCandidate.available() ? shellCandidate : undefined
  /** Send one input operation through the extension; false when it is not loaded and another route is needed. */
  /** When input last went through the shell. */
  let lastInputAt = 0
  const shellInput = async (method: string, args: object, signal?: AbortSignal): Promise<boolean> => {
    signal?.throwIfAborted()
    const shell = await gnomeShell()
    if (shell === undefined) return false
    stayAwake()
    await untilCancelled(shell.call(method, args), signal)
    lastInputAt = Date.now()
    // The input may have moved what the last search found.
    foundPoints = undefined
    return true
  }
  let portalReady: Promise<WaylandPortalInput | undefined> | undefined
  const activePortal = async (): Promise<WaylandPortalInput | undefined> => {
    if (portalCandidate === undefined) return undefined
    if (options.portal !== undefined) return portalCandidate
    // xdotool through XWayland is the proven route to the X11 apps these tools start; the portal is the route for a
    // Wayland desktop without it. GNOME also refuses absolute pointer positions from a portal session that shares no
    // screen-cast stream, which this one does not, so a running ydotoold goes first too.
    if (await useXdotool() || await daemonRuns()) return undefined
    portalReady ??= portalCandidate.isAvailable().then(ok => (ok ? portalCandidate : undefined), () => undefined)
    return await portalReady
  }
  // While the agent operates the desktop the session must not go idle under it: GNOME dims, blanks or locks an idle
  // screen, and simulated input does not count as activity. One inhibitor process holds that off until keepAwakeMs
  // after the last input; gnome-session-inhibit on GNOME, systemd-inhibit elsewhere.
  const keepAwakeMs = options.keepAwakeMs ?? (run === runCommand ? 10 * 60_000 : 0)
  const spawnInhibitor = options.spawnInhibitor ?? ((command: string, args: readonly string[]) => spawn(command, [...args], { stdio: 'ignore' }))
  let inhibitor: ChildProcess | undefined
  let exitHooked = false
  let inhibitTimer: ReturnType<typeof setTimeout> | undefined
  const release = (): void => {
    if (inhibitor !== undefined && inhibitor.exitCode === null) inhibitor.kill()
    inhibitor = undefined
  }
  const startInhibitor = (fallback: boolean): ChildProcess => {
    const why = 'Hack Dev Code is operating the desktop'
    const child = fallback
      ? spawnInhibitor('systemd-inhibit', ['--what=idle', '--who=Hack Dev Code', `--why=${why}`, '--mode=block', 'sleep', 'infinity'])
      : spawnInhibitor('gnome-session-inhibit', ['--inhibit', 'idle', '--reason', why, 'sleep', 'infinity'])
    // Without gnome-session-inhibit the systemd one is tried; without either, the desktop may go idle as before.
    child.on('error', (error: NodeJS.ErrnoException) => {
      if (inhibitor === child) inhibitor = !fallback && error.code === 'ENOENT' ? startInhibitor(true) : undefined
    })
    return child
  }
  const stayAwake = (): void => {
    if (keepAwakeMs <= 0) return
    if (inhibitTimer !== undefined) clearTimeout(inhibitTimer)
    inhibitTimer = setTimeout(release, keepAwakeMs)
    inhibitTimer.unref()
    if (inhibitor === undefined || inhibitor.exitCode !== null) {
      inhibitor = startInhibitor(false)
      if (!exitHooked) process.once('exit', release)
      exitHooked = true
    }
  }
  const helper = async (file: string, args: readonly string[], signal?: AbortSignal, timeoutMs?: number): Promise<string> => {
    // A cancelled caller stops waiting at once, but xdotool and ydotool are never killed midway: that could leave a
    // key or mouse button held down.
    signal?.throwIfAborted()
    if ((file === 'xdotool' || file === 'ydotool') && INPUT_COMMANDS.has(args[0] ?? '')) stayAwake()
    try { return await untilCancelled(run(file, args, timeoutMs), signal) } catch (error) {
      if (signal?.aborted === true) throw error
      throw new CuaDriverError(
        `${String(error instanceof Error ? error.message : error)}. Install the helpers with: ${wayland ? WAYLAND_HELPERS : LINUX_HELPERS}`,
        'CUA_DRIVER_FAILED',
        { cause: error },
      )
    }
  }
  const int = (value: number): string => String(Math.round(value))
  const hex = (handle: number): string => `0x${Math.trunc(handle).toString(16)}`
  const offset = (value: number): string => (Math.round(value) < 0 ? '' : '+') + int(value)
  const has = (command: string): Promise<boolean> =>
    run('sh', ['-c', 'command -v "$1" >/dev/null 2>&1 && echo yes', 'sh', command]).then(out => out.trim() === 'yes', () => false)
  /**
   * Whether real input goes through xdotool: always on X11, and on Wayland while the ydotoold service is not running
   * but XWayland is. There xdotool reaches X11 apps, which include the apps these tools start (see launch). The answer
   * is kept for 30 seconds, so starting ydotoold takes effect without a restart.
   */
  let route: { until: number; xdotool: Promise<boolean>; daemon: () => Promise<boolean> } | undefined
  const useXdotool = (): Promise<boolean> => {
    if (!wayland) return Promise.resolve(true)
    if (route === undefined || route.until < Date.now()) {
      let asked: Promise<boolean> | undefined
      const daemon = (): Promise<boolean> =>
        asked ??= run('sh', ['-c', 'pgrep -x ydotoold >/dev/null 2>&1 && echo yes']).then(out => out.trim() === 'yes', () => false)
      route = { until: Date.now() + 30_000, daemon, xdotool: (async () => {
        if ((env['DISPLAY'] ?? '').length === 0) return false
        return !await daemon() && await has('xdotool')
      })() }
    }
    return route.xdotool
  }
  /** Whether the ydotoold service runs, as last checked with the input route. */
  const daemonRuns = async (): Promise<boolean> => {
    await useXdotool()
    return await (route?.daemon() ?? Promise.resolve(false))
  }
  /**
   * The Wayland compositor whose own commands list and move windows, if any: Sway, Hyprland, GNOME Shell with the
   * Window Calls extension, or KWin through kdotool; otherwise only XWayland windows are reachable.
   */
  let compositor: Promise<'sway' | 'hyprland' | 'gnome' | 'kde' | 'xwayland'> | undefined
  const whichCompositor = async (): Promise<'shell' | 'sway' | 'hyprland' | 'gnome' | 'kde' | 'xwayland'> => {
    if (await gnomeShell() !== undefined) return 'shell'
    compositor ??= (async () => {
      const desktop = (env['XDG_CURRENT_DESKTOP'] ?? '').toLowerCase()
      if ((env['SWAYSOCK'] ?? '').length > 0 && await has('swaymsg')) return 'sway'
      if ((env['HYPRLAND_INSTANCE_SIGNATURE'] ?? '').length > 0 && await has('hyprctl')) return 'hyprland'
      if (desktop.includes('gnome') && await gnome('List').then(() => true, () => false)) return 'gnome'
      if (desktop.includes('kde') && await has('kdotool')) return 'kde'
      return 'xwayland'
    })()
    return await compositor
  }
  /**
   * Call one method of the GNOME Window Calls extension and return the string it replies with; the actions reply
   * with nothing, which gdbus prints as `()`.
   */
  const gnome = async (method: string, args: readonly string[] = [], signal?: AbortSignal): Promise<string> => {
    const out = (await helper('gdbus', [
      'call', '--session', '--dest', 'org.gnome.Shell', '--object-path', '/org/gnome/Shell/Extensions/Windows',
      '--method', `org.gnome.Shell.Extensions.Windows.${method}`, ...args,
    ], signal)).trim()
    return out.length === 0 || out === '()' ? '' : gvariantString(out)
  }
  /** kdotool names windows by KWin's UUIDs; the tools need numbers, so each UUID gets one for this session. */
  const kdeIds = new Map<number, string>()
  const kdeHandles = new Map<string, number>()
  const kdeHandle = (uuid: string): number => {
    let handle = kdeHandles.get(uuid)
    if (handle === undefined) {
      handle = kdeHandles.size + 1
      kdeHandles.set(uuid, handle)
      kdeIds.set(handle, uuid)
    }
    return handle
  }
  const kdeId = (handle: number): string => {
    const uuid = kdeIds.get(Math.trunc(handle))
    if (uuid === undefined) {
      throw new CuaDriverError(`no window with handle ${String(handle)}; list the windows again`, 'CUA_DRIVER_NOT_FOUND')
    }
    return uuid
  }
  /** Every KWin window kdotool finds, with its title, process and geometry. */
  const kdeWindows = async (): Promise<WindowInfo[]> => {
    const uuids = (await helper('kdotool', ['search', '--name', '.'])).split(/\s+/u).filter(uuid => uuid.length > 0)
    const active = (await run('kdotool', ['getactivewindow']).catch(() => '')).trim()
    return Promise.all(uuids.map(async (uuid): Promise<WindowInfo> => {
      const [title, pid, geometry, process] = await Promise.all([
        helper('kdotool', ['getwindowname', uuid]),
        run('kdotool', ['getwindowpid', uuid]).catch(() => '0'),
        helper('kdotool', ['getwindowgeometry', uuid]),
        run('kdotool', ['getwindowclassname', uuid]).catch(() => ''),
      ])
      return {
        handle: kdeHandle(uuid), pid: Number(pid.trim()) || 0, process: process.trim(), title: title.trim(),
        ...parseKdotoolGeometry(geometry), minimized: false, foreground: uuid === active,
      }
    }))
  }
  /** The windows as the GNOME Shell extension last listed them, for what the common window list leaves out. */
  let shellWindows: ReadonlyMap<number, ShellWindow> = new Map()
  /** The rectangle around the displays as last listed. */
  let desktop: CaptureArea | undefined
  const list = async (): Promise<DisplayInfo[]> => {
    const displays = await listDisplays()
    if (displays.length > 0) desktop = boundsOf(displays)
    return displays
  }
  /**
   * The part of an area that is on the desktop: a crop of the screen holds no more than that, so a window dragged over
   * an edge would otherwise be placed and scaled as if all of it were in the picture.
   * @returns the area itself when all of it is on the desktop or the displays cannot be listed.
   */
  const onDesktop = async (area: CaptureArea): Promise<CaptureArea> => {
    const cut = (): CaptureArea | undefined => {
      if (desktop === undefined) return undefined
      const x = Math.max(area.x, desktop.x), y = Math.max(area.y, desktop.y)
      return {
        x, y, width: Math.min(area.x + area.width, desktop.x + desktop.width) - x,
        height: Math.min(area.y + area.height, desktop.y + desktop.height) - y,
      }
    }
    const whole = (part: CaptureArea | undefined): boolean => part?.width === area.width && part.height === area.height
    if (whole(cut())) return area
    // A display may have been added since they were listed.
    const known = await list().then(displays => displays.length > 0, () => false)
    const part = known ? cut() : undefined
    if (part === undefined || whole(part)) return area
    if (part.width >= 1 && part.height >= 1) return part
    throw new CuaDriverError(
      `the window lies outside the screen: nothing of ${int(area.width)}x${int(area.height)} at (${int(area.x)}, ${int(area.y)}) is on a display; `
      + 'move it back with desktop_window move first',
      'CUA_DRIVER_FAILED',
    )
  }
  const listDisplays = async (): Promise<DisplayInfo[]> => {
    const shell = await gnomeShell()
    if (shell !== undefined) return (await shell.monitors()).map((monitor, index) => ({ index, ...monitor }))
    if (wayland) {
      // Output that is not the expected JSON counts as no answer, like a missing wlr-randr.
      const outputs = await run('wlr-randr', ['--json']).then(parseWlrRandr).catch(() => undefined)
      if (outputs !== undefined && outputs.length > 0) return outputs.map((display, index) => ({ index, ...display }))
      // GNOME and KDE report their monitors to XWayland apps.
      if ((env['DISPLAY'] ?? '').length === 0) {
        throw new CuaDriverError(
          `the displays of this Wayland session could not be listed; install wlr-randr or enable XWayland. ${WAYLAND_HELPERS}`,
          'CUA_DRIVER_UNAVAILABLE',
        )
      }
    }
    return parseXrandr(await helper('xrandr', ['--query']))
  }
  /** Save the whole desktop, or one area of it, to `path`, scaled to fit `maxDimension` when given. */
  const shoot = async (path: string, area: CaptureArea | undefined, maxDimension?: number): Promise<void> => {
    const crop = area === undefined ? [] : ['-crop', `${int(area.width)}x${int(area.height)}${offset(area.x)}${offset(area.y)}`]
    const resize = maxDimension === undefined ? [] : ['-resize', `${int(maxDimension)}x${int(maxDimension)}>`]
    if (!wayland) {
      await helper('import', ['-window', 'root', ...crop, ...resize, path])
      return
    }
    // Wayland compositors do not let a client read the screen through X11; their own screenshot tool does.
    const whole = join(await mkdtemp(join(tmpdir(), 'hackdev-shot-')), 'desktop.png')
    try {
      // GNOME and KDE also capture through the desktop portal, which needs no extra package; it asks the person once.
      const shell = await gnomeShell()
      const capture = async (): Promise<string> => {
        if (shell !== undefined) {
          await shell.call('capture', { path: whole, ...boundsOf(await list()) })
          return 'shell'
        }
        return run('sh', ['-c', WAYLAND_SCREENSHOT, 'sh', whole]).catch(() => run('python3', ['-c', PORTAL_SCREENSHOT, whole], 75_000))
      }
      await capture().catch((error: unknown) => {
        throw new CuaDriverError(
          `no screenshot tool worked in this Wayland session (${String(error instanceof Error ? error.message : error).slice(0, 300)}); `
          + 'on GNOME or KDE allow screenshots when the desktop asks; elsewhere install grim (Sway, Hyprland and other wlroots '
          + 'compositors), gnome-screenshot (GNOME) or spectacle (KDE)',
          'CUA_DRIVER_UNAVAILABLE',
          { cause: error },
        )
      })
      // Screenshot tools capture physical pixels, while display positions are logical (scaled) pixels: bring the
      // capture to the logical desktop size first, then crop relative to the desktop's top-left corner.
      const displays = await list()
      const left = Math.min(...displays.map(display => display.x))
      const top = Math.min(...displays.map(display => display.y))
      const right = Math.max(...displays.map(display => display.x + display.width))
      const bottom = Math.max(...displays.map(display => display.y + display.height))
      const logical = displays.length === 0 ? [] : ['-resize', `${int(right - left)}x${int(bottom - top)}!`]
      const relative = area === undefined || displays.length === 0
        ? crop
        : ['-crop', `${int(area.width)}x${int(area.height)}${offset(area.x - left)}${offset(area.y - top)}`]
      // +repage drops the crop offset, so the saved image starts at 0,0 like import's.
      await helper('convert', [whole, ...logical, ...relative, ...relative.length > 0 ? ['+repage'] : [], ...resize, path])
    } finally {
      await rm(join(whole, '..'), { recursive: true, force: true }).catch(() => {})
    }
  }
  /**
   * Whether a window is an X11 window ImageMagick can capture as it draws itself: every window of an X11 session, and
   * on Wayland the XWayland windows listed when the compositor keeps its own windows private.
   */
  const drawsX11 = async (window: WindowInfo): Promise<boolean> =>
    !window.minimized && (!wayland || ((env['DISPLAY'] ?? '').length > 0 && await whichCompositor() === 'xwayland'))
  /**
   * Whether input goes through xdotool in a Wayland session. X sees only X11 windows there, while the compositor
   * delivers the input to whatever is really on top, which may be a native Wayland window X cannot see.
   */
  const throughXWayland = async (): Promise<boolean> => wayland && await useXdotool()
  let rootWindow: Promise<number> | undefined
  /** Whether XWayland passes simulated input through the remote desktop permission (-enable-ei-portal). */
  let gated: Promise<boolean> | undefined
  const isGated = async (): Promise<boolean> => {
    if (!await throughXWayland()) return false
    gated ??= run('sh', ['-c', 'ps -o args= -C Xwayland 2>/dev/null | grep -q enable-ei-portal && echo yes']).then(out => out.trim() === 'yes', () => false)
    return gated
  }
  /** When the portal prompt check last found nothing; a clear answer is reused for {@link PROMPT_CLEAR_MS}. */
  let promptClearAt = 0
  /** The title of a prompt the desktop portal is showing, or undefined. */
  const portalPrompt = async (fresh = false): Promise<string | undefined> => {
    // Each check starts Python with AT-SPI (about 160 ms). Before an action in a burst, input is flowing, so GNOME has
    // no prompt to show between two of them and a clear answer from a moment ago still holds; a check after input,
    // which looks for a prompt that input just caused, is always fresh.
    if (!fresh && Date.now() - promptClearAt < PROMPT_CLEAR_MS) return undefined
    const out = await run('python3', ['-c', PORTAL_PROMPT], 5000).catch(() => 'NONE')
    const line = out.split(/\r?\n/u).find(row => row.startsWith('PROMPT '))
    const title = line?.slice('PROMPT '.length).trim()
    promptClearAt = title === undefined ? Date.now() : 0
    return title
  }
  /** The refusal while GNOME's prompt holds simulated input; `held` marks it, so typing can go another way. */
  const refuse = (prompt: string): Error & { held: true } => Object.assign(
    new CuaDriverError(
      `GNOME is asking the person to allow remote interaction ("${prompt}"); until they answer, simulated keys and clicks are held and `
      + 'delivered later to whatever window has focus then, so nothing was pressed or typed. Ask them to answer it (denying discards '
      + 'what is held), then continue. Its Allow Remote Interaction switch must be on before Share: sharing with the switch off starts a '
      + 'session that drops every key and click. Meanwhile desktop_element still sets text fields (set_value) and presses buttons '
      + '(invoke) without that permission.',
      'CUA_DRIVER_REJECTED',
    ),
    { held: true as const },
  )
  /** The focused text field's text in a process's active window, through AT-SPI; undefined without one. */
  const fieldText = async (pid: number, insert?: string): Promise<string | undefined> => {
    const out = await run('python3', ['-c', ATSPI_FOCUSED_TEXT, insert === undefined ? 'read' : 'insert', String(pid), ...insert === undefined ? [] : [insert]], 15_000)
      .catch(() => 'NONE')
    const match = /^(?:TEXT|INSERTED) (.*)$/mu.exec(out)
    if (match === null || (insert !== undefined && !out.includes('INSERTED '))) return undefined
    let text: unknown
    try {
      text = JSON.parse(match[1] ?? '')
    } catch (error) {
      // The helper printed something other than its JSON line: treat it as no readable field.
      void error
    }
    return typeof text === 'string' ? text : undefined
  }
  /**
   * Type on a GNOME desktop that gates simulated keys behind its remote interaction permission. While its prompt
   * holds input, or when the keys went out but never reached the focused field (a session shared with the switch
   * off drops them), the text goes in at the field's caret through AT-SPI instead, which needs no permission.
   * Keys GNOME is still holding are never followed by the same text through AT-SPI, which would enter it twice.
   */
  const typeGated = async (pid: number | undefined, text: string, send: () => Promise<void>): Promise<void> => {
    const fits = pid !== undefined && Buffer.byteLength(text) <= ACCESSIBLE_TYPE_LIMIT
    const before = fits ? await fieldText(pid) : undefined
    try {
      await consented(send)
    } catch (error) {
      if (fits && before !== undefined && (error as { held?: unknown }).held === true && await fieldText(pid, text) !== undefined) return
      throw error
    }
    if (!fits || before === undefined) return
    for (let waited = 0; waited < TYPE_ARRIVAL_MS; waited += 200) {
      if (await fieldText(pid) !== before) return
      await new Promise(resolve => setTimeout(resolve, 200))
    }
    const asking = await portalPrompt(true)
    if (asking !== undefined) throw refuse(asking)
    if (await fieldText(pid, text) === undefined) {
      throw new CuaDriverError(
        'the keys were sent but nothing reached the focused text field, and it does not take text through the accessibility bus either; '
        + 'GNOME may be dropping simulated input (a remote desktop session shared with Allow Remote Interaction off): ask the person to '
        + 'stop it from the top bar',
        'CUA_DRIVER_REJECTED',
      )
    }
  }
  /** When simulated input was last sent, to tell the first input after a quiet spell. */
  let lastInput = 0
  /**
   * Run one input step where GNOME may hold simulated input for the person's consent. GNOME asks when input first
   * arrives after its permission lapsed, then holds that input and delivers it, once allowed, to whatever window has
   * focus by then. So nothing is sent while its prompt shows, and after a quiet spell a one-pixel pointer nudge goes
   * first: if that makes GNOME ask, only the nudge is held and the real input is not sent.
   */
  const consented = async <T>(send: () => Promise<T>): Promise<T> => {
    if (!await isGated()) return send()
    const asking = await portalPrompt()
    if (asking !== undefined) throw refuse(asking)
    if (Date.now() - lastInput > CONSENT_QUIET_MS) {
      await run('xdotool', ['mousemove_relative', '--', '1', '0']).catch(() => '')
      await run('xdotool', ['mousemove_relative', '--', '-1', '0']).catch(() => '')
      lastInput = Date.now()
      await new Promise(resolve => setTimeout(resolve, CONSENT_SETTLE_MS))
      const asked = await portalPrompt(true)
      if (asked !== undefined) throw refuse(asked)
    }
    try {
      return await send()
    } finally {
      lastInput = Date.now()
    }
  }
  /**
   * Move the pointer, then make sure an X11 window is under it: X reports the root window where a native Wayland
   * window (or the shell's panel) covers the point, and a press there would land in that window instead.
   * @throws when a window these tools cannot see is on top; the pointer has moved, nothing was pressed.
   */
  const pointAtX11 = async (x: number, y: number, signal?: AbortSignal): Promise<void> => {
    await helper('xdotool', ['mousemove', '--sync', int(x), int(y)], signal)
    rootWindow ??= run('xwininfo', ['-root']).then(out => Number.parseInt(/Window id: (0x[0-9a-f]+)/iu.exec(out)?.[1] ?? '0', 16))
    const rootId = await rootWindow.catch(() => 0)
    const under = Number(/WINDOW=(\d+)/u.exec(await run('xdotool', ['getmouselocation', '--shell']).catch(() => ''))?.[1] ?? Number.NaN)
    if (!Number.isFinite(under) || under === 0 || under === rootId) {
      throw new CuaDriverError(
        `at (${int(x)}, ${int(y)}) a window these tools cannot see is on top, such as a native Wayland app or the shell's panel; `
        + 'the pointer moved there but nothing was pressed',
        'CUA_DRIVER_REJECTED',
      )
    }
  }
  /**
   * Make sure the keyboard goes to an X11 window these tools list: in a Wayland session the keys otherwise reach a
   * native Wayland window or the shell.
   * @throws when another window has the keyboard; nothing has been sent.
   */
  const keyboardAtX11 = async (): Promise<number | undefined> => {
    if (!await throughXWayland()) return undefined
    const active = Number((await run('xdotool', ['getactivewindow']).catch(() => '')).trim())
    const listed = await windows()
    const own = listed.find(window => window.handle === active)
    if (own !== undefined) return own.pid
    // An app's popups and bubbles (a browser's sign-in bubble, a menu) are X11 windows of its own that the window list
    // leaves out: they count when they belong to the process of a listed window.
    const owner = Number.isFinite(active) && active > 0 ? Number((await run('xdotool', ['getwindowpid', String(active)]).catch(() => '')).trim()) : 0
    if (owner > 0 && listed.some(window => window.pid === owner)) return owner
    throw new CuaDriverError(
      'the keyboard is with a window these tools cannot reach (a native Wayland app or the shell), so nothing was typed; '
      + 'bring one of the listed windows to the front first',
      'CUA_DRIVER_REJECTED',
    )
  }
  /** Run xdotool with its arguments when input goes through it, else ydotool with the other set. */
  const tool = async (ydotool: readonly string[], xdotool: readonly string[], signal?: AbortSignal, timeoutMs?: number): Promise<string> =>
    await useXdotool() ? helper('xdotool', xdotool, signal, timeoutMs) : helper('ydotool', ydotool, signal, timeoutMs)
  const ydoMove = async (x: number, y: number, signal?: AbortSignal): Promise<void> => { await helper('ydotool', ydotoolMoveArgs(x, y), signal) }
  const fileOf = options.programFile ?? (run === runCommand ? programFile : undefined)
  /**
   * Program names by process id: the file each one runs, else the first word of its command line, which is all ps shows
   * of another person's process and falls short when the path has spaces (/opt/Hack Dev Code/hack-dev-code).
   */
  const namesOf = async (pids: readonly number[]): Promise<Map<number, string>> => {
    const names = new Map<number, string>()
    await Promise.all(pids.map(async (pid) => {
      const file = await fileOf?.(pid)
      if (file !== undefined) names.set(pid, file.replace(/ \(deleted\)$/u, '').split('/').at(-1) ?? file)
    }))
    const rest = pids.filter(pid => !names.has(pid))
    if (rest.length > 0) {
      const listed = parsePsNames(await run('ps', ['-o', 'pid=,args=', '-p', rest.join(',')]).catch(() => ''))
      for (const [pid, name] of listed) names.set(pid, name)
    }
    return names
  }
  /** Program names of the processes that own the windows last listed by GNOME Shell. */
  let programNames: ReadonlyMap<number, string> = new Map()
  /**
   * GNOME names a window by its app id (org.gnome.Calculator); the program (gnome-calculator) is what was launched and
   * what other desktops report. A script's interpreter says less than the app id, which then stays.
   */
  const nameProcesses = async (found: readonly { pid: number; wm_class: string }[]): Promise<void> => {
    const pids = [...new Set(found.map(window => window.pid).filter(pid => pid > 0))]
    if (pids.every(pid => programNames.has(pid))) return
    const read = await namesOf(pids)
    programNames = new Map(found.map((window) => {
      const name = read.get(window.pid)
      return [window.pid, name === undefined || INTERPRETERS.test(name) ? window.wm_class : name]
    }))
  }
  const windows = async (): Promise<WindowInfo[]> => {
    if (wayland) {
      const kind = await whichCompositor()
      const shell = kind === 'shell' ? await gnomeShell() : undefined
      if (shell !== undefined) {
        const found = await shell.windows()
        shellWindows = new Map(found.map(window => [window.id, window]))
        await nameProcesses(found)
        return found.map(window => ({
          handle: window.id, pid: window.pid, process: programNames.get(window.pid) ?? window.wm_class, title: window.title,
          ...window.wm_class === '' ? {} : { appId: window.wm_class },
          x: window.x, y: window.y, width: window.width, height: window.height, minimized: window.minimized, foreground: window.focus,
        }))
      }
      if (kind === 'sway') return parseSwayTree(await helper('swaymsg', ['-t', 'get_tree', '--raw']))
      if (kind === 'hyprland') {
        const active = await run('hyprctl', ['activewindow', '-j']).catch(() => '')
        return parseHyprClients(await helper('hyprctl', ['clients', '-j']), active)
      }
      if (kind === 'gnome') return parseWindowCalls(await gnome('List'), id => gnome('Details', [String(id)]))
      if (kind === 'kde') return kdeWindows()
      // Other compositors keep native windows private; XWayland windows are still listed through wmctrl.
      if ((env['DISPLAY'] ?? '').length === 0) {
        throw new CuaDriverError(
          'this Wayland compositor does not let programs list its windows; Sway and Hyprland do, GNOME does with the '
          + 'Window Calls extension and KDE with kdotool (desktop_setup says how to add them), and otherwise windows of X11 apps are '
          + 'listed when XWayland runs. Use desktop_screenshot and desktop_ocr to see the screen, and desktop_pointer and desktop_keys '
          + 'to act',
          'CUA_DRIVER_UNAVAILABLE',
        )
      }
    }
    const active = await run('xdotool', ['getactivewindow']).then(out => Number(out.trim()), () => undefined)
    // A window that closes while wmctrl reads the list makes it fail with BadWindow: read the list again.
    let listing = ''
    for (let attempt = 1; ; attempt++) {
      try {
        listing = await helper('wmctrl', ['-lpG'])
        break
      } catch (error) {
        if (attempt >= 3 || !/BadWindow/u.test(String(error instanceof Error ? error.message : error))) throw error
        await new Promise(resolve => setTimeout(resolve, 100))
      }
    }
    const listed = parseWmctrl(listing, active)
    if (listed.length === 0) return listed
    // wmctrl's positions are off under reparenting window managers; xwininfo and the frame extents give the real ones.
    const geometry = await run('sh', ['-c', X11_GEOMETRY, 'sh', ...listed.map(window => hex(window.handle))]).catch(() => '')
    const placed = applyX11Geometry(listed, geometry)
    clients = placed.clients
    frames = placed.frames
    // wmctrl names no process; ps does, so windows can be chosen by app name as on Windows. The command line is used
    // rather than comm, which the kernel cuts at 15 characters (gnome-calculato).
    const pids = [...new Set(placed.windows.map(window => window.pid).filter(pid => pid > 0))]
    const names = await namesOf(pids)
    return placed.windows.map(window => window.process.length > 0 ? window : { ...window, process: names.get(window.pid) ?? '' })
  }
  /** The content area of each X11 window as last listed, which captures and text recognition of a window cover. */
  let clients: ReadonlyMap<number, CaptureArea> = new Map()
  /** The frame each X11 window had as last listed; a move asks for the outer size, wmctrl sets the content size. */
  let frames: ReadonlyMap<number, FrameExtents> = new Map()
  /** Where the last element search found its matches. */
  let foundPoints: { handle: number; at: number; points: ReadonlyMap<number, { x: number; y: number }> } | undefined
  /** Text on one part of the screen. */
  const recognize = async (asked: CaptureArea): Promise<OcrLine[]> => {
    const area = await onDesktop(asked)
    const file = join(await mkdtemp(join(tmpdir(), 'hackdev-ocr-')), 'area.png')
    try {
      await shoot(file, area)
      const tsv = await run('tesseract', [file, '-', 'tsv']).catch((error: unknown) => {
        throw new CuaDriverError(
          `${String(error instanceof Error ? error.message : error)}. Reading text from the screen uses tesseract: `
          + 'install it with sudo apt-get install -y tesseract-ocr',
          'CUA_DRIVER_UNAVAILABLE',
          { cause: error },
        )
      })
      return parseTesseractTsv(tsv, area.x, area.y)
    } finally {
      await rm(join(file, '..'), { recursive: true, force: true }).catch(() => {})
    }
  }
  /** The names last read off an open menu whose items have none. */
  let menuNames: { handle: number; at: number; names: ReadonlyMap<number, NamedItem> } | undefined
  /** Read the names of an open menu's items off the screen when the app gives none; empty otherwise. */
  const namesOfMenu = async (handle: number, text: string): Promise<ReadonlyMap<number, NamedItem>> => {
    const items = unnamedItems(text)
    if (items.length === 0) return new Map()
    // Without text recognition the items stay unnamed, as the app lists them.
    const names = nameItems(items, await recognize(menuArea(items)).catch((): OcrLine[] => []))
    menuNames = { handle, at: Date.now(), names }
    return names
  }
  /** Read or operate the controls of one window through AT-SPI; see ATSPI_CONTROLS. */
  const accessible = async (handle: number, mode: AtspiMode, ...rest: string[]): Promise<string> => {
    const window = (await windows()).find(candidate => candidate.handle === handle)
    if (window === undefined) throw new CuaDriverError(`no window with handle ${String(handle)}`, 'CUA_DRIVER_NOT_FOUND')
    // A native Wayland app does not know where its window is; the shell does.
    const native = shellWindows.get(handle)
    const rects = native?.wayland === true
      ? [`\u0001${[native.x, native.y, native.width, native.bufferX, native.bufferY].map(int).join(',')}`] : []
    try {
      return await run('python3', [...atspiArgs(mode, window.pid, window.title, ...rest), ...rects], 15_000)
    } catch (error) {
      const reason = String(error instanceof Error ? error.message : error)
      if (/no accessible window/u.test(reason)) {
        throw new CuaDriverError(
          `"${window.title}" exposes no controls (some Java, game and older apps do not); work with its text instead: `
          + 'desktop_ocr with the window to read it with positions, then desktop_pointer to click',
          'CUA_DRIVER_NOT_FOUND',
          { cause: error },
        )
      }
      if (/timed? ?out|killed/iu.test(reason)) {
        throw new CuaDriverError(
          `"${window.title}" did not answer in time; it may be busy or showing a dialog. List the windows, or look at it with desktop_screenshot`,
          'CUA_DRIVER_FAILED',
          { cause: error },
        )
      }
      // The script's own refusals (an unknown element, a control off screen) need no install hint.
      if (/element \[\d+\]|unknown (?:element action|mode)/u.test(reason)) {
        throw new CuaDriverError(reason, 'CUA_DRIVER_FAILED', { cause: error })
      }
      throw new CuaDriverError(
        `${reason}. Window controls use the accessibility bus: install it with ${ATSPI_HELPERS} and make sure `
        + 'assistive technologies are enabled in the desktop settings, or capture the window with desktop_screenshot.',
        'CUA_DRIVER_UNAVAILABLE',
        { cause: error },
      )
    }
  }
  /** What an app that these tools start gets told, so that its windows and controls can be seen and used. */
  const appSettings = async (): Promise<{ asX11: boolean; settings: readonly string[] }> => {
    const xwayland = wayland && (env['DISPLAY'] ?? '').length > 0
    const compositor = xwayland ? await whichCompositor() : undefined
    const asX11 = compositor === 'xwayland'
    return { asX11, settings: [...asX11 ? X11_APP_ENV : xwayland && compositor !== 'kde' ? [QT_X11_ENV] : [], ...ACCESSIBLE_APP_ENV] }
  }
  /** Run a window command through the compositor (Sway, Hyprland) or wmctrl. */
  const manage = async (
    handle: number, sway: string, hypr: readonly string[], x11: () => Promise<void>, signal?: AbortSignal,
  ): Promise<void> => {
    const kind = wayland ? await whichCompositor() : 'xwayland'
    if (kind === 'sway') await helper('swaymsg', [`[con_id=${String(Math.trunc(handle))}] ${sway}`], signal)
    else if (kind === 'hyprland') {
      for (const command of hypr) await helper('hyprctl', ['dispatch', ...command.replaceAll('$W', `address:${hex(handle)}`).split(' ')], signal)
    } else await x11()
  }
  return {
    list,
    async capture(path, display, maxDimension) {
      const part = display === undefined ? undefined : await onDesktop(display)
      const area = part ?? (await list()).reduce<CaptureArea | undefined>((all, next) => all === undefined ? next : {
        ...all,
        x: Math.min(all.x, next.x), y: Math.min(all.y, next.y),
        width: Math.max(all.x + all.width, next.x + next.width) - Math.min(all.x, next.x),
        height: Math.max(all.y + all.height, next.y + next.height) - Math.min(all.y, next.y),
      }, undefined)
      const scale = area === undefined ? 1 : fitScale(area.width, area.height, maxDimension)
      await shoot(path, part, scale < 1 ? maxDimension : undefined)
      return {
        width: Math.round((area?.width ?? 0) * scale), height: Math.round((area?.height ?? 0) * scale), scale,
        ...part !== undefined && part !== display ? { x: part.x, y: part.y } : {},
      }
    },
    async pointer(x, y, button, count, modifiers, signal) {
      if (await shellInput('pointer', { x: Math.round(x), y: Math.round(y), button, count, hold: modifiers?.x11.split('+') ?? [] }, signal)) return
      const portal = await activePortal()
      if (portal !== undefined) {
        await portal.pointer(x, y, button, count, modifiers, signal)
        return
      }
      await consented(async () => {
        if (!await useXdotool()) {
          if (button !== 'none' && modifiers !== undefined) await helper('ydotool', ydotoolHoldArgs(modifiers.x11, true), signal)
          try {
            await ydoMove(x, y, signal)
            if (button !== 'none') {
              await helper('ydotool', ['click', '--repeat', String(count), '--next-delay', '60', ydotoolClickCode(button, 'click')], signal)
            }
          } finally {
            if (button !== 'none' && modifiers !== undefined) await helper('ydotool', ydotoolHoldArgs(modifiers.x11, false))
          }
          return
        }
        const held = button === 'none' || modifiers === undefined ? [] : modifiers.x11.split('+')
        const press = button === 'none' ? [] : [
          ...held.flatMap(key => ['keydown', key]),
          'click', '--repeat', String(count), X11_BUTTONS[button],
          ...held.toReversed().flatMap(key => ['keyup', key]),
        ]
        if (await throughXWayland()) {
          await pointAtX11(x, y, signal)
          if (press.length > 0) await helper('xdotool', press, signal)
          return
        }
        await helper('xdotool', ['mousemove', '--sync', int(x), int(y), ...press], signal)
      })
    },
    async drag(fromX, fromY, toX, toY, button, signal) {
      if (await shellInput('drag', { fromX, fromY, toX, toY, button }, signal)) return
      const portal = await activePortal()
      if (portal !== undefined) {
        await portal.drag(fromX, fromY, toX, toY, button, signal)
        return
      }
      await consented(async () => {
        if (await useXdotool()) {
          if (await throughXWayland()) {
            await pointAtX11(toX, toY, signal)
            await pointAtX11(fromX, fromY, signal)
          }
          await helper('xdotool', linuxDragArgs(fromX, fromY, toX, toY, X11_BUTTONS[button]), signal)
          return
        }
        await ydoMove(fromX, fromY, signal)
        await helper('ydotool', ['click', ydotoolClickCode(button, 'down')], signal)
        try {
          const steps = Math.max(8, Math.min(40, Math.round((Math.abs(toX - fromX) + Math.abs(toY - fromY)) / 25)))
          for (let step = 1; step <= steps; step++) {
            await helper('ydotool', ydotoolMoveArgs(fromX + (toX - fromX) * step / steps, fromY + (toY - fromY) * step / steps))
          }
        } finally {
          await helper('ydotool', ['click', ydotoolClickCode(button, 'up')])
        }
      })
    },
    async scroll(x, y, clicks, horizontal, signal) {
      if (await shellInput('scroll', { x: Math.round(x), y: Math.round(y), clicks: Math.round(clicks), horizontal }, signal)) return
      const portal = await activePortal()
      if (portal !== undefined) {
        await portal.scroll(x, y, clicks, horizontal, signal)
        return
      }
      await consented(async () => {
        if (await useXdotool()) {
          let wheel: string
          if (horizontal) wheel = clicks > 0 ? '7' : '6'
          else wheel = clicks > 0 ? '4' : '5'
          if (await throughXWayland()) await pointAtX11(x, y, signal)
          await helper('xdotool', ['mousemove', '--sync', int(x), int(y), 'click', '--repeat', String(Math.abs(Math.round(clicks))), wheel], signal)
          return
        }
        await ydoMove(x, y, signal)
        // ydotool wheel steps: positive y scrolls up, so a downward scroll (positive clicks) is negative.
        const amount = String(-Math.round(clicks))
        await helper('ydotool', ['mousemove', '--wheel', '-x', horizontal ? String(Math.round(clicks)) : '0', '-y', horizontal ? '0' : amount], signal)
      })
    },
    async keys(chords, signal) {
      if (await shellInput('keys', { chords: chords.map(chord => chord.x11.split('+')) }, signal)) return
      const portal = await activePortal()
      if (portal !== undefined) {
        await portal.keys(chords, signal)
        return
      }
      await keyboardAtX11()
      await consented(async () => {
        await tool(ydotoolKeyArgs(chords.map(chord => chord.x11)), ['key', '--clearmodifiers', ...chords.map(chord => chord.x11)], signal)
      })
    },
    async pressButton(x, y, pressed, down, signal) {
      if (await shellInput('button', { x, y, button: pressed, down }, signal)) return
      const portal = await activePortal()
      if (portal !== undefined) {
        await portal.pressButton(x, y, pressed, down, signal)
        return
      }
      await consented(async () => {
        if (!await useXdotool()) {
          if (x !== undefined && y !== undefined) await ydoMove(x, y, signal)
          await helper('ydotool', ['click', ydotoolClickCode(pressed, down ? 'down' : 'up')], signal)
          return
        }
        if (down && x !== undefined && y !== undefined && await throughXWayland()) {
          await pointAtX11(x, y, signal)
          await helper('xdotool', ['mousedown', X11_BUTTONS[pressed]], signal)
          return
        }
        const move = x === undefined || y === undefined ? [] : ['mousemove', '--sync', int(x), int(y)]
        await helper('xdotool', [...move, down ? 'mousedown' : 'mouseup', X11_BUTTONS[pressed]], signal)
      })
    },
    async holdKeys(chord, down, signal) {
      if (await shellInput('hold', { chord: chord.x11.split('+'), down }, signal)) return
      const portal = await activePortal()
      if (portal !== undefined) {
        await portal.holdKeys(chord, down, signal)
        return
      }
      // Releasing is always sent; only pressing has to reach an X11 window.
      if (down) await keyboardAtX11()
      await consented(async () => {
        await tool(ydotoolHoldArgs(chord.x11, down), [down ? 'keydown' : 'keyup', chord.x11], signal)
      })
    },
    async type(text, paste, signal) {
      const shell = await gnomeShell()
      if (shell !== undefined) {
        stayAwake()
        await untilCancelled(shell.type(text, paste === true, signal), signal)
        return
      }
      /** Asked only where a Wayland paste is pressed from here; a window that cannot be told takes the usual keys. */
      const frontPaste = async (): Promise<ReturnType<typeof pasteKeys>> => {
        const listed = await windows().catch((): WindowInfo[] => [])
        return pasteKeys(listed.find(window => window.foreground)?.process ?? '')
      }
      const portal = await activePortal()
      if (portal !== undefined) {
        const chord = paste === true ? await frontPaste() : undefined
        if (chord !== undefined) {
          const copied = await run('sh', ['-c', PORTAL_COPY, 'sh', text], 10_000).then(out => out, () => '')
          if (copied.startsWith('COPIED\n')) {
            await portal.keys(parseKeys(chord), signal)
            const earlier = copied.slice('COPIED\n'.length)
            if (earlier !== '') {
              await new Promise(resolve => setTimeout(resolve, PASTE_SETTLE_MS))
              await run('sh', ['-c', 'printf %s "$1" | wl-copy', 'sh', earlier], 10_000).catch(() => '')
            }
            return
          }
        }
        await portal.type(text, signal)
        return
      }
      const pid = await keyboardAtX11()
      const send = async (): Promise<void> => {
        // Long text goes through the clipboard (wl-clipboard on Wayland, xclip on X11), putting the earlier clipboard
        // text back; without the clipboard tool it is typed.
        if (paste === true) {
          // The X11 script asks for the window's class itself.
          const x11 = await useXdotool()
          const chord = x11 ? 'ctrl+v' : await frontPaste()
          const pressed = chord === 'ctrl+shift+v' ? [TERMINAL_PASTE_KEYS] : []
          const pasted = chord !== undefined
            && await run('sh', ['-c', x11 ? LINUX_PASTE : WAYLAND_PASTE, 'sh', text, ...pressed], 30_000).then(out => out.trim() === 'PASTED', () => false)
          if (pasted) return
        }
        // Both tools wait 12 ms per character, so long text needs more than the default limit.
        if (await useXdotool()) {
          // xdotool types a newline as the Linefeed key, which single-line fields ignore: each one is pressed as Return.
          for (const [index, part] of text.split(/\r?\n/u).entries()) {
            if (index > 0) await helper('xdotool', ['key', '--clearmodifiers', 'Return'], signal)
            if (part.length > 0) await helper('xdotool', ['type', '--clearmodifiers', '--delay', '12', '--', part], signal, 30_000 + part.length * 15)
          }
          return
        }
        await helper('ydotool', ['type', '--key-delay', '12', '--', text], signal, 30_000 + text.length * 15)
      }
      if (await isGated()) await typeGated(pid, text, send)
      else await send()
    },
    windows,
    hidesWindows: async () => wayland && await whichCompositor() === 'xwayland',
    async windowAt(x, y) {
      const shell = await gnomeShell()
      if (shell !== undefined) return Number(await shell.call('windowAt', { x: Math.round(x), y: Math.round(y) }))
      // X11 keeps a stacking order of its own windows. Wayland compositors keep theirs private, so there it answers
      // only while input goes to X11 apps through XWayland and the window list is the X11 one.
      if (wayland && (await whichCompositor() !== 'xwayland' || !await useXdotool())) return undefined
      const stacking = parseStacking(await helper('xprop', ['-root', '-notype', '_NET_CLIENT_LIST_STACKING']))
      return topWindowAt(await windows(), stacking, x, y)
    },
    async window(handle, action, signal) {
      if (await shellInput('act', { id: Math.trunc(handle), action }, signal)) return
      const kind = wayland ? await whichCompositor() : 'xwayland'
      if (kind === 'gnome') {
        const method = { focus: 'Activate', restore: 'Activate', minimize: 'Minimize', maximize: 'Maximize', close: 'Close' }[action]
        await gnome(method, [String(Math.trunc(handle))], signal)
        return
      }
      if (kind === 'kde') {
        const uuid = kdeId(handle)
        if (action === 'maximize') {
          await helper('kdotool', ['windowstate', '--add', 'MAXIMIZED_VERT', uuid], signal)
          await helper('kdotool', ['windowstate', '--add', 'MAXIMIZED_HORZ', uuid], signal)
        } else {
          await helper('kdotool', [{ focus: 'windowactivate', restore: 'windowactivate', minimize: 'windowminimize', close: 'windowclose' }[action], uuid], signal)
        }
        return
      }
      const id = hex(handle)
      if (action === 'focus' || action === 'restore') {
        await manage(handle, action === 'restore' ? 'scratchpad show, focus' : 'focus', ['focuswindow $W'], () => helper('wmctrl', ['-ia', id], signal).then(() => {}), signal)
      } else if (action === 'minimize') {
        await manage(handle, 'move scratchpad', ['movetoworkspacesilent special,$W'],
          () => helper('xdotool', ['windowminimize', String(Math.trunc(handle))], signal).then(() => {}), signal)
      } else if (action === 'maximize') {
        await manage(handle, 'fullscreen enable', ['focuswindow $W', 'fullscreen 1'],
          () => helper('wmctrl', ['-ir', id, '-b', 'add,maximized_vert,maximized_horz'], signal).then(() => {}), signal)
      } else {
        await manage(handle, 'kill', ['closewindow $W'], () => helper('wmctrl', ['-ic', id], signal).then(() => {}), signal)
      }
    },
    async open(target) {
      const safe = assertSafeOpenTarget(target)
      await helper('sh', ['-c', OPEN_SCRIPT, 'sh', safe, ...(await appSettings()).settings])
    },
    async readText(handle) {
      // An app needs a moment to show what was typed or pressed; reading at once would return the state before it.
      const early = READ_SETTLE_MS - (Date.now() - lastInputAt)
      if (early > 0) await new Promise(resolve => setTimeout(resolve, early))
      const text = await accessible(handle, 'read')
      const names = await namesOfMenu(handle, text)
      return withMenuNames(text, names)
    },
    async findElements(handle, query) {
      const found = await accessible(handle, 'find', query.name ?? '', query.role ?? '', query.automationId ?? '', '15',
        ...query.distance === true ? ['distance'] : []).catch((error: unknown) => {
        // An app without controls has no match, so the caller looks for the name in the text on screen instead.
        if (error instanceof CuaDriverError && error.code === 'CUA_DRIVER_NOT_FOUND' && error.message.includes('exposes no controls')) return ''
        throw error
      })
      const names = await namesOfMenu(handle, found)
      const wanted = (query.name ?? '').trim().toLowerCase()
      const rows = withMenuNames(found, names).split('\n').flatMap((line) => {
        if (!line.startsWith('?')) return [line]
        const name = names.get(Number(/^\?\[(\d+)\]/u.exec(line)?.[1]))?.name.toLowerCase()
        if (name === undefined || !name.includes(wanted)) return []
        return [`${name === wanted || wanted === '' ? '=' : '~'}${line.slice(1)}`]
      }).join('\n')
      // A click right after the search uses the positions it found instead of walking the window again.
      foundPoints = { handle, at: Date.now(), points: new Map(rows.trim().split('\n').flatMap((line) => {
        // Where to scroll for one that is out of view is asked for when it is clicked.
        const match = line.includes(OUT_OF_VIEW) ? null : /^[=~]\[(\d+)\] .* @\((-?\d+),(-?\d+)\)/u.exec(line)
        return match === null ? [] : [[Number(match[1]), { x: Number(match[2]), y: Number(match[3]) }] as const]
      })) }
      return rows
    },
    async elementPoint(handle, index) {
      const known = foundPoints !== undefined && foundPoints.handle === handle && Date.now() - foundPoints.at < FOUND_POINT_MS
        ? foundPoints.points.get(Math.trunc(index)) : undefined
      if (known !== undefined) return known
      const [x, y, left, top, right, bottom] = (await accessible(handle, 'point', String(Math.trunc(index)))).trim().split(/\s+/u).map(Number)
      if (x === undefined || y === undefined || !Number.isFinite(x) || !Number.isFinite(y)) {
        throw new CuaDriverError(`element [${String(index)}] has no position on screen`, 'CUA_DRIVER_UNAVAILABLE')
      }
      if (left !== undefined && top !== undefined && right !== undefined && bottom !== undefined) {
        return { x, y, view: { left, top, right, bottom } }
      }
      // Still the open menu that was read: its items are where their text was seen.
      const open = menuNames?.handle === handle && Date.now() - menuNames.at < MENU_NAMES_MS
      const item = open ? menuNames?.names.get(Math.trunc(index)) : undefined
      return item !== undefined && Math.abs(item.y - y) <= MENU_SHIFT ? { x: item.x, y: item.y } : { x, y }
    },
    async elementText(handle, index, from, count, margin) {
      const start = Math.max(0, from - margin)
      const out = await accessible(handle, 'text', String(Math.trunc(index)), String(start), String(from + count + margin))
      const [line, total, wide] = parseTextPart(out)
      // The accessibility bus counts whole characters, not the units of a JavaScript string.
      const characters = Array.from(wide)
      const at = Math.min(from - start, characters.length), end = Math.min(at + count, characters.length)
      return {
        line, from: start + at, to: start + end, total,
        text: characters.slice(at, end).join(''), before: characters.slice(0, at).join(''), after: characters.slice(end).join(''),
      }
    },
    async elementAction(handle, index, action, value) {
      return accessible(handle, 'act', String(Math.trunc(index)), action, value ?? '')
    },
    async place(handle, x, y, width, height, signal) {
      if (await shellInput('place', { id: Math.trunc(handle), x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) }, signal)) return
      const kind = wayland ? await whichCompositor() : 'xwayland'
      if (kind === 'gnome') {
        await gnome('Unmaximize', [String(Math.trunc(handle))], signal).catch(() => '')
        await gnome('MoveResize', [String(Math.trunc(handle)), int(x), int(y), int(width), int(height)], signal)
        return
      }
      if (kind === 'kde') {
        const uuid = kdeId(handle)
        await helper('kdotool', ['windowmove', uuid, int(x), int(y)], signal)
        await helper('kdotool', ['windowsize', uuid, int(width), int(height)], signal)
        return
      }
      const id = hex(handle)
      await manage(handle, `floating enable, move absolute position ${int(x)} ${int(y)}, resize set ${int(width)} ${int(height)}`,
        ['setfloating $W', `movewindowpixel exact ${int(x)} ${int(y)},$W`, `resizewindowpixel exact ${int(width)} ${int(height)},$W`],
        async () => {
          await helper('wmctrl', ['-ir', id, '-b', 'remove,maximized_vert,maximized_horz'], signal)
          const frame = frames.get(handle) ?? { left: 0, right: 0, top: 0, bottom: 0 }
          const inner = `${int(Math.max(1, width - frame.left - frame.right))},${int(Math.max(1, height - frame.top - frame.bottom))}`
          await helper('wmctrl', ['-ir', id, '-e', `0,${int(x)},${int(y)},${inner}`], signal)
        }, signal)
    },
    async launch(app, file) {
      const name = app.trim()
      // In a Wayland session that keeps its windows private, apps start as X11 apps under XWayland, so these tools can
      // list, read and operate them.
      const { asX11, settings } = await appSettings()
      const start = (command: string, more: readonly string[] = []): Promise<string> => file === undefined
        ? run('sh', ['-c', LAUNCH_SCRIPT, 'sh', accessibleLaunch(command), ...settings, ...more])
        : run('sh', ['-c', OPEN_WITH_SCRIPT, 'sh', command, file, ...settings, ...more])
      try {
        await start(name)
      } catch (error) {
        // Not a command or an id: the name shown in the app menu, such as Calculator.
        const menu = await desktopApps(env)
        const [app, ...others] = matchApps(menu, name)
        if (app !== undefined && (others.length === 0 || [app.name, app.ownName].some(one => one?.toLowerCase() === name.toLowerCase()))) {
          // The starter looks in the same folders, or it would not know the entry; the script splits its settings at spaces.
          const folders = sharedDataDirs(env)
          await start(app.id, folders === env['XDG_DATA_DIRS'] || /\s/u.test(folders) ? [] : [`XDG_DATA_DIRS=${folders}`])
          return `${file === undefined ? 'Started' : `Opened ${file} in`} ${app.name} (${app.id})`
        }
        const like = app === undefined ? similarApps(menu, name) : [app, ...others].slice(0, 6)
        const choices = like.length === 0 ? '' : ` Apps like it: ${like.map(one => `${one.name} (${one.id})`).join(', ')}.`
        throw new CuaDriverError(
          `could not start "${name}": ${String(error instanceof Error ? error.message : error)}. `
          + `Pass the app's name from the app menu, its command (with arguments) or its .desktop id.${choices}`,
          'CUA_DRIVER_FAILED',
          { cause: error },
        )
      }
      return asX11 ? `Started ${name} as an X11 app, so its windows can be listed and operated` : `Started ${name}`
    },
    async setup() {
      const probe = new Map(parseProbe(await run('sh', ['-c', LINUX_PROBE], 30_000)))
      probe.set('hackdevshell', await gnomeShell() === undefined ? 'no' : 'yes')
      return linuxSetup(probe, env, wayland)
    },
    async inputHint() {
      if (await gnomeShell() !== undefined || !await isGated()) return undefined
      const asking = await portalPrompt(true)
      return asking !== undefined
        ? `GNOME is asking the person to allow remote interaction ("${asking}"); the input is held until they answer and then delivered to whatever window has focus. Ask them to answer it, then check the windows. Its Allow Remote Interaction switch must be on before Share: sharing with the switch off starts a session that drops every key and click.`
        : 'This GNOME desktop holds simulated keys and clicks until the person allows remote interaction in a prompt on the screen, and asks again after a while; if nothing reacts, ask them to check the screen. '
        + 'The prompt can take a few seconds to appear after the first key. Its Allow Remote Interaction switch must be on before Share; '
        + 'if no prompt shows while the top bar has a screen-sharing indicator, the session was shared with the switch off and drops all input: '
        + 'ask the person to stop it from the top bar, then turn the switch on when the prompt returns.'
    },
    async captureWindow(path, window, maxDimension) {
      const shell = await gnomeShell()
      if (shell !== undefined) {
        if (window.minimized) return undefined
        const drawn = await shell.call('captureWindow', { id: window.handle, path }).then(() => true, () => false)
        if (!drawn) return undefined
        const scale = fitScale(window.width, window.height, maxDimension)
        // The capture is in physical pixels; bring it to the window's logical size, scaled to fit.
        const width = Math.round(window.width * scale), height = Math.round(window.height * scale)
        await helper('convert', [path, '-resize', `${int(width)}x${int(height)}!`, path])
        return { width, height, scale, x: window.x, y: window.y }
      }
      if (!await drawsX11(window)) return undefined
      // ImageMagick captures the content area, without the title bar the window manager draws.
      const content = clients.get(window.handle) ?? window
      const scale = fitScale(content.width, content.height, maxDimension)
      const resize = scale < 1 ? ['-resize', `${int(maxDimension)}x${int(maxDimension)}>`] : []
      const drawn = await run('import', ['-window', hex(window.handle), ...resize, path]).then(() => true, () => false)
      if (!drawn) return undefined
      return { width: Math.round(content.width * scale), height: Math.round(content.height * scale), scale, x: content.x, y: content.y }
    },
    async ocrWindow(window) {
      const shell = await gnomeShell()
      if (shell === undefined ? !await drawsX11(window) : window.minimized) return undefined
      const file = join(await mkdtemp(join(tmpdir(), 'hackdev-ocr-')), 'window.png')
      try {
        const drawing = shell === undefined
          ? run('import', ['-window', hex(window.handle), file])
          : shell.call('captureWindow', { id: window.handle, path: file })
            .then(() => helper('convert', [file, '-resize', `${int(window.width)}x${int(window.height)}!`, file]))
        if (!await drawing.then(() => true, () => false)) return undefined
        const tsv = await run('tesseract', [file, '-', 'tsv']).catch((error: unknown) => {
          throw new CuaDriverError(
            `${String(error instanceof Error ? error.message : error)}. Reading text from the screen uses tesseract: `
            + 'install it with sudo apt-get install -y tesseract-ocr',
            'CUA_DRIVER_UNAVAILABLE',
            { cause: error },
          )
        })
        const content = shell === undefined ? clients.get(window.handle) ?? window : window
        return parseTesseractTsv(tsv, content.x, content.y)
      } finally {
        await rm(join(file, '..'), { recursive: true, force: true }).catch(() => {})
      }
    },
    ocr: recognize,
    close() {
      release()
      void portalCandidate?.close()
    },
  }
}

/**
 * The backend for this platform, or undefined where the platform's own provider covers every display.
 * @param platform - Node platform name.
 * @param options - Windows administrator helper settings.
 * @returns the backend.
 */
export function displayBackend(
  platform: NodeJS.Platform = process.platform,
  options: WindowsBackendOptions = {},
): DisplayBackend | undefined {
  if (platform === 'win32') return windowsBackend(undefined, options)
  if (platform === 'linux') return linuxBackend()
  return undefined
}

/** Find a display by index; throws a model-readable error for an unknown one. */
function pick(displays: readonly DisplayInfo[], index: number): DisplayInfo {
  const display = displays.find(candidate => candidate.index === index)
  if (display === undefined) {
    throw new CuaDriverError(
      `no display ${String(index)}; connected displays: ${displays.map(d => String(d.index)).join(', ') || 'none'}`,
      'CUA_DRIVER_NOT_FOUND',
    )
  }
  return display
}

/** Summary line for one display. */
function describe(display: DisplayInfo): string {
  return `${String(display.index)}: ${display.name}${display.primary ? ' (primary)' : ''} ${String(display.width)}x${String(display.height)} at (${String(display.x)}, ${String(display.y)})`
}

/**
 * Summary line for one window.
 * @param window - the window.
 * @returns its handle, process, title and state on one line.
 */
export function describeWindow(window: WindowInfo): string {
  const flags = [window.foreground ? 'foreground' : '', window.minimized ? 'minimized' : '', window.elevated === true ? 'administrator' : '']
    .filter(flag => flag.length > 0)
  return `handle ${String(window.handle)} pid ${String(window.pid)}${window.process.length > 0 ? ` ${window.process}` : ''} "${window.title}" `
    + `${String(window.width)}x${String(window.height)} at (${String(window.x)}, ${String(window.y)})${flags.length > 0 ? ` [${flags.join(', ')}]` : ''}`
}

/**
 * Whether a window belongs to the app a person would call by a name that its title does not show: the name these tools
 * started it by, or a word of its process name, such as "terminal" in gnome-terminal-server.
 * @param window - the window.
 * @param name - the name in lower case.
 * @returns true when it does.
 */
function isWindowOf(window: WindowInfo, name: string): boolean {
  const words = (text: string): string[] => text.toLowerCase().replace(/\.exe$/u, '').split(/[^\p{L}\p{M}\p{N}]+/u).filter(word => word !== '')
  const asked = words(name)
  return name.length > 2 && asked.length > 0 && [window.app ?? '', window.process].some((app) => {
    const own = new Set(words(app))
    return asked.every(word => own.has(word))
  })
}

/**
 * Choose one window by handle or by a case-insensitive title fragment.
 * @param windows - current top-level windows.
 * @param handle - exact handle, when given.
 * @param title - title fragment, when given.
 * @returns the window.
 * @throws when nothing matches, or a title matches several windows.
 */
export function selectWindow(windows: readonly WindowInfo[], handle?: number, title?: string): WindowInfo {
  if (handle !== undefined) {
    const found = windows.find(window => window.handle === handle)
    if (found === undefined) {
      throw new CuaDriverError(
        `no visible top-level window with handle ${String(handle)}; call desktop_window with action list`,
        'CUA_DRIVER_NOT_FOUND',
      )
    }
    return found
  }
  if (title === undefined || title.trim().length === 0) {
    throw new CuaDriverError('pass handle or title', 'CUA_DRIVER_INVALID_ARGUMENT')
  }
  const needle = title.trim().toLowerCase()
  let matches = windows.filter(window => window.title.toLowerCase().includes(needle))
  // A process name such as "notepad" or "chrome" also finds the app's window when no title contains it.
  if (matches.length === 0) matches = windows.filter(window => window.process.toLowerCase().replace(/\.exe$/u, '') === needle.replace(/\.exe$/u, ''))
  if (matches.length === 0) matches = windows.filter(window => isWindowOf(window, needle))
  const exact = matches.filter(window => window.title.toLowerCase() === needle)
  if (exact.length === 1 && exact[0] !== undefined) return exact[0]
  if (matches.length === 1 && matches[0] !== undefined) return matches[0]
  if (matches.length === 0) {
    throw new CuaDriverError(`no window title contains "${title}"; open windows:\n${windowList(windows)}`, 'CUA_DRIVER_NOT_FOUND')
  }
  // "notepad" names the app: its own windows outrank others that merely mention it, such as a browser tab titled
  // "Open Notepad and ...". Among several of its windows, the one in front, usually the one just launched, wins.
  const app = needle.replace(/\.exe$/u, '')
  const own = matches.filter(window => window.process.toLowerCase().replace(/\.exe$/u, '') === app
    || window.title.toLowerCase().endsWith(` - ${needle}`))
  if (own.length === 1 && own[0] !== undefined) return own[0]
  const front = (own.length > 0 ? own : matches).find(window => window.foreground)
  if (front !== undefined) return front
  if (own.length > 0) matches = own
  throw new CuaDriverError(
    `${String(matches.length)} windows match "${title}"; pass handle:\n${windowList(matches)}`,
    'CUA_DRIVER_CONFLICT',
  )
}

/** Window lines for an error message, at most 15 so a crowded desktop does not flood the model. */
function windowList(windows: readonly WindowInfo[]): string {
  const shown = windows.slice(0, 15).map(describeWindow).join('\n')
  return windows.length > 15 ? `${shown}\n... and ${String(windows.length - 15)} more; call desktop_window with action list` : shown
}

/**
 * Poll the window list until a window whose title contains `title` appears, or until none does when `gone`.
 * @param backend - platform backend.
 * @param title - title fragment, compared case-insensitively.
 * @param gone - wait for the window to close instead.
 * @param timeoutMs - limit, 500 to 60000 milliseconds.
 * @param signal - cancels the wait.
 * @param intervalMs - polling interval.
 * @returns a description of the window that appeared, or of the close.
 * @throws when the limit passes first.
 */
export async function waitForWindow(
  backend: Pick<DisplayBackend, 'windows'>, title: string | undefined, gone: boolean, timeoutMs: number, signal?: AbortSignal, intervalMs = 250,
): Promise<string> {
  const needle = (title ?? '').trim().toLowerCase()
  if (needle.length === 0) throw new CuaDriverError('wait needs title', 'CUA_DRIVER_INVALID_ARGUMENT')
  if (!Number.isFinite(timeoutMs) || timeoutMs < 500 || timeoutMs > 60_000) {
    throw new CuaDriverError('timeout_ms must be between 500 and 60000', 'CUA_DRIVER_INVALID_ARGUMENT')
  }
  const deadline = Date.now() + timeoutMs
  for (;;) {
    signal?.throwIfAborted()
    const open = await backend.windows()
    const match = open.find(window => window.title.toLowerCase().includes(needle)) ?? open.find(window => isWindowOf(window, needle))
    if (gone && match === undefined) return `No window title contains "${title ?? ''}" any more.`
    if (!gone && match !== undefined) return `Appeared: ${describeWindow(match)}`
    if (Date.now() >= deadline) {
      if (gone) {
        const detail = match === undefined ? '' : describeWindow(match)
        throw new CuaDriverError(
          `a window titled "${title ?? ''}" is still open after ${String(timeoutMs)} ms: ${detail}`,
          'CUA_DRIVER_TIMEOUT',
        )
      }
      throw new CuaDriverError(
        `no window title contained "${title ?? ''}" within ${String(timeoutMs)} ms`,
        'CUA_DRIVER_TIMEOUT',
      )
    }
    await new Promise(resolve => setTimeout(resolve, intervalMs))
  }
}

/**
 * Poll a window's text until it contains `text`, or until it no longer does when `gone`: a page finished loading,
 * a status reads "Done", an error message appeared or a spinner's label went away.
 * @param read - reads the window's current text.
 * @param text - text to look for, compared case-insensitively with runs of white space treated as one space.
 * @param gone - wait for the text to disappear instead.
 * @param timeoutMs - limit, 500 to 60000 milliseconds.
 * @param signal - cancels the wait.
 * @param intervalMs - polling interval.
 * @returns a description of the outcome.
 * @throws when the limit passes first.
 */
export async function waitForText(
  read: () => Promise<string>, text: string | undefined, gone: boolean, timeoutMs: number, signal?: AbortSignal, intervalMs = 400,
): Promise<string> {
  const squash = (value: string): string => oneLine(value).toLowerCase()
  const needle = squash(text ?? '')
  if (needle.length === 0) throw new CuaDriverError('wait for text needs text', 'CUA_DRIVER_INVALID_ARGUMENT')
  if (!Number.isFinite(timeoutMs) || timeoutMs < 500 || timeoutMs > 60_000) {
    throw new CuaDriverError('timeout_ms must be between 500 and 60000', 'CUA_DRIVER_INVALID_ARGUMENT')
  }
  const started = Date.now()
  for (;;) {
    signal?.throwIfAborted()
    const found = squash(await read()).includes(needle)
    const waited = Date.now() - started
    if (found !== gone) return `${gone ? 'The text is gone' : 'Found the text'} "${text ?? ''}" after ${String(waited)} ms.`
    if (waited >= timeoutMs) {
      throw new CuaDriverError(
        gone
          ? `"${text ?? ''}" was still shown after ${String(timeoutMs)} ms`
          : `"${text ?? ''}" did not appear within ${String(timeoutMs)} ms; read the window to see what it shows instead`,
        'CUA_DRIVER_TIMEOUT',
      )
    }
    await new Promise(resolve => setTimeout(resolve, intervalMs))
  }
}

/** The centre of a box, as `@(x,y)`. */
function centre(box: { x: number; y: number; width: number; height: number }): string {
  return `@(${String(Math.round(box.x + box.width / 2))},${String(Math.round(box.y + box.height / 2))})`
}

/**
 * Recognized text as numbered lines with the centre point of each, ready for a click, bounded in size. A short line
 * of two to eight words, such as a menu bar or a row of buttons, also lists each word's centre, so one word of it can
 * be clicked.
 * @param lines - recognized lines.
 * @returns the text for the model.
 */
export function formatOcr(lines: readonly OcrLine[]): string {
  const out: string[] = []
  let size = 0
  for (const [index, line] of lines.entries()) {
    const words = line.words !== undefined && line.words.length >= LISTED_WORDS[0] && line.words.length <= LISTED_WORDS[1]
      ? ` words: ${line.words.map(word => `${word.text}${centre(word)}`).join(' ')}`
      : ''
    const row = `[${String(index + 1)}] "${line.text.length > 200 ? `${line.text.slice(0, 200)}...` : line.text}" ${centre(line)}${words}`
    if (out.length >= 250 || size + row.length > 9000) {
      out.push(`... ${String(lines.length - index)} more lines; capture a smaller area to read them`)
      break
    }
    out.push(row)
    size += row.length + 1
  }
  return out.join('\n')
}

/**
 * The recognized line that best matches a label: the exact text first, then a word that is the whole label (its own
 * box, as a one-word line), then the shortest line containing it.
 * @param lines - recognized lines.
 * @param label - the visible text to find.
 * @returns the line, or undefined.
 */
export function findOcrLine(lines: readonly OcrLine[], label: string): OcrLine | undefined {
  const squash = (value: string): string => oneLine(value).toLowerCase()
  const needle = squash(label)
  if (needle.length === 0) return undefined
  // A word that is the whole label, such as "Edit" in a menu bar read as one line, is found by its own box.
  const word = lines.flatMap(line => line.words ?? []).find(candidate => squash(candidate.text) === needle)
  return lines.find(line => squash(line.text) === needle)
    ?? (word === undefined ? undefined : { ...word })
    ?? lines.filter(line => squash(line.text).includes(needle)).toSorted((a, b) => a.text.length - b.text.length)[0]
}

/** Maximum total characters of extra text (controls + OCR) appended to a `desktop_screenshot` result. */
export const SCREENSHOT_EXTRA_TEXT_LIMIT = 8000

/**
 * Bound extra text (accessible controls and/or OCR lines) appended to `desktop_screenshot`, cutting cleanly
 * at a line boundary when possible and appending a truncation notice.
 * @param extra - combined extra text sections.
 * @param limit - maximum total characters allowed (defaults to {@link SCREENSHOT_EXTRA_TEXT_LIMIT}).
 * @returns original text when within `limit`, or truncated text with a notice.
 */
export function capScreenshotExtra(extra: string, limit = SCREENSHOT_EXTRA_TEXT_LIMIT): string {
  if (extra.length <= limit) return extra
  const notice = `\n... (truncated at ${String(limit)} characters; use desktop_window read or desktop_ocr on a smaller region for the rest)`
  const budget = Math.max(0, limit - notice.length)
  if (budget === 0) return extra.slice(0, limit)
  const slice = extra.slice(0, budget)
  const lastBreak = slice.lastIndexOf('\n')
  const cut = lastBreak > Math.floor(budget / 2) ? slice.slice(0, lastBreak) : slice
  return `${cut}${notice}`
}

/**
 * Check whether the calling model route lacks native `image` input (even if a vision describer is registered),
 * resolving the route through `ctx.get('llm')` and the agent's session request header. Returns `false` when the
 * route cannot be resolved so callers keep default behavior.
 */
async function isTextOnlyRoute(ctx: Context, execution: ToolExecution): Promise<boolean> {
  const routed = execution.agent?.session.requestHeader()?.config
  const provider = routed?.provider ?? execution.agent?.options.provider
  const model = routed?.model ?? execution.agent?.options.model
  const llm = ctx.get('llm')
  if (provider === undefined || model === undefined || llm === undefined) return false
  try {
    const active = await llm.resolveModelInfo(provider, model, execution.signal)
    return active.inputModalities === undefined || !active.inputModalities.includes('image')
  } catch (error) {
    if (execution.signal.aborted) throw error
    return false
  }
}

/**
 * Describe a window after an action from fresh state, so the result never repeats the state before the action.
 * A close is followed until the window is gone; a window that stays open is reported with the process's other
 * windows, which is where a save prompt appears.
 * @param backend - platform backend.
 * @param window - the window as it was before the action.
 * @param action - the action that was sent.
 * @param signal - cancels the follow-up.
 * @param settleMs - time for the window manager to apply the action.
 * @param closeMs - how long a close is followed.
 * @param asked - the windows before the action and a way to read one, so that a question the close brings up is part of the answer.
 * @param tellOpen - after a close, also say which windows are left.
 * @returns one line for the model.
 */
export async function windowOutcome(
  backend: Pick<DisplayBackend, 'windows'>, window: WindowInfo, action: WindowAction, signal?: AbortSignal, settleMs = 300, closeMs = 3000,
  asked?: { readonly before: readonly WindowInfo[]; readonly read: (prompt: WindowInfo) => Promise<string> }, tellOpen = true,
): Promise<string> {
  const deadline = Date.now() + (action === 'close' ? closeMs : settleMs)
  for (;;) {
    await new Promise(resolve => setTimeout(resolve, Math.min(settleMs, 250)))
    signal?.throwIfAborted()
    const windows = await backend.windows()
    const now = windows.find(candidate => candidate.handle === window.handle)
    if (action === 'close' && now === undefined) {
      return `Closed "${window.title}" (handle ${String(window.handle)}); it is no longer open.${tellOpen ? ` ${leftOpen(windows)}` : ''}`
    }
    const question = action !== 'close' || asked === undefined
      ? undefined
      : windows.find(candidate => candidate.pid === window.pid && !asked.before.some(known => known.handle === candidate.handle))
    if (question !== undefined && asked !== undefined) {
      return `Asked "${window.title}" to close, and it asks back: ${describeWindow(question)}${await asked.read(question)}`
    }
    if (action !== 'close' || Date.now() >= deadline) {
      if (now === undefined) return `${action}: "${window.title}" (handle ${String(window.handle)}) is no longer open.`
      if (action !== 'close') return `${action} done; now ${describeWindow(now)}`
      const others = windows.filter(candidate => candidate.pid === window.pid && candidate.handle !== window.handle)
      return `Asked "${window.title}" to close, but it is still open: ${describeWindow(now)}.`
        + (others.length > 0 ? ` Other windows of the same app, possibly a save prompt: ${others.map(describeWindow).join('; ')}` : ' It may be waiting for an answer inside the window.')
    }
  }
}

/** How many windows {@link leftOpen} names, and how much of each title. */
const LEFT_OPEN = 6
const LEFT_OPEN_TITLE = 60

/**
 * Which windows are open, once one was closed.
 * @param windows - the windows that are left.
 * @returns a sentence naming the first few.
 */
export function leftOpen(windows: readonly WindowInfo[]): string {
  if (windows.length === 0) return 'No visible windows are left.'
  const named = windows.slice(0, LEFT_OPEN).map((window) => {
    const app = window.app ?? window.process
    // A key is hidden before the cut, which could leave a piece of it that nothing recognizes any more.
    const whole = hideKeys('', window.title, '')
    const title = whole.length > LEFT_OPEN_TITLE ? `${snip(whole, 0, LEFT_OPEN_TITLE)}\u2026` : whole
    return `handle ${String(window.handle)}${app === '' ? '' : ` ${app}`} "${title}"`
  })
  const more = windows.length - named.length
  return `Still open: ${named.join(', ')}${more > 0 ? ` and ${String(more)} more` : ''}.`
}

/** Text longer than this is pasted through the clipboard unless the caller asks for typing. */
const PASTE_THRESHOLD = 500
/**
 * Text this long is pasted on Windows unless the caller asks for keystrokes: injected Unicode keystrokes drop and
 * reorder characters in WinUI editors such as Windows 11 Notepad when the machine is busy (3 of 5 sentences arrived
 * intact under load, against 5 of 5 pasted), and pasting is also faster.
 */
const WINDOWS_PASTE_THRESHOLD = 8

/**
 * Whether typing `text` goes through the clipboard when the caller did not say.
 * @param text - the text to enter.
 * @returns true to paste.
 */
function pastesByDefault(text: string): boolean {
  return text.length > PASTE_THRESHOLD || (process.platform === 'win32' && text.length >= WINDOWS_PASTE_THRESHOLD)
}

/**
 * Parse the keys held during a click, such as `ctrl` or `ctrl+shift`.
 * @param modifiers - key names joined with +, or undefined.
 * @returns one chord, or undefined when none is held.
 */
function heldKeys(modifiers: string | undefined): Chord | undefined {
  if (modifiers === undefined || modifiers.trim().length === 0) return undefined
  const chords = parseKeys(modifiers.replace(/\s+/gu, ''))
  return chords[0]
}

/**
 * Whether an opened target is a web page, which the default browser shows without anything left to find or wait for.
 * @param target - the target as passed to the system.
 * @returns true for http and https addresses.
 */
export function isWebAddress(target: string): boolean {
  return /^https?:\/\//iu.test(target)
}

/** Guidance placed next to the desktop tools. */
export const DISPLAY_GUIDANCE = `Whole-desktop tools use the real mouse and keyboard, so they reach everything a person can: the Start menu, taskbar, system tray, notifications, desktop icons, shell shortcuts (win+r, win+e, win+d, alt+tab, ctrl+shift+esc), and apps that ignore background input (modern Notepad, Settings, many games and Electron or WinUI apps).
- Several monitors may be connected: desktop_list_displays shows each with its position on the virtual desktop. desktop_screenshot captures one display or all of them (scaled to max_dimension) and returns how to turn an image point into desktop coordinates.
- desktop_pointer, desktop_drag and desktop_scroll act at virtual-desktop coordinates on any display. desktop_keys presses key chords (ctrl+s, win+r, "alt+tab enter") and desktop_type types any text, both into the foreground window; pass window (a handle) or title to bring that window to the front first. Their result names the window that received the input: check it before continuing.
- desktop_window lists top-level windows and dialogs with handles and processes; focuses, minimizes, maximizes, restores or closes one (close asks the app to close, so it may show a save prompt); and waits for a window to appear or close, which beats repeated screenshots after launching or opening something. desktop_open opens a file, folder, URL or settings page such as ms-settings:display with its default app.
- To enter two or more values in a window (a form, a dialog, settings), use one desktop_fill call with every field, its value and the button to press; it handles lists, dates, numbers and check boxes and says what each field shows afterwards.
- Work in few steps; each tool call costs a full model round trip. Put actions whose outcome you can predict into one desktop_sequence call (open or launch, wait for the window, focus, type, press keys) and end it with a read step to check the result in the same call.
- Check results cheaply: desktop_window read (or a read step) returns a window's text, labels and values; use desktop_screenshot, which returns the image itself, only when layout or graphics matter, and capture one window rather than the whole screen. Window actions and waits already confirm their outcome, so do not list or capture again just to re-check them.
- When a dialog you did not expect blocks the work (an app's crash-recovery question, "save changes?", an update or tip window), read it and answer it in the way that keeps the person's data: restore or keep rather than discard, and cancel when unsure. Close apps you opened through their window (desktop_window close), never by killing them, so they do not ask to recover next time. System permission prompts (GNOME's "Remote Desktop / Allow Remote Interaction", UAC, keyring) are the person's to answer: tell them what is waiting and continue once they have.
- For anything on a website, load the chrome group and use its tools (the person's own signed-in Chrome when it allows remote debugging) rather than clicking or picturing a browser window with desktop tools: it reads and pictures the page itself, also behind other windows, and signs in with accounts saved in Chrome. Use desktop tools for native apps, and for a browser's own dialogs that the chrome tools report.
- Load desktop-more only for what the desktop group cannot do (background input to one window without moving the pointer, menus, exact frames, killing a process).
- For precise work inside one app use desktop_element, which acts on the control itself; real pointer and key input moves the person's pointer and focus, so use it when a control cannot be reached that way or the target is part of the shell.
- Windows marks windows of apps running as administrator with [administrator]. Real input to them goes through an administrator helper that Windows asks the person to approve once per session; if they decline, ask them to do that step. Reading such a window (desktop_screenshot, desktop_ocr) needs no approval, so for information prefer reading it, and get anything not on screen another way (for example a read-only shell query) rather than editing the app's own settings or data files to change what it shows. UAC prompts and the lock screen are on the secure desktop, which no program can operate: ask the person to answer them, and never try to close, kill or get around a UAC prompt or change UAC settings.
- Long text: desktop_type pastes through the clipboard above 500 characters (and restores the clipboard), which is far faster than typing. Hold keys during a click with modifiers, such as ctrl to add to a selection.
- Work like a person who reads the screen: desktop_window read numbers every control as [n] with its centre point @(x,y) and state. desktop_element acts on a control by that number or by its visible name ("Save", "OK", "File name"): click, invoke, toggle, expand, select or set_value, without guessing coordinates. When a window exposes no controls (games, remote desktops, canvases, images), desktop_ocr reads the text on screen with the centre point of each line, and desktop_element click by name falls back to it.
- Start apps by name with desktop_open app ("Calculator", "Word", "Visual Studio Code"); it reports the window that appeared. Wait for a result instead of sleeping: desktop_window wait with text waits until the window shows that text (a page loaded, "Done", an error).
- If you cannot see images, never guess coordinates: use read, desktop_element and desktop_ocr, which give exact points.
- File dialogs: open and answer one in a single desktop_sequence: element click "Save As...", then fill with title "Save As", fields [{"field":"File name","value":"<full path>"}] and submit "Save" ("Open" in a dialog that opens a file). The result shows what is in front then; when that is a question whether to replace a file, answer it as the person wants.
- Controls appear a moment after a window opens or a page loads. desktop_element waits for the control it was asked for (1.5 seconds by default; pass timeout_ms for slow apps, 0 to fail at once), so act on a control by name right after opening its window instead of sleeping or re-reading first.
- Act and check in one call: pass then_read: true to desktop_element, desktop_keys, desktop_type or a desktop_pointer click and the result includes what the window in front shows afterwards (the new dialog, the changed value, the error). Use it on every action whose outcome you need to know, instead of a separate read or screenshot.
- When you know what success looks like, pass expect so the tool checks it: {"text":"Saved"} (text the window then shows), {"window_title":"Save As"} (a window that opens; add gone for one that closes) or {"changed":true}. The call waits for it (5 s by default) and fails with what is in front instead when it does not show, so a sequence stops before acting on the wrong window. Add retries (up to 3) to repeat a click, key press, scroll or drag that did not take; typing, launching, opening and toggling are never repeated. A failed or cancelled input action releases the modifier keys and mouse button it may have left pressed.
- Wait for the screen, not a fixed time: desktop_window wait with stable: true returns once the window stops changing (a page loaded, an animation ended). Before long work in one window, reserve it with desktop_window reserve: until you release it, input that would land in another app is refused before it is sent, and other tasks cannot act in it. Pass onto to desktop_drag to name the window that must be under the drop point; the result names the windows at both ends and any the pointer crossed.
- On Linux, press buttons and menu items with desktop_element invoke rather than click, and prefer keys and set_value to pointer work: they go through accessibility and the keyboard, which work even where GNOME keeps a dialog from taking focus or keeps a native window above the app. Pointer input refused because "a window these tools cannot see is on top" sent nothing; do not retry it, use the keyboard or accessibility instead.
- If a desktop tool reports a missing helper, run desktop_setup: it lists what works here and the one command that installs the rest. Tell the person the command; installing needs their approval.
- When something unexpected is in front (a dialog you did not open, a prompt, a different app), deal with it and continue: read it, choose the option that lets the task go on, and only stop for the person when it asks for a password, a payment or a permission that is theirs to give.
- Things that may or may not be there (a "Don't save" prompt, a cookie banner, a first-run tip, an update dialog) should not stop the work: mark that desktop_sequence step optional and the sequence carries on when it is absent.
- Save a repeated desktop_sequence as a named, parameterized playbook with desktop_playbook (save, list, run, delete), using double-brace parameter placeholders in string fields; run substitutes values and executes through desktop_sequence with every guard and expect check active.`

type Group = { name: string; description: string }

const DONE_SCHEMA = { type: 'object', additionalProperties: false, properties: { done: { type: 'string', required: true } } } as const

/** Backend methods that send real input. */
const INPUT_METHODS: ReadonlySet<string> = new Set(['pointer', 'drag', 'scroll', 'keys', 'type', 'pressButton', 'holdKeys'])

/**
 * The backend with every input method reporting that it was called.
 * @param backend - platform backend.
 * @param onInput - called before each input method runs.
 * @returns a view of the backend; other methods pass through unchanged.
 */
function countedInput(backend: DisplayBackend, onInput: () => void): DisplayBackend {
  return new Proxy(backend, {
    get(target, key, receiver) {
      const value: unknown = Reflect.get(target, key, receiver)
      if (typeof key !== 'string' || !INPUT_METHODS.has(key) || typeof value !== 'function') return value
      return (...args: unknown[]): unknown => {
        onInput()
        return Reflect.apply(value, target, args)
      }
    },
  })
}

/** Modifier keys released after a failed or cancelled input action. */
const MODIFIER_CHORD = 'ctrl+shift+alt+win'

/** The `expect` argument of the input tools and of sequence steps. */
const EXPECT_SPEC = {
  type: 'object',
  additionalProperties: false,
  description: 'Outcome to wait for after the action; the call fails with what is in front when it does not show. One of text, window_title or changed.',
  properties: {
    text: { type: 'string', description: 'Text the window shows once the action worked.' },
    window_title: { type: 'string', description: 'Title part of a window that opens once the action worked.' },
    changed: { type: 'boolean', description: 'true: the window changes (its text or pixels, for canvases and media).' },
    gone: { type: 'boolean', description: 'Wait for the text or window to go away instead.' },
    in: { type: 'string', description: 'Title part of the window to check text in (default: the one in front).' },
    timeout_ms: { type: 'number', description: 'Milliseconds, 500 to 60000 (default 5000).' },
    retries: { type: 'number', description: 'Repeat the action up to this many times (0 to 3) when the outcome does not show.' },
  },
} as const

/** Optional settings for {@link registerDisplayTools}. */
export interface DisplayToolOptions {
  /** The apps the person never lets agents use now. */
  blockedApps?: () => readonly BlockedApp[]
  /** The names of all installed apps, asked only when a launch may mean a blocked one. */
  installedNames?: () => Promise<readonly string[]>
  /** Override the directory storing desktop playbooks (defaults to `<home>/desktop-playbooks`). */
  readonly playbooksDir?: string | undefined
}

/** Every tool registered by {@link registerDisplayTools}. */
const DISPLAY_TOOL_NAMES: ReadonlySet<string> = new Set([
  'desktop_setup', 'desktop_list_displays', 'desktop_screenshot', 'desktop_pointer', 'desktop_drag', 'desktop_scroll',
  'desktop_keys', 'desktop_type', 'desktop_window', 'desktop_open', 'desktop_element', 'desktop_fill', 'desktop_ocr',
  'desktop_sequence', 'desktop_playbook',
])

/** Schema for one step inside `desktop_sequence` and `desktop_playbook`. */
const SEQUENCE_STEP_SPEC = {
  type: 'object',
  additionalProperties: false,
  properties: {
    action: {
      type: 'string',
      required: true,
      description: 'What to do. Fields in brackets must be in the same step: launch [app] (target opens a file in it), open [target, or app], '
        + 'keys [keys], type [text], wait [title or text], read, screenshot, ocr, element [element_action and name or index], fill [fields, submit], '
        + 'focus, minimize, maximize, restore or close [handle or title], move [x and y], click [x and y, or name], drag [x, y, to_x and to_y], '
        + 'scroll [x, y and direction], sleep [ms], reserve [handle or title], release.',
    },
    seconds: { type: 'number', description: 'reserve: lease in seconds (default 120).' },
    optional: { type: 'boolean', description: 'Carry on when this step fails, for things that may not be there (a save prompt, a cookie banner, a first-run dialog). The result says the step was skipped and why.' },
    app: { type: 'string', description: 'launch: app name, such as "Calculator".' },
    keys: { type: 'string', description: 'keys: the chords to press, always given with this action, such as "ctrl+s" or "alt+tab enter".' },
    repeat: { type: 'number', description: 'keys: press them this many times, 1 to 50 (default 1).' },
    text: { type: 'string', description: 'type: text to type, a newline presses Enter; wait: wait until the window shows this text.' },
    target: { type: 'string', description: 'open: path, URL or URI; launch: file to open in the app.' },
    title: { type: 'string', description: 'wait, read, ocr, element, focus, minimize, maximize, restore, close, move: part of the window title or the process name; keys and type: window to bring forward first.' },
    handle: { type: 'number', description: 'Window handle, instead of title.' },
    window: { type: 'number', description: 'Same as handle, the name the single-action tools use.' },
    then_read: { type: 'boolean', description: 'After this step, also report what the window in front shows, as the single-action tools do.' },
    gone: { type: 'boolean', description: 'wait: wait for the window (or the text) to go away.' },
    stable: { type: 'boolean', description: 'wait: wait until the window stops changing (quiet_ms, default 1000).' },
    quiet_ms: { type: 'number', description: 'wait with stable: how long it must stay the same.' },
    timeout_ms: { type: 'number', description: 'wait: limit in milliseconds (default 15000); element: how long to wait for the control to appear (default 1500).' },
    element_action: { type: 'string', description: 'element: click, double_click, right_click, invoke, toggle, expand, collapse, select, set_value or focus.' },
    name: { type: 'string', description: 'element, click: visible name of the control.' },
    role: { type: 'string', description: 'element: control type, such as Button or Edit.' },
    index: { type: 'number', description: 'element: number [n] from an earlier read of the window.' },
    value: { type: 'string', description: 'element set_value: the new value.' },
    width: { type: 'number', description: 'move: new width.' },
    height: { type: 'number', description: 'move: new height.' },
    x: { type: 'number', description: 'click, scroll: virtual-desktop x; drag: start x; move: new left edge.' },
    y: { type: 'number', description: 'click, scroll: virtual-desktop y; drag: start y; move: new top edge.' },
    to_x: { type: 'number', description: 'drag: end x.' },
    to_y: { type: 'number', description: 'drag: end y.' },
    image: { type: 'boolean', description: 'click, drag, scroll: true when the points are pixels of the latest desktop_screenshot image.' },
    onto: { type: 'string', description: 'drag: title or process of the window that must be under the drop point.' },
    button: { type: 'string', description: 'click, drag: left (default), right or middle.' },
    count: { type: 'number', description: 'click: 1 to 3 clicks.' },
    modifiers: { type: 'string', description: 'click, element: keys held while clicking, such as ctrl or shift.' },
    paste: { type: 'boolean', description: 'type: paste through the clipboard (default on Windows from 8 characters, elsewhere above 500); false types key by key.' },
    direction: { type: 'string', description: 'scroll: up, down, left or right.' },
    amount: { type: 'number', description: 'scroll: notches (default 3).' },
    until: { type: 'string', description: 'scroll: go on until this text shows, instead of amount.' },
    ms: { type: 'number', description: 'sleep: pause, 50 to 10000 milliseconds.' },
    fields: {
      type: 'array',
      description: 'fill: the fields of a form in the order to fill them, as desktop_fill takes them. The sequence stops when one does not take its value.',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          field: { type: 'string', required: true, description: 'Label of the field as the window shows it.' },
          value: { type: 'string', required: true, description: 'The value it should have, as in desktop_fill.' },
        },
      },
    },
    submit: { type: 'string', description: 'fill: name of the button to press once the fields are right.' },
    expect: EXPECT_SPEC,
  },
} as const

/**
 * A tool that takes the number of a window under either name. Windows are listed with a handle, the tools that act on
 * one take a window, and a number passed under the other name was ignored: the tool then used the window in front.
 */
function sameWindow(definition: ToolDefinition): ToolDefinition {
  const parameters = JSON.stringify(definition.parameters)
  const own = parameters.includes('"window":{') ? 'window' : 'handle'
  if (!parameters.includes(`"${own}":{`)) return definition
  const other = own === 'window' ? 'handle' : 'window'
  return {
    ...definition,
    execute(args, execution) {
      const given = (typeof args === 'object' && args !== null ? args : {}) as Readonly<Record<string, unknown>>
      const named = given[own] ?? given[other]
      // Text in place of the number is the window's title.
      if (typeof named === 'string' && !/^\s*\d*\s*$/u.test(named) && given['title'] === undefined && parameters.includes('"title":{')) {
        const rest = Object.fromEntries(Object.entries(given).filter(([key]) => key !== own && key !== other))
        return definition.execute({ ...rest, title: named }, execution)
      }
      return definition.execute(typeof given[other] === 'number' && given[own] === undefined ? { ...given, [own]: given[other] } : args, execution)
    },
  }
}

/**
 * Register the whole-desktop tools.
 * @param ctx - context with the tool registry.
 * @param source - platform backend.
 * @param group - on-demand group, when the tools load on demand.
 * @param toolOptions - optional overrides such as the playbook storage directory.
 */
export function registerDisplayTools(ctx: Context, source: DisplayBackend, group?: Group, toolOptions?: DisplayToolOptions): void {
  const register = (definition: ToolDefinition, how: typeof options): void => { ctx.tools.register(sameWindow(definition), how) }
  const options = group === undefined ? {} : { group }
  const resolvePlaybooksDir = (): string => toolOptions?.playbooksDir ?? defaultPlaybooksDir()
  /** Input calls sent so far: an action that fails before sending any has nothing to release. */
  let sent = 0
  /** The windows of apps these tools started, by the name each was started with. */
  const startedAs = new RecentMap<number, { readonly app: string; readonly pid: number }>(REMEMBERED_WINDOWS)
  const permitted = guardedBackend(
    source, () => toolOptions?.blockedApps?.() ?? [], () => toolOptions?.installedNames?.() ?? Promise.resolve([]),
  )
  const counted = countedInput(permitted, () => { sent++ })
  const namedWindows = async (): Promise<WindowInfo[]> => (await counted.windows()).map((window) => {
    const started = startedAs.get(window.handle)
    // A handle is given out again once its window is closed.
    return started === undefined || started.pid !== window.pid ? window : { ...window, app: started.app }
  })
  // The other methods stay the backend's own, so what it adds or replaces later still counts.
  const backend = new Proxy(counted, {
    get: (target, key, receiver): unknown => key === 'windows' ? namedWindows : Reflect.get(target, key, receiver),
  })
  const onDisplay = async (x: number, y: number): Promise<DisplayInfo> => {
    const displays = await backend.list()
    const on = displays.find(d => x >= d.x && x < d.x + d.width && y >= d.y && y < d.y + d.height)
    if (on === undefined) {
      throw new CuaDriverError(
        `(${String(x)}, ${String(y)}) is on no display; displays: ${displays.map(describe).join('; ')}`,
        'CUA_DRIVER_INVALID_ARGUMENT',
      )
    }
    return on
  }
  /** The task a call belongs to: the session of the calling agent. */
  const ownerOf = (execution: { readonly agent?: { readonly session: { readonly id: string } } | undefined }): string =>
    execution.agent === undefined ? 'unattributed' : `session ${execution.agent.session.id}`
  const button = (value: string | undefined): PointerButton => {
    const chosen = value ?? 'left'
    if (chosen !== 'left' && chosen !== 'right' && chosen !== 'middle') {
      throw new CuaDriverError('button must be left, right or middle', 'CUA_DRIVER_INVALID_ARGUMENT')
    }
    return chosen
  }
  /** What the latest click, invoke or input of each task acted on, for telling what became of it. */
  const acted = new RecentMap<string, Acted>(REMEMBERED_WINDOWS)
  const noteActed = (owner: string, window: WindowInfo, windows: readonly WindowInfo[], opens: boolean, closes: boolean): void => {
    acted.set(owner, {
      handle: window.handle, title: window.title, open: new Set(windows.map(one => one.handle)),
      known: seen.get(`${owner} ${String(window.handle)}`), opens, closes,
    })
  }
  /** The same for a click at a point; not knowing its window must not keep the click from happening. */
  const noteClicked = async (owner: string, x: number, y: number): Promise<void> => {
    try {
      const windows = await backend.windows()
      const under = await backend.windowAt?.(Math.round(x), Math.round(y))
      const window = windows.find(one => under === undefined ? one.foreground : one.handle === under)
      if (window !== undefined) noteActed(owner, window, windows, false, false)
    } catch (error) {
      ctx.logger.debug('the window under (%s, %s) is not known: %s', x, y, error)
    }
  }
  /** The window a task last read from the screen because it has no controls, until its next step. */
  const drawnRead = new RecentMap<string, WindowInfo>(REMEMBERED_WINDOWS)
  /** Bring the requested window to the front, then report where real input will go. */
  const target = async (owner: string, handle?: number, title?: string, signal?: AbortSignal, keys = ''): Promise<string> => {
    acted.delete(owner)
    const windows = await backend.windows()
    let front = windows.find(window => window.foreground)
    if (handle !== undefined || title !== undefined) front = await bringForward(selectWindow(windows, handle, title), signal)
    if (front !== undefined) noteActed(owner, front, windows, false, CLOSING_KEYS.test(keys))
    return front === undefined ? 'no window (the desktop or shell has focus)' : describeWindow(front)
  }
  /**
   * Bring a window to the front and wait until it really is there: window managers apply a focus change a moment
   * after it is asked for, and input sent before then goes to the window that was in front. A window of the same
   * process (a dialog the app brings up instead) counts.
   * @param window - the window.
   * @param signal - cancels the wait.
   * @returns the window now in front.
   * @throws when it does not come to the front in time; nothing has been sent then.
   */
  const bringForward = async (window: WindowInfo, signal?: AbortSignal): Promise<WindowInfo> => {
    if (!window.foreground) await backend.window(window.handle, 'focus', signal)
    const deadline = Date.now() + FOCUS_WAIT_MS
    for (;;) {
      const front = (await backend.windows()).find(candidate => candidate.foreground)
      if (front !== undefined && (front.handle === window.handle || front.pid === window.pid)) return front
      if (Date.now() >= deadline) {
        throw new CuaDriverError(
          `"${window.title}" did not come to the front within ${String(FOCUS_WAIT_MS)} ms; `
          + `${front === undefined ? 'no window' : describeWindow(front)} stayed in front, so nothing was sent. `
          + 'Try desktop_window focus again, or click inside the window.',
          'CUA_DRIVER_TIMEOUT',
        )
      }
      await pause(FOCUS_POLL_MS, signal ?? new AbortController().signal)
    }
  }
  const focusParameters = {
    window: { type: 'number', description: 'Handle of the window to bring to the front first (from desktop_window list).' },
    title: { type: 'string', description: 'Part of the title of the window to bring to the front first, when the handle is unknown.' },
  } as const
  const observeParameter = {
    then_read: {
      type: 'boolean',
      description: 'After the action, also return what the window in front now shows (its numbered controls and text), so the result is checked in this call instead of a second one.',
    },
  } as const
  /** Whether each window showed a key when it was last read, for whatever reason. */
  const showsKeys = new RecentMap<number, boolean>(REMEMBERED_WINDOWS)
  /** What each task was last shown of each window, so its next look can tell what an action did. */
  const seen = new RecentMap<string, string>(REMEMBERED_WINDOWS)
  /** The window titles each task was last told of. */
  const titles = new RecentMap<string, ReadonlyMap<number, string>>(REMEMBERED_WINDOWS)
  /**
   * Other windows of the same program whose title changed since the last look. A dialog often says nothing about what
   * it did to the document behind it, while that one's title shows that it has unsaved changes now.
   */
  const retitled = (
    windows: readonly WindowInfo[], front: WindowInfo, owner: string,
  ): { readonly window: WindowInfo; readonly old: string }[] => {
    const now = windows.filter(window => window.pid === front.pid)
    const before = titles.get(owner)
    titles.set(owner, new Map([...before ?? [], ...now.map(window => [window.handle, window.title] as const)]))
    return now.flatMap((window) => {
      const old = before?.get(window.handle)
      return window.handle === front.handle || old === undefined || old === window.title ? [] : [{ window, old }]
    })
  }
  /** What a task is told of changes behind the window in front: the new titles, and what changed in the first window it knows. */
  const behindNote = async (windows: readonly WindowInfo[], front: WindowInfo, owner: string, signal: AbortSignal): Promise<string> => {
    const changes = retitled(windows, front, owner)
    const told = changes.map(({ window, old }) => `\nBehind it, the title "${old}" is now "${window.title}", so something changed in that window.`).join('')
    const known = changes.find(({ window }) => seen.has(`${owner} ${String(window.handle)}`))
    return known === undefined ? told : `${told}${await lookBehind(known.window, known.old, owner, signal)}`
  }
  /** What changed in a window that stays behind another, from its controls alone: text recognition could bring it forward. */
  const lookBehind = async (window: WindowInfo, old: string, owner: string, signal: AbortSignal): Promise<string> => {
    const key = `${owner} ${String(window.handle)}`
    const before = seen.get(key) ?? ''
    if (before.includes(SCREEN_TEXT_NOTE)) return ''
    let after: string | undefined
    try {
      after = (await within(BEHIND_READ_MS, backend.readText(window.handle), signal))?.trimEnd()
    } catch (error) {
      signal.throwIfAborted()
      ctx.logger.debug('the window behind could not be read: %s', error)
      return ''
    }
    // The read goes on and may number the controls anew.
    if (after === undefined) return ` It takes long to read; ${RENUMBERED}`
    if (after === '') return ''
    seen.set(key, `${window.title}\n${after}`)
    showsKeys.set(window.handle, holdsKey(`${window.title}\n${after}`))
    return `\n${changedBehind(before.slice(before.indexOf('\n') + 1), after, [old, window.title])}`
  }
  /** Says that the window an action worked in is gone, and which are left; nothing while it is open. */
  const closedNote = (windows: readonly WindowInfo[], on: Acted | undefined): string =>
    on === undefined || windows.some(window => window.handle === on.handle) ? '' : `\n"${on.title}" closed. ${leftOpen(windows)}`
  /** Whether a window came up since the action. */
  const isNew = (window: WindowInfo, on: Acted): boolean => window.handle !== on.handle && !on.open.has(window.handle)
  /**
   * Wait for the window that an action may open. A window that is new ends the wait; one that was open before only
   * shortens it, since a question may still follow the dialog that just closed.
   * @param on - what the action worked on.
   * @param submits - the action answered a dialog, which may ask back.
   * @returns the windows then.
   */
  const settled = async (on: Acted, signal: AbortSignal, submits = false): Promise<WindowInfo[]> => {
    const usual = OBSERVE_CHANGE_MS / 2
    const limit = on.opens ? DIALOG_WAIT_MS : submits ? OBSERVE_CHANGE_MS : usual
    const started = Date.now()
    let first: ReadonlySet<string> | undefined
    for (;;) {
      const windows = await backend.windows()
      const front = windows.find(window => window.foreground)
      if (front !== undefined && isNew(front, on)) break
      const left = (front !== undefined && front.handle !== on.handle ? usual : limit) - (Date.now() - started)
      if (left <= 0) return windows
      // GTK 4 draws dialogs inside their window. Where a read numbers the controls anew it would spoil the numbers the
      // task knows, so there the window is not read.
      if (on.opens && front?.handle === on.handle && backend.elementLine === undefined) {
        const text = await within(left, backend.readText(on.handle).catch(() => ''), signal) ?? ''
        const controls = answering(text)
        // A quick one is there at the first look already.
        const { known } = on
        const drew = first === undefined
          ? known !== undefined && [...controls].some(control => /^(?:Dialog|Alert)\0/u.test(control) && !answering(known).has(control))
          : [...controls].some(control => first?.has(control) !== true)
        if (drew) break
        if (text !== '') first ??= controls
      }
      await pause(Math.min(DIALOG_POLL_MS, Math.max(1, left)), signal)
    }
    // What just came up needs a moment until its controls can be read.
    await pause(OBSERVE_SETTLE_MS, signal)
    return backend.windows()
  }
  /**
   * What became of an action that opens or closes a window by its name, for a call that did not ask to read: the dialog
   * it opened, or that its window is gone. A list that cannot be read does not fail the action that already happened.
   */
  const aftermath = async (owner: string, signal: AbortSignal): Promise<string> => {
    const on = acted.get(owner)
    if (on === undefined || (!on.opens && !on.closes)) return ''
    try {
      const windows = await settled(on, signal)
      const front = windows.find(window => window.foreground)
      const opened = front === undefined || !isNew(front, on) ? '' : `\nIt opened ${describeWindow(front)}${await contents(front, signal, owner)}`
      return `${closedNote(windows, on)}${opened}`
    } catch (error) {
      signal.throwIfAborted()
      return `\nThe windows could not be listed afterwards: ${error instanceof Error ? error.message : String(error)}`
    }
  }
  /** The numbered controls and text of a window, cut to a size that fits a result. */
  const showWindow = async (window: WindowInfo, signal: AbortSignal, owner: string | undefined): Promise<string> => {
    const text = await windowText(window, signal)
    if (owner !== undefined) seen.set(`${owner} ${String(window.handle)}`, `${window.title}\n${text}`)
    return `${describeWindow(window)}\n${text.length > 0 ? cutShown(text) : '(no readable text; capture it with desktop_screenshot)'}`
  }
  /**
   * What the window in front shows once an action has had a moment to take effect: the action and its check in one
   * call. A dialog takes longer to open than a letter to appear, so while the window in front still shows what it did
   * at the last look, this looks again for a moment. A window that cannot be read does not fail the action that
   * already happened.
   * @param owner - the task it is for, whose last look this one is compared with; without one everything is shown.
   * @param opens - the action often opens a dialog, so one is waited for even when the window in front changed too.
   */
  const observe = async (wanted: boolean | undefined, signal: AbortSignal, owner: string | undefined, opens = false): Promise<string> => {
    if (wanted !== true) return ''
    const on = owner === undefined ? undefined : acted.get(owner)
    const first = opens ? await chosenWindow().then(window => window.handle, () => undefined) : undefined
    const deadline = Date.now() + OBSERVE_CHANGE_MS
    await pause(OBSERVE_SETTLE_MS, signal)
    try {
      while (first !== undefined && Date.now() < deadline) {
        if ((await chosenWindow()).handle !== first) break
        await pause(OBSERVE_SETTLE_MS / 2, signal)
      }
      for (;;) {
        const window = await chosenWindow()
        const before = owner === undefined ? undefined : seen.get(`${owner} ${String(window.handle)}`)
        const shown = await showWindow(window, signal, owner)
        // The whole texts are compared: what a result shows is cut, and the change may be behind the cut.
        const after = owner === undefined ? undefined : seen.get(`${owner} ${String(window.handle)}`)
        const same = before !== undefined && before === after
        if (same && Date.now() < deadline) {
          await pause(OBSERVE_SETTLE_MS, signal)
          continue
        }
        const windows = await backend.windows()
        const behind = `${owner === undefined ? '' : await behindNote(windows, window, owner, signal)}${closedNote(windows, on)}`
        if (same) return `\nNow in front: ${describeWindow(window)}\n(Nothing in it has changed since the last look.)${behind}`
        const news = before === undefined || after === undefined
          ? undefined
          : whatChanged(before.slice(before.indexOf('\n') + 1), after.slice(after.indexOf('\n') + 1))
        return `\nNow in front: ${news === undefined ? shown : `${describeWindow(window)}\n${cutShown(news)}`}${behind}`
      }
    } catch (error) {
      signal.throwIfAborted()
      const windows = await backend.windows().catch(() => undefined)
      const closed = windows === undefined ? '' : closedNote(windows, on)
      if (windows?.length === 0) return closed === '' ? `\n${NONE_OPEN}` : closed
      // That no window has the focus says nothing beside that one closed.
      if (closed !== '' && windows?.some(window => window.foreground) === false) return closed
      return `\nThe window in front could not be read: ${error instanceof Error ? error.message : String(error)}${closed}`
    }
  }
  /** {@link observe} after an action on a control; one that opens a dialog gets the time a dialog takes. */
  const look = async (owner: string, signal: AbortSignal): Promise<string> => {
    const on = acted.get(owner)
    // What fails here fails again in the look, which tells it.
    if (on?.opens === true) await settled(on, signal).catch(() => { signal.throwIfAborted() })
    return observe(true, signal, owner)
  }
  /** Buttons and chords left pressed by press down or hold down; released when these tools are unloaded. */
  const heldButtons = new Set<PointerButton>()
  const heldChords = new Map<string, Chord>()
  ctx.effect(() => () => {
    for (const chord of heldChords.values()) void backend.holdKeys(chord, false).catch(() => {})
    for (const which of heldButtons) void backend.pressButton(undefined, undefined, which, false).catch(() => {})
    heldChords.clear()
    heldButtons.clear()
  }, 'desktop.held-input')
  /**
   * The turn of the action that holds real input. Every task shares one mouse and keyboard: an action holds them from
   * bringing its window forward, through the checks, to its last key or click, so another task's focus change or
   * input cannot land in between. Waiting for an outcome and reading windows happen outside it.
   */
  let inputTurn: Promise<void> = Promise.resolve()
  /** The app each task follows by pictures: the process of the window it last looked at through a screenshot. */
  const watchedBy = new RecentMap<string, number>(REMEMBERED_WINDOWS)
  /** The window of which a step of the running call asked for a picture. */
  const askedPicture = new RecentMap<string, number>(REMEMBERED_WINDOWS)
  /** When the last input action ended. */
  let lastActionAt = 0
  /**
   * Run one input action in its turn, after every earlier one has finished.
   * @param signal - cancels the wait for the turn (an action already running is not cut short).
   * @param run - the action.
   * @returns the action's result.
   */
  const exclusive = async <T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> => {
    const previous = inputTurn
    let release = (): void => {}
    const mine = new Promise<void>((resolve) => { release = resolve })
    // A caller cancelled while waiting gives up its place, but the next one still waits for the action before it.
    inputTurn = previous.then(() => mine)
    try {
      await new Promise<void>((resolve, reject) => {
        const stop = (): void => {
          const reason = signal.reason instanceof Error
            ? signal.reason
            : /* plain-error: Fallback cancellation Error when AbortSignal carries a non-Error reason. */ new Error('the call was cancelled')
          reject(reason)
        }
        if (signal.aborted) {
          stop()
          return
        }
        signal.addEventListener('abort', stop, { once: true })
        void previous.then(() => {
          signal.removeEventListener('abort', stop)
          resolve()
        })
      })
      return await run()
    } finally {
      lastActionAt = Date.now()
      release()
    }
  }
  /** Windows reserved by one task: handle → the owning session, the window as reserved, and when the lease ends. */
  const reservations = new Map<number, { owner: string; window: WindowInfo; until: number }>()
  /** The task that sent real input last, and when; another task's input waits until it has been quiet a moment. */
  let lastInput: { owner: string; at: number } | undefined
  /**
   * Keep two tasks from driving the keyboard and mouse at once, which would mix their keystrokes and clicks: input
   * from a task waits while another task sent input in the last {@link INPUT_LEASE_MS}, and is refused after
   * {@link INPUT_LEASE_WAIT_MS}.
   */
  const leaseInput = async (owner: string): Promise<void> => {
    const deadline = Date.now() + INPUT_LEASE_WAIT_MS
    while (lastInput !== undefined && lastInput.owner !== owner && Date.now() - lastInput.at < INPUT_LEASE_MS) {
      if (Date.now() >= deadline) {
        throw new CuaDriverError(
          'another task is using the keyboard and mouse right now. Nothing was sent; try again in a little while, or reserve '
          + 'a window with desktop_window reserve once it is free.',
          'CUA_DRIVER_CONFLICT',
        )
      }
      await new Promise<void>((resolve) => { setTimeout(resolve, 250) })
    }
    lastInput = { owner, at: Date.now() }
  }
  /** Drop leases that ran out. */
  const expire = (): void => {
    const now = Date.now()
    for (const [handle, held] of reservations) if (held.until <= now) reservations.delete(handle)
  }
  /**
   * Refuse input that would land in the wrong window, before anything is sent: a window another task reserved, or,
   * while this task holds reservations, any window of another app than the ones it reserved. Admitted input renews
   * this task's leases to at least {@link RESERVE_MS} from now without shortening a longer lease.
   * @param owner - the calling task.
   * @param where - the point the input acts at, the window it acts on, or undefined for the window in front.
   * @throws when the input would land in the wrong window.
   */
  const admit = async (owner: string, where: { x: number; y: number } | { handle: number } | undefined): Promise<void> => {
    await admitReserved(owner, where)
    await leaseInput(owner)
  }
  const admitReserved = async (owner: string, where: { x: number; y: number } | { handle: number } | undefined): Promise<void> => {
    expire()
    if (reservations.size === 0) return
    const windows = await backend.windows()
    let handle: number
    if (where === undefined) handle = windows.find(window => window.foreground)?.handle ?? 0
    else if ('handle' in where) handle = where.handle
    else {
      const at = backend.windowAt === undefined ? undefined : await backend.windowAt(Math.round(where.x), Math.round(where.y))
      handle = at ?? windows.find(window => window.foreground)?.handle ?? 0
    }
    const receiving = windows.find(window => window.handle === handle)
    let label: string
    if (receiving !== undefined) label = describeWindow(receiving)
    else if (handle === 0) label = 'the desktop'
    else label = `an unlisted window (handle ${String(handle)})`
    const other = reservations.get(handle)
    if (other !== undefined && other.owner !== owner) {
      throw new CuaDriverError(
        `${label} is reserved by another task for ${String(Math.ceil((other.until - Date.now()) / 1000))} more seconds. `
        + 'Nothing was sent; wait for it, or work in another window.',
        'CUA_DRIVER_CONFLICT',
      )
    }
    const mine = [...reservations.values()].filter(held => held.owner === owner)
    if (mine.length === 0) return
    const allowed = mine.some(held => held.window.handle === handle || (receiving !== undefined && held.window.pid === receiving.pid))
    if (!allowed) {
      const names = mine.map(held => `"${held.window.title}" (handle ${String(held.window.handle)})`).join(', ')
      throw new CuaDriverError(
        `this task reserved ${names}, but the input would go to ${label}. Nothing was sent; `
        + 'bring the reserved window forward with desktop_window focus, or release it first.',
        'CUA_DRIVER_CONFLICT',
      )
    }
    const renewed = Date.now() + RESERVE_MS
    for (const held of mine) held.until = Math.max(held.until, renewed)
  }
  /**
   * Release what a failed or cancelled input action may have left pressed: the modifier keys and the action's mouse
   * buttons, except keys and buttons held on purpose with hold down or press down. Apps normally ignore the
   * release of a key that is not down.
   * @param buttons - mouse buttons the action pressed.
   * @returns a sentence for the error the model reads.
   */
  const releaseLeftover = async (buttons: readonly PointerButton[]): Promise<string> => {
    const kept = new Set([...heldChords.values()].flatMap(chord => chord.vk))
    const all = parseKeys(MODIFIER_CHORD)[0] as Chord
    const free = all.vk.flatMap((vk, index) => kept.has(vk) ? [] : [index])
    const released: string[] = []
    const failed: string[] = []
    if (free.length > 0) {
      const chord: Chord = { names: free.map(i => all.names[i] as string), vk: free.map(i => all.vk[i] as number), x11: free.map(i => all.x11.split('+')[i] as string).join('+') }
      await backend.holdKeys(chord, false).then(() => { released.push(chord.names.join(', ')) }, (error: unknown) => {
        failed.push(`${chord.names.join(', ')} (${error instanceof Error ? error.message : String(error)})`)
      })
    }
    for (const which of new Set(buttons)) {
      if (heldButtons.has(which)) continue
      await backend.pressButton(undefined, undefined, which, false).then(() => { released.push(`the ${which} button`) }, (error: unknown) => {
        failed.push(`the ${which} button (${error instanceof Error ? error.message : String(error)})`)
      })
    }
    const done = released.length > 0 ? ` Released ${released.join(' and ')} in case the action left them pressed.` : ''
    return failed.length > 0 ? `${done} Could not release ${failed.join(', ')}: check that no key or button is stuck before continuing.` : done
  }
  /**
   * Run one input action; when it fails or is cancelled, release what it may have left pressed. A cancellation is
   * rethrown unchanged so the call still ends as cancelled.
   * @param buttons - mouse buttons the action presses.
   * @param signal - the call's cancellation.
   * @param run - the action.
   * @returns the action's result.
   */
  const guarded = <T>(buttons: readonly PointerButton[], signal: AbortSignal, run: () => Promise<T>): Promise<T> =>
    exclusive(signal, async () => {
      const before = sent
      try {
        return await run()
      } catch (error) {
        // A backend refusal that says nothing was pressed or typed sent no keys or buttons to release.
        const unsent = /nothing was (?:pressed|typed)/u.test(String(error instanceof Error ? error.message : error))
        if (sent === before || unsent) throw error
        const note = await releaseLeftover(buttons)
        if (signal.aborted) throw error
        const code: CuaDriverErrorCode = error instanceof CuaDriverError ? error.code : 'CUA_DRIVER_FAILED'
        throw new CuaDriverError(`${error instanceof Error ? error.message : String(error)}${note}`, code, { cause: error })
      }
    })
  /** Alternate-route self-healing hook tried once when every primary `expect` attempt misses. */
  interface VerifiedFallback {
    readonly primaryLabel: string
    readonly alternateLabel: string
    readonly canRun?: () => boolean
    readonly run: () => Promise<string>
  }
  /**
   * Run an input action, then wait until its expected outcome shows from fresh state, repeating the action up to
   * `retries` times when it does not. Only a missed outcome is repeated; an action that fails is not. When a
   * `fallback` route is supplied and every primary attempt misses, tries that alternate route once.
   * @param expectation - the outcome, or undefined to run the action once unchecked.
   * @param buttons - mouse buttons the action presses.
   * @param signal - the call's cancellation.
   * @param run - the action; it returns its own one-line result.
   * @param fallback - optional alternate route (e.g. click <-> accessible invoke) tried once after all misses.
   * @returns the action's result followed by what was verified.
   * @throws when the outcome never shows; the action was sent, and the error says what is in front instead.
   */
  const verified = async (
    expectation: CheckedExpectation | undefined,
    buttons: readonly PointerButton[],
    signal: AbortSignal,
    run: () => Promise<string>,
    fallback?: VerifiedFallback,
  ): Promise<string> => {
    if (expectation === undefined) return guarded(buttons, signal, run)
    // The window is chosen again at every check: the action may have opened a dialog or brought another window forward.
    const changed = expectation.kind === 'changed'
    const scoped = async (): Promise<string> => {
      if (changed) return stateFingerprint(undefined, expectation.in, signal)
      const title = expectation.kind === 'window' ? undefined : expectation.in
      return windowText(await chosenWindow(undefined, title), signal)
    }
    // A window that is not there (yet, or any more) reads as no text.
    const current = (): Promise<string> => scoped().catch((error: unknown) => {
      if (signal.aborted) throw error
      return ''
    })
    const before = changed
      ? await scoped().catch((error: unknown) => {
        throw new CuaDriverError(
          `expect changed needs the window's state before the action, and it could not be read: ${error instanceof Error ? error.message : String(error)}`,
          'CUA_DRIVER_FAILED',
          { cause: error },
        )
      })
      : ''
    const checkExpectation = (): Promise<string> => {
      if (expectation.kind === 'text') {
        return waitForText(current, expectation.text, expectation.gone, expectation.timeoutMs, signal)
      }
      if (expectation.kind === 'window') {
        return waitForWindow(backend, expectation.title, expectation.gone, expectation.timeoutMs, signal)
      }
      return waitForChange(current, before, expectation.timeoutMs, signal)
    }
    const aborted = (): boolean => signal.aborted
    const misses: string[] = []
    for (let attempt = 0; ; attempt++) {
      const done = await guarded(buttons, signal, run)
      try {
        const proof = await checkExpectation()
        const tries = attempt > 0 ? ` on attempt ${String(attempt + 1)} of ${String(expectation.retries + 1)}` : ''
        return `${done}\nVerified${tries}: ${proof}`
      } catch (miss) {
        if (aborted()) throw miss
        misses.push(`attempt ${String(attempt + 1)}: ${miss instanceof Error ? miss.message : String(miss)}`)
        if (attempt >= expectation.retries) {
          if (fallback !== undefined && fallback.canRun?.() !== false) {
            let altDone: string
            try {
              altDone = await guarded(buttons, signal, fallback.run)
            } catch (fallbackError) {
              if (aborted()) throw fallbackError
              const reason = fallbackError instanceof Error ? fallbackError.message : String(fallbackError)
              const hint = await backend.inputHint?.().catch(() => undefined)
              throw new CuaDriverError(
                `${done}, but ${describeExpectation(expectation)} did not show via ${fallback.primaryLabel} `
                + `(${misses.join('; ')}); could not switch to ${fallback.alternateLabel}: ${reason}. `
                + `Check the window before repeating it.${hint === undefined ? '' : ` ${hint}`}${await observe(true, signal, undefined)}`,
                'CUA_DRIVER_TIMEOUT',
                { cause: fallbackError },
              )
            }
            try {
              const altProof = await checkExpectation()
              return `${altDone}\nVerified after switching to ${fallback.alternateLabel}: ${altProof}`
            } catch (altMiss) {
              if (aborted()) throw altMiss
              const altMissText = altMiss instanceof Error ? altMiss.message : String(altMiss)
              const hint = await backend.inputHint?.().catch(() => undefined)
              throw new CuaDriverError(
                `${altDone}, but ${describeExpectation(expectation)} did not show after trying both `
                + `${fallback.primaryLabel} (${misses.join('; ')}) and ${fallback.alternateLabel} (${altMissText}). `
                + `Both actions were sent; check the window before repeating it.${hint === undefined ? '' : ` ${hint}`}${await observe(true, signal, undefined)}`,
                'CUA_DRIVER_TIMEOUT',
                { cause: altMiss },
              )
            }
          }
          const hint = await backend.inputHint?.().catch(() => undefined)
          throw new CuaDriverError(
            `${done}, but ${describeExpectation(expectation)} did not show (${misses.join('; ')}). `
            + `The action was sent; check the window before repeating it.${hint === undefined ? '' : ` ${hint}`}${await observe(true, signal, undefined)}`,
            'CUA_DRIVER_TIMEOUT',
            { cause: miss },
          )
        }
      }
    }
  }
  /** How points in the latest desktop_screenshot image map to the desktop, for image_x and image_y. */
  let lastCapture: { originX: number; originY: number; scale: number; width: number; height: number } | undefined
  /** A desktop point given as one, or as a point of the latest screenshot. */
  const placed = (image: boolean | undefined, x: number, y: number): { x: number; y: number } =>
    point(image === true ? { image_x: x, image_y: y } : { x, y })
  /** A desktop point from x and y, or from image_x and image_y in the latest screenshot. */
  const point = (args: { x?: number; y?: number; image_x?: number; image_y?: number }): { x: number; y: number } => {
    if (args.image_x !== undefined || args.image_y !== undefined) {
      if (args.image_x === undefined || args.image_y === undefined) {
        throw new CuaDriverError('pass both image_x and image_y', 'CUA_DRIVER_INVALID_ARGUMENT')
      }
      if (lastCapture === undefined) {
        throw new CuaDriverError(
          'image_x and image_y refer to the latest desktop_screenshot, and none was taken yet',
          'CUA_DRIVER_INVALID_ARGUMENT',
        )
      }
      if (args.image_x < 0 || args.image_y < 0 || args.image_x > lastCapture.width || args.image_y > lastCapture.height) {
        throw new CuaDriverError(
          `(${String(args.image_x)}, ${String(args.image_y)}) is outside the latest screenshot, which is `
          + `${String(lastCapture.width)}x${String(lastCapture.height)}`,
          'CUA_DRIVER_INVALID_ARGUMENT',
        )
      }
      return {
        x: Math.round(lastCapture.originX + args.image_x / lastCapture.scale),
        y: Math.round(lastCapture.originY + args.image_y / lastCapture.scale),
      }
    }
    if (args.x === undefined || args.y === undefined) {
      throw new CuaDriverError(
        'pass x and y (desktop pixels), or image_x and image_y (a point in the latest screenshot)',
        'CUA_DRIVER_INVALID_ARGUMENT',
      )
    }
    return { x: args.x, y: args.y }
  }
  /** The window chosen by handle or title, or the foreground window when neither is given. */
  const chosenWindow = async (handle?: number, title?: string): Promise<WindowInfo> => chooseFrom(await backend.windows(), handle, title)
  const chooseFrom = (windows: readonly WindowInfo[], handle?: number, title?: string): WindowInfo => {
    if (handle !== undefined || title !== undefined) return selectWindow(windows, handle, title)
    const front = windows.find(window => window.foreground)
    if (front === undefined) throw new CuaDriverError('no window has focus; pass window or title', 'CUA_DRIVER_NOT_FOUND')
    return front
  }
  /** Recognize the text of one window, bringing it to the front first so what is read is the window itself. */
  const windowOcr = async (window: WindowInfo, signal?: AbortSignal): Promise<OcrLine[]> => {
    if (backend.ocr === undefined) {
      throw new CuaDriverError('reading text from the screen is not available on this platform', 'CUA_DRIVER_UNAVAILABLE')
    }
    // A window behind others is read as it draws itself, without taking the person's focus.
    if (!window.foreground && !window.minimized && backend.ocrWindow !== undefined) {
      const drawn = await backend.ocrWindow(window)
      if (drawn !== undefined) return drawn
    }
    if (window.minimized) await backend.window(window.handle, 'restore', signal)
    if (!window.foreground || window.minimized) await backend.window(window.handle, 'focus', signal)
    const fresh = (await backend.windows()).find(candidate => candidate.handle === window.handle) ?? window
    return backend.ocr(fresh).catch(async (error: unknown) => {
      const drawn = backend.ocrWindow === undefined ? undefined : await backend.ocrWindow(fresh)
      if (drawn === undefined) throw error
      return drawn
    })
  }
  /** A window's controls and text; when it exposes none, the text recognized on screen instead. */
  const windowText = async (window: WindowInfo, signal?: AbortSignal): Promise<string> => {
    const text = (await backend.readText(window.handle).catch((error: unknown) => {
      if (backend.ocr === undefined) throw error
      return ''
    })).trimEnd()
    if (text.split('\n').filter(line => line.trim().length > 0 && !isFrameLine(line, window.title)).length >= 2 || backend.ocr === undefined) {
      showsKeys.set(window.handle, holdsKey(`${window.title}\n${text}`))
      return text
    }
    const lines = await windowOcr(window, signal).catch(() => [])
    const seenText = lines.length === 0 ? '' : formatOcr(lines)
    showsKeys.set(window.handle, holdsKey(`${window.title}\n${text}\n${seenText}`))
    if (lines.length === 0) return text
    return `${text.length > 0 ? `${text}\n` : ''}${SCREEN_TEXT_NOTE} (centre points for desktop_pointer):\n${seenText}`
  }
  /**
   * One part of the text of a numbered control: a window read shows only the start and the end of a long one.
   * @param from - the character it starts at.
   */
  const readPart = async (window: WindowInfo, index: number, from: number, owner: string): Promise<string> => {
    if (backend.elementText === undefined) {
      throw new CuaDriverError('reading a control in parts is not available on this platform', 'CUA_DRIVER_UNAVAILABLE')
    }
    if (!Number.isInteger(index) || index < 1) throw new CuaDriverError('index must be the number of a control, from a read', 'CUA_DRIVER_INVALID_ARGUMENT')
    if (!Number.isInteger(from) || from < 0 || from > PART_START_MAX) {
      throw new CuaDriverError(`from must be a whole number between 0 and ${String(PART_START_MAX)}`, 'CUA_DRIVER_INVALID_ARGUMENT')
    }
    const part = await backend.elementText(window.handle, index, from, PART_CHARS, PART_MARGIN)
    const control = parseControlLines([`[${String(index)}] ${part.line}`])[0]
    const known = parseControlLines((seen.get(`${owner} ${String(window.handle)}`) ?? '').split('\n')).find(row => row.index === index)
    // The numbers move when the window changes, and another control's text must not pass for this one's.
    if (known !== undefined && (known.role !== control?.role || (known.name !== '' && known.name !== control.name))) {
      throw new CuaDriverError(`[${String(index)}] is another control now than in the last read; read the window again for its number`, 'CUA_DRIVER_CONFLICT')
    }
    const which = `[${String(index)}] ${control?.role ?? 'control'}${control === undefined || control.name === '' ? '' : ` "${control.name}"`} in ${describeWindow(window)}`
    if (part.text === '') return `${which} has ${String(part.total ?? part.to)} characters, none from ${String(from)} on.`
    const hidden = hideKeys(part.before, part.text, part.after)
    if (hidden !== part.text) showsKeys.set(window.handle, true)
    const more = part.total === undefined
      ? `\n(More follows: go on with from ${String(part.to)}.)`
      : part.to < part.total ? `\n(${String(part.total - part.to)} characters remain: go on with from ${String(part.to)}.)` : ''
    return `Characters ${String(part.from)} to ${String(part.to)} of ${part.total === undefined ? 'a longer text' : String(part.total)} in ${which}:\n${hidden}${more}`
  }
  /** How to read what a window read left out of long texts, or nothing when it shows them whole. */
  const partsNote = (text: string): string => {
    const long = backend.elementText === undefined ? [] : [...text.matchAll(SHORTENED_TEXT)].map(match => `[${match[1] ?? ''}]`)
    return long.length === 0 ? ''
      : `\n(Only the start and the end of the text of ${long.join(', ')} is shown: desktop_window read with its index and from 1000 gives what " ... " stands for.)`
  }
  /**
   * Refuse to close a window of a tabbed app (Notepad, browsers, Windows Terminal) that holds more than one tab. Such
   * apps open new files and pages as tabs in a window the person already has open, so closing "the window" would close
   * their tabs too; the task closes its own tab instead.
   */
  const refuseTabbedClose = async (window: WindowInfo): Promise<void> => {
    if (!TABBED_APPS.test(window.process)) return
    const tabs = backend.tabCount === undefined
      ? (await backend.readText(window.handle).catch(() => '')).match(/\bTabItem "/gu)?.length ?? 0
      : await backend.tabCount(window.handle).catch(() => 0)
    if (tabs < 2) return
    throw new CuaDriverError(
      `${describeWindow(window)} has ${String(tabs)} tabs, and this app opens files and pages as tabs in windows that may `
      + 'hold the person\'s own work. Nothing was closed; close only your own tab (select it and press ctrl+w, or use its '
      + 'Close tab button).',
      'CUA_DRIVER_CONFLICT',
    )
  }
  /** How many browser tabs each task opened and has not closed again. */
  const ownTabs = new RecentMap<string, number>(REMEMBERED_WINDOWS)
  /** The keys of each task that were refused last because they would hit the person's own tab. */
  const toldOfTabs = new RecentMap<string, string>(REMEMBERED_WINDOWS)
  /**
   * Keep keys that replace or close the page in front away from a browser tab that the task did not open: the first
   * time they are refused with the way to do it, and sent when the task insists.
   */
  const spareTab = async (chords: readonly Chord[], owner: string): Promise<void> => {
    const front = (await backend.windows()).find(window => window.foreground)
    if (front === undefined || !BROWSERS.test(front.process)) return
    let own = ownTabs.get(owner) ?? 0
    const names = chords.map(chord => chord.names.join('+').toLowerCase())
    // The same keys once more: the task insists.
    const insists = toldOfTabs.get(owner) === names.join(' ')
    if (insists) toldOfTabs.delete(owner)
    for (const name of names) {
      if (NEW_TAB.has(name)) own += 1
      else if (!insists && (name === CLOSES_ALL_TABS || (own === 0 && (TAB_REPLACING.has(name) || TAB_CLOSING.has(name))))) {
        toldOfTabs.set(owner, names.join(' '))
        throw new CuaDriverError(
          `${name} would ${name === CLOSES_ALL_TABS ? 'close every tab, also those' : TAB_CLOSING.has(name) ? 'close the page' : 'replace the page'} `
          + `the person has open in ${describeWindow(front)}. Nothing was sent. `
          + 'Do work on a web page with the browser tools (load the chrome group), or press ctrl+t first for a tab of your own. '
          + 'Only when the person asked for exactly this tab, send the same keys again.',
          'CUA_DRIVER_CONFLICT',
        )
      } else if (name === CLOSES_ALL_TABS) own = 0
      else if (TAB_CLOSING.has(name)) own = Math.max(0, own - 1)
    }
    ownTabs.set(owner, own)
  }
  /** The same for the close button of a tab, when a control is pressed by its name or number. */
  /** A numbered control as it is now, with its number; undefined when it is gone. Its number stays the same. */
  const controlLine = async (handle: number, index: number): Promise<string | undefined> => {
    if (backend.elementLine !== undefined) {
      const line = await backend.elementLine(handle, index).catch(() => '')
      return line === '' ? undefined : `[${String(index)}] ${line}`
    }
    const text = await backend.readText(handle).catch(() => '')
    return text.split('\n').find(one => one.trimStart().startsWith(`[${String(index)}] `))?.trim()
  }
  const spareTabButton = async (window: WindowInfo, index: number, owner: string): Promise<void> => {
    if (!BROWSERS.test(window.process)) return
    const name = parseControlLines([await controlLine(window.handle, index) ?? ''])[0]?.name ?? ''
    if (!/^close(?: the)?(?: current)? tab\b/iu.test(name.trim())) return
    const own = ownTabs.get(owner) ?? 0
    const asked = `button ${name}`
    if (own === 0 && toldOfTabs.get(owner) !== asked) {
      toldOfTabs.set(owner, asked)
      throw new CuaDriverError(
        `"${name}" would close a page the person has open in ${describeWindow(window)}. Nothing was pressed. Close only tabs of your own; `
        + 'when the person asked for exactly this one, press it again.',
        'CUA_DRIVER_CONFLICT',
      )
    }
    toldOfTabs.delete(owner)
    ownTabs.set(owner, Math.max(0, own - 1))
  }
  /**
   * What one window shows, for telling whether it is still changing: its text, or a fingerprint of a small capture
   * of it when it exposes no text (a canvas, a game, a video).
   */
  const captureFingerprint = async (window: WindowInfo): Promise<string> => {
    const directory = await mkdtemp(join(tmpdir(), 'hackdev-settle-'))
    try {
      const path = join(directory, 'window.png')
      await backend.capture(path, window, 160)
      return createHash('sha256').update(await readFile(path)).digest('hex')
    } finally {
      await rm(directory, { recursive: true, force: true }).catch(() => {})
    }
  }
  /**
   * What one window shows, for `wait stable`: its text when it has any, otherwise a fingerprint of a small capture.
   */
  const fingerprint = async (handle: number | undefined, title: string | undefined, signal: AbortSignal): Promise<string> => {
    const window = await chosenWindow(handle, title)
    const text = await windowText(window, signal).catch(() => '')
    if (text.trim().length > 0) return text
    return `pixels ${await captureFingerprint(window)}`
  }
  /**
   * Combined state for `expect: changed`: readable text plus a small capture fingerprint when a capture is available,
   * so drawing or media changes are detected even in a window that also exposes toolbar text.
   */
  const stateFingerprint = async (handle: number | undefined, title: string | undefined, signal: AbortSignal): Promise<string> => {
    const window = await chosenWindow(handle, title)
    const text = await windowText(window, signal).catch((error: unknown) => {
      if (signal.aborted) throw error
      return ''
    })
    const textPart = `text ${text.replace(/\s+/gu, ' ').trim()}`
    const pixels = await captureFingerprint(window).catch((error: unknown) => {
      if (signal.aborted) throw error
      if (textPart === 'text ') throw error
      return undefined
    })
    return pixels === undefined ? textPart : `${textPart}\npixels ${pixels}`
  }
  /** Move and resize a window, keeping its size or position where none is given, and report where it ended up. */
  const moveWindow = async (window: WindowInfo, to: Partial<CaptureArea>, signal?: AbortSignal): Promise<string> => {
    const width = Math.round(to.width ?? window.width)
    const height = Math.round(to.height ?? window.height)
    if (width < 50 || height < 30) {
      throw new CuaDriverError('width must be at least 50 and height at least 30', 'CUA_DRIVER_INVALID_ARGUMENT')
    }
    if (to.x === undefined && to.y === undefined && to.width === undefined && to.height === undefined) {
      throw new CuaDriverError('move needs x and y, width and height, or both', 'CUA_DRIVER_INVALID_ARGUMENT')
    }
    const x = Math.round(to.x ?? window.x)
    const y = Math.round(to.y ?? window.y)
    await onDisplay(x + Math.min(40, width - 1), y + Math.min(10, height - 1))
    await backend.place(window.handle, x, y, width, height, signal)
    const now = (await backend.windows()).find(candidate => candidate.handle === window.handle)
    if (now === undefined) return `Moved "${window.title}", which then closed.`
    const kept = Math.abs(now.width - width) > 24 || Math.abs(now.height - height) > 24
      ? ` The app kept ${String(now.width)}x${String(now.height)} instead of ${String(width)}x${String(height)}; it may have a minimum or fixed size.`
      : ''
    const placed = Math.abs(now.x - x) > 24 || Math.abs(now.y - y) > 24
      ? ` The window manager placed it at (${String(now.x)}, ${String(now.y)}) instead of (${String(x)}, ${String(y)}), for example below a top bar; use the position above.`
      : ''
    return `Moved; now ${describeWindow(now)}.${kept}${placed}`
  }
  /** What a window that just opened shows, for the result of opening it; nothing when it cannot be read. */
  const contents = async (window: WindowInfo, signal: AbortSignal, owner: string): Promise<string> => {
    try {
      retitled(await backend.windows(), window, owner)
      const shown = (await showWindow(window, signal, owner)).replace(LONG_VALUE, (_all, start: string, rest: string) => `${start}… (${String(rest.length)} more characters; read the window for them)"`)
      return `\nIt shows:${shown.slice(shown.indexOf('\n'))}`
    } catch (error) {
      signal.throwIfAborted()
      return `\nIt could not be read yet: ${error instanceof Error ? error.message : String(error)}`
    }
  }

  /** Start an app by name and report the window it opened. */
  const launchApp = async (app: string, signal?: AbortSignal, onWindow?: (window: WindowInfo) => void, file?: string): Promise<string> => {
    const trimmed = app.trim()
    if (trimmed.length === 0) throw new CuaDriverError('app is empty', 'CUA_DRIVER_INVALID_ARGUMENT')
    const name = assertSafeOpenTarget(trimmed)
    const before = new Map((await backend.windows()).map(window => [window.handle, window.title]))
    // An app that is open already shows the file in its window, which then changes its title.
    const isNew = (window: WindowInfo): boolean => !before.has(window.handle)
      || (file !== undefined && window.foreground && before.get(window.handle) !== window.title)
    const started = file === undefined ? await backend.launch(name) : await backend.launch(name, file)
    const words = launchWords(name)
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline) {
      signal?.throwIfAborted()
      await new Promise(resolve => setTimeout(resolve, 400))
      const fresh = (await backend.windows()).filter(isNew)
      if (fresh.length === 0) continue
      // Apps often show a prompt or splash first (a restore-session question, a start screen) and their main window a
      // moment later: let the windows settle, report the largest new one as the app's window, and name the others.
      await new Promise(resolve => setTimeout(resolve, LAUNCH_SETTLE_MS))
      signal?.throwIfAborted()
      const settled = (await backend.windows()).filter(isNew)
      const pool = settled.length > 0 ? settled : fresh
      const matching = pool.filter(window => words.some(word => `${window.title} ${window.process}`.toLowerCase().includes(word)))
      const main = (matching.length > 0 ? matching : pool).toSorted((a, b) => b.width * b.height - a.width * a.height)[0] as WindowInfo
      // Only windows of the same process: another app started at the same moment is not this one's prompt.
      const others = pool.filter(window => window.handle !== main.handle && window.pid === main.pid)
      startedAs.set(main.handle, { app: name, pid: main.pid })
      onWindow?.(main)
      return `${started}. New window: ${describeWindow(main)}`
        + (others.length > 0 ? `. It also opened ${others.map(describeWindow).join('; ')}: a prompt there may need an answer first` : '')
    }
    const existing = (await backend.windows()).filter(window => words.some(word => `${window.title} ${window.process}`.toLowerCase().includes(word)))
    return `${started}, but no new window appeared within 10 s; it may still be loading, or it reused an open window.`
      + (existing.length > 0 ? ` Matching windows: ${existing.slice(0, 5).map(describeWindow).join('; ')}` : ' Wait for it with desktop_window wait.')
  }

  /**
   * Look at a drag before it is sent: name the windows under its start and drop points, refuse when `onto` names a
   * drop target that is not under the drop point, and mention other apps' windows the pointer passes over.
   * @returns a phrase for the result, or '' where the platform cannot tell which window is on top.
   */
  const dragPlan = async (fromX: number, fromY: number, toX: number, toY: number, onto: string | undefined): Promise<string> => {
    const windowAt = backend.windowAt?.bind(backend)
    const first = windowAt === undefined ? undefined : await windowAt(Math.round(fromX), Math.round(fromY))
    if (windowAt === undefined || first === undefined) {
      if (onto !== undefined) {
        throw new CuaDriverError(
          'this session cannot tell which window is under a point, so onto cannot be checked; drag without it and check the result',
          'CUA_DRIVER_UNAVAILABLE',
        )
      }
      return ''
    }
    const windows = await backend.windows()
    const under = async (x: number, y: number): Promise<{ handle: number; window: WindowInfo | undefined }> => {
      const handle = (await windowAt(Math.round(x), Math.round(y))) ?? 0
      return { handle, window: windows.find(candidate => candidate.handle === handle) }
    }
    const name = (found: { handle: number; window: WindowInfo | undefined }): string => {
      if (found.handle === 0) return 'the desktop'
      if (found.window === undefined) return `an unlisted window (handle ${String(found.handle)}: the taskbar, a menu or an overlay)`
      return `"${found.window.title}" (${found.window.process.length > 0 ? found.window.process : `pid ${String(found.window.pid)}`})`
    }
    const start = await under(fromX, fromY)
    const drop = await under(toX, toY)
    if (onto !== undefined) {
      const wanted = onto.trim().toLowerCase()
      const label = `${drop.window?.title ?? ''} ${drop.window?.process ?? ''}`.toLowerCase()
      if (wanted.length === 0 || !label.includes(wanted)) {
        throw new CuaDriverError(
          `the drop point (${String(toX)}, ${String(toY)}) is over ${name(drop)}, not "${onto}"; `
          + 'bring that window forward or pick a point inside it. Nothing was dragged.',
          'CUA_DRIVER_REJECTED',
        )
      }
    }
    const ends = new Set([start.handle, drop.handle])
    const apps = new Set([start.window?.pid, drop.window?.pid].filter(pid => pid !== undefined))
    const crossed = new Map<number, string>()
    for (let step = 1; step < 8; step++) {
      const passed = await under(fromX + (toX - fromX) * step / 8, fromY + (toY - fromY) * step / 8)
      if (ends.has(passed.handle) || (passed.window !== undefined && apps.has(passed.window.pid))) continue
      crossed.set(passed.handle, name(passed))
    }
    return ` from ${name(start)} onto ${name(drop)}${crossed.size > 0 ? `; on the way it passed over ${[...crossed.values()].join(', ')}` : ''}`
  }

  const setup = backend.setup?.bind(backend)
  if (setup !== undefined) {
    register(defineTool({
      name: 'desktop_setup',
      description: 'Check which desktop features work in this session (input, windows, screenshots, clipboard, text recognition, controls by name) and what is missing for the rest, with one command that installs it. Use it when a desktop tool reports a missing helper, or before long desktop work on a new machine.',
      parameters: {},
      output: { schema: DONE_SCHEMA, render: (_args, value) => [{ type: 'text', text: value.done }] },
      async execute() {
        return { done: formatSetup(await setup()) }
      },
    }), options)
  }

  register(defineTool({
    name: 'desktop_list_displays',
    description: 'List every connected display with its index, name, whether it is primary, and its size and position in virtual-desktop pixels.',
    parameters: {},
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { summary: { type: 'string', required: true }, count: { type: 'number', required: true } } },
      render: (_args, value) => [{ type: 'text', text: value.summary }],
    },
    async execute() {
      const displays = await backend.list()
      return { summary: displays.length === 0 ? 'No display found.' : displays.map(describe).join('\n'), count: displays.length }
    },
  }), options)

  /** Keys in text are masked on their way to a model; in a picture they cannot be, so a window known to show some gets none. */
  const keepKeysOut = (window: WindowInfo | undefined): void => {
    if (window === undefined || showsKeys.get(window.handle) !== true) return
    throw new CuaDriverError(
      `"${window.title}" shows what looks like keys or passwords, so no picture of it is taken: read it with desktop_window read, `
      + 'where they are masked, or bring another page, tab or window forward first',
      'CUA_DRIVER_REJECTED',
    )
  }
  // Registered through the MCP result adapter, which stores the PNG as a durable attachment and shows it to models
  // that accept images, so seeing the screen takes one call instead of a capture plus a separate read.
  const screenshot = createMcpToolDefinition(ctx, {
    name: 'desktop_screenshot',
    rawName: 'desktop_screenshot',
    description: 'Capture one window, one display, or the whole virtual desktop and return the image, scaled to max_dimension, with how image points map to desktop coordinates. '
      + 'To see what a click, drag or key did, send this in the same step right after it: the calls run in order and this one waits for the screen to settle. '
      + 'Capture just the window you are working in when you can; it is smaller and clearer. To read a window\'s text, desktop_window with action read is cheaper than an image. For a web page use take_screenshot of the chrome group instead.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        window: { type: 'number', description: 'Handle of a window to capture (from desktop_window list).' },
        title: { type: 'string', description: 'Part of the title of a window to capture, when the handle is unknown.' },
        display: { type: 'number', description: 'Display index from desktop_list_displays; omit window, title and display to capture every display.' },
        x: { type: 'number', description: 'Capture only this region instead: its left edge in virtual-desktop pixels (with y, width and height). Zoom into a small area this way.' },
        y: { type: 'number', description: 'Region top edge.' },
        width: { type: 'number', description: 'Region width.' },
        height: { type: 'number', description: 'Region height.' },
        max_dimension: { type: 'number', description: 'Longest side of the image in pixels (default 1280, 200 to 4096).' },
        ocr: {
          type: 'boolean',
          description: 'Also return the text recognized in the captured area with the centre point of each line. '
            + 'Defaults to true for window captures on text-only models; pass false to omit.',
        },
        controls: {
          type: 'boolean',
          description: 'For a window capture: also return its numbered [n] accessible controls (like desktop_window read). '
            + 'Defaults to true on text-only models; pass false to omit.',
        },
      },
    },
    async call(raw, execution) {
      const args = raw as AreaArgs & { max_dimension?: number; ocr?: boolean; controls?: boolean }
      const maxDimension = Math.round(args.max_dimension ?? 1280)
      if (!Number.isFinite(maxDimension) || maxDimension < 200 || maxDimension > 4096) {
        throw new CuaDriverError('max_dimension must be between 200 and 4096', 'CUA_DRIVER_INVALID_ARGUMENT')
      }
      // Sent right after an action, the picture must show its effect and not the moment before it.
      const settling = SCREEN_SETTLE_MS - (Date.now() - lastActionAt)
      if (settling > 0) await pause(settling, execution.signal)
      const displays = await backend.list()
      let area: CaptureArea | undefined
      let captured: WindowInfo | undefined
      /** The capture shows a part of the app that the task follows by pictures. */
      let followed = false
      let label: string
      if (args.x !== undefined || args.y !== undefined || args.width !== undefined || args.height !== undefined) {
        if (args.x === undefined || args.y === undefined || args.width === undefined || args.height === undefined) {
          throw new CuaDriverError('a region needs x, y, width and height', 'CUA_DRIVER_INVALID_ARGUMENT')
        }
        if (args.width < 8 || args.height < 8) {
          throw new CuaDriverError('a region must be at least 8 pixels wide and high', 'CUA_DRIVER_INVALID_ARGUMENT')
        }
        area = { x: args.x, y: args.y, width: args.width, height: args.height }
        label = `region ${String(args.width)}x${String(args.height)} at (${String(args.x)}, ${String(args.y)})`
      } else if (args.window !== undefined || args.title !== undefined) {
        const window = selectWindow(await backend.windows(), args.window, args.title)
        if (window.minimized) {
          throw new CuaDriverError(`"${window.title}" is minimized; restore it before capturing it`, 'CUA_DRIVER_FAILED')
        }
        keepKeysOut(window)
        area = window
        captured = window
        label = `window ${describeWindow(window)}`
      } else if (args.display !== undefined) {
        const display = pick(displays, args.display)
        area = display
        label = `display ${describe(display)}`
      } else {
        label = `all ${String(displays.length)} displays`
      }
      if (captured === undefined) {
        const windows = await backend.windows()
        const front = windows.find(window => window.foreground)
        const inside = (window: WindowInfo): boolean => area === undefined
          || (window.x < area.x + area.width && area.x < window.x + window.width
            && window.y < area.y + area.height && area.y < window.y + window.height)
        const covered = (window: WindowInfo): boolean => front !== undefined && window.handle !== front.handle
          && window.x >= front.x && window.y >= front.y
          && window.x + window.width <= front.x + front.width && window.y + window.height <= front.y + front.height
        for (const window of windows) if (!window.minimized && inside(window) && !covered(window)) keepKeysOut(window)
        const watching = watchedBy.get(ownerOf(execution))
        const part = args.x === undefined ? undefined : area
        followed = part !== undefined && windows.some(window => window.pid === watching && !window.minimized
          && part.x >= window.x && part.y >= window.y
          && part.x + part.width <= window.x + window.width && part.y + part.height <= window.y + window.height)
      }
      const textOnly = captured !== undefined && (args.ocr === undefined || args.controls === undefined)
        ? await isTextOnlyRoute(ctx, execution)
        : false
      const includeOcr = args.ocr ?? (captured !== undefined && textOnly)
      const includeControls = captured !== undefined && (args.controls ?? textOnly)
      const directory = await mkdtemp(join(tmpdir(), 'hackdev-screen-'))
      const path = join(directory, 'screen.png')
      let size: CaptureResult
      let data: string
      try {
        // A window behind others is captured as it draws itself; the screen copy would show what covers it.
        const drawn = captured !== undefined && !captured.foreground && backend.captureWindow !== undefined
          ? await backend.captureWindow(path, captured, maxDimension)
          : undefined
        size = drawn ?? await backend.capture(path, area, maxDimension).catch(async (error: unknown) => {
          // A session that cannot capture the screen (GNOME on Wayland without its screenshot tool) can still capture
          // an X11 window as it draws itself.
          const capture = backend.captureWindow?.bind(backend)
          const own = captured !== undefined && capture !== undefined ? await capture(path, captured, maxDimension) : undefined
          if (own === undefined) throw error
          return own
        })
        data = (await readFile(path)).toString('base64')
      } finally {
        await rm(directory, { recursive: true, force: true }).catch(() => {})
      }
      const originX = size.x ?? area?.x ?? Math.min(0, ...displays.map(d => d.x))
      const originY = size.y ?? area?.y ?? Math.min(0, ...displays.map(d => d.y))
      const mapping = size.scale === 1
        ? `desktop x = ${String(originX)} + image x, desktop y = ${String(originY)} + image y`
        : `desktop x = ${String(originX)} + image x / ${size.scale.toFixed(4)}, desktop y = ${String(originY)} + image y / ${size.scale.toFixed(4)}`
      lastCapture = { originX, originY, scale: size.scale, width: size.width, height: size.height }
      const viewer = ownerOf(execution)
      // A page is better seen and worked on through Chrome itself, so its window is not followed with further pictures.
      const webPage = captured !== undefined && GOOGLE_CHROME.test(captured.process) && ctx.tools.groups.has('chrome')
      if (captured !== undefined && !webPage && !await isTextOnlyRoute(ctx, execution)) watchedBy.set(viewer, captured.pid)
      else if (!followed) watchedBy.delete(viewer)
      let text = `${label}, image ${String(size.width)}x${String(size.height)}. To act on a point in this image: ${mapping}, `
        + 'or pass the image point as image_x and image_y to desktop_pointer, or image: true to desktop_drag, desktop_scroll and sequence steps, '
        + 'and it is converted for you.'
      if (webPage) {
        text = `${label}, image ${String(size.width)}x${String(size.height)}. This is a Chrome window. For work on a web page use the chrome group `
          + '(load_tools chrome): take_snapshot, take_screenshot, click, fill and use_saved_sign_in. Those tools say which browser they '
          + 'work in; when it is a separate one they do not show this window, so open the page there with new_page. '
          + `Only for what lies outside the page: ${mapping}.`
      }
      const extraParts: string[] = []
      if (includeControls && captured !== undefined) {
        const controls = await backend.readText(captured.handle).then(
          out => out.trimEnd() || '(none exposed)',
          (error: unknown) => `(controls unavailable: ${error instanceof Error ? error.message : String(error)})`,
        )
        extraParts.push(`\nWindow controls (numbered for desktop_element):\n${controls}`)
      }
      if (includeOcr) {
        const whole = area ?? displays.reduce<CaptureArea>((all, next) => ({
          x: Math.min(all.x, next.x), y: Math.min(all.y, next.y),
          width: Math.max(all.x + all.width, next.x + next.width) - Math.min(all.x, next.x),
          height: Math.max(all.y + all.height, next.y + next.height) - Math.min(all.y, next.y),
        }), displays[0] ?? { x: 0, y: 0, width: 0, height: 0 })
        const ocrText = await (async (): Promise<string> => {
          const fromWindow = captured !== undefined && !captured.foreground && backend.ocrWindow !== undefined
            ? await backend.ocrWindow(captured)
            : undefined
          const lines = fromWindow ?? (backend.ocr === undefined ? [] : await backend.ocr(whole))
          return lines.length > 0 ? formatOcr(lines) : '(none recognized)'
        })().catch((error: unknown) => `(text recognition unavailable: ${error instanceof Error ? error.message : String(error)})`)
        extraParts.push(`\nText on screen (desktop centre points):\n${ocrText}`)
      }
      if (extraParts.length > 0) text += capScreenshotExtra(extraParts.join(''))
      return { content: [{ type: 'text', text }, { type: 'image', data, mimeType: 'image/png' }] }
    },
  })
  register(screenshot, options)

  /**
   * An action tool whose result also shows the window, for a task that follows it by pictures. Somebody who watches a
   * window sees what a click did without asking; a task that last looked at a window through a screenshot gets the new
   * picture of it, or of the dialog its app opened, with the action's result.
   * @param onlyAsked - add a picture only when the call asked for one, for a tool that mostly looks.
   */
  const watched = (definition: ToolDefinition, onlyAsked = false): ToolDefinition => {
    const pictures = new WeakMap<object, NonNullable<ReturnType<NonNullable<ToolDefinition['projectContent']>>>>()
    return {
      ...definition,
      async execute(args, execution) {
        const owner = ownerOf(execution)
        askedPicture.delete(owner)
        const value = await definition.execute(args, execution)
        const asked = askedPicture.get(owner)
        const watching = watchedBy.get(owner)
        if (asked === undefined && (onlyAsked || watching === undefined || !changesTheScreen(args))) return value
        try {
          await pause(SCREEN_SETTLE_MS, execution.signal)
          const front = (await backend.windows()).find(window => window.foreground)
          if (asked === undefined && (front === undefined || front.minimized || front.pid !== watching)) return value
          const taken = await screenshot.execute({ window: asked ?? front?.handle }, execution)
          const shown = screenshot.projectContent?.(execution, { isError: false, value: taken } as never)
          if (shown !== undefined) pictures.set(execution, shown)
        } catch (error) {
          // The action happened; a picture that could not be taken must not make it look failed.
          execution.signal.throwIfAborted()
          ctx.logger.debug('no picture after %s: %s', definition.name, error)
          if (asked !== undefined && typeof value === 'object' && value !== null && 'done' in value && typeof value.done === 'string') {
            return { ...value, done: `${value.done}\nThe picture asked for could not be taken: ${error instanceof Error ? error.message : String(error)}` }
          }
        }
        return value
      },
      projectContent(execution, result) {
        const shown = pictures.get(execution)
        pictures.delete(execution)
        return shown === undefined || result.isError ? undefined : [...result.content, ...shown]
      },
    }
  }

  /**
   * Ask for the picture of a window that was read from the screen, since such a read is followed by a look at it: once,
   * after which the task follows its app by pictures.
   */
  const showDrawn = async (window: WindowInfo, execution: ToolExecution): Promise<void> => {
    const owner = ownerOf(execution)
    if (watchedBy.get(owner) === window.pid || showsKeys.get(window.handle) === true || askedPicture.has(owner)) return
    if (!await isTextOnlyRoute(ctx, execution)) askedPicture.set(owner, window.handle)
  }

  register(watched(defineTool({
    name: 'desktop_pointer',
    description: 'Move the real mouse pointer to virtual-desktop coordinates on any display and optionally click. Coordinates of a display start at its x and y from desktop_list_displays.',
    parameters: {
      x: { type: 'number', description: 'Virtual-desktop x in pixels (from read, desktop_element or desktop_ocr centre points).' },
      y: { type: 'number', description: 'Virtual-desktop y in pixels.' },
      image_x: { type: 'number', description: 'Instead of x and y: x of a point in the latest desktop_screenshot image; it is converted to the desktop.' },
      image_y: { type: 'number', description: 'y of that point in the latest screenshot image.' },
      button: { type: 'string', description: 'left (default), right, middle, or none to move only (hover).' },
      count: { type: 'number', description: 'Clicks to send: 1 (default), 2 for a double-click, 3 for a triple-click.' },
      modifiers: { type: 'string', description: 'Keys held while clicking, such as ctrl (add to a selection), shift (extend it) or ctrl+shift.' },
      press: { type: 'string', description: 'Instead of a click: down presses the button at the point and keeps it down; up releases it there. Use for drags over several steps, drawing, or long presses.' },
      ...observeParameter,
      expect: EXPECT_SPEC,
    },
    output: { schema: DONE_SCHEMA, render: (_args, value) => [{ type: 'text', text: value.done }] },
    async execute(
      args: PointArgs & { button?: string; count?: number; modifiers?: string; press?: string; then_read?: boolean; expect?: Expectation },
      execution,
    ) {
      if (args.press !== undefined) {
        if (args.expect !== undefined) {
          throw new CuaDriverError(
            'expect does not apply to press down or up; check the outcome once the button is released',
            'CUA_DRIVER_INVALID_ARGUMENT',
          )
        }
        if (args.press !== 'down' && args.press !== 'up') {
          throw new CuaDriverError('press must be down or up', 'CUA_DRIVER_INVALID_ARGUMENT')
        }
        const which = button(args.button)
        const at = point(args)
        await onDisplay(at.x, at.y)
        await exclusive(execution.signal, async () => {
          if (args.press === 'down') await admit(ownerOf(execution), at)
          await backend.pressButton(at.x, at.y, which, args.press === 'down', execution.signal)
        })
        if (args.press === 'down') heldButtons.add(which)
        else heldButtons.delete(which)
        return { done: args.press === 'down'
          ? `Pressed and holding the ${which} button at (${String(at.x)}, ${String(at.y)}); release it with press up.`
          : `Released the ${which} button at (${String(at.x)}, ${String(at.y)}).` }
      }
      const pressed = args.button === 'none' ? 'none' : button(args.button)
      const count = args.count ?? 1
      if (!Number.isInteger(count) || count < 1 || count > 3) {
        throw new CuaDriverError('count must be 1, 2 or 3', 'CUA_DRIVER_INVALID_ARGUMENT')
      }
      const { x, y } = point(args)
      const on = await onDisplay(x, y)
      const held = heldKeys(args.modifiers)
      const expectation = checkedExpectation(args.expect, true)
      let how: string
      if (pressed === 'none') {
        how = 'Moved to'
      } else {
        const modPrefix = held === undefined ? '' : `${held.names.join('+')}+`
        how = `${modPrefix}${pressed} click x${String(count)} at`
      }
      const owner = ownerOf(execution)
      acted.delete(owner)
      const done = await verified(expectation, pressed === 'none' ? [] : [pressed], execution.signal, async () => {
        await admit(owner, { x, y })
        if (args.then_read === true) await noteClicked(owner, x, y)
        await backend.pointer(x, y, pressed, count, held, execution.signal)
        return `${how} (${String(x)}, ${String(y)}) on display ${describe(on)}`
      })
      return { done: `${done}${pressed === 'none' ? '' : await observe(args.then_read, execution.signal, ownerOf(execution))}` }
    },
  })), options)

  register(watched(defineTool({
    name: 'desktop_drag',
    description: 'Press a mouse button at one virtual-desktop point, move smoothly to another (also across displays) and release: drag files, windows, sliders, selections or drawings.',
    parameters: {
      from_x: { type: 'number', required: true, description: 'Start x in virtual-desktop pixels.' },
      from_y: { type: 'number', required: true, description: 'Start y in virtual-desktop pixels.' },
      to_x: { type: 'number', required: true, description: 'End x in virtual-desktop pixels.' },
      to_y: { type: 'number', required: true, description: 'End y in virtual-desktop pixels.' },
      button: { type: 'string', description: 'left (default), right or middle.' },
      image: {
        type: 'boolean',
        description: 'true: the points are pixels of the latest desktop_screenshot image, not of the desktop; they are converted for you.',
      },
      onto: { type: 'string', description: 'Part of the title or process of the window that must be under the drop point; the drag is refused before it starts when another window is there.' },
      expect: EXPECT_SPEC,
    },
    output: { schema: DONE_SCHEMA, render: (_args, value) => [{ type: 'text', text: value.done }] },
    async execute(
      given: {
        from_x: number
        from_y: number
        to_x: number
        to_y: number
        image?: boolean
        button?: string
        onto?: string
        expect?: Expectation
      },
      execution,
    ) {
      const [from, to] = [placed(given.image, given.from_x, given.from_y), placed(given.image, given.to_x, given.to_y)]
      const args = { ...given, from_x: from.x, from_y: from.y, to_x: to.x, to_y: to.y }
      const pressed = button(args.button)
      await onDisplay(args.from_x, args.from_y)
      await onDisplay(args.to_x, args.to_y)
      const expectation = checkedExpectation(args.expect, true)
      return { done: await verified(expectation, [pressed], execution.signal, async () => {
        await admit(ownerOf(execution), { x: args.from_x, y: args.from_y })
        await admit(ownerOf(execution), { x: args.to_x, y: args.to_y })
        const plan = await dragPlan(args.from_x, args.from_y, args.to_x, args.to_y, args.onto)
        await backend.drag(args.from_x, args.from_y, args.to_x, args.to_y, pressed, execution.signal)
        return `Dragged with ${pressed} from (${String(args.from_x)}, ${String(args.from_y)}) to (${String(args.to_x)}, ${String(args.to_y)})${plan}`
      }) }
    },
  })), options)

  register(watched(defineTool({
    name: 'desktop_scroll',
    description: 'Turn the real mouse wheel over a virtual-desktop point, scrolling whatever is under it.',
    parameters: {
      x: { type: 'number', required: true, description: 'Virtual-desktop x in pixels.' },
      y: { type: 'number', required: true, description: 'Virtual-desktop y in pixels.' },
      direction: { type: 'string', required: true, description: 'up, down, left or right.' },
      amount: { type: 'number', description: 'Wheel notches, 1 to 50 (default 3); one notch is usually three lines.' },
      until: { type: 'string', description: 'Instead of amount: scroll on until this text shows, such as an entry far down a long list, and return its line with its number and place.' },
      image: {
        type: 'boolean',
        description: 'true: the points are pixels of the latest desktop_screenshot image, not of the desktop; they are converted for you.',
      },
      expect: EXPECT_SPEC,
    },
    output: { schema: DONE_SCHEMA, render: (_args, value) => [{ type: 'text', text: value.done }] },
    async execute(
      given: { x: number; y: number; image?: boolean; direction: string; amount?: number; until?: string; expect?: Expectation },
      execution,
    ) {
      const args = { ...given, ...placed(given.image, given.x, given.y) }
      if (args.until !== undefined && args.expect !== undefined) {
        throw new CuaDriverError('until already waits for its text; leave expect out', 'CUA_DRIVER_INVALID_ARGUMENT')
      }
      const amount = Math.round(args.amount ?? 3)
      if (!Number.isFinite(amount) || amount < 1 || amount > 50) {
        throw new CuaDriverError('amount must be between 1 and 50', 'CUA_DRIVER_INVALID_ARGUMENT')
      }
      const sign = { up: 1, down: -1, right: 1, left: -1 }[args.direction]
      if (sign === undefined) {
        throw new CuaDriverError('direction must be up, down, left or right', 'CUA_DRIVER_INVALID_ARGUMENT')
      }
      await onDisplay(args.x, args.y)
      const { until } = args
      if (until !== undefined && until.trim() !== '') {
        return { done: await exclusive(execution.signal, () => scrollUntil(args, sign, until, execution.signal, ownerOf(execution))) }
      }
      const expectation = checkedExpectation(args.expect, true)
      return { done: await verified(expectation, [], execution.signal, async () => {
        await admit(ownerOf(execution), { x: args.x, y: args.y })
        await backend.scroll(args.x, args.y, sign * amount, args.direction === 'left' || args.direction === 'right', execution.signal)
        return `Scrolled ${args.direction} ${String(amount)} notches at (${String(args.x)}, ${String(args.y)})`
      }) }
    },
  })), options)

  register(watched(defineTool({
    name: 'desktop_keys',
    description: 'Press key chords with the real keyboard into the foreground window or the shell: "ctrl+s", "win+r", "alt+f4", "ctrl+shift+esc", or several in order such as "alt+tab enter". Names: ctrl, shift, alt, win, enter, tab, esc, space, backspace, delete, home, end, pageup, pagedown, up, down, left, right, f1-f24, a-z, 0-9, punctuation, volumeup, volumedown, volumemute, playpause; write + as plus.',
    parameters: {
      keys: { type: 'string', required: true, description: 'Chords joined with +, separated by spaces when several are pressed in turn.' },
      repeat: { type: 'number', description: 'Press the whole sequence this many times, 1 to 50 (default 1).' },
      hold: { type: 'string', description: 'Instead of pressing and releasing: down presses one chord and keeps it down (such as shift for a series of clicks); up releases it.' },
      ...focusParameters,
      ...observeParameter,
      expect: EXPECT_SPEC,
    },
    output: { schema: DONE_SCHEMA, render: (_args, value) => [{ type: 'text', text: value.done }] },
    async execute(
      args: { keys: string; repeat?: number; hold?: string; window?: number; title?: string; then_read?: boolean; expect?: Expectation },
      execution,
    ) {
      const chords = parseKeys(args.keys)
      if (args.hold !== undefined) {
        if (args.expect !== undefined) {
          throw new CuaDriverError(
            'expect does not apply to hold down or up; check the outcome once the keys are released',
            'CUA_DRIVER_INVALID_ARGUMENT',
          )
        }
        if (args.hold !== 'down' && args.hold !== 'up') {
          throw new CuaDriverError('hold must be down or up', 'CUA_DRIVER_INVALID_ARGUMENT')
        }
        const chord = chords[0]
        if (chords.length !== 1 || chord === undefined) {
          throw new CuaDriverError('hold takes one chord, such as shift or ctrl+alt', 'CUA_DRIVER_INVALID_ARGUMENT')
        }
        return { done: await exclusive(execution.signal, async () => {
          const receiver = await target(ownerOf(execution), args.window, args.title, execution.signal)
          if (args.hold === 'down') await admit(ownerOf(execution), undefined)
          await backend.holdKeys(chord, args.hold === 'down', execution.signal)
          const name = chord.names.join('+')
          if (args.hold === 'down') heldChords.set(name, chord)
          else heldChords.delete(name)
          return args.hold === 'down' ? `Holding ${name} down in ${receiver}; release it with hold up.` : `Released ${name}.`
        }) }
      }
      const repeat = checkedRepeat(args.repeat)
      const expectation = checkedExpectation(args.expect, true)
      const done = await verified(expectation, [], execution.signal, async () => {
        const receiver = await target(ownerOf(execution), args.window, args.title, execution.signal, args.keys)
        await admit(ownerOf(execution), undefined)
        const all = Array.from({ length: repeat }, () => chords).flat()
        await spareTab(all, ownerOf(execution))
        await backend.keys(all, execution.signal)
        return `Pressed ${args.keys}${repeat > 1 ? ` x${String(repeat)}` : ''} into ${receiver}`
      })
      const owner = ownerOf(execution)
      return { done: `${done}${args.then_read === true
        ? await observe(true, execution.signal, owner, OPENING_KEYS.test(args.keys)) : await aftermath(owner, execution.signal)}` }
    },
  })), options)

  register(watched(defineTool({
    name: 'desktop_type',
    description: 'Type text with the real keyboard into the focused control of the foreground window. Any characters and languages work; a newline presses Enter. Focus the right field first (click it or pass window or title).',
    parameters: {
      text: { type: 'string', required: true, description: 'Text to type, at most 100000 characters.' },
      paste: { type: 'boolean', description: 'Paste through the clipboard instead of typing key by key: much faster for long text; the earlier clipboard text is restored. Defaults to true on Windows from 8 characters, where keystrokes can lose characters in modern editors, and above 500 characters elsewhere. Pass false for an app that refuses paste.' },
      ...focusParameters,
      ...observeParameter,
      expect: EXPECT_SPEC,
    },
    output: { schema: DONE_SCHEMA, render: (_args, value) => [{ type: 'text', text: value.done }] },
    async execute(
      args: { text: string; paste?: boolean; window?: number; title?: string; then_read?: boolean; expect?: Expectation },
      execution,
    ) {
      if (args.text.length === 0) throw new CuaDriverError('text is empty', 'CUA_DRIVER_INVALID_ARGUMENT')
      if (args.text.length > 100_000) {
        throw new CuaDriverError('text is longer than 100000 characters; type it in parts', 'CUA_DRIVER_INVALID_ARGUMENT')
      }
      const expectation = checkedExpectation(args.expect, NOT_REPEATABLE.type)
      const paste = args.paste ?? pastesByDefault(args.text)
      const done = await verified(expectation, [], execution.signal, async () => {
        const receiver = await target(ownerOf(execution), args.window, args.title, execution.signal)
        await admit(ownerOf(execution), undefined)
        await backend.type(args.text, paste, execution.signal)
        return `${paste ? 'Pasted' : 'Typed'} ${String(args.text.length)} characters into ${receiver}`
      })
      return { done: `${done}${await observe(args.then_read, execution.signal, ownerOf(execution))}` }
    },
  })), options)

  register(watched(defineTool({
    name: 'desktop_window',
    description: 'List visible top-level windows and dialogs (handle, process, title, position, foreground), or read one window (every control numbered [n] with its type, name, value, centre point @(x,y) and state; far cheaper than a screenshot). '
      + `In the text of a box ${LINE_BREAK} stands for a line break, ${LINE_BREAK}x5 for five, and is no part of the text. `
      + 'Or focus, minimize, maximize, restore, close or move (position and size) one chosen by handle, title or process name; or wait until a window whose title contains title appears (or, with gone, closes), with text until a window shows that text, or with stable until it stops changing. '
      + 'close asks the app to close and may leave a save prompt open. reserve keeps a window for this task: until release (or the lease runs out), input that would land in another app\'s window is refused, and other tasks cannot act in it.',
    parameters: {
      action: { type: 'string', required: true, description: 'list, read, focus, minimize, maximize, restore, close, move, wait, reserve or release.' },
      seconds: { type: 'number', description: 'For reserve: how long the reservation lasts without input, 10 to 600 (default 120); each admitted action renews it.' },
      handle: { type: 'number', description: 'Window handle from list.' },
      title: { type: 'string', description: 'Part of the window title (or the process name, such as notepad), used when handle is omitted. For wait without text: the title to wait for.' },
      index: { type: 'number', description: `For read: return only the text of this numbered control, ${String(PART_CHARS)} characters at a time, for a long document of which a read shows the start and the end.` },
      from: { type: 'number', description: 'For read with index: the character to start at (default 0).' },
      text: { type: 'string', description: 'For wait: wait until the window (handle or title, else the foreground window) shows this text; with gone, until it no longer does.' },
      gone: { type: 'boolean', description: 'For wait: wait until the window (or the text) is gone.' },
      stable: { type: 'boolean', description: 'For wait: wait until the window (handle or title, else the one in front) stops changing, such as a page that finished loading.' },
      quiet_ms: { type: 'number', description: 'For wait with stable: how long it must stay the same, 200 to 10000 milliseconds (default 1000).' },
      timeout_ms: { type: 'number', description: 'For wait: give up after this many milliseconds, 500 to 60000 (default 15000).' },
      x: { type: 'number', description: 'For move: new left edge in virtual-desktop pixels.' },
      y: { type: 'number', description: 'For move: new top edge.' },
      width: { type: 'number', description: 'For move: new width (default: unchanged).' },
      height: { type: 'number', description: 'For move: new height (default: unchanged).' },
    },
    output: { schema: DONE_SCHEMA, render: (_args, value) => [{ type: 'text', text: value.done }] },
    async execute(args: WindowArgs, execution) {
      if (args.action === 'wait') {
        const timeout = args.timeout_ms ?? 15_000
        const gone = args.gone === true
        if (args.stable === true) {
          if (args.text !== undefined || gone) {
            throw new CuaDriverError(
              'stable waits for the window to stop changing; pass text or gone in a separate wait',
              'CUA_DRIVER_INVALID_ARGUMENT',
            )
          }
          const read = (): Promise<string> => fingerprint(args.handle, args.title, execution.signal)
          return { done: await waitForStable(read, args.quiet_ms ?? 1000, timeout, execution.signal) }
        }
        if (args.text === undefined) return { done: await waitForWindow(backend, args.title, gone, timeout, execution.signal) }
        const window = await chosenWindow(args.handle, args.title)
        return { done: await waitForText(() => windowText(window, execution.signal), args.text, gone, timeout, execution.signal) }
      }
      const windows = await backend.windows()
      if (args.action === 'list') return { done: windows.length === 0 ? 'No visible windows.' : windows.map(describeWindow).join('\n') }
      if (args.action === 'reserve' || args.action === 'release') return { done: reserveStep(args.action, windows, args.handle, args.title, args.seconds, ownerOf(execution)) }
      if (args.action === 'read') {
        const unnamed = args.handle === undefined && args.title === undefined
        if (windows.length === 0 && unnamed && args.index === undefined) return { done: NONE_OPEN }
        const window = unnamed ? await chosenWindow() : selectWindow(windows, args.handle, args.title)
        if (args.index !== undefined) return { done: await readPart(window, args.index, args.from ?? 0, ownerOf(execution)) }
        if (args.from !== undefined) {
          throw new CuaDriverError('from needs index, the number of the control whose text to read', 'CUA_DRIVER_INVALID_ARGUMENT')
        }
        const text = await windowText(window, execution.signal)
        if (text.includes(SCREEN_TEXT_NOTE)) await showDrawn(window, execution)
        else watchedBy.delete(ownerOf(execution))
        seen.set(`${ownerOf(execution)} ${String(window.handle)}`, `${window.title}\n${text}`)
        return { done: `Text of ${describeWindow(window)}:\n${text.length > 0 ? text : '(no readable text; capture it with desktop_screenshot)'}${partsNote(text)}` }
      }
      if (args.action === 'move') {
        const window = selectWindow(windows, args.handle, args.title)
        return { done: await exclusive(execution.signal, async () => {
          await admit(ownerOf(execution), { handle: window.handle })
          return moveWindow(window, args, execution.signal)
        }) }
      }
      const action = args.action
      if (action !== 'focus' && action !== 'minimize' && action !== 'maximize' && action !== 'restore' && action !== 'close') {
        throw new CuaDriverError(
          'action must be list, read, focus, minimize, maximize, restore, close, move, wait, reserve or release',
          'CUA_DRIVER_INVALID_ARGUMENT',
        )
      }
      const window = selectWindow(windows, args.handle, args.title)
      if (action === 'close') await refuseTabbedClose(window)
      await exclusive(execution.signal, async () => {
        await admit(ownerOf(execution), { handle: window.handle })
        await backend.window(window.handle, action, execution.signal)
      })
      const read = (prompt: WindowInfo): Promise<string> => contents(prompt, execution.signal, ownerOf(execution))
      return { done: await windowOutcome(backend, window, action, execution.signal, undefined, undefined, { before: windows, read }) }
    },
  }), true), options)

  register(defineTool({
    name: 'desktop_open',
    description: 'Start an installed app by name (app: "Calculator", "Microsoft Word", "Visual Studio Code", "chrome") and report the window it opened with its numbered controls; or open a file in a certain app (app and target together); or open a file, folder, URL, or a system page (on Windows, settings pages such as ms-settings:display or ms-settings:network) with its default app, the way double-clicking it would.',
    parameters: {
      app: { type: 'string', description: 'Name of an installed app as shown in the Start menu or application menu, or its command (on Linux with arguments, such as "mousepad --disable-server").' },
      target: {
        type: 'string',
        description: 'Local path, URL, or URI such as ms-settings:bluetooth '
          + '(exploit/script protocol handlers, UNC paths, and non-local file:// URLs are refused). With app it opens in that app, alone in the default one.',
      },
    },
    output: { schema: DONE_SCHEMA, render: (_args, value) => [{ type: 'text', text: value.done }] },
    async execute(args: { app?: string; target?: string }, execution) {
      if (args.app !== undefined && args.app.trim().length > 0) {
        let main: WindowInfo | undefined
        const file = args.target === undefined || args.target.trim() === '' ? undefined : assertSafeOpenTarget(args.target.trim())
        const started = await launchApp(args.app, execution.signal, (window) => { main = window }, file)
        return { done: `${started}${main === undefined ? '' : await contents(main, execution.signal, ownerOf(execution))}` }
      }
      const raw = (args.target ?? '').trim()
      if (raw.length === 0) {
        throw new CuaDriverError('pass app (an app name) or target (a path, URL or URI)', 'CUA_DRIVER_INVALID_ARGUMENT')
      }
      const opened = assertSafeOpenTarget(raw)
      if (isCommandLine(opened) || namesApp(opened)) {
        let main: WindowInfo | undefined
        const started = await launchApp(opened, execution.signal, (window) => { main = window })
        return { done: `${started}${main === undefined ? '' : await contents(main, execution.signal, ownerOf(execution))}` }
      }
      if (isWebAddress(opened)) {
        await backend.open(opened)
        ownTabs.set(ownerOf(execution), (ownTabs.get(ownerOf(execution)) ?? 0) + 1)
        return {
          done: `Opened ${opened} in the default browser. When opening it was the whole request, it is done: do not check the window. `
            + 'To read the page or do something on it, open the address once more with the browser tools (the chrome group), if you have them: '
            + 'they do not always see this window, and nothing has to be found by coordinates there.',
        }
      }
      const before = new Map((await backend.windows()).map(window => [window.handle, window.title]))
      await backend.open(opened)
      // A file opens in a new window, or in one that is open already, which then changes its title.
      const deadline = Date.now() + 6_000
      while (Date.now() < deadline) {
        await pause(OBSERVE_SETTLE_MS, execution.signal)
        const changed = (await backend.windows()).filter(window => window.foreground && before.get(window.handle) !== window.title)[0]
        if (changed === undefined) continue
        await pause(OBSERVE_SETTLE_MS, execution.signal)
        return { done: `Opened ${opened} in ${describeWindow(changed)}${await contents(changed, execution.signal, ownerOf(execution))}` }
      }
      return { done: `Opened ${opened}. No window has come to the front for it yet; find it with desktop_window list.` }
    },
  }), options)

  register(watched(defineTool({
    name: 'desktop_element',
    description: 'Act on one control of a window by its number [n] from desktop_window read, or by its visible name, type or automation id: find, click, double_click, right_click, invoke (press a button or menu item), toggle (a check box), expand or collapse (a tree item, combo box or menu), select (a list item, tab or radio button), set_value (fill a text box) or focus. '
      + 'Exact points come from the app, so no coordinates are guessed. When no control matches a name, click actions fall back to text recognized on screen.',
    parameters: {
      action: { type: 'string', required: true, description: 'find, click, double_click, right_click, invoke, toggle, expand, collapse, select, set_value or focus.' },
      index: { type: 'number', description: 'Element number [n] from the latest desktop_window read or find of this window.' },
      name: {
        type: 'string',
        description: 'Visible name or text of the control, such as "Save", "OK" or "File name"; '
          + 'scored matching prefers exact > punctuation-close > prefix > whole-word > fuzzy (ignoring accelerator &), '
          + 'with a role bonus, and refuses when top matches tie.',
      },
      role: { type: 'string', description: 'Control type to narrow the search: Button, Edit, CheckBox, RadioButton, ComboBox, ListItem, MenuItem, TabItem, TreeItem, Hyperlink, Text.' },
      automation_id: { type: 'string', description: 'Automation id of the control, when known.' },
      value: { type: 'string', description: 'For set_value: the new text or number.' },
      modifiers: { type: 'string', description: 'For clicks: keys held meanwhile, such as ctrl to add one more file to the selection.' },
      timeout_ms: { type: 'number', description: 'How long to wait for a control found by name, role or automation_id to appear, 0 to 30000 milliseconds (default 1500).' },
      ...focusParameters,
      ...observeParameter,
      expect: EXPECT_SPEC,
    },
    output: { schema: DONE_SCHEMA, render: (_args, value) => [{ type: 'text', text: value.done }] },
    async execute(args: ElementArgs & { then_read?: boolean; expect?: Expectation }, execution) {
      if (args.action === 'find') {
        if (args.expect !== undefined) {
          throw new CuaDriverError('expect does not apply to find, which only looks', 'CUA_DRIVER_INVALID_ARGUMENT')
        }
        return { done: await elementStep(args, execution.signal, ownerOf(execution)) }
      }
      const expectation = checkedExpectation(args.expect, elementRepeatable(args.action))
      const owner = ownerOf(execution)
      const done = await verifiedElement(args, expectation, execution.signal, owner)
      return { done: `${done}${args.then_read === true ? await look(owner, execution.signal) : await aftermath(owner, execution.signal)}` }
    },
  })), options)

  register(watched(defineTool({
    name: 'desktop_fill',
    description: 'Fill in a form in one call: name each field by its label and give the value it should have. Text boxes, drop-down lists, check boxes, options, numbers, sliders and dates are each operated their own way, '
      + 'then the form is read back and the result says what every field shows. Use it whenever two or more fields are to be set, instead of a call per field. '
      + 'submit names the button to press once the fields are right; it is not pressed when one shows something else.',
    parameters: {
      fields: {
        type: 'array',
        required: true,
        description: 'The fields in the order to fill them.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            field: { type: 'string', required: true, description: 'Label of the field as the window shows it.' },
            value: { type: 'string', required: true, description: 'Text or number to enter, the entry to choose, yes or no for a check box, a date as YYYY-MM-DD.' },
          },
        },
      },
      submit: { type: 'string', description: 'Name of the button to press afterwards, such as "Save" or "Add".' },
      ...focusParameters,
    },
    output: { schema: DONE_SCHEMA, render: (_args, value) => [{ type: 'text', text: value.done }] },
    async execute(args: FillArgs, execution) {
      if (args.fields.length === 0) throw new CuaDriverError('fields is empty', 'CUA_DRIVER_INVALID_ARGUMENT')
      const { done, submitted } = await exclusive(execution.signal, () => fillForm(args, execution.signal, ownerOf(execution)))
      return { done: `${done}${submitted ? await observe(true, execution.signal, ownerOf(execution), true) : ''}` }
    },
  })), options)

  register(defineTool({
    name: 'desktop_ocr',
    description: 'Read the text shown on screen with text recognition: one window, one display, a region, or every display. Works for anything visible, including apps without accessible controls, games, remote desktops, images and video. '
      + 'Each line comes with its centre point in desktop pixels, ready for desktop_pointer.',
    parameters: {
      ...focusParameters,
      display: { type: 'number', description: 'Display index; omit window, title and display (and the region) to read the foreground window.' },
      x: { type: 'number', description: 'Read only this region: its left edge in virtual-desktop pixels (with y, width and height).' },
      y: { type: 'number', description: 'Region top edge.' },
      width: { type: 'number', description: 'Region width.' },
      height: { type: 'number', description: 'Region height.' },
      all: { type: 'boolean', description: 'Read every display instead of the foreground window.' },
    },
    output: { schema: DONE_SCHEMA, render: (_args, value) => [{ type: 'text', text: value.done }] },
    async execute(args: AreaArgs & { all?: boolean }, execution) {
      if (backend.ocr === undefined) {
        throw new CuaDriverError('reading text from the screen is not available on this platform', 'CUA_DRIVER_UNAVAILABLE')
      }
      let lines: OcrLine[]
      let label: string
      if (args.x !== undefined || args.y !== undefined || args.width !== undefined || args.height !== undefined) {
        if (args.x === undefined || args.y === undefined || args.width === undefined || args.height === undefined) {
          throw new CuaDriverError('a region needs x, y, width and height', 'CUA_DRIVER_INVALID_ARGUMENT')
        }
        if (args.width < 8 || args.height < 8) {
          throw new CuaDriverError('a region must be at least 8 pixels wide and high', 'CUA_DRIVER_INVALID_ARGUMENT')
        }
        lines = await backend.ocr({ x: args.x, y: args.y, width: args.width, height: args.height })
        label = `region ${String(args.width)}x${String(args.height)} at (${String(args.x)}, ${String(args.y)})`
      } else if (args.display !== undefined || args.all === true) {
        const displays = await backend.list()
        const chosen = args.display === undefined ? displays : [pick(displays, args.display)]
        lines = (await Promise.all(chosen.map(display => backend.ocr?.(display) ?? Promise.resolve([])))).flat()
        label = args.display === undefined ? `all ${String(displays.length)} displays` : `display ${describe(chosen[0] as DisplayInfo)}`
      } else {
        const window = await chosenWindow(args.window, args.title)
        lines = await windowOcr(window, execution.signal)
        label = `window ${describeWindow(window)}`
      }
      return { done: `Text recognized in ${label}:\n${lines.length > 0 ? formatOcr(lines) : '(no text recognized)'}` }
    },
  }), options)

  /**
   * Reserve a window for one task or release it; shared by desktop_window and the sequence step.
   * @returns the result line.
   */
  function reserveStep(action: 'reserve' | 'release', windows: readonly WindowInfo[], handle: number | undefined, title: string | undefined, seconds: number | undefined, owner: string): string {
    expire()
    if (action === 'release') {
      const mine = [...reservations].filter(([, held]) => held.owner === owner && (handle === undefined && title === undefined
        ? true
        : held.window.handle === handle || (title !== undefined && held.window.title.toLowerCase().includes(title.toLowerCase()))))
      for (const [key] of mine) reservations.delete(key)
      return mine.length === 0 ? 'This task holds no matching reservation.' : `Released ${mine.map(([, held]) => `"${held.window.title}"`).join(', ')}.`
    }
    const lease = Math.round((seconds ?? RESERVE_MS / 1000) * 1000)
    if (!Number.isFinite(lease) || lease < 10_000 || lease > 600_000) {
      throw new CuaDriverError('seconds must be between 10 and 600', 'CUA_DRIVER_INVALID_ARGUMENT')
    }
    const window = selectWindow(windows, handle, title)
    const held = reservations.get(window.handle)
    if (held !== undefined && held.owner !== owner) {
      throw new CuaDriverError(
        `${describeWindow(window)} is already reserved by another task for ${String(Math.ceil((held.until - Date.now()) / 1000))} more seconds`,
        'CUA_DRIVER_CONFLICT',
      )
    }
    reservations.set(window.handle, { owner, window, until: Date.now() + lease })
    return `Reserved ${describeWindow(window)} for this task for ${String(lease / 1000)} s; each action renews it. Until you release it, input that would land in another app's window is refused, and other tasks cannot act in it.`
  }

  /** Route taken by one `elementStep` call, used to decide if an alternate route can self-heal a missed `expect`. */
  type ElementAttempt = { route: ElementRoute | 'ocr'; windowHandle: number }

  /**
   * Run `elementStep` under `verified`, adding one self-healing switch to the alternate route (real click <->
   * accessible invoke) after re-reading the window when `expect` is set and the action is safe to repeat.
   */
  function verifiedElement(
    args: ElementArgs,
    expectation: CheckedExpectation | undefined,
    signal: AbortSignal,
    owner: string,
  ): Promise<string> {
    const plan = expectation === undefined ? undefined : elementRoutePlan(args.action, elementRepeatable(args.action))
    let lastAttempt: ElementAttempt | undefined
    const run = (): Promise<string> => elementStep(args, signal, owner, (attempt) => { lastAttempt = attempt })
    const fallback: VerifiedFallback | undefined = plan === undefined
      ? undefined
      : {
        primaryLabel: plan.primaryLabel,
        alternateLabel: plan.alternateLabel,
        canRun: () => lastAttempt !== undefined && lastAttempt.route === plan.primary,
        run: () => alternateElementStep(args, plan.alternate, lastAttempt?.windowHandle, signal, owner),
      }
    return verified(expectation, elementButtons(args.action), signal, run, fallback)
  }

  /** Re-read the window, re-resolve the control, and attempt the alternate route (`click` or `invoke`) once. */
  async function alternateElementStep(
    args: ElementArgs,
    route: ElementRoute,
    previousHandle: number | undefined,
    signal: AbortSignal,
    owner: string,
  ): Promise<string> {
    const windows = await backend.windows()
    const window = (previousHandle === undefined ? undefined : windows.find(candidate => candidate.handle === previousHandle))
      ?? (args.window !== undefined || args.title !== undefined ? selectWindow(windows, args.window, args.title) : undefined)
    if (window === undefined) {
      throw new CuaDriverError('the target window is no longer open after re-reading', 'CUA_DRIVER_NOT_FOUND')
    }
    await admit(owner, { handle: window.handle })
    if (window.minimized) await backend.window(window.handle, 'restore', signal)
    let freshIndex: number
    const hasReadSelector = args.index !== undefined
      || (args.name ?? '').trim().length > 0
      || (args.role ?? '').trim().length > 0
    if (hasReadSelector) {
      const freshRead = await backend.readText(window.handle)
      const resolved = reResolveFromRead(freshRead, {
        ...(args.index === undefined ? {} : { index: args.index }),
        ...(args.name === undefined ? {} : { name: args.name }),
        ...(args.role === undefined ? {} : { role: args.role }),
      })
      if (resolved.status !== 'found') throw new CuaDriverError(resolved.reason, 'CUA_DRIVER_NOT_FOUND')
      freshIndex = resolved.index
    } else if ((args.automation_id ?? '').trim().length > 0 && backend.findElements !== undefined) {
      const found = (await backend.findElements(window.handle, { automationId: args.automation_id })).trim()
      const candidates = parseControlLines(found.split('\n'))
      const only = candidates[0]
      if (only === undefined) {
        throw new CuaDriverError(
          `control with automation_id "${args.automation_id ?? ''}" is no longer present`,
          'CUA_DRIVER_NOT_FOUND',
        )
      }
      if (candidates.length > 1) {
        throw new CuaDriverError(`${String(candidates.length)} controls match after re-reading; pass index`, 'CUA_DRIVER_CONFLICT')
      }
      freshIndex = only.index
    } else {
      throw new CuaDriverError('control could not be re-resolved after re-reading the window', 'CUA_DRIVER_NOT_FOUND')
    }
    if (backend.elementPoint === undefined || backend.elementAction === undefined) {
      throw new CuaDriverError('controls are not available on this platform', 'CUA_DRIVER_UNAVAILABLE')
    }
    if (route === 'invoke') {
      const out = (await backend.elementAction(window.handle, freshIndex, 'invoke')).trim()
      if (/^(CLICK|TYPE) /u.test(out)) {
        throw new CuaDriverError(
          `[${String(freshIndex)}] does not support an accessible invoke action`,
          'CUA_DRIVER_UNAVAILABLE',
        )
      }
      return `invoke [${String(freshIndex)}] (switched from ${args.action}); now ${out}`
    }
    const place = await backend.elementPoint(window.handle, freshIndex)
    await bringForward(window, signal)
    const at = await intoView(window, freshIndex, place, signal)
    await onDisplay(at.x, at.y)
    await backend.pointer(at.x, at.y, 'left', 1, undefined, signal)
    return `click on [${String(freshIndex)}] at (${String(at.x)}, ${String(at.y)}) in "${window.title}" (switched from invoke)`
  }

  /** Find, click or operate one control of a window; shared by desktop_element and the sequence step. */
  /**
   * Scroll until a control that is scrolled out of its window's view can be clicked, as a person would.
   * @param window - the control's window, in front.
   * @param index - the control's number.
   * @param at - where the app says it is.
   * @param signal - stops between turns of the wheel.
   * @returns the point to click.
   */
  async function intoView(
    window: WindowInfo, index: number, at: ControlPoint, signal: AbortSignal,
  ): Promise<{ x: number; y: number }> {
    const { left, top, right, bottom } = at.view
      ?? { left: window.x, top: window.y, right: window.x + window.width, bottom: window.y + window.height }
    const margin = Math.min(VIEW_MARGIN, (bottom - top) / 4)
    const inside = (point: { x: number; y: number }): boolean =>
      point.x >= left && point.x < right && point.y >= top + margin && point.y < bottom - margin
    if (at.view === undefined) {
      if (at.x >= left && at.x < right && at.y >= top && at.y < bottom || backend.windowAt === undefined) return at
      // Menus and lists of choices may reach beyond their window; there the control is on top at its point.
      if (await backend.windowAt(at.x, at.y).catch(() => undefined) === window.handle) return at
    }
    /** What identifies the control while its place changes. */
    const labelled = async (): Promise<Map<number, { label: string; x: number; y: number }>> => new Map(
      parseControlLines((await backend.readText(window.handle)).split('\n')).flatMap((row) => {
        const place = /@\((-?\d+),(-?\d+)\)/u.exec(row.rawLine)
        return place === null ? [] : [[row.index, { label: `${row.role}\0${row.name}`, x: Number(place[1]), y: Number(place[2]) }] as const]
      }),
    )
    const [own] = parseControlLines([await controlLine(window.handle, index) ?? ''])
    const label = own === undefined ? undefined : `${own.role}\0${own.name}`
    // An open menu is a window of its own on Windows, and nothing in it is reached by scrolling the window below.
    if (label?.startsWith('MenuItem\0') === true) return at
    let point = at, stuck = 0
    for (let turn = 0; turn < MAX_SCROLL_TURNS && label !== undefined; turn++) {
      const sideways = point.y >= top + margin && point.y < bottom - margin
      const beyond = sideways ? point.x - (left + right) / 2 : point.y - (top + bottom) / 2
      const notches = Math.min(10, Math.max(1, Math.round(Math.abs(beyond) / PIXELS_PER_NOTCH)))
      const x = Math.min(right - 20, Math.max(left + 20, point.x))
      await backend.scroll(x, Math.round((top + bottom) / 2), beyond > 0 === sideways ? notches : -notches, sideways, signal)
      await pause(SCROLL_SETTLE_MS, signal)
      const rows = await labelled()
      // Lists that create rows as they scroll renumber them: the control is the row with its name nearest its number.
      const [, next] = [...rows].filter(([, row]) => row.label === label)
        .toSorted(([a], [b]) => Math.abs(a - index) - Math.abs(b - index))[0] ?? []
      if (next === undefined) break
      if (inside(next)) return { x: next.x, y: next.y }
      stuck = next.x === point.x && next.y === point.y ? stuck + 1 : 0
      if (stuck === 2) break
      point = { x: next.x, y: next.y }
    }
    throw new CuaDriverError(
      `[${String(index)}] is scrolled out of view and turning the wheel over its list did not bring it in; scroll to it with desktop_scroll, then read the window again`,
      'CUA_DRIVER_UNAVAILABLE',
    )
  }

  /** When these tools last clicked a control. */
  let controlClickedAt = 0
  /** Click a control. GTK drops a click on a menu item that comes within half a second of the click that opened the menu. */
  async function clickControl(
    x: number, y: number, pressed: PointerButton, count: number, signal: AbortSignal, held?: Chord,
  ): Promise<void> {
    const wait = process.platform === 'linux' ? controlClickedAt + MENU_READY_MS - Date.now() : 0
    if (wait > 0) await pause(wait, signal)
    await backend.pointer(x, y, pressed, count, held, signal)
    controlClickedAt = Date.now()
  }

  /**
   * Open the menus that lead to an item of a closed menu.
   * @returns where the item is once it shows, or undefined when it is no such item or does not show.
   */
  async function throughMenus(
    window: WindowInfo, index: number, wanted: string | undefined, menus: readonly string[] | undefined, signal: AbortSignal,
  ): Promise<{ x: number; y: number } | undefined> {
    const lines = (await backend.readText(window.handle)).split('\n')
    const depth = (line: string): number => line.length - line.trimStart().length
    const at = lines.findIndex(line => line.trimStart().startsWith(`[${String(index)}] MenuItem `))
    const name = parseControlLines([lines[at] ?? ''])[0]?.name ?? wanted ?? ''
    if (name === '' || (at < 0 && menus === undefined)) return undefined
    const parents: string[] = [...menus ?? []]
    let inner = depth(lines[at] ?? '')
    for (let above = at - 1; menus === undefined && above >= 0 && inner > 0; above--) {
      const line = lines[above] ?? ''
      if (depth(line) >= inner) continue
      inner = depth(line)
      const parent = parseControlLines([line])[0]
      if (parent?.role !== 'MenuItem') break
      parents.unshift(parent.name)
    }
    if (parents.length === 0) return undefined
    // Open menus are listed as windows of their own, so each step looks for the name anew.
    const shown = async (label: string): Promise<{ x: number; y: number } | undefined> => {
      const found = parseControlLines((await backend.readText(window.handle)).split('\n')).flatMap((control) => {
        const place = /@\((-?\d+),(-?\d+)\)/u.exec(control.rawLine)
        return control.role === 'MenuItem' && control.name.toLowerCase() === label.toLowerCase() && place !== null ? [{ x: Number(place[1]), y: Number(place[2]) }] : []
      })
      return found[0]
    }
    for (const parent of parents) {
      const point = await shown(parent)
      if (point === undefined) return undefined
      await clickControl(point.x, point.y, 'left', 1, signal)
      await pause(MENU_SETTLE_MS, signal)
    }
    return shown(name)
  }

  async function elementStep(
    args: ElementArgs,
    signal: AbortSignal,
    owner: string,
    onAttempt?: (attempt: ElementAttempt) => void,
  ): Promise<string> {
    const action = args.action
    if (!ELEMENT_ACTIONS.has(action)) {
      throw new CuaDriverError(`action must be one of ${[...ELEMENT_ACTIONS].join(', ')}`, 'CUA_DRIVER_INVALID_ARGUMENT')
    }
    acted.delete(owner)
    const windows = await backend.windows()
    const window = chooseFrom(windows, args.window, args.title)
    if (action !== 'find') await admit(owner, { handle: window.handle })
    if (window.minimized) await backend.window(window.handle, 'restore', signal)
    const clicks = CLICK_ACTIONS[action]
    const held = clicks === undefined ? undefined : heldKeys(args.modifiers)
    let index = args.index
    let matchNote: string | undefined
    if (index !== undefined && (args.name ?? '').trim() !== '' && action !== 'find') {
      // Both were given: a number left over from another read would press something else than what is named.
      const line = await controlLine(window.handle, index)
      if (line !== undefined && rankControlMatches(parseControlLines([line]), args.name ?? '').length === 0) {
        matchNote = `[${String(index)}] is not "${args.name ?? ''}", so it went by the name`
        index = undefined
      }
    }
    /** The control's own name and type, as far as they are known. */
    let name = '', role = ''
    const note = (): void => {
      const presses = action === 'click' || action === 'invoke' || action === 'double_click'
      const opens = presses && OPENS_DIALOG.test(name) && !HOLDS_CONTENT.has(role)
      noteActed(owner, window, windows, opens, presses && CLOSES_WINDOW.test(stripAccelerators(name).trim()))
    }
    if (index === undefined) {
      const query = { name: args.name, role: args.role, automationId: args.automation_id }
      const nameQuery = (query.name ?? '').trim()
      if ((query.name ?? query.role ?? query.automationId ?? '').trim().length === 0) {
        throw new CuaDriverError(
          'pass index (from desktop_window read) or name, role or automation_id',
          'CUA_DRIVER_INVALID_ARGUMENT',
        )
      }
      const waitMs = Math.round(args.timeout_ms ?? ELEMENT_WAIT_MS)
      if (!Number.isFinite(waitMs) || waitMs < 0 || waitMs > 30_000) {
        throw new CuaDriverError('timeout_ms must be between 0 and 30000', 'CUA_DRIVER_INVALID_ARGUMENT')
      }
      const look = async (): Promise<{ lines: string[]; ranked: ScoredControlMatch[] }> => {
        const found = backend.findElements === undefined ? '' : (await backend.findElements(window.handle, query)).trim()
        const lines = found.split('\n').map(line => line.trim()).filter(line => line.length > 0)
        if (nameQuery.length === 0) return { lines, ranked: [] }
        let ranked = rankControlMatches(parseControlLines(lines), nameQuery, query.role)
        // When substring findElements misses accelerator (&), punctuation, or small-typo matches, score the read tree.
        if (ranked.length === 0 && lines.length === 0 && (query.automationId ?? '').trim().length === 0) {
          const read = (await backend.readText(window.handle).catch(() => '')).trim()
          const readLines = read.split('\n').map(line => line.trim()).filter(line => line.length > 0)
          ranked = rankControlMatches(parseControlLines(readLines), nameQuery, query.role)
        }
        return { lines, ranked }
      }
      // A control often appears a moment after its window: keep looking until it does or the wait runs out.
      const deadline = Date.now() + waitMs
      let result = await look()
      const hasMatch = (r: { lines: string[]; ranked: ScoredControlMatch[] }): boolean =>
        r.ranked.length > 0 || (nameQuery.length === 0 && r.lines.length > 0) || (r.lines.length > 0 && r.ranked.length === 0)
      for (;;) {
        // The path box of a GTK file dialog has no name of its own, and only its label may match. Windows names the box,
        // and a read there would number the controls anew.
        if (action === 'set_value' && namesPath(nameQuery) && (result.lines.length === 0 || backend.elementLine === undefined)
          && result.lines.length === result.ranked.length
          && result.ranked.every(entry => entry.candidate.role === 'Text')) {
          const box = pathBox(await backend.readText(window.handle).catch(() => ''))
          if (box !== undefined) {
            index = box.index
            matchNote = `the box for the path in this file dialog, [${String(index)}]`
            break
          }
        }
        if (hasMatch(result)) break
        if (clicks !== undefined && args.name !== undefined && backend.ocr !== undefined) {
          const seen = findOcrLine(await windowOcr(window, signal), args.name)
          if (seen !== undefined) {
            const x = Math.round(seen.x + seen.width / 2)
            const y = Math.round(seen.y + seen.height / 2)
            onAttempt?.({ route: 'ocr', windowHandle: window.handle })
            name = seen.text
            note()
            await backend.pointer(x, y, clicks.button, clicks.count, held, signal)
            return `No control is named "${args.name}", so the text "${seen.text}" recognized on screen was clicked at (${String(x)}, ${String(y)}) in ${describeWindow(window)}. Check the result.`
          }
        }
        if (backend.findElements === undefined || Date.now() >= deadline) break
        await pause(Math.min(ELEMENT_POLL_MS, Math.max(1, deadline - Date.now())), signal)
        result = await look()
      }
      if (index === undefined && !hasMatch(result)) {
        if (backend.findElements === undefined) {
          throw new CuaDriverError(
            'controls are not available on this platform; use desktop_ocr to find text and desktop_pointer to click it',
            'CUA_DRIVER_UNAVAILABLE',
          )
        }
        const ocrNote = backend.ocr === undefined ? '' : ', and no such text was recognized on screen'
        const waitNote = waitMs > 0 ? ` after waiting ${String(waitMs)} ms` : ''
        throw new CuaDriverError(
          `no control in "${window.title}" matches ${JSON.stringify(query)}${ocrNote}${waitNote}; read the window to see its controls, and scroll or use the app's search when a long list shows only a part`,
          'CUA_DRIVER_NOT_FOUND',
        )
      }
      if (index !== undefined) name = nameQuery
      else if (nameQuery.length > 0 && result.ranked.length > 0) {
        const shown = result.ranked.map(entry => entry.candidate.rawLine)
        if (action === 'find') return `Controls of ${describeWindow(window)} matching ${JSON.stringify(query)}:\n${shown.join('\n')}`
        const selection = selectControlMatch(result.ranked)
        if (selection.status === 'tied') {
          throw new CuaDriverError(
            `${String(result.ranked.length)} controls match; pass index (top matches tied at score ${String(selection.score)}):\n${shown.join('\n')}`,
            'CUA_DRIVER_CONFLICT',
          )
        }
        if (selection.status !== 'matched') {
          throw new CuaDriverError(`${String(result.ranked.length)} controls match; pass index:\n${shown.join('\n')}`, 'CUA_DRIVER_CONFLICT')
        }
        index = selection.match.candidate.index
        ;({ name, role } = selection.match.candidate)
        if (selection.match.kind !== 'exact') {
          matchNote = [matchNote, formatMatchNote(selection.match, selection.runnerUp)].filter(note => note !== undefined).join('; ')
        }
      } else {
        const shown = result.lines.map(line => line.replace(/^[=~]/u, ''))
        if (action === 'find') return `Controls of ${describeWindow(window)} matching ${JSON.stringify(query)}:\n${shown.join('\n')}`
        const exact = result.lines.filter(line => line.startsWith('='))
        let chosen: string | undefined
        if (exact.length === 1) chosen = exact[0]
        else if (result.lines.length === 1) chosen = result.lines[0]
        if (chosen === undefined) {
          throw new CuaDriverError(`${String(result.lines.length)} controls match; pass index:\n${shown.join('\n')}`, 'CUA_DRIVER_CONFLICT')
        }
        index = Number(/\[(\d+)\]/u.exec(chosen)?.[1])
        ;({ name, role } = parseControlLines([chosen])[0] ?? { name, role })
      }
    } else if (action === 'find') {
      throw new CuaDriverError('find needs name, role or automation_id', 'CUA_DRIVER_INVALID_ARGUMENT')
    } else {
      const known = parseControlLines((seen.get(`${owner} ${String(window.handle)}`) ?? '').split('\n'))
      ;({ name, role } = known.find(control => control.index === index) ?? { name, role })
    }
    const withNote = (done: string): string => matchNote === undefined ? done : `${done} (${matchNote})`
    if (backend.elementPoint === undefined || backend.elementAction === undefined) {
      throw new CuaDriverError('controls are not available on this platform', 'CUA_DRIVER_UNAVAILABLE')
    }
    // Real input lands on whatever is on top at the point, so the window comes to the front first.
    const front = async (): Promise<void> => { await bringForward(window, signal) }
    if (clicks !== undefined || action === 'invoke') {
      await spareTabButton(window, index, owner)
      note()
    }
    if (clicks !== undefined) {
      const at = await backend.elementPoint(window.handle, index).catch(async (error: unknown) => {
        // Apps such as GTK 4 ones report positions inside their window only: a plain click is pressed through the
        // control's accessible action instead of guessing where it is on screen.
        const why = String(error instanceof Error ? error.message : error)
        if (action === 'click' && /off screen or hidden/u.test(why)) {
          await front()
          const named = /\(in the closed menu (.+)\)/u.exec(why)?.[1]?.split(' > ')
          const point = await throughMenus(window, index, args.name, named, signal)
          if (point !== undefined) return point
        }
        if (action !== 'click' || !/no screen position/u.test(why)) throw error
        return undefined
      })
      if (at === undefined) {
        const out = (await backend.elementAction(window.handle, index, 'invoke')).trim()
        if (/^(CLICK|TYPE) /u.test(out)) {
          throw new CuaDriverError(
            `[${String(index)}] has no screen position and no action to press; use desktop_ocr to find it on screen`,
            'CUA_DRIVER_UNAVAILABLE',
          )
        }
        onAttempt?.({ route: 'invoke', windowHandle: window.handle })
        return withNote(`click [${String(index)}] pressed through its accessible action (the app gives no screen position); now ${out}`)
      }
      await front()
      const point = await intoView(window, index, at, signal)
      await onDisplay(point.x, point.y)
      const clicked = clickControl(point.x, point.y, clicks.button, clicks.count, signal, held)
      const covered = await clicked.then(() => false, (error: unknown) => {
        // A window these tools cannot see covers the control (GNOME keeps a native window above it): a plain click is
        // pressed through the control's accessible action instead; anything else fails as it is.
        if (action !== 'click' || !/cannot see is on top/u.test(String(error instanceof Error ? error.message : error))) throw error
        return true
      })
      if (covered) {
        const out = (await backend.elementAction(window.handle, index, 'invoke')).trim()
        if (/^(CLICK|TYPE) /u.test(out)) {
          throw new CuaDriverError(
            `[${String(index)}] is covered by a window these tools cannot see and has no action to press; bring its window above the others first`,
            'CUA_DRIVER_REJECTED',
          )
        }
        onAttempt?.({ route: 'invoke', windowHandle: window.handle })
        return withNote(`[${String(index)}] is covered by a window these tools cannot see, so it was pressed through its accessible action; now ${out}`)
      }
      onAttempt?.({ route: 'click', windowHandle: window.handle })
      const scrolled = point.x === at.x && point.y === at.y ? '' : ', after scrolling it into view'
      return withNote(`${action.replace('_', ' ')} on [${String(index)}] at (${String(point.x)}, ${String(point.y)}) in "${window.title}"${scrolled}`)
    }
    if (action === 'set_value' && args.value === undefined) {
      throw new CuaDriverError('set_value needs value', 'CUA_DRIVER_INVALID_ARGUMENT')
    }
    let out: string
    try {
      out = (await backend.elementAction(window.handle, index, action as ElementPatternAction, args.value)).trim()
    } catch (error) {
      // An entry of a closed menu: a click finds the way through the menu.
      if (action !== 'invoke' || !/off screen or hidden/u.test(String(error instanceof Error ? error.message : error))) throw error
      return withNote(await elementStep({ ...args, action: 'click', index }, signal, owner, onAttempt))
    }
    const fallback = /^(CLICK|TYPE) (-?\d+) (-?\d+)$/u.exec(out)
    if (fallback === null) {
      if (action === 'invoke') onAttempt?.({ route: 'invoke', windowHandle: window.handle })
      const moved = action === 'set_value' && out.startsWith('Slider ') ? await moveSlider(window, index, args.value ?? '', out, signal) : out
      return withNote(`${action} [${String(index)}] done; now ${moved}`)
    }
    await front()
    // Another control may be at the place of one that is scrolled out of view.
    const hidden = await backend.elementPoint(window.handle, index).then(at => at.view === undefined ? undefined : at, () => undefined)
    const { x, y } = await intoView(window, index, hidden ?? { x: Number(fallback[2]), y: Number(fallback[3]) }, signal)
    if (fallback[1] === 'CLICK') {
      await clickControl(x, y, 'left', 1, signal)
      onAttempt?.({ route: 'click', windowHandle: window.handle })
      return withNote(`[${String(index)}] does not support ${action}, so it was clicked at (${String(x)}, ${String(y)}) instead; check the result.`)
    }
    // Focus the field through accessibility first, which needs no pointer (a pointer can be refused where a window these
    // tools cannot see covers the field); click it only when that does not take.
    const focused = await backend.elementAction(window.handle, index, 'focus').then(line => /\(.*focused.*\)/u.test(line), () => false)
    if (!focused) await backend.pointer(x, y, 'left', 1, undefined, signal)
    await backend.keys(parseKeys('ctrl+a'), signal)
    const value = args.value ?? ''
    await replaceSelection(value, value.length > PASTE_THRESHOLD, signal)
    const how = focused ? 'focused' : `clicked at (${String(x)}, ${String(y)})`
    if (value === '') return withNote(`[${String(index)}] takes no direct value or belongs to a dialog that reads only typed input, so it was ${how} and its text was deleted.`)
    return withNote(`[${String(index)}] takes no direct value or belongs to a dialog that reads only typed input, so it was ${how}, its text selected and "${value.slice(0, 80)}" typed.`)
  }

  /** Type over the selected text. Typing nothing sends no key, so an empty value deletes it. */
  async function replaceSelection(value: string, paste: boolean, signal: AbortSignal): Promise<void> {
    // Not the delete key: if the focus went to a list of files instead, that would delete them all.
    if (value === '') await backend.keys(parseKeys('backspace'), signal)
    else await backend.type(value, paste, signal)
  }

  /**
   * Bring a slider that did not take its value there with the arrow keys, as sliders of web pages need it.
   * @returns the slider as it is then.
   */
  async function moveSlider(window: WindowInfo, index: number, value: string, shown: string, signal: AbortSignal): Promise<string> {
    const wanted = Number(/^\s*(-?\d+(?:\.\d+)?)\s*%?\s*$/u.exec(value)?.[1] ?? Number.NaN)
    const reading = (line: string): number => Number(/ = "\D*?(-?\d+(?:\.\d+)?)/u.exec(line)?.[1] ?? Number.NaN)
    if (Number.isNaN(wanted) || Number.isNaN(reading(shown)) || reading(shown) === wanted) return shown
    const look = async (): Promise<string> => {
      await pause(OPTION_SETTLE_MS, signal)
      return (await controlLine(window.handle, index))?.replace(/^\[\d+\] /u, '') ?? shown
    }
    // Some show the new value a moment later.
    let now = await look()
    if (reading(now) === wanted || Number.isNaN(reading(now))) return now
    await bringForward(window, signal)
    await backend.elementAction?.(window.handle, index, 'focus').catch(() => '')
    const start = reading(now)
    // Up and down first: in a video player left and right would jump in the video.
    for (const [more, less] of [['up', 'down'], ['right', 'left']] as const) {
      const key = wanted > start ? more : less
      await backend.keys(parseKeys(key), signal)
      now = await look()
      const change = reading(now) - start
      if (!(Math.abs(change) > 0)) continue
      // Some sliders count the other way round.
      const onward = Math.sign(change) === Math.sign(wanted - start) ? key : key === more ? less : more
      const presses = Math.min(MOST_SLIDER_STEPS, Math.round(Math.abs(wanted - reading(now)) / Math.abs(change)))
      const overshot = onward === key && Math.sign(wanted - reading(now)) !== Math.sign(wanted - start)
      if (overshot && Math.abs(wanted - reading(now)) > Math.abs(wanted - start)) {
        // Its steps pass the value by: the one before was nearer.
        await backend.keys(parseKeys(key === more ? less : more), signal)
        return look()
      }
      if (presses < 1 || overshot) return now
      await backend.keys(Array.from({ length: presses }, () => parseKeys(onward)).flat(), signal)
      return look()
    }
    return now
  }

  /** Give one control of a form its value, the way a person would operate that kind of control; returns what is left to check. */
  async function setField(
    window: WindowInfo, field: FormField, value: string, signal: AbortSignal, owner: string,
  ): Promise<string | undefined> {
    const step = (action: string, extra: Partial<ElementArgs> = {}): Promise<string> =>
      elementStep({ action, index: field.index, window: window.handle, ...extra }, signal, owner)
    const now = async (): Promise<FormField | undefined> => {
      const text = await backend.readText(window.handle)
      return findField(formFields(text), field.name, value, pathBox(text))
    }
    /** Focus the control without moving the pointer where the app allows it. */
    const focus = async (): Promise<void> => { await step('focus').catch(() => step('click')) }
    if (field.kind === 'check') {
      if (isOn(field) !== wantsOn(field, value)) await step('toggle')
      return
    }
    if (field.kind === 'radio') {
      if (wantsOn(field, value) && isOn(field) !== true) await step('select')
      return
    }
    if (field.kind === 'date') {
      const date = isoDate(value)
      if (date === undefined) throw new CuaDriverError('give the date as YYYY-MM-DD', 'CUA_DRIVER_INVALID_ARGUMENT')
      let order = dateOrder(field.value ?? '')
      const either = date[1] !== date[2] && date[1] <= 12 && date[2] <= 12 && !tellsDateOrder(field.value ?? '')
      if (field.role === 'Edit') {
        const parts = order.map(part => String(date[part]).padStart(2, '0'))
        await step('set_value', { value: parts.join(/\D/u.exec((field.value ?? '').replace(/^\D+/u, ''))?.[0] ?? '/') })
        return either ? 'whether the day or the month comes first here is a guess: check it, then press the button yourself' : undefined
      }
      // A date picker takes year, month and day one after the other, the arrow key going from one to the next.
      const enter = async (parts: readonly [number, number, number]): Promise<void> => {
        await focus()
        for (const [at, part] of order.entries()) {
          if (at > 0) await backend.keys(parseKeys('right'), signal)
          await backend.type(String(parts[part]).padStart(2, '0'), false, signal)
        }
      }
      if (either) {
        // A day that can be no month shows which of the two the control takes first.
        await enter([date[0], 1, 28])
        const shown = (await now())?.value
        if (shown !== undefined && tellsDateOrder(shown)) order = dateOrder(shown)
        else if (shown !== undefined) order = order.map(part => part === 0 ? 0 : part === 1 ? 2 : 1)
      }
      await enter(date)
      return
    }
    /** Replace what the control holds from the keyboard, and leave it, which is when many controls take a value. */
    const typed = async (): Promise<void> => {
      await focus()
      await backend.keys(parseKeys('ctrl+a'), signal)
      await replaceSelection(value, false, signal)
      await backend.keys(parseKeys('tab'), signal)
    }
    if (field.kind !== 'choice') {
      // Some number boxes report limits that are not theirs and refuse a value that a person can type.
      await step('set_value', { value }).catch(async (error: unknown) => {
        signal.throwIfAborted()
        if (field.kind !== 'number') throw error
        await typed()
      })
      return
    }
    // Some lists take an entry without being opened.
    const direct = await backend.elementAction?.(window.handle, field.index, 'set_value', value).catch(() => undefined)
    if (direct !== undefined && !/^(?:CLICK|TYPE) /u.test(direct.trim())) {
      const taken = await now()
      if (taken !== undefined && shows(taken, value) === true) return
    }
    await step('expand').catch(() => '')
    await pause(OPTION_SETTLE_MS, signal)
    const wanted = value.trim().toLowerCase()
    const option = parseControlLines((await backend.readText(window.handle)).split('\n'))
      .filter(control => OPTION_ROLES.has(control.role) && control.name.trim().toLowerCase() === wanted)
      .toSorted((left, right) => Number(left.index < field.index) - Number(right.index < field.index) || left.index - right.index)[0]
    if (option !== undefined) await elementStep({ action: 'select', index: option.index, window: window.handle }, signal, owner).catch(() => '')
    await pause(OPTION_SETTLE_MS, signal)
    const chosen = await now()
    if (chosen !== undefined && /\([^)]*\bexpanded\b/u.test(chosen.rawLine)) await elementStep({ action: 'collapse', index: chosen.index, window: window.handle }, signal, owner).catch(() => '')
    if (chosen !== undefined && (shows(chosen, value) ?? option !== undefined)) return
    // Any list goes to the entry whose name is typed.
    await focus()
    await backend.type(value, false, signal)
    // Enter in a closed list presses the default button of the dialog.
    const open = /\([^)]*\bexpanded\b/u.test((await now())?.rawLine ?? '')
    await backend.keys(parseKeys(open ? 'enter' : 'tab'), signal)
  }

  /** Fill in a form, read it back, and press its button when nothing shows a wrong value. */
  async function fillForm(
    args: FillArgs, signal: AbortSignal, owner: string,
  ): Promise<{ done: string; submitted: boolean; complete: boolean }> {
    const window = await chosenWindow(args.window, args.title)
    await admit(owner, { handle: window.handle })
    await bringForward(window, signal)
    let text = ''
    const read = async (): Promise<FormField[]> => formFields(text = await backend.readText(window.handle))
    if ((await read()).length === 0) {
      throw new CuaDriverError(
        `"${window.title}" shows no fields to these tools; look at it with desktop_screenshot and use desktop_pointer, desktop_type and desktop_keys`,
        'CUA_DRIVER_UNAVAILABLE',
      )
    }
    const trouble = new Map<string, string>(), unsure = new Map<string, string>()
    for (const { field: name, value } of args.fields) {
      signal.throwIfAborted()
      const field = findField(await read(), name, value, pathBox(text))
      if (field === undefined) {
        trouble.set(name, 'no single field has this label')
        continue
      }
      const doubt = await setField(window, field, value, signal, owner).catch((error: unknown) => {
        signal.throwIfAborted()
        trouble.set(name, error instanceof Error ? error.message : String(error))
        return undefined
      })
      if (doubt !== undefined) unsure.set(name, doubt)
    }
    await pause(OPTION_SETTLE_MS, signal)
    const after = await read(), path = pathBox(text)
    let wrong = 0
    const lines = args.fields.map(({ field: name, value }) => {
      const field = findField(after, name, value, path)
      const right = field === undefined ? undefined : shows(field, value) ?? (field.kind === 'choice' ? isChosen(text, field, value) : undefined)
      const shown = field?.value === undefined ? /\(([^)]*)\)\s*$/u.exec(field?.rawLine ?? '')?.[1] ?? '' : `"${field.value.slice(0, 80)}"`
      const doubt = unsure.get(name)
      if (doubt !== undefined && right !== false) {
        wrong++
        return `- ${name}: shows ${shown}, but ${doubt}`
      }
      if (right === true) return `- ${name}: ${field?.kind === 'choice' ? `"${value}"` : shown}`
      const problem = trouble.get(name)
      if (right === false || problem !== undefined) wrong++
      if (right === false) return `- ${name}: NOT set, shows ${shown === '' ? 'nothing' : shown}${problem === undefined ? '' : ` (${problem})`}`
      return problem === undefined ? `- ${name}: "${value}" entered; this control does not tell what it shows` : `- ${name}: NOT set (${problem})`
    })
    const head = `Filled ${String(args.fields.length - wrong)} of ${String(args.fields.length)} fields in "${window.title}":\n${lines.join('\n')}`
    if (args.submit === undefined || args.submit.trim() === '') return { done: head, submitted: false, complete: wrong === 0 }
    if (wrong > 0) return { done: `${head}\n"${args.submit}" was not pressed, because of the fields that are not set or not certain.`, submitted: false, complete: false }
    const pressed = await elementStep({ action: 'click', name: args.submit, role: 'Button', window: window.handle }, signal, owner)
    return { done: `${head}\n${pressed}`, submitted: true, complete: true }
  }

  /** A step whose points of the latest screenshot are turned into points of the desktop. */
  function onScreen(step: SequenceStep): SequenceStep {
    if (step.image !== true) return step
    const start = step.x === undefined || step.y === undefined ? {} : placed(true, step.x, step.y)
    const end = step.to_x === undefined || step.to_y === undefined ? undefined : placed(true, step.to_x, step.to_y)
    return { ...step, ...start, ...end === undefined ? {} : { to_x: end.x, to_y: end.y }, image: false }
  }

  /** Execute validated `desktop_sequence` steps in order, shared by `desktop_sequence` and `desktop_playbook`. */
  async function runSequence(steps: readonly SequenceStep[], execution: ToolExecution): Promise<{ done: string }> {
    if (steps.length === 0) throw new CuaDriverError('steps is empty', 'CUA_DRIVER_INVALID_ARGUMENT')
    if (steps.length > PLAYBOOK_MAX_STEPS) {
      throw new CuaDriverError(`at most ${String(PLAYBOOK_MAX_STEPS)} steps per sequence`, 'CUA_DRIVER_INVALID_ARGUMENT')
    }
    // Every expectation and point is checked before the first step, so a malformed one never leaves the sequence half done.
    // Steps take the single-action tools' names too: `window` is the handle.
    const ready: SequenceStep[] = []
    const expectations = steps.map((step, index) => {
      try {
        ready.push(onScreen(plainStep(step.handle === undefined && step.window !== undefined ? { ...step, handle: step.window } : step)))
        return stepExpectation(step)
      } catch (error) {
        const code: CuaDriverErrorCode = error instanceof CuaDriverError ? error.code : 'CUA_DRIVER_INVALID_ARGUMENT'
        throw new CuaDriverError(
          `step ${String(index + 1)} (${step.action}): ${error instanceof Error ? error.message : String(error)}`,
          code,
          { cause: error },
        )
      }
    })
    const owner = ownerOf(execution)
    const done: string[] = []
    const there = new Set((await backend.windows()).map(window => window.handle))
    /** The windows the steps worked in, and whether one was waited for to close. */
    const worked = new Set<number>()
    let gone = false
    for (const [index, step] of ready.entries()) {
      execution.signal.throwIfAborted()
      acted.delete(owner)
      drawnRead.delete(owner)
      try {
        let result: string
        if (step.action === 'element') {
          const there = await arrived(step, execution.signal)
          result = await verifiedElement({
            action: step.element_action ?? '',
            index: step.index,
            name: step.name,
            role: step.role,
            value: step.value,
            modifiers: step.modifiers,
            window: there.handle,
            title: there.title,
            timeout_ms: step.timeout_ms,
          }, expectations[index], execution.signal, owner)
        } else if (INPUT_STEPS.has(step.action)) {
          result = await verified(expectations[index], stepButtons(step), execution.signal, () => runStep(step, execution.signal, owner))
        } else {
          result = await runStep(step, execution.signal, owner)
        }
        const on = acted.get(owner)
        if (on !== undefined) worked.add(on.handle)
        if (step.action === 'wait' && step.gone === true && step.text === undefined) gone = true
        done.push(`${String(index + 1)}. ${result}${step.then_read === true ? await look(owner, execution.signal) : ''}`)
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        // A cancelled call stops the sequence even on an optional step.
        if (step.optional === true && !execution.signal.aborted) {
          done.push(`${String(index + 1)}. skipped (optional ${step.action}): ${reason.split('\n')[0] ?? reason}`)
          continue
        }
        const before = done.length > 0 ? `\nCompleted before it:\n${done.join('\n')}` : ''
        const code: CuaDriverErrorCode = error instanceof CuaDriverError ? error.code : 'CUA_DRIVER_FAILED'
        throw new CuaDriverError(`step ${String(index + 1)} (${step.action}) failed: ${reason}${before}`, code, { cause: error })
      }
    }
    const last = ready.at(-1), on = acted.get(owner)
    const windows = on !== undefined && mayOpen(last) ? await settled(on, execution.signal, last?.action === 'fill') : await backend.windows()
    const front = windows.find(window => window.foreground)
    /** A window that opened during the sequence and that no step has shown: the next call would only read it. */
    const unseen = front !== undefined && !there.has(front.handle) && !seen.has(`${owner} ${String(front.handle)}`)
    const shown = unseen ? await contents(front, execution.signal, owner) : ''
    const left = gone || [...worked].some(handle => !windows.some(window => window.handle === handle)) ? `. ${leftOpen(windows)}` : ''
    const drawn = drawnRead.get(owner)
    if (drawn !== undefined) await showDrawn(drawn, execution)
    return { done: `${done.join('\n')}\nForeground now: ${front === undefined ? 'the desktop or shell' : describeWindow(front)}${left}${shown}` }
  }

  register(watched(defineTool({
    name: 'desktop_sequence',
    description: 'Run several whole-desktop actions in order in one call, stopping at the first failure: launch, open, keys, type, wait, read, ocr, element, fill, focus, minimize, maximize, restore, close, move, click, drag, scroll, sleep, reserve, release. '
      + 'Use it for steps whose outcome you can predict, such as launch an app, wait for its window, press a control by name, type, and end with read to check the result in the same call. '
      + 'To go through a document or a long list, repeat keys pagedown and read several times in one call instead of one page per call. '
      + 'Example: [{"action":"launch","app":"Notepad"},{"action":"wait","title":"Notepad"},{"action":"type","text":"hello"},{"action":"element","element_action":"click","name":"File"},{"action":"read","title":"Notepad"}].',
    parameters: {
      steps: {
        type: 'array',
        required: true,
        description: 'Up to 30 steps. Each takes the same fields as the single-action tool it mirrors.',
        items: SEQUENCE_STEP_SPEC,
      },
    },
    output: { schema: DONE_SCHEMA, render: (_args, value) => [{ type: 'text', text: value.done }] },
    async execute(args: { steps: SequenceStep[] }, execution) {
      return runSequence(args.steps, execution)
    },
  })), options)

  register(watched(defineTool({
    name: 'desktop_playbook',
    description: 'Save, list, run or delete named, parameterized desktop_sequence playbooks stored under the Hack Dev Code home. '
      + 'Steps may use {{name}} placeholders in string fields (target, text, keys, title, name, value, app, expect fields). '
      + 'Running a playbook substitutes values (refusing missing or unknown parameters) and executes through desktop_sequence, '
      + 'so every expect check, window reservation, refusal and safe desktop_open check still applies. '
      + 'Lessons and playbooks from memory are not saved here: carry out their steps with desktop_sequence.',
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: ['save', 'list', 'run', 'delete'] as const,
        description: 'save, list, run or delete.',
      },
      name: {
        type: 'string',
        description: 'save, run, delete: playbook name (1 to 64 letters, digits, "-" or "_").',
      },
      description: {
        type: 'string',
        description: 'save: short description of what the playbook does.',
      },
      params: {
        type: 'array',
        items: { type: 'string' },
        description: 'save: parameter names referenced as {{name}} in step strings (inferred from placeholders when omitted).',
      },
      steps: {
        type: 'array',
        items: SEQUENCE_STEP_SPEC,
        description: 'save: 1 to 30 desktop_sequence steps with optional {{name}} placeholders in string fields.',
      },
      values: {
        type: 'object',
        additionalProperties: true,
        description: 'run: map of parameter names to string values for every declared parameter.',
      },
    },
    output: { schema: DONE_SCHEMA, render: (_args, value) => [{ type: 'text', text: value.done }] },
    async execute(args: PlaybookArgs, execution) {
      const dir = resolvePlaybooksDir()
      switch (args.action) {
        case 'list': {
          const { playbooks, malformed } = await listPlaybooks(dir)
          const lines = playbooks.map((pb) => {
            const params = pb.params.length > 0 ? pb.params.join(', ') : 'none'
            const desc = pb.description.length > 0 ? ` - ${pb.description}` : ''
            return `- ${pb.name} (${String(pb.stepCount)} step${pb.stepCount === 1 ? '' : 's'}; params: ${params})${desc}`
          })
          const body = lines.length > 0 ? lines.join('\n') : 'No saved desktop playbooks.'
          const note = malformed.length > 0 ? `\nMalformed playbook files treated as absent: ${malformed.join(', ')}` : ''
          return { done: `${body}${note}` }
        }
        case 'save': {
          const validatedSteps = validatePlaybookSteps(args.steps)
          for (const [index, step] of validatedSteps.entries()) {
            try {
              stepExpectation(step)
            } catch (error) {
              const code: CuaDriverErrorCode = error instanceof CuaDriverError ? error.code : 'CUA_DRIVER_INVALID_ARGUMENT'
              throw new CuaDriverError(
                `step ${String(index + 1)} (${step.action}): ${error instanceof Error ? error.message : String(error)}`,
                code,
                { cause: error },
              )
            }
          }
          const saved = await savePlaybook(dir, {
            name: args.name ?? '',
            description: args.description,
            params: args.params,
            steps: validatedSteps,
          })
          const params = saved.params.length > 0 ? saved.params.join(', ') : 'none'
          return {
            done: `Saved playbook "${saved.name}" (${String(saved.steps.length)} step${saved.steps.length === 1 ? '' : 's'}; params: ${params}).`,
          }
        }
        case 'run': {
          const playbook = await loadPlaybook(dir, args.name ?? '')
          const substituted = substitutePlaybookSteps(playbook.steps, playbook.params, args.values)
          const result = await runSequence(substituted, execution)
          return { done: `Playbook "${playbook.name}":\n${result.done}` }
        }
        case 'delete': {
          const name = args.name ?? ''
          await deletePlaybook(dir, name)
          return { done: `Deleted playbook "${name}".` }
        }
        default:
          throw new CuaDriverError(`unknown playbook action "${String(args.action)}"`, 'CUA_DRIVER_INVALID_ARGUMENT')
      }
    },
  })), options)

  /** Scroll on until a text shows; lists often create their entries only while they are scrolled. */
  async function scrollUntil(
    at: { readonly x: number; readonly y: number; readonly direction: string },
    sign: number, until: string, signal: AbortSignal, owner: string,
  ): Promise<string> {
    const wanted = oneLine(until).toLowerCase(), sideways = at.direction === 'left' || at.direction === 'right'
    const under = await backend.windowAt?.(at.x, at.y).catch(() => undefined)
    const window = (await backend.windows()).find(one => one.handle === under) ?? await chosenWindow()
    /** The line that shows the text inside the window. */
    const shown = (text: string): string | undefined => text.split('\n').find((line) => {
      const place = /@\((-?\d+),(-?\d+)\)/u.exec(line)
      if (place === null || line.includes(OUT_OF_VIEW) || !holdsWhole(oneLine(line).toLowerCase(), wanted)) return false
      const [x, y] = [Number(place[1]), Number(place[2])]
      return x >= window.x && x < window.x + window.width && y >= window.y && y < window.y + window.height
    })?.trim()
    // A window that tells little about itself is read from the screen, any other is asked for the entry alone.
    const first = await windowText(window, signal)
    const drawn = backend.findElements === undefined || first.includes(SCREEN_TEXT_NOTE)
    // Entries of a long list that the controls leave out are still on the screen, so it is read as well.
    const cut = !drawn && (first.includes(LONG_LIST_NOTE) || first.includes(MORE_ELEMENTS_NOTE))
    const onScreen = async (): Promise<string | undefined> => {
      // A list that tells how far away the entry is does not show it yet.
      if (!cut || away !== undefined) return undefined
      const line = shown(formatOcr(await windowOcr(window, signal).catch((): OcrLine[] => [])))
      return line === undefined ? undefined : `${line.replace(/^\[\d+\] /u, '')} (read from the screen, so it has no number)`
    }
    let asked = false, entry = 0, role = '', away: number | undefined
    const look = async (): Promise<string | undefined> => {
      const found = drawn ? await windowText(window, signal) : await backend.findElements?.(window.handle, { name: until, distance: cut }).catch(() => '') ?? ''
      const told = /^AWAY (-?\d+)$/mu.exec(found)?.[1]
      away = told === undefined ? undefined : Number(told)
      const index = Number(/^[=~]?\[(\d+)\]/u.exec(found.split('\n').find(row => holdsWhole(oneLine(row).toLowerCase(), wanted)) ?? '')?.[1])
      // An entry that is there but not in view: some apps bring it there themselves.
      if (!drawn && shown(found) === undefined && index > 0 && !asked) {
        asked = true
        const [exact] = parseControlLines(found.split('\n'))
        if (found.startsWith('=') && exact !== undefined) {
          entry = exact.index
          role = exact.role
        }
        const place = await backend.elementPoint?.(window.handle, index).catch(() => undefined)
        if (place !== undefined) return look()
      }
      return shown(found)?.replace(/^[=~]/u, '')
    }
    let line = await look() ?? await onScreen(), same = 0
    let picture = away !== undefined ? `${String(away)} away` : await captureFingerprint(window).catch(() => '')
    /** Rows that one notch passes, once two looks have told. */
    let pace = ROWS_PER_NOTCH, before: number | undefined, notches = NOTCHES_PER_LOOK, way = sign
    for (let turn = 0; turn < MOST_SCROLLS && line === undefined && same < 2; turn++) {
      if (away !== undefined) {
        if (before !== undefined && before !== away) pace = Math.max(0.2, Math.abs(before - away) / notches)
        before = away
        way = away > 0 ? -1 : 1
        notches = Math.min(FAR_NOTCHES, Math.max(1, Math.round(Math.abs(away) / pace)))
      } else if (entry > 0) {
        // The list knows the entry: its number and those in view tell how far to go, and which way.
        const text = await windowText(window, signal)
        // Where entries were left out the numbers do not count rows, so it goes on step by step as asked.
        const counted = !text.includes(LONG_LIST_NOTE)
        if (!counted) [notches, way, before] = [NOTCHES_PER_LOOK, sign, undefined]
        const inView = !counted ? [] : parseControlLines(text.split('\n')).filter(row => row.role === role && /@\(/u.test(row.rawLine))
        const [first, last] = [inView[0]?.index, inView.at(-1)?.index]
        if (first !== undefined && last !== undefined) {
          if (before !== undefined && first !== before) pace = Math.max(0.2, Math.abs(first - before) / notches)
          before = first
          const rows = entry - (first + last) / 2
          way = rows > 0 ? -1 : 1
          notches = Math.min(50, Math.max(1, Math.round(Math.abs(rows) / pace)))
        }
      }
      await admit(owner, { x: at.x, y: at.y })
      await backend.scroll(at.x, at.y, (sideways ? sign : way) * (sideways ? NOTCHES_PER_LOOK : notches), sideways, signal)
      await pause(SCROLL_SETTLE_MS, signal)
      line = await look() ?? await onScreen()
      // The picture tells the end: the text of a long list may show only its first entries.
      const next = away !== undefined ? `${String(away)} away` : await captureFingerprint(window).catch(() => String(turn))
      same = next === picture ? same + 1 : 0
      picture = next
    }
    if (line !== undefined) return `Scrolled ${at.direction} until it showed: ${line} in "${window.title}"`
    throw new CuaDriverError(
      `"${until}" did not show while scrolling ${at.direction} in "${window.title}"${same >= 2 ? ', which is at its end now' : ''}; `
      + 'try the other direction, another wording, or the search of the app',
      'CUA_DRIVER_NOT_FOUND',
    )
  }

  /** Open a target and wait a moment for the window that shows it, which the next step works on. */
  async function openStep(target: string, signal: AbortSignal): Promise<string> {
    const front = async (): Promise<WindowInfo | undefined> => (await backend.windows()).find(window => window.foreground)
    const before = await front()
    if (namesApp(target)) return launchApp(target, signal)
    await backend.open(target)
    const deadline = Date.now() + STEP_WINDOW_MS
    while (Date.now() < deadline) {
      await pause(OPTION_SETTLE_MS, signal)
      const now = await front()
      if (now !== undefined && (now.handle !== before?.handle || now.title !== before.title)) return `opened ${target}; now in front: ${describeWindow(now)}`
    }
    return `opened ${target}`
  }

  /** The step without its title when that names no window but a dialog that the window in front draws inside itself. */
  async function dialogInside(step: SequenceStep, title: string): Promise<SequenceStep> {
    const front = (await backend.windows()).find(window => window.foreground)
    if (front === undefined) return step
    const wanted = title.trim().toLowerCase()
    // A list entry or tab of that name is no dialog, and input meant for a missing window must not go to another app.
    const roles = LOOKING_STEPS.has(step.action) ? DIALOG_OR_HEADING : DIALOG
    const inside = parseControlLines((await backend.readText(front.handle).catch(() => '')).split('\n'))
      .some(control => roles.has(control.role) && control.name.trim().toLowerCase() === wanted)
    if (!inside) return step
    const { title: _dialog, ...rest } = step
    return { ...rest, handle: front.handle }
  }

  /** Wait for the window a step works on, which the step before may just have opened; returns the step with that window. */
  async function arrived(step: SequenceStep, signal: AbortSignal): Promise<SequenceStep> {
    // The step before may just have opened the window that this one names.
    if (step.title !== undefined && step.handle === undefined && step.action !== 'wait' && step.action !== 'release') {
      const wanted = step.title
      const deadline = Date.now() + STEP_WINDOW_MS
      const there = async (): Promise<boolean> => {
        try {
          selectWindow(await backend.windows(), undefined, wanted)
          return true
        } catch (error) {
          return !(error instanceof CuaDriverError) || error.code !== 'CUA_DRIVER_NOT_FOUND'
        }
      }
      let found = await there()
      while (!found && Date.now() < deadline) {
        await pause(OPTION_SETTLE_MS, signal)
        found = await there()
      }
      if (!found && FRONT_STEPS.has(step.action)) return dialogInside(step, wanted)
    } else if (step.handle === undefined && FRONT_STEPS.has(step.action)) {
      // A window that is just opening, or one that just closed, leaves none with the focus for a moment.
      const deadline = Date.now() + STEP_WINDOW_MS
      while (!(await backend.windows()).some(window => window.foreground) && Date.now() < deadline) await pause(OPTION_SETTLE_MS, signal)
    }
    return step
  }

  /** One `desktop_sequence` step, validated like the matching single-action tool. */
  async function runStep(given: SequenceStep, signal: AbortSignal, owner: string): Promise<string> {
    const step = await arrived(given, signal)
    switch (step.action) {
      case 'reserve': case 'release':
        return reserveStep(step.action, await backend.windows(), step.handle, step.title, step.seconds, owner)
      case 'launch':
        return launchApp(step.app ?? '', signal, undefined, step.target === undefined ? undefined : assertSafeOpenTarget(step.target))
      case 'element':
        return elementStep({
          action: step.element_action ?? '', index: step.index, name: step.name, role: step.role, value: step.value, modifiers: step.modifiers,
          window: step.handle, title: step.title,
          timeout_ms: step.timeout_ms,
        }, signal, owner)
      case 'ocr': {
        const window = await chosenWindow(step.handle, step.title)
        return `text on screen in "${window.title}":\n${formatOcr(await windowOcr(window, signal)) || '(none recognized)'}`
      }
      case 'fill': {
        if (step.fields === undefined || step.fields.length === 0) throw new CuaDriverError('fill needs fields', 'CUA_DRIVER_INVALID_ARGUMENT')
        const { done, complete } = await fillForm({
          fields: step.fields, submit: step.submit, window: step.handle, title: step.title,
        }, signal, owner)
        // The steps after it rely on the form.
        if (!complete) throw new CuaDriverError(done, 'CUA_DRIVER_FAILED')
        return done
      }
      case 'move': {
        const window = selectWindow(await backend.windows(), step.handle, step.title)
        await admit(owner, { handle: window.handle })
        return moveWindow(window, step, signal)
      }
      case 'open': {
        const raw = (step.target ?? '').trim()
        if (raw.length === 0) throw new CuaDriverError('open needs target', 'CUA_DRIVER_INVALID_ARGUMENT')
        const opened = assertSafeOpenTarget(raw)
        if (isCommandLine(opened)) return launchApp(opened, signal)
        if (isWebAddress(opened)) ownTabs.set(owner, (ownTabs.get(owner) ?? 0) + 1)
        return openStep(opened, signal)
      }
      case 'keys': {
        const repeat = checkedRepeat(step.repeat), once = parseKeys(step.keys ?? '')
        const chords = Array.from({ length: repeat }, () => once).flat()
        const receiver = await target(owner, step.handle, step.title, signal, step.keys)
        await admit(owner, undefined)
        await spareTab(chords, owner)
        await backend.keys(chords, signal)
        return `pressed ${step.keys ?? ''}${repeat > 1 ? ` x${String(repeat)}` : ''} into ${receiver}`
      }
      case 'type': {
        const text = step.text ?? ''
        if (text.length === 0 || text.length > 100_000) {
          throw new CuaDriverError('type needs text of 1 to 100000 characters', 'CUA_DRIVER_INVALID_ARGUMENT')
        }
        const receiver = await target(owner, step.handle, step.title, signal)
        const paste = step.paste ?? pastesByDefault(text)
        await admit(owner, undefined)
        await backend.type(text, paste, signal)
        return `${paste ? 'pasted' : 'typed'} ${String(text.length)} characters into ${receiver}`
      }
      case 'wait': {
        if (step.stable === true) {
          if (step.text !== undefined || step.gone === true) {
            throw new CuaDriverError(
              'stable waits for the window to stop changing; pass text or gone in a separate wait',
              'CUA_DRIVER_INVALID_ARGUMENT',
            )
          }
          return waitForStable(() => fingerprint(step.handle, step.title, signal), step.quiet_ms ?? 1000, step.timeout_ms ?? 15_000, signal)
        }
        if (step.text === undefined) {
          const limit = step.timeout_ms ?? 15_000
          if (step.title === undefined || step.gone === true) return waitForWindow(backend, step.title, step.gone === true, limit, signal)
          // A dialog may be drawn inside its window instead of being one, as in the settings of GNOME.
          const wanted = step.title, first = Math.min(limit, STEP_WINDOW_MS)
          try {
            return await waitForWindow(backend, wanted, false, first, signal)
          } catch (error) {
            signal.throwIfAborted()
            const inside = await dialogInside({ action: 'read', title: wanted }, wanted)
            if (inside.handle !== undefined) return `Appeared: "${wanted}" inside the window in front`
            if (limit <= first) throw error
            return waitForWindow(backend, wanted, false, Math.max(500, limit - first), signal)
          }
        }
        const window = await chosenWindow(step.handle, step.title)
        return waitForText(() => windowText(window, signal), step.text, step.gone === true, step.timeout_ms ?? 15_000, signal)
      }
      case 'screenshot': {
        // The picture comes with the result of the whole sequence, as after any action in a window followed by pictures.
        const window = await chosenWindow(step.handle, step.title)
        watchedBy.set(owner, window.pid)
        askedPicture.set(owner, window.handle)
        return `the picture of "${window.title}" follows`
      }
      case 'read': {
        const windows = await backend.windows()
        if (windows.length === 0 && step.handle === undefined && step.title === undefined) return NONE_OPEN
        const window = chooseFrom(windows, step.handle, step.title)
        const text = await windowText(window, signal)
        seen.set(`${owner} ${String(window.handle)}`, `${window.title}\n${text}`)
        if (text.includes(SCREEN_TEXT_NOTE)) drawnRead.set(owner, window)
        return `text of "${window.title}":
${text.length > 0 ? text : '(no readable text)'}${partsNote(text)}`
      }
      case 'focus': case 'minimize': case 'maximize': case 'restore': case 'close': {
        const before = await backend.windows()
        const window = selectWindow(before, step.handle, step.title)
        if (step.action === 'close') await refuseTabbedClose(window)
        await admit(owner, { handle: window.handle })
        await backend.window(window.handle, step.action, signal)
        if (step.action === 'close') noteActed(owner, window, before, false, true)
        const read = (prompt: WindowInfo): Promise<string> => contents(prompt, signal, owner)
        // The end of the sequence says which windows are left.
        return windowOutcome(backend, window, step.action, signal, undefined, undefined, { before, read }, false)
      }
      case 'click': {
        const count = step.count ?? 1
        if (!Number.isInteger(count) || count < 1 || count > 3) {
          throw new CuaDriverError('count must be 1, 2 or 3', 'CUA_DRIVER_INVALID_ARGUMENT')
        }
        if (step.x === undefined || step.y === undefined) {
          throw new CuaDriverError('click needs x and y', 'CUA_DRIVER_INVALID_ARGUMENT')
        }
        await onDisplay(step.x, step.y)
        const pressed = button(step.button)
        const held = heldKeys(step.modifiers)
        await admit(owner, { x: step.x, y: step.y })
        await noteClicked(owner, step.x, step.y)
        await backend.pointer(step.x, step.y, pressed, count, held, signal)
        return `${held === undefined ? '' : `${held.names.join('+')}+`}${pressed} click x${String(count)} at (${String(step.x)}, ${String(step.y)})`
      }
      case 'drag': {
        if (step.x === undefined || step.y === undefined || step.to_x === undefined || step.to_y === undefined) {
          throw new CuaDriverError('drag needs x, y, to_x and to_y', 'CUA_DRIVER_INVALID_ARGUMENT')
        }
        await onDisplay(step.x, step.y)
        await onDisplay(step.to_x, step.to_y)
        const pressed = button(step.button)
        await admit(owner, { x: step.x, y: step.y })
        await admit(owner, { x: step.to_x, y: step.to_y })
        const plan = await dragPlan(step.x, step.y, step.to_x, step.to_y, step.onto)
        await backend.drag(step.x, step.y, step.to_x, step.to_y, pressed, signal)
        return `dragged from (${String(step.x)}, ${String(step.y)}) to (${String(step.to_x)}, ${String(step.to_y)})${plan}`
      }
      case 'scroll': {
        if (step.x === undefined || step.y === undefined) {
          throw new CuaDriverError('scroll needs x and y', 'CUA_DRIVER_INVALID_ARGUMENT')
        }
        const amount = Math.round(step.amount ?? 3)
        if (!Number.isFinite(amount) || amount < 1 || amount > 50) {
          throw new CuaDriverError('amount must be between 1 and 50', 'CUA_DRIVER_INVALID_ARGUMENT')
        }
        const sign = { up: 1, down: -1, right: 1, left: -1 }[step.direction ?? '']
        if (sign === undefined) {
          throw new CuaDriverError('direction must be up, down, left or right', 'CUA_DRIVER_INVALID_ARGUMENT')
        }
        await onDisplay(step.x, step.y)
        if (step.until !== undefined && step.until.trim() !== '') {
          return scrollUntil({ x: step.x, y: step.y, direction: step.direction ?? '' }, sign, step.until, signal, owner)
        }
        await admit(owner, { x: step.x, y: step.y })
        await backend.scroll(step.x, step.y, sign * amount, step.direction === 'left' || step.direction === 'right', signal)
        return `scrolled ${step.direction ?? ''} ${String(amount)} at (${String(step.x)}, ${String(step.y)})`
      }
      case 'sleep': {
        const ms = Math.round(step.ms ?? 500)
        if (!Number.isFinite(ms) || ms < 50 || ms > 10_000) {
          throw new CuaDriverError('ms must be between 50 and 10000', 'CUA_DRIVER_INVALID_ARGUMENT')
        }
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve() }, ms)
          const stop = (): void => {
            clearTimeout(timer)
            const reason = signal.reason instanceof Error
              ? signal.reason
              : /* plain-error: Fallback cancellation Error when AbortSignal carries a non-Error reason. */ new Error(
                'the sequence was cancelled',
              )
            reject(reason)
          }
          signal.addEventListener('abort', stop, { once: true })
        })
        return `waited ${String(ms)} ms`
      }
      default:
        throw new CuaDriverError(
          `unknown action "${step.action}"; a sequence takes launch, open, element, click, drag, scroll, keys, type, move, focus, minimize, maximize, `
          + 'restore, close, reserve, release, wait, sleep, read, screenshot and ocr',
          'CUA_DRIVER_INVALID_ARGUMENT',
        )
    }
  }
  observeToolActions(ctx, DISPLAY_TOOL_NAMES, execution => execution.arguments)
}

/** A window, display or region chosen by `desktop_screenshot` and `desktop_ocr`. */
interface AreaArgs extends Partial<CaptureArea> {
  window?: number
  title?: string
  display?: number
}

/** A point in desktop pixels, or in the latest screenshot image. */
interface PointArgs {
  x?: number
  y?: number
  image_x?: number
  image_y?: number
}

/** Arguments of `desktop_window`. */
interface WindowArgs extends Partial<CaptureArea> {
  action: string
  handle?: number
  title?: string
  /** For read: the control whose text to read in parts, and the character to start at. */
  index?: number
  from?: number
  text?: string
  gone?: boolean
  stable?: boolean
  quiet_ms?: number
  timeout_ms?: number
  /** For reserve: lease length in seconds. */
  seconds?: number
}

/** Arguments of `desktop_playbook`. */
interface PlaybookArgs {
  action: 'save' | 'list' | 'run' | 'delete'
  name?: string | undefined
  description?: string | undefined
  params?: string[] | undefined
  steps?: SequenceStep[] | undefined
  values?: Record<string, unknown> | undefined
}

/** Arguments of `desktop_element` and of the sequence's element step. */
export interface ElementArgs {
  action: string
  index?: number | undefined
  name?: string | undefined
  role?: string | undefined
  automation_id?: string | undefined
  value?: string | undefined
  /** Keys held while clicking. */
  modifiers?: string | undefined
  /** How long to wait for a control found by name to appear. */
  timeout_ms?: number | undefined
  window?: number | undefined
  title?: string | undefined
}

/** How long a launch waits, once a new window appears, for the app to open its main window. */
const LAUNCH_SETTLE_MS = 1200

/** How long without input before the next input is checked for having made GNOME ask for consent. */
const CONSENT_QUIET_MS = 20_000
/** How long typed keys get to show up in the focused field before GNOME is taken to have dropped them. */
const TYPE_ARRIVAL_MS = 1600
/** The most text, in UTF-8 bytes, that goes in through AT-SPI: it is one command-line argument, which Linux caps at 128 KiB. */
const ACCESSIBLE_TYPE_LIMIT = 100_000

/** How long GNOME takes to show its consent prompt after the first input. */
const CONSENT_SETTLE_MS = 400

/** How long a portal prompt check that found nothing is reused, so a burst of actions checks once. */
const PROMPT_CLEAR_MS = 3_000

/** How long input waits for its window to come to the front before sending nothing. */
const FOCUS_WAIT_MS = 2000

/** How often that wait looks again. */
const FOCUS_POLL_MS = 100

/** How long a window reservation lasts without input unless told otherwise; admitted input renews shorter leases to at least this long. */
const RESERVE_MS = 120_000

/** Processes whose windows hold document or page tabs that may belong to the person. */
const TABBED_APPS = /^(?:notepad|msedge|chrome|firefox|brave|opera|vivaldi|WindowsTerminal)(?:\.exe)?$/iu

/** How long after one task's input another task's input waits. */
export const INPUT_LEASE_MS = 4_000

/** Longest wait for another task's input to go quiet before refusing. */
export const INPUT_LEASE_WAIT_MS = 20_000

/** How long `desktop_element` waits for a control to appear unless told otherwise. */
export const ELEMENT_WAIT_MS = 1500

/** How often a waiting `desktop_element` looks again. */
const ELEMENT_POLL_MS = 250

/** How long an action is given to take effect before `then_read` reads the window. */
const OBSERVE_SETTLE_MS = 300

/** Key chords that menus use for commands with a dialog, such as ctrl+s, alt+f or f2; copy, paste and undo open none. */
const OPENING_KEYS = /(?:^|\s)(?:(?:ctrl|alt|cmd|shift)\+)*(?:(?:ctrl|alt|cmd)\+(?![acvxyz](?:\s|$))\S+|f\d+)(?:\s|$)/iu

/** Chords that close the window or tab they go to. */
const CLOSING_KEYS = /(?:^|\s)(?:alt\+f4|ctrl\+[qw])\s*$/iu

/** The name of a control that opens a dialog, by convention on every system; a menu item may name its shortcut behind it. */
const OPENS_DIALOG = /(?:\.{3}|\u2026)(?:\s+(?:ctrl|alt|shift|f\d)\S*)?$/iu

/** Controls whose name is a hint or a title cut short, so that dots at its end announce nothing. */
const HOLDS_CONTENT: ReadonlySet<string> = new Set([
  'Edit', 'Document', 'ComboBox', 'Text', 'ListItem', 'DataItem', 'TreeItem', 'TableCell', 'TabItem',
])

/** The name of a control that closes its window. */
const CLOSES_WINDOW = /^(?:close(?: window| without saving)?|quit|exit|discard|don.?t save)$/iu

/** How long an action whose control opens a dialog is given to show it, and how often it is looked for. */
const DIALOG_WAIT_MS = 3000
const DIALOG_POLL_MS = 150

/** How long a window behind the one in front may take to be read. */
const BEHIND_READ_MS = 1000
/** How much of what changed in it is told, and how much around a change in a text. */
const BEHIND_CHARS = 600
const AROUND_CHANGE = 60

const RENUMBERED = 'its controls may have new numbers, so read it before using one.'

/** What a read of the window in front says when there is none at all. */
const NONE_OPEN = 'No visible windows are open.'

/** What the latest action of a task worked on. */
interface Acted {
  readonly handle: number
  readonly title: string
  /** The windows that were open then. */
  readonly open: ReadonlySet<number>
  /** What the task was last shown of the window. */
  readonly known: string | undefined
  /** The name of the control says that it opens a dialog, or that it closes its window. */
  readonly opens: boolean
  readonly closes: boolean
}

/** Whether a dialog may follow a step that nobody has looked at yet. */
function mayOpen(step: SequenceStep | undefined): boolean {
  if (step === undefined || step.then_read === true) return false
  if (step.action === 'fill') return (step.submit ?? '').trim() !== ''
  return step.action === 'keys' ? OPENING_KEYS.test(step.keys ?? '') : step.action === 'element' && /^(?:click|invoke)$/u.test(step.element_action ?? '')
}

/** How long the screen gets to show an action before it is captured. */
const SCREEN_SETTLE_MS = 500

/** How long a result waits for an action to show an effect before it says that nothing changed. */
const OBSERVE_CHANGE_MS = 1200

/** Longest window text `then_read` returns. */
const OBSERVE_MAX_CHARS = 6000

/** How many windows and tasks the tools remember something about; a Host can run for weeks. */
const REMEMBERED_WINDOWS = 200

/** A map that drops what was set longest ago once it holds more than its limit. */
class RecentMap<K, V> extends Map<K, V> {
  constructor(private readonly limit: number) { super() }

  override set(key: K, value: V): this {
    this.delete(key)
    super.set(key, value)
    if (this.size > this.limit) this.delete(this.keys().next().value as K)
    return this
  }
}

/** What `desktop_fill` takes. */
interface FillArgs {
  readonly fields: readonly { readonly field: string; readonly value: string }[]
  readonly submit?: string | undefined
  readonly window?: number | undefined
  readonly title?: string | undefined
}

/** Entries of a drop-down list. */
const OPTION_ROLES: ReadonlySet<string> = new Set(['ListItem', 'MenuItem', 'TableCell', 'RadioMenuItem', 'CheckMenuItem'])

/** How long a step of a sequence waits for the window it names. */
const STEP_WINDOW_MS = 2500

/** Web browsers, by process name. */
/** The browser the chrome tools control. */
const GOOGLE_CHROME = /^(?:google-)?chrome\b/iu

const BROWSERS = /^(?:google-)?(?:chrome|chromium|msedge|microsoft-edge|firefox|brave|opera|vivaldi|librewolf)/iu
/** Browser keys that open a tab, that lead away from the page in front, and that close it. */
const NEW_TAB: ReadonlySet<string> = new Set(['ctrl+t', 'ctrl+n', 'ctrl+shift+n', 'ctrl+shift+t'])
const TAB_REPLACING: ReadonlySet<string> = new Set(['ctrl+l', 'alt+d', 'f6', 'alt+left', 'alt+home'])
const TAB_CLOSING: ReadonlySet<string> = new Set(['ctrl+w', 'ctrl+f4'])
const CLOSES_ALL_TABS = 'ctrl+shift+w'

/**
 * Whether a target to open is a program with arguments, such as `gnome-control-center keyboard`, rather than something
 * to show: on Linux, where a name without a path that is no file is a command.
 */
function isCommandLine(target: string): boolean {
  return process.platform === 'linux' && /^[a-z][\w.-]*(?: [\w./=-]+)+$/u.test(target) && !existsSync(target)
}

/** Stands before the text of a window that was read from the screen. */
const SCREEN_TEXT_NOTE = 'The window exposes few controls; text recognized on screen'

/** What a read ends with when it left out entries of a long list, and when it ended at its limit. */
const LONG_LIST_NOTE = '... entries of a long list that are out of view were not read'
const MORE_ELEMENTS_NOTE = '... more elements were not read'

/** Most times it scrolls on for a text, and the notches between two looks, few enough to pass nothing unseen. */
const MOST_SCROLLS = 60
const NOTCHES_PER_LOOK = 3
/** Most notches at once towards an entry whose distance is known. */
const FAR_NOTCHES = 200
/** Rows of a list that a notch passes, until it is measured. */
const ROWS_PER_NOTCH = 3

/** Most arrow presses that bring a slider to its value. */
const MOST_SLIDER_STEPS = 100

/** How long a menu gets to open. */
const MENU_SETTLE_MS = 350
/** How long after the click that opened it a GTK menu takes a click on one of its items (its own limit is 500 ms). */
const MENU_READY_MS = 650

/** Steps that work on the window in front when they name none. */
const FRONT_STEPS: ReadonlySet<string> = new Set(['read', 'screenshot', 'ocr', 'element', 'fill', 'keys', 'type'])

/** Of those, the ones that only look or that find their fields by name, for which a heading is enough to tell a dialog. */
const LOOKING_STEPS: ReadonlySet<string> = new Set(['read', 'screenshot', 'ocr', 'fill'])
const DIALOG: ReadonlySet<string> = new Set(['Dialog', 'Window', 'Pane', 'Alert', 'Panel', 'Grouping', 'Group'])
const DIALOG_OR_HEADING: ReadonlySet<string> = new Set([...DIALOG, 'Text', 'Heading'])

/** How long a list gets to open or close. */
const OPTION_SETTLE_MS = 250

/**
 * What is different in a window since the last look, when most of it is as it was, numbers included.
 * @param before - the numbered controls at the last look.
 * @param after - those of now.
 * @returns the new and changed lines with a note on the rest, or undefined when the whole says it better.
 */
export function whatChanged(before: string, after: string): string | undefined {
  const old = before.split('\n'), now = after.split('\n')
  const known = new Set(old), kept = new Set(now)
  const fresh = now.filter(line => !known.has(line))
  if (now.length < 12 || fresh.length > now.length / 3) return undefined
  const numberOf = (line: string): string | undefined => /^\s*\[(\d+)\]/u.exec(line)?.[1]
  const nameOf = (line: string): string | undefined => /^\s*\[\d+\] (\w+ "[^"]*")/u.exec(line)?.[1]
  const count = (lines: readonly string[]): Map<string, number> => {
    const counts = new Map<string, number>()
    for (const line of lines) counts.set(nameOf(line) ?? line, (counts.get(nameOf(line) ?? line) ?? 0) + 1)
    return counts
  }
  const had = count(old), has = count(now)
  const renewed = new Map(fresh.map(line => [numberOf(line), line]))
  // A line whose number shows a new control is a change. One whose number went to a control that was there before has
  // moved up over one that is gone, which needs saying.
  const gone = old.filter((line) => {
    if (kept.has(line)) return false
    const name = nameOf(line), taker = renewed.get(numberOf(line))
    if (name !== undefined && (has.get(name) ?? 0) >= (had.get(name) ?? 0)) return false
    if (taker === undefined) return true
    const by = nameOf(taker)
    return name !== undefined && by !== undefined && by !== name && had.has(by)
  })
  if (gone.length > 12) return undefined
  return [
    `Changed since the last look (the other ${String(now.length - fresh.length)} lines are as before, with the same numbers):`,
    ...fresh,
    ...gone.length === 0 ? [] : ['No longer there:', ...gone],
  ].join('\n')
}

/** The controls that a person answers a dialog with, by type and name; menus and labels come and go without one. */
function answering(text: string): ReadonlySet<string> {
  return new Set(parseControlLines(text.split('\n')).filter(control => ANSWERING_ROLES.has(control.role)).map(control => `${control.role}\0${control.name}`))
}

const ANSWERING_ROLES: ReadonlySet<string> = new Set(['Dialog', 'Alert', 'Button', 'Edit', 'ComboBox', 'CheckBox', 'RadioButton', 'Spinner'])

/** A part of a text that cuts no character of two units in half. */
function snip(text: string, from: number, to: number): string {
  const half = (at: number): boolean => at > 0 && /^[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(text.slice(at - 1, at + 1))
  return text.slice(half(from) ? from + 1 : from, half(to) ? to - 1 : to)
}

/** The start and the end of a long text as a read shows it, or twice the whole one. */
function shownParts(value: string): readonly [start: string, end: string, cut: boolean] {
  const at = value.length < 2_000 ? -1 : value.indexOf(' ... ', 999)
  return at < 0 ? [value, value, false] : [value.slice(0, at), value.slice(at + 5), true]
}

/**
 * Where two texts, as a read shows them, first differ: that place in both, with a little around it.
 * @returns the two pieces, or undefined when the shown parts are the same.
 */
function firstDifference(old: string, now: string): readonly [old: string, now: string] | undefined {
  const [[oldStart, oldEnd, oldCut], [nowStart, nowEnd, nowCut]] = [shownParts(old), shownParts(now)]
  const piece = (text: string, from: number, to: number): string =>
    `${from > 0 ? '\u2026' : ''}${snip(text, Math.max(0, from), Math.min(text.length, to))}${to < text.length ? '\u2026' : ''}`
  const least = Math.min(oldStart.length, nowStart.length)
  let at = 0
  while (at < least && oldStart[at] === nowStart[at]) at++
  if (at < least || (!oldCut && !nowCut)) {
    const around = (text: string): string => piece(text, at - AROUND_CHANGE, at + AROUND_CHANGE)
    return old === now ? undefined : [around(oldStart), around(nowStart)]
  }
  // The end is compared from behind: where it starts moves with every change before it.
  const most = Math.min(oldEnd.length, nowEnd.length)
  let same = 0
  while (same < most && oldEnd.at(-1 - same) === nowEnd.at(-1 - same)) same++
  if (same === most) return undefined
  const end = (text: string): string => piece(text, text.length - same - AROUND_CHANGE, text.length - same + AROUND_CHANGE)
  return [end(oldEnd), end(nowEnd)]
}

/**
 * What changed in a window that stands behind a dialog, in a few words: where its text differs, else the controls that
 * are new, changed or gone. Its frame, the places of its controls and which one has the focus do not count.
 * @param before - its numbered controls at the last look.
 * @param after - those of now.
 * @param titles - its title then and now.
 * @returns the text for the model, which never says that nothing changed.
 */
export function changedBehind(before: string, after: string, titles: readonly string[]): string {
  const controls = (text: string): ControlCandidate[] => parseControlLines(hideKeys('', text, '').split('\n'))
    .filter(control => !titles.includes(control.name) && control.role !== 'Window' && control.role !== 'TitleBar')
  const states = (control: ControlCandidate): string =>
    (/ \(([^()]*)\)$/u.exec(control.rawLine)?.[1] ?? '').split(', ').filter(state => state !== 'focused').join(', ')
  const whole = (control: ControlCandidate): string => [control.role, control.name, control.value ?? '', states(control)].join('\0')
  const label = (control: ControlCandidate): string => `${control.role}${control.name === '' ? '' : ` "${control.name}"`}`
  const [old, now] = [controls(before), controls(after)]
  const [had, has] = [new Set(old.map(whole)), new Set(now.map(whole))]
  const fresh = now.filter(control => !had.has(whole(control))), gone = old.filter(control => !has.has(whole(control)))
  const texts = fresh.flatMap((control) => {
    const at = gone.findIndex(one => label(one) === label(control))
    // One that is there under the same name is changed, not gone.
    const [was] = at < 0 ? [] : gone.splice(at, 1)
    if (was === undefined || (control.role !== 'Edit' && control.role !== 'Document') || (was.value ?? '') === (control.value ?? '')) return []
    const pieces = firstDifference(was.value ?? '', control.value ?? '')
    return pieces === undefined ? [] : [`${label(control)}: "${pieces[0]}" is now "${pieces[1]}"`]
  })
  const lines = texts.length > 0 ? texts : [...fresh.map(control => control.rawLine), ...gone.map(control => `No longer there: ${control.rawLine}`)]
  const news = lines.length === 0 ? 'What changed there is outside the part that a read shows.' : `Changed there: ${lines.join('\n')}`
  const numbers = new Map(now.map(control => [control.index, label(control)]))
  const moved = old.some(control => (numbers.get(control.index) ?? label(control)) !== label(control))
  return `${news.length > BEHIND_CHARS ? `${snip(news, 0, BEHIND_CHARS)}\u2026` : news}${moved ? `\nIn that window ${RENUMBERED}` : ''}`
}

/** Whether an action is over and may have changed the screen. */
function changesTheScreen(args: unknown): boolean {
  const { button, press, hold, action } = (typeof args === 'object' && args !== null ? args : {}) as Readonly<Record<string, unknown>>
  return button !== 'none' && press !== 'down' && hold === undefined && action !== 'find'
}

/** Whether a line of a window's controls only describes its frame: the title and the buttons that every window has. */
function isFrameLine(line: string, title: string): boolean {
  const control = /^\s*\[\d+\] (\w+) "(.*?)"(?: @|\s|$)/u.exec(line)
  if (control === null) return /^\s*\[\d+\] (?:Window|TitleBar|Pane|MenuBar|MenuItem "System")\b/u.test(line)
  const [, role = '', name = ''] = control
  if (role === 'Button') return /^(?:Minimi[sz]e|Maximi[sz]e|Restore|Close)$/u.test(name)
  return name === title || role === 'TitleBar' || (role === 'MenuItem' && name === 'System')
}

/**
 * A long value of a control. An app that starts with the documents it had open last time shows them, and what is in
 * them is nobody's business until a task asks for it.
 */
const LONG_VALUE = /( = "[^"]{80})([^"]{20,})"/gu

/** How much text one part of a control's text holds, and how much around it is looked at for keys across its border. */
const PART_CHARS = 6000
const PART_MARGIN = 8000
/** The furthest a part may start. */
const PART_START_MAX = 50_000_000

/** A text control whose value a read shows as its first and last 1000 characters, of up to two units each. */
const SHORTENED_TEXT = /^\s*\[(\d+)\] (?:Edit|Document)\b[^\n]* = "[^"\n]{500,2000} \.\.\. [^"\n]{500,2000}"/gmu

/**
 * Text without the keys in it. Judged together with the text around it, a key across its border does not show either.
 * @param before - the text right before it.
 * @param text - the text to return.
 * @param after - the text right after it.
 * @returns the text, with a note in place of each key.
 */
function hideKeys(before: string, text: string, after: string): string {
  // Covered in the same length, so that the borders stay where they are.
  const cover = (key: string): string => '\0'.repeat(key.length)
  let whole = `${before}${text}${after}`.replaceAll('\0', ' ')
  for (const { pattern } of SECRET_PATTERNS) whole = whole.replace(pattern, cover)
  whole = replaceUnknownKeys(whole, cover)
  return whole.slice(before.length, before.length + text.length).replace(/\0+/gu, '[key hidden]')
}

/** Window text cut to {@link OBSERVE_MAX_CHARS}. */
function cutShown(text: string): string {
  return text.length > OBSERVE_MAX_CHARS ? `${text.slice(0, OBSERVE_MAX_CHARS)}\n… (cut; read the window for the rest)` : text
}

/** What a promise gives within a time, else undefined; ends early with the cancellation when the call is cancelled. */
function within<T>(ms: number, work: Promise<T>, signal: AbortSignal): Promise<T | undefined> {
  return Promise.race([work, pause(ms, signal).then(() => undefined)])
}

/** Wait, ending early with the cancellation when the call is cancelled. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const stop = (): void => {
      clearTimeout(timer)
      const reason = signal.reason instanceof Error
        ? signal.reason
        : /* plain-error: Fallback cancellation Error when AbortSignal carries a non-Error reason. */ new Error('the call was cancelled')
      reject(reason)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop)
      resolve()
    }, ms)
    if (signal.aborted) stop()
    else signal.addEventListener('abort', stop, { once: true })
  })
}

/** Every `desktop_element` action. */
const ELEMENT_ACTIONS: ReadonlySet<string> = new Set(['find', 'click', 'double_click', 'right_click', 'invoke', 'toggle', 'expand', 'collapse', 'select', 'set_value', 'focus'])

/** Element actions done with a real click at the control's centre. */
const CLICK_ACTIONS: Readonly<Record<string, { button: PointerButton; count: number } | undefined>> = {
  click: { button: 'left', count: 1 }, double_click: { button: 'left', count: 2 }, right_click: { button: 'right', count: 1 },
}

/** Why an action is not repeated when its expected outcome does not show. */
const NOT_REPEATABLE = {
  type: 'typing again would enter the text a second time',
  launch: 'launching again would start a second copy',
  open: 'opening again would open it a second time',
  toggle: 'toggling again would undo the first toggle',
} as const

/**
 * Whether one element action is safe to repeat.
 * @param action - the element action.
 * @returns true, or why it is not.
 */
function elementRepeatable(action: string): true | string {
  return action === 'toggle' ? NOT_REPEATABLE.toggle : true
}

/**
 * The mouse buttons one element action may press: its click, or the left click a pattern action falls back to.
 * @param action - the element action.
 * @returns the buttons.
 */
function elementButtons(action: string): PointerButton[] {
  return [CLICK_ACTIONS[action]?.button ?? 'left']
}

/** How often keys are pressed: 1 to 50 times. */
function checkedRepeat(wanted: number | undefined): number {
  const repeat = Math.round(wanted ?? 1)
  if (!Number.isFinite(repeat) || repeat < 1 || repeat > 50) throw new CuaDriverError('repeat must be between 1 and 50', 'CUA_DRIVER_INVALID_ARGUMENT')
  return repeat
}

/** One step of `desktop_sequence`. */
export interface SequenceStep {
  action: string
  /** Carry on when this step fails. */
  optional?: boolean
  app?: string
  element_action?: string
  name?: string
  role?: string
  index?: number
  value?: string
  width?: number
  height?: number
  keys?: string
  /** keys: how often. */
  repeat?: number
  text?: string
  target?: string
  title?: string
  handle?: number
  /** Same as `handle`, the name the single-action tools use. */
  window?: number
  /** After the step, also report what the window in front shows. */
  then_read?: boolean
  gone?: boolean
  /** wait: until the window stops changing. */
  stable?: boolean
  quiet_ms?: number
  timeout_ms?: number
  x?: number
  y?: number
  to_x?: number
  to_y?: number
  /** click, drag, scroll: the points are those of the latest screenshot. */
  image?: boolean
  /** drag: the window that must be under the drop point. */
  onto?: string
  button?: string
  count?: number
  modifiers?: string
  paste?: boolean
  direction?: string
  amount?: number
  /** scroll: the text to scroll to. */
  until?: string
  ms?: number
  /** The outcome to wait for after the step. */
  expect?: Expectation
  /** reserve: lease in seconds. */
  seconds?: number
  /** fill: the fields of the form, in the order to fill them. */
  fields?: { field: string; value: string }[]
  /** fill: the button to press once the fields are right. */
  submit?: string
}

/**
 * A step in the words of the action that does it: `open` with an app starts that app, as `desktop_open` does, and a
 * click on something named rather than placed is a click on that control.
 * @param step - the step as given.
 * @returns the step to run.
 */
function plainStep(step: SequenceStep): SequenceStep {
  if (step.action === 'open' && (step.app ?? '').trim() !== '') return { ...step, action: 'launch' }
  if (step.action === 'click' && step.x === undefined && step.y === undefined && (step.name !== undefined || step.index !== undefined)) {
    return { ...step, action: 'element', element_action: step.button === 'right' ? 'right_click' : step.count === 2 ? 'double_click' : 'click' }
  }
  return step
}

/** Sequence steps that send input, and so release what they may leave pressed when they fail. */
const INPUT_STEPS: ReadonlySet<string> = new Set(['keys', 'type', 'element', 'fill', 'click', 'drag', 'scroll', 'launch', 'open', 'focus', 'minimize', 'maximize', 'restore', 'close', 'move'])

/**
 * Validate one step's expectation before the sequence starts.
 * @param step - the step.
 * @returns the expectation, or undefined when the step expects nothing.
 * @throws when the step cannot carry one, or asks for repeats it cannot make.
 */
function stepExpectation(step: SequenceStep): CheckedExpectation | undefined {
  if (step.expect === undefined) return undefined
  if (!INPUT_STEPS.has(step.action)) {
    throw new CuaDriverError(
      `expect is not available for ${step.action} steps, which already report what they find`,
      'CUA_DRIVER_INVALID_ARGUMENT',
    )
  }
  let repeatable: true | string = true
  if (step.action === 'type' || step.action === 'launch' || step.action === 'open') {
    repeatable = NOT_REPEATABLE[step.action]
  } else if (step.action === 'element') {
    repeatable = elementRepeatable(step.element_action ?? '')
  }
  return checkedExpectation(step.expect, repeatable)
}

/**
 * The mouse buttons one step may press.
 * @param step - the step.
 * @returns the buttons.
 */
function stepButtons(step: SequenceStep): PointerButton[] {
  if (step.action === 'click' || step.action === 'drag') return [step.button === 'right' || step.button === 'middle' ? step.button : 'left']
  if (step.action === 'element') return elementButtons(step.element_action ?? '')
  return []
}
